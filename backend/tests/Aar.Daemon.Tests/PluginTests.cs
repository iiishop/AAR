using Aar.PluginSdk;
using System.Text.Json;
using Aar.Contracts;
using Microsoft.Extensions.DependencyInjection;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;

namespace Aar.Daemon.Tests;

public partial class PluginTests : IDisposable
{
    readonly string root = Directory.CreateTempSubdirectory().FullName;
    string Plugins => Path.Combine(root, "plugins");
    const string Status = "/api/host/status";
    const string Login = "/api/auth/login";
    const string Csrf = "X-Aar-Csrf";
    const string Token = "synthetic-test-admin";
    WebApplicationFactory<Program>? factory;
    HttpClient client = null!;

    public void Dispose()
    {
        client?.Dispose();
        factory?.Dispose();
        Directory.Delete(root, true);
    }

    void Start(string token = Token, string? distribution = null)
    {
        client?.Dispose();
        factory?.Dispose();
        factory = new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
        {
            b.UseSetting("AAR_DATA_DIR", root);
            b.UseSetting("AAR_PLUGINS_DIR", Plugins);
            b.UseSetting("AAR_ADMIN_TOKEN", token);
            if (distribution != null) b.UseSetting("AAR_DISTRIBUTION_CONFIG", distribution);
        });
        client = factory.CreateClient();
        client.DefaultRequestHeaders.Add("Origin", "http://127.0.0.1:5173");
    }

    async Task<JsonNode> Post(string url, object body, int status = 200)
    {
        using var response = await client.PostAsJsonAsync(url, body);
        Assert.Equal(status, (int)response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonNode>())!;
    }

    async Task<JsonNode> Get(string url = Status) => (await client.GetFromJsonAsync<JsonNode>(url))!;

    Guid expectedSubjectId;

    async Task Authenticate(string token = Token)
    {
        var login = await Post(Login, new { token });
        client.DefaultRequestHeaders.Add(Csrf, login["csrfToken"]!.ToString());
        expectedSubjectId = (await Get())["subjectId"]?.GetValue<Guid>() ?? Guid.Empty;
    }

    [Fact]
    public async Task DiscoveryIsolatesBrokenPackagesAndTracksMoves()
    {
        Start();
        await Authenticate();
        Write("a/b", Package("x"));
        Write("a/b/nested", Package("ignored"));
        Write("bad", "{");
        Write("dup", Package("x"));
        Write("partial", Package("z", files: ["missing"]));
        if (!OperatingSystem.IsWindows()) Directory.CreateSymbolicLink(Path.Combine(Plugins, "loop"), Plugins);
        await Post("/api/host/rescan", new { });
        var graph = await Get(Graph);
        Assert.Equal(2, graph["packages"]!.AsArray().Count(p => Flag(p!, "conflict")));
        Assert.DoesNotContain("ignored", graph.ToString());
        Assert.True(graph["diagnostics"]!.AsArray().Count >= 2);
        Directory.Delete(Path.Combine(Plugins, "dup"), true);
        Directory.Move(Path.Combine(Plugins, "a/b"), Path.Combine(Plugins, "moved"));
        for (int i = 0; i < 60 && !(await Get(Graph)).ToString().Contains("moved"); i++) await Task.Delay(50);
        var x = Node(await Get(Graph), "x");
        Assert.Equal("moved", x["relativePath"]!.ToString());
        Assert.False(Flag(x, "trusted"));
    }

    const string Graph = "/api/plugins/graph", Commit = "/api/plugins/commit", Preview = "/api/plugins/preflight";
    static bool Flag(JsonNode n, string key) => n[key]!.GetValue<bool>();
    static JsonNode Node(JsonNode g, string id) => g["packages"]!.AsArray().Single(p => p!["manifest"]!["pluginId"]!.ToString() == id)!;
    void Write(string path, string content)
    {
        var folder = Directory.CreateDirectory(Path.Combine(Plugins, path));
        File.WriteAllText(Path.Combine(folder.FullName, "aar-plugin.json"), content);
    }
    static string Package(string pluginId, object[]? ports = null, string[]? files = null) => System.Text.Json.JsonSerializer.Serialize(new
    {
        pluginId,
        name = pluginId,
        version = "1.0.0",
        source = "local",
        runtime = "declarative",
        permissions = new[] { "use" },
        files = files ?? [],
        parts = new[] { new { id = "main", ports = ports ?? [] } }
    });
    object Edit(JsonNode g, params object[] actions) => new { expectedSubjectId, expectedRevision = g["revision"]!.GetValue<long>(), changeId = Guid.NewGuid(), actions };
    static object Enable(JsonNode g, string pluginId) => new { kind = "activate", pluginId, digest = Node(g, pluginId)["digest"]!.ToString(), grants = new[] { "use" } };
    static object Port(string id, string direction, string contract, bool startupDependency = false, int min = 1, string version = "1.0.0") =>
        new { id, direction, contract, interaction = "event", scope = "local", permission = "use", version, min, max = 1, startupDependency };
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task BidirectionalEventsAndStartupCycle(bool startup)
    {
        Write("a", Package("a", [Port("x", "input", "X", startup), Port("y", "output", "Y")]));
        Write("b", Package("b", [Port("x", "output", "X"), Port("y", "input", "Y", startup)]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        var change = Edit(g, Enable(g, "a"), Enable(g, "b"));
        var preview = await Post(Preview, change, startup ? 409 : 200);
        Assert.Equal(g["revision"]!.ToString(), (await Get(Graph))["revision"]!.ToString());
        if (startup)
        {
            Assert.Equal(3, preview["cycle"]!.AsArray().Count);
            await Post(Commit, change, 409);
        }
        else
        {
            var after = await Post(Commit, change);
            Assert.Equal(2, after["bindings"]!.AsArray().Count);
            Assert.True(Flag(Node(after, "a"), "effective"));
            Assert.True(JsonNode.DeepEquals(after, await Post(Commit, change)));
            await Post(Commit, Edit(g, Enable(g, "a")), 409);
        }
    }

    [Fact]
    public async Task RequiredUpstreamAndDownstreamNeedExplicitChoice()
    {
        Write("a", Package("a", [Port("x", "input", "X", version: "^1.0.0")]));
        foreach (var id in new[] { "b", "c" }) Write(id, Package(id, [Port("x", "output", "X")]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        g = await Post(Commit, Edit(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c")));
        Assert.Empty(g["bindings"]!.AsArray());
        Assert.Equal(3, g["gaps"]!.AsArray().Count);
        var changes = new[] { "b", "c" }.Select(id => Edit(g, new { kind = "connect", from = id + "/main/x", to = "a/main/x" }));
        var results = await Task.WhenAll(changes.Select(c => client.PostAsJsonAsync(Commit, c)));
        Assert.Equal(new[] { 200, 409 }, results.Select(r => (int)r.StatusCode).Order());
        Assert.True(Flag(Node(await Get(Graph), "a"), "effective"));
    }
    [Theory]
    [InlineData(true, true)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(false, false)]
    public async Task SinglePortKeepsLatestSelectionAcrossPeerRecovery(bool input, bool allowAuto)
    {
        string peerDirection = input ? "output" : "input";
        Write("a", Package("a", [Port("x", input ? "input" : "output", "X")]));
        Write("b", Package("b", [Port("x", peerDirection, "X")]));
        var c = JsonSerializer.SerializeToNode(Port("x", peerDirection, "X"))!;
        c["autoConnect"] = allowAuto;
        Write("c", Package("c", [c]));
        Start();
        await Authenticate();

        const string single = "a/main/x";
        object Link(string peer, string kind = "connect") => new
        {
            kind,
            from = input ? peer : single,
            to = input ? single : peer
        };
        void Selected(JsonNode graph, string peer)
        {
            var binding = Assert.Single(graph["bindings"]!.AsArray())!;
            Assert.Equal(peer, binding[input ? "from" : "to"]!.ToString());
        }

        var g = await Get(Graph);
        var activate = Edit(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"));
        Assert.Empty((await Post(Preview, activate))["bindings"]!.AsArray());
        g = await Post(Commit, activate);
        Assert.Empty(g["bindings"]!.AsArray());
        Assert.Contains(g["gaps"]!.AsArray(), gap => gap!["port"]!.ToString() == single &&
            gap["reason"]!.ToString() == "ambiguous");

        g = await Post(Commit, Edit(g, Link("b/main/x")));
        Selected(g, "b/main/x");
        g = await Post(Commit, Edit(g, new { kind = "disable", pluginId = "b" }));
        g = await Post(Commit, Edit(g, Link("c/main/x")));
        Selected(g, "c/main/x");
        var restore = Edit(g, new { kind = "enable", pluginId = "b" });
        Selected(await Post(Preview, restore), "c/main/x");
        Selected(await Post(Commit, restore), "c/main/x");
        Start();
        await Authenticate();
        g = await Get(Graph);
        Selected(g, "c/main/x");

        g = await Post(Commit, Edit(g, Link("c/main/x", "disconnect")));
        Assert.Empty(g["bindings"]!.AsArray());
        await Post("/api/host/rescan", new { });
        Start();
        await Authenticate();
        g = await Get(Graph);
        Assert.Empty(g["bindings"]!.AsArray());
        Selected(await Post(Commit, Edit(g, Link("b/main/x"))), "b/main/x");
    }

    async Task<JsonNode> Stage(string path, string json, int status = 200)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new StringContent(json), "files", path);
        using var response = await client.PostAsync("/api/plugins/stage", form);
        Assert.Equal(status, (int)response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<JsonNode>())!;
    }

    [Fact]
    public async Task StageRejectsEscapesAndProtectsExistingPackages()
    {
        Start();
        await Authenticate();
        await Stage("../aar-plugin.json", Package("x"), 400);
        await Stage("aar-plugin.json", new string('a', 131073), 400);
        await Stage("aar-plugin.json", Package("x", files: ["absent"]), 400);
        var stage = await Stage("aar-plugin.json", Package("x"));
        var g = await Get(Graph);
        Assert.Empty(g["packages"]!.AsArray());
        object Install(JsonNode s) => new { kind = "install", pluginId = "x", stageId = s["stageId"], digest = s["digest"] };
        var change = Edit(g, Install(stage));
        g = await Post(Commit, change);
        Assert.True(Flag(Node(g, "x"), "installed"));
        Assert.False(Flag(Node(g, "x"), "trusted"));
        Assert.True(JsonNode.DeepEquals(g, await Post(Commit, change)));
        var conflict = await Stage("aar-plugin.json", Package("x"));
        Assert.True(Flag(conflict, "conflict"));
        await Post(Commit, Edit(g, Install(conflict)), 409);
        Assert.Single((await Get(Graph))["packages"]!.AsArray());
    }

    Task<JsonNode> Query(string target, int status = 200) => Post("/api/ports/query", new { target, operation = "get" }, status);
    Task<JsonNode> SavePage(string target, object payload, int status = 200) => Post("/api/ports/command", new { target, operation = "save", payload }, status);

    [Fact]
    public async Task ImmediateSettingsRevokeRestoreAndDisconnect()
    {
        var page = new { title = "Settings", fields = new[] { new { key = "text", label = "Text", type = "text" } } };
        Write("group/x", Package("x", [
            new{id="page",contract="Manager.UI.SettingsPage",interaction="ui-contribution",direction="output",scope="local",permission="use",version="1.0.0",page},
            new{id="read",contract="Host.Management.Query",interaction="query",direction="input",scope="local",permission="use",version="^1.0.0"},
            new{id="write",contract="Host.Management.Command",interaction="command",direction="input",scope="local",permission="use",version="^1.0.0"}
        ]));
        Start();
        await Authenticate();
        const string target = "x/main/page";
        var g = await Get(Graph);
        g = await Post(Commit, Edit(g, Enable(g, "x")));
        Assert.Equal("no_data", (await Query(target))["status"]!.ToString());
        await SavePage(target, new { text = 123 }, 400);
        var save = new { target, operation = "save", payload = new { text = "ok" }, expectedSubjectId, expectedRevision = g["revision"], changeId = Guid.NewGuid() };
        var receipt = await Post("/api/ports/command", save);
        Assert.True(JsonNode.DeepEquals(receipt, await Post("/api/ports/command", save)));
        var reused = JsonSerializer.SerializeToNode(save)!;
        reused["payload"]!["text"] = "different";
        await Post("/api/ports/command", reused, 409);
        g = await Post(Commit, Edit(g, new { kind = "revoke", pluginId = "x" }));
        await Query(target, 403);
        await Post("/api/ports/command", save, 403);
        Assert.Empty((await Get("/api/ports/console"))["contributions"]!.AsArray());
        g = await Post(Commit, Edit(g, Enable(g, "x")));
        Assert.Equal("ok", (await Query(target))["values"]!["text"]!.ToString());
        await Post(Commit, Edit(g, new { kind = "disconnect", from = target, to = "host.console/management/settings" }));
        Start();
        await Authenticate();
        await Query(target, 404);
    }
    [Fact]
    public async Task RealAssembliesLoadOnlyAtStartupAndDeliverPrivateEvents()
    {
        Start();
        await Authenticate();
        Assert.Equal(2, Directory.GetDirectories(Path.Combine(AppContext.BaseDirectory, "samples")).Length);
        foreach (var folder in Directory.GetDirectories(Path.Combine(AppContext.BaseDirectory, "samples")))
        {
            var dest = Directory.CreateDirectory(Path.Combine(Plugins, "local/examples", Path.GetFileName(folder)));
            foreach (var file in Directory.GetFiles(folder)) File.Copy(file, Path.Combine(dest.FullName, Path.GetFileName(file)));
        }
        await Post("/api/host/rescan", new { });
        var g = await Get(Graph);
        const string writer = "sample.writer", reader = "sample.reader", source = "sample.writer/main/edit", target = "sample.reader/main/view";
        g = await Post(Commit, Edit(g, Enable(g, writer), Enable(g, reader)));
        Assert.True(Flag(Node(g, writer), "pendingRestart"));
        Assert.False(Flag(Node(g, reader), "effective"));
        Start();
        await Authenticate();
        g = await Get(Graph);
        Assert.True(Flag(Node(g, writer), "effective"));
        Assert.Equal("part_unavailable", Node(g, writer)["fault"]!.ToString());
        Assert.Equal("no_data", (await Query(target))["status"]!.ToString());
        await SavePage(source, new { text = "first" });
        Assert.Equal(1, (await Query(target))["settingsRevision"]!.GetValue<long>());
        await SavePage(source, new { text = "first" });
        Assert.Equal(1, (await Query(target))["settingsRevision"]!.GetValue<long>());
        Assert.Equal(2, (await Query(source))["settingsRevision"]!.GetValue<long>());
        Assert.Equal("first", (await Query(target))["values"]!["text"]!.ToString());
        g = await Post(Commit, Edit(g, new { kind = "disconnect", from = "sample.writer/main/changed", to = "sample.reader/main/updates" }));
        Start();
        await Authenticate();
        await SavePage(source, new { text = "second" });
        Assert.Equal(1, (await Query(target))["settingsRevision"]!.GetValue<long>());
        Assert.Equal("first", (await Query(target))["values"]!["text"]!.ToString());
        await Post(Commit, Edit(g, new { kind = "disable", pluginId = writer }));
        await Query(source, 403);
        File.AppendAllText(Path.Combine(Plugins, "local/examples/Reader/aar-plugin.json"), " ");
        await Post("/api/host/rescan", new { });
        Assert.False(Flag(Node(await Get(Graph), reader), "trusted"));
        var replaced = Node(await Get(Graph), reader);
        Assert.Equal(Node(g, reader)["installedDigest"]!.ToString(), replaced["loadedDigest"]?.ToString());
        Assert.True(Flag(replaced, "pendingRestart"));
        await Query(target, 403);
    }
    [Theory]
    [InlineData("version", "2.0.0")]
    [InlineData("scope", "remote")]
    [InlineData("interaction", "command")]
    [InlineData("contract", "Other")]
    [InlineData("direction", "output")]
    [InlineData("permission", "use")]
    public async Task BadBindingCannotAdvanceRevision(string reason, string value)
    {
        var input = System.Text.Json.JsonSerializer.SerializeToNode(Port("x", "input", "X"))!;
        input[reason] = value;
        Write("a", Package("a", [input]));
        Write("b", Package("b", [Port("x", "output", "X")]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        var activate = new { kind = "activate", pluginId = "a", digest = Node(g, "a")["digest"], grants = reason == "permission" ? Array.Empty<string>() : new[] { "use" } };
        g = await Post(Commit, Edit(g, activate, Enable(g, "b")));
        var edit = Edit(g, new { kind = "connect", from = "b/main/x", to = "a/main/x" });
        Assert.Equal(reason, (await Post(Preview, edit, 409))["error"]!.ToString());
        await Post(Commit, edit, 409);
        Assert.Equal(g["revision"]!.ToString(), (await Get(Graph))["revision"]!.ToString());
    }

    [Fact]
    public async Task SafeModeAuthAndReceiptIsolation()
    {
        Write("a", Package("a"));
        Start();
        Assert.Equal(401, (int)(await client.GetAsync(Graph)).StatusCode);
        await Authenticate();
        var g = await Get(Graph);
        var edit = Edit(g, Enable(g, "a"));
        var committed = await Post(Commit, edit);
        Assert.True(Flag(Node(committed, "a"), "effective"));
        var modified = System.Text.Json.JsonSerializer.SerializeToNode(edit)!;
        modified["actions"]![0]!["kind"] = "install";
        await Post(Commit, modified, 409);
        modified["expectedSubjectId"] = Guid.NewGuid();
        await Post(Preview, modified, 409);
        await Post("/api/host/safe-mode", new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(), enabled = true });
        await Post(Commit, edit, 503);
        Assert.Equal(503, (int)(await client.GetAsync(Graph)).StatusCode);
        client.DefaultRequestHeaders.Remove(Csrf);
        await Post(Commit, edit, 403);
    }

    [Fact]
    public async Task ExplicitBindingCannotExceedCapacity()
    {
        Write("a", Package("a", [Port("x", "input", "X")]));
        foreach (var id in new[] { "b", "c" }) Write(id, Package(id, [Port("x", "output", "X")]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        var edit = Edit(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"),
            new { kind = "connect", from = "b/main/x", to = "a/main/x" },
            new { kind = "connect", from = "c/main/x", to = "a/main/x" });
        Assert.Equal("capacity", (await Post(Commit, edit, 409))["error"]!.ToString());
        Assert.Empty((await Get(Graph))["bindings"]!.AsArray());
    }

    [Fact]
    public async Task ReadOnlyStorageBlocksPluginChanges()
    {
        if (OperatingSystem.IsWindows()) return;
        Start();
        await Authenticate();
        var path = Path.Combine(root, "host.db");
        var mode = File.GetUnixFileMode(path);
        try
        {
            File.SetUnixFileMode(path, UnixFileMode.UserRead);
            Assert.Equal(503, (int)(await client.GetAsync(Graph)).StatusCode);
            await Stage("aar-plugin.json", Package("x"), 503);
        }
        finally { File.SetUnixFileMode(path, mode); }
    }

    [Fact]
    public async Task CorruptPluginStateFailsClosed()
    {
        Start();
        await Authenticate();
        await Get(Graph);
        using (var db = new SqliteConnection($"Data Source={Path.Combine(root, "host.db")};Pooling=false"))
        {
            db.Open();
            using var cmd = db.CreateCommand();
            cmd.CommandText = "UPDATE assembly_state SET payload='{}'";
            cmd.ExecuteNonQuery();
        }
        Assert.Equal(503, (int)(await client.GetAsync(Graph)).StatusCode);
    }
    [Fact]
    public async Task FaultingSubscriberDoesNotBlockBoundedCausalChain()
    {
        var original = Path.Combine(AppContext.BaseDirectory, "samples", "Writer");
        var writer = Directory.CreateDirectory(Path.Combine(Plugins, "writer"));
        foreach (var file in Directory.GetFiles(original)) File.Copy(file, Path.Combine(writer.FullName, Path.GetFileName(file)));
        object Event(string id, string direction, string contract) => new { id, direction, contract, scope = "local", interaction = "event", version = "1.0.0", permission = "use" };
        var manifest = new
        {
            pluginId = "test",
            name = "test",
            source = "test",
            runtime = "dotnet-assembly",
            assembly = "Test.dll",
            version = "1.0.0",
            permissions = new[] { "use" },
            parts = new[]{
                new{id="failure",ports=new[]{Event("fail","input","Sample.Changed")}},
                new{id="relay",ports=new[]{Event("start","input","Sample.Changed"),Event("echo","output","Echo"),Event("loop","input","Echo")}}
            }
        };
        Write("test", JsonSerializer.Serialize(manifest));
        File.Copy(typeof(PluginTests).Assembly.Location, Path.Combine(Plugins, "test", "Test.dll"));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        await Post(Commit, Edit(g, Enable(g, "test"), Enable(g, "sample.writer")));
        Start();
        await Authenticate();
        var response = await SavePage("sample.writer/main/edit", new { text = "ok" });
        var events = response["events"]!;
        Assert.Equal(1, events["failed"]!.GetValue<int>());
        Assert.Equal(9, events["delivered"]!.GetValue<int>());
        Assert.Equal(1, events["limited"]!.GetValue<int>());
    }

    [Fact]
    public async Task DeclaredPanelCanBeDisabledThroughExistingRoutes()
    {
        Write("a", Package("a", [new{id="panel",direction="output",contract="Manager.UI.Panel",
            interaction="ui-contribution",scope="local",permission="use",version="1.0.0"}]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        await Post(Commit, Edit(g, Enable(g, "a")));
        var panel = (await Get("/api/host/panels"))["panels"]![0]!;
        await Post("/api/host/panels/" + Uri.EscapeDataString(panel["panelId"]!.ToString()) + "/disable",
            new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid() });
        Assert.Empty((await Get("/api/ports/console"))["contributions"]!.AsArray());
    }

    [Fact]
    public async Task StagedDigestIsRecheckedAndCleanupCannotEscape()
    {
        Start();
        await Authenticate();
        var stage = await Stage("aar-plugin.json", Package("x"));
        var id = stage["stageId"]!.GetValue<Guid>();
        var path = Path.Combine(root, "staging", id.ToString("N"));
        File.AppendAllText(Path.Combine(path, "aar-plugin.json"), " ");
        var edit = Edit(await Get(Graph), new { kind = "install", pluginId = "x", stageId = id, digest = stage["digest"] });
        await Post(Commit, edit, 409);
        Assert.False(Directory.Exists(Plugins));
        (await client.DeleteAsync("/api/plugins/stage/" + id)).EnsureSuccessStatusCode();
        Assert.False(Directory.Exists(path));
    }
}

public sealed class SyntheticPlugin : IPlugin, IEventSubscriber
{
    public IPluginPart Create(string partId) => partId == "probe" ? new RuntimeProbe() : this;
    public void Receive(string input, PluginEvent message, IPluginStateStore state, IEventPublisher events)
    {
        if (input == "fail") throw new InvalidOperationException();
        if (input == "loop" && (message.CausationId == null || message.CorrelationId != state.Read("root")!.Value.GetGuid()))
            throw new InvalidOperationException();
        state.Write("root", JsonSerializer.SerializeToElement(message.CorrelationId));
        events.Publish("echo", message.Data);
    }
}
