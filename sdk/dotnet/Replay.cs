namespace Lmfpd;

public sealed record ReferenceMatch(int Sample, string Model, int ReplyLength, int ReferenceLength, int Edits);
public sealed record SamplePair(int A, int B, int Length, int Edits);

/// <summary>Sample numbers start at 1. Zero edits means an exact match through the shorter sequence.</summary>
public sealed record Replay(ReferenceMatch[] References, SamplePair[] Pairs);

public sealed partial class Detector
{
    private sealed class ReplayIndex
    {
        private readonly List<(string Model, ReadOnlyMemory<double> Numbers)> rows = [];
        private readonly Dictionary<uint, List<int>> blocks = [];
        private int longest;

        public ReplayIndex(Weights weights)
        {
            var packed = weights.Rerank ?? [];
            for (int model = 0; model < packed.Length; model++)
            {
                var row = packed[model];
                for (int pos = 1; pos < row.Length;)
                {
                    int n = (int)row[pos++];
                    if (n < 80 || n > row.Length - pos) throw new InvalidDataException("Invalid replay reference length.");
                    Add(weights.ModelIds[model], row.AsMemory(pos, n));
                    pos += n;
                }
            }
            foreach (var row in weights.ReplayExtra ?? [])
            {
                if (row.Length < 81 || (uint)row[0] >= weights.ModelIds.Length)
                    throw new InvalidDataException("Invalid replay reference.");
                Add(weights.ModelIds[(int)row[0]], row.AsMemory(1));
            }
        }

        private static uint Key(ReadOnlySpan<double> seq)
        {
            uint hash = 0;
            foreach (var x in seq[..8]) hash = unchecked(hash * 357 + (uint)x);
            return hash;
        }

        private void Add(string model, ReadOnlyMemory<double> seq)
        {
            int id = rows.Count;
            rows.Add((model, seq));
            longest = Math.Max(longest, seq.Length);
            // At least one of k+1 disjoint blocks survives k edits.
            for (int i = 0; i <= seq.Length / 50; i++)
            {
                var key = Key(seq.Span[(8 * i)..]);
                if (!blocks.TryGetValue(key, out var ids)) blocks[key] = ids = [];
                ids.Add(id);
            }
        }

        // Banded edit distance from the start until either sequence is consumed.
        private static int Distance(ReadOnlySpan<double> a, ReadOnlySpan<double> b)
        {
            int n = Math.Min(a.Length, b.Length);
            if (n < 80) return -1;
            int k = n / 50, p = 0;
            while (p < n && a[p] == b[p]) p++;
            if (p == n) return 0;
            int x = Math.Min(a.Length, n + k) - p, y = Math.Min(b.Length, n + k) - p;
            int inf = k + 1, tail = inf;
            int[] prev = new int[y + 1], curr = new int[y + 1];
            for (int j = 0; j <= Math.Min(k, y); j++) prev[j] = j;
            for (int i = 1; i <= x; i++)
            {
                int lo = Math.Max(1, i - k), hi = Math.Min(y, i + k);
                curr[lo - 1] = Math.Min(i, inf);
                if (i + k <= y) prev[hi] = inf;
                int best = inf;
                for (int j = lo; j <= hi; j++)
                {
                    int sub = prev[j - 1] + (a[p + i - 1] == b[p + j - 1] ? 0 : 1);
                    curr[j] = Math.Min(sub, 1 + Math.Min(curr[j - 1], prev[j]));
                    best = Math.Min(best, curr[j]);
                }
                if (hi == y) tail = Math.Min(tail, curr[y]);
                if (i == x) tail = Math.Min(tail, best);
                if (best > k) break;
                (prev, curr) = (curr, prev);
            }
            return tail <= k ? tail : -1;
        }

        private ReferenceMatch? Lookup(double[] seq, int sample)
        {
            if (seq.Length < 80) return null;
            int k = Math.Min(seq.Length, longest) / 50, bestId = rows.Count;
            HashSet<int> seen = [];
            ReferenceMatch? winner = null;
            for (int p = 0; p <= 9 * k; p++)
            {
                if (!blocks.TryGetValue(Key(seq.AsSpan(p)), out var ids)) continue;
                foreach (int id in ids)
                {
                    if (!seen.Add(id)) continue;
                    var (model, numbers) = rows[id];
                    int edits = Distance(seq, numbers.Span);
                    if (edits < 0 || winner != null && (edits > winner.Edits || edits == winner.Edits && id >= bestId)) continue;
                    bestId = id;
                    winner = new(sample, model, seq.Length, numbers.Length, edits);
                }
            }
            return winner;
        }

        public Replay? Check(int[][] accepted, Diagnostic[] diagnostics)
        {
            var samples = accepted.Select(a => Array.ConvertAll(a, x => (double)x)).ToArray();
            var indices = diagnostics.Where(d => d.Accepted).Select(d => d.Index + 1).ToArray();
            List<ReferenceMatch> references = [];
            List<SamplePair> pairs = [];
            for (int i = 0; i < samples.Length; i++)
            {
                if (Lookup(samples[i], indices[i]) is { } match) references.Add(match);
                for (int j = i + 1; j < samples.Length; j++)
                {
                    int edits = Distance(samples[i], samples[j]);
                    if (edits >= 0) pairs.Add(new(indices[i], indices[j], Math.Min(samples[i].Length, samples[j].Length), edits));
                }
            }
            return references.Count + pairs.Count == 0 ? null : new([.. references], [.. pairs]);
        }
    }
}
