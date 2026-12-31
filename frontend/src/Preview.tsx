import { Info } from './Info'
import { Puzzle, Server, Link2, Unlink, ArrowRight, FilePlus2, FileMinus2 } from 'lucide-react'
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
export function pages(graph: Graph, host: Host) {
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
export function Route({
  graph,
  link,
  removed,
  connected,
}: {
  graph: Graph
  link: Link
  removed?: boolean
  connected?: boolean
}) {
  const endpoint = (k: string) => {
    const Icon = owner(k) === graph.console.pluginId ? Server : Puzzle
    return (
      <span>
        <Icon />
        {packageName(graph, k)}
      </span>
    )
  }
  return (
    <span className={'pathView ' + (removed ? 'cut' : connected ? 'connected' : '')}>
      {endpoint(link.from)}
      <span className="track" aria-label={removed ? '断开' : '连接'} role="img">
        {removed && <Unlink />}
        <ArrowRight />
      </span>
      {endpoint(link.to)}
    </span>
  )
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
  const first = links[0]
  const single = links.every(
    (l) => owner(l.from) === owner(first.from) && owner(l.to) === owner(first.to),
  )
  const Icon = removed ? Unlink : Link2
  return (
    <Info
      title={(removed ? '断开' : '新增') + ' ' + links.length + ' 个连接'}
      className={'connections ' + (removed ? 'lostLinks' : '')}
      trigger={
        <>
          {single ? (
            <Route graph={graph} link={first} removed={removed} />
          ) : (
            <span className="actions">
              <Icon />
              {removed ? '断开连接' : '新增连接'}
            </span>
          )}
          <b>
            {removed ? '−' : '+'}
            {links.length}
          </b>
        </>
      }
    >
      <Paths graph={graph} links={links} removed={removed} />
    </Info>
  )
}
function Paths({ graph, links, removed = false }: { graph: Graph; links: Link[]; removed?: boolean }) {
  const ports = endpoints(graph)
  return links.map((l) => {
    const port = ports.get(owner(l.from) === graph.console.pluginId ? l.to : l.from)
    return (
      <div className="pathInfo" key={linkId(l)}>
        <Route graph={graph} link={l} removed={removed} />
        {port && purpose(port)}
        <code>{linkId(l)}</code>
      </div>
    )
  })
}
function Impact({
  before,
  after,
  host,
  compact,
  installing,
}: {
  before: Graph
  after: Graph
  host: Host
  compact?: boolean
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
  const routes = (
    <>
      <Connections graph={before} links={lost} removed />
      <Connections graph={after} links={added} />
    </>
  )
  const ports = endpoints(after)
  function gapLabel(key: string) {
    const port = ports.get(key)
    return packageName(after, key) + (port ? ' · ' + purpose(port) : '')
  }
  return (
    <div className="stack">
      {host.view?.ports?.contributions.some(
        (c) => c.renderer === 'plugin-canvas' && !next.has(c.id),
      ) && <aside>画布将关闭，可从「宿主恢复」重新启用。</aside>}
      {removed.map(([k, v]) => (
        <div key={k} className="impact loss">
          <FileMinus2 /> 移除「{v}」并清除相关草稿
        </div>
      ))}
      {created.map(([k, v]) => (
        <div key={k} className="impact gain">
          <FilePlus2 /> {v}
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
      {compact && (lost.length || added.length) ? (
        <Info title="查看端口路径">
          <Paths graph={before} links={lost} removed />
          <Paths graph={after} links={added} />
        </Info>
      ) : (
        routes
      )}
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
  compact,
  onImpact,
}: {
  plan: Plan
  host: Host
  cancel: () => void
  done: (added?: string, graph?: Graph) => void
  compact?: boolean
  onImpact?: (graph?: Graph) => void
  blocked?: boolean
  footerTarget?: HTMLElement | null
  onRebase?: (graph: Graph) => void
}) {
  const { actions, title } = plan
  const current = host.view!.graph!
  const [retry, setRetry] = useState(0)
  const [fallback, setFallback] = useState<Graph>()
  const base = fallback ?? plan.base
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
    else setError(lock.current ? '结果待核对，请刷新后检查装配和磁盘目录' : '预检失败，请检查连接后重试')
    setResult(undefined)
  }
  useEffect(() => {
    setResult(undefined)
    if (invalid) return
    setError('')
    const c = (controller.current = new AbortController())
    const body = { ...edit(base), actions }
    host.call<Graph>('plugins/preflight', c.signal, body).then(
      (graph) => {
        if (c.signal.aborted) return
        const install = actions.find((a) => a.kind === 'install')
        if (
          install &&
          graph.packages.some(
            (p) => p.manifest.pluginId === install.pluginId && (p.enabled || p.effective),
          )
        ) {
          setError('将恢复旧授权并启用，已阻止安装。请改用手动放入目录。')
          return
        }
        setResult({ graph, body })
      },
      (e) => {
        if (!c.signal.aborted) reject(e)
      },
    )
    return () => c.abort()
  }, [base, invalid, retry])
  useEffect(() => {
    if (!onImpact || !result || invalid) return
    onImpact(result.graph)
    return () => onImpact(undefined)
  }, [result, invalid, onImpact])
  async function commit() {
    if (lock.current || invalid || !result || host.busy) return
    lock.current = true
    setSaving(true)
    const signal = controller.current!.signal
    try {
      await host.call('plugins/commit', signal, result.body, true)
      const next = await host.run()
      if (!next?.graph || next.graph.subjectId !== base.subjectId) {
        setUnknown(true)
        setError('已提交，回读失败，请重新连接核对结果')
        setResult(undefined)
        return
      }
      const added = next.ports?.contributions.find(
        (c) => !host.view?.ports?.contributions.some((x) => x.id === c.id),
      )
      done(added?.id, next.graph ?? undefined)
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
  const submit = (
    <>
      {unknown ? null : changed || error ? (
        <button
          disabled={host.stale || saving || blocked}
          onClick={() => {
            if (onRebase) onRebase(current)
            else setFallback(current)
            setRetry((x) => x + 1)
          }}
        >
          按最新装配重新预检
        </button>
      ) : (
        <button
          className={actions[0]?.kind === 'install' ? undefined : 'primary'}
          disabled={invalid || saving || host.busy || !result}
          onClick={commit}
        >
          {saving ? '正在提交…' : title}
        </button>
      )}
    </>
  )
  return (
    <>
      <div className="preview stack" role="status">
        {actions.map((a, i) =>
          a.from && a.to
            ? (!result ||
                invalid ||
                (a.kind === 'disconnect' &&
                  !base.bindings.some((l) => l.from === a.from && l.to === a.to))) && (
                <Route
                  key={i}
                  graph={base}
                  link={{ from: a.from, to: a.to }}
                  removed={a.kind === 'disconnect'}
                />
              )
            : !a.digest &&
              !footerTarget && (
                <b key={i} className="actions">
                  <Puzzle />
                  {base.absent.some((record) => record.pluginId === a.pluginId) ? (
                    <>
                      文件缺失
                      <code><bdi>{a.pluginId}</bdi></code>
                    </>
                  ) : (
                    packageName(base, a.pluginId!)
                  )}{' '}
                  {a.part}
                </b>
              ),
        )}
        {actions.some((a) => a.kind === 'revoke') && <aside>停用并撤回全部授权 · 保留私有数据</aside>}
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
                    .filter((x) => p.trusted && p.grants.includes(x.key))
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
            compact={compact}
            before={base}
            after={result.graph}
            host={host}
            installing={actions.find((a) => a.digest)?.pluginId}
          />
        )}
      </div>
      {footerTarget === undefined ? (
        <footer className="actions">
          <button disabled={saving} onClick={cancel}>
            取消
          </button>
          {submit}
        </footer>
      ) : (
        footerTarget && createPortal(submit, footerTarget)
      )}
    </>
  )
}
