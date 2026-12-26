using System.Text.Json;
using Microsoft.Data.Sqlite;

internal static class RevisionChecks
{
    public static void Run()
    {
        // In-memory only; never the stored database.
        using var db = new SqliteConnection("Data Source=:memory:");
        db.Open();
        int Scalar(string sql) { using var c = db.CreateCommand(); c.CommandText = sql; return Convert.ToInt32(c.ExecuteScalar()); }
        void Check(bool condition, string message) { if (!condition) throw new InvalidOperationException(message); }
        Scalar(RevisionPolicy.Schema);
        static RevisionPolicy.Bar B(string s, string i, long t, decimal o, decimal h, decimal l, decimal c, decimal v) => new(s, i, t, o, h, l, c, v);
        (int, int, int) Import(char receipt, bool rollback, params RevisionPolicy.Bar[] bars)
        {
            using var tx = db.BeginTransaction();
            var result = RevisionPolicy.Commit(db, tx, new string(receipt, 64), DateTimeOffset.UtcNow, bars);
            if (rollback) tx.Rollback(); else tx.Commit();
            return result;
        }
        // Different decimal scales of one value must not look like a revision.
        Check(Import('a', false, B("EURUSD", "H4", 14400, 10.0m, 12.00m, 8, 11, 100), B("XAUUSD", "D1", 86400, 10, 12, 8, 11, 100), B("GBPUSD", "H4", 14400, 10, 12, 8, 11, 100), B("USDJPY", "H4", 14400, 10, 12, 8, 11, 100)) == (4, 0, 0), "Initial bars must import");
        RevisionPolicy.Bar[] revised = [B("EURUSD", "H4", 14400, 9, 12, 8, 11, 101), B("XAUUSD", "D1", 86400, 10, 13, 8, 11, 100), B("GBPUSD", "H4", 14400, 10, 12, 7, 11, 100), B("USDJPY", "H4", 14400, 10, 12, 8, 10, 100), B("EURUSD", "H4", 28800, 11, 13, 9, 12, 100)];
        Check(Import('b', false, revised) == (1, 4, 4), "All OHLC revision types must be audited while new bars import");
        Check(Scalar($"SELECT COUNT(*) FROM Bars WHERE StartUnix<>28800 AND Open='10.0' AND High='12.0' AND Low='8.0' AND Close='11.0' AND Volume='100.0' AND CollectionId='{new string('a', 64)}'") == 4, "Original OHLCV and provenance must remain unchanged");
        Check(Scalar($"SELECT COUNT(*) FROM Revisions WHERE OriginalOpen='10.0' AND OriginalHigh='12.0' AND OriginalLow='8.0' AND OriginalClose='11.0' AND OriginalVolume='100.0' AND OriginalCollectionId='{new string('a', 64)}'") == 4, "Revision audit must capture original prices and provenance");
        Check(Scalar($"SELECT COUNT(*) FROM Revisions WHERE Symbol='EURUSD' AND RevisedOpen='9.0' AND RevisedHigh='12.0' AND RevisedLow='8.0' AND RevisedClose='11.0' AND RevisedVolume='101.0' AND CollectionId='{new string('b', 64)}'") == 1, "Revised evidence must be exact");
        Check(Import('b', false, revised) == (0, 4, 0), "Retry must not duplicate bars or revision records");
        Check(Import('c', false, B("EURUSD", "H4", 28800, 11, 13.000m, 9, 12, 999)) == (0, 0, 0), "Volume-only changes keep existing policy");
        Check(Import('d', true, B("EURUSD", "H4", 14400, 9, 12, 8, 11, 101), B("EURUSD", "H4", 43200, 11, 13, 9, 12, 100)) == (1, 1, 1), "Rollback fixture must exercise all insert types");
        Check(Scalar("SELECT COUNT(*) FROM Bars WHERE StartUnix=43200") == 0 && Scalar($"SELECT (SELECT COUNT(*) FROM Revisions WHERE CollectionId='{new string('d', 64)}')+(SELECT COUNT(*) FROM Collections WHERE Id='{new string('d', 64)}')") == 0, "A failure must roll back bars, revisions and receipt");
        Console.WriteLine(JsonSerializer.Serialize(new { passed = true, checks = "original OHLCV and provenance preserved; H4/D1 revisions audited; decimal scale; new bars; idempotent retry; volume-only policy; transaction rollback" }));
    }
}
