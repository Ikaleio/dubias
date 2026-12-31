namespace Lmfpd;

public sealed partial class Detector
{
    // Match the training-time block order in shared/positional.ts.
    private static double[][] Blocks(int[] samples)
    {
        static double[] Histogram(IEnumerable<int> bins, int count)
        {
            var values = Enumerable.Repeat(.5, count).ToArray();
            foreach (int bin in bins) values[bin]++;
            double total = values.Sum();
            return values.Select(v => Math.Sqrt(v / total)).ToArray();
        }
        var distribution = Histogram(samples.Select(v => v - 1), 355);
        var ordered = new List<double>(74);
        for (int block = 0, pos = 0; block < 4; block++)
        {
            int size = samples.Length / 4 + (block < samples.Length % 4 ? 1 : 0);
            ordered.AddRange(Histogram(samples.Skip(pos).Take(size).Select(v => (v - 1) * 16 / 355), 16));
            pos += size;
        }
        ordered.AddRange(Histogram(samples.Select(v => v % 10), 10));
        return [distribution, ordered.ToArray()];
    }

    private static double[] Position(int[] x)
    {
        var vector = new double[34 * 3];
        for (int i = 0; i < x.Length; i++)
        {
            double t = (i + .5) * 2 / x.Length - 1;
            double[] basis = [t, .5 * (3 * t * t - 1), .5 * (5 * Math.Pow(t, 3) - 3 * t)];
            for (int k = 0; k < 34; k++)
            {
                double weight = k < 24
                    ? Math.Exp(-.5 * Math.Pow((x[i] - (1 + k * 354.0 / 23)) / 20, 2))
                    : (x[i] % 10 == k - 24 ? 1 : 0);
                for (int j = 0; j < 3; j++) vector[3 * k + j] += weight * basis[j] / x.Length;
            }
        }
        return vector;
    }

    private static IEnumerable<double> Transitions(int[] digits, int bins)
    {
        var matrix = Enumerable.Repeat(.5, bins * bins).ToArray();
        for (int i = 1; i < digits.Length; i++) matrix[digits[i - 1] * bins + digits[i]]++;
        double total = matrix.Sum();
        double[] rows = new double[bins], columns = new double[bins];
        for (int i = 0; i < matrix.Length; i++)
        {
            matrix[i] /= total;
            rows[i / bins] += matrix[i];
            columns[i % bins] += matrix[i];
        }
        return matrix.Select((v, i) => v - rows[i / bins] * columns[i % bins]);
    }

    private static double[] SequenceFeatures(int[] x)
    {
        int n = x.Length;
        double m = x.Average(), sd = Math.Max(Math.Sqrt(x.Average(v => (v - m) * (v - m))), 1);
        var z = x.Select(v => (v - m) / sd).ToArray();
        var result = new List<double>(220);
        static double Share(int length, Func<int, bool> test) => (double)Enumerable.Range(0, length).Count(test) / length;
        foreach (int lag in new[] { 1, 2, 3, 5, 8, 13, 21, 34 })
        {
            int count = n - lag;
            if (count <= 0) throw new InvalidDataException(ScoringFailed);
            int Delta(int i) => x[i + lag] - x[i];
            result.AddRange([
                Enumerable.Range(0, count).Average(i => z[i + lag] * z[i]),
                Enumerable.Range(0, count).Average(i => Math.Abs(Delta(i))) / 355,
                Share(count, i => Delta(i) > 0), Share(count, i => Delta(i) == 0),
                Share(count, i => Math.Abs(Delta(i)) <= 5), Share(count, i => Math.Abs(Delta(i)) <= 20)
            ]);
        }
        result.AddRange(Transitions(x.Select(v => (v - 1) * 8 / 355).ToArray(), 8));
        result.AddRange(Transitions(x.Select(v => v % 10).ToArray(), 10));
        int Step(int i) => x[i + 1] - x[i];
        result.AddRange([
            Share(n - 2, i => Math.Sign(Step(i + 1)) == Math.Sign(Step(i))),
            Share(n - 2, i => Step(i + 1) == Step(i)),
            Share(n - 1, i => x[i] % 10 == x[i + 1] % 10),
            Share(n - 1, i => Math.Abs(z[i + 1] - z[i]) > 1),
            Share(n - 1, i => Math.Abs(z[i + 1] - z[i]) > 2)
        ]);
        var buckets = x.Select(v => (v - 1) * 16 / 355).ToArray();
        foreach (int width in new[] { 4, 8, 16 })
            result.Add(Enumerable.Range(0, n - width + 1)
                .Average(i => (double)buckets[i..(i + width)].Distinct().Count() / width));
        return result.ToArray();
    }
}
