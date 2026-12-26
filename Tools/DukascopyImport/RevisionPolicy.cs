using Microsoft.Data.Sqlite;

// Provider corrections are audit evidence. Published bars retain their first observation.
// Decimals are stored as canonical text by Microsoft.Data.Sqlite, so text comparison equals numeric comparison.
internal static class RevisionPolicy
{
    public const string Schema = """
            CREATE TABLE IF NOT EXISTS Collections(Id TEXT NOT NULL PRIMARY KEY,ObservedAt TEXT NOT NULL,ReceivedAt TEXT NOT NULL) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS Bars(
                Symbol TEXT NOT NULL,Interval TEXT NOT NULL CHECK(Interval IN('H4','D1')),StartUnix INTEGER NOT NULL,
                Open TEXT NOT NULL,High TEXT NOT NULL,Low TEXT NOT NULL,Close TEXT NOT NULL,Volume TEXT NOT NULL,
                CollectionId TEXT NOT NULL REFERENCES Collections(Id),PRIMARY KEY(Symbol,Interval,StartUnix)) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS Revisions(
                CollectionId TEXT NOT NULL REFERENCES Collections(Id),Symbol TEXT NOT NULL,Interval TEXT NOT NULL,StartUnix INTEGER NOT NULL,
                OriginalCollectionId TEXT NOT NULL REFERENCES Collections(Id),
                OriginalOpen TEXT NOT NULL,OriginalHigh TEXT NOT NULL,OriginalLow TEXT NOT NULL,OriginalClose TEXT NOT NULL,OriginalVolume TEXT NOT NULL,
                RevisedOpen TEXT NOT NULL,RevisedHigh TEXT NOT NULL,RevisedLow TEXT NOT NULL,RevisedClose TEXT NOT NULL,RevisedVolume TEXT NOT NULL,
                RecordedAt TEXT NOT NULL,PRIMARY KEY(CollectionId,Symbol,Interval,StartUnix),
                FOREIGN KEY(Symbol,Interval,StartUnix) REFERENCES Bars(Symbol,Interval,StartUnix)) WITHOUT ROWID;
        """;
    private const string Changed = "(b.Open<>i.Open OR b.High<>i.High OR b.Low<>i.Low OR b.Close<>i.Close)";
    private const string Same = "b.Symbol=i.Symbol AND b.Interval=i.Interval AND b.StartUnix=i.StartUnix";

    public sealed record Bar(string Symbol, string Interval, long StartUnix, decimal Open, decimal High, decimal Low, decimal Close, decimal Volume);

    // The caller owns the transaction, so a later failure undoes everything.
    public static (int inserted, int observed, int recorded) Commit(SqliteConnection db, SqliteTransaction tx, string id, DateTimeOffset observedAt, IEnumerable<Bar> bars)
    {
        int Run(string sql, params (string, object)[] values)
        {
            using var command = db.CreateCommand();
            command.Transaction = tx; command.CommandText = sql;
            foreach (var (name, value) in values) command.Parameters.AddWithValue(name, value);
            return command.ExecuteNonQuery();
        }
        Run("CREATE TEMP TABLE IF NOT EXISTS Incoming(Symbol TEXT,Interval TEXT,StartUnix INTEGER,Open TEXT,High TEXT,Low TEXT,Close TEXT,Volume TEXT,PRIMARY KEY(Symbol,Interval,StartUnix)); DELETE FROM Incoming;");
        using (var insert = db.CreateCommand())
        {
            insert.Transaction = tx; insert.CommandText = "INSERT INTO Incoming VALUES($s,$i,$t,$o,$h,$l,$c,$v)";
            var p = new[] { "$s", "$i", "$t", "$o", "$h", "$l", "$c", "$v" }.Select(name => insert.Parameters.Add(new SqliteParameter { ParameterName = name })).ToArray();
            foreach (var b in bars)
            {
                object[] values = [b.Symbol, b.Interval, b.StartUnix, b.Open, b.High, b.Low, b.Close, b.Volume];
                for (var n = 0; n < p.Length; n++) p[n].Value = values[n];
                insert.ExecuteNonQuery();
            }
        }
        var now = DateTimeOffset.UtcNow;
        Run("INSERT OR IGNORE INTO Collections VALUES($id,$observed,$now)", ("$id", id), ("$observed", observedAt), ("$now", now));
        using var count = db.CreateCommand();
        count.Transaction = tx; count.CommandText = $"SELECT COUNT(*) FROM Incoming i JOIN Bars b ON {Same} WHERE {Changed}";
        var observed = Convert.ToInt32(count.ExecuteScalar());
        var recorded = Run($"""
            INSERT OR IGNORE INTO Revisions SELECT $id,b.Symbol,b.Interval,b.StartUnix,b.CollectionId,b.Open,b.High,b.Low,b.Close,b.Volume,i.Open,i.High,i.Low,i.Close,i.Volume,$now
            FROM Incoming i JOIN Bars b ON {Same} WHERE {Changed}
            """, ("$id", id), ("$now", now));
        var inserted = Run($"INSERT INTO Bars SELECT i.*,$id FROM Incoming i WHERE NOT EXISTS(SELECT 1 FROM Bars b WHERE {Same})", ("$id", id));
        return (inserted, observed, recorded);
    }
}
