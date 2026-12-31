import { linkId, type Link, type Point } from './graph'

type Box = Point & { width: number; height: number }
type Terminal = Point & { key: string }
export type WireRoute = { points: Point[]; fork?: Point; join?: Point }

// Route in flow coordinates. A step separates neighbouring tracks, independent
// of the viewport. Costs prefer short runs, then bends over sharing a track.
export function routeWires(boxes: Box[], terminals: Terminal[], links: Link[]) {
  const paths = new Map<string, WireRoute>()
  if (!boxes.length) return paths
  const left = Math.min(...boxes.map((b) => b.x)) - 200
  const top = Math.min(...boxes.map((b) => b.y)) - 120
  const width = Math.max(...boxes.map((b) => b.x + b.width)) - left + 200
  const height = Math.max(...boxes.map((b) => b.y + b.height)) - top + 120
  const step = Math.max(17, width / 200, height / 200)
  const cols = Math.ceil(width / step),
    rows = Math.ceil(height / step)
  const size = cols * rows
  const blocked = new Uint8Array(size)
  const reserved = new Uint8Array(size)
  const used = new Uint8Array(size)
  const point = (i: number) => ({ x: left + (i % cols) * step, y: top + Math.floor(i / cols) * step })
  for (const box of boxes) {
    const x = Math.ceil((box.x - 14 - left) / step)
    const end = Math.floor((box.x + box.width + 14 - left) / step)
    for (let y = Math.ceil((box.y - 14 - top) / step); y <= (box.y + box.height + 14 - top) / step; y++)
      blocked.fill(1, y * cols + x, y * cols + end + 1)
  }
  const ports = new Map(terminals.map((t) => [t.key, t]))
  const peers = new Map<string, string[]>()
  for (const { from, to } of links) {
    for (const [a, b] of [
      [from, to],
      [to, from],
    ]) {
      if (!ports.has(a) || !ports.has(b)) continue
      const list = peers.get(a) ?? []
      list.push(b)
      peers.set(a, list)
    }
  }
  for (const list of peers.values()) list.sort((a, b) => ports.get(a)!.y - ports.get(b)!.y)
  // Only identical port keys share a trunk. Leave space for a distinct
  // branch before the grid and shorten the trunk near a moved neighbour.
  function exit(t: Terminal, peer: string, direction: number) {
    const list = peers.get(t.key)!
    let reach = list.length > 1 ? 88 : 36
    for (const box of boxes) {
      if (t.y < box.y - 24 || t.y > box.y + box.height + 24) continue
      const gap = direction > 0 ? box.x - t.x : t.x - box.x - box.width
      if (gap > 0) reach = Math.min(reach, gap * 0.4)
    }
    const hub = list.length > 1 ? { x: t.x + direction * reach * 0.72, y: t.y } : undefined
    const offset = list.indexOf(peer) - (list.length - 1) / 2
    const x = Math.round((t.x + direction * reach - left) / step)
    const center = Math.round((t.y - top) / step)
    const y = Math.max(0, Math.min(rows - 1, center + Math.sign(offset) * Math.ceil(Math.abs(offset))))
    const cell = y * cols + x
    // Keep routes out of the approach to other ports and branches.
    const origin = Math.round((t.x - left) / step)
    for (let row = Math.min(center, y); row <= Math.max(center, y); row++)
      for (let col = Math.min(origin, x); col <= Math.max(origin, x); col++)
        reserved[row * cols + col] = 1
    return { cell, hub }
  }

  // Two states per grid point retain the incoming axis for the bend cost.
  function search(start: number, end: number) {
    const cost = new Int32Array(2 * size).fill(0x7fffffff)
    const prev = new Int32Array(2 * size).fill(-1)
    const buckets: number[][] = [[start * 2]]
    cost[start * 2] = 0
    for (let score = 0; score < buckets.length; score++) {
      const queue = buckets[score]
      while (queue?.length) {
        const state = queue.pop()!
        if (cost[state] !== score) continue
        const i = state >> 1
        if (i === end) {
          const points: Point[] = []
          let outgoing = -1
          for (let k = state; k >= 0; k = prev[k]) {
            const cell = k >> 1
            used[cell] |= 1 << (k & 1)
            if (prev[k] >= 0) used[prev[k] >> 1] |= 1 << (k & 1)
            if (prev[k] < 0 || outgoing !== (k & 1)) points.push(point(cell))
            outgoing = k & 1
          }
          return points.reverse()
        }
        for (const d of [1, -1, cols, -cols]) {
          const j = i + d,
            axis = Math.abs(d) === 1 ? 0 : 1
          if (d === -1 && (i === start || j === end)) continue
          if (j < 0 || j >= size || (axis === 0 && Math.abs((i % cols) - (j % cols)) > 1) || blocked[j])
            continue
          const next = j * 2 + axis
          const penalty = used[j] & (1 << axis) ? 18 : used[j] ? 2 : 0
          const value =
            score + 1 + (reserved[j] && j !== end ? 30 : 0) + ((state & 1) !== axis ? 2 : 0) + penalty
          if (value >= cost[next]) continue
          cost[next] = value
          prev[next] = state
          ;(buckets[value] ??= []).push(next)
        }
      }
    }
    return []
  }
  // Reserve every approach before routing. Give local links the first choice of lanes.
  const lanes = []
  for (const l of links) {
    const a = ports.get(l.from),
      b = ports.get(l.to)
    if (!a || !b) continue
    const start = exit(a, b.key, 1),
      end = exit(b, a.key, -1)
    lanes.push({ l, start, end, distance: Math.abs(a.x - b.x) + Math.abs(a.y - b.y) })
  }
  for (const { l, start, end } of lanes.sort((a, b) => a.distance - b.distance)) {
    const points = search(start.cell, end.cell)
    if (points.length) paths.set(linkId(l), { points, fork: start.hub, join: end.hub })
  }
  return paths
}

// Keep exact straight runs through both junctions. The visible path and
// animation span the binding, while pointer selection stops at the junctions.
export function wirePaths(source: Point, target: Point, route: WireRoute) {
  const { fork, join, points } = route
  const start = fork ?? source,
    end = join ?? target
  const branch = rounded([start, ...points, end])
  const path =
    (fork ? `M${source.x} ${source.y} L` : 'M') + branch + (join ? ` L${target.x} ${target.y}` : '')
  return { path, branch: 'M' + branch }
}

function rounded(points: Point[]) {
  const [start] = points
  const end = points[points.length - 1]
  let path = start.x + ' ' + start.y
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]
    const toward = (q: Point) => {
      const dx = q.x - p.x,
        dy = q.y - p.y
      const t = Math.min(0.45, 12 / Math.hypot(dx, dy))
      return p.x + dx * t + ' ' + (p.y + dy * t)
    }
    path += ' L' + toward(points[i - 1]) + ' Q' + p.x + ' ' + p.y + ' ' + toward(points[i + 1])
  }
  return path + ' L' + end.x + ' ' + end.y
}
