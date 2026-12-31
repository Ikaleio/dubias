# lmfpd (.NET 10)

Score saved replies, generate challenges, or sample one round using Responses, Chat Completions, Messages or Gemini. Add a project reference to `sdk/dotnet/Lmfpd.csproj` in this checkout. The project embeds the shared challenge templates and WebAssembly reranker, using Wasmtime for execution.

## Score locally

Run from the repository root with three saved replies and the lengths requested by their challenges.

```csharp
using Lmfpd;

var detector = Detector.Load("data");
var analysis = detector.Analyze([
    new Output(reply1, 300),
    new Output(reply2, 311),
    new Output(reply3, 296)
]);
Console.WriteLine($"{analysis.Decision} {analysis.Prediction} {analysis.Probability}");
```

- `Detector.Load(directory)` reads `unified_bank.json` and `shared_detector.bin`. `Detector.Load(bankStream, detectorStream)` accepts the same data and leaves both streams open. The bank can be reduced to its `built_at` and `models` metadata. Keep both files from the same build. `detector.BuiltAt` identifies it.
- Loading is local. The SDK does not download, update or cache data. Reuse the detector between calls.
- `Analyze(outputs, strict: true)` requires three valid replies for a ranking. In relaxed mode, one or two valid replies can produce a partial ranking. Check `Analysis.Replay` before using `Probability`. Confidence requires three valid replies without exact replay. A candidate outside the reference bank cannot appear in the results.
- `Detector.ParseNumbers(text)` extracts the longest run of integers between 1 and 355.
- To match the shared JSON keys, pass `new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower }` to `System.Text.Json`.

## Challenges and sampling

`Detector.GenerateChallenges(count: 3)` generates one to three prompts with distinct lengths. `Detector.GenerateChallenge(300)` chooses a random template with a specific length from 292 to 332. Neither method sends a request.

```csharp
var config = new DetectConfig(baseUrl, apiKey, model);
var result = await detector.DetectAsync(config,
    (index, sample) => Console.WriteLine($"{index} {sample.State} {sample.Count}"),
    cancellationToken: cancellationToken);
```

`DetectAsync` and `Detector.RequestSampleAsync(config, challenge)` send requests that may incur provider charges. The default handler disables redirects. A custom caller-owned `HttpMessageHandler` must also disable redirects. `Detector.BuildRequest(config, prompt)` only prepares a request. Keep its authentication headers and sample text out of logs.

`System.Text.Json` omits `ApiKey` when writing a `DetectConfig`. Supply the key again when loading a saved configuration.

`DetectConfig` defaults to streaming Responses, three concurrent requests and a 120-second timeout for the first SSE byte or parsed JSON response. Use a cancellation token to bound the entire round. If the token is already cancelled, `DetectAsync` returns an empty round without invoking the progress callback. Request failures are reported in `Sample.Error`. Check `DetectResult.Error` before using the ranking.

## Conformance

Run from the repository root. The runner compares every shared fixture, including all candidate scores and probabilities, and serves recorded HTTP responses in memory.

```sh
dotnet build sdk/dotnet -c Release
dotnet run --project sdk/dotnet/Conformance -c Release -- sdk/conformance data
```
