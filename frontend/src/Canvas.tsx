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
import { Maximize, Plus, Minus, ArrowLeft } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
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
import { Card, Wire } from './Nodes'
import { Directory, Details } from './Directory'
import { ImportButtons, Installer, useImport } from './Install'
import { Preview, type Plan } from './Preview'
import type { Host } from './useHost'

const nodeTypes = { card: Card },
  edgeTypes = { wire: Wire }
type Props = {
  host: Host
  g: Graph
  layout: LayoutState
  title: string
  focus?: string
  open: (id: string) => void
}
export function Canvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  )
}

function Board({ host, g, layout, title, focus, open }: Props) {
  const flow = useReactFlow()
  const initialized = useNodesInitialized()
  const state = useImport(host)
  const [drag, setDrag] = useState(false)
  const [pulling, pull] = useState(false)
  const cancelled = useRef(false)
  const [selected, select] = useState<string>()
  const [detail, show] = useState<string>()
  const [line, setLine] = useState<Link>()
  const [start, setStart] = useState<string>()
  const [replace, setReplace] = useState<Link>()
  const [preview, setPreview] = useState<Plan>()
  const [rebased, setRebased] = useState<number>()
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
  const active = host.view?.ports?.contributions.find((x) => x.id === added)
  const locked = host.busy || host.stale
  const priorFocus = useRef<HTMLElement | null>(null)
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
  const inventory = g.packages.map(nodeId).join('|')
  const previous = useRef(inventory)
  useEffect(() => {
    if (!initialized || inventory === previous.current) return
    previous.current = inventory
    if (!layout.current?.revision && !Object.keys(layout.current?.nodes ?? {}).length) void fit()
  }, [initialized, inventory])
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
    select(id)
    setAdded(undefined)
    tell('')
    priorFocus.current = document.activeElement as HTMLElement
    const node = flow.getNode(id)
    if (!node) {
      show(id)
      return
    }
    const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 300
    void flow.fitView({ nodes: [node], maxZoom: 1, padding: 0.2, duration })
  }
  useEffect(() => {
    if (focus && initialized) {
      locate(focus)
      show(focus)
    }
  }, [focus, initialized])
  function clear() {
    cancelled.current = true
    pull(false)
    setStart(undefined)
    setReplace(undefined)
    setPreview(undefined)
    setLine(undefined)
    show(undefined)
    tell('')
    requestAnimationFrame(() => priorFocus.current?.focus())
  }
  function inspect(id: string, l?: Link) {
    if (preview) return
    priorFocus.current = document.activeElement as HTMLElement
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
    select(undefined)
    setRebased(undefined)
    setPreview({ title, actions, base: g })
    setStart(undefined)
    setReplace(undefined)
    tell('')
    setAdded(undefined)
  }
  function done(id?: string) {
    clear()
    setAdded(id)
    tell(id ? '' : '已提交')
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
    if (preview || locked) return
    if (!start) priorFocus.current = document.activeElement as HTMLElement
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
  const wide = !!(detail || preview || (start && !pulling))
  useEffect(() => {
    if (preview || (detail && !start)) back.current?.focus()
    function escape(e: KeyboardEvent) {
      if (
        e.key === 'Escape' &&
        !state.item &&
        !state.manual &&
        !document.querySelector('dialog[open]') &&
        !host.busy
      )
        clear()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [preview, detail, start, state.item, state.manual, host.busy])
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
      selected: selected === id,
      start,
      check,
      pick,
      detail: inspect,
      hint: tell,
    },
  }))
  function changes(batch: NodeChange[]) {
    const sizes = batch.filter((x) => x.type === 'dimensions')
    if (sizes.length)
      measure((prev) => ({ ...prev, ...Object.fromEntries(sizes.map((x) => [x.id, x.dimensions])) }))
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
  const bottom = Math.max(...nodes.map((n) => n.position.y + (n.measured?.height ?? 0)))
  const planned =
    preview && (rebased ?? preview.base.revision) === g.revision && !host.stale
      ? preview.actions.filter((a) => a.kind === 'connect').map((a) => ({ from: a.from!, to: a.to! }))
      : []
  const edges: Edge[] = [
    ...g.bindings,
    ...planned.filter(
      (p) => !g.bindings.some((l) => linkId(l) === linkId(p)) && ports.has(p.from) && ports.has(p.to),
    ),
  ].map((l, i) => {
    const draft =
      preview &&
      (rebased ?? preview?.base.revision) === g.revision &&
      !host.stale &&
      preview.actions.some((a) => a.from === l.from && a.to === l.to)
    const source = owner(l.from),
      target = owner(l.to)
    const stroke = draft ? '#d97706' : selected === source || selected === target ? '#5255df' : '#818cf8'
    return {
      id: linkId(l),
      ariaLabel: linkId(l),
      domAttributes: {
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
      data: { turn: bottom + 32 + (i % 4) * 10, lane: i % 4 },
      style: { stroke, strokeWidth: 2.3, strokeDasharray: draft ? '8 5' : undefined },
      markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
      label: !draft && (!live(g, l.from) || !live(g, l.to)) ? '已绑定，未生效' : undefined,
    }
  })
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
        {layout.controls}
      </div>
      <div
        className={'work ' + (drag ? 'dragging' : '')}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setDrag(true)
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Element)) setDrag(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDrag(false)
          if (preview || host.busy) return
          clear()
          const files = Array.from(e.dataTransfer.items).filter((f) => f.kind === 'file')
          if (files.length !== 1) {
            state.setProgress('一次请拖入一个文件夹')
            return
          }
          void state.start(files[0].webkitGetAsEntry?.() ?? null)
        }}
      >
        <div className="rail" hidden={wide}>
          <Directory
            g={g}
            selected={selected}
            locate={locate}
            rescan={() => host.run('host/rescan', {})}
            locked={locked}
          />
          <ImportButtons state={state} host={host} />
        </div>
        {wide && (
          <div className="rail wide">
            <button className="plain" ref={back} disabled={host.busy} onClick={clear}>
              <ArrowLeft />
              返回目录
            </button>
            {preview ? (
              <Preview host={host} plan={preview} onRebase={setRebased} cancel={clear} done={done} />
            ) : start ? (
              <div className="stack candidates">
                <h2>{replace ? '改接' : '选择端口'}</h2>
                <strong>{portName(start)}</strong>
                <details>
                  <summary>端口标识</summary>
                  {[...ports.keys()].map((k) => (
                    <p key={k}>
                      {portName(k)}
                      <br />
                      <code>
                        {k} · {ports.get(k)?.contract}
                      </code>
                    </p>
                  ))}
                </details>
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
        <div className="board">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={(batch) => changes(batch.toArray())}
            minZoom={0.05}
            maxZoom={8}
            nodesDraggable={!layout.saving}
            nodesConnectable={!preview && !locked}
            deleteKeyCode={null}
            onNodeDragStop={(_, n) =>
              layout.update({ nodes: { ...coords, [n.id]: n.position }, viewport: flow.getViewport() })
            }
            onMoveEnd={(event, viewport) => {
              if (event && !layout.saving) layout.update({ viewport, nodes: coords })
            }}
            onPaneClick={() => {
              if (!preview) {
                clear()
                select(undefined)
              }
            }}
            onEdgeClick={(_, e) => inspect(e.source, { from: e.sourceHandle!, to: e.targetHandle! })}
            onConnectStart={(_, p) => {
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
              if (a && b) connect(a, b)
              else if (!b) {
                setStart(undefined)
                tell('')
              }
            }}
            connectOnClick={false}
          >
            <Background gap={20} size={1} color="#c3cbe3" />
          </ReactFlow>
          <div className="tools actions">
            <button aria-label="缩小" onClick={() => flow.zoomOut().then(saveView)}>
              <Minus />
            </button>
            <Zoom />
            <button aria-label="放大" onClick={() => flow.zoomIn().then(saveView)}>
              <Plus />
            </button>
            <button
              onClick={() => {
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
              {selected && !wide && <button onClick={() => inspect(selected)}>查看详情</button>}
            </div>
          )}
        </div>
      </div>
      {(state.item || state.manual) && (
        <Installer host={host} state={state} done={done} locate={locate} />
      )}
    </div>
  )
}

function Zoom() {
  return <span>{Math.round(useViewport().zoom * 100)}%</span>
}
