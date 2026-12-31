using Aar.Contracts;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Aar.Daemon;

internal static class StrictJson
{
    internal static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };
}

internal sealed record Preinstall(string PluginId, string Digest, string[] Grants, bool Enabled = true)
{
    public string[] DisabledParts { get; init; } = [];
}

internal sealed record Navigation
{
    sealed record Defaults(string DefaultPanel, string[] PanelOrder);
    static readonly Defaults Embedded = ReadDefaults();

    static Defaults ReadDefaults()
    {
        using var stream = Distribution.EmbeddedConfig();
        using var document = JsonDocument.Parse(stream);
        return document.RootElement.GetProperty("navigation").Deserialize<Defaults>(StrictJson.Options)!;
    }

    public string DefaultPanel { get; init; } = Embedded.DefaultPanel;
    public string[] PanelOrder { get; init; } = Embedded.PanelOrder;
}

internal sealed record Distribution(int SchemaVersion, Preinstall[] Preinstalled)
{
    public Navigation Navigation { get; init; } = new();
    public Binding[] DefaultBindings { get; init; } = [];
    internal bool Invalid { get; private set; }

    internal static Stream EmbeddedConfig() =>
        typeof(Distribution).Assembly.GetManifestResourceStream("distribution.json")!;

    static Stream Open(HostPaths paths)
    {
        if (paths.DistributionPath == null) return EmbeddedConfig();
        var file = Path.GetFullPath(paths.DistributionPath);
        var plugins = Path.TrimEndingDirectorySeparator(Path.GetFullPath(paths.Plugins));
        // A linked plugin root or ancestor could alias an apparently external file.
        for (string? part = plugins; part != null; part = Path.GetDirectoryName(part))
        {
            try { Packages.NoLink(part); }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
        for (string? part = file; part != null; part = Path.GetDirectoryName(part))
        {
            Packages.Require(!part.Equals(plugins, StringComparison.OrdinalIgnoreCase));
            Packages.NoLink(part);
        }
        return File.OpenRead(file);
    }

    public static Distribution Load(HostPaths paths)
    {
        try
        {
            using var stream = Open(paths);
            var config = JsonSerializer.Deserialize<Distribution>(stream, StrictJson.Options)!;
            static bool Keys(string[] keys) => keys.All(Packages.Id) && keys.Distinct().Count() == keys.Length;
            static bool Port(string key) => key.Split('/') is { Length: 3 } parts && parts.All(Packages.Id);
            Packages.Require(config.SchemaVersion == 1 && Keys(config.Preinstalled.Select(p => p.PluginId).ToArray())
                && config.Preinstalled.All(p => p.PluginId != AssemblyGraph.ConsoleId &&
                    p.Digest.Length == 64 && p.Digest.All(char.IsAsciiHexDigit) && Keys(p.Grants) && Keys(p.DisabledParts))
                && config.DefaultBindings.All(b => Port(b.From) && Port(b.To))
                && config.DefaultBindings.Distinct().Count() == config.DefaultBindings.Length
                && Port(config.Navigation.DefaultPanel) && config.Navigation.PanelOrder.All(Port)
                && config.Navigation.PanelOrder.Distinct().Count() == config.Navigation.PanelOrder.Length);
            return config;
        }
        catch (Exception)
        {
            return new(1, []) { Invalid = true };
        }
    }

    public Preinstall? Match(Package p) => p.Manifest.Runtime != "declarative" ? null :
        Preinstalled.SingleOrDefault(entry => entry.PluginId == p.Id &&
            entry.Digest.Equals(p.Digest, StringComparison.OrdinalIgnoreCase));

    public void Bootstrap(Packages found, AssemblyState state)
    {
        if (state.Bootstrapped) return;
        state.Bootstrapped = true;
        if (Invalid) return;
        // Validate the entire proposal before publishing any installation or binding.
        var proposal = new AssemblyState { Manual = [.. DefaultBindings] };
        try
        {
            foreach (var p in found.Found)
            {
                if (found.Conflict(p) || Match(p) is not { } entry || state.Plugins.ContainsKey(p.Id)) continue;
                Packages.Require(!entry.Grants.Except(p.Manifest.Permissions).Any() &&
                    !entry.DisabledParts.Except(p.Manifest.Parts.Where(part => part.Optional).Select(part => part.Id)).Any());
                proposal.Plugins.Add(p.Id, new Installation
                {
                    InstalledDigest = p.Digest, InstalledVersion = p.Manifest.Version, TrustedDigest = p.Digest,
                    Grants = entry.Grants, Enabled = entry.Enabled, Disabled = [.. entry.DisabledParts]
                });
            }
            if (DefaultBindings.Length > 0)
                _ = new AssemblyGraph(found, proposal, [], [.. DefaultBindings]);
        }
        catch (Exception error) when (error is HostError or CycleError)
        {
            Invalid = true;
            return;
        }
        foreach (var (key, install) in proposal.Plugins) state.Plugins.Add(key, install);
        state.Manual.AddRange(proposal.Manual);
    }
}
