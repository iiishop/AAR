using Aar.Contracts;

namespace Aar.Daemon;

internal sealed partial class PluginHost
{
    string Staging => Path.Combine(paths.Data, "staging");
    string Folder(Guid id) => Path.Combine(Staging, id.ToString("N"));

    void CheckStaging()
    {
        static bool Contains(string parent, string child)
        {
            var relative = Path.GetRelativePath(parent, child);
            return !Path.IsPathRooted(relative) && relative != ".." &&
                !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal);
        }
        if (Contains(paths.Plugins, Staging)) throw new HostError(503, "staging_inside_plugins");
        if (Contains(Staging, paths.Plugins)) throw new HostError(503, "plugins_inside_staging");
    }

    void CleanStaging()
    {
        if (!Directory.Exists(Staging)) return;
        try
        {
            CheckStaging();
            Packages.NoLink(Staging);
            foreach (var path in Directory.EnumerateDirectories(Staging))
                if (Guid.TryParseExact(Path.GetFileName(path), "N", out var id))
                    try { RemoveStage(id); }
                    catch (HostError e) { Console.Error.WriteLine($"Stage {id}: {e.Message}"); }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or HostError)
        {
            Console.Error.WriteLine("Staging cleanup failed. Check storage access and restart.");
        }
    }

    public Task<object> Stage(HttpRequest request) => StageUpload(request, create => create());

    internal async Task<object> StageUpload(HttpRequest request, Action<Action> beginStage)
    {
        CheckStaging();
        if (store.RequireHealthy().SafeMode) throw new HostError(503, "safe_mode");
        if (!request.HasFormContentType) throw new HostError(400, "multipart_required");
        Guid stageId = Guid.NewGuid();
        string folder = Folder(stageId);
        bool created = false;
        try
        {
            var form = await request.ReadFormAsync();
            Packages.Require(form.Files.Count is > 0 and <= 256 && form.Files.Sum(f => f.Length) <= Packages.Limit, "package_limit");
            beginStage(() =>
            {
                Directory.CreateDirectory(Staging);
                Packages.NoLink(Staging);
                Directory.CreateDirectory(folder);
                created = true;
            });
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in form.Files)
            {
                var name = file.FileName;
                Packages.CheckPath(name);
                Packages.Require(seen.Add(name), "duplicate_file");
                var path = Path.Combine(folder, name);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                await using var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write);
                await file.CopyToAsync(stream);
            }
            var package = Packages.Read(folder, "", out _);
            var target = package.Id;
            Packages.CheckPath(target);
            lock (gate)
            {
                Refresh();
                var conflict = packages.Found.Any(p => p.Id == target) || Path.Exists(Path.Combine(paths.Plugins, target));
                return new { stageId, package.Manifest, package.Digest, target, targetPath = Path.Combine(paths.Plugins, target), conflict };
            }
        }
        catch (Exception ex)
        {
            if (created) RemoveStage(stageId);
            if (ex is HostError or BadHttpRequestException) throw;
            throw new HostError(400, "invalid_upload");
        }
    }

    public object RemoveStage(Guid id)
    {
        lock (gate)
        {
            if (store.RequireHealthy().SafeMode) throw new HostError(503, "safe_mode");
            try
            {
                CheckStaging();
                if (Directory.Exists(Folder(id)))
                {
                    Packages.NoLink(Staging);
                    Packages.NoLink(Folder(id));
                    Directory.Delete(Folder(id), true);
                }
                return new { removed = true };
            }
            catch (IOException) { throw new HostError(503, "cleanup_failed"); }
            catch (UnauthorizedAccessException) { throw new HostError(503, "cleanup_failed"); }
        }
    }

    // Only a single, verified package can cross the filesystem boundary per edit.
    // A crash after rename leaves a discovered, untrusted folder. Never overwrite it.
    Packages InstallStage(PluginEdit edit, PluginAction action)
    {
        if (edit.Actions.Length != 1 || action.Kind is not ("install" or "activate"))
            throw new HostError(400, "single_install_required");
        CheckStaging();
        var folder = Folder(action.StageId!.Value);
        Package package;
        try
        {
            Packages.NoLink(Staging);
            package = Packages.Read(folder, "", out _);
        }
        catch (Exception) { throw new HostError(400, "invalid_stage"); }
        var key = package.Id;
        Packages.CheckPath(key);
        if (key != action.PluginId || package.Digest != action.Digest) throw new HostError(409, "stage_changed");
        var target = Path.Combine(paths.Plugins, key);
        if (Path.Exists(target) || packages.Found.Any(p => p.Id == key)) throw new HostError(409, "conflict");
        var found = new Packages();
        found.Found.AddRange(packages.Found);
        found.Errors.AddRange(packages.Errors);
        found.Found.Add(package with { RelativePath = key });
        found.Found.Sort((a, b) => string.CompareOrdinal(a.RelativePath, b.RelativePath));
        return found;
    }
}
