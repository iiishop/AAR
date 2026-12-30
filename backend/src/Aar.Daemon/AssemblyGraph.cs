using Aar.Contracts;
using Semver;
using System.Text.Json;

namespace Aar.Daemon;

internal sealed class Installation
{
    public string? InstalledVersion { get; set; }
    public string? InstalledDigest { get; set; }
    public string? TrustedDigest { get; set; }
    public string[] Grants { get; set; } = [];
    public bool Enabled { get; set; }
    public HashSet<string> Disabled { get; set; } = [];
    public Dictionary<string, JsonElement> Data { get; set; } = [];
}
internal sealed class AssemblyState
{
    internal Func<PortRequest, Func<PortResponse>, PortResponse> SaveOnce { get; set; } = null!;
    public long Revision { get; set; }
    public string Inventory { get; set; } = "";
    public Dictionary<string, Installation> Plugins { get; set; } = [];
    public List<Binding> Manual { get; set; } = [];
    public HashSet<Binding> Detached { get; set; } = [];
    public Binding[] Bindings { get; set; } = [];
}

internal record Loaded(string Version, string Digest, Dictionary<string, Aar.PluginSdk.IPluginPart> Parts, bool Suspended = false, bool Failed = false);
internal record Endpoint(string Plugin, string Part, PluginPort Port, bool Allowed)
{
    public string Owner => Plugin + "/" + Part;
    public string Key => Owner + "/" + Port.Id;
}
internal record Gap(string Port, int Missing, string Reason);
internal record Candidate(string From, string To, string? Reason);
internal sealed class CycleError(string[] path) : Exception
{
    public string[] Path => path;
}

internal sealed class AssemblyGraph
{
    public const string ConsoleId = "host.console";
    public static readonly PluginPart ConsolePart = new("management", [
        new("panels","input","Manager.UI.Panel","^1.0.0","ui-contribution","local","use"),
        new("settings","input","Manager.UI.SettingsPage","^1.0.0","ui-contribution","local","use"),
        new("query","output","Host.Management.Query","1.0.0","query","local","use"),
        new("command","output","Host.Management.Command","1.0.0","command","local","use")
    ]);
    public Dictionary<string, Endpoint> Ports { get; } = [];
    public HashSet<string> Active { get; } = [];
    public List<Binding> Links { get; } = [];
    public List<Gap> Gaps { get; } = [];
    public List<Candidate> Candidates { get; } = [];
    readonly Dictionary<string, string> faults = [];
    readonly Dictionary<string, int> counts = [];
    readonly Packages packages;
    readonly AssemblyState state;
    readonly Dictionary<string, Loaded> loaded;

    public AssemblyGraph(Packages packages, AssemblyState state, Dictionary<string, Loaded> loaded,
        IEnumerable<Binding> requested, bool validate, bool planning = false)
    {
        this.packages = packages;
        this.state = state;
        this.loaded = loaded;
        Add(ConsoleId, ConsolePart, true, true, ["use"]);
        foreach (var pkg in packages.Found.Where(p => !packages.Conflict(p)))
        {
            var install = state.Plugins.GetValueOrDefault(pkg.Id) ?? new();
            var allowed = install.Enabled && Trusted(pkg, install);
            var assembly = loaded.GetValueOrDefault(pkg.Id);
            bool ready = planning || pkg.Manifest.Runtime == "declarative" || assembly is { Suspended: false } && assembly.Digest == pkg.Digest;
            foreach (var part in pkg.Manifest.Parts)
            {
                var enabled = allowed && !install.Disabled.Contains(part.Id);
                if (!planning && enabled && ready && pkg.Manifest.Runtime == "dotnet-assembly" && !assembly!.Parts.ContainsKey(part.Id))
                {
                    faults[pkg.Id + "/" + part.Id] = assembly.Failed ? "load_failed" : "part_unavailable";
                    enabled = false;
                }
                Add(pkg.Id, part, enabled, ready, install.Grants);
            }
        }
        var reserved = RestoreManual(requested.ToHashSet(), planning);
        bool Reserved(string key) => Ports[key].Port.Max is int max &&
            counts.GetValueOrDefault(key) + reserved.GetValueOrDefault(key) >= max;

        var options = new List<Binding>();
        var choices = new Dictionary<string, int>();
        foreach (var output in Ports.Values.Where(p => p.Port.Direction == "output"))
            foreach (var input in Ports.Values.Where(p => p.Port.Direction == "input" && p.Port.Contract == output.Port.Contract))
            {
                var link = new Binding(output.Key, input.Key);
                var reason = Reason(link);
                var policy = state.Detached.Contains(link) ? "detached" :
                    !output.Port.AutoConnect || !input.Port.AutoConnect ? "manual_only" :
                    Reserved(link.From) || Reserved(link.To) ? "reserved" : null;
                Candidates.Add(new(link.From, link.To, reason ?? policy));
                if (reason != null) continue;

                // Policy controls automatic wiring, not which peers the user can select.
                choices[link.From] = choices.GetValueOrDefault(link.From) + 1;
                choices[link.To] = choices.GetValueOrDefault(link.To) + 1;
                if (policy == null) options.Add(link);
            }
        bool Unique(string key) => Ports[key].Port.Max == null || choices[key] == 1;
        foreach (var link in options.Where(l => Unique(l.From) && Unique(l.To))) Connect(link);

        if (Cycle() is { } path)
        {
            if (validate) throw new CycleError(path);
            foreach (var key in path) { Active.Remove(key); faults[key] = "startup_cycle"; }
        }
        foreach (var p in Ports.Values)
        {
            int missing = p.Port.Min - counts.GetValueOrDefault(p.Key);
            if (missing > 0 && requested.Any(l => l.From == p.Key || l.To == p.Key)) throw new HostError(409, "minimum");
            if (missing > 0) Gaps.Add(new(p.Key, missing, !p.Allowed ? "not_authorized" :
                choices.GetValueOrDefault(p.Key) > 1 ? "ambiguous" : "unbound"));
        }
        // A required peer can itself be unavailable. Compute the greatest viable set,
        // preserving mutually connected runtime peers.
        int before;
        do
        {
            before = Active.Count;
            foreach (var p in Ports.Values.Where(p => p.Port.Min > 0))
                if (Links.Count(l => l.From == p.Key && Live(l.To) || l.To == p.Key && Live(l.From)) < p.Port.Min)
                    Active.Remove(p.Owner);
            foreach (var pkg in packages.Found)
                if (pkg.Manifest.Parts.Any(p => !p.Optional && !Active.Contains(pkg.Id + "/" + p.Id)))
                    Active.RemoveWhere(key => key.StartsWith(pkg.Id + "/", StringComparison.Ordinal));
        } while (Active.Count != before);
        if (!planning) state.Bindings = Links.ToArray();
    }

    // Manual choices reserve slots against automatic wiring, but an explicit new
    // selection may replace a missing peer. Only the final graph retires choices.
    Dictionary<string, int> RestoreManual(HashSet<Binding> requested, bool planning)
    {
        var priorActive = state.Bindings.ToHashSet();
        foreach (var link in state.Manual.Where(l => priorActive.Contains(l) && !requested.Contains(l)))
            if (Reason(link) == null) Connect(link);

        foreach (var link in state.Manual.Where(requested.Contains))
        {
            if (Reason(link) is { } reason) throw new HostError(409, reason);
            Connect(link);
        }

        // Evaluate the whole returning cohort against the same free-space snapshot.
        // If a port is oversubscribed, only an administrator can break the tie.
        var returning = state.Manual.Where(l => !priorActive.Contains(l) && !requested.Contains(l)
            && Reason(l) == null).ToArray();
        var demand = EndpointCounts(returning);
        bool Fits(string key) => Ports[key].Port.Max is not int max ||
            demand[key] <= max - counts.GetValueOrDefault(key);
        var admitted = returning.Where(l => Fits(l.From) && Fits(l.To)).ToArray();
        foreach (var link in admitted) Connect(link);

        var active = Links.ToHashSet();
        bool Full(string key) => Ports.TryGetValue(key, out var endpoint) && endpoint.Port.Max is int max &&
            counts.GetValueOrDefault(key) >= max;
        if (!planning)
            state.Manual.RemoveAll(l => !active.Contains(l) && (Full(l.From) || Full(l.To)));

        // Evaluation priority must not reorder the snapshot when a returning
        // link becomes an incumbent on the next read.
        Links.Clear();
        Links.AddRange(state.Manual.Where(active.Contains));
        return EndpointCounts(state.Manual.Where(l => !active.Contains(l)));
    }

    static Dictionary<string, int> EndpointCounts(IEnumerable<Binding> links)
    {
        return links.SelectMany(l => new[] { l.From, l.To }).CountBy(key => key).ToDictionary();
    }

    static bool Trusted(Package p, Installation i) => i.InstalledDigest == p.Digest && i.TrustedDigest == p.Digest;
    void Add(string id, PluginPart part, bool allowed, bool ready, string[] grants)
    {
        if (ready && allowed) Active.Add(id + "/" + part.Id);
        foreach (var port in part.Ports)
        {
            var endpoint = new Endpoint(id, part.Id, port, allowed && grants.Contains(port.Permission));
            Ports.Add(endpoint.Key, endpoint);
        }
    }
    bool Live(string key) => Active.Contains(Ports[key].Owner);
    public IEnumerable<Binding> Routes => Links.Where(l => Live(l.From) && Live(l.To));
    public IEnumerable<Endpoint> Contributions => Routes.Where(l => Ports[l.To].Plugin == ConsoleId).Select(l => Ports[l.From]);
    public string? Reason(Binding link)
    {
        if (!Ports.TryGetValue(link.From, out var a) || !Ports.TryGetValue(link.To, out var b)) return "port_missing";
        var x = a.Port; var y = b.Port;
        if (x.Direction != "output" || y.Direction != "input") return "direction";
        if (x.Contract != y.Contract) return "contract";
        if (x.Interaction != y.Interaction) return "interaction";
        if (x.Scope != y.Scope) return "scope";
        if (!a.Allowed || !b.Allowed) return "permission";
        if (!SemVersionRange.ParseNpm(y.Version).Contains(SemVersion.Parse(x.Version, SemVersionStyles.Strict))) return "version";
        if (Links.Contains(link)) return "connected";
        if (counts.GetValueOrDefault(a.Key) >= x.Max || counts.GetValueOrDefault(b.Key) >= y.Max) return "capacity";
        return null;
    }
    void Connect(Binding link)
    {
        Links.Add(link);
        foreach (var key in new[] { link.From, link.To }) counts[key] = counts.GetValueOrDefault(key) + 1;
    }

    public IEnumerable<string> StartupOrder()
    {
        var visited = new HashSet<string>();
        var order = new List<string>();
        void Visit(string owner)
        {
            if (!Active.Contains(owner) || !visited.Add(owner)) return;
            foreach (var edge in Links)
            {
                var a = Ports[edge.From];
                var b = Ports[edge.To];
                if (a.Owner == owner && a.Port.StartupDependency) Visit(b.Owner);
                if (b.Owner == owner && b.Port.StartupDependency) Visit(a.Owner);
            }
            order.Add(owner.Split('/')[0]);
        }
        foreach (var owner in Active) Visit(owner);
        return order.Distinct();
    }

    string[]? Cycle()
    {
        var edges = new Dictionary<string, List<string>>();
        foreach (var link in Links)
        {
            Edge(Ports[link.From], Ports[link.To]);
            Edge(Ports[link.To], Ports[link.From]);
        }
        void Edge(Endpoint a, Endpoint b)
        {
            if (!a.Port.StartupDependency) return;
            edges.TryAdd(a.Owner, []);
            edges[a.Owner].Add(b.Owner);
        }
        HashSet<string> done = [];
        List<string> stack = [];
        string[]? Visit(string key)
        {
            int start = stack.IndexOf(key);
            if (start >= 0) return [.. stack.Skip(start), key];
            if (!done.Add(key)) return null;
            stack.Add(key);
            foreach (var next in edges.GetValueOrDefault(key, []))
                if (Visit(next) is { } cycle) return cycle;
            stack.RemoveAt(stack.Count - 1);
            return null;
        }
        foreach (var key in edges.Keys)
            if (Visit(key) is { } cycle) return cycle;
        return null;
    }

    public object Snapshot(Guid subjectId) => new
    {
        subjectId,
        state.Revision,
        console = new { pluginId = ConsoleId, parts = new[] { ConsolePart } },
        packages = packages.Found.Select(p =>
        {
            var i = state.Plugins.GetValueOrDefault(p.Id) ?? new();
            var code = loaded.GetValueOrDefault(p.Id);
            var conflict = packages.Conflict(p);
            var parts = p.Manifest.Parts.Select(part => new
            {
                part.Id,
                enabled = !i.Disabled.Contains(part.Id),
                effective = Active.Contains(p.Id + "/" + part.Id),
                fault = faults.GetValueOrDefault(p.Id + "/" + part.Id)
            }).ToArray();
            return new
            {
                p.RelativePath,
                p.GroupPath,
                p.Manifest,
                p.Digest,
                discovered = true,
                conflict,
                installed = i.InstalledDigest != null,
                i.InstalledDigest,
                i.InstalledVersion,
                trusted = Trusted(p, i) && !conflict,
                i.TrustedDigest,
                i.Grants,
                i.Enabled,
                bound = Links.Any(l => Ports[l.From].Plugin == p.Id || Ports[l.To].Plugin == p.Id),
                effective = parts.Any(part => part.effective),
                parts,
                fault = parts.FirstOrDefault(part => part.fault != null)?.fault,
                loadedDigest = code?.Failed == false ? code.Digest : null,
                loadedVersion = code?.Failed == false ? code.Version : null,
                pendingRestart = p.Manifest.Runtime == "dotnet-assembly" && i.InstalledDigest != null && (code?.Digest != p.Digest || code.Suspended)
            };
        }).ToArray(),
        bindings = Links,
        gaps = Gaps,
        compatibility = Candidates,
        detached = state.Detached,
        absent = state.Plugins.Where(pair => pair.Value.InstalledDigest != null && !packages.Found.Any(p => p.Id == pair.Key))
            .Select(pair => new
            {
                pluginId = pair.Key,
                discovered = false,
                installed = true,
                pair.Value.InstalledDigest,
                pair.Value.InstalledVersion,
                pair.Value.Enabled,
                trusted = false,
                effective = false,
                bound = false,
                fault = "missing"
            }).ToArray(),
        diagnostics = packages.Errors
    };
}
