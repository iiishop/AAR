using Aar.Contracts;
using Microsoft.Extensions.DependencyInjection;
using System.Net.Http.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Data.Sqlite;

namespace Aar.Daemon.Tests;

public class ManagementTests : IDisposable
{
    readonly string root = Directory.CreateTempSubdirectory().FullName;
    string Database => Path.Combine(root, "host.db");
    string Plugins => Path.Combine(root, "plugins");
    const string Status = "/api/host/status";
    const string Save = "/api/host/config";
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

    IPluginCatalogProvider? catalog;
    void Start(string token = Token)
    {
        client?.Dispose();
        factory?.Dispose();
        factory = new WebApplicationFactory<Program>().WithWebHostBuilder(b =>
        {
            if (catalog != null) b.ConfigureServices(s => s.AddSingleton(catalog));
            b.UseSetting("AAR_DATA_DIR", root);
            b.UseSetting("AAR_PLUGINS_DIR", Plugins);
            b.UseSetting("AAR_ADMIN_TOKEN", token);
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
    public async Task ManagementRequiresSessionOriginAndCsrf()
    {
        Start();
        Assert.Equal(401, (int)(await client.GetAsync(Status)).StatusCode);
        await Post(Save, new {}, 401);
        await Post(Login, new { token = "invalid" }, 401);
        using var login = await client.PostAsJsonAsync(Login, new { token = Token });
        var cookie = login.Headers.GetValues("Set-Cookie").Single().ToLowerInvariant();
        Assert.Contains("httponly", cookie);
        Assert.Contains("samesite=strict", cookie);
        await Post("/api/host/rescan", new {}, 403);
        client.DefaultRequestHeaders.Add(Csrf, (await Get("/api/auth/session"))["csrfToken"]!.ToString());
        client.DefaultRequestHeaders.Remove("Origin");
        await Post("/api/host/rescan", new {}, 403);
        client.DefaultRequestHeaders.Add("Origin", "https://localhost.example.org");
        await Post("/api/host/rescan", new {}, 403);
        client.DefaultRequestHeaders.Remove("Origin");
        client.DefaultRequestHeaders.Add("Origin", "http://localhost:5173");
        await Post("/api/auth/logout", new {});
        Assert.Equal(401, (int)(await client.GetAsync(Status)).StatusCode);
    }

    [Fact]
    public async Task BootstrapTokenRescanAndEmptyPorts()
    {
        Start("");
        var path = Path.Combine(root, "admin.token");
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        var token = File.ReadAllText(path).Trim();
        await Authenticate(token);
        var status = await Get();
        Assert.True(status["ready"]!.GetValue<bool>());
        Assert.Equal(Plugins, status["pluginsPath"]!.ToString());
        Assert.False(status["pluginsDirectoryExists"]!.GetValue<bool>());
        Directory.CreateDirectory(Plugins);
        Assert.True((await Post("/api/host/rescan", new {}))["pluginsDirectoryExists"]!.GetValue<bool>());
        var ports = await Get("/api/ports/console");
        Assert.Equal(4, ports["ports"]!.AsArray().Count);
        Assert.Empty(ports["contributions"]!.AsArray());
        foreach (var action in new[] { "query", "command" })
            await Post("/api/ports/" + action, new { target = "missing", operation = "test" }, 404);
        Start("");
        await Authenticate(token);
    }

    object Change(int revision = 0) => new { expectedSubjectId, expectedRevision = revision, changeId = Guid.NewGuid() };

    [Fact]
    public async Task PublishIsAtomicIdempotentAndRecoverable()
    {
        Start();
        await Authenticate();
        var id = (await Get())["subjectId"]!.ToString();
        var reference = new { key = "test", provider = "env", referenceId = "TEST_ID", label = "demo" };
        var edit = new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(), credentials = new[] { reference } };
        await Post(Save, new { edit.expectedSubjectId, edit.expectedRevision, edit.changeId, credentials = new[] { new { reference.key,
            reference.provider, reference.referenceId, reference.label, apiKey = "forbidden" } } }, 400);
        await Post(Save, edit);
        Start();
        await Authenticate();
        Assert.Equal(id, (await Get())["subjectId"]!.ToString());
        Assert.Equal(1, (await Post(Save, edit))["revision"]!.GetValue<int>());
        var conflict = await Post(Save, edit with { changeId = Guid.NewGuid() }, 409);
        Assert.Equal("TEST_ID", conflict["current"]!["credentials"]![0]!["referenceId"]!.ToString());
        await Post(Save, new { edit.expectedSubjectId, edit.expectedRevision, edit.changeId, credentials = Array.Empty<object>() }, 409);
        Execute("UPDATE host SET payload='{}'");
        Start();
        await Authenticate();
        Assert.Equal("config_corrupt", (await Get())["error"]!.ToString());
        await Post(Save, edit with { expectedRevision = 1, changeId = Guid.NewGuid() }, 503);
        var restored = await Post("/api/host/recovery/restore-last-good", Change(1));
        Assert.Equal("TEST_ID", restored["credentials"]![0]!["referenceId"]!.ToString());
        Assert.Equal(2, restored["revision"]!.GetValue<int>());
    }

    [Fact]
    public async Task ReadOnlyPreservesIdentityAndRejectsWrites()
    {
        Start();
        await Authenticate();
        var id = (await Get())["subjectId"]!.ToString();
        File.SetAttributes(Database, FileAttributes.ReadOnly);
        try
        {
            Start();
            await Authenticate();
            Assert.Equal(id, (await Get())["subjectId"]!.ToString());
            Assert.Equal("storage_readonly", (await Post("/api/host/rescan", new {}, 503))["error"]!.ToString());
        }
        finally { File.SetAttributes(Database, FileAttributes.Normal); }
    }

    [Fact]
    public async Task BrokenDatabaseRequiresExplicitRebuildAndKeepsBackup()
    {
        File.WriteAllText(Database, "broken sqlite");
        Start();
        await Authenticate();
        Assert.Equal("storage_corrupt", (await Get())["error"]!.ToString());
        await Post("/api/host/rescan", new {}, 503);
        const string rebuild = "/api/host/recovery/rebuild-storage";
        var result = await Post(rebuild, new { confirm = true });
        Assert.Equal("broken sqlite", File.ReadAllText(result["backupPath"]!.ToString()));
        Assert.True((await Get())["ready"]!.GetValue<bool>());
        await Post(rebuild, new { confirm = true }, 409);
    }

    sealed class TestCatalog : IPluginCatalogProvider
    {
        public string? Fault = "renderer_failed";
        public Catalog Scan(string path) => new([new("canvas", "Manager.UI.Panel", "Canvas", Fault)], []);
    }

    [Fact]
    public async Task DirectRecoveryWorksWithBrokenOrDisabledCanvas()
    {
        var provider = new TestCatalog();
        catalog = provider;
        Directory.CreateDirectory(Plugins);
        Start();
        await Authenticate();
        const string panels = "/api/host/panels";
        Assert.Equal("renderer_failed", (await Get(panels))["panels"]![0]!["fault"]!.ToString());
        await Post(panels + "/canvas/disable", Change());
        Start();
        await Authenticate();
        Assert.False((await Get(panels))["panels"]![0]!["enabled"]!.GetValue<bool>());
        provider.Fault = null;
        await Post(panels + "/canvas/enable", Change(), 409);
        await Post(panels + "/canvas/enable", Change(1));
        Assert.True((await Get(panels))["panels"]![0]!["active"]!.GetValue<bool>());
        await Post("/api/host/safe-mode", new { expectedSubjectId, expectedRevision = 2, changeId = Guid.NewGuid(), enabled = true });
        Assert.Empty((await Get("/api/ports/console"))["contributions"]!.AsArray());
    }

    [Fact]
    public async Task ConcurrentWritersHaveOneWinner()
    {
        Start();
        await Authenticate();
        var replies = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ =>
            client.PostAsJsonAsync(Save, new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(), credentials = Array.Empty<object>() })));
        Assert.Single(replies, r => (int)r.StatusCode == 200);
        Assert.Equal(5, replies.Count(r => (int)r.StatusCode == 409));
    }

    [Fact]
    public async Task DirectoryWithoutWritePermissionBlocksAllStorageChanges()
    {
        if (OperatingSystem.IsWindows()) return;
        Start();
        await Authenticate();
        var permissions = File.GetUnixFileMode(root);
        File.SetUnixFileMode(root, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            Start();
            await Authenticate();
            var status = await Get();
            Assert.Equal("storage_readonly", status["error"]!.ToString());
            Assert.Equal(Database, status["databasePath"]!.ToString());
            await Post(Save, new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(), credentials = Array.Empty<object>() }, 503);
            await Post("/api/host/recovery/rebuild-storage", new { confirm = true }, 503);
            await Post("/api/host/recovery/restore-last-good", Change(), 503);
        }
        finally { File.SetUnixFileMode(root, permissions); }
        Assert.Equal(0, (await Get(Save))["revision"]!.GetValue<int>());
    }

    [Fact]
    public async Task MissingPanelKeepsFaultWithoutGrantingAccess()
    {
        Directory.CreateDirectory(Plugins);
        catalog = new TestCatalog();
        Start();
        await Authenticate();
        catalog = null;
        Start();
        await Authenticate();
        var panel = (await Get("/api/host/panels"))["panels"]![0]!;
        Assert.Equal("renderer_failed", panel["fault"]!.ToString());
        Assert.False(panel["active"]!.GetValue<bool>());
        Assert.Empty((await Get("/api/ports/console"))["contributions"]!.AsArray());
    }

    [Fact]
    public async Task FailedCatalogDoesNotBreakRecoveryShell()
    {
        Directory.CreateDirectory(Plugins);
        catalog = new BrokenCatalog();
        Start();
        await Authenticate();
        var status = await Get();
        Assert.Equal("scan_failed", status["diagnostics"]![0]!["code"]!.ToString());
        Assert.DoesNotContain("private detail", status.ToString());
        await Post("/api/host/safe-mode", new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(), enabled = true });
        Start();
        await Authenticate();
        Assert.True((await Get(Save))["safeMode"]!.GetValue<bool>());
    }

    sealed class BrokenCatalog : IPluginCatalogProvider
    {
        public Catalog Scan(string absolutePath) => throw new InvalidOperationException("private detail");
    }

    [Fact]
    public async Task MissingRevisionAndUnknownSecretFieldsCannotPublish()
    {
        Start();
        await Authenticate();
        await Post(Save, new { expectedRevision = 0, changeId = Guid.NewGuid(), credentials = Array.Empty<object>() }, 400);
        await Post(Save, new { expectedSubjectId, changeId = Guid.NewGuid(), credentials = Array.Empty<object>() }, 400);
        await Post(Save, new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(), credentials = Array.Empty<object>(), password = "forbidden" }, 400);
        Assert.Equal(0, (await Get(Save))["revision"]!.GetValue<int>());
    }

    object Edit(int revision, string value) => new
    {
        expectedSubjectId,
        expectedRevision = revision,
        changeId = Guid.NewGuid(),
        credentials = new[] { new { key = "test", provider = "env", referenceId = value, label = "demo" } }
    };

    [Fact]
    public async Task RebuiltSubjectRejectsStaleWindowAtSameRevision()
    {
        catalog = new TestCatalog();
        Directory.CreateDirectory(Plugins);
        Start();
        await Authenticate();
        var original = (await Get())["subjectId"]!.ToString();
        await Post(Save, Edit(0, "one"));
        await Post(Save, Edit(0, "old"), 409);
        var draft = Edit(1, "old");
        var toggle = Change(1);
        var mode = new { expectedSubjectId, expectedRevision = 1, changeId = Guid.NewGuid(), enabled = true };

        File.WriteAllText(Database, "broken sqlite");
        await Post("/api/host/recovery/rebuild-storage", new { confirm = true });
        var replacement = (await Get())["subjectId"]!.ToString();
        Assert.NotEqual(original, replacement);
        expectedSubjectId = Guid.Parse(replacement);
        var published = (JsonObject)System.Text.Json.JsonSerializer.SerializeToNode(Edit(0, "new"))!;
        await Post(Save, published);
        published["expectedSubjectId"] = original;
        Assert.Equal("subject_changed", (await Post(Save, published, 409))["error"]!.ToString());

        foreach (var (url, body) in new (string, object)[]
        {
            (Save, draft), ("/api/host/safe-mode", mode),
            ("/api/host/panels/canvas/disable", toggle), ("/api/host/panels/canvas/enable", toggle),
            ("/api/host/recovery/restore-last-good", toggle)
        })
        {
            var error = await Post(url, body, 409);
            Assert.Equal("subject_changed", error["error"]!.ToString());
            Assert.Null(error["current"]);
        }
        Start();
        await Authenticate();
        var status = await Get();
        Assert.Equal(replacement, status["subjectId"]!.ToString());
        Assert.Equal(1, status["config"]!["revision"]!.GetValue<int>());
        Assert.Equal("new", status["config"]!["credentials"]![0]!["referenceId"]!.ToString());
    }

    object? Execute(string sql)
    {
        using var db = new SqliteConnection($"Data Source={Database};Pooling=False");
        db.Open();
        using var command = db.CreateCommand();
        command.CommandText = sql;
        return command.ExecuteScalar();
    }

    [Theory]
    [InlineData(false, 3)]
    [InlineData(true, 2)]
    public async Task DamagedPointerRestoresNewestValidReleaseWithoutReusingRevision(bool damageLatest, int valid)
    {
        Start();
        await Authenticate();
        var subject = (await Get())["subjectId"]!.ToString();
        for (var i = 0; i < 3; i++) await Post(Save, Edit(i, $"ref-{i + 1}"));
        factory!.Dispose();
        Execute("UPDATE host SET revision=0");
        if (damageLatest) Execute("UPDATE releases SET payload='{}' WHERE revision=3");
        Start();
        await Authenticate();
        var broken = await Get();
        Assert.Equal("config_corrupt", broken["error"]!.ToString());
        var config = broken["config"]!;
        await Post("/api/host/recovery/restore-last-good", Change(0), 409);

        var restore = Change(config["revision"]!.GetValue<int>());
        const string route = "/api/host/recovery/restore-last-good";
        var result = await Post(route, restore);
        Assert.Equal(valid, config["lastKnownGoodRevision"]!.GetValue<int>());
        Assert.Equal(3, config["revision"]!.GetValue<int>());
        Assert.Equal(4, result["revision"]!.GetValue<int>());
        Start();
        await Authenticate();
        var recovered = await Get();
        Assert.True(recovered["ready"]!.GetValue<bool>());
        Assert.Equal(subject, recovered["subjectId"]!.ToString());
        Assert.Equal($"ref-{valid}", recovered["config"]!["credentials"]![0]!["referenceId"]!.ToString());
        Assert.Equal(4, (await Post(route, restore))["revision"]!.GetValue<int>());
        Assert.Equal(5L, Execute("SELECT COUNT(*) FROM releases WHERE revision BETWEEN 0 AND 4"));
    }
}
