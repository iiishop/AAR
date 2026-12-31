import { Info } from './Info'
import {
  Component,
  lazy,
  Suspense,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { LogOut, ShieldCheck, Settings2, SlidersHorizontal } from 'lucide-react'
import { Brand } from './Brand'
import { Recovery } from './Recovery'
import { useHost, type Access, type Host } from './useHost'
import { Settings } from './Settings'
import { connected, pagePackage, type Draft } from './useSettings'
import { Frame } from './pluginUi/Frame'
import { PluginLaunch, launchScope } from './pluginUi/Launch'
import { useLayout } from './Layout'
import { setting, type Contribution, type Graph } from './graph'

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
const isPanel = (c: Contribution) => c.contract === 'Manager.UI.Panel'
const isCanvas = (c: Contribution) => isPanel(c) && c.renderer === 'plugin-canvas'
function Navigation({
  lastPage,
  items,
  route,
  impacted,
}: {
  lastPage?: string
  impacted: string[]
  items: Contribution[]
  route: string
}) {
  const pages = items.filter((c) => c.contract === setting)
  const affected = pages.filter((c) => impacted.includes(c.id))
  const panels = items.filter((c) => c.contract !== setting)
  const visible = panels.slice(0, 4)
  const active = panels.find((x) => href(x.id) === route)
  if (active && !visible.includes(active)) visible[3] = active
  function link(c: Contribution) {
    const label =
      c.label +
      (c.label === '设置' || panels.some((x) => x !== c && x.label === c.label)
        ? ' · ' + c.pluginId
        : '')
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
      {panels.length > 4 && (
        <Info
          key={route}
          title="更多页面"
          trigger="更多"
          className={
            panels.some((x) => !visible.includes(x) && impacted.includes(x.id)) ? 'atRisk' : undefined
          }
        >
          <div className="morePages">{panels.filter((x) => !visible.includes(x)).map(link)}</div>
        </Info>
      )}
      <a
        aria-label="设置"
        className={affected.length ? 'atRisk settingsLink' : 'settingsLink'}
        href={pages.length ? href(pages.find((c) => c.id === lastPage)?.id ?? pages[0].id) : '#settings'}
        aria-current={
          route === '#settings' || pages.some((c) => href(c.id) === route) ? 'page' : undefined
        }
      >
        <Settings2 />
        设置
        {affected.length > 0 && <small>将移除 {affected.map((c) => c.label).join('、')}</small>}
      </a>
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
function Shell({ host }: { host: Host }) {
  const [impacted, setImpacted] = useState<string[]>([])
  const [lastPage, setLastPage] = useState<string>()
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [hash, setHash] = useState(location.hash)
  const [pinnedRoute, setPinnedRoute] = useState<string>()
  const [editedPanel, setEditedPanel] = useState<string>()
  const [checking, setChecking] = useState(false)
  const [focus, setFocus] = useState<string>()
  const g = host.view?.graph
  const navigation = host.view?.ports?.navigation
  const priority = new Map(navigation?.panelOrder?.map((id, i) => [id, i]))
  const items = (host.view?.ports?.contributions ?? [])
    .filter(
      (c) =>
        c.contract === 'Manager.UI.Panel' ||
        (c.contract === setting && c.page && g && pagePackage(g, c.id, c.pluginId)),
    )
    .sort(
      (a, b) =>
        (priority.get(a.id) ?? Infinity) - (priority.get(b.id) ?? Infinity) ||
        (a.panel?.order ?? 100) - (b.panel?.order ?? 100) ||
        (a.id === b.id ? 0 : a.id < b.id ? -1 : 1),
    )
  const canvas = items.find(isCanvas)
  const home = items.find((c) => isPanel(c) && c.id === navigation?.defaultPanel) ?? items.find(isPanel)
  const defaultRoute = home ? href(home.id) : '#recovery'
  const route = hash || pinnedRoute || defaultRoute
  const previous = useRef(hash)
  const routes = useRef({ route, defaultRoute })
  useLayoutEffect(() => {
    routes.current = { route, defaultRoute }
  }, [route, defaultRoute])
  // Once editing starts, only a deliberate navigation may change this landing.
  function pinRoute() {
    setEditedPanel(route)
    if (!hash) setPinnedRoute(route)
  }
  function pinRecovery() {
    // A panel deep link can temporarily be displaying recovery in safe mode.
    // Editing there makes recovery the active view, even after plugins return.
    if (!hash) setPinnedRoute('#recovery')
    else if (hash !== '#recovery') {
      previous.current = '#recovery'
      history.replaceState(history.state, '', previous.current)
      setHash(previous.current)
    }
  }
  const current =
    route === '#settings'
      ? items.find((c) => c.contract === setting)
      : items.find((c) => href(c.id) === route)
  useEffect(() => {
    if (current?.contract === setting) {
      setLastPage(current.id)
      if (route === '#settings') location.replace(href(current.id))
    }
  }, [current?.id, route])
  const showCanvas = !!(current && isCanvas(current) && g)
  const suspendedPanel =
    editedPanel === route &&
    route !== '#recovery' &&
    host.view?.status.ready &&
    !host.view.status.config?.safeMode &&
    (!host.view?.ports || !g)
  const showHost =
    route === '#recovery' ||
    !host.view?.ports ||
    (!g && (!current || isCanvas(current) || current.renderer === 'plugin-ui'))
  const open = (id: string) => {
    location.hash = href(id)
  }
  useEffect(() => {
    let generation = 0
    const change = async () => {
      if (location.hash === previous.current) return
      const target = location.hash || routes.current.defaultRoute
      const same = target === routes.current.route
      const dirty = !!document.querySelector('[data-route-dirty=true]')
      if (!same && dirty && !confirm('离开会丢弃当前页面中未保存的草稿，确定离开？')) {
        history.replaceState(null, '', location.pathname + location.search + previous.current)
        return
      }
      previous.current = location.hash
      setHash(previous.current)
      // Back may normalize an explicit link to an empty hash while still editing.
      setPinnedRoute(same && dirty && !previous.current ? target : undefined)
      if (same) return
      setEditedPanel(undefined)
      const ticket = ++generation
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
  }, [showCanvas])
  return (
    <>
      <header className="line">
        <Brand />
        <Navigation lastPage={lastPage} impacted={impacted} route={route} items={items} />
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
      {suspendedPanel ? (
        <main className="wrap">
          <p role="status">正在核对面板状态…</p>
          <button disabled={host.busy} onClick={() => host.run()}>
            刷新状态
          </button>
        </main>
      ) : showHost ? (
        <Recovery
          settingsDirty={settingsDirty}
          title="宿主恢复"
          host={host}
          open={open}
          onDraftStart={pinRecovery}
        />
      ) : !current && route === '#settings' ? (
        <main className="wrap settingsHome">
          <h1 className="heading">设置</h1>
          <section className="settingsEmpty">
            <SlidersHorizontal />
            <h2>暂无插件设置</h2>
            {canvas && <a href={href(canvas.id)}>打开{canvas.label}</a>}
          </section>
        </main>
      ) : !current ? (
        <main className="wrap">
          <h1 className="heading">
            {lastPage && href(lastPage) === route
              ? '此设置页已不可用'
              : host.view?.panels?.some((p) => href(p.panelId) === route)
                ? '此面板已不可用'
                : '此页面已不可用'}
          </h1>
          <p>
            入口可能已断开、停用或撤权。请检查插件连接或<a href="#recovery">打开宿主恢复</a>。
          </p>
        </main>
      ) : isPanel(current) && !isCanvas(current) && current.renderer !== 'plugin-ui' ? (
        <Panel item={current} />
      ) : null}
      {host.view && (
        <Workspace
          onSettingsDirty={setSettingsDirty}
          route={route}
          onDraftStart={pinRoute}
          setImpacted={setImpacted}
          graph={g}
          items={items}
          host={host}
          current={current}
          checking={checking}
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
  onSettingsDirty,
  route,
  onDraftStart,
  setImpacted,
  host,
  graph,
  items,
  current,
  checking,
  focus,
  open,
  inspect,
}: {
  host: Host
  onSettingsDirty: (dirty: boolean) => void
  route: string
  onDraftStart: () => void
  setImpacted: (ids: string[]) => void
  graph?: Graph | null
  items: Contribution[]
  current?: Contribution
  checking: boolean
  focus?: string
  open: (id: string) => void
  inspect: (id: string) => void
}) {
  const layout = useLayout(host)
  function editor(item: Contribution, graph: Graph) {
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
  }

  // A missing catalog suspends editors. Only authoritative snapshots can revoke a draft.
  const { ports, status } = host.view!
  const [drafts, setDrafts] = useState<Map<string, Draft>>(new Map())
  useLayoutEffect(() => {
    onSettingsDirty(drafts.size > 0)
    return () => onSettingsDirty(false)
  }, [drafts.size, onSettingsDirty])
  useEffect(() => {
    setDrafts((previous) => {
      const next = new Map(previous)
      for (const [id, draft] of previous) {
        const page = ports?.contributions.find((c) => c.id === id && c.contract === setting)
        if (
          status.config?.safeMode ||
          (ports && JSON.stringify(page?.page) !== draft.schema) ||
          (graph &&
            (pagePackage(graph, id, draft.pluginId)?.digest !== draft.digest ||
              !connected(graph, id, 'query')))
        )
          next.delete(id)
      }
      return next.size === previous.size ? previous : next
    })
  }, [ports, graph, status.config?.safeMode])
  return (
    <>
      <span hidden data-dirty={layout.dirty} />
      {graph && current && isCanvas(current) && (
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
      <PluginPanel
        key={route}
        onDraftStart={onDraftStart}
        host={host}
        current={current}
        settingsDirty={drafts.size > 0}
        checking={checking}
        inspect={inspect}
      />
      {[...drafts.keys()].map((id) => (
        <span hidden data-dirty key={id} />
      ))}
      {graph && current?.contract === setting && (
        <main className="wrap settingsHome">
          <h1 className="heading">设置</h1>
          <div className="settingsGrid">
            <section className="settingsMenu" aria-label="插件设置">
              {items
                .filter((c) => c.contract === setting)
                .map((c) => (
                  <a
                    key={c.id}
                    aria-description={drafts.has(c.id) ? '未保存' : undefined}
                    href={href(c.id)}
                    aria-current={c === current ? 'page' : undefined}
                  >
                    <SlidersHorizontal />
                    <span>
                      {c.label}
                      {items.some(
                        (other) => other !== c && other.contract === setting && other.label === c.label,
                      ) && (
                        <small>
                          {c.pluginId} · {c.id.split('/').slice(1).join('/')}
                        </small>
                      )}
                    </span>
                    {drafts.has(c.id) && <i aria-hidden="true" title="未保存" />}
                  </a>
                ))}
            </section>
            {!checking && editor(current, graph)}
          </div>
        </main>
      )}
    </>
  )
}

// Keep only the current route's opaque draft. Missing authorities suspend the
// frame; affirmative changes must evict the draft even during a partial read.
function PluginPanel({
  onDraftStart,
  host,
  current,
  checking,
  settingsDirty,
  inspect,
}: {
  settingsDirty: boolean
  host: Host
  onDraftStart: () => void
  current?: Contribution
  checking: boolean
  inspect: (id: string) => void
}) {
  const { graph, status, ports, panels } = host.view!
  const [draft, setDraft] = useState<{
    target: string
    pluginId: string
    scope: string
    value: string
  }>()
  const invalid =
    draft &&
    (status.config?.safeMode ||
      status.config?.panelOverrides?.[draft.target] === false ||
      panels?.some((p) => p.panelId === draft.target && !p.active) ||
      (ports &&
        (current?.id !== draft.target ||
          current.pluginId !== draft.pluginId ||
          current.renderer !== 'plugin-ui')) ||
      (graph && launchScope(graph, draft.pluginId, draft.target)?.key !== draft.scope))
  useLayoutEffect(() => {
    if (invalid) setDraft(undefined)
  }, [invalid])
  const retained = invalid ? undefined : draft
  if (!retained && current?.renderer !== 'plugin-ui') return null
  return (
    <>
      {retained && <span hidden data-route-dirty="true" data-dirty="true" />}
      {graph && current?.renderer === 'plugin-ui' && !checking && !host.stale && (
        <main className="wrap">
          <h1 className="heading">{current.label}</h1>
          <Boundary key={current.id}>
            <PluginLaunch host={host} item={current}>
              {(launch) => (
                <Frame
                  launch={launch}
                  draft={retained?.value}
                  onDraftStart={onDraftStart}
                  onDraft={(value) => {
                    const scope = launchScope(graph, current.pluginId, current.id)
                    setDraft(
                      value !== undefined && scope
                        ? { target: current.id, pluginId: current.pluginId, scope: scope.key, value }
                        : undefined,
                    )
                  }}
                  inspect={() => inspect(current.pluginId)}
                  context={{
                    target: current.id,
                    pluginId: current.pluginId,
                    label: current.label,
                    kind: 'panel',
                    // Only a trusted status manager needs a loss warning. No page or draft data.
                    settingsDirty: graph.packages.some(
                      (p) =>
                        p.manifest.pluginId === current.pluginId &&
                        p.trusted &&
                        !p.conflict &&
                        p.grants.includes('host.status.manage'),
                    )
                      ? settingsDirty
                      : undefined,
                    subjectId: graph.subjectId,
                    revision: graph.revision,
                    configRevision: status.config?.revision,
                    hostInputs: graph.bindings
                      .filter(
                        (link) =>
                          link.from.startsWith(graph.console.pluginId + '/') &&
                          link.to.startsWith(current.pluginId + '/'),
                      )
                      .map((link) => link.to),
                  }}
                />
              )}
            </PluginLaunch>
          </Boundary>
        </main>
      )}
    </>
  )
}
