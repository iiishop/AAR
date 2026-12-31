using Microsoft.Data.Sqlite;
using System.Security.Cryptography;
using System.Text.Json;
using Aar.Contracts;

namespace Aar.Daemon;

internal sealed partial class HostStore
{
    static string Checksum(string value) => Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(value)));

    static AssemblyState LoadAssembly(SqliteConnection db, string key, out string? raw)
    {
        Sql(db, """
            CREATE TABLE IF NOT EXISTS assembly_state(subject TEXT PRIMARY KEY, payload TEXT NOT NULL, checksum TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS assembly_receipts(subject TEXT, change_id TEXT, fingerprint TEXT NOT NULL,
                response TEXT NOT NULL, PRIMARY KEY(subject,change_id));
            """);
        raw = Sql(db, "SELECT payload FROM assembly_state WHERE subject=$0", key) as string;
        if (raw != null && Sql(db, "SELECT checksum FROM assembly_state WHERE subject=$0", key) as string != Checksum(raw))
            throw new HostError(503, "assembly_corrupt");
        return raw == null ? new AssemblyState() : JsonSerializer.Deserialize<AssemblyState>(raw, Json)
            ?? throw new HostError(503, "assembly_corrupt");
    }

    static void SaveAssembly(SqliteConnection db, string key, AssemblyState state, string? raw)
    {
        var payload = JsonSerializer.Serialize(state, Json);
        if (payload != raw) Sql(db, "INSERT OR REPLACE INTO assembly_state VALUES($0,$1,$2)", key, payload, Checksum(payload));
    }

    // The same lock and SQLite write transaction serialize safe mode, subject replacement,
    // graph changes, settings and event delivery. No live SDK handle owns a connection.
    public object Plugins(Func<Guid, AssemblyState, object> apply, PluginEdit? edit = null, bool preview = false)
    {
        lock (gate)
        {
            try
            {
                if (RequireHealthy().SafeMode) throw new HostError(503, "safe_mode");
                using var db = Open(path, SqliteOpenMode.ReadWrite);
                using var tx = db.BeginTransaction();
                var host = Load(db, false);
                if (host.Error != null || host.Config?.SafeMode != false) throw new HostError(503, host.Error ?? "safe_mode");
                var id = host.Id!.Value;
                var key = id.ToString();
                var state = LoadAssembly(db, key, out var raw);
                state.Config = host.Config;
                T Once<T>(Guid subject, long revision, Guid changeId, object body, Func<T> run)
                {
                    if (changeId == Guid.Empty || subject == Guid.Empty || revision < 0) throw new HostError(400, "invalid_request");
                    if (subject != id) throw new HostError(409, "subject_changed");
                    var hash = Checksum(JsonSerializer.Serialize(body, Json));
                    var cid = changeId.ToString();
                    if (Sql(db, "SELECT fingerprint FROM assembly_receipts WHERE subject=$0 AND change_id=$1", key, cid) is string prior)
                    {
                        if (prior != hash) throw new HostError(409, "change_id_reused");
                        return JsonSerializer.Deserialize<T>((string)Sql(db,
                            "SELECT response FROM assembly_receipts WHERE subject=$0 AND change_id=$1", key, cid)!, Json)!;
                    }
                    if (revision != state.Revision) throw new HostError(409, "revision_conflict");
                    var saved = run();
                    if (!preview) Sql(db, "INSERT INTO assembly_receipts VALUES($0,$1,$2,$3)", key, cid, hash, JsonSerializer.Serialize(saved, Json));
                    return saved;
                }
                // Dispatch resolves the current route and grants before it can access a receipt.
                state.SaveOnce = (request, run) =>
                {
                    if (request.ChangeId == null && request.ExpectedSubjectId == null && request.ExpectedRevision == null &&
                        request.ExpectedSettingsRevision == null)
                        return run();
                    if (request.ChangeId is not { } changeId || changeId == Guid.Empty ||
                        request.ExpectedSubjectId == null || request.ExpectedRevision is null or < 0 ||
                        request.ExpectedSettingsRevision is < 0)
                        throw new HostError(400, "invalid_request");
                    return Once(request.ExpectedSubjectId.Value, request.ExpectedRevision.Value, changeId, request, run);
                };
                object ApplyEdit()
                {
                    if (edit!.Actions.Length is 0 or > 128 || edit.Actions.Any(x => x == null)) throw new HostError(400, "invalid_request");
                    state.Revision++;
                    return apply(id, state);
                }
                var response = edit == null ? apply(id, state) : Once(edit.ExpectedSubjectId, edit.ExpectedRevision, edit.ChangeId, edit, ApplyEdit);
                if (preview) return response;
                SaveAssembly(db, key, state, raw);
                tx.Commit();
                return response;
            }
            catch (JsonException) { throw new HostError(503, "assembly_corrupt"); }
            catch (Exception ex) when (StorageFailure(ex)) { throw new HostError(503, Failure(ex)); }
        }
    }
}
