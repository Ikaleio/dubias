using System.Diagnostics;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Lmfpd;

public sealed record Sample(string State, int ExpectedCount, string Text = "", string RawText = "", int Count = 0,
    long? FirstByteMs = null, string? ResponseModel = null, string? ResponseId = null, string? Error = null);
public sealed record DetectResult(Challenge[] Challenges, Sample[] Samples, Analysis? Analysis, string? Error);

public sealed partial class Detector
{
    private static readonly SocketsHttpHandler SampleHandler = new()
    {
        AllowAutoRedirect = false, UseCookies = false, PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        AutomaticDecompression = System.Net.DecompressionMethods.All
    };

    /// <summary>Send one challenge. The caller owns any custom handler and must disable redirects.</summary>
    public static Task<Sample> RequestSampleAsync(DetectConfig config, Challenge challenge,
        HttpMessageHandler? handler = null, CancellationToken cancellationToken = default) =>
        new Sampler(config, challenge, null).Run(handler ?? SampleHandler, cancellationToken);

    /// <summary>Sample and score one round. Progress callbacks run serially in sample completion order.</summary>
    public async Task<DetectResult> DetectAsync(DetectConfig config, Action<int, Sample>? onSample = null,
        HttpMessageHandler? handler = null, CancellationToken cancellationToken = default)
    {
        Endpoint(config);
        const string cancelled = "Cancelled. This round was not scored.";
        if (cancellationToken.IsCancellationRequested) return new([], [], null, cancelled);
        var challenges = GenerateChallenges(config.Count);
        var samples = challenges.Select(c => new Sample("queued", c.ExpectedCount)).ToArray();
        var gate = new object();
        void Report(int index, Sample sample)
        {
            lock (gate) onSample?.Invoke(index, sample);
        }

        for (int i = 0; i < samples.Length; i++) Report(i, samples[i]);
        await Parallel.ForEachAsync(Enumerable.Range(0, config.Count),
            new ParallelOptions { MaxDegreeOfParallelism = config.Parallel }, async (i, loopToken) =>
        {
            if (cancellationToken.IsCancellationRequested)
            {
                samples[i] = samples[i] with { State = "cancelled", Error = "Cancelled before dispatch." };
                Report(i, samples[i]);
                return;
            }
            var sampler = new Sampler(config, challenges[i], sample => Report(i, sample));
            samples[i] = await sampler.Run(handler ?? SampleHandler, cancellationToken, loopToken).ConfigureAwait(false);
        }).ConfigureAwait(false);

        if (cancellationToken.IsCancellationRequested)
            return new(challenges, samples, null, cancelled);
        static bool Accepted(Sample sample) => sample.State is "complete" or "truncated";
        int accepted = samples.Count(Accepted);
        if (config.Strict && accepted != 3)
            return new(challenges, samples, null, $"Strict mode requires 3/3 successful samples; received {accepted}/3.");
        if (accepted == 0) return new(challenges, samples, null, "No valid samples. This round cannot be scored.");
        var outputs = samples.Select(s => new Output(Accepted(s) ? s.Text : "", s.ExpectedCount)).ToArray();
        try
        {
            var analysis = Analyze(outputs, config.Strict);
            return new(challenges, samples, analysis, analysis.Results.Length == 0 ? analysis.Evidence.Reason : null);
        }
        catch (Exception)
        {
            return new(challenges, samples, null, ScoringFailed);
        }
    }

    private sealed class Sampler(DetectConfig config, Challenge challenge, Action<Sample>? report)
    {
        private readonly Stopwatch clock = Stopwatch.StartNew();
        private Sample sample = new("waiting", challenge.ExpectedCount);
        private string? finish;
        private bool terminal, truncated, reporting;
        private const string Refused = "The model refused the request.";

        private void Report()
        {
            // User callbacks propagate their exceptions instead of turning them into model failures.
            reporting = true;
            report?.Invoke(sample);
            reporting = false;
        }

        private string Clean(string message)
        {
            if (!string.IsNullOrWhiteSpace(config.ApiKey)) message = message.Replace(config.ApiKey.Trim(), "[REDACTED]");
            message = Regex.Replace(message, @"\x1b\[[0-?]*[ -/]*[@-~]", "");
            message = Regex.Replace(message, @"[\x00-\x1f\x7f-\x9f]", " ");
            return message.Length <= 500 ? message : message[..(char.IsHighSurrogate(message[499]) ? 499 : 500)];
        }

        public async Task<Sample> Run(HttpMessageHandler handler, CancellationToken ct, CancellationToken loopToken = default)
        {
            Report();
            // A throwing progress callback cancels the loop, even after an SSE stream has started.
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct, loopToken);
            try
            {
                deadline.Token.ThrowIfCancellationRequested();
                var request = BuildRequest(config, challenge.Prompt);
                if (challenge.ExpectedCount < 1) throw new ArgumentException("expected_count must be a positive integer.");
                if (config.Timeout > 0) deadline.CancelAfter((int)Math.Floor(config.Timeout * 1000 + .5));
                using var client = new HttpMessageInvoker(handler, disposeHandler: false);
                using var message = new HttpRequestMessage(HttpMethod.Post, request.Url)
                {
                    Content = JsonContent.Create(request.Body)
                };
                foreach (var (name, value) in request.Headers)
                    if (name != "Content-Type") message.Headers.Add(name, value);
                message.Content.Headers.ContentType = new("application/json");
                using var response = await client.SendAsync(message, deadline.Token).ConfigureAwait(false);
                if (!response.IsSuccessStatusCode)
                {
                    var detail = await response.Content.ReadAsStringAsync(deadline.Token).ConfigureAwait(false);
                    try
                    {
                        var body = JsonNode.Parse(detail) as JsonObject;
                        detail = First(Text(body?["error"] as JsonObject, "message"), Text(body, "message"), detail);
                    }
                    catch (JsonException) { }
                    throw new InvalidDataException($"HTTP {(int)response.StatusCode}: {First(detail, response.ReasonPhrase)}");
                }
                using var stream = await response.Content.ReadAsStreamAsync(deadline.Token).ConfigureAwait(false);
                string text;
                if (string.Equals(response.Content.Headers.ContentType?.MediaType, "text/event-stream", StringComparison.OrdinalIgnoreCase))
                {
                    await ReadEvents(stream, deadline).ConfigureAwait(false);
                    text = sample.RawText;
                }
                else
                {
                    var body = await JsonNode.ParseAsync(stream, cancellationToken: deadline.Token).ConfigureAwait(false);
                    deadline.CancelAfter(Timeout.Infinite);
                    sample = sample with { FirstByteMs = clock.ElapsedMilliseconds };
                    text = ReadJson(body as JsonObject ?? new());
                }
                deadline.Token.ThrowIfCancellationRequested();
                if (!truncated)
                {
                    CheckFinish();
                    Accept(text, true);
                }
                int minimum = MinimumNumbers(challenge.ExpectedCount);
                if (sample.Count < minimum)
                    throw new InvalidDataException($"Too few valid numbers: {sample.Count}; need at least {minimum}.");
                sample = sample with { State = truncated ? "truncated" : "complete" };
            }
            catch (Exception ex) when (!reporting && !loopToken.IsCancellationRequested)
            {
                if (ct.IsCancellationRequested)
                    sample = sample with { State = "cancelled", Error = "Cancelled." };
                else if (deadline.IsCancellationRequested)
                {
                    string waiting = config.Stream ? "the first SSE byte" : "the JSON response";
                    string error = FormattableString.Invariant($"Timed out after {config.Timeout:0.###}s waiting for {waiting}.");
                    sample = sample with { State = "failed", Error = error };
                }
                else
                {
                    string error = ex is JsonException ? "The server did not return valid JSON or SSE." : ex.Message;
                    sample = sample with { State = "failed", Error = Clean(error) };
                }
            }
            Report();
            return sample;
        }

        private void CheckFinish()
        {
            if (finish is "refusal" or "content_filter") throw new InvalidDataException(Refused);
            if (!terminal || finish is not ("completed" or "end_turn" or "stop"))
                throw new InvalidDataException($"The response did not complete ({First(finish, "missing finish status")}).");
        }

        private void Accept(string text, bool final)
        {
            // A digit at the end of an SSE delta may be the prefix of the next number.
            var numbers = ParseNumbers(final ? text : Regex.Replace(text, @"[0-9]+\z", ""));
            sample = sample with { RawText = text, Count = numbers.Length, Text = text };
            if (!config.Strict && numbers.Length >= challenge.ExpectedCount)
            {
                truncated = !final || numbers.Length > challenge.ExpectedCount;
                sample = sample with { Count = challenge.ExpectedCount, Text = string.Join(", ", numbers[..challenge.ExpectedCount]) };
            }
            Report();
        }

        private static string? Text(JsonObject? body, string key) =>
            body?[key] is JsonValue value && value.TryGetValue<string>(out var s) ? s : null;
        private static string First(params string?[] options) => options.FirstOrDefault(s => !string.IsNullOrEmpty(s)) ?? "";
        private static IEnumerable<JsonObject> Items(JsonNode? node) =>
            node is JsonArray array ? array.OfType<JsonObject>() : [];
        private static bool IsFirst(JsonObject item) =>
            item["index"] is JsonValue value && value.TryGetValue<double>(out var index) && index == 0;
        private static bool Truthy(JsonNode? node) => node?.GetValueKind() switch
        {
            null or JsonValueKind.Null or JsonValueKind.False => false,
            JsonValueKind.Number => (double)node != 0,
            JsonValueKind.String => (string?)node != "",
            _ => true
        };

        private void Metadata(JsonObject? data)
        {
            bool gemini = config.Api == "gemini";
            sample = sample with
            {
                ResponseModel = Text(data, gemini ? "modelVersion" : "model") ?? sample.ResponseModel,
                ResponseId = Text(data, gemini ? "responseId" : "id") ?? sample.ResponseId
            };
        }

        private void CheckResponse(JsonObject data)
        {
            if (Truthy(data["error"]) || Text(data, "type") == "error")
            {
                var detail = First(Text(data["error"] as JsonObject, "message"), Text(data, "message"),
                    Text(data, "error"), "Request failed.");
                throw new InvalidDataException("Upstream error: " + detail);
            }
            Metadata(data);
        }

        private static string ResponseText(IEnumerable<JsonObject> output) => string.Concat(
            output.Where(item => Text(item, "type") == "message").SelectMany(item => Items(item["content"]))
                .Where(part => Text(part, "type") == "output_text").Select(part => Text(part, "text")));

        private string GeminiText(JsonObject data)
        {
            var candidates = Items(data["candidates"]);
            var candidate = candidates.FirstOrDefault(IsFirst)
                ?? candidates.FirstOrDefault(c => !c.ContainsKey("index"));
            var reason = Text(candidate, "finishReason");
            if (Text(data["promptFeedback"] as JsonObject, "blockReason") is not (null or "" or "BLOCK_REASON_UNSPECIFIED"))
                reason = "SAFETY";
            if (reason is not (null or "" or "FINISH_REASON_UNSPECIFIED"))
            {
                terminal = true;
                finish = reason switch
                {
                    "STOP" => "stop",
                    "MAX_TOKENS" => "length",
                    "SAFETY" or "RECITATION" or "BLOCKLIST" or "PROHIBITED_CONTENT" or "SPII" or "MODEL_ARMOR"
                        or "IMAGE_SAFETY" or "IMAGE_PROHIBITED_CONTENT" or "IMAGE_RECITATION" => "content_filter",
                    _ => reason
                };
            }
            return string.Concat(Items((candidate?["content"] as JsonObject)?["parts"])
                .Where(p => p["thought"]?.GetValueKind() != JsonValueKind.True).Select(p => Text(p, "text")));
        }

        private string ReadJson(JsonObject data)
        {
            CheckResponse(data);
            switch (config.Api)
            {
                case "responses":
                    finish = Text(data, "status");
                    terminal = finish == "completed";
                    return ResponseText(Items(data["output"]));
                case "messages":
                    finish = Text(data, "stop_reason");
                    terminal = true;
                    return string.Concat(Items(data["content"]).Where(p => Text(p, "type") == "text").Select(p => Text(p, "text")));
                case "gemini":
                    return GeminiText(data);
                default:
                    var choice = Items(data["choices"]).FirstOrDefault();
                    var message = choice?["message"] as JsonObject;
                    if (Truthy(message?["refusal"])) throw new InvalidDataException(Refused);
                    finish = Text(choice, "finish_reason");
                    terminal = true;
                    return Text(message, "content") ?? "";
            }
        }

        private async Task ReadEvents(Stream stream, CancellationTokenSource deadline)
        {
            var bytes = new byte[8192];
            var chars = new char[Encoding.UTF8.GetMaxCharCount(bytes.Length)];
            var decoder = Encoding.UTF8.GetDecoder();
            var line = new StringBuilder();
            var payload = new List<string>();
            bool previousCr = false;
            void EndLine()
            {
                if (line.Length == 0)
                {
                    if (payload.Count > 0) Event(string.Join('\n', payload));
                    payload.Clear();
                }
                else
                {
                    var s = line.ToString();
                    if (s.StartsWith("data:", StringComparison.Ordinal))
                        payload.Add(s.StartsWith("data: ", StringComparison.Ordinal) ? s[6..] : s[5..]);
                    line.Clear();
                }
            }

            while (!terminal && !truncated)
            {
                int n = await stream.ReadAsync(bytes, deadline.Token).ConfigureAwait(false);
                if (n > 0 && sample.FirstByteMs == null)
                {
                    deadline.CancelAfter(Timeout.Infinite);
                    sample = sample with { FirstByteMs = clock.ElapsedMilliseconds, State = "streaming" };
                    Report();
                }
                int length = decoder.GetChars(bytes, 0, n, chars, 0, flush: n == 0);
                for (int i = 0; i < length && !terminal && !truncated; i++)
                {
                    char c = chars[i];
                    if (c == '\r' || c == '\n' && !previousCr) EndLine();
                    else if (c != '\n') line.Append(c);
                    previousCr = c == '\r';
                }
                if (n != 0) continue;
                if (line.Length > 0) EndLine();
                if (!terminal && !truncated && payload.Count > 0) EndLine();
                break;
            }
        }

        private void Event(string payload)
        {
            if (payload == "") return;
            if (payload.Trim() == "[DONE]") { terminal = true; return; }
            JsonObject data;
            try { data = JsonNode.Parse(payload) as JsonObject ?? new(); }
            catch (JsonException) { throw new InvalidDataException("The SSE response contains invalid JSON."); }
            CheckResponse(data);
            string? kind = Text(data, "type");
            var delta = data["delta"] as JsonObject;
            string? part = null;
            switch (config.Api)
            {
                case "chat_completions":
                    var choices = Items(data["choices"]);
                    var choice = choices.FirstOrDefault(IsFirst) ?? choices.FirstOrDefault();
                    var chat = choice?["delta"] as JsonObject;
                    if (Truthy(chat?["refusal"])) throw new InvalidDataException(Refused);
                    if (Text(choice, "finish_reason") is { Length: > 0 } reason) finish = reason;
                    part = Text(chat, "content");
                    break;
                case "messages":
                    var block = data["content_block"] as JsonObject;
                    if (kind == "message_start") Metadata(data["message"] as JsonObject);
                    if (kind == "content_block_start" && Text(block, "type") == "text") part = Text(block, "text");
                    if (kind == "content_block_delta" && Text(delta, "type") == "text_delta") part = Text(delta, "text");
                    if (kind == "message_delta" && Text(delta, "stop_reason") is { Length: > 0 } stop) finish = stop;
                    if (kind == "message_stop") terminal = true;
                    break;
                case "gemini":
                    string content = GeminiText(data);
                    if (content != "" && finish != "content_filter") part = content;
                    break;
                default:
                    var response = data["response"] as JsonObject;
                    switch (kind)
                    {
                        case "response.created" or "response.in_progress":
                            Metadata(response);
                            break;
                        case "response.output_text.delta":
                            part = Text(data, "delta");
                            break;
                        case "response.output_text.done" when sample.RawText == "":
                            Accept(Text(data, "text") ?? "", true);
                            break;
                        case "response.output_item.done" when sample.RawText == "" && data["item"] is JsonObject item:
                            Accept(ResponseText([item]), true);
                            break;
                        case "response.refusal.delta":
                            throw new InvalidDataException(Refused);
                        case "response.completed":
                            Metadata(response);
                            terminal = true;
                            finish = First(Text(response, "status"), "completed");
                            string full = ResponseText(Items(response?["output"]));
                            if (full != "") Accept(full, true);
                            break;
                        case "response.failed" or "response.incomplete":
                            var detail = First(Text(response?["error"] as JsonObject, "message"),
                                Text(response?["incomplete_details"] as JsonObject, "reason"), kind);
                            throw new InvalidDataException($"Responses request did not complete: {detail}.");
                    }
                    break;
            }
            if (part != null) Accept(sample.RawText + part, false);
            if (finish is "refusal" or "content_filter") throw new InvalidDataException(Refused);
        }
    }
}
