import { createPortal } from 'react-dom'
import { useEffect, useRef, useState } from 'react'
import { Rejection } from './api'
import { permissions, purpose } from './capabilities'
import {
  endpoints,
  type Link,
  edit,
  linkId,
  live,
  owner,
  reason,
  type Graph,
  type Action,
} from './graph'
import type { Host } from './useHost'
export type Plan = { title: string; actions: Action[]; base: Graph }
function pages(graph: Graph, host: Host) {
  const result = new Map<string, string>()
  for (const { from, to } of graph.bindings) {
    if (owner(to) !== graph.console.pluginId || !live(graph, from)) continue
    const [id, part, key] = from.split('/')
    const port = graph.packages
      .find((p) => p.manifest.pluginId === id)
      ?.manifest.parts.find((p) => p.id === part)
      ?.ports.find((p) => p.id === key)
    if (port?.page) result.set(from, port.page.title)
    else if (
      port?.contract === 'Manager.UI.Panel' &&
      host.view?.status.config?.panelOverrides[from] !== false
    )
      result.set(from, port.panel?.title ?? key)
  }
  return result
}
function packageName(graph: Graph, key: string) {
  const id = owner(key)
  if (id === graph.console.pluginId) return '管理台'
  return graph.packages.find((p) => p.manifest.pluginId === id)?.manifest.name ?? '缺失的插件'
}
function Connections({
  graph,
  links,
  removed = false,
}: {
  graph: Graph
  links: Link[]
  removed?: boolean
}) {
  if (!links.length) return null
  const ports = endpoints(graph)
  return (
    <details
      className={removed ? 'lostLinks' : ''}
      onToggle={(e) => {
        if (e.currentTarget.open) e.currentTarget.scrollIntoView?.({ block: 'nearest' })
      }}
    >
      <summary>
        {removed ? '断开' : '新增'} {links.length} 个连接
      </summary>
      {links.map((l) => {
        const port = ports.get(owner(l.from) === graph.console.pluginId ? l.to : l.from)
        return (
          <div key={linkId(l)}>
            {packageName(graph, l.from)} → {packageName(graph, l.to)}
            {port && ' · ' + purpose(port)}
          </div>
        )
      })}
      <details>
        <summary>端口路径</summary>
        {links.map((l) => (
          <div key={linkId(l)}>
            <code>{linkId(l)}</code>
          </div>
        ))}
      </details>
    </details>
  )
}
function Impact({
  before,
  after,
  host,
  installing,
}: {
  before: Graph
  after: Graph
  host: Host
  installing?: string
}) {
  const old = pages(before, host),
    next = pages(after, host)
  const removed = [...old].filter(([k]) => !next.has(k))
  const created = [...next].filter(([k]) => !old.has(k))
  const newGaps = after.gaps.filter(
    (x) =>
      !before.gaps.some((y) => y.port === x.port && y.missing === x.missing && y.reason === x.reason),
  )
  const resolved = before.gaps.filter((x) => !after.gaps.some((y) => y.port === x.port))
  const a = new Set(before.bindings.map(linkId)),
    b = new Set(after.bindings.map(linkId))
  const added = after.bindings.filter((l) => !a.has(linkId(l)))
  const lost = before.bindings.filter((l) => !b.has(linkId(l)))
  const ports = endpoints(after)
  function gapLabel(key: string) {
    const port = ports.get(key)
    return packageName(after, key) + (port ? ' · ' + purpose(port) : '')
  }
  return (
    <div className="stack">
      {host.view?.ports?.contributions.some(
        (c) => c.renderer === 'plugin-canvas' && !next.has(c.id),
      ) && <aside>当前画布将关闭。可在顶栏「宿主恢复」重新启用。</aside>}
      {removed.map(([k, v]) => (
        <div key={k} className="impact loss">
          移除「{v}」并清除相关草稿
        </div>
      ))}
      {created.map(([k, v]) => (
        <div key={k} className="impact gain">
          新增「{v}」
        </div>
      ))}
      {newGaps.map((g) => (
        <div className="warn" key={g.port}>
          {gapLabel(g.port)} 缺 {g.missing} · {reason(g.reason)}
        </div>
      ))}
      {resolved.map((g) => (
        <div className="ok" key={g.port}>
          补齐 {gapLabel(g.port)}
        </div>
      ))}
      {after.packages
        .filter(
          (p) =>
            !(
              p.pendingRestart &&
              p.manifest.pluginId === installing &&
              p.manifest.runtime !== 'declarative'
            ) &&
            (p.pendingRestart || (p.enabled && !p.effective)) &&
            !before.packages.some(
              (b) =>
                b.digest === p.digest &&
                b.pendingRestart === p.pendingRestart &&
                b.enabled === p.enabled &&
                b.effective === p.effective,
            ),
        )
        .map((p) => (
          <aside key={p.relativePath}>
            {p.manifest.name} ·{' '}
            {p.pendingRestart ? '重启宿主并重新登录后生效' : p.fault || '未生效，请核对授权和连接'}
          </aside>
        ))}
      <Connections graph={before} links={lost} removed />
      <Connections graph={after} links={added} />
    </div>
  )
}
export function Preview({
  plan,
  host,
  cancel,
  done,
  blocked = false,
  onRebase,
  footerTarget,
}: {
  plan: Plan
  host: Host
  cancel: () => void
  done: (added?: string) => void
  blocked?: boolean
  footerTarget?: HTMLElement | null
  onRebase?: (revision: number) => void
}) {
  const { actions, title } = plan
  const current = host.view!.graph!
  const [base, setBase] = useState(plan.base)
  const [result, setResult] = useState<{
    graph: Graph
    body: ReturnType<typeof edit> & { actions: Action[] }
  }>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [unknown, setUnknown] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const lock = useRef(false)
  const changed = current.revision !== base.revision
  const invalid = changed || host.stale || blocked || unknown
  function reject(e: unknown) {
    if (e instanceof Rejection && e.status < 500)
      setError(reason(e.message) + ' ' + (e.cycle?.join(' → ') ?? '') + ' · 未应用')
    else setError('结果待核对，请刷新后检查装配和磁盘目录')
    setResult(undefined)
  }
  useEffect(() => {
    setResult(undefined)
    if (!unknown) setError('')
    if (invalid) return
    const c = (controller.current = new AbortController())
    const body = { ...edit(base), actions }
    host.call<Graph>('plugins/preflight', c.signal, body).then(
      (graph) => {
        if (!c.signal.aborted) setResult({ graph, body })
      },
      (e) => {
        if (!c.signal.aborted) reject(e)
      },
    )
    return () => c.abort()
  }, [base, invalid])
  async function commit() {
    if (lock.current || invalid || !result || host.busy) return
    lock.current = true
    setSaving(true)
    const signal = controller.current!.signal
    try {
      await host.call('plugins/commit', signal, result.body, true)
      const next = await host.run()
      if (!next) {
        setUnknown(true)
        setError('已提交，回读失败，请重新连接核对结果')
        setResult(undefined)
        return
      }
      const added = next.ports?.contributions.find(
        (c) => !host.view?.ports?.contributions.some((x) => x.id === c.id),
      )
      done(added?.id)
    } catch (e) {
      if (!signal.aborted) {
        if (!(e instanceof Rejection) || e.status >= 500) setUnknown(true)
        reject(e)
      }
    } finally {
      lock.current = false
      setSaving(false)
    }
  }
  const footer = (
    <footer className="actions">
      <button disabled={saving} onClick={cancel}>
        取消
      </button>
      {unknown ? null : changed || error ? (
        <button
          disabled={host.stale || saving || blocked}
          onClick={() => {
            setBase({ ...current })
            onRebase?.(current.revision)
          }}
        >
          按最新装配重新预检
        </button>
      ) : (
        <button
          className="primary"
          disabled={invalid || saving || host.busy || !result}
          onClick={commit}
        >
          {saving ? '正在提交…' : title}
        </button>
      )}
    </footer>
  )
  return (
    <>
      <div className="preview stack" role="status">
        {actions.map((a, i) => {
          const label = (k: string) => packageName(base, k)
          return a.from && a.to ? (
            <div key={i} className="route">
              {a.kind === 'connect' ? '连接' : '断开'} · {label(a.from)} → {label(a.to)}
            </div>
          ) : !a.digest ? (
            <b key={i}>
              {label(a.pluginId!)} {a.part}
            </b>
          ) : null
        })}
        {actions.some((a) => a.kind === 'revoke') && (
          <aside>将停用插件并撤回全部授权，保留私有数据。</aside>
        )}
        {actions.some((a) => a.kind === 'uninstall') && (
          <aside>移除安装和信任，保留磁盘文件与私有数据。</aside>
        )}
        {changed && (
          <aside>
            装配修订冲突，原计划 r{base.revision} · 宿主当前 r{current.revision}
            <Impact before={base} after={current} host={host} />
            {current.packages
              .filter((p) => actions.some((a) => a.pluginId === p.manifest.pluginId))
              .map((p) => (
                <p key={p.relativePath}>
                  当前授权{' '}
                  {permissions(p.manifest)
                    .filter((x) => p.grants.includes(x.key))
                    .map((x) => x.label)
                    .join('、') || '无'}
                </p>
              ))}
          </aside>
        )}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        {!invalid && !error && !result && '正在预检…'}
        {result && !changed && !invalid && (
          <Impact
            before={base}
            after={result.graph}
            host={host}
            installing={actions.find((a) => a.digest)?.pluginId}
          />
        )}
      </div>
      {footerTarget ? createPortal(footer, footerTarget) : footer}
    </>
  )
}
