using Microsoft.Data.Sqlite;
using System.Text.Json;

namespace Aar.Daemon;

internal record Viewport(double X, double Y, double Zoom);
internal record Position(double X, double Y);
internal record CanvasEdit(Guid ExpectedSubjectId, long ExpectedRevision, Guid ChangeId,
    Viewport Viewport, Dictionary<string, Position> Nodes) : Change(ExpectedSubjectId, ExpectedRevision, ChangeId);
internal record CanvasLayout(Guid SubjectId, long Revision, Viewport Viewport, Dictionary<string, Position> Nodes)
{
    public bool Valid() => Revision >= 0 && double.IsFinite(Viewport.X) && double.IsFinite(Viewport.Y)
        && Viewport.Zoom is >= 0.05 and <= 8 && Nodes.Count <= 4096 &&
        Nodes.All(pair => !string.IsNullOrWhiteSpace(pair.Key) && pair.Key.Length <= 512 &&
            !pair.Key.Any(char.IsControl) && pair.Value is { } point &&
            double.IsFinite(point.X) && double.IsFinite(point.Y));
}

internal sealed partial class HostStore
{
    public CanvasLayout Layout(CanvasEdit? edit = null)
    {
        lock (gate)
        {
            try
            {
                RequireHealthy();
                using var db = Open(path, SqliteOpenMode.ReadWrite);
                using var tx = db.BeginTransaction();
                var host = Load(db, false);
                if (host.Error != null) throw new HostError(503, host.Error);
                var id = host.Id!.Value;
                var key = id.ToString();
                Sql(db, """
                    CREATE TABLE IF NOT EXISTS canvas_layout(subject TEXT PRIMARY KEY, payload TEXT NOT NULL, checksum TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS canvas_layout_receipts(subject TEXT, change_id TEXT, fingerprint TEXT NOT NULL,
                        PRIMARY KEY(subject,change_id));
                    """);
                var current = new CanvasLayout(id, 0, new(0, 0, 1), []);
                if (Sql(db, "SELECT payload FROM canvas_layout WHERE subject=$0", key) is string raw)
                {
                    if (Sql(db, "SELECT checksum FROM canvas_layout WHERE subject=$0", key) as string != Checksum(raw)
                        || JsonSerializer.Deserialize<CanvasLayout>(raw, Json) is not { } saved
                        || saved.SubjectId != id || !saved.Valid()) throw new HostError(503, "layout_corrupt");
                    current = saved;
                }
                if (edit == null)
                {
                    tx.Commit();
                    return current;
                }
                if (edit.ChangeId == Guid.Empty || edit.ExpectedSubjectId == Guid.Empty ||
                    edit.ExpectedRevision is < 0 or long.MaxValue) throw new HostError(400, "invalid_request");
                if (edit.ExpectedSubjectId != id) throw new HostError(409, "subject_changed");
                var next = new CanvasLayout(id, edit.ExpectedRevision + 1, edit.Viewport, edit.Nodes);
                if (!next.Valid()) throw new HostError(400, "invalid_layout");

                // A full replacement determines its complete response. Keep only a
                // canonical fingerprint per change, even for large, frequent saves.
                var cid = edit.ChangeId.ToString();
                var payload = JsonSerializer.Serialize(next with
                {
                    Nodes = next.Nodes.OrderBy(p => p.Key, StringComparer.Ordinal).ToDictionary()
                }, Json);
                var checksum = Checksum(payload);
                if (Sql(db, "SELECT fingerprint FROM canvas_layout_receipts WHERE subject=$0 AND change_id=$1", key, cid)
                    is string prior)
                {
                    if (prior != checksum) throw new HostError(409, "change_id_reused");
                    if (next.Revision > current.Revision) throw new HostError(503, "layout_corrupt");
                    return next;
                }
                if (edit.ExpectedRevision != current.Revision) throw new HostError(409, "revision_conflict", current);
                Sql(db, "INSERT OR REPLACE INTO canvas_layout VALUES($0,$1,$2)", key, payload, checksum);
                Sql(db, "INSERT INTO canvas_layout_receipts VALUES($0,$1,$2)", key, cid, checksum);
                tx.Commit();
                return next;
            }
            catch (JsonException) { throw new HostError(503, "layout_corrupt"); }
            catch (Exception ex) when (StorageFailure(ex)) { throw new HostError(503, Failure(ex)); }
        }
    }
}
