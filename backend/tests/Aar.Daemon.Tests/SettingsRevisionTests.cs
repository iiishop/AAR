using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    const string SettingsCommand = "/api/ports/command";
    const string Notes = "sample.notes/main/edit";
    const string SettingsInput = "host.console/management/settings";

    async Task<long> OpenNotes()
    {
        Write("notes", Manifest("declarative/NoteSettings"));
        Start();
        await Authenticate();
        var graph = await Get(Graph);
        var active = await Post(Commit, Edit(graph, Enable(graph, "sample.notes"),
            new { kind = "connect", from = Notes, to = SettingsInput }));
        return active["revision"]!.GetValue<long>();
    }

    static object Note(string text, int count) => new { text, count, enabled = true };

    object SaveNote(long expectedRevision, long expectedSettingsRevision, object payload, Guid? key = null) =>
        new { target = Notes, operation = "save", payload, expectedSubjectId, expectedRevision,
            expectedSettingsRevision, changeId = key ?? Guid.NewGuid() };

    [Theory]
    [InlineData("late", 7)]
    [InlineData("start", 8)]
    public async Task SettingsRevisionRejectsDelayedSnapshotAcrossRestart(string text, int count)
    {
        var revision = await OpenNotes();
        await SavePage(Notes, Note("start", 7));
        var first = await Query(Notes);
        var second = await Query(Notes);
        Assert.True(JsonNode.DeepEquals(first, second));
        var late = SaveNote(revision, 1, Note(text, count));
        var winner = SaveNote(revision, 1, Note("first", 7));
        var receipt = await Post(SettingsCommand, winner);
        var conflict = await Post(SettingsCommand, late, 409);
        Assert.Equal("settings_conflict", conflict["error"]!.ToString());
        Assert.Equal(1, first["settingsRevision"]!.GetValue<long>());
        Assert.Equal(2, receipt["settingsRevision"]!.GetValue<long>());
        var saved = await Query(Notes);
        Assert.Equal("first", saved["values"]!["text"]!.ToString());
        Assert.Equal(7, saved["values"]!["count"]!.GetValue<int>());
        Assert.Equal(2, saved["settingsRevision"]!.GetValue<long>());
        Assert.Equal(revision, (await Get(Graph))["revision"]!.GetValue<long>());
        var current = saved.DeepClone();
        current["revision"] = revision;
        Assert.True(JsonNode.DeepEquals(current, conflict["current"]));

        Start();
        await Authenticate();
        Assert.True(JsonNode.DeepEquals(saved, await Query(Notes)));
        Assert.True(JsonNode.DeepEquals(conflict, await Post(SettingsCommand, late, 409)));
        var merged = await Post(SettingsCommand, SaveNote(revision, 2, Note("first", 8)));
        Assert.Equal(3, merged["settingsRevision"]!.GetValue<long>());
        Assert.True(JsonNode.DeepEquals(receipt, await Post(SettingsCommand, winner)));
        Assert.Equal(8, (await Query(Notes))["values"]!["count"]!.GetValue<int>());
    }

    [Fact]
    public async Task SettingsRevisionRequiresFullEnvelopeAndChecksReceiptBeforeRevisions()
    {
        var revision = await OpenNotes();
        var initial = await Query(Notes);
        Assert.Equal("no_data", initial["status"]!.ToString());
        Assert.Equal(0, initial["settingsRevision"]!.GetValue<long>());
        var payload = Note("one", 1);
        await Post(SettingsCommand, new { target = Notes, operation = "save", payload, expectedSettingsRevision = 0 }, 400);
        await Post(SettingsCommand, SaveNote(revision, -1, payload), 400);
        var key = Guid.NewGuid();
        var edit = SaveNote(revision, 0, payload, key);
        var receipt = await Post(SettingsCommand, edit);
        var graph = await Post(Commit, Edit(await Get(Graph), new { kind = "disconnect", from = Notes, to = SettingsInput }));
        await Post(SettingsCommand, edit, 404);
        await Post(Commit, Edit(graph, new { kind = "connect", from = Notes, to = SettingsInput }));
        Assert.True(JsonNode.DeepEquals(receipt, await Post(SettingsCommand, edit)));
        Assert.Equal("change_id_reused", (await Post(SettingsCommand, SaveNote(revision, 1, payload, key), 409))["error"]!.ToString());
        Assert.Equal("revision_conflict", (await Post(SettingsCommand, SaveNote(revision, 0, payload), 409))["error"]!.ToString());
        Assert.Equal(1, (await Query(Notes))["settingsRevision"]!.GetValue<long>());
    }

    [Fact]
    public async Task SettingsRevisionConflictCannotReadThroughDisconnectedQuery()
    {
        await OpenNotes();
        await SavePage(Notes, Note("private", 7));
        var graph = await Post(Commit, Edit(await Get(Graph), new
        {
            kind = "disconnect", from = "host.console/management/query", to = "sample.notes/main/read"
        }));
        await Query(Notes, 404);
        var response = await Post(SettingsCommand, SaveNote(graph["revision"]!.GetValue<long>(), 0, Note("late", 8)), 404);
        Assert.Null(response["current"]);
    }

    [Fact]
    public async Task SettingsRevisionAllowsExactlyOneConcurrentWriter()
    {
        var revision = await OpenNotes();
        var requests = new[] { Note("one", 1), Note("two", 2) };
        var responses = await Task.WhenAll(requests.Select(value =>
            client.PostAsJsonAsync(SettingsCommand, SaveNote(revision, 0, value))));
        try
        {
            Assert.Equal(new[] { 200, 409 }, responses.Select(r => (int)r.StatusCode).Order());
            var winner = Array.FindIndex(responses, r => r.IsSuccessStatusCode);
            var saved = await Query(Notes);
            Assert.Equal(1, saved["settingsRevision"]!.GetValue<long>());
            Assert.True(JsonNode.DeepEquals(System.Text.Json.JsonSerializer.SerializeToNode(requests[winner]), saved["values"]));
        }
        finally { foreach (var response in responses) response.Dispose(); }
    }
}
