using System.Text.Json.Nodes;

namespace Aar.Daemon.Tests;

public partial class PluginTests
{
    void WritePeers(bool startup, bool input = true)
    {
        Write("a", Package("a", [Port("x", input ? "input" : "output", "X", startup)]));
        Write("b", Package("b", [Port("x", input ? "output" : "input", "X", startup)]));
        Write("c", Package("c", [Port("x", input ? "output" : "input", "X")]));
    }

    [Fact]
    public async Task ExistingStartupCycleCannotBlockRevocationOrHideNewCycle()
    {
        WritePeers(true);
        Write("d", Package("d", [Port("y", "input", "Y", true)]));
        Write("e", Package("e", [Port("y", "output", "Y", true)]));
        const string writer = "sample.writer", target = writer + "/main/edit";
        var destination = Directory.CreateDirectory(Path.Combine(Plugins, "writer"));
        foreach (var file in Directory.GetFiles(Path.Combine(AppContext.BaseDirectory, "samples", "Writer")))
            File.Copy(file, Path.Combine(destination.FullName, Path.GetFileName(file)));

        Start();
        await Authenticate();
        var g = await Get(Graph);
        await Apply(g, Enable(g, "a"), Enable(g, "b"), Enable(g, "c"), Enable(g, writer));
        Start();
        await Authenticate();
        await SavePage(target, new { text = "initial" });
        Directory.Move(Path.Combine(Plugins, "c"), Path.Combine(root, "away"));
        await Post("/api/host/rescan", new { });
        g = await Get(Graph);
        Assert.Equal("startup_cycle", Node(g, "a")["fault"]!.ToString());
        Assert.False(Flag(Node(g, "b"), "effective"));

        var revoke = new { kind = "revoke", pluginId = writer };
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
        await Apply(g, revoke);
        async Task Denied()
        {
            Assert.Empty((await Get("/api/ports/console"))["contributions"]!.AsArray());
            await SavePage(target, new { text = "forbidden" }, 403);
            await Query(target, 403);
            var current = await Get(Graph);
            Assert.False(Flag(Node(current, writer), "trusted"));
            Assert.Equal("startup_cycle", Node(current, "b")["fault"]!.ToString());
        }
        await Denied();
        Start();
        await Authenticate();
        await Denied();
        g = await Get(Graph);
        await Apply(g, Enable(g, writer));
        Start();
        await Authenticate();
        Assert.Equal("initial", (await Query(target))["values"]!["text"]!.ToString());
    }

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
