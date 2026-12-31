using Aar.Contracts;
using Semver;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Aar.Daemon;

internal record Package(string RelativePath, PluginManifest Manifest, string Digest)
{
    public string GroupPath => RelativePath.Contains('/') ? RelativePath[..RelativePath.LastIndexOf('/')] : "";
    public string Id => Manifest.PluginId;
}

internal sealed class Packages
{
    const string ManifestName = "aar-plugin.json";
    public const int Limit = 16 * 1024 * 1024;
    public List<Package> Found { get; } = [];
    public List<Diagnostic> Errors { get; } = [];
    public bool Conflict(Package p) => Found.Count(x => x.Id == p.Id) > 1;
    static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        PropertyNameCaseInsensitive = false,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true,
        AllowDuplicateProperties = false,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow
    };

    public static void Require(bool valid, string code = "invalid_manifest")
    {
        if (!valid) throw new HostError(400, code);
    }

    public static void CheckPath(string path)
    {
        var parts = path.Split('/');
        Require(path.Length <= 512 && parts.Length <= 32 && parts.All(p =>
            p.Length is > 0 and <= 128 && p.Trim() == p && !p.EndsWith('.') &&
            !p.Any(c => char.IsControl(c) || "\\:*?\"<>|".Contains(c)) &&
            !Reserved.Contains(p.Split('.')[0])), "unsafe_path");
    }

    static readonly HashSet<string> Reserved = new(["CON","PRN","AUX","NUL",
        .. Enumerable.Range(0,10).SelectMany(i=>new[]{"COM"+i,"LPT"+i})], StringComparer.OrdinalIgnoreCase);

    public static void NoLink(string path)
    {
        Require((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0, "unsafe_link");
    }

    public static Packages Scan(string root)
    {
        var result = new Packages();
        if (Directory.Exists(root)) Visit(root, "");
        result.Found.Sort((a, b) => string.CompareOrdinal(a.RelativePath, b.RelativePath));
        return result;

        void Visit(string path, string relative)
        {
            try
            {
                NoLink(path);
                if (relative != "")
                {
                    CheckPath(relative);
                    if (File.Exists(Path.Combine(path, ManifestName)))
                    {
                        result.Found.Add(Read(path, relative, out _));
                        return;
                    }
                }
                foreach (var child in Directory.EnumerateDirectories(path))
                    Visit(child, Path.GetRelativePath(root, child).Replace(Path.DirectorySeparatorChar, '/'));
            }
            catch (Exception e)
            {
                result.Errors.Add(new(e is HostError h ? h.Message : "invalid_package", relative, "rescan"));
            }
        }
    }

    // Hash framed names and contents. At startup load exactly the bytes that were hashed.
    public static Package Read(string root, string relative, out byte[]? assembly) => Read(root, relative, out assembly, out _);

    public static Package Read(string root, string relative, out byte[]? assembly,
        out IReadOnlyDictionary<string, byte[]> snapshot)
    {
        NoLink(root);
        var files = new SortedDictionary<string, byte[]>(StringComparer.Ordinal);
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        int remaining = Limit, entries = 0;
        Walk(root);
        void Walk(string folder)
        {
            foreach (var file in Directory.EnumerateFileSystemEntries(folder))
            {
                NoLink(file);
                var name = Path.GetRelativePath(root, file).Replace(Path.DirectorySeparatorChar, '/');
                CheckPath(name);
                Require(++entries <= 256 && names.Add(name), "package_limit");
                if (Directory.Exists(file)) { Walk(file); continue; }
                var length = new FileInfo(file).Length;
                Require(length <= remaining && (name != ManifestName || length <= 131072), "package_limit");
                remaining -= (int)length;
                var bytes = new byte[length];
                using var stream = File.OpenRead(file);
                stream.ReadExactly(bytes);
                Require(stream.ReadByte() == -1, "incomplete_package");
                files.Add(name, bytes);
            }
        }
        var manifest = JsonSerializer.Deserialize<PluginManifest>(files[ManifestName], Json)
            ?? throw new HostError(400, "invalid_manifest");
        snapshot = files;
        Validate(manifest, files);
        Require(manifest.Runtime != "declarative" || !files.Keys.Any(f => f.EndsWith(".dll", StringComparison.OrdinalIgnoreCase)),
            "unexpected_assembly");
        foreach (var file in manifest.Files ?? [])
        {
            CheckPath(file);
            Require(files.TryGetValue(file, out var content) && content.Length > 0, "incomplete_package");
        }
        assembly = null;
        if (manifest.Assembly is { } entry)
        {
            CheckPath(entry);
            Require(files.TryGetValue(entry, out assembly) && assembly.Length > 0, "incomplete_package");
        }
        return new(relative, manifest, Digest(files));
    }

    // Only explicitly embedded manifests can establish first-run trust.
    static readonly Dictionary<string, string> Bundled = new[] { "official.manager.canvas", "official.manager.status" }
        .ToDictionary(id => id, id =>
        {
            using var stream = typeof(Packages).Assembly.GetManifestResourceStream(id)!;
            var bytes = new byte[stream.Length];
            stream.ReadExactly(bytes);
            return Digest(new Dictionary<string, byte[]> { [ManifestName] = bytes });
        });

    public static bool Preinstalled(Package p) =>
        p.Manifest.Runtime == "declarative" && Bundled.GetValueOrDefault(p.Id) == p.Digest;

    static string Digest(IEnumerable<KeyValuePair<string, byte[]>> files)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        foreach (var (key, value) in files)
        {
            hash.AppendData(Encoding.UTF8.GetBytes(key));
            hash.AppendData([0]);
            hash.AppendData(SHA256.HashData(value));
        }
        return Convert.ToHexString(hash.GetHashAndReset());
    }

    static void Validate(PluginManifest m, IReadOnlyDictionary<string, byte[]> files)
    {
        static bool Id(string s) => !string.IsNullOrWhiteSpace(s) && s.Length <= 96 &&
            char.IsAsciiLetterOrDigit(s[0]) && s.All(c => char.IsAsciiLetterOrDigit(c) || "._-".Contains(c));
        CheckPath(m.PluginId);
        Require(Id(m.PluginId) && m.PluginId != "host.console" && !string.IsNullOrWhiteSpace(m.Name)
            && !string.IsNullOrWhiteSpace(m.Source) && m.Permissions.All(Id)
            && (m.Runtime == "declarative" && m.Assembly == null || m.Runtime == "dotnet-assembly" && m.Assembly != null)
            && m.Parts.Length is > 0 and <= 64 && m.Parts.DistinctBy(x => x.Id).Count() == m.Parts.Length
            && m.Parts.Sum(p => p.Ports.Length) <= 128);
        SemVersion.Parse(m.Version, SemVersionStyles.Strict);
        foreach (var part in m.Parts)
        {
            Require(Id(part.Id) && part.Ports.DistinctBy(p => p.Id).Count() == part.Ports.Length);
            foreach (var p in part.Ports)
            {
                Require(Id(p.Id) && Id(p.Contract) && Id(p.Scope) && m.Permissions.Contains(p.Permission)
                    && p.Direction is "input" or "output" && p.Interaction is "event" or "query" or "command" or "ui-contribution"
                    && p.Min >= 0 && (p.Max == null || p.Max >= p.Min && p.Max > 0)
                    && !string.IsNullOrWhiteSpace(p.Version));
                if (p.Direction == "input") SemVersionRange.ParseNpm(p.Version);
                else SemVersion.Parse(p.Version, SemVersionStyles.Strict);
                if (p.Contract == "Manager.UI.SettingsPage" && p.Direction == "output") Require(p.Page != null);
                if (p.Panel is { } panel)
                {
                    static bool Plain(string text, int max) => !string.IsNullOrWhiteSpace(text) && text.Length <= max &&
                        !text.Any(char.IsControl) && text.IndexOfAny(['<', '>', ':', '\\']) < 0 && !text.Contains("//");
                    Require(p.Contract == "Manager.UI.Panel" && p.Direction == "output" && p.Interaction == "ui-contribution"
                        && (panel.Ui == null ? panel.Renderer is "declarative" or "plugin-canvas" or "host-status"
                            : panel.Renderer == "plugin-ui")
                        && Plain(panel.Title, 96) && (panel.Description == null || Plain(panel.Description, 512))
                        && (panel.Sections == null || panel.Sections.Length <= 16 &&
                            panel.Sections.All(s => s != null && Plain(s.Title, 96) && Plain(s.Text, 2048))));
                }
                if (p.Bundle() is { } ui)
                {
                    Require(p.Direction == "output" && p.Interaction == "ui-contribution" &&
                        m.Permissions.Contains(PluginPermissions.ExecuteUi) && ui.Styles is null or { Length: <= 16 });
                    if (ui.Root != null) CheckPath(ui.Root);
                    void Asset(string path, bool style)
                    {
                        Require(!string.IsNullOrWhiteSpace(path));
                        CheckPath(path);
                        Require(style ? Path.GetExtension(path) == ".css" : Path.GetExtension(path) is ".js" or ".mjs");
                        Require(!UiAssets.Reserved(path));
                        var key = ui.Root == null ? path : ui.Root + "/" + path;
                        Require(files.TryGetValue(key, out var bytes) && bytes.Length > 0, "incomplete_package");
                    }
                    Asset(ui.Entry, false);
                    foreach (var style in ui.Styles ?? []) Asset(style, true);
                }
                if (p.Page is { } page)
                    Require(p.Contract == "Manager.UI.SettingsPage" && !string.IsNullOrWhiteSpace(page.Title)
                        && page.Fields.DistinctBy(f => f.Key).Count() == page.Fields.Length
                        && page.Fields.All(f => Id(f.Key) && !string.IsNullOrWhiteSpace(f.Label) &&
                            f.Type is "text" or "boolean" or "integer" && f.MaxLength is > 0 and <= 8192));
            }
        }
    }
}
