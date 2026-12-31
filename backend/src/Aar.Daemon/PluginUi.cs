using Aar.Contracts;
using System.Collections.Concurrent;
using System.Security.Cryptography;

namespace Aar.Daemon;

internal sealed record UiLaunch(AdminSessions.Session Session, Guid Subject, string Target, string Plugin,
    string Digest, string LaunchId, DateTimeOffset Expires, UiBundle Bundle, IReadOnlyDictionary<string, byte[]> Files)
{
    public bool Live => Session.Alive && Expires > DateTimeOffset.UtcNow;
    public bool Enabled(HostConfiguration config) => !config.SafeMode && config.PanelOverrides.GetValueOrDefault(Target, true);
    public bool Valid(Guid subject, AssemblyState state, AssemblyGraph graph) =>
        Live && Subject == subject && Enabled(state.Config) &&
        state.Plugins.GetValueOrDefault(Plugin)?.TrustedDigest == Digest &&
        graph.Contributions.Any(p => p.Key == Target && p.Allowed);
}

internal sealed partial class HostStore
{
    // Publish can invalidate a launch without ever taking PluginHost.gate.
    internal readonly ConcurrentDictionary<string, UiLaunch> UiLaunches = new();

    void RevokeDisabledUi(HostConfiguration config)
    {
        foreach (var (token, launch) in UiLaunches)
            if (!launch.Enabled(config)) UiLaunches.TryRemove(token, out _);
    }
}

internal sealed partial class PluginHost
{
    static string UiToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    static HostError InvalidLaunch() => new(401, "ui_launch_invalid");

    void PruneUi(Guid subjectId, AssemblyState state, AssemblyGraph graph)
    {
        foreach (var (token, launch) in store.UiLaunches)
            if (!launch.Valid(subjectId, state, graph)) store.UiLaunches.TryRemove(token, out _);
    }

    public object LaunchUi(UiLaunchRequest body, HttpContext context)
    {
        var session = AdminSessions.Current(context);
        lock (gate)
        {
            Refresh();
            return WithAssembly((id, state) =>
            {
                var graph = new AssemblyGraph(packages, state, loaded, []);
                if (!graph.Ports.TryGetValue(body.Target, out var endpoint) || endpoint.Port.Bundle() is not { } bundle)
                    throw new HostError(404, "ui_unavailable");
                if (!endpoint.Allowed || !state.Config.PanelOverrides.GetValueOrDefault(body.Target, true))
                    throw new HostError(403, "permission");
                if (!graph.Contributions.Contains(endpoint)) throw new HostError(404, "port_unbound");

                var package = packages.Found.Single(p => p.Id == endpoint.Plugin);
                IReadOnlyDictionary<string, byte[]> files;
                try
                {
                    var current = Packages.Read(Path.Combine(paths.Plugins, package.RelativePath), package.RelativePath,
                        out _, out files);
                    if (current.Digest != state.Plugins[endpoint.Plugin].TrustedDigest)
                        throw new HostError(403, "digest_changed");
                }
                catch (Exception)
                {
                    foreach (var (key, prior) in store.UiLaunches)
                        if (prior.Plugin == package.Id) store.UiLaunches.TryRemove(key, out _);
                    throw new HostError(403, "digest_changed");
                }

                var prefix = bundle.Root == null ? "" : bundle.Root + "/";
                var assets = files.Where(f => f.Key.StartsWith(prefix, StringComparison.Ordinal) &&
                        UiAssets.Mime(f.Key[prefix.Length..]) != null)
                    .ToDictionary(f => f.Key[prefix.Length..], f => f.Value);
                var launchToken = UiToken();
                var launchId = UiToken();
                if (!session.Alive) throw InvalidLaunch();
                if (store.UiLaunches.Count >= 128 || store.UiLaunches.Values.Sum(l => l.Files.Values.Sum(v => (long)v.Length))
                    + assets.Values.Sum(v => v.Length) > 128L * 1024 * 1024)
                    throw new HostError(503, "ui_capacity");
                store.UiLaunches[launchToken] = new(session, id, body.Target, package.Id, package.Digest,
                    launchId, DateTimeOffset.UtcNow.AddMinutes(15), bundle, assets);
                return new { launchToken, launchId, entryUrl = $"/api/plugin-ui/{launchToken}/__aar_host__.html",
                    package.Digest, body.Target, kind = endpoint.Port.Page == null ? "panel" : "settings" };
            });
        }
    }

    UiLaunch LookupUi(string token, AdminSessions.Session? owner)
    {
        if (!store.UiLaunches.TryGetValue(token, out var launch) || !launch.Live ||
            owner != null && !ReferenceEquals(owner, launch.Session)) throw InvalidLaunch();
        return launch;
    }

    public IResult CloseUi(string launchToken, HttpContext context)
    {
        lock (gate)
        {
            LookupUi(launchToken, AdminSessions.Current(context));
            store.UiLaunches.TryRemove(launchToken, out _);
            return Results.Json(new { removed = true });
        }
    }

    // A launch may use only live console bindings owned by its package.
    // A null contract is reserved for opening the host's review dialog.
    static void RequireHostRoute(UiLaunch launch, AssemblyGraph graph, string? contract, string? targetPort)
    {
        foreach (var binding in graph.Routes)
        {
            var source = graph.Ports[binding.From];
            var target = graph.Ports[binding.To];
            if (source.Plugin != AssemblyGraph.ConsoleId || target.Plugin != launch.Plugin || !target.Allowed ||
                contract != null && source.Port.Contract != contract ||
                targetPort != null && targetPort != target.Key) continue;
            var permission = PortAccess.HostPermission(source.Port.Contract);
            if (permission != null && target.Port.Permission == permission) return;
        }
        throw new HostError(403, "permission");
    }

    T WithUi<T>(string token, AdminSessions.Session? owner,
        Func<UiLaunch, AssemblyGraph, AssemblyState, T> run) where T : class
    {
        lock (gate)
        {
            LookupUi(token, owner); // Reject unknown public tokens before scanning disk.
            try { Refresh(); }
            catch (HostError)
            {
                store.UiLaunches.TryRemove(token, out _);
                throw;
            }
            return (T)WithAssembly((id, state) =>
            {
                var launch = LookupUi(token, owner);
                var graph = new AssemblyGraph(packages, state, loaded, []);
                if (!launch.Valid(id, state, graph))
                {
                    store.UiLaunches.TryRemove(token, out _);
                    throw InvalidLaunch();
                }
                return run(launch, graph, state);
            });
        }
    }

    public async Task<IResult> CallUi(UiCallRequest body, HttpContext context)
    {
        var dispatch = WithUi(body.LaunchToken, AdminSessions.Current(context), (launch, graph, state) =>
        {
            var key = body.TargetPort ?? launch.Target;
            if (body.Contract is not ("Host.Management.Query" or "Host.Management.Command") ||
                !graph.Ports.TryGetValue(key, out var target) || target.Plugin != launch.Plugin)
                throw new HostError(403, "permission");
            if (target.Port.Page != null && body.Contract == "Host.Management.Command" && body.ExpectedSettingsRevision == null)
                throw new HostError(400, "invalid_request");
            return DispatchBound(graph, state, body.Contract, new(key, body.Operation, body.Payload,
                body.ExpectedSubjectId, body.ExpectedRevision, body.ChangeId, body.ExpectedSettingsRevision),
                context.RequestAborted);
        });
        var response = await dispatch();
        return Results.Json(response.Body, statusCode: response.Status);
    }

    public IResult AssetUi(string launchToken, string? assetPath, HttpContext context) =>
        WithUi(launchToken, null, (launch, _, _) => UiAssets.Serve(context, launchToken, launch, assetPath ?? ""));
}
