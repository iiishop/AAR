using Aar.Contracts;
using Aar.Daemon;
using System.Text.Json.Serialization;
using System.Net;

var builder = WebApplication.CreateBuilder(args);
var port = Program.ParsePort(builder.Configuration["AAR_PORT"]);
builder.WebHost.ConfigureKestrel(options =>
{
    options.Configure(new ConfigurationBuilder().Build());
    options.Listen(IPAddress.Loopback, port);
});
builder.Services.AddSingleton(sp => HostPaths.From(sp.GetRequiredService<IConfiguration>()));
builder.Services.AddSingleton<AdminSessions>();
builder.Services.AddSingleton<HostStore>();
builder.Services.AddSingleton<Management>();
builder.Services.AddSingleton<IPluginCatalogProvider, EmptyCatalog>();
builder.Services.AddSingleton<IHostPortDispatcher, UnboundDispatcher>();
builder.Services.Configure<RouteHandlerOptions>(o => o.ThrowOnBadRequest = true);
builder.Services.ConfigureHttpJsonOptions(o =>
{
    o.SerializerOptions.UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow;
    o.SerializerOptions.RespectRequiredConstructorParameters = true;
    o.SerializerOptions.RespectNullableAnnotations = true;
    o.SerializerOptions.AllowDuplicateProperties = false;
});

var app = builder.Build();
var sessions = app.Services.GetRequiredService<AdminSessions>();
var store = app.Services.GetRequiredService<HostStore>();
var host = app.Services.GetRequiredService<Management>();
host.Start();

app.UseRouting();
app.Use(async (context, next) =>
{
    try { await sessions.Protect(context, next); }
    catch (HostError error)
    {
        context.Response.StatusCode = error.Status;
        await context.Response.WriteAsJsonAsync(new { error = error.Message, error.Current });
    }
    catch (BadHttpRequestException error)
    {
        context.Response.StatusCode = error.StatusCode;
        await context.Response.WriteAsJsonAsync(new { error = "invalid_request" });
    }
});

app.MapPost("/api/auth/login", sessions.Login).WithMetadata(new AdminSessions.PublicRoute());
app.MapGet("/api/auth/session", AdminSessions.Current);
app.MapPost("/api/auth/logout", sessions.Logout);
app.MapGet("/api/host/status", () => host.Status());
app.MapPost("/api/host/rescan", () => host.Status(true));
app.MapGet("/api/host/config", () => store.Read().Config ?? throw new HostError(503, "config_unavailable"));
app.MapPost("/api/host/config", (Save save) =>
    store.Publish("save", save, current => current with { Credentials = save.Credentials }));
app.MapPost("/api/host/safe-mode", (Mode mode) =>
    store.Publish("mode", mode, current => current with { SafeMode = mode.Enabled }));
app.MapPost("/api/host/recovery/restore-last-good", (Change change) =>
    store.Publish("restore", change, current => current));
app.MapPost("/api/host/recovery/rebuild-storage", (Confirmation body) => host.Rebuild(body.Confirm));
app.MapGet("/api/host/panels", host.Panels);
app.MapPost("/api/host/panels/{panelId}/enable", (string panelId, Change change) => host.Toggle(panelId, true, change));
app.MapPost("/api/host/panels/{panelId}/disable", (string panelId, Change change) => host.Toggle(panelId, false, change));
app.MapGet("/api/ports/console", host.ConsolePorts);
app.MapPost("/api/ports/query", (PortRequest body, CancellationToken ct) => host.Dispatch(false, body, ct));
app.MapPost("/api/ports/command", (PortRequest body, CancellationToken ct) => host.Dispatch(true, body, ct));

var service = typeof(Program).Assembly.GetName();
var version = service.Version!.ToString();

app.MapGet("/api/health", () => new
{
    status = "ok",
    name = service.Name,
    version,
    utcTime = DateTime.UtcNow
}).WithMetadata(new AdminSessions.PublicRoute());


app.Run();

internal record Confirmation(bool Confirm);

public partial class Program
{
    public static int ParsePort(string? value)
    {
        if (value is null)
            return 5179;

        if (!int.TryParse(value, out var port) || port is < 1 or > 65535)
            throw new InvalidOperationException("AAR_PORT must be an integer between 1 and 65535.");

        return port;
    }
}
