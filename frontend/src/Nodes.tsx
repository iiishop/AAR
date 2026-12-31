import {
  Handle,
  Position,
  BaseEdge,
  getBezierPath,
  type EdgeProps,
  type NodeProps,
  type Node,
} from '@xyflow/react'
import {
  Box,
  CircleAlert,
  CircleCheck,
  FolderSearch,
  RotateCcw,
  TriangleAlert,
  Unlink,
  Server,
  Puzzle,
} from 'lucide-react'
import { portDisplay } from './capabilities'
import { type Package, type Graph, type Port, type Part, reason } from './graph'

export function Flag({ pkg: p }: { pkg: Package }) {
  const [Icon, label, style] = p.conflict
    ? ([TriangleAlert, '冲突', 'error'] as const)
    : p.fault
      ? ([CircleAlert, '故障', 'error'] as const)
      : p.pendingRestart
        ? ([RotateCcw, '待重启', 'why'] as const)
        : p.enabled && p.trusted
          ? ([CircleCheck, '已启用', 'ok'] as const)
          : p.installed
            ? ([Box, '已安装', 'idle'] as const)
            : ([FolderSearch, '已发现', 'idle'] as const)
  return (
    <span className={'flag ' + style}>
      <Icon />
      {label}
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
          onFocus={() => why && hint(why)}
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
    <div className={'node ' + (!p ? 'host ' : '') + (selected ? 'selected' : '') + ' ' + data.impact}>
      <div className="head actions">
        <div className="logo">{p ? <Puzzle /> : <Server />}</div>
        <div className="name">
          <button className="plain nodrag" onClick={() => detail(id)} title={p?.manifest.name}>
            {p?.manifest.name ?? '管理台'}
          </button>
          {p && g.packages.some((other) => other !== p && other.manifest.name === p.manifest.name) && (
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
  const back = x >= u
  const turn = Number(data?.turn)
  const radius = 16
  const lane = Number(data?.lane ?? 0) * 8
  const [curve, cx, cy] = getBezierPath(props)
  const path = back
    ? [
        'M',
        x,
        y,
        'h',
        radius + lane,
        'q',
        radius,
        0,
        radius,
        radius,
        'V',
        turn - radius,
        'q',
        0,
        radius,
        -radius,
        radius,
        'H',
        u - radius - lane,
        'q',
        -radius,
        0,
        -radius,
        -radius,
        'V',
        v + radius,
        'q',
        0,
        -radius,
        radius,
        -radius,
        'H',
        u,
      ].join(' ')
    : curve
  return (
    <>
      <BaseEdge
        path={path}
        style={style}
        markerEnd={markerEnd}
        interactionWidth={18}
        label={props.label}
        labelStyle={{ fontSize: 12, fill: '#8c4a0c' }}
        labelX={(x + u) / 2}
        labelY={back ? turn : (y + v) / 2}
      />
      {data?.pulse ? <path d={path} pathLength={1} className="wireSuccess" aria-hidden="true" /> : null}
      {data?.change ? <path d={path} pathLength={1} className="wireTrace" aria-hidden="true" /> : null}
      {data?.change === 'removed' && (
        <g
          className="cutMark"
          transform={`translate(${back ? x + 32 + lane : cx} ${back ? y + 32 : cy})`}
          pointerEvents="none"
        >
          <circle r="18" fill="#fff1f5" stroke="#b53463" strokeWidth="2" />
          <Unlink x={-11} y={-11} color="#a52650" />
        </g>
      )}
    </>
  )
}
