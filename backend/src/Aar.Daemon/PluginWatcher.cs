namespace Aar.Daemon;

internal sealed class PluginWatcher(HostPaths paths, Management management) : BackgroundService
{
    long dirty;
    void Changed(object sender, EventArgs args) => Interlocked.Exchange(ref dirty, Environment.TickCount64);
    protected override async Task ExecuteAsync(CancellationToken cancellation)
    {
        FileSystemWatcher? watcher = null;
        try
        {
            using var timer = new PeriodicTimer(TimeSpan.FromMilliseconds(150));
            int ticks = 0;
            while (await timer.WaitForNextTickAsync(cancellation))
            {
                bool exists = Directory.Exists(paths.Plugins);
                if (exists && watcher == null)
                {
                    try
                    {
                        Packages.NoLink(paths.Plugins);
                        watcher = new(paths.Plugins) { IncludeSubdirectories = true };
                        watcher.Created += Changed;
                        watcher.Deleted += Changed;
                        watcher.Renamed += Changed;
                        watcher.Changed += Changed;
                        watcher.Error += Changed;
                        watcher.EnableRaisingEvents = true;
                    }
                    catch (Exception) { watcher?.Dispose(); watcher = null; }
                    management.Refresh();
                }
                else if (!exists && watcher != null)
                {
                    watcher.Dispose();
                    watcher = null;
                    management.Refresh();
                }
                // Reconcile lost notifications, including replacement of the watched directory.
                var last = Interlocked.Read(ref dirty);
                if (++ticks >= 100 || last != 0 && Environment.TickCount64 - last >= 150)
                {
                    ticks = 0;
                    Interlocked.CompareExchange(ref dirty, 0, last);
                    management.Refresh();
                }
            }
        }
        finally { watcher?.Dispose(); }
    }
}
