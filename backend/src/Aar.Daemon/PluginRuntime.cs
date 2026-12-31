using Aar.Contracts;
using Aar.PluginSdk;
using System.Collections.Frozen;
using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;

namespace Aar.Daemon;

internal sealed class PluginLoadContext(string id, IReadOnlyDictionary<string, byte[]> files)
    : AssemblyLoadContext(id)
{
    protected override Assembly? Load(AssemblyName name)
    {
        if (StringComparer.OrdinalIgnoreCase.Equals(name.Name, typeof(IPlugin).Assembly.GetName().Name))
            return typeof(IPlugin).Assembly;
        if (StringComparer.OrdinalIgnoreCase.Equals(name.Name, typeof(PluginManifest).Assembly.GetName().Name))
            return typeof(PluginManifest).Assembly;
        var bytes = files.SingleOrDefault(f =>
            Path.GetFileName(f.Key).Equals(name.Name + ".dll", StringComparison.OrdinalIgnoreCase)).Value;
        return bytes == null ? null : LoadFromStream(new MemoryStream(bytes, writable: false));
    }
}

internal sealed class PluginLifecycleHostedService(PluginHost host, IHostApplicationLifetime app) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        // Cancel in-flight handlers before the HTTP server waits for requests to drain.
        app.ApplicationStopping.Register(() => _ = host.StopAsync());
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => host.StopAsync().WaitAsync(cancellationToken);
}

internal sealed partial class PluginHost
{
    sealed record Route(Endpoint From, Endpoint To, CancellationTokenSource Lifetime);
    sealed record RuntimeSnapshot(FrozenDictionary<string, PartContext> Parts,
        FrozenDictionary<Binding, Route> Routes)
    {
        public static readonly RuntimeSnapshot Empty = new(FrozenDictionary<string, PartContext>.Empty,
            FrozenDictionary<Binding, Route>.Empty);
    }

    volatile RuntimeSnapshot runtime = RuntimeSnapshot.Empty;
    readonly CancellationTokenSource shutdown = new();
    readonly Dictionary<string, CancellationTokenSource> lifetimes = [];
    readonly List<PartContext> order = [];
    Task lifecycle = Task.CompletedTask;

    sealed class PartContext(PluginHost host, string plugin, string part, IPluginPart instance,
        CancellationToken pluginStopping) : IPluginContext, IPortClient
    {
        public string PluginId => plugin;
        public string PartId => part;
        public string Owner => plugin + "/" + part;
        public IPluginPart Instance => instance;
        public IPortClient Ports => this;
        public CancellationToken PluginStopping => pluginStopping;
        public readonly CancellationTokenSource Lifetime = new();
        public CancellationToken Stopping => Lifetime.Token;
        public event Action? TopologyChanged;
        public volatile bool Ready = instance is not IPluginLifecycle;
        public bool Started;

        public void Notify()
        {
            if (TopologyChanged is not { } callbacks || !Ready || Stopping.IsCancellationRequested) return;
            foreach (Action callback in callbacks.GetInvocationList())
                try { callback(); }
                catch (Exception) { /* A faulty subscriber cannot suppress other subscribers. */ }
        }

        public IReadOnlyList<PeerPort> ListPeers(string localPortId)
        {
            var snapshot = host.runtime;
            if (snapshot.Parts.GetValueOrDefault(Owner) != this || Stopping.IsCancellationRequested) return [];
            var key = Owner + "/" + localPortId;
            return snapshot.Routes.Values.Where(r => r.From.Key == key || r.To.Key == key)
                .Select(r => r.From.Key == key ? r.To : r.From)
                .OrderBy(p => p.Key, StringComparer.Ordinal)
                .Select(p => new PeerPort(p.Key, p.Plugin, p.Part, p.Port.Id, p.Port.Contract, p.Port.Version,
                    p.Port.Interaction, p.Port.Direction)).ToArray();
        }

        public Task<PortResult> InvokeAsync(string localPortId, string peerEndpoint, string operation,
            JsonElement? payload, IPortStreamWriter? stream, CancellationToken cancellationToken)
        {
            var snapshot = host.runtime;
            var link = new Binding(Owner + "/" + localPortId, peerEndpoint);
            if (snapshot.Parts.GetValueOrDefault(Owner) != this || !snapshot.Routes.TryGetValue(link, out var route)
                || route.From.Owner != Owner || route.From.Port.Interaction is not ("query" or "command"))
                return Task.FromResult(Unavailable());
            return host.Invoke(snapshot, route, operation, payload, stream, cancellationToken);
        }
    }

    // Publish only committed graphs. Unchanged bindings keep their cancellation identity across rescans.
    void PublishRuntime(AssemblyGraph? graph)
    {
        var previous = runtime;
        Dictionary<string, PartContext> parts = [];
        Dictionary<Binding, Route> routes = [];
        List<PartContext> added = [];
        if (graph != null && !shutdown.IsCancellationRequested)
        {
            foreach (var owner in graph.PartOrder())
            {
                var ids = owner.Split('/');
                if (loaded.GetValueOrDefault(ids[0])?.Parts.GetValueOrDefault(ids[1]) is not { } instance) continue;
                if (!previous.Parts.TryGetValue(owner, out var part) || part.Instance != instance)
                {
                    if (!lifetimes.TryGetValue(ids[0], out var plugin))
                        lifetimes[ids[0]] = plugin = new();
                    part = new(this, ids[0], ids[1], instance, plugin.Token);
                    added.Add(part);
                }
                parts.Add(owner, part);
            }
            foreach (var link in graph.Routes)
            {
                var from = graph.Ports[link.From];
                var to = graph.Ports[link.To];
                if (!parts.ContainsKey(from.Owner) && !parts.ContainsKey(to.Owner)) continue;
                routes[link] = previous.Routes.GetValueOrDefault(link) ?? new(from, to, new());
            }
        }
        var removed = order.Where(p => parts.GetValueOrDefault(p.Owner) != p).Reverse().ToArray();
        var detached = previous.Routes.Where(pair => !routes.ContainsKey(pair.Key)).ToArray();
        if (added.Count + removed.Length + detached.Length == 0 && routes.Count == previous.Routes.Count) return;
        runtime = new(parts.ToFrozenDictionary(), routes.ToFrozenDictionary());
        order.RemoveAll(removed.Contains);
        order.AddRange(added);
        foreach (var pair in detached) _ = Cancel(pair.Value.Lifetime);
        foreach (var part in removed) _ = Cancel(part.Lifetime);
        foreach (var id in lifetimes.Keys.Except(parts.Values.Select(p => p.PluginId)).ToArray())
        {
            _ = Cancel(lifetimes[id]);
            lifetimes.Remove(id);
        }

        // Serialize teardown and reactivation of the same instance. Never await plugin work under either gate.
        var prior = lifecycle;
        lifecycle = Task.Run(async () =>
        {
            await prior;
            foreach (var part in removed)
                if (part.Started && part.Instance is IPluginLifecycle plugin)
                    await Deactivate(part.Owner, plugin);
            foreach (var part in added)
            {
                if (part.Stopping.IsCancellationRequested || part.Instance is not IPluginLifecycle plugin) continue;
                part.Started = true;
                try
                {
                    plugin.Initialize(part);
                    part.Ready = true;
                }
                catch (Exception)
                {
                    lock (gate)
                    {
                        if (runtime.Parts.GetValueOrDefault(part.Owner) != part) continue;
                        loaded[part.PluginId].Parts.Remove(part.PartId);
                        try { Refresh(); }
                        catch (HostError) { PublishRuntime(null); }
                    }
                }
            }
        });
        foreach (var part in parts.Values.Where(p => !added.Contains(p)))
            _ = Task.Run(part.Notify);
    }

    static async Task Cancel(CancellationTokenSource source)
    {
        try { await source.CancelAsync(); }
        catch (AggregateException) { /* Plugin cancellation callbacks are untrusted. */ }
    }

    async Task Deactivate(string owner, IPluginLifecycle plugin)
    {
        using var timeout = new CancellationTokenSource();
        var token = timeout.Token;
        try
        {
            await Task.Run(async () => await plugin.DeactivateAsync(token)).WaitAsync(TimeSpan.FromSeconds(5));
        }
        catch (Exception error)
        {
            _ = Cancel(timeout);
            logger?.LogWarning("Deactivation failed for {Part} ({Failure})", owner, error.GetType().Name);
        }
    }

    public Task StopAsync()
    {
        lock (gate)
        {
            _ = Cancel(shutdown);
            PublishRuntime(null);
            return lifecycle;
        }
    }

    sealed class StreamWriter(IPortStreamWriter target, CancellationToken lifetime, Func<bool> live) : IPortStreamWriter
    {
        public async ValueTask WriteAsync(JsonElement item, CancellationToken cancellationToken)
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(lifetime, cancellationToken);
            linked.Token.ThrowIfCancellationRequested();
            var frame = item.Clone();
            if (!live()) throw new OperationCanceledException(lifetime);
            linked.Token.ThrowIfCancellationRequested();
            await target.WriteAsync(frame, linked.Token);
        }
    }

    static PortResult Error(int status, string error) => new(status, JsonSerializer.SerializeToElement(new { error }));
    static PortResult Unavailable() => Error(503, "port_unavailable");

    async Task<PortResult> Invoke(RuntimeSnapshot snapshot, Route route, string operation,
        JsonElement? payload, IPortStreamWriter? stream, CancellationToken caller)
    {
        if (string.IsNullOrWhiteSpace(operation)) return Error(400, "invalid_request");
        var source = snapshot.Parts.GetValueOrDefault(route.From.Owner);
        if (!snapshot.Parts.TryGetValue(route.To.Owner, out var target) || !target.Ready ||
            target.Instance is not IPortRequestHandler handler) return Unavailable();
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(caller, shutdown.Token,
            source?.PluginStopping ?? default, source?.Stopping ?? default, target.PluginStopping,
            target.Stopping, route.Lifetime.Token);
        var binding = new Binding(route.From.Key, route.To.Key);
        bool Live() => ReferenceEquals(runtime.Routes.GetValueOrDefault(binding), route);
        var token = linked.Token;
        try
        {
            token.ThrowIfCancellationRequested();
            if (!Live()) return Unavailable();
            var invocation = new PortInvocation(route.To.Port.Id, operation, payload?.Clone(), route.From.Key);
            var writer = stream == null ? null : new StreamWriter(stream, token, Live);
            var result = await handler.HandleAsync(invocation, writer, token).WaitAsync(token);
            token.ThrowIfCancellationRequested();
            if (!Live()) return Unavailable();
            if (result.Status is < 200 or > 599) return Error(503, "handler_fault");
            return result with { Body = result.Body.Clone() };
        }
        catch (Exception)
        {
            // WaitAsync can resume inline on the cancelling thread, before the handler's
            // own token callbacks run. Never pass that stack on to the port caller.
            if (token.IsCancellationRequested)
                await Task.CompletedTask.ConfigureAwait(ConfigureAwaitOptions.ForceYielding);
            caller.ThrowIfCancellationRequested();
            return token.IsCancellationRequested || !Live() ? Unavailable() : Error(503, "handler_fault");
        }
        finally { _ = Cancel(linked); }
    }
}
