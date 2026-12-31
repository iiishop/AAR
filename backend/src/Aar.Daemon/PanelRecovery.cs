using Aar.Contracts;

namespace Aar.Daemon;

internal sealed partial class PluginHost
{
    const string PanelInput = AssemblyGraph.ConsoleId + "/management/panels";

    static bool PanelOutput(PluginPort port) =>
        port.Direction == "output" && port.Contract == "Manager.UI.Panel";

    static string? Denied(Package package, Installation? install, PluginPort port) =>
        install?.InstalledDigest == null ? "not_installed" :
        install.InstalledDigest != package.Digest || install.TrustedDigest != package.Digest ? "untrusted" :
        !install.Grants.Contains(port.Permission) ? "permission" : null;

    Panel[] RecoveryPanels(AssemblyGraph graph, AssemblyState state)
    {
        List<Panel> result = [];
        var live = graph.Contributions.Select(p => p.Key).ToHashSet();
        foreach (var package in packages.Found)
        {
            var install = state.Plugins.GetValueOrDefault(package.Id);
            if (install?.InstalledDigest == null && !Packages.Preinstalled(package)) continue;
            foreach (var part in package.Manifest.Parts)
            foreach (var port in part.Ports.Where(PanelOutput))
            {
                var key = $"{package.Id}/{part.Id}/{port.Id}";
                if (live.Contains(key)) continue;
                var link = new Binding(key, PanelInput);
                string reason = packages.Conflict(package) ? "conflict" :
                    Denied(package, install, port) ?? (!install!.Enabled ? "plugin_disabled" :
                    install.Disabled.Contains(part.Id) ? "part_disabled" :
                    state.Detached.Contains(link) ? "detached" :
                    graph.Links.Contains(link) ? "inactive" : graph.Reason(link) ?? "unbound");
                result.Add(new(key, port.Panel?.Title ?? port.Id, true, false, null,
                    package.Id, port.Panel?.Renderer ?? "declarative", reason));
            }
        }
        return result.ToArray();
    }

    // Keep the plugin lock outside the store lock, as in Edit. A replay of the
    // host receipt must never undo a subsequent graph change.
    public HostConfiguration RecoverPanel(string key, string action, Change change,
        Func<HostConfiguration, HostConfiguration> apply)
    {
        lock (gate)
        {
            Refresh();
            return store.Publish(action, change, apply, state =>
            {
                var graph = new AssemblyGraph(packages, state, loaded, []);
                if (!graph.Ports.TryGetValue(key, out var endpoint) || !PanelOutput(endpoint.Port))
                    throw new HostError(409, "panel_unavailable");
                var package = packages.Found.Single(p => p.Id == endpoint.Plugin);
                var install = state.Plugins.GetValueOrDefault(endpoint.Plugin);
                if (Denied(package, install, endpoint.Port) is { } reason) throw new HostError(403, reason);
                var link = new Binding(key, PanelInput);
                if (graph.Links.Contains(link)) return;
                HashSet<string> activated = [];
                if (!install!.Enabled)
                {
                    install.Enabled = true;
                    foreach (var part in package.Manifest.Parts.Where(p => !install.Disabled.Contains(p.Id)))
                        activated.Add(package.Id + "/" + part.Id);
                }
                if (install.Disabled.Remove(endpoint.Part)) activated.Add(endpoint.Owner);
                state.Detached.Remove(link);
                if (!state.Manual.Contains(link)) state.Manual.Add(link);
                _ = new AssemblyGraph(packages, state, loaded, [link], activated);
                state.Revision++;
            });
        }
    }
}
