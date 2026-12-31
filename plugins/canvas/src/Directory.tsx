import { Info } from './Info'
import { Component, createRef, Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  CircleAlert,
  FileQuestion,
  FileX,
  FolderSearch,
  FolderX,
  X,
  Search,
  Server,
  FolderOpen,
  Puzzle,
  RefreshCw,
} from 'lucide-react'
import { Route } from './Preview'
import { portDisplay } from './capabilities'
import { Flag, packageStatus } from './Nodes'
import {
  endpoints,
  type Graph,
  type Package,
  type Link,
  type Action,
  nodeId,
  linkId,
  owner,
  reason,
  live,
} from './graph'

const normalize = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/\s*[\\/]\s*/g, '/')
const problems = new Map([
  ['invalid_manifest', ['清单无效', '请检查清单格式与字段。']],
  ['unsafe_link', ['不安全的链接', '请移除链接并放入完整文件夹。']],
  ['unsafe_path', ['路径不合法', '请检查目录名称与路径长度。']],
  ['package_limit', ['包超限', reason('package_limit')]],
  ['invalid_package', ['无法读取插件包', '请检查文件与读取权限。']],
])
type Row = {
  id: string
  title: string
  group?: string
  subtitle?: string
  description: string
  pkg?: Package
  diagnostic?: string
  missing?: boolean
  attention?: boolean
}
export function directoryRows(g: Graph) {
  const counts = new Map<string, number>()
  for (const { manifest: m } of g.packages) counts.set(m.name, (counts.get(m.name) ?? 0) + 1)
  const compare = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1)
  const rows: Row[] = [...g.packages]
    .sort((a, b) => compare(a.groupPath, b.groupPath) || compare(a.relativePath, b.relativePath))
    .map((pkg) => {
      const { name, pluginId } = pkg.manifest
      const { label } = packageStatus(pkg)
      const facts = [
        name,
        pluginId,
        pkg.relativePath,
        label,
        pkg.fault,
        pkg.installed && !pkg.trusted && '已安装，待授权',
        !pkg.installed && '尚未安装',
        pkg.pendingRestart && '待重启',
        pkg.trusted && (pkg.enabled ? '已启用' : '已停用'),
      ]
      return {
        id: nodeId(pkg),
        pkg,
        title: name,
        group: pkg.groupPath,
        subtitle: pkg.conflict ? pkg.relativePath : counts.get(name)! > 1 ? pluginId : undefined,
        description: [...new Set(facts.filter(Boolean))].join(' · '),
        attention: !!(pkg.conflict || pkg.fault || pkg.pendingRestart),
      }
    })
  for (const { pluginId } of g.absent)
    rows.push({
      id: pluginId,
      title: pluginId,
      description: pluginId + ' · 文件缺失 · 未在画布上',
      attention: true,
      missing: true,
    })
  const duplicates = new Map<string, number>()
  for (const { code, message } of g.diagnostics) {
    const key = JSON.stringify([code, message])
    const n = duplicates.get(key) ?? 0
    duplicates.set(key, n + 1)
    const [title, help] = problems.get(code) ?? ['扫描失败', '请检查插件目录后重新扫描。']
    const subtitle = message || '根目录'
    rows.push({
      id: 'diagnostic/' + key + n,
      title,
      subtitle,
      attention: true,
      diagnostic: help + ' (' + code + ')',
      description: [title, '扫描异常', code, subtitle, '未在画布上'].join(' · '),
    })
  }
  rows.push({
    id: g.console.pluginId,
    title: '管理台 · 宿主',
    description: '管理台 · 宿主 · ' + g.console.pluginId,
  })
  return rows
}

function Path({ path }: { path?: string }) {
  const parts = path?.split('/') ?? []
  const end = parts.pop()
  return (
    <div className="path">
      <FolderOpen aria-hidden />
      <bdi className="clip">
        {(parts.length > 2 ? [parts[0], '…', parts.at(-1)] : parts).map((x, i) => (
          <Fragment key={i}>{x} / </Fragment>
        ))}
        <b>{path === undefined ? '未上画布' : end || '根目录'}</b>
      </bdi>
    </div>
  )
}

type RowFocus = { kind: 'row'; id: string; index: number; view: string }
type RailFocus = RowFocus | { kind: 'control'; element: HTMLElement }
type SavedRow = RowFocus & { wasVisible: boolean }
type ReturnPlan =
  | SavedRow
  | { kind: 'control'; element: HTMLElement; fallback?: SavedRow }
  | { kind: 'canvas-control'; element: HTMLElement }
  | { kind: 'reveal-selected'; id: string }

function fullyVisible(box: HTMLElement, row: HTMLElement) {
  const top = row.offsetTop - box.scrollTop
  return top >= 0 && top + row.offsetHeight <= box.clientHeight
}

function rowButtons(box: HTMLElement) {
  return Array.from(box.querySelectorAll<HTMLButtonElement>('.leaf'))
}

// Keep the last real rail focus separate from the keyboard tab stop and selection.
// The hint takes focus before its click, and wheel scrolling never moves focus.
export function useDirectoryReturn() {
  const rail = useRef<HTMLDivElement>(null)
  const lastRailFocus = useRef<RailFocus | undefined>(undefined)
  const returnPlan = useRef<ReturnPlan | undefined>(undefined)
  function rowFocus(box: HTMLElement, el: HTMLElement): RowFocus {
    return {
      kind: 'row',
      id: el.dataset.id!,
      index: rowButtons(box).indexOf(el as HTMLButtonElement),
      view: box.dataset.view!,
    }
  }
  function remember(element: HTMLElement) {
    const box = rail.current?.querySelector<HTMLElement>('.tree')
    if (!box || !rail.current?.contains(element)) return
    lastRailFocus.current = element.matches('.leaf')
      ? rowFocus(box, element)
      : { kind: 'control', element }
  }
  function freezeRail() {
    const box = rail.current!.querySelector<HTMLElement>('.tree')!
    if (document.activeElement instanceof HTMLElement) remember(document.activeElement)
    const last = lastRailFocus.current
    returnPlan.current = undefined
    if (!last) return
    const id =
      last.kind === 'row' ? last.id : last.element.closest('.problem')?.getAttribute('data-id')
    const el = id && rowButtons(box).find((b) => b.dataset.id === id)
    const saved = el ? { ...rowFocus(box, el), wasVisible: fullyVisible(box, el) } : undefined
    if (last.kind === 'control') returnPlan.current = { ...last, fallback: saved }
    else if (last.view === box.dataset.view)
      returnPlan.current = saved ?? { ...last, wasVisible: false }
  }
  function freezePort() {
    const element = document.activeElement
    returnPlan.current =
      element instanceof HTMLElement && element !== document.body
        ? { kind: 'canvas-control', element }
        : undefined
  }
  function revealOnReturn(id: string) {
    returnPlan.current = { kind: 'reveal-selected', id }
  }
  function reveal(id: string) {
    const box = rail.current?.querySelector<HTMLElement>('.tree')
    const item = box && rowButtons(box).find((b) => b.dataset.id === id)
    item?.focus({ preventScroll: true })
    item?.scrollIntoView?.({ block: 'nearest' })
    return !!item
  }
  // Called by the parent layout effect after List has restored its scroll anchor.
  function restore() {
    const plan = returnPlan.current
    returnPlan.current = undefined
    if (plan?.kind === 'control' || plan?.kind === 'canvas-control') {
      if (
        plan.element.isConnected &&
        !plan.element.matches(':disabled') &&
        !plan.element.closest('[hidden]')
      ) {
        plan.element.focus({ preventScroll: true })
        return
      }
    }
    if (plan?.kind === 'reveal-selected' && reveal(plan.id)) return
    const row = plan?.kind === 'row' ? plan : plan?.kind === 'control' ? plan.fallback : undefined
    const box = rail.current?.querySelector<HTMLElement>('.tree')
    if (row && box && box.dataset.view === row.view) {
      const buttons = rowButtons(box)
      const target =
        buttons.find((b) => b.dataset.id === row.id) ??
        buttons[Math.min(row.index, buttons.length - 1)]
      if (target) {
        target.focus({ preventScroll: true })
        if (row.wasVisible && !fullyVisible(box, target))
          target.scrollIntoView?.({ block: 'nearest' })
        return
      }
    }
    rail.current
      ?.querySelector<HTMLInputElement>('input[type=search]')
      ?.focus({ preventScroll: true })
  }
  return { rail, remember, freezeRail, freezePort, revealOnReturn, restore, reveal }
}

type ListProps = {
  feedback: string
  view: string
  hidden: boolean
  rows: Row[]
  children: React.ReactNode
  search: React.RefObject<HTMLInputElement | null>
}
type Anchor = { top: number; offsets: Map<string, number> }
// Read the previous DOM before React hides the rail or applies a new scan.
class List extends Component<ListProps> {
  box = createRef<HTMLDivElement>()
  positions = new Map<string, Anchor>()
  buttons() {
    return rowButtons(this.box.current!)
  }
  getSnapshotBeforeUpdate(prev: ListProps) {
    if (
      prev.hidden ||
      (prev.rows === this.props.rows &&
        prev.view === this.props.view &&
        prev.feedback === this.props.feedback &&
        !this.props.hidden)
    )
      return null
    const box = this.box.current!,
      buttons = this.buttons()
    const offsets = new Map<string, number>()
    for (const el of buttons) {
      const y = el.offsetTop - box.scrollTop
      if (y >= box.clientHeight) break
      if (y + el.offsetHeight > 0) offsets.set(el.dataset.id!, y)
    }
    this.positions.set(prev.view, { top: box.scrollTop, offsets })
    // Bound transient search histories but keep both unfiltered views.
    if (this.positions.size > 40) {
      for (const key of this.positions.keys())
        if (key !== 'pending:' && key !== 'all:') {
          this.positions.delete(key)
          break
        }
    }
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const focused = buttons[index]
    return {
      index,
      wasVisible: !!focused && fullyVisible(box, focused),
    }
  }
  componentDidUpdate(
    prev: ListProps,
    _: unknown,
    snapshot: { index: number; wasVisible: boolean } | null,
  ) {
    if (this.props.hidden || (!prev.hidden && snapshot === null)) return
    const box = this.box.current!,
      buttons = this.buttons()
    const saved = this.positions.get(this.props.view)
    const anchor = buttons.find((el) => saved?.offsets.has(el.dataset.id!))
    box.scrollTop =
      anchor && saved
        ? anchor.offsetTop - saved.offsets.get(anchor.dataset.id!)!
        : (saved?.top ?? 0)
    if (!snapshot || snapshot.index < 0 || prev.view !== this.props.view) return
    const { index, wasVisible } = snapshot
    if (document.activeElement === document.body) {
      const next = buttons[Math.min(index, buttons.length - 1)] ?? this.props.search.current
      next?.focus({
        preventScroll: true,
      })
    }
    if (wasVisible && box.contains(document.activeElement)) {
      const active = document.activeElement as HTMLElement
      if (!fullyVisible(box, active)) active.scrollIntoView?.({ block: 'nearest' })
    }
  }
  render() {
    return (
      <div
        className="tree"
        data-view={this.props.view}
        ref={this.box}
        role="group"
        aria-label="目录条目"
      >
        {this.props.children}
      </div>
    )
  }
}

export function Directory({
  feedback,
  rows,
  selected,
  locate,
  inspect,
  rescan,
  scanning,
  scanFailed,
  locked,
  hidden,
  choose,
}: {
  feedback: string
  rows: Row[]
  selected?: string
  locate: (id: string) => void
  inspect: (id: string) => void
  rescan: () => Promise<void>
  scanning: boolean
  scanFailed: boolean
  locked: boolean
  hidden: boolean
  choose: () => void
}) {
  const [text, set] = useState(''),
    [pending, filter] = useState(false)
  const search = useRef<HTMLInputElement>(null),
    list = useRef<List>(null)
  const [cursor, move] = useState<{ id: string; index: number; view: string }>()
  const query = normalize(text)
  const visible = useMemo(
    () => rows.filter((r) => (!pending || r.attention) && normalize(r.description).includes(query)),
    [rows, pending, query],
  )
  const count = rows.filter((r) => r.attention).length
  const current = visible.find((r) => r.id === selected)
  const view = (pending ? 'pending:' : 'all:') + query
  // Selection stays independent of the keyboard cursor, even while hidden.
  const stop =
    visible.find((r) => r.id === cursor?.id) ??
    (cursor?.view === view ? visible[Math.min(cursor.index, visible.length - 1)] : undefined) ??
    current ??
    visible[0]
  const [tip, present] = useState<{ el: HTMLElement; top: number }>()
  const timer = useRef<number>(0)
  function dismiss() {
    clearTimeout(timer.current)
    present(undefined)
  }
  function hover(el: HTMLElement) {
    dismiss()
    timer.current = window.setTimeout(() => {
      if (el.isConnected)
        present({ el, top: Math.min(el.getBoundingClientRect().top, window.innerHeight - 180) })
    }, 400)
  }
  useLayoutEffect(() => {
    dismiss()
    window.addEventListener('blur', dismiss)
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) dismiss()
    }
    window.addEventListener('keydown', escape)
    const box = list.current!.box.current!
    const scroll = () => {
      if (
        !box.contains(document.activeElement) ||
        !document.activeElement?.matches(':focus-visible')
      )
        dismiss()
    }
    box.addEventListener('scroll', scroll)
    return () => {
      clearTimeout(timer.current)
      box.removeEventListener('scroll', scroll)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('keydown', escape)
    }
  }, [hidden, query, pending])
  function go(i: number) {
    const el = list.current?.buttons()[i]
    el?.focus({ preventScroll: true })
    el?.scrollIntoView?.({ block: 'nearest' })
  }
  function clear() {
    set('')
    search.current?.focus()
  }
  function all() {
    filter(false)
    search.current?.focus()
  }
  const refreshButton = (
    <button
      className="square"
      aria-label="重新扫描"
      aria-disabled={locked || scanning}
      aria-busy={scanning}
      onClick={rescan}
    >
      <RefreshCw aria-hidden />
    </button>
  )
  const recovery = current?.missing || current?.diagnostic
  return (
    <>
      <div className="title line">
        <h2>插件目录</h2>
        {(count > 0 || pending) && (
          <button
            className="issue"
            aria-pressed={pending}
            onClick={() => {
              if (pending && !count) search.current?.focus()
              filter(!pending)
            }}
          >
            <CircleAlert aria-hidden />
            待处理 {count}
            {pending && <X aria-hidden />}
          </button>
        )}
        {refreshButton}
      </div>
      <div className="search">
        <Search aria-hidden />
        <input
          type="search"
          ref={search}
          aria-label="搜索插件"
          placeholder="搜索名称、ID 或路径"
          value={text}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              go(0)
            }
            if (e.key === 'Escape') {
              e.stopPropagation()
              e.preventDefault()
              clear()
            }
          }}
        />
        {text && (
          <button className="square" aria-label="清空搜索" onClick={clear}>
            <X />
          </button>
        )}
      </div>
      {scanning && (
        <small className="scanNotice" role="status">
          正在重新扫描…
        </small>
      )}
      {scanFailed && (
        <small role="alert" className="error">
          未确认扫描结果，请检查连接后重新扫描。
        </small>
      )}
      <span className="sr" role="status">
        {visible.length + ' 个条目'}
      </span>
      <List
        ref={list}
        hidden={hidden}
        rows={visible}
        view={view}
        feedback={feedback}
        search={search}
      >
        {!query && !pending && !rows.some((r) => r.pkg) && (
          <div className="nothing">
            还没有插件
            <button onClick={choose} disabled={locked}>
              选择文件夹
            </button>
          </div>
        )}
        {!visible.length && (
          <div className="nothing">
            没有匹配的条目{text && <button onClick={clear}>清空搜索</button>}
            {pending && <button onClick={all}>查看全部</button>}
          </div>
        )}
        {visible.map((r, i) => {
          const prev = visible[i - 1],
            host = !r.pkg && !r.missing && !r.diagnostic
          const Icon = r.pkg
            ? Puzzle
            : r.missing
              ? FileQuestion
              : r.diagnostic
                ? FolderSearch
                : Server
          return (
            <Fragment key={r.id}>
              {!host && (!prev || prev.group !== r.group) && <Path path={r.group} />}
              <button
                className={'leaf ' + (host ? 'hostrow' : r.subtitle ? 'two' : '')}
                aria-label={r.description}
                aria-current={r === current || undefined}
                tabIndex={r === stop ? 0 : -1}
                data-id={r.id}
                onMouseEnter={(e) => hover(e.currentTarget)}
                onMouseLeave={dismiss}
                onFocus={(e) => {
                  move({ id: r.id, index: i, view })
                  if (e.currentTarget.matches(':focus-visible')) hover(e.currentTarget)
                }}
                onBlur={dismiss}
                onKeyDown={(e) => {
                  const index = new Map([
                    ['ArrowDown', i + 1],
                    ['ArrowUp', i - 1],
                    ['Home', 0],
                    ['End', visible.length - 1],
                  ]).get(e.key)
                  if (index !== undefined) {
                    e.preventDefault()
                    go(index)
                  }
                  if (e.key === 'Escape' && tip) {
                    dismiss()
                    e.stopPropagation()
                  }
                }}
                onClick={(e) => {
                  dismiss()
                  move({ id: r.id, index: i, view })
                  locate(r.id)
                  if (r.missing || r.diagnostic) {
                    const el = e.currentTarget
                    requestAnimationFrame(() => el.scrollIntoView?.({ block: 'nearest' }))
                  }
                }}
              >
                <Icon aria-hidden />
                <span>
                  <bdi className="clip">{r.title}</bdi>
                  {r.subtitle && (
                    <bdi className="clip secondary" dir="rtl">
                      <bdi>{r.subtitle}</bdi>
                    </bdi>
                  )}
                </span>
                {r.pkg ? (
                  <Flag compact pkg={r.pkg} />
                ) : r.missing ? (
                  <span className="state error">
                    <FileX aria-hidden />
                    文件缺失
                  </span>
                ) : r.diagnostic ? (
                  <span className="state error">
                    <FolderX aria-hidden />
                    扫描异常
                  </span>
                ) : null}
              </button>
            </Fragment>
          )
        })}
      </List>
      {tip && !hidden && tip.el.isConnected && (
        <div className="directoryTip" role="tooltip" style={{ top: tip.top }}>
          {tip.el.getAttribute('aria-label')}
        </div>
      )}
      {recovery && (
        <div className="problem" data-id={current.id}>
          <div className="reason" tabIndex={0}>
            <strong>
              <bdi>{current.title}</bdi> · 未在画布上
            </strong>
            {current.missing ? (
              '请恢复插件文件夹后重新扫描。'
            ) : (
              <>
                <bdi>{current.subtitle}</bdi>
                <br />
                {current.diagnostic}
              </>
            )}
          </div>
          <div className="actions">
            <button aria-busy={scanning} aria-disabled={locked} onClick={rescan}>
              重新扫描
            </button>
            {current.missing && <button onClick={() => inspect(current.id)}>查看详情</button>}
          </div>
        </div>
      )}
    </>
  )
}

export function Details({
  g,
  id,
  locked,
  install,
  plan,
  pick,
  rewire,
  only,
}: {
  g: Graph
  id: string
  locked?: boolean
  install: (p: Package) => void
  plan: (title: string, ...actions: Action[]) => void
  pick: (key: string) => void
  rewire: (link: Link, key: string) => void
  only?: Link
}) {
  const p = g.packages.find((x) => nodeId(x) === id)
  const missing = g.absent.find((a) => a.pluginId === id)
  if (!p && !missing && id !== g.console.pluginId) return <p>条目已变化，请返回目录。</p>
  const pluginId = p?.manifest.pluginId ?? id
  const related = (l: Link) =>
    !p?.conflict &&
    (only ? linkId(l) === linkId(only) : owner(l.from) === pluginId || owner(l.to) === pluginId)
  const lifecycle = (title: string, kind: string, part?: string) => (
    <button
      disabled={locked}
      onClick={() =>
        plan(title, part === undefined ? { kind, pluginId } : { kind, pluginId, part })
      }
    >
      {title}
    </button>
  )
  const ports = endpoints(g)
  const parts = p?.manifest.parts ?? (id === g.console.pluginId ? g.console.parts : [])
  return (
    <div className="stack">
      <h2>{only ? '当前连接' : (p?.manifest.name ?? id)}</h2>
      <Info title={only ? '端口路径' : '插件详情'}>
        <h3>{p?.manifest.name ?? missing?.pluginId ?? '管理台'}</h3>
        <code>{pluginId}</code>
        {!only && p && (
          <>
            <dl>
              <dt>发现路径</dt>
              <dd>{p.relativePath}</dd>
              <dt>磁盘版本</dt>
              <dd>{p.manifest.version}</dd>
              <dt>安装版本</dt>
              <dd>{p.installedVersion ?? '未安装'}</dd>
              <dt>加载版本</dt>
              <dd>{p.loadedVersion ?? '—'}</dd>
              <dt>授权</dt>
              <dd>
                {p.trusted ? p.grants.join('、') || '无' : '未信任'} ·{' '}
                {p.enabled ? '已启用' : '已停用'} · {p.effective ? '生效' : '未生效'}
              </dd>
              <dt>故障</dt>
              <dd>{p.fault || '无'}</dd>
            </dl>
            <h3>来源与摘要</h3>
            {p.manifest.source}
            <code>{p.digest}</code>安装摘要 <code>{p.installedDigest}</code>
          </>
        )}
        {!only &&
          parts.flatMap((part) =>
            part.ports.map((x) => (
              <p key={part.id + '/' + x.id}>
                {part.id}/{x.id} · {x.contract} · {x.version}
              </p>
            )),
          )}
        {[...g.bindings, ...g.retainedBindings, ...g.detached].filter(related).map((l) => (
          <p key={linkId(l)}>
            <code>{linkId(l)}</code>
          </p>
        ))}
      </Info>
      {!only && (
        <>
          {p && (
            <>
              <Flag pkg={p} />
              {p.conflict &&
                g.packages
                  .filter((x) => x.manifest.pluginId === pluginId)
                  .map((x) => <code key={x.relativePath}>{x.relativePath}</code>)}
              <div className="actions">
                {!p.conflict && (
                  <button disabled={locked} className="primary" onClick={() => install(p)}>
                    核对安装与授权
                  </button>
                )}
                {!p.conflict &&
                  (p.enabled
                    ? lifecycle('停用插件', 'disable')
                    : p.trusted && lifecycle('启用插件', 'enable'))}
              </div>
              {p.pendingRestart && <aside>待重启 · 核对信任和启用状态后重启宿主并重新登录。</aside>}
              {p.fault && <aside>{p.fault}</aside>}
            </>
          )}
          {missing && (
            <>
              <aside>
                文件缺失 · 安装版本 {missing.installedVersion}
                <br />
                请恢复插件文件夹后重新扫描。
              </aside>
              {lifecycle('卸载插件', 'uninstall')}
            </>
          )}
          {!p?.conflict &&
            parts.map((part) => {
              const state = p?.parts.find((x) => x.id === part.id)
              return (
                <div key={part.id}>
                  {(parts.length > 1 || state?.fault) && (
                    <b>
                      {part.id} · {part.optional ? '可选' : '必需'} {state?.fault}
                    </b>
                  )}
                  {part.optional &&
                    p?.installed &&
                    lifecycle(
                      state?.enabled ? '停用部件' : '启用部件',
                      state?.enabled ? 'disable' : 'enable',
                      part.id,
                    )}
                  {part.ports.map((x) => (
                    <button
                      className="plain"
                      disabled={locked}
                      key={x.id}
                      onClick={() => pick(id + '/' + part.id + '/' + x.id)}
                    >
                      {x.direction === 'input' ? '输入' : '输出'} · {portDisplay(x.contract).short}
                    </button>
                  ))}
                </div>
              )
            })}
        </>
      )}
      {g.bindings.filter(related).map(({ from, to }) => (
        <div className="binding" key={from + to}>
          <b>{portDisplay(ports.get(from)?.contract ?? ports.get(to)?.contract ?? from).short}</b>
          <Route graph={g} link={{ from, to }} connected />
          {(!live(g, from) || !live(g, to)) && <div className="warn">已绑定，未生效</div>}
          <div className="actions">
            <button
              disabled={locked}
              onClick={() => plan('确认断开', { kind: 'disconnect', from, to })}
            >
              断开
            </button>
            <button disabled={locked} onClick={() => rewire({ from, to }, from)}>
              改接输入
            </button>
            <button disabled={locked} onClick={() => rewire({ from, to }, to)}>
              改接输出
            </button>
          </div>
        </div>
      ))}
      {g.retainedBindings.filter(related).map(({ from, to, reason: r }) => (
        <div className="binding" key={from + to}>
          <b>{portDisplay(ports.get(from)?.contract ?? ports.get(to)?.contract ?? from).short}</b>
          保留的选择 · 未生效，占用自动连接名额 · {reason(r)}
          <Route graph={g} link={{ from, to }} removed />
          <button
            disabled={locked}
            onClick={() => plan('释放选择', { kind: 'disconnect', from, to })}
          >
            释放选择
          </button>
        </div>
      ))}
      {!missing &&
        g.detached.filter(related).map(({ from, to }) => (
          <div className="binding" key={from + to}>
            <b>{portDisplay(ports.get(from)?.contract ?? ports.get(to)?.contract ?? from).short}</b>
            已主动断开 <Route graph={g} link={{ from, to }} removed />
            <button
              disabled={locked}
              onClick={() => plan('确认连接', { kind: 'connect', from, to })}
            >
              重新连接
            </button>
          </div>
        ))}
      {!only && p?.installed && !p.conflict && (
        <div className="actions">
          {lifecycle('撤回授权', 'revoke')}
          {lifecycle('卸载插件', 'uninstall')}
        </div>
      )}
    </div>
  )
}
