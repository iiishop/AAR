// launchId and entry are serialized by UiAssets into this module.
function initialize(message) {
  const data = message.data
  if (message.source !== parent || parent === window || data?.type !== 'aar:init' ||
      data.launchId !== launchId || message.ports.length !== 1) return
  window.removeEventListener('message', initialize)
  const port = message.ports[0]
  const root = document.getElementById('root')
  let context = data.context
  let settings = context.settings
  let disposed = false
  let cleanup
  let sequence = 0
  const pending = new Map()
  const listeners = new Set()
  const send = value => { if (!disposed) port.postMessage(value) }
  const fail = error => send({ type: 'aar:error', message: String(error?.message ?? error).slice(0, 512) })
  window.addEventListener('error', event => {
    // The browser defers remaining ResizeObserver notifications to the next frame.
    if (!event.error && event.message === 'ResizeObserver loop completed with undelivered notifications.') return
    fail(event.error ?? event.message)
  })
  window.addEventListener('unhandledrejection', event => fail(event.reason))
  window.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      send({ type: 'aar:shortcut', key: 'save' })
    }
  }, true)
  function rpc(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (disposed) throw new Error('disposed')
      const id = String(++sequence)
      send({ type: 'aar:rpc', id, method, params })
      pending.set(id, { resolve, reject })
    })
  }
  const host = {
    get context() { return context },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    ports: {
      query: params => rpc('ports.query', params),
      command: params => rpc('ports.command', params),
    },
    settings: {
      get state() { return settings },
      setField: (key, value) => rpc('settings.setField', { key, value }),
      setValues: values => rpc('settings.setValues', { values }),
      resolveConflict: (key, choice) => rpc('settings.resolveConflict', { key, choice }),
      resetDraft: () => rpc('settings.resetDraft'),
      reload: () => rpc('settings.reload'),
      save: () => rpc('settings.save'),
    },
    panel: {
      draft: data.draft,
      setImpacted: ids => send({ type: 'aar:impact', ids }),
      setDirty: (dirty, draft) => send({ type: 'aar:dirty', dirty: dirty === true, draft }),
    },
    plugins: {
      stageReview: (files, targetPort) => rpc('plugins.stageReview', { files, targetPort }),
    },
    navigation: {
      openContribution: id => rpc('navigation.openContribution', { id }),
      openRecovery: () => rpc('navigation.openRecovery'),
      reviewPlugin: pluginId => rpc('navigation.reviewPlugin', { pluginId }),
      inspectPlugin: () => rpc('navigation.inspectPlugin'),
      requestFocusRecovery: () => rpc('navigation.requestFocusRecovery'),
    },
  }
  const observer = new ResizeObserver(() =>
    send({ type: 'aar:resize', height: Math.ceil(document.body.getBoundingClientRect().height) }))
  observer.observe(document.body)
  port.onmessage = ({ data }) => {
    if (data?.type === 'aar:rpcResult') {
      const request = pending.get(data.id)
      if (!request) return
      pending.delete(data.id)
      if (data.ok) request.resolve(data.result)
      else request.reject(data.details ? Object.assign(new Error(data.error), { details: data.details }) : data.error)
    } else if (data?.type === 'aar:event') {
      const event = data.event
      if (event.type === 'settings-state') settings = event.state
      if (event.type === 'context-update') context = event.context
      if (event.type === 'dispose') {
        disposed = true
        observer.disconnect()
        port.close()
        for (const request of pending.values()) request.reject(new Error('disposed'))
        pending.clear()
        cleanup?.()
      }
      for (const listener of listeners) listener(event)
    }
  }
  import(entry).then(async module => {
    if (disposed) return
    const result = await module.mount(root, host)
    if (typeof result === 'function') cleanup = result
    if (disposed) cleanup?.()
    else send({ type: 'aar:mounted' })
  }).catch(fail)
}
window.addEventListener('message', initialize)
parent.postMessage({ type: 'aar:ready', launchId }, '*')
