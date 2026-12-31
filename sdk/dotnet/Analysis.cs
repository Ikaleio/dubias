using System.Text;
using System.Text.RegularExpressions;

namespace Lmfpd;

public sealed record Output(string Text, int ExpectedCount);
public sealed record Candidate(string Model, string DisplayName, string Family, string FamilyName, double Score, double? Probability);
public sealed record Diagnostic(int Index, int ParsedNumbers, int MinimumNumbers, bool Accepted, int RawOutOfRangeCount);
public sealed record Calibration(string Method, string Run, double Tau, string? Sha256);
public sealed record Sequence(double Autocorrelation, double? SmallStepShare, bool ModelLike);
public sealed record ModelVersion(string BaseSha256);
public sealed record Evidence(string Label, string Reason, string Method, bool Insufficient = true, double? Threshold = null);
public sealed record Analysis(string Decision, string Prediction, string PredictionName, string FamilyPrediction,
    string FamilyPredictionName, Candidate[] Results, double? RankingScore, double? Probability, string ProbabilityStatus,
    string? ProbabilityScope, Calibration? Calibration, int UsedOutputs, Diagnostic[] Diagnostics, Sequence? Sequence,
    string Method, ModelVersion ModelVersion, Evidence Evidence)
{
    public Replay? Replay { get; init; }
}

public sealed partial class Detector
{
    /// <summary>Return the longest run of numbers 1–355. Letters split runs.</summary>
    public static int[] ParseNumbers(string text)
    {
        List<int> best = [], current = [];
        int end = 0;
        foreach (Match match in Regex.Matches(text, "[0-9]+"))
        {
            if (current.Count > 0 && text[end..match.Index].EnumerateRunes().Any(Rune.IsLetter))
            {
                if (current.Count > best.Count) best = current;
                current = [];
            }
            if (int.TryParse(match.ValueSpan, out var n) && n is >= 1 and <= 355) current.Add(n);
            end = match.Index + match.Length;
        }
        return (current.Count > best.Count ? current : best).ToArray();
    }

    private const string ScoringFailed = "Scoring failed. Check that the reference bank and detector files are valid.";
    private static int MinimumNumbers(int expected) => Math.Max(80, (int)Math.Ceiling(expected * .55));

    private Sequence Shape(int[][] samples)
    {
        var shapes = samples.Select(x =>
        {
            double mean = x.Average();
            double variance = x.Average(v => (v - mean) * (v - mean));
            var indices = Enumerable.Range(1, x.Length - 1);
            double correlation = variance == 0 ? 1 : indices.Average(i => (x[i] - mean) * (x[i - 1] - mean)) / variance;
            int Pairs(int d) => Math.Max(0, x.Length - d);
            double Close(int d) => Enumerable.Range(d, Pairs(d)).Count(i => Math.Abs(x[i] - x[i - d]) <= 20);
            double adjacent = Close(1);
            return (correlation, steps: adjacent / Pairs(1), pairs: (adjacent + Close(2) + Close(3)) / (Pairs(1) + Pairs(2) + Pairs(3)));
        }).ToArray();
        double a = Median(shapes.Select(s => s.correlation)), b = Median(shapes.Select(s => s.steps));
        bool modelLike = a <= -.23 || b <= .05 || Median(shapes.Select(s => s.pairs)) <= (data.Rerank == null ? .07 : .085);
        return new(a, double.IsNaN(b) ? null : b, modelLike);
    }

    /// <summary>Score one to three saved outputs. Only complete triples may receive calibrated probabilities.</summary>
    public Analysis Analyze(Output[] outputs, bool strict = false)
    {
        if (outputs is not { Length: >= 1 and <= 3 } || outputs.Any(o => o is not { Text: not null, ExpectedCount: > 0 }))
            throw new ArgumentException("Each input round must contain one to three outputs with text and a positive integer expected_count.");
        var samples = new List<int[]>();
        var diagnostics = outputs.Select((o, i) =>
        {
            var parsed = ParseNumbers(o.Text);
            int minimum = MinimumNumbers(o.ExpectedCount);
            // The CLI discards short replies and truncates overlong ones before computing diagnostics.
            if (parsed.Length < minimum) return new Diagnostic(i, 0, minimum, false, 0);
            int count = strict ? parsed.Length : Math.Min(parsed.Length, o.ExpectedCount);
            int outside = count < parsed.Length ? 0 : Regex.Matches(o.Text, "-?[0-9]+")
                .Count(m => !int.TryParse(m.ValueSpan, out int n) || n is < 1 or > 355);
            if (count >= minimum) samples.Add(parsed.Length > o.ExpectedCount ? parsed[..o.ExpectedCount] : parsed);
            return new Diagnostic(i, count, minimum, count >= minimum, outside);
        }).ToArray();
        var accepted = samples.ToArray();
        int used = accepted.Length;
        var sequence = used == 0 ? null : Shape(accepted);
        var scored = used == 3;
        var decision = used == 0 || strict && !scored ? "unscorable" :
            sequence?.ModelLike != true ? "not_model" : scored ? "scored" : "partial";
        var replay = replayIndex.Check(accepted, diagnostics);
        bool exact = replay != null && (replay.References.Any(m => m.Edits == 0) || replay.Pairs.Any(p => p.Edits == 0));
        var calibrated = decision == "scored" && !exact ? calibration : null;
        Evidence evidence = decision switch
        {
            "unscorable" => new("Not enough valid samples",
                $"Received {used}/3 valid samples. Three valid samples are required.", "complete-three-answers"),
            "not_model" => new("Not like a language model reply",
                "Consecutive numbers change differently from the language-model replies in the reference bank. Program-generated, sorted or shuffled numbers often do this. No ranking was produced.", "sequence-shape"),
            "partial" => new("Partial sample ranking",
                $"Ranked {used} valid sample{(used == 1 ? "" : "s")}. Confidence requires three valid samples.", "partial-sample-ranking"),
            _ when exact => new("Possible replay",
                "Repeated number sequences detected. Confidence is unavailable for this round.", "exact-replay"),
            _ when calibrated != null => new("Calibrated ranking",
                "Confidence is a closed-set probability within the reference bank.", "reference-calibrated-ranking"),
            _ => new("Uncalibrated ranking",
                "The confidence calibration does not match this detector. Confidence is unavailable.", "uncalibrated-ranking")
        };
        Candidate[] ranking = decision is "partial" or "scored" ? Ranking(accepted, calibrated) : [];
        var first = ranking.FirstOrDefault();
        string fallback = decision == "unscorable" ? "Not scored" : "Not a model reply";
        return new(decision, first?.Model ?? "", first?.DisplayName ?? fallback, first?.Family ?? "",
            first?.FamilyName ?? "", ranking, first?.Score, first?.Probability,
            calibrated == null ? "unavailable" : "reference_calibrated", calibrated == null ? null : "reference-closed-set",
            calibrated, used, diagnostics, sequence, decision == "partial" ? "shared-ranker-partial-v1" : "shared-detector-v2",
            new(data.BaseSha256), evidence) { Replay = replay };
    }
}
