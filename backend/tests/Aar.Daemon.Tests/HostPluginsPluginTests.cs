using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.Data.Sqlite;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    const string PluginsQuery = "Host.Plugins.Query", PluginsCommand = "Host.Plugins.Command";
    const string CanvasPanel = CanvasId + "/main/panel", Review = "/api/ports/ui-review";
    static object ReadGraph(string launchToken) => new { launchToken, contract = PluginsQuery, operation = "snapshot" };

    [Fact]
    public async Task PluginsSnapshotAndLayoutReceipts()
    {
        Preload();
        Start();
        await Authenticate();
        var token = await LaunchUi(CanvasPanel);
        var snapshot = await Post(Call, ReadGraph(token));
        Assert.True(JsonNode.DeepEquals(await Get(Graph), snapshot["graph"]));
        Assert.True(JsonNode.DeepEquals(await Get(Layout), snapshot["layout"]));
        Assert.True(JsonNode.DeepEquals(await Menu(), snapshot["contributions"]));
        Assert.Equal(Plugins, snapshot["pluginsPath"]!.ToString());
        Assert.NotNull(snapshot["panelOverrides"]);
        Assert.DoesNotContain(token, snapshot.ToString());
        Assert.DoesNotContain("csrf", snapshot.ToString());
        object Save(string launchToken, Guid changeId, int zoom = 1) => new
        {
            launchToken, contract = PluginsCommand, operation = "save-layout", expectedSubjectId,
            expectedRevision = 0, changeId, payload = new { viewport = new { x = 1, y = 2, zoom }, nodes = new { } }
        };
        var key = Guid.NewGuid();
        var saved = await Post(Call, Save(token, key));
        Assert.True(JsonNode.DeepEquals(saved, await Post(Call, Save(token, key))));
        var other = await LaunchUi(CanvasPanel);
        var conflict = await Post(Call, Save(other, Guid.NewGuid()), 409);
        Assert.Equal("revision_conflict", conflict["error"]!.ToString());
        Assert.True(JsonNode.DeepEquals(saved, conflict["current"]));
        Assert.Equal("change_id_reused", (await Post(Call, Save(token, key, 2), 409))["error"]!.ToString());
        Assert.Equal("invalid_layout", (await Post(Call, Save(token, key, 0), 400))["error"]!.ToString());
        using var db = new SqliteConnection($"Data Source={Path.Combine(root, "host.db")};Pooling=false");
        db.Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "UPDATE canvas_layout SET payload='{}'";
        cmd.ExecuteNonQuery();
        var degraded = await Post(Call, ReadGraph(token));
        Assert.NotNull(degraded["graph"]);
        Assert.Null(degraded["layout"]);
        Assert.Equal("layout_corrupt", degraded["layoutError"]!.ToString());
        await Post(Call, Save(token, key), 503);
    }

    object GraphCall(string launchToken, JsonNode graph, bool preview, params object[] actions) => new
    {
        launchToken, contract = preview ? PluginsQuery : PluginsCommand, operation = preview ? "preflight" : "commit",
        expectedSubjectId, expectedRevision = graph["revision"], changeId = Guid.NewGuid(), payload = new { actions }
    };

    [Fact]
    public async Task PluginsGraphChangesAndForbiddenActions()
    {
        Preload();
        Write("a", Package("a", [Port("x", "output", "X")]));
        foreach (var id in new[] { "b", "c" }) Write(id, Package(id, [Port("x", "input", "X")]));
        Start();
        await Authenticate();
        var token = await LaunchUi(CanvasPanel);
        var g = await Get(Graph);
        g = await Post(Commit, Edit(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c")));
        object Link(string kind, string peer) => new { kind, from = "a/main/x", to = peer + "/main/x" };
        foreach (var preview in new[] { true, false })
        foreach (var kind in new[] { "install", "trust", "activate", "enable" })
        {
            var forbidden = new { kind, pluginId = "a", stageId = kind == "enable" ? Guid.NewGuid() : (Guid?)null };
            var response = await Post(Call, GraphCall(token, g, preview, Link("connect", "b"), forbidden), 403);
            Assert.Equal("permission", response["error"]!.ToString());
        }
        foreach (var preview in new[] { true, false })
            await Post(Call, GraphCall(token, g, preview, new { kind = "enable", pluginId = "a", stageId = "bad" }), 403);
        var before = await Post(Call, GraphCall(token, g, true, Link("connect", "b")));
        Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
        var commit = GraphCall(token, g, false, Link("connect", "b"));
        g = await Post(Call, commit);
        Assert.True(JsonNode.DeepEquals(before, g));
        Assert.True(JsonNode.DeepEquals(g, await Post(Call, commit)));
        g = await Post(Call, GraphCall(token, g, false, Link("disconnect", "b"), Link("connect", "c")));
        Assert.Contains(g["bindings"]!.AsArray(), b => b!["to"]!.ToString() == "c/main/x");
        foreach (var kind in new[] { "disable", "enable", "revoke", "uninstall" })
        {
            g = await Post(Call, GraphCall(token, g, false, new { kind, pluginId = "c" }));
            Assert.Equal(kind == "enable", Flag(Node(g, "c"), "enabled"));
        }
        Assert.False(Flag(Node(g, "c"), "installed"));
        var status = await Post(Call, new { launchToken = token, contract = PluginsCommand, operation = "rescan" });
        Assert.Equal(expectedSubjectId, status["subjectId"]!.GetValue<Guid>());
        Assert.True(Flag(status, "ready"));
        Assert.True(Flag(status, "pluginsDirectoryExists"));
        Assert.Equal(3, status.AsObject().Count);
    }

    [Fact]
    public async Task PluginsPreflightPreservesStartupCycle()
    {
        Preload();
        Write("a", Package("a", [Port("out", "output", "X", true, 0), Port("in", "input", "Y", false, 0)]));
        Write("b", Package("b", [Port("out", "output", "Y", true, 0), Port("in", "input", "X", false, 0)]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        g = await Post(Commit, Edit(g, Enable(g, "a")));
        g = await Post(Commit, Edit(g, new { kind = "disable", pluginId = "a" }, Enable(g, "b")));
        var request = GraphCall(await LaunchUi(CanvasPanel), g, true, new { kind = "enable", pluginId = "a" });
        var error = await Post(Call, request, 409);
        Assert.Equal("startup_cycle", error["error"]!.ToString());
        Assert.NotEmpty(error["cycle"]!.AsArray());
        Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
    }

    async Task UiStage(string token, int status, string? port = null)
    {
        using var form = new MultipartFormDataContent();
        form.Add(new StringContent(Package("staged")), "files", "aar-plugin.json");
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/ports/ui-stage") { Content = form };
        request.Headers.Add("X-Aar-Ui-Launch", token);
        if (port != null) request.Headers.Add("X-Aar-Ui-Port", port);
        using var response = await client.SendAsync(request);
        Assert.Equal(status, (int)response.StatusCode);
        if (status == 200)
        {
            var upload = await response.Content.ReadFromJsonAsync<JsonNode>();
            Assert.Equal("staged", upload!["target"]!.ToString());
            Assert.NotNull(upload["stageId"]);
            Assert.False(Directory.Exists(Path.Combine(Plugins, "staged")));
        }
    }

    [Fact]
    public async Task PluginsReplacementReadOnlyAndReview()
    {
        const string id = "other.workspace";
        Preload();
        Write(CanvasPath, Manifest("plugins/" + CanvasPath).Replace(CanvasId, id));
        CopyStatus();
        Start();
        await Authenticate();
        var g = await Get(Graph);
        var digest = Node(g, id)["digest"];
        g = await Post(Commit, Edit(g, new { kind = "activate", pluginId = id, digest,
            grants = new[] { "use", "ui.execute", "host.plugins.read" } }));
        var launchToken = await LaunchUi(id + "/main/panel");
        await Post(Call, ReadGraph(launchToken));
        await Post(Review, new { launchToken, pluginId = StatusId });
        await Post(Review, new { launchToken = await LaunchUi(StatusPanel), pluginId = id });
        await Post(Review, new { launchToken, pluginId = "missing" }, 404);
        await Post(Call, GraphCall(launchToken, g, false, new { kind = "disable", pluginId = StatusId }), 403);
        await UiStage(launchToken, 403);
        Assert.False(Directory.Exists(Path.Combine(root, "staging")));
        await Post(Commit, Edit(g, new { kind = "trust", pluginId = id, digest,
            grants = new[] { "use", "ui.execute", "host.plugins.read", "host.plugins.manage" } }));
        await UiStage(launchToken, 403, id + "/main/pluginsQuery");
        await UiStage(launchToken, 200, id + "/main/pluginsCommand");
        Write("duplicate", Package(StatusId));
        await Post(Review, new { launchToken, pluginId = StatusId }, 409);
        client.DefaultRequestHeaders.Remove(Csrf);
        await UiStage(launchToken, 403);
        await Post(Review, new { launchToken, pluginId = id }, 403);
    }

    [Theory]
    [InlineData("disable")]
    [InlineData("revoke")]
    [InlineData("tamper")]
    [InlineData("disconnect")]
    public async Task PluginsOldLaunchFailsBeforeStaging(string reason)
    {
        Preload();
        Start();
        await Authenticate();
        var launchToken = await LaunchUi(CanvasPanel);
        if (reason == "tamper") File.AppendAllText(Path.Combine(Plugins, CanvasPath, "ui/main.mjs"), " ");
        else
        {
            object action = reason == "disconnect"
                ? new { kind = reason, from = "host.console/management/host-plugins-query", to = CanvasId + "/main/pluginsQuery" }
                : new { kind = reason, pluginId = CanvasId };
            await Post(Commit, Edit(await Get(Graph), action));
        }
        await UiStage(launchToken, 401);
        Assert.False(Directory.Exists(Path.Combine(root, "staging")));
        await Post(Review, new { launchToken, pluginId = CanvasId }, 401);
        await Post(Call, ReadGraph(launchToken), 401);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    public void PluginsPortsRejectWeakerManifestPermissions(int index)
    {
        Preload();
        var manifest = JsonNode.Parse(Manifest("plugins/" + CanvasPath))!;
        manifest["parts"]![0]!["ports"]![index]!["permission"] = "use";
        Write(CanvasPath, manifest.ToJsonString());
        Assert.Empty(Packages.Scan(Plugins).Found);
    }

    [Fact]
    public async Task PluginsUnrelatedLaunchCannotReviewOrUpload()
    {
        await ActivateUi();
        var launchToken = await LaunchUi(UiPanel);
        await Post(Review, new { launchToken, pluginId = "sample.notes" }, 403);
        await UiStage(launchToken, 403);
    }

    sealed class ChangingUpload(byte[] data, Func<Task> change) : MemoryStream(data)
    {
        public bool Changed { get; private set; }

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            if (!Changed)
            {
                await change();
                Changed = true;
            }
            return await base.ReadAsync(buffer, cancellationToken);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task PluginsRecheckCommandAfterUploadBeforeCreatingStage(bool disconnect)
    {
        Preload();
        Start();
        using var login = await client.PostAsJsonAsync(Login, new { token = Token });
        var cookie = login.Headers.GetValues("Set-Cookie").Single().Split(';')[0];
        var csrf = (await login.Content.ReadFromJsonAsync<JsonNode>())!["csrfToken"]!.ToString();
        client.DefaultRequestHeaders.Add(Csrf, csrf);
        var launchToken = await LaunchUi(CanvasPanel);
        var g = await Get(Graph);
        expectedSubjectId = g["subjectId"]!.GetValue<Guid>();
        object action = disconnect
            ? new { kind = "disconnect", from = "host.console/management/host-plugins-command", to = CanvasId + "/main/pluginsCommand" }
            : new { kind = "trust", pluginId = CanvasId, digest = Node(g, CanvasId)["digest"],
                grants = new[] { "use", "ui.execute", "host.plugins.read" } };
        using var form = new MultipartFormDataContent();
        form.Add(new StringContent(Package("staged")), "files", "aar-plugin.json");
        using var body = new ChangingUpload(await form.ReadAsByteArrayAsync(), () => Post(Commit, Edit(g, action)));
        var result = await factory!.Server.SendAsync(context =>
        {
            var request = context.Request;
            request.Method = "POST";
            request.Path = "/api/ports/ui-stage";
            request.Headers.Cookie = cookie;
            request.Headers.Origin = "http://127.0.0.1:5173";
            request.Headers[Csrf] = csrf;
            request.Headers["X-Aar-Ui-Launch"] = launchToken;
            request.ContentType = form.Headers.ContentType!.ToString();
            request.ContentLength = body.Length;
            request.Body = body;
        });
        Assert.True(body.Changed);
        Assert.Equal(403, result.Response.StatusCode);
        Assert.False(Directory.Exists(Path.Combine(root, "staging")));
        await Post(Call, ReadGraph(launchToken));
        await Post(Call, new { launchToken, contract = PluginsCommand, operation = "rescan" }, 403);
        await Post(Review, new { launchToken, pluginId = CanvasId });
    }
}
