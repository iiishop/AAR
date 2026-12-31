using Aar.Contracts;
using Aar.PluginSdk;
using System.Security.Cryptography;
using System.Text.Json;

namespace Aar.Daemon;

internal sealed partial class PluginHost(HostPaths paths, HostStore store, ILogger<PluginHost>? logger = null)
    : IPluginCatalogProvider, IHostPortDispatcher
{
    readonly object gate = new();
    readonly Dictionary<string, Loaded> loaded = [];
    Packages packages = new();
    Guid? subject;

    public void Start()
    {
        lock (gate)
        {
            CleanStaging();
            try { Refresh(true); }
            catch (HostError) { /* host recovery stays available */ }
        }
        // A failed initializer can enqueue another reconciliation.
        while (true)
        {
            Task pending;
            lock (gate) pending = lifecycle;
            pending.GetAwaiter().GetResult();
            lock (gate) if (pending == lifecycle) break;
        }
    }

    public HostConfiguration SetMode(Mode mode)
    {
        lock (gate)
        {
            var result = store.Publish("mode", mode, current => current with { SafeMode = mode.Enabled });
            if (store.RequireHealthy().SafeMode) SuspendAll();
            return result;
        }
    }

    public string Rebuild()
    {
        lock (gate)
        {
            var backup = store.Rebuild();
            SuspendAll();
            return backup;
        }
    }

    void SuspendAll()
    {
        PublishRuntime(null);
        loaded.Clear();
        subject = null;
    }

    // Called under gate. A failed authority read invalidates every route, even when
    // the caller only requested the graph. Handler faults and rejected edits do not.
    object WithAssembly(Func<Guid, AssemblyState, object> apply, PluginEdit? edit = null, bool preview = false)
    {
        try { return store.Plugins(apply, edit, preview); }
        catch (HostError error) when (error.Message is "assembly_corrupt" or "config_corrupt" or "safe_mode"
            or "storage_corrupt" or "storage_readonly" or "storage_unavailable")
        {
            PublishRuntime(null);
            throw;
        }
    }

    static string Inventory(Packages found) => Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(
            found.Found.Select(p => new { p.RelativePath, p.Digest }))));
    void Refresh(bool startup = false)
    {
        var found = Packages.Scan(paths.Plugins);
        // Keep observed package loss sticky across storage failure and repair.
        foreach (var pair in loaded.ToArray())
            if (!found.Found.Any(p => p.Id == pair.Key && !found.Conflict(p) && p.Digest == pair.Value.Digest))
                loaded[pair.Key] = pair.Value with { Suspended = true };
        var inventory = Inventory(found);
        var committed = (AssemblyGraph)WithAssembly((id, state) =>
        {
            if (subject != id) { SuspendAll(); subject = id; }
            if (!state.Bootstrapped)
            {
                foreach (var p in found.Found.Where(p => Packages.Preinstalled(p) && !found.Conflict(p)))
                    state.Plugins.TryAdd(p.Id, new Installation
                    {
                        InstalledDigest = p.Digest, InstalledVersion = p.Manifest.Version,
                        TrustedDigest = p.Digest, Grants = p.Manifest.Permissions, Enabled = true
                    });
                state.Bootstrapped = true;
            }
            if (startup)
            {
                var plan = new AssemblyGraph(found, state, loaded, [], planning: true);
                foreach (var key in plan.StartupOrder())
                {
                    var p = found.Found.FirstOrDefault(p => p.Id == key && !found.Conflict(p));
                    if (p?.Manifest.Runtime == "dotnet-assembly") Load(p, state.Plugins[key]);
                }
            }
            if (state.Inventory != inventory)
            {
                state.Inventory = inventory;
                state.Revision++;
            }
            var current = new AssemblyGraph(found, state, loaded, []);
            PruneUi(id, state, current);
            return current;
        });
        packages = found;
        PublishRuntime(committed);
    }

    void Load(Package package, Installation install)
    {
        var parts = new Dictionary<string, IPluginPart>();
        try
        {
            var current = Packages.Read(Path.Combine(paths.Plugins, package.RelativePath), package.RelativePath, out var bytes, out var files);
            if (current.Digest != install.TrustedDigest || bytes == null) return;
            var context = new PluginLoadContext(package.Id, files);
            var assembly = context.LoadFromStream(new MemoryStream(bytes));
            var type = assembly.GetExportedTypes().Single(t => typeof(IPlugin).IsAssignableFrom(t) && !t.IsAbstract);
            var plugin = (IPlugin)Activator.CreateInstance(type)!;
            foreach (var part in package.Manifest.Parts)
            {
                try
                {
                    if (plugin.Create(part.Id) is { } handler) parts.Add(part.Id, handler);
                }
                catch (Exception) { /* graph reports part_unavailable */ }
            }
        }
        catch (Exception)
        {
            loaded[package.Id] = new(package.Manifest.Version, package.Digest, [], Failed: true);
            return;
        }
        loaded[package.Id] = new(package.Manifest.Version, package.Digest, parts);
    }

    public Catalog Scan(string absolutePath)
    {
        lock (gate)
        {
            Refresh();
            return (Catalog)WithAssembly((id, state) =>
            {
                var graph = new AssemblyGraph(packages, state, loaded, []);
                return new Catalog(graph.Contributions.Select(p => new Contribution(p.Key, p.Port.Contract,
                    p.Port.Panel?.Title ?? p.Port.Page?.Title ?? p.Port.Id,
                    Renderer: p.Port.Panel?.Renderer ?? "declarative", PluginId: p.Plugin,
                    Panel: p.Port.Panel, Page: p.Port.Page)).ToArray(), [..packages.Errors,
                    ..packages.Found.Where(packages.Conflict).Select(p=>new Diagnostic("conflict",p.RelativePath))],
                    RecoveryPanels(graph, state));
            });
        }
    }

    public object Graph()
    {
        lock (gate)
            return WithAssembly((id, state) => new AssemblyGraph(packages, state, loaded, []).Snapshot(id));
    }

    public object Edit(PluginEdit edit, bool preview)
    {
        lock (gate)
        {
            Refresh();
            List<string> suspend = [];
            AssemblyGraph? committed = null;
            var result = WithAssembly((id, state) =>
            {
                var upload = edit.Actions.FirstOrDefault(a => a.StageId != null);
                var proposed = upload == null ? packages : InstallStage(edit, upload);
                var next = new Dictionary<string, Loaded>(loaded);
                var requested = new HashSet<Binding>();
                var activatedOwners = new HashSet<string>();
                var before = new AssemblyGraph(packages, state, next, []);
                foreach (var a in edit.Actions)
                {
                    if (a.Kind is "connect" or "disconnect")
                    {
                        if (a.From == null || a.To == null) throw new HostError(400, "invalid_binding");
                        var link = new Binding(a.From, a.To);
                        if (a.Kind == "connect")
                        {
                            if (!requested.Add(link) || before.Links.Contains(link)) throw new HostError(409, "duplicate");
                            state.Detached.Remove(link);
                            state.Manual.Remove(link);
                            state.Manual.Add(link);
                        }
                        else
                        {
                            if (!before.Links.Contains(link) && !state.Manual.Contains(link)) throw new HostError(409, "unbound");
                            state.Manual.Remove(link);
                            requested.Remove(link);
                            state.Detached.Add(link);
                        }
                        continue;
                    }
                    if (a.PluginId == null) throw new HostError(400, "plugin_required");
                    var p = proposed.Found.FirstOrDefault(p => p.Id == a.PluginId);
                    var key = a.PluginId;
                    if (p == null && !state.Plugins.ContainsKey(key)) throw new HostError(404, "plugin_missing");
                    state.Plugins.TryAdd(key, new());
                    var i = state.Plugins[key];
                    if (a.Kind is "disable" or "revoke" or "uninstall" && a.Part == null)
                    {
                        i.Enabled = false;
                        if (a.Kind != "disable") { i.TrustedDigest = null; i.Grants = []; }
                        if (a.Kind == "uninstall") { i.InstalledDigest = null; i.InstalledVersion = null; }
                        suspend.Add(key);
                        if (next.TryGetValue(key, out var code)) next[key] = code with { Suspended = true };
                        continue;
                    }
                    if (p == null) throw new HostError(404, "plugin_missing");
                    if (proposed.Conflict(p)) throw new HostError(409, "conflict");
                    if (a.Part != null)
                    {
                        if (!p.Manifest.Parts.Any(part => part.Id == a.Part && part.Optional)) throw new HostError(400, "optional_required");
                        if (a.Kind == "enable")
                        {
                            i.Disabled.Remove(a.Part);
                            activatedOwners.Add(key + "/" + a.Part);
                        }
                        else if (a.Kind == "disable") i.Disabled.Add(a.Part);
                        else throw new HostError(400, "invalid_action");
                        continue;
                    }
                    if (a.Kind is "install" or "activate" or "trust")
                    {
                        if (a.Digest != p.Digest) throw new HostError(409, "digest_changed");
                        if (a.Kind != "trust")
                        {
                            i.InstalledDigest = p.Digest;
                            i.InstalledVersion = p.Manifest.Version;
                        }
                        if (a.Kind == "install") continue;
                        if (i.InstalledDigest != p.Digest) throw new HostError(409, "not_installed");
                        if (a.Grants == null || a.Grants.Except(p.Manifest.Permissions).Any()) throw new HostError(400, "invalid_grants");
                        if (a.Kind == "trust" && i.Enabled)
                        {
                            foreach (var part in p.Manifest.Parts.Where(part => !i.Disabled.Contains(part.Id)))
                                if (part.Ports.Any(port => port.Granted(a.Grants) &&
                                    (i.TrustedDigest != p.Digest || !port.Granted(i.Grants))))
                                    activatedOwners.Add(key + "/" + part.Id);
                        }
                        i.TrustedDigest = p.Digest;
                        i.Grants = a.Grants;
                        if (a.Kind == "trust") continue;
                    }
                    if (a.Kind is not ("activate" or "enable")) throw new HostError(400, "invalid_action");
                    if (i.TrustedDigest != p.Digest || i.InstalledDigest != p.Digest) throw new HostError(403, "untrusted");
                    i.Enabled = true;
                    foreach (var part in p.Manifest.Parts.Where(part => !i.Disabled.Contains(part.Id)))
                        activatedOwners.Add(key + "/" + part.Id);
                }
                committed = new AssemblyGraph(proposed, state, next, requested, activatedOwners);
                var snapshot = committed.Snapshot(id);
                if (upload != null && !preview)
                {
                    state.Inventory = Inventory(proposed);
                    Directory.CreateDirectory(paths.Plugins);
                    Packages.NoLink(paths.Plugins);
                    Directory.Move(Folder(upload.StageId!.Value), Path.Combine(paths.Plugins, upload.PluginId!));
                    packages = proposed;
                }
                return snapshot;
            }, edit, preview);
            if (!preview && committed != null)
            {
                foreach (var key in suspend)
                    if (loaded.TryGetValue(key, out var code)) loaded[key] = code with { Suspended = true };
                PublishRuntime(committed);
            }
            return result;
        }
    }
}
