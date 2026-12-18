using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;

namespace Lmfpd;

public sealed record Challenge(string Id, string Prompt, int ExpectedCount);

public sealed partial class Detector
{
    private sealed record Language(string Space, string[] Openings, string[] Actions, string Request,
        string Rules, string[] Endings, string[] Separators, string Start);

    private static readonly Lazy<Language[]> Languages = new(() =>
    {
        using var resource = typeof(Detector).Assembly.GetManifestResourceStream("Lmfpd.templates.json")!;
        using var templates = JsonDocument.Parse(resource);
        return templates.RootElement.GetProperty("languages").Deserialize<Language[]>(JsonSerializerOptions.Web)!;
    });

    /// <summary>Generate a random challenge asking for a specific number of integers from 292 to 332.</summary>
    public static Challenge GenerateChallenge(int expectedCount) => CreateChallenge(expectedCount, 1);

    private static Challenge CreateChallenge(int expectedCount, int index)
    {
        if (expectedCount is < 292 or > 332) throw new ArgumentOutOfRangeException(nameof(expectedCount));
        static T Pick<T>(T[] values) => values[RandomNumberGenerator.GetInt32(values.Length)];
        var language = Pick(Languages.Value);
        var request = language.Request.Replace("{action}", Pick(language.Actions))
            .Replace("{count}", expectedCount.ToString(CultureInfo.InvariantCulture));
        var prompt = string.Join(language.Space, Pick(language.Openings), request, language.Rules,
            Pick(language.Endings), Pick(language.Separators), language.Start);
        return new($"probe-{index}-{Guid.NewGuid()}", prompt, expectedCount);
    }

    /// <summary>Generate one to three challenges with distinct requested lengths.</summary>
    public static Challenge[] GenerateChallenges(int count = 3)
    {
        if (count is < 1 or > 3) throw new ArgumentException("count must be an integer from 1 to 3.");
        var lengths = Enumerable.Range(292, 41).ToList();
        var result = new Challenge[count];
        for (int i = 0; i < count; i++)
        {
            int index = RandomNumberGenerator.GetInt32(lengths.Count);
            result[i] = CreateChallenge(lengths[index], i + 1);
            lengths.RemoveAt(index);
        }
        return result;
    }
}
