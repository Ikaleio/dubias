using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace Lmfpd;

/// <summary>Timeout counts seconds until the first SSE byte or the complete JSON response. Zero disables the timer.</summary>
public sealed record DetectConfig(string BaseUrl,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWriting)] string ApiKey,
    string Model, string Api = "responses", bool Stream = true,
    string? Effort = null, string ServiceTier = "default", double Timeout = 120, bool Strict = false,
    int Count = 3, int Parallel = 3)
{
    public override string ToString() => $"DetectConfig({Api}, {Model})";
}

/// <summary>Contains authentication headers. Keep the request out of logs.</summary>
public sealed record Request(string Url, Dictionary<string, string> Headers, Dictionary<string, object> Body);

public sealed partial class Detector
{
    private static string Endpoint(DetectConfig config)
    {
        if (string.IsNullOrWhiteSpace(config.BaseUrl) || string.IsNullOrWhiteSpace(config.Model)
            || string.IsNullOrWhiteSpace(config.ApiKey))
            throw new ArgumentException("base_url, api_key, and model are required.");
        if (config.Api is not ("responses" or "chat_completions" or "messages" or "gemini"))
            throw new ArgumentException("api must be responses, chat_completions, messages, or gemini.");
        if (config.ServiceTier is not ("default" or "flex" or "fast" or "ultrafast"))
            throw new ArgumentException("service_tier must be flex, default, fast, or ultrafast.");
        if (config.Count is < 1 or > 3) throw new ArgumentException("count must be an integer from 1 to 3.");
        if (config.Parallel is < 1 or > 3) throw new ArgumentException("parallel must be an integer from 1 to 3.");
        if (config.Timeout != 0 && config.Timeout is not (>= .001 and <= 2147483.647))
            throw new ArgumentException("timeout must be 0 (no timeout) or between 0.001 and 2147483.647 seconds.");
        if (config.Strict && config.Count != 3) throw new ArgumentException("strict requires count 3.");

        if (!Uri.TryCreate(config.BaseUrl.Trim(), UriKind.Absolute, out var uri) || uri.Host.Length == 0)
            throw new ArgumentException("Base URL must be a valid HTTP or HTTPS URL.");
        if (uri.Scheme is not ("http" or "https") || uri.UserInfo != "" || uri.Fragment != ""
            || uri.Query != "" && config.Api != "gemini")
            throw new ArgumentException("Base URL must use HTTP or HTTPS without credentials, a query, or a fragment.");
        string origin = uri.GetLeftPart(UriPartial.Authority);
        string path = uri.AbsolutePath.TrimEnd('/');
        bool known = Regex.IsMatch(path, @"/(responses|messages|chat/completions)\z");
        bool gemini = Regex.IsMatch(path, @":(generateContent|streamGenerateContent)\z");
        if (config.Api == "gemini")
        {
            string model = Regex.Replace(config.Model.Trim(), "^models/", "");
            if (!Regex.IsMatch(model, @"^[A-Za-z0-9][A-Za-z0-9_.-]*\z"))
                throw new ArgumentException("Use a Gemini model ID, optionally prefixed with models/.");
            var full = Regex.Match(path, @"^(.*?/models)/([^/]+):(generateContent|streamGenerateContent)\z");
            if (uri.Query != "" && !(full.Success && full.Groups[3].Value == "streamGenerateContent" && uri.Query == "?alt=sse"))
                throw new ArgumentException("Gemini streaming endpoints only accept the query ?alt=sse.");
            if (full.Success)
            {
                if (full.Groups[2].Value != model)
                    throw new ArgumentException("The Gemini endpoint model does not match the configured model.");
                path = full.Groups[1].Value;
            }
            else if (gemini || known) throw new ArgumentException("The endpoint does not match the Gemini API.");
            if (path == "") path = "/v1beta";
            if (!path.EndsWith("/models", StringComparison.Ordinal)) path += "/models";
            return origin + path + "/" + model + (config.Stream ? ":streamGenerateContent?alt=sse" : ":generateContent");
        }
        string suffix = config.Api == "chat_completions" ? "/chat/completions" : "/" + config.Api;
        if (gemini || known && !path.EndsWith(suffix, StringComparison.Ordinal))
            throw new ArgumentException("The endpoint in --baseurl does not match --api.");
        return origin + (path == "" ? "/v1" : path) + (known ? "" : suffix);
    }

    private static Dictionary<string, object> GeminiBody(DetectConfig config, string prompt)
    {
        var body = new Dictionary<string, object>
        {
            ["contents"] = new[] { new { role = "user", parts = new[] { new { text = prompt } } } }
        };
        var effort = config.Effort?.Trim().ToLowerInvariant();
        if (effort is not (null or "" or "default"))
        {
            object thinkingConfig = effort switch
            {
                "minimal" or "low" or "medium" or "high" or "xhigh" => new { thinkingLevel = effort.ToUpperInvariant() },
                "none" => new { thinkingBudget = 0 },
                "-1" => new { thinkingBudget = -1 },
                _ when int.TryParse(effort, NumberStyles.None, CultureInfo.InvariantCulture, out int budget) =>
                    new { thinkingBudget = budget },
                _ => throw new ArgumentException("Use a Gemini thinking level (minimal, low, medium, high, xhigh) or a numeric thinking budget.")
            };
            // Keep Gemini's camelCase keys even when callers serialize the request with SnakeCaseLower.
            body["generationConfig"] = JsonSerializer.SerializeToElement(new { thinkingConfig });
        }
        if (config.ServiceTier == "ultrafast")
            throw new ArgumentException("Gemini API service tiers are default, flex, and priority (fast).");
        if (config.ServiceTier != "default") body["service_tier"] = config.ServiceTier == "fast" ? "priority" : "flex";
        return body;
    }

    /// <summary>Build the exact HTTP request for one prompt without sending it.</summary>
    public static Request BuildRequest(DetectConfig config, string prompt)
    {
        var url = Endpoint(config);
        var headers = new Dictionary<string, string>
        {
            ["Content-Type"] = "application/json",
            ["Accept"] = config.Stream ? "text/event-stream" : "application/json"
        };
        if (new Uri(url).Host == "opencode.ai") headers["x-opencode-session"] = $"ses_{Guid.NewGuid()}";
        var key = config.ApiKey.Trim();
        if (config.Api == "gemini")
        {
            headers["x-goog-api-key"] = key;
            return new(url, headers, GeminiBody(config, prompt));
        }

        var model = config.Model.Trim();
        var body = new Dictionary<string, object>
        {
            ["model"] = model, ["stream"] = config.Stream,
            [config.Api == "responses" ? "input" : "messages"] = new[] { new { role = "user", content = prompt } }
        };
        if (config.ServiceTier != "default")
            body[config.Api == "messages" ? "speed" : "service_tier"] = config.ServiceTier;
        var effort = config.Effort;
        bool reasoning = effort is not (null or "" or "default");
        if (config.Api == "messages")
        {
            headers["x-api-key"] = key;
            headers["anthropic-version"] = "2023-06-01";
            if (config.ServiceTier != "default") headers["anthropic-beta"] = "fast-mode-2026-02-01";
            body["max_tokens"] = 8192;
            if (effort == "none") body["thinking"] = new { type = "disabled" };
            else if (reasoning)
            {
                body["thinking"] = new { type = "adaptive" };
                body["output_config"] = new { effort };
            }
        }
        else
        {
            headers["Authorization"] = "Bearer " + key;
            if (config.Api == "responses")
            {
                body["store"] = false;
                if (reasoning) body["reasoning"] = new { effort };
            }
            else
            {
                if (effort == "none" && model.StartsWith("openpangu-", StringComparison.OrdinalIgnoreCase))
                    body["chat_template_kwargs"] = new { thinking = false };
                else if (reasoning) body["reasoning_effort"] = effort!;
                if (config.Stream) body["stream_options"] = new { include_usage = true };
            }
        }
        return new(url, headers, body);
    }
}
