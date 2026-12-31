using System.Net;
using System.Net.Http.Json;
using System.Text.Json.Nodes;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    const string Launch = "/api/ports/ui-launch", Call = "/api/ports/ui-call";
    const string UiPanel = "sample.notes/main/view";
    string Assets => Path.Combine(Plugins, "notes", "ui");

    JsonNode UiManifest()
    {
        var manifest = JsonNode.Parse(Manifest("declarative/NoteSettings"))!;
        manifest["permissions"]!.AsArray().Add("ui.execute");
        var ports = manifest["parts"]![0]!["ports"]!.AsArray();
        var panel = ports[0]!.DeepClone();
        panel["id"] = "view";
        panel["contract"] = "Manager.UI.Panel";
        panel["autoConnect"] = true;
        panel.AsObject().Remove("page");
        panel["panel"] = new JsonObject { ["title"] = "View", ["renderer"] = "plugin-ui" };
        ports.Add(panel);
        ports[0]!["autoConnect"] = true;
        var ui = new JsonObject { ["root"] = "ui", ["entry"] = "main.mjs", ["styles"] = new JsonArray("style.css") };
        ports[0]!["page"]!["ui"] = ui;
        panel["panel"]!["ui"] = ui.DeepClone();
        Directory.CreateDirectory(Assets);
        File.WriteAllText(Path.Combine(Assets, "main.mjs"), "export function mount() {}");
        File.WriteAllText(Path.Combine(Assets, "style.css"), "body {}");
        File.WriteAllText(Path.Combine(Assets, "data.json"), "{}");
        File.WriteAllText(Path.Combine(Plugins, "notes", "private.json"), "{}");
        return manifest;
    }

    [Theory]
    [InlineData("permission")]
    [InlineData("root")]
    [InlineData("entry")]
    [InlineData("styles")]
    [InlineData("renderer")]
    [InlineData("escape")]
    [InlineData("too-many")]
    [InlineData("reserved")]
    [InlineData("no-ui")]
    public void PluginUiRejectsInvalidBundles(string field)
    {
        var m = UiManifest();
        var ports = m["parts"]![0]!["ports"]!;
        var ui = ports[0]!["page"]!["ui"]!;
        switch (field)
        {
            case "permission": m["permissions"]!.AsArray().RemoveAt(1); break;
            case "root": ui["root"] = "../ui"; break;
            case "entry": ui["entry"] = "missing.js"; break;
            case "styles": ui["styles"] = new JsonArray("missing.css"); break;
            case "renderer": ports[4]!["panel"]!["renderer"] = "declarative"; break;
            case "too-many": ui["styles"] = new JsonArray(Enumerable.Range(0, 17).Select(_ => (JsonNode)"style.css").ToArray()); break;
            case "no-ui": ports[4]!["panel"]!.AsObject().Remove("ui"); break;
            case "reserved":
                File.WriteAllText(Path.Combine(Assets, "__aar_bootstrap__.js"), "export {}");
                ui["entry"] = "__aar_bootstrap__.js";
                break;
            case "escape": ui["entry"] = "../ui/main.mjs"; break;
        }
        Write("notes", m.ToJsonString());
        Assert.Empty(Packages.Scan(Plugins).Found);
    }

    async Task<JsonNode> ActivateUi()
    {
        Write("notes", UiManifest().ToJsonString());
        Start();
        await Authenticate();
        var graph = await Get(Graph);
        return await Post(Commit, Edit(graph, new { kind = "activate", pluginId = "sample.notes",
            digest = Node(graph, "sample.notes")["digest"]!.ToString(), grants = new[] { "use", "ui.execute" } }));
    }

    async Task<string> LaunchUi(string target = Notes) =>
        (await Post(Launch, new { target }))["launchToken"]!.ToString();

    static object UiGet(string launchToken, string? targetPort = null) =>
        new { launchToken, targetPort, contract = "Host.Management.Query", operation = "get" };

    [Fact]
    public async Task PluginUiAssemblyNeedsRestartAndNeverServesManifestOrDll()
    {
        const string target = "sample.writer/main/edit";
        var manifest = JsonNode.Parse(Manifest("samples/Writer"))!;
        manifest["permissions"]!.AsArray().Add("ui.execute");
        manifest["parts"]![0]!["ports"]![0]!["page"]!["ui"] = new JsonObject { ["entry"] = "main.js" };
        Write("writer", manifest.ToJsonString());
        var writer = Path.Combine(Plugins, "writer");
        File.Copy(Path.Combine(AppContext.BaseDirectory, "samples", "Writer", "Writer.dll"), Path.Combine(writer, "Writer.dll"));
        File.WriteAllText(Path.Combine(writer, "main.js"), "export function mount() {}");
        Start();
        await Authenticate();
        var graph = await Get(Graph);
        await Post(Commit, Edit(graph, new { kind = "activate", pluginId = "sample.writer",
            digest = Node(graph, "sample.writer")["digest"]!.ToString(), grants = new[] { "use", "ui.execute" } }));
        await Post(Launch, new { target }, 404);
        Start();
        await Authenticate();
        var prefix = $"/api/plugin-ui/{await LaunchUi(target)}/";
        Assert.Contains("mount", await client.GetStringAsync(prefix + "main.js"));
        foreach (var file in new[] { "Writer.dll", "aar-plugin.json" })
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(prefix + file)).StatusCode);
    }

    [Fact]
    public async Task PluginUiRequiresTrustAndBothGrants()
    {
        Write("notes", UiManifest().ToJsonString());
        Start();
        await Authenticate();
        var graph = await Get(Graph);
        await Post(Launch, new { target = UiPanel }, 403);
        await Post(Commit, Edit(graph, Enable(graph, "sample.notes")));
        await Post(Launch, new { target = Notes }, 403);
        Assert.Empty((await Get("/api/ports/console"))["contributions"]!.AsArray());
        Assert.Equal("permission", (await Get("/api/host/panels"))["panels"]![0]!["reason"]!.ToString());
    }

    [Fact]
    public async Task PluginUiOnlyServesScopedAssetsWithoutCookies()
    {
        await ActivateUi();
        var launch = await Post(Launch, new { target = UiPanel });
        var token = launch["launchToken"]!.ToString();
        Assert.Equal(64, token.Length);
        var prefix = $"/api/plugin-ui/{token}/";
        using var guest = factory!.CreateClient();
        using var html = await guest.GetAsync(launch["entryUrl"]!.ToString());
        html.EnsureSuccessStatusCode();
        Assert.Contains(prefix, html.Headers.GetValues("Content-Security-Policy").Single());
        Assert.True(html.Headers.CacheControl!.NoStore);
        Assert.Equal("*", html.Headers.GetValues("Access-Control-Allow-Origin").Single());
        Assert.Contains("__aar_bootstrap__.js", await html.Content.ReadAsStringAsync());
        Assert.Contains("mount", await guest.GetStringAsync(prefix + "main.mjs"));
        foreach (var path in new[] { "aar-plugin.json", "private.json", "x.dll", "..%2Fprivate.json" })
            Assert.Equal(HttpStatusCode.NotFound, (await guest.GetAsync(prefix + path)).StatusCode);
        guest.DefaultRequestHeaders.Host = "example.org";
        Assert.Equal(HttpStatusCode.Forbidden, (await guest.GetAsync(prefix + "style.css")).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await guest.PostAsJsonAsync(Call, UiGet(token, Notes))).StatusCode);
        (await client.DeleteAsync(Launch + "/" + token)).EnsureSuccessStatusCode();
        await Post(Call, UiGet(token, Notes), 401);
    }

    [Theory]
    [InlineData("main.mjs")]
    [InlineData("style.css")]
    [InlineData("data.json")]
    [InlineData("revoke")]
    [InlineData("uninstall")]
    [InlineData("disable")]
    [InlineData("disconnect")]
    [InlineData("panel")]
    [InlineData("safe")]
    [InlineData("logout")]
    public async Task PluginUiRevocationIsPermanent(string action)
    {
        var graph = await ActivateUi();
        var token = await LaunchUi(UiPanel);
        var config = (await Get())["config"]!;
        object ChangeUi(bool enabled) => new { expectedSubjectId, expectedRevision = config["revision"]!.GetValue<long>(),
            changeId = Guid.NewGuid(), enabled };
        switch (action)
        {
            case "logout": await Post("/api/auth/logout", new { }); break;
            case "safe":
                config = await Post("/api/host/safe-mode", ChangeUi(true));
                await Post("/api/host/safe-mode", ChangeUi(false));
                break;
            case "panel":
                var path = "/api/host/panels/" + Uri.EscapeDataString(UiPanel);
                object Toggle() => new { expectedSubjectId, expectedRevision = config["revision"]!.GetValue<long>(), changeId = Guid.NewGuid() };
                config = await Post(path + "/disable", Toggle());
                await Post(path + "/enable", Toggle());
                break;
            case "disconnect":
                await Post(Commit, Edit(graph, new { kind = action, from = UiPanel, to = "host.console/management/panels" }));
                break;
            case "disable": case "revoke": case "uninstall":
                await Post(Commit, Edit(graph, new { kind = action, pluginId = "sample.notes" }));
                break;
            default: File.AppendAllText(Path.Combine(Assets, action), " "); break;
        }
        if (action == "main.mjs")
        {
            await Post(Call, UiGet(token, Notes), 401);
            File.WriteAllText(Path.Combine(Assets, action), "export function mount() {}");
            await LaunchUi(UiPanel);
        }
        using var response = await client.GetAsync($"/api/plugin-ui/{token}/main.mjs");
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        await Post(Call, UiGet(token, Notes), 401);
    }

    [Fact]
    public async Task PluginUiRejectsOtherSessionsAndOtherBoundPlugins()
    {
        var other = JsonNode.Parse(Manifest("declarative/NoteSettings"))!;
        other["pluginId"] = "other";
        other["parts"]![0]!["ports"]![0]!["autoConnect"] = true;
        Write("other", other.ToJsonString());
        var graph = await ActivateUi();
        await Post(Commit, Edit(graph, Enable(graph, "other")));
        await Query("other/main/edit");
        var token = await LaunchUi(UiPanel);
        await Post(Call, UiGet(token, "other/main/edit"), 403);
        using var second = factory!.CreateClient();
        second.DefaultRequestHeaders.Add("Origin", "http://127.0.0.1:5173");
        var login = await second.PostAsJsonAsync(Login, new { token = Token });
        second.DefaultRequestHeaders.Add(Csrf, (await login.Content.ReadFromJsonAsync<JsonNode>())!["csrfToken"]!.ToString());
        Assert.Equal(HttpStatusCode.Unauthorized, (await second.PostAsJsonAsync(Call, UiGet(token, Notes))).StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, (await second.DeleteAsync(Launch + "/" + token)).StatusCode);
        await Post(Call, UiGet(token, Notes));
        client.DefaultRequestHeaders.Remove(Csrf);
        await Post(Call, UiGet(token, Notes), 403);
        Assert.Equal(HttpStatusCode.Forbidden, (await client.DeleteAsync(Launch + "/" + token)).StatusCode);
    }

    [Fact]
    public async Task PluginUiScopedCallsPreserveConflictsAndPersistence()
    {
        var graph = await ActivateUi();
        var launchToken = await LaunchUi();
        await Post(Call, UiGet(launchToken, "other/main/edit"), 403);
        Assert.Equal("no_data", (await Post(Call, UiGet(launchToken)))["status"]!.ToString());
        object SaveUi() => new { launchToken, contract = "Host.Management.Command", operation = "save",
            payload = Note("ui", 1), expectedSubjectId, expectedRevision = graph["revision"]!.GetValue<long>(),
            expectedSettingsRevision = 0, changeId = Guid.NewGuid() };
        await Post(Call, new { launchToken, contract = "Host.Management.Command", operation = "save",
            payload = Note("no revision", 1) }, 400);
        var save = SaveUi();
        var receipt = await Post(Call, save);
        Assert.True(JsonNode.DeepEquals(receipt, await Post(Call, save)));
        Assert.Equal("settings_conflict", (await Post(Call, SaveUi(), 409))["error"]!.ToString());
        Start();
        await Authenticate();
        await Post(Call, UiGet(launchToken), 401);
        Assert.Equal("ui", (await Post(Call, UiGet(await LaunchUi())))["values"]!["text"]!.ToString());
    }
}
