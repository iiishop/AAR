using System.Text.Json;
using Aar.Contracts;

namespace Aar.Daemon;

internal record UiReviewRequest(string LaunchToken, string PluginId);

internal sealed partial class PluginHost
{
    internal Catalog AuthorizePlugins(string token, HttpContext context, string contract, string? port) =>
        WithUi(token, AdminSessions.Current(context), (launch, graph, state) =>
        {
            RequireHostRoute(launch, graph, contract, port);
            return BuildCatalog(graph, state);
        });

    internal object Review(UiReviewRequest body, HttpContext context) =>
        WithUi(body.LaunchToken, AdminSessions.Current(context), (launch, graph, _) =>
        {
            RequireHostRoute(launch, graph, null, null);
            var package = packages.Found.FirstOrDefault(p => p.Id == body.PluginId)
                ?? throw new HostError(404, "plugin_missing");
            if (packages.Conflict(package)) throw new HostError(409, "conflict");
            return new { body.PluginId, package.Digest };
        });
}

internal sealed partial class Management
{
    public object ReviewUi(UiReviewRequest body, HttpContext context, PluginHost plugins)
    {
        lock (gate) return plugins.Review(body, context);
    }

    public Task<object> StageUi(HttpRequest request, PluginHost plugins)
    {
        var token = request.Headers["X-Aar-Ui-Launch"].ToString();
        var port = request.Headers["X-Aar-Ui-Port"].FirstOrDefault();
        void Authorize() => plugins.AuthorizePlugins(token, request.HttpContext, "Host.Plugins.Command", port);
        lock (gate) Authorize();
        if (!request.HasFormContentType || !request.ContentType!.StartsWith("multipart/form-data", StringComparison.OrdinalIgnoreCase))
            throw new HostError(400, "multipart_required");
        // Never hold either gate while awaiting the client. Recheck after buffering,
        // with no graph edits possible between authorization and directory creation.
        return plugins.StageUpload(request, create =>
        {
            lock (gate)
            lock (plugins.UiGate)
            {
                Authorize();
                create();
            }
        });
    }

    sealed record GraphPayload(PluginAction[] Actions);

    static PluginAction[] GraphActions(UiCallRequest body)
    {
        // Staged uploads belong to the trusted installer. Reject even malformed
        // identifiers before the normal action parser tries to read a Guid.
        if (body.Payload is { ValueKind: JsonValueKind.Object } payload &&
            payload.TryGetProperty("actions", out var items) && items.ValueKind == JsonValueKind.Array &&
            items.EnumerateArray().Any(item => item.ValueKind == JsonValueKind.Object &&
                item.TryGetProperty("stageId", out var stage) && stage.ValueKind != JsonValueKind.Null))
            throw new HostError(403, "permission");
        var actions = Payload<GraphPayload>(body).Actions;
        if (actions.Any(a => a == null || a.StageId != null ||
            a.Kind is not ("connect" or "disconnect" or "enable" or "disable" or "revoke" or "uninstall")))
            throw new HostError(403, "permission");
        return actions;
    }

    sealed record LayoutPayload(Viewport Viewport, Dictionary<string, Position> Nodes);

    IResult CallPlugins(UiCallRequest body, HttpContext context, PluginHost plugins)
    {
        lock (gate)
        lock (plugins.UiGate)
        {
            var current = plugins.AuthorizePlugins(body.LaunchToken, context, body.Contract, body.TargetPort);
            var query = body.Contract == "Host.Plugins.Query";
            if (query && body.Operation == "snapshot")
            {
                catalog = current;
                exists = Directory.Exists(paths.Plugins);
                SyncPanelFaults(store.Read());
                CanvasLayout? layout = null;
                string? layoutError = null;
                try { layout = store.Layout(); }
                catch (HostError error) when (error.Status == 503) { layoutError = error.Message; }
                return Results.Json(new
                {
                    graph = plugins.Graph(), layout, layoutError, pluginsPath = paths.Plugins,
                    store.RequireHealthy().PanelOverrides, contributions = ActiveContributions()
                });
            }
            if (!query && body.Operation == "rescan")
            {
                // Only the status contracts authorize configuration and storage details.
                var status = Status(true);
                return Results.Json(new { status.SubjectId, status.Ready, status.PluginsDirectoryExists });
            }
            if (query && body.Operation is "commit" or "save-layout" or "rescan") throw new HostError(403, "permission");
            var actions = body.Operation == (query ? "preflight" : "commit") ? GraphActions(body) : null;
            if (body.ExpectedSubjectId is not Guid id || body.ExpectedRevision is not long revision ||
                body.ChangeId is not Guid changeId) throw new HostError(400, "invalid_request");
            if (!query && body.Operation == "save-layout")
            {
                var layout = Payload<LayoutPayload>(body);
                return Results.Json(store.Layout(new(id, revision, changeId, layout.Viewport, layout.Nodes)));
            }
            if (actions == null) throw new HostError(400, "invalid_request");
            var graph = plugins.EditCurrent(new(id, revision, changeId, actions), query);
            if (query) return Results.Json(graph);
            Scan(store.Read());
            return Results.Json(plugins.Graph());
        }
    }
}
