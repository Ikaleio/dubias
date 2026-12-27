using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Lmfpd;

if (args.Length != 2)
{
    Console.Error.WriteLine("Usage: Conformance <conformance dir> <data dir>");
    return 2;
}

var json = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower };
int failures = 0;
JsonNode Fixture(string name) => JsonNode.Parse(File.ReadAllBytes(Path.Combine(args[0], name)))!;

void Compare(string name, JsonNode? expected, JsonNode? actual, string path = "$")
{
    if (expected is JsonObject left && actual is JsonObject right && left.Count == right.Count &&
        left.All(p => right.ContainsKey(p.Key)))
    {
        foreach (var (key, value) in left) Compare(name, value, right[key], path + "." + key);
        return;
    }
    if (expected is JsonArray items && actual is JsonArray values && items.Count == values.Count)
    {
        for (int i = 0; i < items.Count; i++) Compare(name, items[i], values[i], $"{path}[{i}]");
        return;
    }
    if (expected?.GetValueKind() == JsonValueKind.Number && actual?.GetValueKind() == JsonValueKind.Number)
    {
        double x = (double)expected, y = (double)actual;
        if (Math.Abs(x - y) <= 1e-9 * Math.Max(1, Math.Max(Math.Abs(x), Math.Abs(y)))) return;
    }
    else if (JsonNode.DeepEquals(expected, actual)) return;
    Console.Error.WriteLine($"FAIL {name} at {path}");
    failures++;
}

using (var templates = typeof(Detector).Assembly.GetManifestResourceStream("Lmfpd.templates.json")!)
using (var copy = new MemoryStream())
{
    templates.CopyTo(copy);
    if (!copy.ToArray().SequenceEqual(File.ReadAllBytes(Path.Combine(args[0], "templates.json"))))
    {
        Console.Error.WriteLine("FAIL templates.json differs from the embedded resource");
        failures++;
    }
}
for (int count = 292; count <= 332; count++)
{
    var challenge = Detector.GenerateChallenge(count);
    if (challenge.ExpectedCount != count || !challenge.Prompt.Contains(count.ToString(System.Globalization.CultureInfo.InvariantCulture)))
    {
        Console.Error.WriteLine($"FAIL templates.json requested length {count}");
        failures++;
    }
}

var parse = Fixture("parse.json").AsArray();
for (int i = 0; i < parse.Count; i++)
{
    var numbers = Detector.ParseNumbers((string)parse[i]!["text"]!);
    Compare($"parse.json:{i}", parse[i]!["numbers"], JsonSerializer.SerializeToNode(numbers, json));
}

var requests = Fixture("requests.json").AsArray();
foreach (var item in requests)
{
    var config = item!["config"].Deserialize<DetectConfig>(json)!;
    object result;
    try { result = Detector.BuildRequest(config, (string)item["prompt"]!); }
    catch (ArgumentException error) { result = new { error = error.Message }; }
    Compare($"requests.json:{item["name"]}", item["expected"], JsonSerializer.SerializeToNode(result, json));
}

// The shared fixtures omit these TypeScript and C# provider rules.
var zen = new DetectConfig("https://opencode.ai/zen/v1", "test-key", "test-model");
var headers = Detector.BuildRequest(zen, "demo").Headers;
if (!headers.TryGetValue("x-opencode-session", out var session) ||
    !session.StartsWith("ses_", StringComparison.Ordinal) || !Guid.TryParse(session[4..], out _))
{
    Console.Error.WriteLine("FAIL OpenCode session header");
    failures++;
}
var pangu = new DetectConfig("https://example.invalid", "test-key", "OpenPangu-test", "chat_completions", Effort: "none");
var body = JsonSerializer.SerializeToNode(Detector.BuildRequest(pangu, "demo").Body)!;
Compare("OpenPangu thinking", false, body["chat_template_kwargs"]?["thinking"]);
Compare("OpenPangu reasoning_effort", false, body.AsObject().ContainsKey("reasoning_effort"));

var streams = Fixture("streams.json")["cases"]!.AsArray();
foreach (var item in streams)
{
    var config = new DetectConfig("https://example.invalid", "test-key", "test-model",
        Api: (string)item!["api"]!, Stream: (bool)item["stream"]!, Strict: (bool)item["strict"]!, Timeout: 10);
    using var handler = new FixtureHandler(item["response"]!);
    var challenge = new Challenge("conformance", "conformance", (int)item["expected_count"]!);
    var sample = await Detector.RequestSampleAsync(config, challenge, handler: handler);
    // The fixture encodes receipt of a first byte as zero. Elapsed time varies by machine.
    var actual = JsonSerializer.SerializeToNode(sample with { FirstByteMs = sample.FirstByteMs == null ? null : 0 }, json)!.AsObject();
    actual.Remove("expected_count");
    Compare($"streams.json:{item["name"]}", item["expected"], actual);
}

var analyze = Fixture("analyze.json");
var detector = Detector.Load(args[1]);
if (detector.BuiltAt != (string)analyze["data"]!["built_at"]!)
{
    Console.Error.WriteLine("FAIL analyze.json was generated for another data build. Run bun run sdk:generate.");
    return 1;
}
var cases = analyze["cases"]!.AsArray();
foreach (var item in cases)
{
    var outputs = item!["outputs"].Deserialize<Output[]>(json)!;
    object result;
    try { result = detector.Analyze(outputs, (bool)item["strict"]!); }
    catch (ArgumentException error) { result = new { error = error.Message }; }
    Compare($"analyze.json:{item["name"]}", item["expected"], JsonSerializer.SerializeToNode(result, json));
}

// Strict mode accepts all three replies but the 64-number prefix rules out reranking.
var full = new Output(string.Join(", ", Enumerable.Repeat("1, 355", 40)), 80);
var shortPrefix = detector.Analyze([full, full with { ExpectedCount = 64 }, full], strict: true);
Compare("strict short prefix", "scored", shortPrefix.Decision);

// One request waits for cancellation while the other triggers a callback exception.
using var blocked = new BlockedRequestHandler();
var callbackError = new InvalidOperationException("Progress callback failed.");
try
{
    await detector.DetectAsync(new("https://example.invalid", "test-key", "test-model", Count: 2), (_, sample) =>
    {
        if (sample.State == "failed") throw callbackError;
    }, handler: blocked).WaitAsync(TimeSpan.FromSeconds(5));
    throw new InvalidOperationException("FAIL DetectAsync swallowed the callback exception.");
}
catch (InvalidOperationException ex) when (ex == callbackError) { }

if (failures > 0) return 1;
Console.WriteLine($"ok analyze={cases.Count} parse={parse.Count} requests={requests.Count} streams={streams.Count}");
return 0;

sealed class FixtureHandler(JsonNode response) : HttpMessageHandler
{
    protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var content = new StringContent((string)response["body"]!);
        content.Headers.ContentType = System.Net.Http.Headers.MediaTypeHeaderValue.Parse((string)response["content_type"]!);
        return Task.FromResult(new HttpResponseMessage((HttpStatusCode)(int)response["status"]!) { Content = content });
    }
}

sealed class BlockedRequestHandler : HttpMessageHandler
{
    private int sent;
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        if (Interlocked.Increment(ref sent) == 1)
            await Task.Delay(Timeout.Infinite, cancellationToken);
        return new HttpResponseMessage(HttpStatusCode.BadRequest);
    }
}
