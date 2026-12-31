using System.Security.Cryptography;
using System.Text;

namespace Aar.Daemon;

internal record HostPaths(string Data, string Plugins, string? DistributionPath = null)
{
    public string Database => Path.Combine(Data, "host.db");

    public static HostPaths From(IConfiguration settings) => new(
        Path.GetFullPath(settings["AAR_DATA_DIR"] ?? Path.Combine(AppContext.BaseDirectory, "data")),
        Path.GetFullPath(settings["AAR_PLUGINS_DIR"] ?? Path.Combine(AppContext.BaseDirectory, "plugins")),
        settings["AAR_DISTRIBUTION_CONFIG"]);
}

internal sealed class AdminSessions
{
    const string Cookie = "aar.session";
    const UnixFileMode Private = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    readonly Dictionary<string, Session> sessions = new();
    readonly byte[]? secret;
    internal record Session(string CsrfToken, DateTimeOffset ExpiresAt)
    {
        internal volatile bool Revoked;
        internal bool Alive => !Revoked && ExpiresAt > DateTimeOffset.UtcNow;
    }
    internal record LoginRequest(string Token);

    public AdminSessions(IConfiguration settings, HostPaths paths, ILogger<AdminSessions> logger)
    {
        try
        {
            var token = settings["AAR_ADMIN_TOKEN"];
            if (string.IsNullOrWhiteSpace(token))
            {
                Directory.CreateDirectory(paths.Data);
                var path = Path.Combine(paths.Data, "admin.token");
                if (!File.Exists(path))
                {
                    var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
                    if (!OperatingSystem.IsWindows()) options.UnixCreateMode = Private;
                    using var file = new FileStream(path, options);
                    file.Write(Encoding.UTF8.GetBytes(RandomToken()));
                    file.Flush(true);
                }
                if (!OperatingSystem.IsWindows() && File.GetUnixFileMode(path) != Private)
                    File.SetUnixFileMode(path, Private);
                token = File.ReadAllText(path).Trim();
                if (token.Length == 0) throw new IOException();
            }
            secret = Digest(token);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            logger.LogError("Cannot provision admin.token at {Directory}. Set AAR_ADMIN_TOKEN and restart.", paths.Data);
        }
    }

    static string RandomToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    static byte[] Digest(string token) => SHA256.HashData(Encoding.UTF8.GetBytes(token));

    static bool LocalOrigin(HttpRequest request) =>
        Uri.TryCreate(request.Headers.Origin.ToString(), UriKind.Absolute, out var origin)
        && origin.Scheme is "http" or "https"
        && origin.Host is "localhost" or "127.0.0.1" or "[::1]"
        && origin.UserInfo == "" && origin.PathAndQuery == "/" && origin.Fragment == "";

    public async Task Protect(HttpContext context, RequestDelegate next)
    {
        var request = context.Request;
        context.Response.Headers.CacheControl = "no-store";
        if (context.GetEndpoint()?.Metadata.GetMetadata<PublicRoute>() is null)
        {
            Session? session;
            lock (sessions)
                sessions.TryGetValue(request.Cookies[Cookie] ?? "", out session);
            if (session is null || session.ExpiresAt <= DateTimeOffset.UtcNow)
                throw new HostError(401, "unauthorized");
            context.Items[Cookie] = session;
            if (!HttpMethods.IsGet(request.Method) &&
                (!LocalOrigin(request) || request.Headers["X-Aar-Csrf"].ToString() != session.CsrfToken))
                throw new HostError(403, "csrf_invalid");
        }
        await next(context);
    }

    public Session Login(LoginRequest body, HttpContext context)
    {
        if (!LocalOrigin(context.Request)) throw new HostError(403, "csrf_invalid");
        if (secret is null || string.IsNullOrEmpty(body.Token) ||
            !CryptographicOperations.FixedTimeEquals(secret, Digest(body.Token)))
            throw new HostError(401, "unauthorized");

        var id = RandomToken();
        var session = new Session(RandomToken(), DateTimeOffset.UtcNow.AddHours(8));
        lock (sessions)
        {
            foreach (var expired in sessions.Where(p => p.Value.ExpiresAt <= DateTimeOffset.UtcNow).ToArray())
                sessions.Remove(expired.Key);
            if (sessions.Remove(context.Request.Cookies[Cookie] ?? "", out var old)) old.Revoked = true;
            sessions.Add(id, session);
        }
        context.Response.Cookies.Append(Cookie, id, new CookieOptions
        {
            HttpOnly = true, SameSite = SameSiteMode.Strict, Path = "/api", Expires = session.ExpiresAt
        });
        return session;
    }

    public static Session Current(HttpContext context) => (Session)context.Items[Cookie]!;

    public object Logout(HttpContext context)
    {
        lock (sessions)
        {
            sessions.Remove(context.Request.Cookies[Cookie]!);
            Current(context).Revoked = true;
        }
        context.Response.Cookies.Delete(Cookie, new CookieOptions { Path = "/api" });
        return new { authenticated = false };
    }

    internal sealed class PublicRoute;
}
