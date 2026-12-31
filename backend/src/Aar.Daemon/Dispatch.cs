using Aar.Contracts;
using Aar.PluginSdk;
using System.Text.Json;

namespace Aar.Daemon;

internal sealed partial class PluginHost
{
    public Task<PortResponse> DispatchAsync(string contract, PortRequest request, CancellationToken cancellation)
    {
        RuntimeSnapshot snapshot;
        object response;
        lock (gate)
        {
            cancellation.ThrowIfCancellationRequested();
            Refresh();
            snapshot = runtime;
            response = store.Plugins((id, state) =>
            {
                var graph = new AssemblyGraph(packages, state, loaded, []);
                if (!graph.Ports.TryGetValue(request.Target, out var target)) throw new HostError(404, "port_unbound");
                if (!target.Allowed) throw new HostError(403, "permission");
                if (target.Port.Page == null && target.Port.Direction == "input")
                {
                    if (string.IsNullOrWhiteSpace(request.Operation)) throw new HostError(400, "invalid_request");
                    if (contract != target.Port.Contract || contract is not ("Host.Management.Query" or "Host.Management.Command"))
                        throw new HostError(404, "port_unbound");
                    var link = graph.Routes.SingleOrDefault(l => l.To == target.Key &&
                        graph.Ports[l.From].Plugin == AssemblyGraph.ConsoleId);
                    if (link == null) throw new HostError(404, "port_unbound");
                    return snapshot.Routes.GetValueOrDefault(link) ?? throw new HostError(503, "port_unavailable");
                }
                if (target.Port.Page is not { } page || !graph.Contributions.Contains(target))
                    throw new HostError(graph.Links.Any(l => l.From == target.Key) ? 503 : 404, "page_unavailable");
                bool Bound(string route) => graph.Routes.Any(l => graph.Ports[l.From].Plugin == AssemblyGraph.ConsoleId &&
                    graph.Ports[l.From].Port.Contract == route && graph.Ports[l.To].Owner == target.Owner);
                if (!Bound(contract))
                    throw new HostError(404, "port_unbound");
                var install = state.Plugins[target.Plugin];
                var handler = loaded.GetValueOrDefault(target.Plugin) is { Suspended: false } code &&
                    install.InstalledDigest == code.Digest ? code.Parts.GetValueOrDefault(target.Part) : null;
                var data = new ScopedState(install.Data);
                var key = target.Part + "/" + target.Port.Id;
                try
                {
                    JsonElement? ReadValues()
                    {
                        var values = handler switch
                        {
                            null => data.Read(key),
                            IQueryHandler q => q.Query(target.Port.Id, data),
                            _ => throw new HostError(503, "handler_missing")
                        };
                        if (values is { } value && !page.Accepts(value)) throw new HostError(503, "invalid_result");
                        return values;
                    }
                    if (contract == "Host.Management.Query" && request.Operation == "get")
                    {
                        var values = ReadValues();
                        return new PortResponse(200, new { page, status = values == null ? "no_data" : "ok",
                            values, settingsRevision = install.DataRevision });
                    }
                    if (contract != "Host.Management.Command" || request.Operation != "save" ||
                        request.Payload is not { } payload || !page.Accepts(payload))
                        throw new HostError(400, "invalid_settings");
                    return state.SaveOnce(request, () =>
                    {
                        if (request.ExpectedSettingsRevision is long expected && expected != install.DataRevision)
                        {
                            // A conflict snapshot must respect the same read route as get.
                            if (!Bound("Host.Management.Query")) throw new HostError(404, "port_unbound");
                            var values = ReadValues();
                            throw new HostError(409, "settings_conflict", new
                            {
                                page, status = values == null ? "no_data" : "ok", values,
                                settingsRevision = install.DataRevision, revision = state.Revision
                            });
                        }
                        var bus = new EventBus(graph, state, loaded);
                        var events = bus.Publisher(target, null);
                        if (handler is ICommandHandler command) command.Save(target.Port.Id, payload, data, events);
                        else if (handler == null) data.Write(key, payload);
                        else throw new HostError(503, "handler_missing");
                        data.Commit(install, alwaysAdvance: true);
                        var delivery = bus.Deliver();
                        return new PortResponse(200, new { status = "saved", events = delivery,
                            settingsRevision = install.DataRevision });
                    });
                }
                catch (HostError) { throw; }
                catch (Exception) { throw new HostError(503, "handler_fault"); }
            });
        }
        return response is Route route ? DispatchPort(snapshot, route, request, cancellation)
            : Task.FromResult((PortResponse)response);
    }

    async Task<PortResponse> DispatchPort(RuntimeSnapshot snapshot, Route route, PortRequest request, CancellationToken cancellation)
    {
        var result = await Invoke(snapshot, route, request.Operation, request.Payload, null, cancellation);
        return new(result.Status, result.Body);
    }

    sealed class ScopedState(Dictionary<string, JsonElement> source) : IPluginStateStore
    {
        readonly Dictionary<string, JsonElement> values = new(source);
        public JsonElement? Read(string key) => values.TryGetValue(key, out var value) ? value : null;
        public void Write(string key, JsonElement value) => values[key] = value.Clone();
        public void Commit(Installation install, bool alwaysAdvance = false)
        {
            if (!alwaysAdvance && values.Count == install.Data.Count &&
                values.All(pair => install.Data.TryGetValue(pair.Key, out var old) && JsonElement.DeepEquals(old, pair.Value)))
                return;
            var snapshot = new Dictionary<string, JsonElement>(values);
            install.DataRevision = checked(install.DataRevision + 1);
            install.Data = snapshot;
        }
    }

    sealed class EventBus(AssemblyGraph graph, AssemblyState state, Dictionary<string, Loaded> loaded)
    {
        readonly Queue<(string Output, PluginEvent Message)> pending = [];
        readonly HashSet<(Guid Event, Guid Correlation, Guid? Cause, string Input)> seen = [];
        readonly Guid correlation = Guid.NewGuid();
        int emitted, limited, failed, delivered;

        public IEventPublisher Publisher(Endpoint sender, PluginEvent? parent) => new Sender(this, sender.Owner, parent);

        sealed class Sender(EventBus bus, string owner, PluginEvent? parent) : IEventPublisher
        {
            public void Publish(string output, JsonElement data) => bus.Emit(owner, output, parent, data);
        }

        void Emit(string owner, string output, PluginEvent? parent, JsonElement data)
        {
            var key = owner + "/" + output;
            if (!graph.Ports.TryGetValue(key, out var port) || port.Owner != owner || !port.Allowed ||
                port.Port.Interaction != "event" || port.Port.Direction != "output") throw new InvalidOperationException();
            var depth = (parent?.Depth ?? -1) + 1;
            if (depth > 8 || emitted++ >= 256) { limited++; return; }
            pending.Enqueue((key, new(Guid.NewGuid(), correlation, parent?.EventId, depth, data.Clone())));
        }

        public object Deliver()
        {
            while (pending.TryDequeue(out var item))
                foreach (var link in graph.Routes.Where(l => l.From == item.Output))
                {
                    if (!seen.Add((item.Message.EventId, item.Message.CorrelationId, item.Message.CausationId, link.To))) continue;
                    var input = graph.Ports[link.To];
                    var install = state.Plugins[input.Plugin];
                    var data = new ScopedState(install.Data);
                    int prior = pending.Count;
                    try
                    {
                        if (loaded.GetValueOrDefault(input.Plugin) is not { Suspended: false } code ||
                            code.Digest != install.InstalledDigest || code.Parts.GetValueOrDefault(input.Part) is not IEventSubscriber subscriber)
                            throw new InvalidOperationException();
                        subscriber.Receive(input.Port.Id, item.Message, data, Publisher(input, item.Message));
                        data.Commit(install);
                        delivered++;
                    }
                    catch (Exception)
                    {
                        // Discard only the failed subscriber's descendants and private writes.
                        var keep = pending.Take(prior).ToArray();
                        pending.Clear();
                        foreach (var message in keep) pending.Enqueue(message);
                        failed++;
                    }
                }
            return new { correlation, delivered, failed, limited };
        }
    }
}
