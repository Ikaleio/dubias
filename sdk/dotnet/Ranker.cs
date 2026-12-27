namespace Lmfpd;

public sealed partial class Detector
{
    private static double Dot(double[] x, double[] y, double sum = 0)
    {
        for (int i = 0; i < x.Length; i++) sum += x[i] * y[i];
        return sum;
    }

    private static double Median(IEnumerable<double> input)
    {
        var x = input.Order().ToArray();
        return (x[x.Length / 2] + x[(x.Length - 1) / 2]) / 2;
    }

    private static double[] Standardize(double[] x)
    {
        double mean = x.Average();
        double sigma = Math.Max(Math.Sqrt(x.Average(v => (v - mean) * (v - mean))), 1e-12);
        return x.Select(v => (v - mean) / sigma).ToArray();
    }

    private static double[] ColumnScores(double[][] rows) =>
        Standardize(rows[0].Select((_, i) => rows.Average(row => row[i])).ToArray());

    private static double[] Unit(double[] x)
    {
        double len = Math.Max(Math.Sqrt(Dot(x, x)), 1e-12);
        return x.Select(v => v / len).ToArray();
    }

    private static double[] Transform(double[][] blocks, Scale[] scales, double[] weights) =>
        blocks.SelectMany((block, i) =>
            Unit(block.Select((v, j) => (v - scales[i].Mean[j]) / scales[i].Divisor[j]).ToArray())
                .Select(v => v * Math.Sqrt(weights[i]))).ToArray();

    private double[] Baseline(double[][] blocks)
    {
        static double[] Center(double[] x, Features f) =>
            x.Select((v, i) => (v - f.FeatureMean[i]) / f.FeatureScale[i]).ToArray();

        static double[] Project(double[] x, Features f)
        {
            var coefficients = f.NuisanceBasis.Select(row => Dot(x, row)).ToArray();
            var unit = Unit(x.Select((v, i) => v - coefficients.Select((c, j) => c * f.NuisanceBasis[j][i]).Sum()).ToArray());
            return Standardize(f.Centroids.Select(row => Dot(unit, row)).ToArray());
        }

        static double[] Mix(double[] x, double[] y) => x.Select((v, i) => .5 * v + .5 * y[i]).ToArray();
        var h = data.Ranker.Bank.Hellinger;
        var o = data.Ranker.Bank.OrderedBlocks;
        var marginal = Project(Center(blocks[0], h), h);
        var centered = Center(blocks[1], o);
        var raw = Unit(centered);
        var templates = Standardize(o.Centroids.Select((_, i) =>
            o.EnvironmentCentroids.Max(rows => Dot(raw, rows[i]))).ToArray());
        return Mix(marginal, Standardize(Mix(templates, Project(centered, o))));
    }

    private Candidate[] Ranking(int[][] samples)
    {
        var ranker = data.Ranker;
        double[] weights = [.75, .25];
        var blocks = samples.Select(Blocks).ToArray();
        var features = blocks.Select(b => Transform(b, ranker.FullParams, weights)).ToArray();
        var lda = ColumnScores(samples.Select(sample =>
        {
            var x = Transform(Blocks(sample[..Math.Min(128, sample.Length)]), ranker.HeadParams, weights);
            return Standardize(ranker.LdaWeights.Select((row, i) => Dot(row, x) + ranker.LdaBias[i]).ToArray());
        }).ToArray());
        var near = Standardize(ranker.References.Select(rows => Median(features.Select(x =>
        {
            double xx = Dot(x, x);
            return -rows.Select(row => Math.Max(0, xx + Dot(row, row) - 2 * Dot(x, row))).Order().Take(7).Average();
        }))).ToArray());
        var baseline = ColumnScores(blocks.Select(Baseline).ToArray());
        var frequency = Standardize(lda.Select((v, i) => .5 * v + .25 * near[i] + .25 * baseline[i]).ToArray());
        var head = ranker.Positional;
        var positional = ColumnScores(samples.Select((s, i) =>
        {
            var x = Transform([.. blocks[i], Position(s), SequenceFeatures(s)], head.Params, [.6, .15, .125, .125]);
            return Standardize(head.Weights.Select((row, j) => Dot(row, x, head.Bias[j])).ToArray());
        }).ToArray());
        var scores = frequency.Select((v, i) => ranker.Blend.Frequency * v + ranker.Blend.Positional * positional[i]).ToArray();
        if (samples.Length == 3 && data.Rerank != null && samples.All(s => s.Length >= 80))
            Rerank(scores, samples, data.Rerank);
        if (!scores.All(double.IsFinite)) throw new InvalidDataException("Non-finite ranking.");
        double[]? probabilities = null;
        if (samples.Length == 3 && calibration != null)
        {
            double max = scores.Max() * calibration.Tau;
            var exponentials = scores.Select(score => Math.Exp(score * calibration.Tau - max)).ToArray();
            double sum = exponentials.Sum();
            probabilities = exponentials.Select(w => w / sum).ToArray();
        }
        return models.Select((m, i) => new Candidate(m.Id, m.DisplayName, m.Family, m.FamilyName, scores[i], probabilities?[i]))
            .OrderByDescending(r => r.Score).ToArray();
    }
}
