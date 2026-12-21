using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Aar.Daemon.Tests;

public class HealthTests
{
    [Fact]
    public async Task GetHealthReturnsCurrentUtcTimeAndServiceIdentity()
    {
        await using var factory = new WebApplicationFactory<Program>();
        using var client = factory.CreateClient(new() { AllowAutoRedirect = false });

        var start = DateTime.UtcNow;
        using var response = await client.GetAsync("/api/health");

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("ok", body.GetProperty("status").GetString());
        Assert.Equal("Aar.Daemon", body.GetProperty("name").GetString());
        Assert.Equal(typeof(Program).Assembly.GetName().Version!.ToString(),
            body.GetProperty("version").GetString());
        var timestamp = body.GetProperty("utcTime").GetDateTime();
        Assert.Equal(DateTimeKind.Utc, timestamp.Kind);
        Assert.InRange(timestamp, start, DateTime.UtcNow);
    }
}
