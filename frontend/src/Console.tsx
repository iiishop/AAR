import { Info } from './Info'
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { LogOut, ShieldCheck } from 'lucide-react'
import { Brand } from './Brand'
import { Recovery } from './Recovery'
import { useHost, type Access, type Host } from './useHost'
import { Settings, type Draft } from './Settings'
import { useLayout } from './Layout'
import { live, setting, type Contribution, type Graph } from './graph'

const Canvas = lazy(() => import('./Canvas').then((m) => ({ default: m.Canvas })))
class Boundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <main className="wrap">
        <aside role="alert">面板加载失败，请打开宿主恢复。</aside>
      </main>
    ) : (
      this.props.children
    )
  }
}
const href = (id: string) => '#/' + encodeURIComponent(id)
const rank = (c: Contribution) =>
  c.contract === setting ? 3 : c.renderer === 'plugin-canvas' ? 0 : c.renderer === 'host-status' ? 1 : 2
function Navigation({
  items,
  route,
  impacted,
}: {
  impacted: string[]
  items: Contribution[]
  route: string
}) {
  const visible = items.slice(0, 4)
  const active = items.find((x) => href(x.id) === route)
  if (active && !visible.includes(active)) visible[3] = active
  function link(c: Contribution) {
    const label = c.label + (items.some((x) => x !== c && x.label === c.label) ? ' · ' + c.pluginId : '')
    return (
      <a
        key={c.id}
        className={impacted.includes(c.id) ? 'atRisk' : undefined}
        href={href(c.id)}
        title={label}
        aria-current={route === href(c.id) ? 'page' : undefined}
      >
        {label}
        {impacted.includes(c.id) && <small>预览 · 将移除</small>}
      </a>
    )
  }
  return (
    <nav>
      {visible.map(link)}
      {items.length > 4 && (
        <Info
          key={route}
          title="更多页面"
          trigger="更多"
          className={
            items.some((x) => !visible.includes(x) && impacted.includes(x.id)) ? 'atRisk' : undefined
          }
        >
          <div className="morePages">{items.filter((x) => !visible.includes(x)).map(link)}</div>
        </Info>
      )}
    </nav>
  )
}
function Panel({ item }: { item: Contribution }) {
  const panel = item.panel
  return (
    <main className="wrap">
      <h1 className="heading">{item.label}</h1>
      {item.renderer && item.renderer !== 'declarative' ? (
        <aside role="alert">此渲染器不可用，请更新受信任的管理台。</aside>
      ) : (
        <>
          {panel?.description && <p>{panel.description}</p>}
          {panel?.sections?.map((s, i) => (
            <section key={i}>
              <h2>{s.title}</h2>
              <p>{s.text}</p>
            </section>
          ))}
          {!panel?.description && !panel?.sections?.length && <section>此面板暂未提供内容</section>}
        </>
      )}
    </main>
  )
}
export function Console(access: Access) {
  const host = useHost(access)
  return <Shell key={host.view?.status.subjectId} host={host} />
}
function pagePackage(graph: Graph, id: string, pluginId: string) {
  if (
    !live(graph, id) ||
    !graph.bindings.some(
      (l) => l.from === id && l.to === graph.console.pluginId + '/management/settings',
    )
  )
    return
  return graph.packages.find((p) => !p.conflict && p.manifest.pluginId === pluginId)
}
function Shell({ host }: { host: Host }) {
  const [impacted, setImpacted] = useState<string[]>([])
  const [hash, setHash] = useState(location.hash)
  const [checking, setChecking] = useState(false)
  const [focus, setFocus] = useState<string>()
  const g = host.view?.graph
  const items = (host.view?.ports?.contributions ?? [])
    .filter(
      (c) =>
        c.contract === 'Manager.UI.Panel' ||
        (c.contract === setting && c.page && g && pagePackage(g, c.id, c.pluginId)),
    )
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
  const canvas = items.find((c) => rank(c) === 0)
  const route = hash || (canvas ? href(canvas.id) : '#recovery')
  const current = items.find((c) => href(c.id) === route)
  const showCanvas = !!(current && rank(current) === 0 && g)
  const showHost =
    route === '#recovery' || (current && rank(current) === 1) || !host.view?.ports || (!g && !current)
  const open = (id: string) => {
    location.hash = href(id)
  }
  useEffect(() => {
    let generation = 0
    const change = async () => {
      const ticket = ++generation
      setHash(location.hash)
      setChecking(true)
      await host.refresh()
      if (ticket === generation) setChecking(false)
    }
    const guard = (e: BeforeUnloadEvent) => {
      if (document.querySelector('[data-dirty=true]')) e.preventDefault()
    }
    window.addEventListener('hashchange', change)
    window.addEventListener('beforeunload', guard)
    return () => {
      window.removeEventListener('hashchange', change)
      window.removeEventListener('beforeunload', guard)
    }
  }, [])
  useEffect(() => {
    if (!showCanvas) setFocus(undefined)
    if (
      !checking &&
      host.view?.ports &&
      !current &&
      hash.startsWith('#/') &&
      host.view.panels?.some((p) => href(p.panelId) === hash && p.renderer === 'plugin-canvas')
    )
      location.replace('#recovery')
  }, [showCanvas, hash, checking])
  return (
    <>
      <header className="line">
        <Brand />
        <Navigation impacted={impacted} route={route} items={items} />
        <a
          className="restore"
          href="#recovery"
          aria-current={route === '#recovery' ? 'page' : undefined}
        >
          <ShieldCheck />
          宿主恢复
        </a>
        <button
          disabled={host.busy}
          className="plain"
          onClick={() => {
            if (
              !document.querySelector('[data-dirty=true]') ||
              confirm('退出会丢弃未保存的草稿，确定退出？')
            )
              void host.run('auth/logout', {})
          }}
        >
          <LogOut />
          退出登录
        </button>
      </header>
      {host.stale && (
        <div className="actions warn global" role="alert">
          已断线，数据可能过期 · 最后确认 {host.checked.toLocaleString()}
          <button disabled={host.busy} onClick={() => host.run()}>
            重新连接
          </button>
        </div>
      )}
      {showHost || (!!current && !g && rank(current) !== 2) ? (
        <Recovery title={current?.label ?? '宿主恢复'} host={host} open={open} />
      ) : !current ? (
        <main className="wrap">
          <h1 className="heading">此设置页已不可用</h1>
          <p>入口可能已断开、停用或撤权。请检查插件连接或打开宿主恢复。</p>
        </main>
      ) : rank(current) === 2 ? (
        <Panel item={current} />
      ) : null}
      {host.view && (
        <Workspace
          setImpacted={setImpacted}
          graph={g}
          items={items}
          host={host}
          current={checking && current?.contract === setting ? undefined : current}
          focus={focus}
          open={open}
          inspect={(id) => {
            setFocus(id)
            if (canvas) open(canvas.id)
            else location.hash = 'recovery'
          }}
        />
      )}
    </>
  )
}
function Workspace({
  setImpacted,
  host,
  graph,
  items,
  current,
  focus,
  open,
  inspect,
}: {
  host: Host
  setImpacted: (ids: string[]) => void
  graph?: Graph | null
  items: Contribution[]
  current?: Contribution
  focus?: string
  open: (id: string) => void
  inspect: (id: string) => void
}) {
  const layout = useLayout(host)
  // A missing catalog suspends editors. Only authoritative snapshots can revoke a draft.
  const { ports, status } = host.view!
  const [drafts, setDrafts] = useState<Map<string, Draft>>(new Map())
  useEffect(() => {
    setDrafts((previous) => {
      const next = new Map(previous)
      for (const [id, draft] of previous) {
        const page = ports?.contributions.find((c) => c.id === id && c.contract === setting)
        if (
          status.config?.safeMode ||
          (ports && JSON.stringify(page?.page) !== draft.schema) ||
          (graph && pagePackage(graph, id, draft.pluginId)?.digest !== draft.digest)
        )
          next.delete(id)
      }
      return next.size === previous.size ? previous : next
    })
  }, [ports, graph, status.config?.safeMode])
  return (
    <>
      <span hidden data-dirty={layout.dirty} />
      {graph && current && rank(current) === 0 && (
        <Boundary key={current.id}>
          <Suspense fallback={<div className="empty">加载画布…</div>}>
            <Canvas
              setImpacted={setImpacted}
              title={current.label}
              focus={focus}
              g={graph}
              layout={layout}
              host={host}
              open={open}
            />
          </Suspense>
        </Boundary>
      )}
      {[...drafts.keys()].map((id) => (
        <span hidden data-dirty key={id} />
      ))}
      {graph &&
        items
          .filter((x) => x.contract === setting)
          .map((item) => {
            const pkg = pagePackage(graph, item.id, item.pluginId)
            if (!pkg) return null
            const draft = drafts.get(item.id)
            const schema = JSON.stringify(item.page)
            return (
              <Boundary key={JSON.stringify([item.id, pkg.digest, item.page])}>
                <Settings
                  item={item}
                  host={host}
                  graph={graph}
                  active={current === item}
                  draft={draft?.digest === pkg.digest && draft.schema === schema ? draft : undefined}
                  setDraft={(value) =>
                    setDrafts((previous) => {
                      const next = new Map(previous)
                      if (value)
                        next.set(item.id, {
                          ...value,
                          pluginId: item.pluginId,
                          digest: pkg.digest,
                          schema,
                        })
                      else next.delete(item.id)
                      return next
                    })
                  }
                  inspect={() => inspect(item.pluginId)}
                />
              </Boundary>
            )
          })}
    </>
  )
}
