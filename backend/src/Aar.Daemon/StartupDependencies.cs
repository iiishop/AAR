using Aar.Contracts;

namespace Aar.Daemon;

// Components are computed on part identities. Keep port identities as well so
// adding a second cyclic binding between the same owners is still an edit.
internal sealed class StartupDependencies
{
    sealed record Edge(string Owner, string Peer, Binding Binding);
    readonly HashSet<Edge> edges = [];
    readonly ILookup<string, string> dependencies;

    public StartupDependencies(IEnumerable<Binding> links, Dictionary<string, Endpoint> ports)
    {
        foreach (var link in links)
        {
            var output = ports[link.From];
            var input = ports[link.To];
            if (output.Port.StartupDependency) edges.Add(new(output.Owner, input.Owner, link));
            if (input.Port.StartupDependency) edges.Add(new(input.Owner, output.Owner, link));
        }
        dependencies = edges.ToLookup(e => e.Owner, e => e.Peer);
    }

    public List<string> Order(HashSet<string> owners)
    {
        HashSet<string> visited = [];
        List<string> ordered = [];
        void Visit(string owner)
        {
            if (!owners.Contains(owner) || !visited.Add(owner)) return;
            foreach (var peer in dependencies[owner]) Visit(peer);
            ordered.Add(owner);
        }
        foreach (var owner in owners) Visit(owner);
        return ordered;
    }

    public HashSet<string> CyclicOwners(StartupDependencies? baseline)
    {
        // Kosaraju's second pass groups mutually reachable parts. An edge
        // inside a group lies on a cycle, including single-part self-loops.
        var owners = edges.SelectMany(e => new[] { e.Owner, e.Peer }).ToHashSet();
        var order = Order(owners);
        var reverse = edges.ToLookup(e => e.Peer, e => e.Owner);
        Dictionary<string, string> component = [];
        void Assign(string owner, string root)
        {
            if (!component.TryAdd(owner, root)) return;
            foreach (var predecessor in reverse[owner]) Assign(predecessor, root);
        }
        for (int i = order.Count - 1; i >= 0; i--) Assign(order[i], order[i]);

        HashSet<string> cyclic = [];
        foreach (var edge in edges)
        {
            if (component[edge.Owner] != component[edge.Peer]) continue;
            // Existing faults remain isolated. Every newly formed cycle must
            // contain at least one dependency absent from the pre-edit graph.
            if (baseline != null && !baseline.edges.Contains(edge))
                throw new CycleError(Witness(edge));
            cyclic.Add(edge.Owner);
        }
        return cyclic;
    }

    string[] Witness(Edge edge)
    {
        // Start with the offending dependency and find a return path to its owner.
        var visited = new HashSet<string>();
        var path = new List<string> { edge.Owner };
        bool Visit(string current)
        {
            if (!visited.Add(current)) return false;
            path.Add(current);
            if (current == edge.Owner || dependencies[current].Any(Visit)) return true;
            path.RemoveAt(path.Count - 1);
            return false;
        }
        Visit(edge.Peer);
        return path.ToArray();
    }
}
