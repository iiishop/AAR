using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    const string Layout = "/api/canvas/layout";
    const string PanelList = "/api/host/panels";
    const string CanvasId = "official.manager.canvas";
    async Task<JsonArray> Menu() => (await Get("/api/ports/console"))["contributions"]!.AsArray();
    static string Manifest(string path) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, path, "aar-plugin.json"));
    const string CanvasPath = "official/manager/canvas";
    void Preload()
    {
        var source = Path.Combine(AppContext.BaseDirectory, "plugins", CanvasPath);
        foreach (var file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
        {
            var dest = Path.Combine(Plugins, CanvasPath, Path.GetRelativePath(source, file));
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            File.Copy(file, dest);
        }
    }

    static JsonNode PlainPanel()
    {
        var port = JsonNode.Parse(Manifest("plugins/" + CanvasPath))!["parts"]![0]!["ports"]![0]!;
        port["panel"] = new JsonObject { ["title"] = "插件画布", ["renderer"] = "declarative" };
        return port;
    }

    [Fact]
    public async Task CanvasDefaultsOnlyTrustExactBundledPackages()
    {
        Preload();
        CopyStatus();
        Write("third", Package("third"));
        Start();
        await Authenticate();
        var menu = await Menu();
        Assert.Equal(2, menu.Count);
        Assert.Contains(menu, c => c!["renderer"]!.ToString() == "plugin-ui");
        Assert.Equal("workspace", menu.Single(c => c!["pluginId"]!.ToString() == CanvasId)!["panel"]!["layout"]!.ToString());
        Assert.False(Flag(Node(await Get(Graph), "third"), "trusted"));
        await Post(Commit, Edit(await Get(Graph), new { kind = "uninstall", pluginId = CanvasId }));
        Start();
        await Authenticate();
        Assert.Single(await Menu());
        Assert.False(Flag(Node(await Get(Graph), CanvasId), "installed"));
        Assert.Equal(2, (await Get(PanelList))["panels"]!.AsArray().Count);
    }

    [Fact]
    public async Task CanvasTamperingAndLateCopyCannotBootstrap()
    {
        Preload();
        Write(CanvasPath, Manifest("plugins/" + CanvasPath) + " ");
        Start();
        await Authenticate();
        Assert.False(Flag(Node(await Get(Graph), CanvasId), "trusted"));
        Write(CanvasPath, Manifest("plugins/" + CanvasPath));
        Start();
        await Authenticate();
        Assert.Empty(await Menu());
    }

    [Fact]
    public async Task CanvasRecoveryRestoresBindingOnceAndRespectsRevocation()
    {
        Preload();
        Start();
        await Authenticate();
        var id = Assert.Single(await Menu())!["id"]!.ToString();
        var url = PanelList + "/" + Uri.EscapeDataString(id) + "/enable";
        await Post(Commit, Edit(await Get(Graph),
            new { kind = "disconnect", from = id, to = "host.console/management/panels" },
            new { kind = "disable", pluginId = CanvasId, part = "main" },
            new { kind = "disable", pluginId = CanvasId }));
        Start();
        await Authenticate();
        Assert.Empty(await Menu());
        var panels = await Get(PanelList);
        Assert.False(Flag(Assert.Single(panels["panels"]!.AsArray())!, "active"));
        var change = new { expectedSubjectId, expectedRevision = panels["revision"], changeId = Guid.NewGuid() };
        await Post(url, change);
        Assert.Single(await Menu());
        await Post(Commit, Edit(await Get(Graph), new { kind = "revoke", pluginId = CanvasId }));
        await Post(url, change);
        Assert.Empty(await Menu());
        panels = await Get(PanelList);
        Assert.Equal("untrusted", Assert.Single(panels["panels"]!.AsArray())!["reason"]!.ToString());
        await Post(url, new { expectedSubjectId, expectedRevision = panels["revision"], changeId = Guid.NewGuid() }, 403);
        Assert.False(Flag(Node(await Get(Graph), CanvasId), "trusted"));
    }

    [Fact]
    public async Task CanvasSamplesExposeOnlyLiveBindings()
    {
        Write("relay", Manifest("declarative/RelayPanel"));
        Write("notes", Manifest("declarative/NoteSettings"));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        g = await Post(Commit, Edit(g, Enable(g, "sample.relay")));
        Assert.Single(g["gaps"]!.AsArray());
        Assert.Empty(await Menu());
        g = await Post(Commit, Edit(g, Enable(g, "sample.notes")));
        Assert.Equal("declarative", Assert.Single(await Menu())!["panel"]!["renderer"]!.ToString());
        const string target = "sample.notes/main/edit";
        object Link(string kind) => new { kind, from = target, to = "host.console/management/settings" };
        g = await Post(Commit, Edit(g, Link("connect")));
        Assert.Contains(await Menu(), c => c!["page"]?["fields"]?.AsArray().Count == 3);
        await Post("/api/ports/command", new { target, operation = "save", expectedSubjectId,
            expectedRevision = g["revision"], changeId = Guid.NewGuid(), payload = new { text = "hello", count = 3, enabled = true } });
        await Post(Commit, Edit(g, Link("disconnect")));
        var query = new { target, operation = "get" };
        await Post("/api/ports/query", query, 404);
        Start();
        await Authenticate();
        Assert.Single(await Menu());
        await Post(Commit, Edit(await Get(Graph), Link("connect")));
        Assert.Equal("hello", (await Post("/api/ports/query", query))["values"]!["text"]!.ToString());
    }

    [Fact]
    public async Task CanvasStageReportsDestinationAndRemovesAbandonedUpload()
    {
        Start();
        await Authenticate();
        var stage = await Stage("aar-plugin.json", Package("x"));
        Assert.Equal(Path.Combine(Plugins, "x"), stage["targetPath"]?.ToString());
        Start();
        await Authenticate();
        Assert.Empty(Directory.GetDirectories(Path.Combine(root, "staging")));
    }

    [Fact]
    public async Task CanvasLayoutHasIndependentSubjectRevisionAndReceipts()
    {
        Start();
        await Authenticate();
        var graph = await Get(Graph);
        var config = (await Get())["config"];
        Assert.Equal("0", (await Get(Layout))["revision"]!.ToString());
        object Save(Guid subject, Guid changeId, double zoom = 1) => new { expectedSubjectId = subject,
            expectedRevision = 0, changeId, viewport = new { x = 1, y = -2, zoom },
            nodes = new Dictionary<string, object> { ["a/main"] = new { x = 2, y = 3 } } };
        var key = Guid.NewGuid();
        var edit = Save(expectedSubjectId, key);
        var saved = await Post(Layout, edit);
        Assert.Equal("1", saved["revision"]!.ToString());
        Start();
        await Authenticate();
        Assert.True(JsonNode.DeepEquals(saved, await Get(Layout)));
        Assert.True(JsonNode.DeepEquals(saved, await Post(Layout, edit)));
        Assert.True(JsonNode.DeepEquals(saved, (await Post(Layout, Save(expectedSubjectId, Guid.NewGuid()), 409))["current"]));
        Assert.Equal("change_id_reused", (await Post(Layout, Save(expectedSubjectId, key, 2), 409))["error"]!.ToString());
        Assert.Equal("subject_changed", (await Post(Layout, Save(Guid.NewGuid(), key), 409))["error"]!.ToString());
        await Post(Layout, Save(expectedSubjectId, key, 0), 400);
        Assert.True(JsonNode.DeepEquals(graph, await Get(Graph)));
        Assert.True(JsonNode.DeepEquals(config, (await Get())["config"]));
        using var db = new SqliteConnection($"Data Source={Path.Combine(root, "host.db")};Pooling=false");
        db.Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "UPDATE canvas_layout SET payload='{}'";
        cmd.ExecuteNonQuery();
        Assert.Equal(503, (int)(await client.GetAsync(Layout)).StatusCode);
        await Post(Layout, edit, 503);
    }

    [Fact]
    public async Task CanvasDescriptorsRejectExecutableContentAndWrongPorts()
    {
        Start();
        await Authenticate();
        var port = PlainPanel();
        port["panel"]!["layout"] = "page";
        var source = Package("example", [port]);
        await Stage("aar-plugin.json", source);
        await Stage("aar-plugin.json", source.Replace("page", "fullscreen"), 400);
        await Stage("aar-plugin.json", source.Replace("output", "input"), 400);
        await Stage("aar-plugin.json", source.Replace("Manager.UI.Panel", "Other"), 400);
        foreach (var bad in new[] { "plugin-canvas", "host-status", "other", "PLUGIN-CANVAS", "https://example.invalid", "<script>" })
        {
            port["panel"]!["renderer"] = bad;
            await Stage("aar-plugin.json", Package("example", [port]), 400);
        }
        port["panel"]!["renderer"] = "declarative";
        foreach (var title in new[] { new string('x', 97), "javascript:alert(1)" })
        {
            port["panel"]!["title"] = title;
            await Stage("aar-plugin.json", Package("example", [port]), 400);
        }
    }

    [Fact]
    public async Task CanvasRecoveryRollsBackHostAndGraphOnStartupCycle()
    {
        CopyStatus();
        var panel = PlainPanel();
        Write("a", Package("a", [panel, Port("out", "output", "X", true, 0), Port("in", "input", "Y", false, 0)]));
        Write("b", Package("b", [Port("out", "output", "Y", true, 0), Port("in", "input", "X", false, 0)]));
        Start();
        await Authenticate();
        var graph = await Get(Graph);
        graph = await Post(Commit, Edit(graph, Enable(graph, "a")));
        graph = await Post(Commit, Edit(graph, new { kind = "disable", pluginId = "a" }, Enable(graph, "b")));
        var before = await Get(PanelList);
        var error = await Post(PanelList + "/a%2Fmain%2Fpanel/enable",
            new { expectedSubjectId, expectedRevision = before["revision"], changeId = Guid.NewGuid() }, 409);
        Assert.Equal("startup_cycle", error["error"]!.ToString());
        var viaUi = await Post(Call, new { launchToken = await LaunchUi(StatusPanel), contract = StatusCommand,
            operation = "toggle-panel", expectedSubjectId, expectedRevision = before["revision"], changeId = Guid.NewGuid(),
            payload = new { panelId = "a/main/panel", enabled = true } }, 409);
        Assert.Equal("startup_cycle", viaUi["error"]!.ToString());
        Assert.NotEmpty(viaUi["cycle"]!.AsArray());
        Assert.True(JsonNode.DeepEquals(before, await Get(PanelList)));
        Assert.True(JsonNode.DeepEquals(graph, await Get(Graph)));
    }

    [Fact]
    public async Task CanvasLayoutRejectsInvalidRequestsAndConcurrentOverwrite()
    {
        Start();
        Assert.Equal(401, (int)(await client.GetAsync(Layout)).StatusCode);
        await Authenticate();
        object Save(string key) => new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(),
            viewport = new { x = 0, y = 0, zoom = 1 }, nodes = new Dictionary<string, object> { [key] = new { x = 0, y = 1 } } };
        await Post(Layout, Save(new string('x', 513)), 400);
        var a = client.PostAsJsonAsync(Layout, Save("a"));
        var b = client.PostAsJsonAsync(Layout, Save("b"));
        var responses = await Task.WhenAll(a, b);
        Assert.Equal(new[] { 200, 409 }, responses.Select(r => (int)r.StatusCode).Order());
        foreach (var response in responses) response.Dispose();
        var path = Path.Combine(root, "host.db");
        var original = File.GetAttributes(path);
        try
        {
            File.SetAttributes(path, original | FileAttributes.ReadOnly);
            Assert.Equal(503, (int)(await client.GetAsync(Layout)).StatusCode);
            await Post(Layout, Save("c"), 503);
        }
        finally { File.SetAttributes(path, original); }
        client.DefaultRequestHeaders.Remove(Csrf);
        await Post(Layout, Save("c"), 403);
    }

    [Fact]
    public void CanvasCleanupNeverDeletesPluginDirectoryInsideStaging()
    {
        var path = Directory.CreateDirectory(Path.Combine(root, "staging", Guid.NewGuid().ToString("N"))).FullName;
        var paths = new HostPaths(root, path);
        var store = new HostStore(paths);
        store.Start();
        new PluginHost(paths, store).Start();
        Assert.True(Directory.Exists(path));
    }
}
