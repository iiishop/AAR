namespace Aar.Contracts;

public record PluginManifest(string PluginId, string Name, string Version, string Source,
    string Runtime, string[] Permissions, PluginPart[] Parts, string[]? Files = null, string? Assembly = null);
public record PluginPart(string Id, PluginPort[] Ports, bool Optional = false);
public record PluginPort(string Id, string Direction, string Contract, string Version,
    string Interaction, string Scope, string Permission, int Min = 0, int? Max = null,
    bool StartupDependency = false, bool AutoConnect = true, SettingsPage? Page = null,
    PanelDescriptor? Panel = null);
public record PanelDescriptor(string Title, string Renderer = "declarative", string? Description = null,
    PanelSection[]? Sections = null, UiBundle? Ui = null, int? Order = null, string? Layout = null);
public record PanelSection(string Title, string Text);
public record SettingsPage(string Title, Setting[] Fields, UiBundle? Ui = null);
public record UiBundle(string Entry, string[]? Styles = null, string? Root = null);
public static class PluginPermissions
{
    public const string ExecuteUi = "ui.execute";
}
public record Setting(string Key, string Label, string Type, bool Required = true, int MaxLength = 256);
public record Binding(string From, string To);
public record PluginAction(string Kind, string? PluginId = null, string? Digest = null,
    string[]? Grants = null, string? Part = null, string? From = null, string? To = null, Guid? StageId = null);
public record PluginEdit(Guid ExpectedSubjectId, long ExpectedRevision, Guid ChangeId, PluginAction[] Actions);
