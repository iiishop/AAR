using Aar.Contracts;

namespace Aar.Daemon;

internal sealed partial class Management(HostPaths paths, HostStore store, IPluginCatalogProvider provider,
    IHostPortDispatcher dispatcher)
{
    const string PanelPort = "Manager.UI.Panel";
    const string Query = "Host.Management.Query";
    const string Command = "Host.Management.Command";
    static readonly ConsolePort[] Ports = [
        new(PanelPort, "input"), new("Manager.UI.SettingsPage", "input"),
        new(Query, "output"), new(Command, "output"),
        new("Host.Status.Query", "output"), new("Host.Status.Command", "output"),
        new("Host.Plugins.Query", "output"), new("Host.Plugins.Command", "output")
    ];

    readonly object gate = new();
    Catalog catalog = new([], []);
    bool exists;

    public void Start()
    {
        var state = store.Start();
        if (provider is PluginHost plugins && state.Error == null) plugins.Start();
        Scan(state);
    }
    public void Refresh() { lock (gate) Scan(store.Read()); }

    void Scan(State state)
    {
        exists = Directory.Exists(paths.Plugins);
        try
        {
            catalog = exists || provider is PluginHost ? provider.Scan(paths.Plugins) : new([], []);
        }
        catch (HostError error)
        {
            catalog = new([], [new(error.Message, "Plugin catalog unavailable.", "rescan")]);
        }
        catch (Exception)
        {
            catalog = new([], [new("scan_failed", "Check the plugin directory and retry.", "rescan")]);
        }
        SyncPanelFaults(state);
    }

    void SyncPanelFaults(State state)
    {
        if (state.Config == null) return;
        try
        {
            var faults = store.PanelFaults(catalog.Contributions.Where(c => c.Contract == PanelPort).ToArray(),
                state.Error == null);
            var missing = faults.ExceptBy(catalog.Contributions.Select(c => c.Id), c => c.Id);
            catalog = catalog with { Contributions = [.. catalog.Contributions, .. missing] };
        }
        catch (HostError error)
        {
            catalog = catalog with
            {
                Diagnostics = [.. catalog.Diagnostics,
                new(error.Message, "Could not synchronize panel diagnostics.", "rescan")]
            };
        }
    }

    public HostStatus Status(bool rescan = false)
    {
        lock (gate)
        {
            if (rescan)
            {
                var current = store.Read();
                // The plugin host must observe disk changes and invalidate stale routes
                // even when the host database cannot be opened.
                if (current.Error == null || provider is PluginHost) Scan(current);
                if (current.Error != null) throw new HostError(503, current.Error);
            }
            var state = store.Read();
            List<Diagnostic> diagnostics = [.. catalog.Diagnostics];
            if (provider is PluginHost { Distribution.Invalid: true })
                diagnostics.Add(new("distribution_invalid", "Check the distribution configuration and restart.", "restart"));
            if (!exists) diagnostics.Add(new("plugins_missing", "Plugin directory does not exist.", "rescan"));
            else if (catalog.Contributions.Length == 0 && catalog.Diagnostics.Length == 0)
                diagnostics.Add(new("plugins_empty", "No bound contributions.", "rescan"));
            foreach (var c in catalog.Contributions.Where(c => c.Fault != null))
                diagnostics.Add(new("panel_failed", $"{c.Id}: {c.Fault}", "rescan"));

            var recovery = state.Error switch
            {
                "storage_readonly" => new Diagnostic(state.Error, "Restore write access to the database and its directory, then restart.", "restart"),
                "storage_corrupt" => new Diagnostic(state.Error, "Back up and rebuild storage. This creates a new subject.", "rebuild-storage"),
                "config_corrupt" when state.Config != null => new Diagnostic(state.Error, "Restore the last valid release.", "restore-last-good"),
                null => null,
                _ => new Diagnostic(state.Error, "Check storage or restore an external backup and restart.", "restart")
            };
            if (recovery != null) diagnostics.Insert(0, recovery);
            return new(state.Id, state.Error == null, state.Error, paths.Database, paths.Plugins, exists,
                state.Config, diagnostics.ToArray(), recovery == null ? ["rescan", "safe-mode", "restore-last-good"] : [recovery.Recovery!]);
        }
    }

    static bool Enabled(HostConfiguration? config, string id) => config?.PanelOverrides.GetValueOrDefault(id, true) == true;

    static bool Active(State state, Contribution c) => state.Error == null && !state.Config!.SafeMode &&
        c.Fault == null && (c.Contract != PanelPort || Enabled(state.Config, c.Id));

    public object Panels()
    {
        lock (gate)
        {
            var state = store.Read();
            return new
            {
                revision = state.Config?.Revision,
                panels = catalog.Contributions.Where(c => c.Contract == PanelPort).Select(c =>
                    new Panel(c.Id, c.Label, Enabled(state.Config, c.Id), Active(state, c), c.Fault,
                        c.PluginId, c.Renderer, c.Fault ?? (!Enabled(state.Config, c.Id) ? "disabled" : null)))
                    .Concat((catalog.Recoverable ?? []).Select(p => p with { Enabled = Enabled(state.Config, p.PanelId) }))
                    .DistinctBy(p => p.PanelId).ToArray()
            };
        }
    }

    public HostConfiguration Toggle(string id, bool enabled, Change change)
    {
        lock (gate)
        {
            HostConfiguration Apply(HostConfiguration current)
            {
                if (!catalog.Contributions.Any(c => c.Contract == PanelPort && c.Id == id) &&
                    catalog.Recoverable?.Any(p => p.PanelId == id) != true)
                    throw new HostError(404, "panel_unknown");
                current.PanelOverrides[id] = enabled;
                return current;
            }
            var action = $"panel/{enabled}/{id}";
            var config = enabled && provider is PluginHost plugins
                ? plugins.RecoverPanel(id, action, change, Apply)
                : store.Publish(action, change, Apply);
            if (enabled) Scan(store.Read());
            return config;
        }
    }

    Contribution[] ActiveContributions()
    {
        var state = store.Read();
        return catalog.Contributions.Where(c => Active(state, c)).ToArray();
    }

    public object ConsolePorts()
    {
        lock (gate)
        {
            return new { navigation = (provider as PluginHost)?.Distribution.Navigation ?? new Navigation(),
                ports = Ports, contributions = ActiveContributions() };
        }
    }

    public async Task<IResult> Dispatch(bool command, PortRequest request, CancellationToken cancellation)
    {
        // PluginHost checks storage and safe mode inside its guarded assembly read.
        if (dispatcher is not PluginHost && store.RequireHealthy().SafeMode) throw new HostError(503, "safe_mode");
        var result = await dispatcher.DispatchAsync(command ? Command : Query, request, cancellation);
        return Results.Json(result.Body, statusCode: result.Status);
    }

    public object Rebuild(bool confirm)
    {
        if (!confirm) throw new HostError(400, "confirmation_required");
        lock (gate)
        {
            var backupPath = provider is PluginHost plugins ? plugins.Rebuild() : store.Rebuild();
            Scan(store.Read());
            return new { backupPath, status = Status() };
        }
    }
}
