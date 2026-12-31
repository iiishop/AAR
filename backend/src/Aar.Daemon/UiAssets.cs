using System.Text.Json;

namespace Aar.Daemon;

internal static class UiAssets
{
    const string Host = "__aar_host__.html", Theme = "__aar_theme__.css", Bootstrap = "__aar_bootstrap__.js";
    public static bool Reserved(string path) => path is Host or Theme or Bootstrap;

    public static string? Mime(string path)
    {
        if (Reserved(path) || Path.GetFileName(path).Equals("aar-plugin.json", StringComparison.OrdinalIgnoreCase))
            return null;
        return Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".js" or ".mjs" => "text/javascript",
            ".css" => "text/css",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".jpg" => "image/jpeg",
            ".webp" => "image/webp",
            ".gif" => "image/gif",
            ".ico" => "image/x-icon",
            ".woff2" => "font/woff2",
            ".woff" => "font/woff",
            ".ttf" => "font/ttf",
            ".json" => "application/json",
            ".wasm" => "application/wasm",
            _ => null
        };
    }

    static string Url(string path) => "./" + string.Join("/", path.Split('/').Select(Uri.EscapeDataString));

    public static IResult Serve(HttpContext context, string token, UiLaunch launch, string path)
    {
        var request = context.Request;
        if (request.Host.Host.ToLowerInvariant() is not ("127.0.0.1" or "localhost" or "[::1]") ||
            request.Scheme is not ("http" or "https")) throw new HostError(403, "invalid_host");
        var source = $"{request.Scheme}://{request.Host.Host}" +
            (request.Host.Port is int port ? $":{port}" : "") + $"/api/plugin-ui/{token}/";
        var headers = context.Response.Headers;
        headers.XContentTypeOptions = "nosniff";
        headers.AccessControlAllowOrigin = "*";
        headers["Cross-Origin-Resource-Policy"] = "cross-origin";
        headers["Referrer-Policy"] = "no-referrer";
        // Keep even a directly navigated SVG in an opaque, scriptless document.
        headers.ContentSecurityPolicy = "sandbox; default-src 'none'; base-uri 'none'; form-action 'none'";
        switch (path)
        {
            case Host:
                headers.ContentSecurityPolicy = $"sandbox allow-scripts allow-forms; default-src 'none'; script-src {source}; " +
                    $"style-src 'unsafe-inline' {source}; img-src data: blob: {source}; font-src data: {source}; " +
                    $"connect-src {source}; base-uri 'none'; form-action 'none'; object-src 'none'; " +
                    "worker-src 'none'; frame-ancestors 'self'";
                var styles = string.Concat((launch.Bundle.Styles ?? []).Select(s =>
                    $"<link rel=\"stylesheet\" href=\"{Url(s)}\">"));
                return Results.Text($"""
                    <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
                    <meta name="viewport" content="width=device-width,initial-scale=1">
                    <link rel="stylesheet" href="./{Theme}">{styles}
                    <script type="module" src="./{Bootstrap}"></script></head>
                    <body><div id="root"></div></body></html>
                    """, "text/html");
            case Theme:
                return Results.Text(Css, "text/css");
            case Bootstrap:
                return Results.Text($"const launchId = {JsonSerializer.Serialize(launch.LaunchId)}, entry = " +
                    JsonSerializer.Serialize(Url(launch.Bundle.Entry)) + ";\n" + Script, "text/javascript");
            default:
                if (!launch.Files.TryGetValue(path, out var bytes)) throw new HostError(404, "asset_missing");
                return Results.Bytes(bytes, Mime(path));
        }
    }

    static readonly string Script = ReadScript();
    static string ReadScript()
    {
        using var stream = typeof(UiAssets).Assembly.GetManifestResourceStream("PluginUi.js")!;
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    const string Css = """
        :root {
          --indigo:#6366f1; --mist:#f1f5f9; --cloud:#fff; --ink:#1f2937; --muted:#64748b;
          --accent:#4f46d5; --mint:#10b981; --amber:#f59e0b; --blossom:#ec4899; --tint:#6366f11a;
          --card:0 12px 32px rgba(148,163,184,.25); --lift:0 24px 48px rgba(99,102,241,.2);
          font:14px/1.65 Inter,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif; color:var(--ink);
        }
        * {box-sizing:border-box}
        body {margin:0;display:flow-root}
        button,input,textarea,select {font:inherit;color:inherit}
        """;
}
