import { useRef, useState } from 'react'
import { portDisplay, purpose } from './capabilities'
import { edit, type Graph, type Link, type Package, type Port } from './graph'
import type { Host } from './useHost'

// Only offer explicitly detached host inputs on this panel's own part.
// The host graph, not the panel, determines compatibility and grants.
export function disconnected(graph: Graph, pkg: Package, panelId: string) {
  if (!pkg.trusted || !pkg.enabled || pkg.conflict) return []
  const [id, part] = panelId.split('/')
  if (id !== pkg.manifest.pluginId) return []
  const ports = pkg.manifest.parts.find((p) => p.id === part)?.ports ?? []
  return graph.compatibility.flatMap(({ from, to, reason }) => {
    if (reason !== 'detached' || !from.startsWith(graph.console.pluginId + '/')) return []
    const port = ports.find((p) => p.direction === 'input' && to === [id, part, p.id].join('/'))
    if (!port || !pkg.grants.includes(port.permission)) return []
    return [{ from, to, port }]
  })
}

export function Reconnect({
  host,
  graph,
  target,
  link,
}: {
  host: Host
  graph: Graph
  target: string
  link: Link & { port: Port }
}) {
  const { from, to, port } = link
  const [confirming, confirm] = useState(false)
  const [error, setError] = useState('')
  const restoreFocus = useRef(false)
  const locked = useRef(false)
  const disabled = host.busy || host.stale
  const label = portDisplay(port.contract).short
  async function apply() {
    if (disabled || locked.current) return
    locked.current = true
    setError('')
    const body = { ...edit(graph), actions: [{ kind: 'connect', from, to }] }
    const signal = new AbortController().signal
    try {
      await host.call('plugins/commit', signal, body, true)
      const next = await host.run()
      if (!next?.graph?.bindings.some((l) => l.from === from && l.to === to))
        setError('连接结果待核对，请刷新状态。')
    } catch {
      setError('未确认连接，请刷新状态并核对授权。')
    } finally {
      locked.current = false
      confirm(false)
    }
  }
  return (
    <div className={confirming ? 'reconnect' : undefined}>
      {confirming ? (
        <div role="group" aria-label={label + ' · ' + target}>
          <b>宿主 → {target}</b> · {label}
          <div>{purpose(port)}</div>
          <div className="actions">
            <details className="portDetails">
              <summary>端口路径</summary>
              <code>
                {from} → {to}
              </code>
            </details>
            <button
              autoFocus
              disabled={host.busy}
              onClick={() => {
                restoreFocus.current = true
                confirm(false)
              }}
            >
              取消
            </button>
            <button disabled={disabled} className="primary" onClick={apply}>
              确认重连
            </button>
          </div>
        </div>
      ) : (
        <button
          ref={(button) => {
            if (button && restoreFocus.current) {
              restoreFocus.current = false
              button.focus()
            }
          }}
          disabled={disabled}
          onClick={() => confirm(true)}
        >
          重新连接 · {label}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
