using System.Text.Json.Nodes;
using Aar.Contracts;
using Microsoft.Extensions.DependencyInjection;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    void WritePeers(bool startup, bool input = true)
    {
        Write("a", Package("a", [Port("x", input ? "input" : "output", "X", startup)]));
        Write("b", Package("b", [Port("x", input ? "output" : "input", "X", startup)]));
        Write("c", Package("c", [Port("x", input ? "output" : "input", "X")]));
    }

    static void BlockedReplacement(JsonNode g)
    {
        Assert.DoesNotContain(g["bindings"]!.AsArray(), l => l!["to"]!.ToString() == "a/main/x");
        Assert.Contains(g["compatibility"]!.AsArray(), l => l!["from"]!.ToString() == "b/main/x" &&
            l["to"]!.ToString() == "a/main/x" && l["reason"]?.ToString() == "startup_cycle");
        foreach (var id in new[] { "a", "b" })
        {
            Assert.False(Flag(Node(g, id), "effective"));
            Assert.Contains(g["gaps"]!.AsArray(), gap => gap!["port"]!.ToString() == id + "/main/x"
                && gap["reason"]!.ToString() == "startup_cycle");
        }
    }

    [Theory]
    [InlineData("revoke")]
    [InlineData("disable")]
    [InlineData("uninstall")]
    [InlineData("mixed")]
    [InlineData("rescan")]
    [InlineData("legacy")]
    public async Task StartupCycleCannotBlockRevocationOrHideNewCycle(string mode)
    {
        WritePeers(true);
        Write("d", Package("d", [Port("y", "input", "Y", true)]));
        Write("e", Package("e", [Port("y", "output", "Y", true)]));
        const string writer = "sample.writer", target = writer + "/main/edit";
        Write("other", Package("other"));
        var destination = Directory.CreateDirectory(Path.Combine(Plugins, "writer"));
        foreach (var file in Directory.GetFiles(Path.Combine(AppContext.BaseDirectory, "samples", "Writer")))
            File.Copy(file, Path.Combine(destination.FullName, Path.GetFileName(file)));

        bool move = mode is "rescan" or "legacy";
        if (!move)
        {
            Directory.Delete(Path.Combine(Plugins, "c"), true);
            var file = Path.Combine(destination.FullName, "aar-plugin.json");
            var manifest = JsonNode.Parse(File.ReadAllText(file))!;
            manifest["parts"]![0]!["ports"]!.AsArray().Add(Port("x", "output", "X", min: 0));
            File.WriteAllText(file, manifest.ToJsonString());
        }
        Start();
        await Authenticate();
        var g = await Get(Graph);
        var ids = move ? new[] { "a", "b", "c", writer } : new[] { "a", "b", writer };
        await Apply(g, ids.Select(id => Enable(g, id)).ToArray());
        Start();
        await Authenticate();
        await SavePage(target, new { text = "initial" });
        if (move)
        {
            Directory.Move(Path.Combine(Plugins, "c"), Path.Combine(root, "away"));
            if (mode == "legacy") SeedPriorBindings(new Binding("b/main/x", "a/main/x"));
            await Post("/api/host/rescan", new { });
        }
        g = await Get(Graph);
        if (mode == "rescan") BlockedReplacement(g);
        if (mode == "legacy") Assert.Contains(g["bindings"]!.AsArray(), l => l!["from"]!.ToString() == "b/main/x");
        var revoke = new { kind = mode is "disable" or "uninstall" ? mode : "revoke", pluginId = writer };
        if (!move)
        {
            var connect = Edit(g, Wire(true, "b"));
            foreach (var route in new[] { Preview, Commit })
            {
                var failure = await Post(route, connect, 409);
                Assert.Equal("startup_cycle", failure["error"]!.ToString());
                Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
            }
        }
        await Post(Preview, Edit(g, revoke));
        var invalid = Edit(g, revoke, Enable(g, "d"), Enable(g, "e"));
        foreach (var url in new[] { Preview, Commit })
        {
            var error = await Post(url, invalid, 409);
            Assert.Equal("startup_cycle", error["error"]!.ToString());
            var cycle = error["cycle"]!.AsArray().Select(x => x!.ToString()).ToArray();
            Assert.Equal(cycle[0], cycle[^1]);
            Assert.Contains("d/main", cycle);
            Assert.Contains("e/main", cycle);
            Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
        }
        Assert.Equal("initial", (await Query(target))["values"]!["text"]!.ToString());
        g = mode == "mixed" ? await Apply(g, revoke, Enable(g, "other")) : await Apply(g, revoke);
        if (mode == "mixed") Assert.True(Flag(Node(g, "other"), "effective"));
        async Task Denied()
        {
            Assert.Empty((await Get("/api/ports/console"))["contributions"]!.AsArray());
            await SavePage(target, new { text = "forbidden" }, 403);
            await Query(target, 403);
            var current = await Get(Graph);
            Assert.False(Flag(Node(current, writer), "enabled"));
            Assert.Equal(mode == "disable", Flag(Node(current, writer), "trusted"));
            Assert.Equal(mode != "uninstall", Flag(Node(current, writer), "installed"));
            if (mode != "legacy") BlockedReplacement(current);
            Assert.Equal("startup_cycle", Node(current, "b")["fault"]!.ToString());
        }
        await Denied();
        await Post("/api/host/rescan", new { });
        Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
        Start();
        await Authenticate();
        await Denied();
        var restarted = await Get(Graph);
        foreach (var field in new[] { "revision", "bindings", "gaps", "compatibility", "retainedBindings" })
            Assert.True(JsonNode.DeepEquals(g[field], restarted[field]));
        await Apply(restarted, Enable(restarted, writer));
        Start();
        await Authenticate();
        Assert.Equal("initial", (await Query(target))["values"]!["text"]!.ToString());
    }

    // Older hosts persisted automatically selected cycles. Exercise recovery
    // through the same subject-scoped transaction used to store such snapshots.
    void SeedPriorBindings(params Binding[] links) =>
        factory!.Services.GetRequiredService<HostStore>().Plugins((_, state) =>
        {
            state.Bindings = [.. state.Bindings, .. links];
            return true;
        });

    [Fact]
    public async Task AllExistingStartupCyclesStayIsolatedWhenOneIsRepaired()
    {
        WritePeers(true);
        Write("d", Package("d", [Port("x", "input", "Y", true)]));
        Write("e", Package("e", [Port("x", "output", "Y", true)]));
        Write("f", Package("f", [Port("x", "output", "Y")]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        var ids = new[] { "a", "b", "c", "d", "e", "f" };
        await Apply(g, ids.Select(id => Enable(g, id)).ToArray());
        foreach (var id in new[] { "c", "f" })
            Directory.Move(Path.Combine(Plugins, id), Path.Combine(root, id));
        SeedPriorBindings(new Binding("b/main/x", "a/main/x"), new Binding("e/main/x", "d/main/x"));
        await Post("/api/host/rescan", new { });
        g = await Get(Graph);
        foreach (var id in new[] { "a", "b", "d", "e" })
        {
            Assert.Equal("startup_cycle", Node(g, id)["fault"]!.ToString());
            Assert.False(Flag(Node(g, id), "effective"));
        }
        g = await Apply(g, Wire(true, "b", "disconnect"));
        Assert.Null(Node(g, "a")["fault"]);
        Assert.Equal("startup_cycle", Node(g, "d")["fault"]!.ToString());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task ReturningStartupCycleRejectsTheWholeGroupAndKeepsManualIntent(bool manual)
    {
        var x = System.Text.Json.JsonSerializer.SerializeToNode(Port("x", "input", "X", true))!;
        x["autoConnect"] = !manual;
        Write("a", Package("a", [x, Port("y", "output", "Y")]));
        Write("b", Package("b", [Port("x", "output", "X"), Port("y", "input", "Y", true)]));
        Write("c", Package("c", [Port("y", "output", "Y")]));
        Start();
        await Authenticate();
        var g = await Get(Graph);
        g = await Apply(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"));
        if (manual) g = await Apply(g, Wire(true, "b"));
        Assert.Single(g["bindings"]!.AsArray());

        var path = Path.Combine(Plugins, "b");
        var away = Path.Combine(root, "away");
        Directory.Move(path, away);
        await Post("/api/host/rescan", new { });
        g = await Apply(await Get(Graph), new { kind = "disable", pluginId = "c" });
        Assert.Empty(g["bindings"]!.AsArray());
        Directory.Move(away, path);
        await Post("/api/host/rescan", new { });
        g = await Get(Graph);
        Assert.Empty(g["bindings"]!.AsArray());
        Assert.Equal(2, g["compatibility"]!.AsArray().Count(c => c!["reason"]?.ToString() == "startup_cycle"));
        Assert.Equal(4, g["gaps"]!.AsArray().Count(c => c!["reason"]?.ToString() == "startup_cycle"));
        Start();
        await Authenticate();
        Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
        if (!manual) return;

        var held = Assert.Single(g["retainedBindings"]!.AsArray())!;
        Assert.Equal("startup_cycle", held["reason"]!.ToString());
        Assert.False(Flag(held, "effective"));
        var retry = Edit(g, Wire(true, "b"));
        Assert.Equal("startup_cycle", (await Post(Commit, retry, 409))["error"]!.ToString());
        g = await Apply(g, Wire(true, "b", "disconnect"));
        Assert.Empty(g["retainedBindings"]!.AsArray());
        Assert.Equal("b/main/y", Assert.Single(g["bindings"]!.AsArray())!["to"]!.ToString());
    }

    [Fact]
    public async Task OptionalDisableKeepsPriorAutomaticEdgeAndRejectsOnlyTheNewCycleEdge()
    {
        Write("a", Package("a", [Port("x", "input", "X", true), Port("y", "output", "Y")]));
        Write("b", Package("b", [Port("x", "output", "X"), Port("y", "input", "Y", true)]));
        var package = JsonNode.Parse(Package("c", [Port("y", "output", "Y")]))!;
        package["parts"]![0]!["optional"] = true;
        Write("c", package.ToJsonString());
        Start();
        await Authenticate();
        var g = await Get(Graph);
        g = await Apply(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"));
        var prior = Assert.Single(g["bindings"]!.AsArray());
        g = await Apply(g, new { kind = "disable", pluginId = "c", part = "main" });
        Assert.True(JsonNode.DeepEquals(prior, Assert.Single(g["bindings"]!.AsArray())));
        Assert.Contains(g["compatibility"]!.AsArray(), l => l!["to"]!.ToString() == "b/main/y" &&
            l["reason"]?.ToString() == "startup_cycle");
        Start();
        await Authenticate();
        Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
    }

    [Fact]
    public async Task OptionalActivationCannotCloseStartupCycle()
    {
        Write("a", Package("a", [Port("x", "input", "X", true)]));
        var package = JsonNode.Parse(Package("b", [Port("x", "output", "X", true)]))!;
        package["parts"]![0]!["optional"] = true;
        Write("b", package.ToJsonString());
        Start();
        await Authenticate();
        var g = await Get(Graph);
        g = await Apply(g, Enable(g, "a"), Enable(g, "b"), new { kind = "disable", pluginId = "b", part = "main" });
        var change = Edit(g, new { kind = "enable", pluginId = "b", part = "main" });
        foreach (var url in new[] { Preview, Commit })
        {
            var error = await Post(url, change, 409);
            Assert.Equal("startup_cycle", error["error"]!.ToString());
            Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
        }
    }

    [Fact]
    public async Task ReleasingReservationDoesNotCreateAutomaticCycle()
    {
        WritePeers(true);
        Start();
        await Authenticate();
        var g = await Get(Graph);
        await Apply(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"), Wire(true, "c"));
        Directory.Move(Path.Combine(Plugins, "c"), Path.Combine(root, "away"));
        await Post("/api/host/rescan", new { });
        g = await Apply(await Get(Graph), Wire(true, "c", "disconnect"));
        Assert.Empty(g["retainedBindings"]!.AsArray());
        BlockedReplacement(g);
        Start();
        await Authenticate();
        Assert.True(JsonNode.DeepEquals(g, await Get(Graph)));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task RetainedConnectionCanBeReleasedFromFreshGraph(bool input)
    {
        WritePeers(false, input);
        Start();
        await Authenticate();
        var g = await Get(Graph);
        g = await Apply(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"));
        await Apply(g, Wire(input, "c"));
        Directory.Move(Path.Combine(Plugins, "c"), Path.Combine(root, "away"));
        Start();
        await Authenticate();

        g = await Get(Graph);
        Assert.Empty(g["bindings"]!.AsArray());
        Assert.False(Flag(Node(g, "a"), "effective"));
        Assert.Contains(g["compatibility"]!.AsArray(), item => item!["reason"]?.ToString() == "reserved");
        Assert.NotNull(g["retainedBindings"]);
        var retained = Assert.Single(g["retainedBindings"]!.AsArray())!;
        Assert.Equal("port_missing", retained["reason"]!.ToString());
        Assert.False(Flag(retained, "effective"));
        Assert.Equal("c/main/x", retained[input ? "from" : "to"]!.ToString());
        Assert.Equal("a/main/x", retained[input ? "to" : "from"]!.ToString());
        g = await Apply(g, new { kind = "disconnect", from = retained["from"], to = retained["to"] });
        Assert.Empty(g["retainedBindings"]!.AsArray());
        Assert.Equal("b", Peers(g, input));
        Start();
        await Authenticate();
        Assert.Equal("b", Peers(await Get(Graph), input));
    }
}
