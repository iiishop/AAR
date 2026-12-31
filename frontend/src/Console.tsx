import { Info } from './Info'
import { Component, useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react'
import { LogOut, ShieldCheck, Settings2, SlidersHorizontal } from 'lucide-react'
import { Brand } from './Brand'
import { usePanelDrafts } from './usePanelDrafts'
import { Recovery } from './Recovery'
import { useHost, type Access, type Host } from './useHost'
import { Settings } from './Settings'
import { connected, pagePackage, type Draft } from './useSettings'
import { Frame } from './pluginUi/Frame'
import { PluginLaunch, launchScope } from './pluginUi/Launch'
import { endpoints, live, setting, type Contribution, type Graph } from './graph'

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
type Focus = { pluginId: string; nonce: string; target: string }
function providers(items: Contribution[], graph?: Graph | null) {
  if (!graph?.console) return []
  const ports = endpoints(graph)
  return items.filter(
    (c) =>
      isPanel(c) &&
      c.renderer === 'plugin-ui' &&
      launchScope(graph, c.pluginId, c.id) &&
      graph.bindings.some(
        ({ from, to }) =>
          from.startsWith(graph.console.pluginId + '/') &&
          to.slice(0, to.lastIndexOf('/')) === c.id.slice(0, c.id.lastIndexOf('/')) &&
          ports.get(to)?.contract === 'Host.Plugins.Query' &&
          live(graph, to),
      ),
  )
}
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
            panels.some((x) => !visible.includes(x) && impacted.includes(x.id))
              ? 'atRisk'
              : undefined
          }
        >
          <div className="morePages">{panels.filter((x) => !visible.includes(x)).map(link)}</div>
        </Info>
      )}
      <a
        aria-label="设置"
        className={affected.length ? 'atRisk settingsLink' : 'settingsLink'}
        href={
          pages.length ? href(pages.find((c) => c.id === lastPage)?.id ?? pages[0].id) : '#settings'
        }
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
export function Console(access: Access & { sessionNotice?: ReactNode }) {
  const host = useHost(access)
  return <Shell key={host.view?.status.subjectId} host={host} notice={access.sessionNotice} />
}
function Shell({ host, notice }: { host: Host; notice?: ReactNode }) {
  const [impacted, setImpacted] = useState<string[]>([])
  const [lastPage, setLastPage] = useState<string>()
  const [settingsDirty, setSettingsDirty] = useState(false)
  const [hash, setHash] = useState(location.hash)
  const [pinnedRoute, setPinnedRoute] = useState<string>()
  const [editedPanel, setEditedPanel] = useState<string>()
  const [checking, setChecking] = useState(false)
  const [focus, setFocus] = useState<Focus>()
  const [choosing, choose] = useState<string>()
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
  const home =
    items.find((c) => isPanel(c) && c.id === navigation?.defaultPanel) ?? items.find(isPanel)
  const defaultRoute = home ? href(home.id) : '#recovery'
  const route = hash || pinnedRoute || defaultRoute
  const panelDrafts = usePanelDrafts(host.view, route)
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
  const suspendedPanel =
    editedPanel === route &&
    route !== '#recovery' &&
    host.view?.status.ready &&
    !host.view.status.config?.safeMode &&
    (!host.view?.ports || !g)
  const showHost =
    route === '#recovery' ||
    !host.view?.ports ||
    (!g && (!current || current.renderer === 'plugin-ui'))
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
  const choices = host.stale ? [] : providers(items, g)
  function inspect(pluginId: string, provider: Contribution) {
    choose(undefined)
    setFocus({ pluginId, target: provider.id, nonce: crypto.randomUUID() })
    open(provider.id)
  }
  useEffect(() => {
    choose(undefined)
    setFocus((prev) => (prev && href(prev.target) === route ? prev : undefined))
  }, [route])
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
      {notice}
      {[...panelDrafts.losses]
        .filter(([, loss]) => !loss.dismissed)
        .map(([id, loss]) => (
          <div className="actions global draftLoss" role="alert" key={id}>
            <span>
              「{loss.label}」{loss.disabled ? '停用' : '访问权限变化'}时，未保存的更改已丢失。
            </span>
            <button className="plain" onClick={() => panelDrafts.dismiss(id)}>
              关闭提示
            </button>
          </div>
        ))}
      {choosing && (
        <dialog
          aria-label="查看连接"
          ref={(el) => {
            if (el && !el.open) el.showModal()
          }}
          onCancel={() => choose(undefined)}
        >
          <h2>查看连接</h2>
          {choices.length ? (
            choices.map((c) => (
              <button className="provider" key={c.id} onClick={() => inspect(choosing, c)}>
                {c.label}
                <small>{c.id}</small>
              </button>
            ))
          ) : (
            <p>
              暂无可用的连接面板。<a href="#recovery">打开宿主恢复</a>
            </p>
          )}
          <button onClick={() => choose(undefined)}>返回</button>
        </dialog>
      )}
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
          hasDraft={(id) => panelDrafts.kept.has(id)}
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
      ) : isPanel(current) && current.renderer !== 'plugin-ui' ? (
        <Panel item={current} />
      ) : null}
      {host.view && (
        <Workspace
          panelDrafts={panelDrafts}
          onSettingsDirty={setSettingsDirty}
          onDraftStart={pinRoute}
          setImpacted={setImpacted}
          graph={g}
          items={items}
          host={host}
          current={current}
          checking={checking}
          focus={focus?.target === current?.id ? focus : undefined}
          inspect={(id) => {
            if (choices.length === 1) inspect(id, choices[0])
            else choose(id)
          }}
        />
      )}
    </>
  )
}
function Workspace({
  panelDrafts,
  onSettingsDirty,
  onDraftStart,
  setImpacted,
  host,
  graph,
  items,
  current,
  checking,
  focus,
  inspect,
}: {
  host: Host
  panelDrafts: ReturnType<typeof usePanelDrafts>
  onSettingsDirty: (dirty: boolean) => void
  onDraftStart: () => void
  setImpacted: (ids: string[]) => void
  graph?: Graph | null
  items: Contribution[]
  current?: Contribution
  checking: boolean
  focus?: Focus
  inspect: (id: string) => void
}) {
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
      <PluginPanel
        panelDrafts={panelDrafts}
        focus={focus}
        onImpact={(ids) => setImpacted(items.filter((c) => ids.includes(c.id)).map((c) => c.id))}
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
                        (other) =>
                          other !== c && other.contract === setting && other.label === c.label,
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

// A workspace can suspend across routes. Ordinary panel drafts end on confirmed departure.
function PluginPanel({
  panelDrafts,
  focus,
  onImpact,
  onDraftStart,
  host,
  current,
  checking,
  settingsDirty,
  inspect,
}: {
  settingsDirty: boolean
  host: Host
  panelDrafts: ReturnType<typeof usePanelDrafts>
  focus?: Focus
  onImpact: (ids: string[]) => void
  onDraftStart: () => void
  current?: Contribution
  checking: boolean
  inspect: (id: string) => void
}) {
  const { graph, status } = host.view!
  const workspace = current?.panel?.layout === 'workspace'
  const { kept, losses, unavailable, update } = panelDrafts
  const retained = current && kept.get(current.id)
  return (
    <>
      {[...kept].map(([key, d]) => (
        <span key={key} hidden data-route-dirty={!d.workspace} data-dirty="true" />
      ))}
      {graph &&
        current?.renderer === 'plugin-ui' &&
        !unavailable(current.id) &&
        !checking &&
        !host.stale && (
          <main className={workspace ? 'workspace' : 'wrap'}>
            {!workspace && <h1 className="heading">{current.label}</h1>}
            <Boundary key={current.id}>
              <PluginLaunch host={host} item={current}>
                {(launch) => (
                  <Frame
                    workspace={workspace}
                    onImpact={onImpact}
                    launch={launch}
                    draft={retained?.value}
                    onDraftStart={onDraftStart}
                    onDraft={(value) => update(current, value)}
                    inspect={() => inspect(current.pluginId)}
                    context={{
                      draftDiscarded:
                        losses.get(current.id)?.digest === launch.ticket.digest || undefined,
                      focus: focus && { pluginId: focus.pluginId, nonce: focus.nonce },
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
