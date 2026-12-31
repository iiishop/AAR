import { Info } from './Info'
import '@xyflow/react/dist/style.css'
import {
  useViewport,
  ReactFlow,
  Background,
  MarkerType,
  ReactFlowProvider,
  useReactFlow,
  useNodesInitialized,
  type NodeChange,
  type Edge,
  type Node,
} from '@xyflow/react'
import { Maximize, Plus, Minus, ArrowLeft, CloudUpload } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  type Graph,
  type Action,
  type Link,
  linkId,
  nodeId,
  live,
  owner,
  endpoints,
  mismatch,
} from './graph'
import { positions, type LayoutState } from './Layout'
import { portDisplay } from './capabilities'
import { routeWires } from './routing'
import { wireChanges } from './wireChanges'
import { Card, Wire, Flag } from './Nodes'
import { Directory, Details, directoryRows, useDirectoryReturn } from './Directory'
import { FolderDrop, ImportButtons, Manual, useImport } from './Install'
import { Preview, pages, type Plan } from './Preview'
import type { Host } from './useHost'

const nodeTypes = { card: Card },
  edgeTypes = { wire: Wire }
type Props = {
  host: Host
  g: Graph
  layout: LayoutState
  title: string
  focus?: { pluginId: string; nonce: string }
  open: (id: string) => void
  setImpacted: (ids: string[]) => void
}
export function Canvas(props: Props) {
  return (
    <ReactFlowProvider key={props.g.subjectId}>
      <Board {...props} />
    </ReactFlowProvider>
  )
}

function Board({ setImpacted, host, g, layout, title, focus, open }: Props) {
  const flow = useReactFlow()
  const initialized = useNodesInitialized()
  const state = useImport(host)
  const [drag, setDrag] = useState(false)
  const [pulling, pull] = useState(false)
  const cancelled = useRef(false)
  const [selection, select] = useState<string>()
  const rows = useMemo(() => directoryRows(g), [g])
  const row = rows.find((r) => r.id === selection)
  const selected = row && !row.missing && !row.diagnostic ? row.id : undefined
  const directory = useDirectoryReturn()
  const resumeButton = useRef<{ index: number; label: string | null }>({ index: -1, label: null })
  const [target, aim] = useState<string>()
  const [unavailable, fail] = useState(false)
  const frame = useRef(0)
  function stopMove() {
    cancelAnimationFrame(frame.current)
    aim(undefined)
    fail(false)
  }

  useEffect(() => {
    if (selection && !row) select(undefined)
  }, [selection, row])

  const [detail, show] = useState<string>()
  const [focusedWire, focusWire] = useState<string>()
  const [focusedPort, focusPort] = useState<string>()
  const [line, setLine] = useState<Link>()
  const [start, setStart] = useState<string>()
  const [replace, setReplace] = useState<Link>()
  const [preview, setPreview] = useState<Plan>()
  const [resume, setResume] = useState<{ start?: string; replace?: Link }>()
  const [impact, setImpact] = useState<Graph>()
  const [pulse, setPulse] = useState<string>()
  const { zoom, x: panX, y: panY } = useViewport()
  const board = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setBounds(entry.contentRect))
    observer.observe(board.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!pulse) return
    const timer = setTimeout(() => setPulse(undefined), 1100)
    return () => clearTimeout(timer)
  }, [pulse])
  const [hint, tell] = useState('')
  const [added, setAdded] = useState<string>()
  useEffect(() => {
    if (!hint || start) return
    const timer = setTimeout(() => tell(''), 3500)
    return () => clearTimeout(timer)
  }, [hint, start])
  const [coords, move] = useState(() => positions(g, layout.current?.nodes ?? {}))
  const ports = useMemo(() => endpoints(g), [g])
  const [measurements, measure] = useState<Record<string, Node['measured']>>({})
  const active = host.view?.contributions.find((x) => x.id === added)
  const locked = !host.writable || host.busy || host.stale
  const back = useRef<HTMLButtonElement>(null)
  function fit() {
    return flow.fitView({
      maxZoom: 1,
      padding: { top: '32px', left: '56px', bottom: '120px', right: '56px' },
    })
  }
  useEffect(() => {
    move((prev) => positions(g, prev))
  }, [g.revision])
  const applied = useRef(-1)
  useEffect(() => {
    if (!initialized || applied.current === layout.reset) return
    applied.current = layout.reset
    const saved = layout.current
    move(positions(g, saved?.nodes ?? {}))
    if (saved && (saved.revision || (layout.current && Object.keys(saved.nodes).length)))
      void flow.setViewport(saved.viewport)
    else fit()
  }, [layout.reset, !!initialized && Object.keys(measurements).length > 0 ? 'ready' : 'loading'])
  function locate(id: string) {
    stopMove()
    select(id)
    setAdded(undefined)
    tell('')
    if (rows.some((r) => r.id === id && !r.missing && !r.diagnostic)) aim(id)
  }
  // A request expires on selection change, manual navigation or loss of the node.
  useLayoutEffect(() => {
    if (!target) return
    if (target !== selected) {
      stopMove()
      return
    }
    const node = flow.getNode(target)
    const size = measurements[target]
    if (!node || !size?.width || !size.height || !bounds.width || !bounds.height) {
      const timer = setTimeout(() => fail(true), 800)
      return () => clearTimeout(timer)
    }
    aim(undefined)
    fail(false)
    const from = flow.getViewport(),
      { x, y } = node.position
    const width = bounds.width - 40,
      height =
        bounds.height -
        20 -
        Math.max(94, (board.current?.querySelector<HTMLElement>('.hint')?.offsetHeight ?? 0) + 32)
    const left = from.x + x * from.zoom,
      top = from.y + y * from.zoom
    if (
      from.zoom >= 0.5 &&
      left >= 20 &&
      top >= 20 &&
      left + size.width * from.zoom <= 20 + width &&
      top + size.height * from.zoom <= 20 + height
    )
      return
    const z = Math.min(1, Math.max(0.85, from.zoom), width / size.width, height / size.height)
    const dx = 20 + (width - size.width * z) / 2 - x * z - from.x,
      dy = 20 + (height - size.height * z) / 2 - y * z - from.y
    const start = performance.now(),
      reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    function step(now: number) {
      const t = reduce ? 1 : 1 - (1 - Math.min(1, (now - start) / 220)) ** 3
      void flow.setViewport({
        x: from.x + dx * t,
        y: from.y + dy * t,
        zoom: from.zoom + (z - from.zoom) * t,
      })
      if (t < 1) frame.current = requestAnimationFrame(step)
    }
    step(start)
  }, [target, selected, measurements, bounds, initialized])
  useLayoutEffect(() => () => cancelAnimationFrame(frame.current), [selected, layout.reset])
  const consumed = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!focus) consumed.current = undefined
    else if (initialized && consumed.current !== focus.nonce) {
      consumed.current = focus.nonce
      locate(focus.pluginId)
      show(focus.pluginId)
      directory.revealOnReturn(focus.pluginId)
    }
  }, [focus, initialized])
  function clear() {
    cancelled.current = true
    pull(false)
    setStart(undefined)
    setReplace(undefined)
    setPreview(undefined)
    setImpact(undefined)
    setLine(undefined)
    show(undefined)
    tell('')
    setResume(undefined)
  }
  function inspect(id: string, l?: Link, fromDirectory = false) {
    if (preview || state.loading) return
    stopMove()
    if (fromDirectory) directory.freezeRail()
    else directory.revealOnReturn(id)
    select(id)
    show(id)
    setLine(l)
    setStart(undefined)
    setReplace(undefined)
    setAdded(undefined)
    tell('')
  }
  function plan(title: string, ...actions: Action[]) {
    if (locked || preview) return
    const buttons = Array.from(document.querySelectorAll('.wide button'))
    resumeButton.current = {
      index: buttons.indexOf(document.activeElement!),
      label: document.activeElement?.textContent ?? null,
    }
    setResume({ start, replace })
    setPulse(undefined)
    setPreview({ title, actions, base: g })
    setStart(undefined)
    setReplace(undefined)
    tell('')
    setAdded(undefined)
  }
  function cancelPlan() {
    setPreview(undefined)
    setImpact(undefined)
    tell('')
    if (preview?.base.revision === g.revision && resume?.start) {
      setStart(resume.start)
      setReplace(resume.replace)
    }
  }
  function done(id?: string, next?: Graph) {
    const wire = preview?.actions.find((a) => a.kind === 'connect')
    const confirmed =
      wire &&
      next?.subjectId === g.subjectId &&
      next.bindings.find((l) => l.from === wire.from && l.to === wire.to)
    if (confirmed) setPulse(linkId(confirmed))
    if (preview || detail) clear()
    setAdded(id)
    tell(wire && !confirmed ? '连接待核对' : '已提交')
  }
  function check(key: string) {
    return start ? mismatch(g, ports, start, key, replace) : ''
  }
  function connect(a: string, b: string) {
    const why = mismatch(g, ports, a, b, replace)
    if (why) {
      tell(why)
      setStart(a)
      return
    }
    const [from, to] = ports.get(a)?.direction === 'output' ? [a, b] : [b, a]
    const action = { kind: 'connect', from, to }
    if (replace) plan('确认改接', { ...replace, kind: 'disconnect' }, action)
    else plan('确认连接', action)
  }
  function pick(key: string) {
    if (preview || locked || state.loading) return
    setPulse(undefined)
    if (!start && !detail) directory.freezePort()
    if (start === key) {
      clear()
      return
    }
    if (start) connect(start, key)
    else {
      setStart(key)
      tell('')
      setAdded(undefined)
    }
  }
  function portName(key: string) {
    const id = owner(key)
    const name = g.packages.find((p) => p.manifest.pluginId === id)?.manifest.name ?? '管理台'
    const contract = ports.get(key)?.contract
    const duplicate = g.packages.some((p) => p.manifest.name === name && p.manifest.pluginId !== id)
    const samePort = [...ports].some(
      ([other, p]) => key !== other && owner(other) === id && p.contract === contract,
    )
    return [
      name,
      duplicate && id,
      contract && portDisplay(contract).short,
      samePort && key.slice(id.length + 1),
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const candidate = g.packages.find(
    (p) =>
      !p.conflict &&
      nodeId(p) === selected &&
      (!p.installed || !p.trusted || p.digest !== p.installedDigest),
  )
  const wide = !!(detail || preview || (start && !pulling))
  const mode = preview ? 'plan' : start && !pulling ? 'ports' : detail ? 'details' : 'directory'
  const lastMode = useRef('directory')
  useLayoutEffect(() => {
    const previous = lastMode.current
    lastMode.current = mode
    if (mode === previous) return
    if (wide) {
      const trigger =
        previous === 'plan' && !preview
          ? document.querySelectorAll<HTMLButtonElement>('.wide button')[resumeButton.current.index]
          : null
      if (trigger && trigger.textContent === resumeButton.current.label) trigger.focus()
      else if (navigator.userActivation?.hasBeenActive !== false)
        back.current?.focus({ preventScroll: true })
      return
    }
    directory.restore()
  }, [mode])
  const original = useRef<string | undefined>(undefined)
  function locateOriginal(id: string) {
    original.current = id
    locate(id)
  }
  useEffect(() => {
    if (!state.item) return
    if (state.item.outcome === 'committed') done(state.item.contributionId)
    if (state.item.outcome === 'locate' && state.item.pluginId) locateOriginal(state.item.pluginId)
    state.receive(undefined)
  }, [state.item])
  // Wait until the modal has released focus. A filtered-out target stays filtered.
  useEffect(() => {
    if (state.item || !original.current) return
    const id = original.current
    original.current = undefined
    directory.reveal(id)
  }, [state.item])
  const internal = useRef(false)
  const accepting = !wide && !locked && !state.manual && !state.item && !state.loading && !pulling
  useEffect(() => {
    if (!accepting) setDrag(false)
    function begin() {
      internal.current = true
      setDrag(false)
    }
    function end() {
      internal.current = false
      setDrag(false)
    }
    function guard(e: DragEvent) {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
      if (e.type === 'drop') end()
    }
    window.addEventListener('dragstart', begin, true)
    window.addEventListener('dragend', end)
    window.addEventListener('blur', end)
    window.addEventListener('drop', guard)
    window.addEventListener('dragover', guard)
    document.addEventListener('visibilitychange', end)
    return () => {
      window.removeEventListener('dragstart', begin, true)
      window.removeEventListener('dragend', end)
      window.removeEventListener('blur', end)
      window.removeEventListener('drop', guard)
      window.removeEventListener('dragover', guard)
      document.removeEventListener('visibilitychange', end)
    }
  }, [accepting])
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape' && drag) {
        setDrag(false)
        return
      }
      if (
        e.key === 'Escape' &&
        !state.item &&
        !state.manual &&
        !document.querySelector('dialog[open]') &&
        !host.busy
      )
        preview ? cancelPlan() : clear()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [drag, preview, detail, start, state.item, state.manual, host.busy, g.revision])
  const reviewing = preview && preview.base.revision === g.revision && !host.stale
  const after = reviewing ? impact : undefined
  const delta = useMemo(() => wireChanges(g, after), [g, after])
  const affected = [
    ...g.bindings,
    ...(after?.bindings.filter((l) => delta.get(linkId(l)) === 'added') ?? []),
  ].filter((l) => delta.has(linkId(l)))
  const sources = new Set(affected.map((l) => owner(l.from)))
  const targets = new Set(affected.map((l) => owner(l.to)))
  useEffect(() => {
    if (!after) return
    const next = pages(after, host)
    setImpacted([...pages(g, host).keys()].filter((id) => !next.has(id)))
    return () => setImpacted([])
  }, [after, setImpacted])
  const list = [g.console.pluginId, ...g.packages.map(nodeId)]
  const nodes = list.map((id, i) => ({
    id,
    type: 'card',
    position: coords[id] ?? { x: 0, y: 0 },
    dragHandle: '.head',
    measured: measurements[id],
    data: {
      pkg: i ? g.packages[i - 1] : undefined,
      graph: g,
      selected: !preview && selected === id,
      impact: sources.has(id) ? 'origin' : targets.has(id) ? 'destination' : '',
      start,
      check,
      pick,
      detail: inspect,
      hint: tell,
      focusPort,
    },
  }))
  function changes(batch: NodeChange[]) {
    const sizes = batch.filter((x) => x.type === 'dimensions')
    if (sizes.length)
      measure((prev) => ({
        ...prev,
        ...Object.fromEntries(sizes.map((x) => [x.id, x.dimensions])),
      }))
    const moves = batch.filter((x) => x.type === 'position' && x.position)
    if (moves.length) {
      const next = Object.fromEntries(
        moves.flatMap((x) => (x.type === 'position' && x.position ? [[x.id, x.position]] : [])),
      )
      move((prev) => ({ ...prev, ...next }))
      if (moves.some((x) => x.type === 'position' && !x.dragging))
        layout.update({ nodes: { ...coords, ...next }, viewport: flow.getViewport() })
    }
  }
  const outside = affected.some((l) =>
    [owner(l.from), owner(l.to)].some((id) => {
      const size = measurements[id],
        pos = coords[id]
      if (!pos || !size?.width || !size.height) return true
      const left = panX + pos.x * zoom,
        top = panY + pos.y * zoom
      return (
        left < 0 ||
        top < 0 ||
        left + size.width * zoom > bounds.width ||
        top + size.height * zoom > bounds.height
      )
    }),
  )
  const links = useMemo(
    () => [
      ...g.bindings,
      ...(after?.bindings.filter((l) => delta.get(linkId(l)) === 'added') ?? []),
    ],
    [g, after, delta],
  )
  const paths = useMemo(() => {
    const boxes = [],
      terminals = []
    for (const [id, position] of Object.entries(coords)) {
      const size = measurements[id]
      const node = flow.getInternalNode(id)
      if (!size?.width || !size.height || !node) continue
      boxes.push({ ...position, width: size.width, height: size.height })
      const handles = node.internals.handleBounds
      for (const h of [...(handles?.source ?? []), ...(handles?.target ?? [])]) {
        if (h.id)
          terminals.push({
            key: h.id,
            x: position.x + h.x + (h.type === 'source' ? h.width : 0),
            y: position.y + h.y + h.height / 2,
          })
      }
    }
    return routeWires(boxes, terminals, links)
  }, [coords, measurements, links, flow, initialized])
  const edges: Edge[] = links.map((l) => {
    const change = delta.get(linkId(l))
    const route = paths.get(linkId(l))
    const source = owner(l.from),
      target = owner(l.to)
    const port = focusedPort ?? start
    const chosen = focusedWire ?? (line && linkId(line))
    const emphasize = after
      ? !!change
      : port
        ? port === l.from || port === l.to
        : chosen
          ? chosen === linkId(l)
          : selected === source || selected === target
    const dimmed = !emphasize && !!(delta.size || port || chosen || selected)
    const stroke =
      change === 'removed' || change === 'inactive'
        ? '#b53463'
        : change
          ? '#4f46d5'
          : emphasize
            ? '#5255df'
            : '#818cf8'
    return {
      id: linkId(l),
      // A crossing can consume the entire hit target of a short branch.
      // Draw its stroke and interaction area above the longer through lanes.
      zIndex:
        focusedWire === linkId(l) ? 3 : route?.short ? 2 : emphasize || pulse === linkId(l) ? 1 : 0,
      ariaLabel:
        (change
          ? { added: '拟新增', removed: '拟断开', activated: '将生效', inactive: '将失效' }[
              change
            ] + ' '
          : '') + linkId(l),
      domAttributes: {
        onFocus: () => focusWire(linkId(l)),
        onBlur: () => focusWire(undefined),
        onKeyDown: (event: React.KeyboardEvent<SVGGElement>) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            inspect(source, l)
          }
        },
      },
      source,
      target,
      sourceHandle: l.from,
      targetHandle: l.to,
      type: 'wire',
      data: { pulse: pulse === linkId(l), change, route },
      style: {
        stroke,
        opacity: dimmed ? 0.27 : 1,
        strokeWidth: change || emphasize ? 4 : 2.5,
        strokeDasharray:
          change === 'added' ? `${8 / Math.min(1, zoom)} ${5 / Math.min(1, zoom)}` : undefined,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: change && route?.join ? '#656ae1' : stroke,
        width: change || emphasize ? 8 : 12,
        height: change || emphasize ? 8 : 12,
      },
      label:
        change === 'inactive'
          ? '将失效'
          : !change && (!live(g, l.from) || !live(g, l.to))
            ? '已绑定，未生效'
            : undefined,
    }
  })
  function offerDrop(e: React.DragEvent) {
    if (internal.current || !e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    const allowed = accepting && !document.querySelector('dialog[open]')
    e.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
    setDrag(allowed)
  }
  function saveView() {
    layout.update({ viewport: flow.getViewport(), nodes: coords })
  }
  return (
    <div className="canvas">
      <div className="bar line">
        <div className="actions">
          <h1>{title}</h1>
          <small>
            装配 r{g.revision}　│　{g.bindings.length} 条绑定
          </small>
        </div>
        {host.writable ? layout.controls : <small>只读 · 未连接管理端口</small>}
      </div>
      <div
        className={'work ' + (drag ? 'dragging' : '')}
        onDragEnter={offerDrop}
        onDragOver={offerDrop}
        onDragLeave={(e) => {
          if (
            !(e.relatedTarget instanceof globalThis.Node) ||
            !e.currentTarget.contains(e.relatedTarget)
          )
            setDrag(false)
        }}
        onDrop={(e) => {
          setDrag(false)
          if (internal.current || !e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          if (!accepting || document.querySelector('dialog[open]')) return
          const files = Array.from(e.dataTransfer.items).filter((f) => f.kind === 'file')
          if (files.length !== 1) return state.setProgress('一次请拖入一个文件夹')
          let entry
          try {
            entry = files[0].webkitGetAsEntry?.()
          } catch {
            entry = null
          }
          if (!entry?.isDirectory) return state.setProgress('请拖入完整文件夹，或选择文件夹')
          void state.start(entry)
        }}
      >
        {host.writable && (
          <FolderDrop state={state} active={drag && accepting} finish={() => setDrag(false)} />
        )}
        {drag && accepting && (
          <div className="dropTarget">
            <div>
              <CloudUpload />
              松开以检查插件文件夹<small>一次一个文件夹 · 确认前不会安装</small>
            </div>
          </div>
        )}
        <div
          ref={directory.rail}
          className="rail directory"
          hidden={wide}
          onFocusCapture={(e) => directory.remember(e.target)}
          onClickCapture={(e) => {
            const row = (e.target as Element).closest<HTMLElement>('.leaf')
            if (row) directory.remember(row)
          }}
        >
          <Directory
            rows={rows}
            feedback={state.progress}
            hidden={wide}
            selected={row?.id}
            locate={locate}
            inspect={(id) => inspect(id, undefined, true)}
            choose={() => state.chooser.current?.click()}
            rescan={state.rescan}
            scanning={state.scanning}
            scanFailed={state.scanFailed}
            locked={locked || state.loading}
          />
          {host.writable && <ImportButtons state={state} host={host} />}
        </div>
        {wide && (
          <div className="rail wide">
            <button className="plain" ref={back} disabled={host.busy} onClick={clear}>
              <ArrowLeft />
              返回目录
            </button>
            {preview ? (
              <>
                <h2>变更预览</h2>
                <Preview
                  host={host}
                  plan={preview}
                  compact={!!after && !outside && preview.actions.some((a) => a.from && a.to)}
                  onImpact={setImpact}
                  onRebase={(base) => setPreview({ ...preview, base })}
                  cancel={cancelPlan}
                  done={done}
                />
              </>
            ) : start ? (
              <div className="stack candidates">
                <h2>{replace ? '改接' : '选择端口'}</h2>
                <strong>{portName(start)}</strong>
                <Info title="端口标识">
                  {[...ports.keys()].map((k) => (
                    <p key={k}>
                      {portName(k)}
                      <br />
                      <code>
                        {k} · {ports.get(k)?.contract}
                      </code>
                    </p>
                  ))}
                </Info>
                {[...ports.keys()]
                  .filter((k) => k !== start)
                  .sort((a, b) => Number(!!check(a)) - Number(!!check(b)))
                  .map((k) => (
                    <button key={k} className={check(k) ? '' : 'sel'} onClick={() => pick(k)}>
                      {portName(k)}
                      <small>{check(k) || '可连接'}</small>
                    </button>
                  ))}
              </div>
            ) : (
              <Details
                locked={locked || state.loading}
                g={g}
                id={detail!}
                only={line}
                pick={pick}
                plan={plan}
                install={state.setItem}
                rewire={(l, k) => {
                  setReplace(l)
                  setStart(k)
                }}
              />
            )}
          </div>
        )}
        <div className="board" ref={board}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={(batch) => changes(batch.toArray())}
            minZoom={0.05}
            maxZoom={8}
            nodesDraggable={host.writable && !!host.view?.layout && !layout.saving}
            nodesConnectable={!preview && !locked && !state.loading}
            deleteKeyCode={null}
            onNodeDragStart={stopMove}
            onNodeDragStop={(_, n) =>
              layout.update({
                nodes: { ...coords, [n.id]: n.position },
                viewport: flow.getViewport(),
              })
            }
            onMoveStart={(e) => {
              if (e) stopMove()
            }}
            onMoveEnd={(event, viewport) => {
              if (event && !layout.saving) layout.update({ viewport, nodes: coords })
            }}
            onPaneClick={() => {
              if (!preview) {
                stopMove()
                clear()
                select(undefined)
              }
            }}
            onNodeClick={(event, node) => {
              if (!(event.target as Element).closest('button,.port')) inspect(node.id)
            }}
            onEdgeClick={(_, e) =>
              inspect(e.source, { from: e.sourceHandle!, to: e.targetHandle! })
            }
            onConnectStart={(_, p) => {
              if (!detail) directory.freezePort()
              setPulse(undefined)
              cancelled.current = false
              pull(true)
              setStart(p.handleId ?? undefined)
              setAdded(undefined)
              tell('')
            }}
            onConnectEnd={(_, c) => {
              pull(false)
              if (cancelled.current) return
              const a = c.fromHandle?.id,
                b = c.toHandle?.id
              if (a && b && c.isValid) connect(a, b)
              else if (a && b) {
                setStart(a)
                tell(mismatch(g, ports, a, b, replace))
              } else if (!b) {
                setStart(undefined)
                tell('')
              }
            }}
            connectionRadius={22 / zoom}
            isValidConnection={(c) =>
              !!c.sourceHandle &&
              !!c.targetHandle &&
              !mismatch(g, ports, c.sourceHandle, c.targetHandle, replace)
            }
            connectionLineStyle={{ stroke: '#615ee4', strokeWidth: 3 }}
            connectOnClick={false}
          >
            <Background gap={20} size={1} color="#c3cbe3" />
          </ReactFlow>
          <div className="tools actions">
            <button
              aria-label="缩小"
              onClick={() => {
                stopMove()
                void flow.zoomOut().then(saveView)
              }}
            >
              <Minus />
            </button>
            <Zoom />
            <button
              aria-label="放大"
              onClick={() => {
                stopMove()
                void flow.zoomIn().then(saveView)
              }}
            >
              <Plus />
            </button>
            <button
              onClick={() => {
                stopMove()
                void fit().then(saveView)
              }}
            >
              <Maximize />
              适应视图
            </button>
          </div>
          {(hint || active || (selected && !wide)) && (
            <div className="hint actions" role="status">
              {hint}
              {active && <button onClick={() => open(active.id)}>打开{active.label}</button>}
              {selected && !wide && !hint && !active && (
                <>
                  <bdi className="clip">{row?.title}</bdi>
                  {row?.pkg && <Flag pkg={row.pkg} />}
                  {unavailable && (
                    <>
                      暂时无法定位节点<button onClick={() => locate(selected)}>重新定位</button>
                    </>
                  )}
                </>
              )}
              {candidate && !wide && !hint && !active && (
                <button
                  disabled={locked || state.loading}
                  className="primary"
                  onClick={() => state.setItem(candidate)}
                >
                  核对安装与授权
                </button>
              )}
              {selected && !wide && !active && !hint && (
                <button onClick={() => inspect(selected, undefined, true)}>查看详情</button>
              )}
            </div>
          )}
        </div>
      </div>
      {state.manual && <Manual host={host} state={state} />}
    </div>
  )
}

function Zoom() {
  return <span>{Math.round(useViewport().zoom * 100)}%</span>
}
