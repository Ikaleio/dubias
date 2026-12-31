using System.Buffers.Binary;
using System.Text.Json;
using System.Text.Json.Serialization;
using Wasmtime;

namespace Lmfpd;

public sealed partial class Detector
{
    private sealed record Scale(double[] Mean, [property: JsonPropertyName("scale")] double[] Divisor);
    private sealed record Features(double[] FeatureMean, double[] FeatureScale, double[][] NuisanceBasis,
        double[][] Centroids, double[][][] EnvironmentCentroids);
    private sealed record Bank(Features Hellinger, Features OrderedBlocks);
    private sealed record Blend(double Frequency, double Positional);
    private sealed record PositionHead(Scale[] Params, double[][] Weights, double[] Bias);
    private sealed record Ranker(Scale[] HeadParams, Scale[] FullParams, double[][] LdaWeights, double[] LdaBias,
        double[][][] References, Bank Bank, Blend Blend, PositionHead Positional);
    private sealed record Model(string Id, string DisplayName, string Family, string FamilyName, int ResponseCount);
    private sealed record Reference(string BuiltAt, Model[] Models);
    private sealed record Binding(string BaseSha256, string ReferenceSha256, string[] ModelIds);
    private sealed record Confidence(string Schema, string Method, Binding? Binding, double Tau, double? RerankTau,
        double? TransitionTau, string CalibrationRun);
    private sealed record Weights(string Schema, string BankBuiltAt, string[] ModelIds, double[] ResponseCounts,
        string BaseSha256, string SourceReferenceSha256, Ranker Ranker, Confidence? Calibration, string? CalibrationSha256,
        double[][]? Rerank, int RerankVersion, double[][]? ReplayExtra);

    private readonly ReplayIndex replayIndex;
    private readonly Weights data;
    private readonly Model[] models;
    private readonly Calibration? calibration;
    public string BuiltAt => data.BankBuiltAt;

    private Detector(Reference bank, Weights weights)
    {
        data = weights;
        models = bank.Models;
        if (weights.Schema != "shared-detector-v2" || models.Length == 0 || weights.BankBuiltAt != bank.BuiltAt
            || !models.Select(m => m.Id).SequenceEqual(weights.ModelIds)
            || !models.Select(m => (double)m.ResponseCount).SequenceEqual(weights.ResponseCounts))
            throw new InvalidDataException("The reference bank does not match its detector.");
        replayIndex = new(weights);
        var c = data.Calibration;
        var tau = data switch
        {
            { Rerank: null } => c?.Tau,
            { RerankVersion: 2 } => c?.TransitionTau,
            _ => c?.RerankTau
        };
        if (c is { Schema: "shared-confidence-v2", Method: "ranking-temperature", Binding: { } b }
            && tau is >= .001 and <= 1000 && b.BaseSha256 == data.BaseSha256
            && b.ReferenceSha256 == data.SourceReferenceSha256 && b.ModelIds.SequenceEqual(data.ModelIds))
            calibration = new(c.Method, c.CalibrationRun, tau.Value, data.CalibrationSha256);
    }

    private sealed class VectorReader(double[] values) : JsonConverter<double[]>
    {
        public override double[] Read(ref Utf8JsonReader reader, Type type, JsonSerializerOptions options)
        {
            using var doc = JsonDocument.ParseValue(ref reader);
            var item = doc.RootElement;
            if (item.ValueKind == JsonValueKind.Array) return item.Deserialize<double[]>()!;
            int offset = item.GetProperty("$f32").GetInt32(), length = item.GetProperty("n").GetInt32();
            return values.AsSpan(offset, length).ToArray();
        }

        public override void Write(Utf8JsonWriter writer, double[] value, JsonSerializerOptions options) =>
            throw new NotSupportedException();
    }

    /// <summary>Load a local reference directory without a network request or cache.</summary>
    public static Detector Load(string directory)
    {
        using var bank = File.OpenRead(Path.Combine(directory, "unified_bank.json"));
        using var detector = File.OpenRead(Path.Combine(directory, "shared_detector.bin"));
        return Load(bank, detector);
    }

    /// <summary>Read the bank metadata and shared-detector-v2 binary. Both streams stay open.</summary>
    public static Detector Load(Stream bank, Stream detector)
    {
        using var buffer = new MemoryStream();
        detector.CopyTo(buffer);
        var bytes = buffer.GetBuffer().AsSpan(0, checked((int)buffer.Length));
        if (bytes.Length < 4 || bytes.Length % 4 != 0) throw new InvalidDataException("Invalid detector size.");
        int length = BinaryPrimitives.ReadInt32LittleEndian(bytes);
        if (length <= 0 || length > bytes.Length - 4) throw new InvalidDataException("Invalid detector header.");
        // The payload after the aligned JSON header stores four separate byte planes of little-endian float32s.
        var payload = bytes[((length + 7) & ~3)..];
        int count = payload.Length / 4;
        var values = new double[count];
        for (int i = 0; i < count; i++)
        {
            var bits = payload[i] | payload[i + count] << 8 | payload[i + 2 * count] << 16 | payload[i + 3 * count] << 24;
            values[i] = BitConverter.Int32BitsToSingle(bits);
        }
        var options = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
            Converters = { new VectorReader(values) }
        };
        var weights = JsonSerializer.Deserialize<Weights>(bytes.Slice(4, length), options)!;
        return new(JsonSerializer.Deserialize<Reference>(bank, options)!, weights);
    }

    // Share compiled code only. Each call owns its store and Wasm memory.
    private static readonly Lazy<(Engine, Module)> Kernel = new(() =>
    {
        var engine = new Engine(new Config().WithFuelConsumption(true));
        using var stream = typeof(Detector).Assembly.GetManifestResourceStream("Lmfpd.rerank.wasm")!;
        return (engine, Module.FromStream(engine, "rerank", stream));
    });

    private void Rerank(double[] scores, int[][] samples, double[][] references)
    {
        var top = Enumerable.Range(0, scores.Length).OrderByDescending(i => scores[i]).Take(4).ToArray();
        int size = checked(1 + top.Sum(i => references[i].Length) + samples.Sum(row => 1 + row.Length));
        var (engine, module) = Kernel.Value;
        using var store = new Store(engine) { Fuel = 15_000_000_000 };
        store.SetLimits(memorySize: 64 * 1024 * 1024);
        var instance = new Instance(store, module);
        var memory = instance.GetMemory("memory")!;
        int offset = instance.GetFunction<int, int>("allocate")!(size);
        var input = memory.GetSpan<int>(offset, size);
        int pos = 0;
        input[pos++] = top.Length;
        foreach (var i in top)
            foreach (var n in references[i]) input[pos++] = checked((int)n);
        foreach (var sample in samples)
        {
            input[pos++] = sample.Length;
            sample.CopyTo(input[pos..]);
            pos += sample.Length;
        }
        int output = instance.GetFunction<int>(data.RerankVersion == 2 ? "adjust_v2" : "adjust")!();
        if (output == 0) throw new InvalidDataException("Invalid reference groups for shortlist ranking.");
        var delta = memory.GetSpan<double>(output, top.Length);
        for (int i = 0; i < top.Length; i++) scores[top[i]] += delta[i];
    }
}
