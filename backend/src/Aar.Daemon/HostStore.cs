using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Aar.Contracts;
using Microsoft.Data.Sqlite;

namespace Aar.Daemon;

internal sealed class HostError(int status, string code, object? current = null) : Exception(code)
{
    public int Status => status;
    public object? Current => current;
}

internal record Change(Guid ExpectedSubjectId, long ExpectedRevision, Guid ChangeId);
internal record Save(Guid ExpectedSubjectId, long ExpectedRevision, Guid ChangeId, CredentialReference[] Credentials)
    : Change(ExpectedSubjectId, ExpectedRevision, ChangeId);
internal record Mode(Guid ExpectedSubjectId, long ExpectedRevision, Guid ChangeId, bool Enabled)
    : Change(ExpectedSubjectId, ExpectedRevision, ChangeId);
internal record State(Guid? Id, HostConfiguration? Config, string? Error);

internal sealed partial class HostStore(HostPaths paths)
{
    readonly string path = paths.Database;
    readonly object gate = new();
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        AllowDuplicateProperties = false
    };

    static bool Valid(CredentialReference[] credentials) =>
        credentials is { Length: <= 256 } &&
        credentials.All(c => c != null && new[] { c.Key, c.Provider, c.ReferenceId, c.Label }
            .All(v => !string.IsNullOrWhiteSpace(v) && v.Length <= 256 && !v.Any(char.IsControl))) &&
        credentials.DistinctBy(c => c.Key).Count() == credentials.Length;

    static bool ReadOnly(string location) =>
        !Directory.Exists(location) && (File.GetAttributes(location) & FileAttributes.ReadOnly) != 0
        || !OperatingSystem.IsWindows() && (File.GetUnixFileMode(location) &
            (UnixFileMode.UserWrite | UnixFileMode.GroupWrite | UnixFileMode.OtherWrite)) == 0;

    // Mode bits alone do not catch ACLs or a read-only mount. Probe once at startup.
    bool writeDenied;

    void CheckDirectoryAccess()
    {
        if (ReadOnly(paths.Data)) return;
        try
        {
            using var probe = new FileStream(Path.Combine(paths.Data, Path.GetRandomFileName()),
                FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
        }
        catch (UnauthorizedAccessException) { writeDenied = true; }
        catch (IOException) { writeDenied = true; }
    }

    static SqliteConnection Open(string file, SqliteOpenMode mode)
    {
        var db = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = file, Mode = mode, Pooling = false, DefaultTimeout = 2
        }.ConnectionString);
        try { db.Open(); return db; }
        catch { db.Dispose(); throw; }
    }

    static object? Sql(SqliteConnection db, string sql, params object[] values)
    {
        using var cmd = db.CreateCommand();
        cmd.CommandText = sql;
        for (int i = 0; i < values.Length; i++) cmd.Parameters.AddWithValue("$" + i, values[i]);
        return cmd.ExecuteScalar();
    }

    static void Initialize(string file)
    {
        using var db = Open(file, SqliteOpenMode.ReadWriteCreate);
        using var tx = db.BeginTransaction();
        var initial = JsonSerializer.Serialize(new HostConfiguration(0, 0, false, [], new()), Json);
        Sql(db, """
            CREATE TABLE IF NOT EXISTS faults(id TEXT PRIMARY KEY, label TEXT NOT NULL, fault TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS host(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                subject TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS releases(revision INTEGER PRIMARY KEY, payload TEXT NOT NULL,
                change_id TEXT UNIQUE, fingerprint TEXT);
            INSERT OR IGNORE INTO host VALUES(1,$0,0,$1);
            INSERT OR IGNORE INTO releases VALUES(0,$1,NULL,NULL);
            """, Guid.NewGuid().ToString(), initial);
        tx.Commit();
    }

    static HostConfiguration? Decode(string? payload, long revision)
    {
        if (payload == null) return null;
        try
        {
            var config = JsonSerializer.Deserialize<HostConfiguration>(payload, Json);
            return config != null && config.Revision == revision && config.LastKnownGoodRevision == revision
                && Valid(config.Credentials) && config.PanelOverrides != null ? config : null;
        }
        catch (JsonException) { return null; }
    }

    static State Load(SqliteConnection db, bool readOnly)
    {
        if (Sql(db, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name IN ('host','releases')") is not 2L
            || !Guid.TryParse(Sql(db, "SELECT subject FROM host") as string, out var subject))
            return new(null, null, "storage_corrupt");

        var pointer = Sql(db, "SELECT revision FROM host");
        var payload = Sql(db, "SELECT payload FROM host") as string;

        // The mutable host pointer can lag or be corrupt. Reserve every published revision,
        // even if its snapshot is unreadable, and recover from the newest valid one.
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT revision,payload FROM releases ORDER BY revision DESC";
        using var rows = cmd.ExecuteReader();
        long? head = null;
        while (rows.Read())
        {
            var revision = rows.GetInt64(0);
            head ??= revision;
            var snapshot = rows.GetValue(1) as string;
            var config = Decode(snapshot, revision);
            if (config == null) continue;

            var healthy = pointer is long current && current == head && revision == head && payload == snapshot;
            return new(subject, config with { Revision = head.Value },
                readOnly ? "storage_readonly" : healthy ? null : "config_corrupt");
        }
        return new(subject, null, readOnly ? "storage_readonly" : "config_corrupt");
    }

    static string Failure(Exception ex) => ex switch
    {
        SqliteException { SqliteErrorCode: 11 or 26 } => "storage_corrupt",
        SqliteException { SqliteErrorCode: 8 or 3 } or UnauthorizedAccessException => "storage_readonly",
        _ => "storage_unavailable"
    };

    static bool StorageFailure(Exception ex) => ex is SqliteException or IOException or UnauthorizedAccessException;

    public State Start()
    {
        lock (gate)
        {
            try
            {
                Directory.CreateDirectory(paths.Data);
                CheckDirectoryAccess();
                if (!writeDenied && !ReadOnly(paths.Data))
                {
                    if (!File.Exists(path)) Initialize(path);
                    else if (!ReadOnly(path) && new FileInfo(path).Length > 0)
                    {
                        // A hot rollback journal needs a writable connection after an interrupted commit.
                        using var db = Open(path, SqliteOpenMode.ReadWrite);
                        Sql(db, "SELECT count(*) FROM sqlite_master");
                    }
                }
                return Read();
            }
            catch (Exception ex) when (StorageFailure(ex)) { return new(null, null, Failure(ex)); }
        }
    }

    public State Read()
    {
        lock (gate)
        {
            try
            {
                var readOnly = writeDenied || ReadOnly(paths.Data);
                if (!File.Exists(path)) return new(null, null, readOnly ? "storage_readonly" : "storage_unavailable");
                readOnly |= ReadOnly(path);
                if (new FileInfo(path).Length == 0) return new(null, null, "storage_corrupt");
                using var db = Open(path, SqliteOpenMode.ReadOnly);
                using var tx = db.BeginTransaction(deferred: true);
                if (Sql(db, "PRAGMA quick_check") as string != "ok") return new(null, null, "storage_corrupt");
                return Load(db, readOnly);
            }
            catch (Exception ex) when (StorageFailure(ex)) { return new(null, null, Failure(ex)); }
        }
    }

    public HostConfiguration RequireHealthy()
    {
        var state = Read();
        if (state.Error != null) throw new HostError(503, state.Error);
        return state.Config!;
    }

    public HostConfiguration Publish(string action, Change change,
        Func<HostConfiguration, HostConfiguration> apply, Action<AssemblyState>? recover = null)
    {
        if (change.ExpectedSubjectId == Guid.Empty || change.ChangeId == Guid.Empty || change.ExpectedRevision < 0 ||
            change is Save save && !Valid(save.Credentials)) throw new HostError(400, "invalid_request");
        var fingerprint = Convert.ToHexString(SHA256.HashData(
            JsonSerializer.SerializeToUtf8Bytes(new { action, body = (object)change }, Json)));
        var key = change.ChangeId.ToString();
        lock (gate)
        {
            try
            {
                var state = Read();
                if (state.Error != null && state.Error != "config_corrupt") throw new HostError(503, state.Error);
                using var db = Open(path, SqliteOpenMode.ReadWrite);
                using var tx = db.BeginTransaction();
                state = Load(db, false);
                if (state.Config is not {} current || state.Error != null && action != "restore")
                    throw new HostError(503, state.Error ?? "config_corrupt");
                // Rebuilding storage resets revision numbers. Never replay a receipt across subjects.
                if (state.Id != change.ExpectedSubjectId)
                    throw new HostError(409, "subject_changed");
                if (Sql(db, "SELECT fingerprint FROM releases WHERE change_id=$0", key) is string previous)
                {
                    if (previous != fingerprint) throw new HostError(409, "change_id_reused", current);
                    return Decode(Sql(db, "SELECT payload FROM releases WHERE change_id=$0", key) as string,
                        change.ExpectedRevision + 1) ?? throw new HostError(503, "config_corrupt");
                }
                if (current.Revision != change.ExpectedRevision)
                    throw new HostError(409, "revision_conflict", current);

                var revision = checked(current.Revision + 1);
                var next = apply(current) with { Revision = revision, LastKnownGoodRevision = revision };
                if (recover != null)
                {
                    if (current.SafeMode) throw new HostError(503, "safe_mode");
                    var subject = change.ExpectedSubjectId.ToString();
                    var graph = LoadAssembly(db, subject, out var raw);
                    recover(graph);
                    SaveAssembly(db, subject, graph, raw);
                }
                var payload = JsonSerializer.Serialize(next, Json);
                Sql(db, "INSERT INTO releases VALUES($0,$1,$2,$3)", revision, payload, key, fingerprint);
                Sql(db, "UPDATE host SET revision=$0,payload=$1", revision, payload);
                tx.Commit();
                RevokeDisabledUi(next);
                return next;
            }
            catch (JsonException) { throw new HostError(503, "assembly_corrupt"); }
            catch (Exception ex) when (StorageFailure(ex)) { throw new HostError(503, Failure(ex)); }
        }
    }

    public string Rebuild()
    {
        lock (gate)
        {
            var state = Read();
            if (state.Error is "storage_readonly" or "storage_unavailable") throw new HostError(503, state.Error);
            if (state.Error != "storage_corrupt") throw new HostError(409, "rebuild_not_allowed");
            try
            {
                if (writeDenied || ReadOnly(paths.Data) || ReadOnly(path)) throw new HostError(503, "storage_readonly");
                var backup = $"{path}.{Guid.NewGuid():N}.bak";
                var replacement = backup + ".new";
                Initialize(replacement);
                File.Copy(path, backup);
                foreach (var suffix in new[] { "-wal", "-shm", "-journal" })
                    if (File.Exists(path + suffix)) File.Move(path + suffix, backup + suffix);
                File.Move(replacement, path, true);
                RequireHealthy();
                UiLaunches.Clear();
                return backup;
            }
            catch (Exception ex) when (StorageFailure(ex)) { throw new HostError(503, Failure(ex)); }
        }
    }

    // Retain the last failure until the provider reports a healthy panel again.
    public Contribution[] PanelFaults(Contribution[] observed, bool writable)
    {
        lock (gate)
        {
            try
            {
                using var db = Open(path, writable ? SqliteOpenMode.ReadWrite : SqliteOpenMode.ReadOnly);
                using var tx = db.BeginTransaction(deferred: !writable);
                if (writable)
                {
                    foreach (var panel in observed)
                    {
                        if (panel.Fault == null) Sql(db, "DELETE FROM faults WHERE id=$0", panel.Id);
                        else Sql(db, "INSERT OR REPLACE INTO faults VALUES($0,$1,$2)", panel.Id, panel.Label, panel.Fault);
                    }
                }
                List<Contribution> faults = [];
                using var cmd = db.CreateCommand();
                cmd.CommandText = "SELECT id,label,fault FROM faults ORDER BY id";
                using (var rows = cmd.ExecuteReader())
                    while (rows.Read())
                        faults.Add(new(rows.GetString(0), "Manager.UI.Panel", rows.GetString(1), rows.GetString(2)));
                tx.Commit();
                return faults.ToArray();
            }
            catch (Exception ex) when (StorageFailure(ex)) { throw new HostError(503, Failure(ex)); }
        }
    }
}
