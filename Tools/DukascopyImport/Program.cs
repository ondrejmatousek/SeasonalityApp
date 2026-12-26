using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.Data.Sqlite;

try
{
    string Arg(string key)
    {
        var index = Array.IndexOf(args, key);
        return index >= 0 && index + 1 < args.Length ? args[index + 1] : throw new ArgumentException("Missing " + key);
    }

    if (args.Contains("--self-test")) { RevisionChecks.Run(); return; }

    const string rule = "dukascopy-bid-ny17-h1-v1";
    var file = Path.GetFullPath(Arg("--database"));
    if (!File.Exists(file)) throw new InvalidOperationException("Restore the market database first.");
    await using var db = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = file, Mode = SqliteOpenMode.ReadWrite, ForeignKeys = true, Pooling = false }.ConnectionString);
    await db.OpenAsync();

    if (args.Contains("--import"))
    {
        var folder = Path.GetFullPath(Arg("--input"));
        var bytes = await File.ReadAllBytesAsync(Path.Combine(folder, "collection.json"));
        using var document = JsonDocument.Parse(bytes);
        var collection = document.RootElement;
        if (!collection.GetProperty("ready").GetBoolean() || collection.GetProperty("provider").GetString() != "Dukascopy" || collection.GetProperty("priceSide").GetString() != "BID" || collection.GetProperty("rule").GetString() != rule)
            throw new InvalidDataException("Invalid Dukascopy collection identity.");
        var observed = collection.GetProperty("observedAt").GetDateTimeOffset();
        if (observed < DateTimeOffset.UtcNow.AddHours(-6) || observed > DateTimeOffset.UtcNow.AddMinutes(1))
            throw new InvalidDataException("Dukascopy collection observation is stale or future.");
        using var registry = JsonDocument.Parse(await File.ReadAllBytesAsync("Tools/dukascopy-instruments.json"));
        var codes = registry.RootElement.GetProperty("fx").EnumerateArray().ToDictionary(i => i.GetString()!, i => i.GetString()![..3] + "-" + i.GetString()![3..]);
        foreach (var item in registry.RootElement.GetProperty("cfd").EnumerateObject()) codes.Add(item.Name, item.Value.GetString()!);
        var expected = codes.Keys.ToHashSet();
        var instruments = collection.GetProperty("instruments").EnumerateArray().ToArray();
        if (instruments.Length != expected.Count || !expected.SetEquals(instruments.Select(i => i.GetProperty("key").GetString()!)))
            throw new InvalidDataException("Expected every registered Dukascopy FX/CFD identity.");

        var bars = new List<RevisionPolicy.Bar>();
        var sources = 0;
        foreach (var instrument in instruments)
        {
            var key = instrument.GetProperty("key").GetString()!;
            if (instrument.GetProperty("symbol").GetString() != "DUKASCOPY:" + codes[key]) throw new InvalidDataException("Dukascopy symbol mismatch.");
            foreach (var source in instrument.GetProperty("evidence").EnumerateArray())
            {
                var relative = source.GetProperty("file").GetString()!;
                var path = Path.GetFullPath(Path.Combine(folder, relative));
                if (!path.StartsWith(folder + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Source path escaped collection.");
                var raw = await File.ReadAllBytesAsync(path);
                var hash = Hash(raw);
                if (hash != source.GetProperty("sha256").GetString()) throw new InvalidDataException("Original source hash changed.");
                sources++;
            }
            foreach (var (property, interval, duration) in new[] { ("h4", "H4", 14400), ("daily", "D1", 86400) })
            {
                long previous = 0;
                foreach (var bar in instrument.GetProperty(property).EnumerateArray())
                {
                    var start = bar.GetProperty("timestamp").GetInt64();
                    if (start <= previous || start % 3600 != 0 || bar.GetProperty("endTimestamp").GetInt64() != start + duration || start + duration > observed.ToUnixTimeSeconds() - 60)
                        throw new InvalidDataException("Invalid completed Dukascopy boundary.");
                    previous = start;
                    var prices = new[] { "open", "high", "low", "close", "volume" }.Select(p => decimal.Round(bar.GetProperty(p).GetDecimal(), 10)).ToArray();
                    if (prices[2] <= 0 || prices[2] > Math.Min(prices[0], prices[3]) || prices[1] < Math.Max(prices[0], prices[3]) || prices[4] < 0)
                        throw new InvalidDataException("Invalid Dukascopy OHLCV.");
                    bars.Add(new(key, interval, start, prices[0], prices[1], prices[2], prices[3], prices[4]));
                }
            }
        }

        await using (var schema = db.CreateCommand()) { schema.CommandText = RevisionPolicy.Schema; await schema.ExecuteNonQueryAsync(); }
        await using var tx = db.BeginTransaction();
        var id = Hash(bytes);
        var (inserted, revisionsObserved, revisionsRecorded) = RevisionPolicy.Commit(db, tx, id, observed, bars);
        await tx.CommitAsync();
        Console.WriteLine(JsonSerializer.Serialize(new { provider = "Dukascopy", receiptId = id, inserted, revisionsObserved, revisionsRecorded, revisionPolicy = "preserve-first-observation", observed, verifiedSources = sources }));
    }

    if (args.Contains("--export"))
    {
        var rows = new List<object>();
        await using var command = db.CreateCommand();
        command.CommandText = """
            SELECT b.Symbol,b.Interval,b.StartUnix,b.Open,b.High,b.Low,b.Close,b.Volume,b.CollectionId,c.ObservedAt
            FROM Bars b
            JOIN Collections c ON c.Id=b.CollectionId
            ORDER BY b.Symbol,b.Interval,b.StartUnix
            """;
        await using var reader = await command.ExecuteReaderAsync();
        while (await reader.ReadAsync())
            rows.Add(new { key = reader.GetString(0), interval = reader.GetString(1), timestamp = reader.GetInt64(2), open = reader.GetDecimal(3), high = reader.GetDecimal(4), low = reader.GetDecimal(5), close = reader.GetDecimal(6), volume = reader.GetDecimal(7), receiptId = reader.GetString(8), observedAt = reader.GetFieldValue<DateTimeOffset>(9) });
        var output = Path.GetFullPath(Arg("--output"));
        if (!output.StartsWith(Path.GetFullPath("artifacts") + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Private output required.");
        Directory.CreateDirectory(Path.GetDirectoryName(output)!);
        await File.WriteAllTextAsync(output, JsonSerializer.Serialize(new { schemaVersion = 1, provider = "Dukascopy", priceSide = "BID", rule, builtAt = DateTimeOffset.UtcNow, rows }));
        Console.WriteLine(JsonSerializer.Serialize(new { exported = rows.Count }));
    }
}
catch (Exception error)
{
    Console.Error.WriteLine(JsonSerializer.Serialize(new { failed = true, type = error.GetType().Name, reason = error.Message }));
    Environment.ExitCode = 1;
}

static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
