using Aar.Contracts;
using System.Text.Json;

namespace Aar.Daemon;

internal sealed partial class PluginHost
{
    // Management holds its gate across authorization and execution. Keep graph edits
    // excluded too, but close the Plugins transaction before opening a host release.
    internal object StatusGate => gate;

    internal record StatusView(Catalog Catalog, Gap[] Gaps, object[] Conflicts);

    internal StatusView AuthorizeStatus(UiCallRequest body, HttpContext context)
    {
        var permission = body.Contract == "Host.Status.Query" ? "host.status.read" : "host.status.manage";
        return WithUi(body.LaunchToken, AdminSessions.Current(context), (launch, graph, state) =>
        {
            bool Bound(Binding binding)
            {
                var source = graph.Ports[binding.From];
                var target = graph.Ports[binding.To];
                return source.Plugin == AssemblyGraph.ConsoleId && source.Port.Contract == body.Contract &&
                    target.Plugin == launch.Plugin && target.Allowed && target.Port.Permission == permission &&
                    (body.TargetPort == null || body.TargetPort == target.Key);
            }
            if (!graph.Routes.Any(Bound)) throw new HostError(403, "permission");
            return new StatusView(BuildCatalog(graph, state), graph.Gaps.ToArray(),
                packages.Found.Where(packages.Conflict).Select(p => new { pluginId = p.Id, p.RelativePath }).ToArray());
        });
    }
}

internal sealed partial class Management
{
    public HostConfiguration SaveCredentials(Save save)
    {
        lock (gate) return store.Publish("save", save, current => current with { Credentials = save.Credentials });
    }

    public HostConfiguration SetSafeMode(Mode mode)
    {
        lock (gate)
        {
            var config = provider is PluginHost plugins ? plugins.SetMode(mode)
                : store.Publish("mode", mode, current => current with { SafeMode = mode.Enabled });
            Scan(store.Read());
            return config;
        }
    }

    public HostConfiguration Restore(Change change)
    {
        lock (gate) return store.Publish("restore", change, current => current);
    }

    public async Task<IResult> CallUi(UiCallRequest body, HttpContext context, PluginHost plugins)
    {
        if (body.Contract is not ("Host.Status.Query" or "Host.Status.Command"))
            return await plugins.CallUi(body, context);
        lock (gate)
        lock (plugins.StatusGate)
        {
            var (current, gaps, conflicts) = plugins.AuthorizeStatus(body, context);
            catalog = current;
            exists = Directory.Exists(paths.Plugins);
            SyncPanelFaults(store.Read());
            if (body.Contract == "Host.Status.Query")
            {
                if (body.Operation != "snapshot") throw new HostError(400, "invalid_request");
                var status = Status();
                var ports = new { ports = Ports, contributions = ActiveContributions() };
                return Results.Json(new { status, panels = Panels(), ports, gaps, conflicts });
            }
            if (body.Operation == "rescan") return Results.Json(Status());
            if (body.Operation == "rebuild-storage") throw new HostError(403, "permission");
            if (body.ExpectedSubjectId is not Guid id || body.ExpectedRevision is not long revision ||
                body.ChangeId is not Guid changeId) throw new HostError(400, "invalid_request");
            var change = new Change(id, revision, changeId);
            switch (body.Operation)
            {
                case "toggle-panel":
                    var panel = Payload<PanelChange>(body);
                    return Results.Json(Toggle(panel.PanelId, panel.Enabled, change));
                case "save-credentials":
                    return Results.Json(SaveCredentials(new(id, revision, changeId, Payload<References>(body).Credentials)));
                case "set-safe-mode":
                    return Results.Json(SetSafeMode(new(id, revision, changeId, Payload<SafeMode>(body).Enabled)));
                case "restore-last-good":
                    if (!Payload<Confirmation>(body).Confirm) throw new HostError(400, "confirmation_required");
                    return Results.Json(Restore(change));
                default:
                    throw new HostError(400, "invalid_request");
            }
        }
    }

    sealed record PanelChange(string PanelId, bool Enabled);
    sealed record References(CredentialReference[] Credentials);
    sealed record SafeMode(bool Enabled);

    static T Payload<T>(UiCallRequest body) where T : class
    {
        try { return body.Payload?.Deserialize<T>(StrictJson.Options) ?? throw new HostError(400, "invalid_request"); }
        catch (JsonException) { throw new HostError(400, "invalid_request"); }
    }
}
