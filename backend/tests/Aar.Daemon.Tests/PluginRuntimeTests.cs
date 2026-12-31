using System.Collections.Concurrent;
using System.Runtime.Loader;
using Microsoft.Data.Sqlite;
using Aar.Contracts;
using Aar.PluginSdk;
using System.Text.Json;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    [Fact]
    public async Task RuntimeRequiresOperation()
    {
        Write("a", Package("a", [new
        {
            id = "read", direction = "input", contract = "Host.Management.Query",
            version = "1.0.0", interaction = "query", scope = "local", permission = "use"
        }]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        await Apply(g, Enable(g, "a"));
        await Post("/api/ports/query", new { target = "a/main/read", operation = " " }, 400);
    }

    readonly ConcurrentQueue<Task<PortResult>> handlers = new();
    readonly ConcurrentQueue<string> trace = new();
    readonly ConcurrentDictionary<string, IPluginContext> contexts = new();
    static readonly TimeSpan Limit = TimeSpan.FromSeconds(4);

    async Task StartRuntime(bool broken = false, bool panel = false)
    {
        // Each copy of the test assembly runs in its own load context. Share only SDK/BCL types.
        AppDomain.CurrentDomain.SetData(nameof(RuntimeProbe), (Action<string, IPluginContext, Task<PortResult>?>)((step, context, work) =>
        {
            if (work != null) { handlers.Enqueue(work); return; }
            contexts[context.PluginId] = context;
            trace.Enqueue(step + context.PluginId);
        }));
        var ids = broken ? new[] { "a", "b", "broken" } : ["a", "b"];
        foreach (var id in ids)
        {
            PluginPort[] ports = id == "a" ? [
                new("x", "output", "Test.Call", "1.0.0", "query", "local", "use", StartupDependency: true),
                new("read", "input", "Host.Management.Query", "1.0.0", "query", "local", "use"),
                new("write", "input", "Host.Management.Command", "1.0.0", "command", "local", "use")
            ] : id == "b" ? [new("x", "input", "Test.Call", "1.0.0", "query", "local", "use")] : [];
            string[] permissions = ["use"];
            if (panel && id == "a")
            {
                permissions = ["use", PluginPermissions.ExecuteUi];
                ports = [.. ports, new("view", "output", "Manager.UI.Panel", "1.0.0", "ui-contribution", "local",
                    "use", Panel: new("View", "plugin-ui", Ui: new("view.js")))];
                Directory.CreateDirectory(Path.Combine(Plugins, id));
                File.WriteAllText(Path.Combine(Plugins, id, "view.js"), "export function mount() {}");
            }
            var manifest = new PluginManifest(id, id, "1.0.0", "local", "dotnet-assembly", permissions,
                [new("probe", ports, Optional: true)], Assembly: "probe.dll");
            Write(id, JsonSerializer.Serialize(manifest, JsonSerializerOptions.Web));
            File.Copy(typeof(RuntimeProbe).Assembly.Location, Path.Combine(Plugins, id, "probe.dll"));
            File.Copy(Path.Combine(AppContext.BaseDirectory, "samples", "Writer", "Writer.dll"),
                Path.Combine(Plugins, id, "Writer.dll"));
        }
        Start();
        await Authenticate();
        var graph = await Get(Graph);
        await Apply(graph, ids.Select(id => panel && id == "a"
            ? new { kind = "activate", pluginId = id, digest = Node(graph, id)["digest"]!.ToString(),
                grants = new[] { "use", PluginPermissions.ExecuteUi } }
            : Enable(graph, id)).ToArray());
        try { Start(); }
        finally { AppDomain.CurrentDomain.SetData(nameof(RuntimeProbe), null); }
        await Authenticate();
        Assert.Equal(["start b", "start a"], trace.Where(x => x is "start a" or "start b"));
    }

    [Fact]
    public async Task RuntimeCancellationDoesNotRunCallerInsideTokenDispatch()
    {
        await StartRuntime();
        var ports = contexts["a"].Ports;
        var frames = new Frames();
        using var caller = new CancellationTokenSource();
        // No test synchronization context. Detect reentrancy without blocking the dispatcher.
        var reentered = await Task.Run(async () =>
        {
            var pending = ports.InvokeAsync("x", "b/probe/x", "wait", stream: frames, cancellationToken: caller.Token);
            await frames.Ready.Task.WaitAsync(Limit);
            using var cancelling = new ThreadLocal<bool>();
            var probe = pending.ContinueWith(_ => cancelling.Value, CancellationToken.None,
                TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            cancelling.Value = true;
            try { caller.Cancel(); }
            finally { cancelling.Value = false; }
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending.WaitAsync(Limit));
            return await probe.WaitAsync(Limit);
        });
        Assert.False(reentered);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Assert.Single(handlers).WaitAsync(Limit));
        Assert.Contains("late rejected b", trace);
        Assert.Equal(2, frames.Items.Count);
    }

    [Theory]
    [InlineData("/api/host/rescan")]
    [InlineData("/api/ports/query")]
    public async Task RuntimeRejectsStaleRoutesOnHostStorageFailure(string path)
    {
        await StartRuntime();
        var a = contexts["a"];
        File.WriteAllText(Path.Combine(root, "host.db"), "broken sqlite");
        object body = path.EndsWith("query") ? new { target = "a/probe/read", operation = "run" } : new { };
        Assert.Equal("storage_corrupt", (await Post(path, body, 503))["error"]!.ToString());
        Assert.True(a.Stopping.IsCancellationRequested);
        Assert.Empty(a.Ports.ListPeers("x"));
        Assert.Equal(503, (await a.Ports.InvokeAsync("x", "b/probe/x", "run")).Status);
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, false)]
    [InlineData(false, true)]
    public async Task RuntimeLosesUnverifiableRoutesUntilRecovery(bool removePeer, bool readGraph)
    {
        await StartRuntime();
        var a = contexts["a"];
        var b = contexts["b"];
        const string peer = "b/probe/x";
        var frames = new Frames();
        var pending = a.Ports.InvokeAsync("x", peer, "wait", stream: frames);
        await frames.Ready.Task.WaitAsync(Limit);

        using var db = new SqliteConnection($"Data Source={Path.Combine(root, "host.db")};Pooling=false");
        db.Open();
        using var cmd = db.CreateCommand();
        cmd.CommandText = "SELECT checksum FROM assembly_state";
        var checksum = Assert.IsType<string>(cmd.ExecuteScalar());
        cmd.CommandText = "UPDATE assembly_state SET checksum='invalid'";
        Assert.Equal(1, cmd.ExecuteNonQuery());
        var dir = Path.Combine(Plugins, "b");
        var away = Path.Combine(root, "away");
        if (removePeer) Directory.Move(dir, away);
        if (readGraph)
            Assert.Equal(503, (int)(await client.GetAsync(Graph)).StatusCode);
        else
            Assert.Contains("assembly_corrupt", (await Post("/api/host/rescan", new { })).ToString());

        Assert.True(a.Stopping.IsCancellationRequested);
        Assert.True(b.Stopping.IsCancellationRequested);
        Assert.Empty(a.Ports.ListPeers("x"));
        Assert.Equal(503, (await a.Ports.InvokeAsync("x", peer, "run")).Status);
        Assert.Equal(503, (await pending.WaitAsync(Limit)).Status);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Assert.Single(handlers).WaitAsync(Limit));
        Assert.Contains("late rejected b", trace);
        Assert.True(SpinWait.SpinUntil(() => trace.Contains("stop b"), Limit));
        Assert.Equal(2, frames.Items.Count);

        if (removePeer) Directory.Move(away, dir);
        cmd.CommandText = "UPDATE assembly_state SET checksum=$checksum";
        cmd.Parameters.AddWithValue("$checksum", checksum);
        Assert.Equal(1, cmd.ExecuteNonQuery());
        await Post("/api/host/rescan", new { });
        if (removePeer)
            Assert.True(Flag(Node(await Get(Graph), "b"), "pendingRestart"));
        else
        {
            Assert.True(SpinWait.SpinUntil(() => contexts["a"] != a && contexts["b"] != b, Limit));
            Assert.Equal(200, (await contexts["a"].Ports.InvokeAsync("x", peer, "run")).Status);
        }
        Assert.Empty(a.Ports.ListPeers("x"));
        Assert.Equal(503, (await a.Ports.InvokeAsync("x", peer, "run")).Status);
    }

    [Fact]
    public async Task RuntimeReactivationDoesNotReviveOldContext()
    {
        await StartRuntime();
        var old = contexts["a"];
        var graph = await Apply(await Get(Graph), new { kind = "disable", pluginId = "a", part = "probe" });
        await Apply(graph, new { kind = "enable", pluginId = "a", part = "probe" });
        Assert.True(SpinWait.SpinUntil(() => contexts["a"] != old, Limit));
        Assert.Empty(old.Ports.ListPeers("x"));
        Assert.Equal(503, (await old.Ports.InvokeAsync("x", "b/probe/x", "run")).Status);
        Assert.Equal(200, (await contexts["a"].Ports.InvokeAsync("x", "b/probe/x", "run")).Status);
        Assert.Single(trace, x => x == "stop a");
    }

    [Fact]
    public async Task RuntimeGrantAndExactConsoleBindingAreRequired()
    {
        await StartRuntime();
        var g = await Apply(await Get(Graph), new { kind = "disconnect",
            from = "host.console/management/query", to = "a/probe/read" });
        await Post("/api/ports/query", new { target = "a/probe/read", operation = "run" }, 404);
        await Post("/api/ports/command", new { target = "a/probe/write", operation = "run" });
        await Apply(g, new { kind = "trust", pluginId = "a", grants = Array.Empty<string>(),
            digest = Node(g, "a")["digest"]!.ToString() });
        Assert.Empty(contexts["a"].Ports.ListPeers("x"));
        await Post("/api/ports/command", new { target = "a/probe/write", operation = "run" }, 403);
    }

    [Fact]
    public void RuntimeCompanionUsesVerifiedSnapshot()
    {
        Write("code", JsonSerializer.Serialize(new PluginManifest("code", "code", "1.0.0", "local",
            "dotnet-assembly", [], [new("part", [])], Assembly: "entry.dll"), JsonSerializerOptions.Web));
        var dir = Path.Combine(Plugins, "code");
        File.Copy(typeof(RuntimeProbe).Assembly.Location, Path.Combine(dir, "entry.dll"));
        File.Copy(Path.Combine(AppContext.BaseDirectory, "samples", "Writer", "Writer.dll"), Path.Combine(dir, "Writer.dll"));
        Packages.Read(dir, "code", out _, out var files);
        File.WriteAllText(Path.Combine(dir, "Writer.dll"), "replaced");
        var context = new PluginLoadContext("code", files);
        var companion = context.LoadFromAssemblyName(new("Writer"));
        Assert.Same(context, AssemblyLoadContext.GetLoadContext(companion));
        Assert.Contains(companion.GetExportedTypes(), typeof(IPlugin).IsAssignableFrom);
    }

    [Theory]
    [InlineData("disable")]
    [InlineData("revoke")]
    [InlineData("uninstall")]
    [InlineData("optional")]
    [InlineData("tamper")]
    [InlineData("missing")]
    [InlineData("safe")]
    [InlineData("rebuild")]
    [InlineData("shutdown")]
    public async Task RuntimeStops(string reason)
    {
        await StartRuntime();
        var a = contexts["a"];
        var b = contexts["b"];
        switch (reason)
        {
            case "safe":
                await Post("/api/host/safe-mode", new { expectedSubjectId, expectedRevision = 0, changeId = Guid.NewGuid(), enabled = true });
                break;
            case "rebuild":
                File.WriteAllText(Path.Combine(root, "host.db"), "broken sqlite");
                await Post("/api/host/recovery/rebuild-storage", new { confirm = true });
                break;
            case "shutdown":
                await factory!.DisposeAsync();
                factory = null;
                Assert.Equal(["stop a", "stop b"], trace.Where(x => x.StartsWith("stop")));
                break;
            case "tamper":
            case "missing":
                if (reason == "tamper") File.AppendAllText(Path.Combine(Plugins, "b", "Writer.dll"), "changed");
                else Directory.Move(Path.Combine(Plugins, "b"), Path.Combine(root, "away"));
                await Post("/api/host/rescan", new { });
                break;
            default:
                await Apply(await Get(Graph), new { pluginId = "b", kind = reason == "optional" ? "disable" : reason,
                    part = reason == "optional" ? "probe" : null });
                break;
        }
        Assert.True(b.Stopping.IsCancellationRequested);
        Assert.True(SpinWait.SpinUntil(() => trace.Contains("stop b"), Limit));
        Assert.Empty(a.Ports.ListPeers("x"));
        Assert.Equal(503, (await a.Ports.InvokeAsync("x", "b/probe/x", "run")).Status);
    }

    sealed class Frames : IPortStreamWriter
    {
        public readonly List<JsonElement> Items = [];
        public readonly TaskCompletionSource Ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public ValueTask WriteAsync(JsonElement item, CancellationToken cancellationToken)
        {
            Items.Add(item);
            if (Items.Count == 2) Ready.SetResult();
            return ValueTask.CompletedTask;
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task RuntimeStreaming(bool disconnect)
    {
        await StartRuntime();
        var ports = contexts["a"].Ports;
        var to = Assert.Single(ports.ListPeers("x")).Endpoint;
        Assert.Equal("b/probe/x", to);
        Assert.Equal(503, (await contexts["b"].Ports.InvokeAsync("x", "a/probe/x", "run")).Status);
        Assert.Equal(503, (await ports.InvokeAsync("x", "a/probe/read", "run")).Status);
        var result = await ports.InvokeAsync("x", to, "run", JsonSerializer.SerializeToElement(42));
        Assert.Equal(42, result.Body.GetInt32());
        var frames = new Frames();
        using var cancel = new CancellationTokenSource();
        var run = ports.InvokeAsync("x", to, "wait", stream: frames, cancellationToken: cancel.Token);
        await frames.Ready.Task.WaitAsync(Limit);
        if (disconnect)
        {
            await Apply(await Get(Graph), new { kind = "disconnect", from = "a/probe/x", to });
            Assert.Empty(ports.ListPeers("x"));
            Assert.True(SpinWait.SpinUntil(() => trace.Contains("changed a"), Limit));
            Assert.Equal(503, (await run.WaitAsync(Limit)).Status);
        }
        else
        {
            cancel.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => run.WaitAsync(Limit));
        }
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => handlers.Last().WaitAsync(Limit));
        Assert.Contains("late rejected b", trace);
        Assert.Equal([1, 2], frames.Items.Select(x => x.GetInt32()));
    }

    [Fact]
    public async Task RuntimePanelCallsBoundPortsOutsideLocks()
    {
        await StartRuntime(panel: true);
        var launchToken = await LaunchUi("a/probe/view");
        object Command(string operation) => new { launchToken, contract = "Host.Management.Command",
            targetPort = "a/probe/write", operation };
        await Post(Call, UiGet(launchToken, "b/probe/x"), 403);
        await Post(Call, UiGet(launchToken, "a/probe/write"), 404);
        Assert.Equal("host.console/management/command", (await Post(Call, Command("run"))).ToString());
        var pending = Post(Call, Command("wait"), 503);
        Assert.True(SpinWait.SpinUntil(() => trace.Contains("waiting a"), Limit));
        var query = await Post(Call, UiGet(launchToken, "a/probe/read")).WaitAsync(Limit);
        Assert.Equal("host.console/management/query", query.ToString());
        await Apply(await Get(Graph), new { kind = "disconnect",
            from = "host.console/management/command", to = "a/probe/write" });
        Assert.Equal("port_unavailable", (await pending.WaitAsync(Limit))["error"]!.ToString());
        await Post(Call, Command("run"), 404);
    }

    [Fact]
    public async Task RuntimeManagement()
    {
        await StartRuntime(true);
        Assert.Equal("part_unavailable", Node(await Get(Graph), "broken")["fault"]!.ToString());
        const string query = "/api/ports/query", command = "/api/ports/command";
        var pending = Post(command, new { target = "a/probe/write", operation = "wait" }, 503);
        Assert.True(SpinWait.SpinUntil(() => trace.Contains("waiting a"), Limit));
        await Get("/api/health").WaitAsync(Limit);
        var read = await Post(query, new { target = "a/probe/read", operation = "run" }).WaitAsync(Limit);
        Assert.Equal("host.console/management/query", read.ToString());
        await Post(query, new { target = "a/probe/write", operation = "run" }, 404);
        foreach (var operation in new[] { "bad", "throw" })
            Assert.Equal("handler_fault", (await Post(query, new { target = "a/probe/read", operation }, 503))["error"]!.ToString());
        await Apply(await Get(Graph), new { kind = "disable", pluginId = "a" });
        Assert.Equal("port_unavailable", (await pending.WaitAsync(Limit))["error"]!.ToString());
    }
}

public sealed class RuntimeProbe : IPluginLifecycle, IPortRequestHandler
{
    IPluginContext context = null!;
    readonly Action<string, IPluginContext, Task<PortResult>?> observe =
        (Action<string, IPluginContext, Task<PortResult>?>)AppDomain.CurrentDomain.GetData(nameof(RuntimeProbe))!;
    void record(string step, IPluginContext part) => observe(step, part, null);

    public void Initialize(IPluginContext value)
    {
        context = value;
        var alc = AssemblyLoadContext.GetLoadContext(GetType().Assembly)!;
        var companion = alc.LoadFromAssemblyName(new("Writer"));
        if (alc == AssemblyLoadContext.Default || AssemblyLoadContext.GetLoadContext(companion) != alc ||
            !companion.GetExportedTypes().Any(typeof(IPlugin).IsAssignableFrom)) throw new InvalidOperationException();
        if (value.PluginId == "a" && value.Ports.ListPeers("x").Count != 1) throw new InvalidOperationException();
        record("start ", value);
        value.TopologyChanged += () => record("changed ", value);
        if (value.PluginId == "broken") throw new InvalidOperationException();
    }

    public ValueTask DeactivateAsync(CancellationToken cancellationToken)
    {
        if (context.Stopping.IsCancellationRequested) record("stop ", context);
        if (context.PluginId == "a") throw new InvalidOperationException();
        return ValueTask.CompletedTask;
    }

    public Task<PortResult> HandleAsync(PortInvocation call, IPortStreamWriter? stream, CancellationToken token)
    {
        var work = RunAsync(call, stream, token);
        observe("handler", context, work);
        return work;
    }

    async Task<PortResult> RunAsync(PortInvocation call, IPortStreamWriter? stream, CancellationToken token)
    {
        if (call.Operation == "throw") throw new InvalidOperationException();
        if (call.Operation == "wait")
        {
            if (stream != null)
                foreach (var n in new[] { "1", "2" })
                {
                    using var frame = JsonDocument.Parse(n);
                    await stream.WriteAsync(frame.RootElement);
                }
            record("waiting ", context);
            try { await Task.Delay(Timeout.Infinite, token); }
            finally
            {
                if (stream != null)
                    try { await stream.WriteAsync(JsonSerializer.SerializeToElement(3)); }
                    catch (OperationCanceledException) { record("late rejected ", context); }
            }
        }
        return new(call.Operation == "bad" ? 600 : 200, call.Payload ?? JsonSerializer.SerializeToElement(call.CallerEndpoint));
    }
}
