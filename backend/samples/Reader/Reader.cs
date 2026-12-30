using Aar.PluginSdk;
using System.Text.Json;

public sealed class Reader : IPlugin
{
    public IPluginPart? Create(string partId) => new Inbox();
    sealed class Inbox : IQueryHandler, ICommandHandler, IEventSubscriber
    {
        public JsonElement? Query(string page, IPluginStateStore state) => state.Read(page);
        public void Save(string page, JsonElement values, IPluginStateStore state, IEventPublisher events) => state.Write(page, values);
        public void Receive(string input, PluginEvent message, IPluginStateStore state, IEventPublisher events)
            => state.Write("view", message.Data);
    }
}
