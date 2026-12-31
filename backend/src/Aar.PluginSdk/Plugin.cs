using Aar.Contracts;
using System.Text.Json;

namespace Aar.PluginSdk;

public interface IPlugin
{
    IPluginPart? Create(string partId);
}
public interface IPluginPart;
public interface IQueryHandler : IPluginPart
{
    JsonElement? Query(string page, IPluginStateStore state);
}
public interface ICommandHandler : IPluginPart
{
    void Save(string page, JsonElement values, IPluginStateStore state, IEventPublisher events);
}
public interface IPluginStateStore
{
    JsonElement? Read(string key);
    void Write(string key, JsonElement value);
}
public record PluginEvent(Guid EventId, Guid CorrelationId, Guid? CausationId, int Depth, JsonElement Data);
public interface IEventPublisher
{
    void Publish(string output, JsonElement data);
}
public interface IEventSubscriber : IPluginPart
{
    void Receive(string input, PluginEvent message, IPluginStateStore state, IEventPublisher events);
}
public static class PageValidation
{
    public static bool Accepts(this SettingsPage page, JsonElement data)
    {
        if (data.ValueKind != JsonValueKind.Object) return false;
        var seen = new HashSet<string>();
        foreach (var item in data.EnumerateObject())
        {
            var field = page.Fields.FirstOrDefault(f => f.Key == item.Name);
            if (field == null || !seen.Add(item.Name)) return false;
            if (!(field.Type switch
            {
                "text" => item.Value.ValueKind == JsonValueKind.String && item.Value.GetString()!.Length <= field.MaxLength,
                "boolean" => item.Value.ValueKind is JsonValueKind.True or JsonValueKind.False,
                "integer" => item.Value.ValueKind == JsonValueKind.Number && item.Value.TryGetInt32(out _),
                _ => false
            })) return false;
        }
        return page.Fields.All(f => !f.Required || seen.Contains(f.Key));
    }
}
