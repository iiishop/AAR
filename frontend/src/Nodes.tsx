import {
  Handle,
  Position,
  BaseEdge,
  getSmoothStepPath,
  type EdgeProps,
  type NodeProps,
  type Node,
} from '@xyflow/react'
import {
  CirclePause,
  ShieldQuestion,
  CircleAlert,
  CircleCheck,
  FolderSearch,
  RotateCcw,
  Files,
  Unlink,
  Server,
  Puzzle,
} from 'lucide-react'
import { wirePaths, type WireRoute } from './routing'
import { portDisplay } from './capabilities'
import { type Package, type Graph, type Port, type Part, reason } from './graph'

export function packageStatus(p: Package) {
  const [Icon, label, style] = p.conflict
    ? ([Files, '冲突', 'error'] as const)
    : p.fault
      ? ([CircleAlert, '故障', 'error'] as const)
      : p.pendingRestart
        ? ([RotateCcw, '待重启', 'why'] as const)
        : p.enabled && p.trusted
          ? ([CircleCheck, '已启用', 'ok'] as const)
          : p.installed
            ? p.trusted
              ? ([CirclePause, '已停用', 'idle'] as const)
              : ([ShieldQuestion, '待授权', 'why'] as const)
            : ([FolderSearch, '已发现', 'idle'] as const)
  return { Icon, label, style }
}
export function Flag({ pkg, compact = false }: { pkg: Package; compact?: boolean }) {
  const { Icon, label, style } = packageStatus(pkg)
  return (
    <span className={(compact ? 'state ' : 'flag ') + style}>
      <Icon aria-hidden />
      {compact && label === '已启用' ? null : label}
    </span>
  )
}
type Data = {
  pkg?: Package
  graph: Graph
  selected: boolean
  impact: string
  start?: string
  check: (key: string) => string
  pick: (key: string) => void
  detail: (id: string) => void
  focusPort: (key?: string) => void
  hint: (text: string) => void
}
export function Card({ data, id }: NodeProps<Node<Data>>) {
  const { pkg: p, graph: g, selected, start, check, pick, detail, hint } = data
  const parts = p ? p.manifest.parts : g.console.parts
  function row(part: Part, x: Port) {
    const key = id + '/' + part.id + '/' + x.id
    const { icon: Icon, short } = portDisplay(x.contract)
    const input = x.direction === 'input'
    const count = g.bindings.filter((l) => l.from === key || l.to === key).length
    const gap = g.gaps.find((y) => y.port === key)
    const why = start && start !== key ? check(key) : ''
    const label =
      (input ? '输入' : '输出') +
      ' · ' +
      x.version +
      ' · ' +
      count +
      ' 已绑 / ' +
      x.min +
      '–' +
      (x.max ?? '∞')
    return (
      <div
        key={key}
        className={[
          'port',
          x.direction,
          count ? 'bound' : '',
          start ? (why ? 'dim' : 'match') : '',
        ].join(' ')}
        onMouseEnter={() => why && hint(why)}
        title={why || key}
      >
        <Handle
          type={input ? 'target' : 'source'}
          id={key}
          position={input ? Position.Left : Position.Right}
          className="dot"
        />
        <button
          className="plain nodrag"
          onFocus={() => {
            data.focusPort(key)
            if (why) hint(why)
          }}
          onBlur={() => data.focusPort()}
          onClick={() => pick(key)}
          aria-label={key + ' ' + label + ' · ' + x.contract + ' · ' + short}
          aria-description={
            [gap && '必需，缺 ' + gap.missing + ' · ' + reason(gap.reason), why]
              .filter(Boolean)
              .join(' · ') || undefined
          }
        >
          <code className="portLabel">
            <Icon />
            {short}
            {!x.autoConnect && !count ? ' · 手动' : ''}
          </code>
          <small className="meta">
            {x.contract} · {label}
            {!x.autoConnect && ' · 手动'}
          </small>
          {gap && (
            <small className="why">
              必需，缺 {gap.missing} · {reason(gap.reason)}
            </small>
          )}
        </button>
      </div>
    )
  }
  return (
    <div
      className={'node ' + (!p ? 'host ' : '') + (selected ? 'selected' : '') + ' ' + data.impact}
    >
      <div className="head actions">
        <div className="logo">{p ? <Puzzle /> : <Server />}</div>
        <div className="name">
          <button className="plain nodrag" onClick={() => detail(id)} title={p?.manifest.name}>
            {p?.manifest.name ?? '管理台'}
          </button>
          {p &&
            g.packages.some((other) => other !== p && other.manifest.name === p.manifest.name) && (
              <code title={id}>{p.manifest.pluginId}</code>
            )}
        </div>
        {p ? <Flag pkg={p} /> : <span className="flag">宿主</span>}
      </div>
      {p?.conflict ? (
        <aside>同一 ID 已隔离 · {p.relativePath}</aside>
      ) : (
        parts.map((part) => (
          <div key={part.id}>
            {(parts.length > 1 || p?.parts.find((x) => x.id === part.id)?.fault) && (
              <div className="part line">
                <span>
                  {part.id} · {part.optional ? '可选' : '必需'}
                </span>
                <span>{p?.parts.find((x) => x.id === part.id)?.fault || ''}</span>
              </div>
            )}
            {part.ports.map((x) => row(part, x))}
          </div>
        ))
      )}
    </div>
  )
}
export function Wire(props: EdgeProps) {
  const { sourceX: x, sourceY: y, targetX: u, targetY: v, markerEnd, style, data } = props
  const route = data?.route as WireRoute | undefined
  const { fork, join, points } = route ?? {}
  const source = { x, y },
    target = { x: u, y: v }
  const [fallback, mx, my] = getSmoothStepPath(props)
  const { path, branch, lead, tail } = route
    ? wirePaths(source, target, route)
    : { path: fallback, branch: fallback, lead: null, tail: null }
  const marker = points?.[0] ?? { x: mx, y: my }
  const trunkColor = data?.change ? '#656ae1' : style?.stroke
  return (
    <>
      <path
        d={branch}
        fill="none"
        stroke="#eff4f9"
        strokeWidth={8}
        pointerEvents="none"
        opacity={style?.opacity}
      />
      <BaseEdge
        path={path}
        style={style}
        markerEnd={markerEnd}
        interactionWidth={0}
        pointerEvents="none"
        label={props.label}
        labelStyle={{ fontSize: 12, fill: '#8c4a0c' }}
        labelX={marker.x}
        labelY={marker.y}
      />
      {/* A shared segment has no unique binding. Only the branch receives pointer events. */}
      {[
        { port: source, hub: fork, name: 'fork', trunk: lead, tip: route?.lead?.at(-1) },
        { port: target, hub: join, name: 'join', trunk: tail, tip: route?.tail?.at(-1) },
      ].map(
        ({ port, hub, name, trunk, tip }) =>
          hub && (
            <g key={name} opacity={style?.opacity} pointerEvents="none" className={name}>
              <line
                x1={port.x}
                y1={port.y}
                x2={hub.x}
                y2={hub.y}
                stroke={trunkColor}
                strokeWidth={5}
              />
              {trunk && <path d={'M' + trunk} fill="none" stroke={trunkColor} strokeWidth={5} />}
              <circle cx={tip?.x ?? hub.x} cy={tip?.y ?? hub.y} r={5.5} fill={trunkColor} />
            </g>
          ),
      )}
      <path
        d={branch}
        className="react-flow__edge-interaction"
        fill="none"
        stroke="transparent"
        strokeWidth={15}
        pointerEvents="stroke"
      />
      {data?.pulse ? (
        <path d={path} pathLength={1} className="wireSuccess" aria-hidden="true" />
      ) : null}
      {data?.change ? (
        <path d={path} pathLength={1} className="wireTrace" aria-hidden="true" />
      ) : null}
      {data?.change === 'removed' && (
        <g
          className="cutMark"
          transform={`translate(${marker.x} ${marker.y})`}
          pointerEvents="none"
        >
          <circle r="18" fill="#fff1f5" stroke="#b53463" strokeWidth="2" />
          <Unlink x={-11} y={-11} color="#a52650" />
        </g>
      )}
    </>
  )
}
