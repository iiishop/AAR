using System.Text.Json;
using System.Text.Json.Serialization;

namespace Aar.Contracts;

public record CredentialReference(string Key, string Provider, string ReferenceId, string Label);
public record HostConfiguration(long Revision, long? LastKnownGoodRevision, bool SafeMode,
    CredentialReference[] Credentials, Dictionary<string, bool> PanelOverrides);
public record Diagnostic(string Code, string Message, string? Recovery = null);
public record HostStatus(Guid? SubjectId, bool Ready, string? Error, string DatabasePath,
    string PluginsPath, bool PluginsDirectoryExists, HostConfiguration? Config,
    Diagnostic[] Diagnostics, string[] RecoveryActions);

public record ConsolePort(string Contract, string Direction, int Min = 0, int? Max = null);
public record Contribution(string Id, string Contract, string Label, string? Fault = null,
    string? Renderer = null, string? PluginId = null, PanelDescriptor? Panel = null, SettingsPage? Page = null);
public record Panel(string PanelId, string Label, bool Enabled, bool Active, string? Fault,
    string? PluginId = null, string? Renderer = null, string? Reason = null);
public record Catalog(Contribution[] Contributions, Diagnostic[] Diagnostics, Panel[]? Recoverable = null);

// Only trusted, bound contributions. Include failed panels with a sanitized fault for host recovery.
public interface IPluginCatalogProvider
{
    Catalog Scan(string absolutePath);
}

public record PortRequest(string Target, string Operation, JsonElement? Payload = null,
    Guid? ExpectedSubjectId = null, long? ExpectedRevision = null, Guid? ChangeId = null,
    // Preserve persisted request fingerprints for clients predating settings revisions.
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? ExpectedSettingsRevision = null);
public record UiLaunchRequest(string Target);
public record UiCallRequest(string LaunchToken, string Contract, string Operation, string? TargetPort = null,
    JsonElement? Payload = null, Guid? ExpectedSubjectId = null, long? ExpectedRevision = null,
    long? ExpectedSettingsRevision = null, Guid? ChangeId = null);
public record PortResponse(int Status, object Body);

public interface IHostPortDispatcher
{
    // Implementations must revalidate binding and permissions at dispatch.
    Task<PortResponse> DispatchAsync(string contract, PortRequest request, CancellationToken cancellation);
}
