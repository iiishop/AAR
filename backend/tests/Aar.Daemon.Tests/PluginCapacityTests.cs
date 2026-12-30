using Aar.Contracts;
using System.Text.Json.Nodes;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    void CapacityPackages(int capacity, bool input, bool auto = false)
    {
        foreach (var id in new[] { "a", "b", "c", "d" })
        {
            var direction = (id == "a") == input ? "input" : "output";
            var port = System.Text.Json.JsonSerializer.SerializeToNode(Port("x", direction, "X"))!;
            port["max"] = id == "a" ? capacity : 1;
            port["autoConnect"] = auto;
            Write(id, Package(id, [port]));
        }
    }

    static object Wire(bool input, string peer, string kind = "connect") => new
    {
        kind,
        from = (input ? peer : "a") + "/main/x",
        to = (input ? "a" : peer) + "/main/x"
    };

    static string Peers(JsonNode graph, bool input) => string.Concat(graph["bindings"]!.AsArray()
        .Select(link => link![input ? "from" : "to"]!.ToString().Split('/')[0]).Order());

    async Task<JsonNode> Apply(JsonNode g, params object[] actions)
    {
        var change = Edit(g, actions);
        var preview = await Post(Preview, change);
        Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
        var result = await Post(Commit, change);
        Assert.True(JsonNode.DeepEquals(preview, result));
        Assert.True(JsonNode.DeepEquals(result, await Post(Commit, change)));
        Assert.True(JsonNode.DeepEquals(result, await Get(Graph)));
        return result;
    }

    async Task<JsonNode> ActivatePeers()
    {
        Start();
        await Authenticate();
        var g = await Get(Graph);
        return await Apply(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"), Enable(g, "d"));
    }

    [Theory]
    [InlineData(1, true, true)]
    [InlineData(1, true, false)]
    [InlineData(1, false, true)]
    [InlineData(1, false, false)]
    [InlineData(2, true, true)]
    [InlineData(2, true, false)]
    [InlineData(2, false, true)]
    [InlineData(2, false, false)]
    [InlineData(3, true, true)]
    [InlineData(3, true, false)]
    [InlineData(3, false, true)]
    [InlineData(3, false, false)]
    public async Task CapacityRecoveryKeepsCommittedPeers(int max, bool input, bool move)
    {
        CapacityPackages(max, input);
        var g = await ActivatePeers();
        g = max == 1 ? await Apply(g, Wire(input, "b")) : await Apply(g, Wire(input, "b"), Wire(input, "d"));
        if (max < 3) await Post(Commit, Edit(g, Wire(input, "c")), 409);

        async Task<JsonNode> SetAvailable(bool available)
        {
            if (!move) return await Apply(g, new { kind = available ? "enable" : "disable", pluginId = "b" });
            var path = Path.Combine(Plugins, "b");
            var away = Path.Combine(root, "away");
            Directory.Move(available ? away : path, available ? path : away);
            await Post("/api/host/rescan", new { });
            return await Get(Graph);
        }

        g = await SetAvailable(false);
        g = await Apply(g, Wire(input, "c"));
        Assert.Equal(max == 1 ? "c" : "cd", Peers(g, input));
        g = await SetAvailable(true);
        var expected = max switch { 1 => "c", 2 => "cd", _ => "bcd" };
        Assert.Equal(expected, Peers(g, input));
        Start();
        await Authenticate();
        g = await Get(Graph);
        Assert.Equal(expected, Peers(g, input));
        if (max == 3) return;

        Assert.Contains(g["compatibility"]!.AsArray(), candidate =>
            candidate![input ? "from" : "to"]!.ToString() == "b/main/x" && candidate["reason"]?.ToString() == "capacity");
        g = await Apply(g, Wire(input, "c", "disconnect"));
        Assert.Equal(max == 1 ? "" : "d", Peers(g, input));
        g = await Apply(g, Wire(input, "b"));
        Assert.Equal(max == 1 ? "b" : "bd", Peers(g, input));
    }

    [Theory]
    [InlineData(true, "b")]
    [InlineData(true, "d")]
    [InlineData(false, "b")]
    [InlineData(false, "d")]
    public async Task CapacityCompetitionRequiresExplicitChoice(bool input, string choice)
    {
        CapacityPackages(2, input);
        var g = await ActivatePeers();
        g = await Apply(g, Wire(input, "b"), Wire(input, "d"));
        g = await Apply(g, new { kind = "disable", pluginId = "b" }, new { kind = "disable", pluginId = "d" });
        g = await Apply(g, Wire(input, "c"));
        g = await Apply(g, new { kind = "enable", pluginId = "b" }, new { kind = "enable", pluginId = "d" });
        Assert.Equal("c", Peers(g, input));
        Start();
        await Authenticate();
        g = await Get(Graph);
        Assert.Equal("c", Peers(g, input));
        g = await Apply(g, Wire(input, choice));
        Assert.Equal(choice == "b" ? "bc" : "cd", Peers(g, input));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CapacityReservationBlocksSilentSwitchUntilReleased(bool input)
    {
        CapacityPackages(2, input, auto: true);
        var g = await ActivatePeers();
        g = await Apply(g, Wire(input, "b"), Wire(input, "d"));
        g = await Apply(g, new { kind = "disable", pluginId = "b" });
        Assert.Equal("d", Peers(g, input));
        g = await Apply(g, Wire(input, "b", "disconnect"));
        Assert.Equal("cd", Peers(g, input));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task CapacityExplicitRequestPrecedesRecoveryInSameEdit(bool input)
    {
        CapacityPackages(2, input);
        var g = await ActivatePeers();
        g = await Apply(g, Wire(input, "b"), Wire(input, "d"));
        g = await Apply(g, new { kind = "disable", pluginId = "b" });
        g = await Apply(g, new { kind = "enable", pluginId = "b" }, Wire(input, "c"));
        Assert.Equal("cd", Peers(g, input));
        g = await Apply(g, Wire(input, "c", "disconnect"));
        Assert.Equal("d", Peers(g, input));
    }

    [Fact]
    public void CapacityPlanningDoesNotPublishBindingsOrRemoveDormantChoices()
    {
        CapacityPackages(1, true);
        var found = Packages.Scan(Plugins);
        Binding missing = new("missing/main/x", "a/main/x");
        Binding candidate = new("b/main/x", "a/main/x");
        var state = new AssemblyState { Manual = [missing, candidate], Bindings = [missing] };
        foreach (var p in found.Found)
            state.Plugins[p.Id] = new() { InstalledDigest = p.Digest, TrustedDigest = p.Digest, Enabled = true, Grants = ["use"] };
        var plan = new AssemblyGraph(found, state, new(), [], false, planning: true);
        Assert.Equal(candidate, Assert.Single(plan.Links));
        Assert.Equal(new[] { missing, candidate }, state.Manual);
        Assert.Equal(missing, Assert.Single(state.Bindings));
    }
}
