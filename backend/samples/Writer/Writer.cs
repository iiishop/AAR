using Aar.PluginSdk;
using System.Text.Json;

public sealed class Writer : IPlugin
{
    public IPluginPart? Create(string partId) => partId == "main" ? new Editor() : null;
    sealed class Editor : IQueryHandler, ICommandHandler
    {
        public JsonElement? Query(string page, IPluginStateStore state) => state.Read(page);
        public void Save(string page, JsonElement values, IPluginStateStore state, IEventPublisher events)
        {
            state.Write(page, values);
            events.Publish("changed", values);
        }
    }
}
