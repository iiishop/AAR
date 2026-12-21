using System.Net;

var builder = WebApplication.CreateBuilder(args);
var port = Program.ParsePort(builder.Configuration["AAR_PORT"]);
builder.WebHost.ConfigureKestrel(options => options.Listen(IPAddress.Loopback, port));

var app = builder.Build();
var service = typeof(Program).Assembly.GetName();
var version = service.Version!.ToString();

app.MapGet("/api/health", () => new
{
    status = "ok",
    name = service.Name,
    version,
    utcTime = DateTime.UtcNow
});

app.Run();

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
