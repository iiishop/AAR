using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    const string StatusId = "official.manager.status", StatusPanel = StatusId + "/main/panel";
    const string StatusQuery = "Host.Status.Query", StatusCommand = "Host.Status.Command";
    string StatusDir => Path.Combine(Plugins, "status");

    void CopyStatus()
    {
        var source = Path.Combine(AppContext.BaseDirectory, "plugins/official/manager/status");
        foreach (var file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
        {
            var dest = Path.Combine(StatusDir, Path.GetRelativePath(source, file));
            Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
            File.Copy(file, dest);
        }
    }

    static object Snapshot(string launchToken) => new { launchToken, contract = StatusQuery, operation = "snapshot" };

    [Fact]
    public async Task StatusNavigationAndSnapshot()
    {
        CopyStatus();
        Start();
        await Authenticate();
        var nav = (await Get("/api/ports/console"))["navigation"];
        Assert.NotNull(nav);
        Assert.Equal(CanvasId + "/main/panel", nav["defaultPanel"]!.ToString());
        Assert.Equal(StatusPanel, nav["panelOrder"]![1]!.ToString());
        var token = await LaunchUi(StatusPanel);
        var data = await Post(Call, Snapshot(token));
        Assert.True(JsonNode.DeepEquals(await Get(), data["status"]));
        Assert.True(JsonNode.DeepEquals(await Get(PanelList), data["panels"]));
        Assert.NotNull(data["ports"]!["contributions"]);
        Assert.NotNull(data["gaps"]);
        Assert.NotNull(data["conflicts"]);
        Assert.DoesNotContain(token, data.ToString());
        Assert.DoesNotContain("csrf", data.ToString());
        await Post(Call, new { launchToken = token, contract = StatusCommand, operation = "rebuild-storage" }, 403);
    }

    [Fact]
    public async Task StatusInvalidDistributionDoesNotFallBackToEmbedded()
    {
        Preload();
        Start(distribution: Path.Combine(root, "absent"));
        await Authenticate();
        Assert.Contains("distribution_invalid", (await Get()).ToString());
        Assert.Empty(await Menu());
    }

    [Fact]
    public void OfficialDistributionMatchesEveryFile()
    {
        var dir = Path.Combine(AppContext.BaseDirectory, "plugins/official/manager");
        var found = Packages.Scan(dir);
        Assert.Empty(found.Errors);
        var config = Distribution.Load(new(root, Plugins));
        Assert.False(config.Invalid);
        Assert.Equal(2, config.Preinstalled.Length);
        Assert.Equal(config.Preinstalled.Length, found.Found.Count);
        foreach (var p in found.Found)
        {
            var entry = config.Preinstalled.Single(x => x.PluginId == p.Id);
            Assert.True(entry.Digest == p.Digest, $"{p.Id} digest = {p.Digest}");
        }
    }

    [Theory]
    [InlineData("aar-plugin.json")]
    [InlineData("ui/main.mjs")]
    [InlineData("ui/style.css")]
    [InlineData("extra.txt")]
    public async Task StatusModifiedPackageNeverBootstraps(string file)
    {
        CopyStatus();
        File.AppendAllText(Path.Combine(StatusDir, file), " ");
        Start();
        await Authenticate();
        Assert.False(Flag(Node(await Get(Graph), StatusId), "trusted"));
        Assert.Empty(await Menu());
    }

    string DistributionFile => Path.Combine(root, "config.json");
    string CustomConfig(string id, string digest, string grants = """["use","ui.execute","host.status.read","host.status.manage"]""") =>
        $$$"""
        { "schemaVersion": 1, "preinstalled": [
            { "pluginId":"{{{id}}}", "digest":"{{{digest}}}", "grants":{{{grants}}} }
          ], "defaultBindings":[{"from":"{{{id}}}/main/panel","to":"host.console/management/panels"}],
          "navigation":{"defaultPanel":"{{{id}}}/main/panel","panelOrder":[]} }
        """;

    [Theory]
    [InlineData("inside")]
    [InlineData("link")]
    [InlineData("parent-link")]
    [InlineData("unknown")]
    [InlineData("duplicate")]
    [InlineData("grant")]
    [InlineData("bad-binding")]
    [InlineData("bad-schema")]
    [InlineData("null")]
    public async Task StatusDistributionRejectsUnsafeOverrides(string reason)
    {
        if (OperatingSystem.IsWindows() && reason is "link" or "parent-link") return;
        CopyStatus();
        var digest = Assert.Single(Packages.Scan(Plugins).Found).Digest;
        var json = CustomConfig(StatusId, digest);
        var path = DistributionFile;
        switch (reason)
        {
            case "inside": path = Path.Combine(Plugins, "config.json"); break;
            case "unknown": json = json.Replace("\"grants\"", "\"x\":1,\"grants\""); break;
            case "duplicate": json = json.Replace("\"grants\"", "\"grants\":[],\"grants\""); break;
            case "grant": json = CustomConfig(StatusId, digest, """["use","other"]"""); break;
            case "bad-binding": json = json.Replace("/management/panels", "/management/query"); break;
            case "bad-schema": json = json.Replace(": 1,", ": 2,"); break;
            case "null": json = json.Replace("\"panelOrder\":[]", "\"panelOrder\":null"); break;
        }
        File.WriteAllText(path, json);
        if (reason == "link") path = File.CreateSymbolicLink(Path.Combine(root, "link"), path).FullName;
        if (reason == "parent-link")
        {
            var parent = Directory.CreateDirectory(Path.Combine(root, "config"));
            File.Move(path, Path.Combine(parent.FullName, "config.json"));
            path = Path.Combine(Directory.CreateSymbolicLink(Path.Combine(root, "link"), parent.FullName).FullName, "config.json");
        }
        Start(distribution: path);
        await Authenticate();
        Assert.Contains("distribution_invalid", (await Get()).ToString());
        Assert.False(Flag(Node(await Get(Graph), StatusId), "trusted"));
        Assert.Empty(await Menu());
    }

    [Fact]
    public async Task StatusReplacementAndUpgradeAndReadOnlyGrant()
    {
        const string id = "other.panel";
        CopyStatus();
        var manifest = JsonNode.Parse(File.ReadAllText(Path.Combine(StatusDir, "aar-plugin.json")))!;
        manifest["pluginId"] = id;
        manifest["parts"]![0]!["ports"]![0]!["autoConnect"] = false;
        Write("status", manifest.ToJsonString());
        void Configure()
        {
            var digest = Assert.Single(Packages.Scan(Plugins).Found).Digest;
            File.WriteAllText(DistributionFile, CustomConfig(id, digest));
            Start(distribution: DistributionFile);
        }
        Configure();
        await Authenticate();
        Assert.Equal(id + "/main/panel", (await Get("/api/ports/console"))["navigation"]!["defaultPanel"]!.ToString());
        var launchToken = await LaunchUi(id + "/main/panel");
        await Post(Call, Snapshot(launchToken));
        var rescan = new { launchToken, contract = StatusCommand, operation = "rescan" };
        await Post(Call, rescan);
        var graph = await Get(Graph);
        await Post(Commit, Edit(graph, new { kind = "trust", pluginId = id, digest = Node(graph, id)["digest"],
            grants = new[] { "use", "ui.execute", "host.status.read" } }));
        await Post(Call, Snapshot(launchToken));
        await Post(Call, rescan, 403);
        await Post(Call, Snapshot(await LaunchUi(id + "/main/panel")));
        File.AppendAllText(Path.Combine(StatusDir, "ui/main.mjs"), " ");
        Configure();
        await Authenticate();
        Assert.False(Flag(Node(await Get(Graph), id), "trusted"));
        Assert.Empty(await Menu());
    }

    [Fact]
    public async Task StatusCannotBeCalledThroughSettingsOrWrongTarget()
    {
        CopyStatus();
        await ActivateUi();
        var launchToken = await LaunchUi();
        await Post(Call, Snapshot(launchToken), 403);
        await Post(Call, new { launchToken, contract = StatusCommand, operation = "rescan",
            targetPort = StatusId + "/main/statusCommand" }, 403);
        await Post(Call, new { launchToken = await LaunchUi(StatusPanel), contract = StatusQuery,
            operation = "snapshot", targetPort = Notes }, 403);
    }

    [Theory]
    [InlineData("revoke")]
    [InlineData("disable")]
    [InlineData("tamper")]
    [InlineData("safe")]
    [InlineData("panel")]
    public async Task StatusInvalidatesOldLaunch(string action)
    {
        CopyStatus();
        Start();
        await Authenticate();
        var launchToken = await LaunchUi(StatusPanel);
        var revision = (await Get())["config"]!["revision"];
        object Command(string operation, object payload) => new { launchToken, contract = StatusCommand, operation,
            payload, expectedSubjectId, expectedRevision = revision, changeId = Guid.NewGuid() };
        switch (action)
        {
            case "safe": await Post(Call, Command("set-safe-mode", new { enabled = true })); break;
            case "panel": await Post(Call, Command("toggle-panel", new { panelId = StatusPanel, enabled = false })); break;
            case "tamper": File.AppendAllText(Path.Combine(StatusDir, "ui/style.css"), " "); break;
            default: await Post(Commit, Edit(await Get(Graph), new { kind = action, pluginId = StatusId })); break;
        }
        await Post(Call, Snapshot(launchToken), 401);
        await Post(Call, Command("set-safe-mode", new { enabled = false }), 401);
    }

    [Fact]
    public async Task StatusSerializesWritesAndChecksReceipts()
    {
        CopyStatus();
        Start();
        await Authenticate();
        var launchToken = await LaunchUi(StatusPanel);
        var revision = (await Get())["config"]!["revision"]!.GetValue<long>();
        var contract = StatusCommand;
        object SaveRequest(Guid changeId, Guid subject, string label) => new { launchToken, contract,
            operation = "save-credentials", expectedSubjectId = subject, expectedRevision = revision, changeId,
            payload = new { credentials = new[] { new { key = "demo", provider = "test", referenceId = "ref", label } } } };
        await Post(Call, new { launchToken, contract, operation = "save-credentials" }, 400);
        var wrong = await Post(Call, SaveRequest(Guid.NewGuid(), Guid.NewGuid(), "wrong"), 409);
        Assert.Equal("subject_changed", wrong["error"]!.ToString());
        var ids = new[] { Guid.NewGuid(), Guid.NewGuid() };
        var results = await Task.WhenAll(ids.Select(id => client.PostAsJsonAsync(Call, SaveRequest(id, expectedSubjectId, "test"))));
        var winner = Assert.Single(results, r => r.IsSuccessStatusCode);
        var id = ids[Array.IndexOf(results, winner)];
        var loser = Assert.Single(results, r => (int)r.StatusCode == 409);
        var error = (await loser.Content.ReadFromJsonAsync<JsonNode>())!;
        Assert.Equal("revision_conflict", error["error"]!.ToString());
        var saved = await Post(Call, SaveRequest(id, expectedSubjectId, "test"));
        Assert.True(JsonNode.DeepEquals(saved, error["current"]));
        Assert.Equal("change_id_reused", (await Post(Call, SaveRequest(id, expectedSubjectId, "other"), 409))["error"]!.ToString());
        object RestoreRequest(bool confirm) => new { launchToken, contract, operation = "restore-last-good",
            expectedSubjectId, expectedRevision = revision + 1, changeId = Guid.NewGuid(), payload = new { confirm } };
        await Post(Call, RestoreRequest(false), 400);
        await Post(Call, RestoreRequest(true));
    }

    [Theory]
    [InlineData(1001, "host.status.manage")]
    [InlineData(-1001, "host.status.manage")]
    [InlineData(0, "use")]
    public void StatusManifestCannotDowngradePermissionOrExceedOrder(int order, string permission)
    {
        CopyStatus();
        var manifest = JsonNode.Parse(File.ReadAllText(Path.Combine(StatusDir, "aar-plugin.json")))!;
        var ports = manifest["parts"]![0]!["ports"]!;
        ports[0]!["panel"]!["order"] = order;
        ports[2]!["permission"] = permission;
        Write("status", manifest.ToJsonString());
        Assert.Empty(Packages.Scan(Plugins).Found);
    }

    [Fact]
    public async Task StatusCommandRequiresLiveBindingEvenWithFullGrants()
    {
        CopyStatus();
        Start();
        await Authenticate();
        var launchToken = await LaunchUi(StatusPanel);
        await Post(Commit, Edit(await Get(Graph), new { kind = "disconnect",
            from = "host.console/management/host-status-command", to = StatusId + "/main/statusCommand" }));
        await Post(Call, Snapshot(launchToken));
        await Post(Call, new { launchToken, contract = StatusCommand, operation = "rescan" }, 403);
    }

    [Fact]
    public async Task StatusDuplicatePackagesDoNotBootstrap()
    {
        CopyStatus();
        var second = Path.Combine(Plugins, "copy");
        Directory.CreateDirectory(Path.Combine(second, "ui"));
        foreach (var file in Directory.GetFiles(StatusDir, "*", SearchOption.AllDirectories))
            File.Copy(file, Path.Combine(second, Path.GetRelativePath(StatusDir, file)));
        Start();
        await Authenticate();
        var packages = (await Get(Graph))["packages"]!.AsArray();
        Assert.Equal(2, packages.Count);
        Assert.All(packages, p => Assert.False(Flag(p!, "installed")));
        Assert.Empty(await Menu());
    }

    [Fact]
    public void StatusDistributionRejectsPluginRootAlias()
    {
        if (OperatingSystem.IsWindows()) return;
        Directory.CreateDirectory(Plugins);
        var alias = Directory.CreateSymbolicLink(Path.Combine(root, "alias"), Plugins);
        var path = Path.Combine(Plugins, "config.json");
        File.WriteAllText(path, """{"schemaVersion":1,"preinstalled":[]}""");
        Assert.True(Distribution.Load(new(root, alias.FullName, path)).Invalid);
    }

    [Fact]
    public async Task StatusNavigationUsesEmbeddedDefaultsWhenOnlyOrderIsOverridden()
    {
        File.WriteAllText(DistributionFile, """
            {"schemaVersion":1,"preinstalled":[],"navigation":{"panelOrder":[]}}
            """);
        Start(distribution: DistributionFile);
        await Authenticate();
        var navigation = (await Get("/api/ports/console"))["navigation"]!;
        Assert.Empty(navigation["panelOrder"]!.AsArray());
        Assert.Equal(CanvasId + "/main/panel", navigation["defaultPanel"]!.ToString());
    }
}
