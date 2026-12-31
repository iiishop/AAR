import { linkId, type Link, type Point } from './graph'

type Box = Point & { width: number; height: number }
type Terminal = Point & { key: string }
export type WireRoute = {
  points: Point[]
  fork?: Point
  join?: Point
  short: boolean
  lead?: Point[]
  tail?: Point[]
}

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
  // A narrow passage can contain only one unblocked column on the coarse
  // grid. Subdivide just those passages, keeping the other tracks stable.
  const columns = Array.from({ length: Math.ceil(width / step) }, (_, i) => left + i * step)
  const passages = new Set<number>()
  for (const a of boxes)
    for (const b of boxes) {
      const right = a.x + a.width
      const gap = b.x - right
      if (gap <= 16 || gap >= 4 * step || a.y >= b.y + b.height || b.y >= a.y + a.height) continue
      const count = gap >= 36 ? 3 : 1
      const start = columns.findIndex((x) => x > right)
      const end = columns.findIndex((x) => x >= b.x)
      if (start < 0 || end < 0) continue
      const lanes = Array.from({ length: count }, (_, i) => right + ((i + 1) * gap) / (count + 1))
      lanes.forEach((x) => passages.add(x))
      columns.splice(start, end - start, ...lanes)
    }
  function nearest(x: number) {
    const index = columns.findIndex((c) => c >= x)
    if (index < 0) return columns.length - 1
    return index > 0 && x - columns[index - 1] < columns[index] - x ? index - 1 : index
  }
  const cols = columns.length,
    rows = Math.ceil(height / step)
  const size = cols * rows
  const blocked = new Uint8Array(size)
  const reserved = new Uint8Array(size)
  const used = new Uint8Array(size)
  const point = (i: number) => ({ x: columns[i % cols], y: top + Math.floor(i / cols) * step })
  for (const box of boxes) {
    for (let i = 0; i < cols; i++) {
      const margin = passages.has(columns[i]) ? 8 : 14
      if (columns[i] < box.x - margin || columns[i] > box.x + box.width + margin) continue
      for (
        let y = Math.ceil((box.y - 14 - top) / step);
        y <= (box.y + box.height + 14 - top) / step;
        y++
      )
        blocked[y * cols + i] = 1
    }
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
    const x = nearest(t.x + direction * reach)
    const center = Math.round((t.y - top) / step)
    const y = Math.max(0, Math.min(rows - 1, center + Math.sign(offset) * Math.ceil(Math.abs(offset))))
    const cell = y * cols + x
    // Keep routes out of the approach to other ports and branches.
    const origin = nearest(t.x)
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
  for (const { l, start, end, distance } of lanes.sort((a, b) => a.distance - b.distance)) {
    const points = search(start.cell, end.cell)
    if (points.length)
      paths.set(linkId(l), { points, fork: start.hub, join: end.hub, short: distance < 5 * step })
  }
  // Work outwards from either port, after obstacle routing. Only replace
  // parallel approaches. Never move a node or route a branch back to a hub.
  for (const [key, list] of peers) {
    if (list.length < 2) continue
    for (const outgoing of [true, false]) {
      const group = list.flatMap((peer) => {
        const route = paths.get(linkId(outgoing ? { from: key, to: peer } : { from: peer, to: key }))
        if (!route || route.short) return []
        const hub = outgoing ? route.fork : route.join
        if (!hub) return []
        const points = outgoing ? route.points : route.points.slice().reverse()
        return [{ route, hub, points }]
      })
      if (group.length < 2) continue
      // Earlier bundles may already have changed both the trunk and its
      // adjoining branches. Inspect current geometry, not just the grid.
      const members = new Set(group.map((item) => item.route))
      const occupied: Point[][] = []
      for (const { l } of lanes) {
        const route = paths.get(linkId(l))
        if (!route || members.has(route)) continue
        const { fork, join, lead, tail, points } = route
        occupied.push([
          ports.get(l.from)!,
          ...(fork ? [fork] : []),
          ...(lead ?? []),
          ...points,
          ...(tail ?? []).slice().reverse(),
          ...(join ? [join] : []),
          ports.get(l.to)!,
        ])
      }
      bundle(group, outgoing, boxes, occupied)
    }
  }
  return paths
}

type Approach = { route: WireRoute; hub: Point; points: Point[] }
// A perpendicular crossing is fine. A parallel track within the 15-unit
// interaction stroke could select a different binding along the shared run.
function overlapsTrack(a: Point, b: Point, occupied: Point[][]) {
  const axis = a.x === b.x ? 'x' : 'y'
  if (a[axis] !== b[axis]) return false
  const along = axis === 'x' ? 'y' : 'x'
  const start = Math.min(a[along], b[along]),
    end = Math.max(a[along], b[along])
  return occupied.some((path) =>
    path.some((p, i) => {
      const q = path[i + 1]
      return (
        q &&
        Math.abs(p[axis] - a[axis]) < 8 &&
        Math.abs(q[axis] - a[axis]) < 8 &&
        Math.max(p[along], q[along]) > start &&
        Math.min(p[along], q[along]) < end
      )
    }),
  )
}
function bundle(group: Approach[], outgoing: boolean, boxes: Box[], occupied: Point[][]) {
  const dir = outgoing ? 1 : -1
  const hub = group[0].hub
  const clear = (a: Point, b: Point) =>
    !overlapsTrack(a, b, occupied) &&
    !boxes.some(
      (r) =>
        Math.max(a.x, b.x) >= r.x - 8 &&
        Math.min(a.x, b.x) <= r.x + r.width + 8 &&
        Math.max(a.y, b.y) >= r.y - 8 &&
        Math.min(a.y, b.y) <= r.y + r.height + 8,
    )
  // A vertical run may start immediately or after a horizontal approach.
  const turns = group.flatMap((item) => {
    const p = item.points
    const i = p[0].x === p[1]?.x ? 0 : 1
    if (!p[i + 1] || dir * (p[i].x - hub.x) < 10) return []
    return [{ ...item, i, x: p[i].x, y: p[i + 1].y }]
  })
  function attachment(item: Approach, trunk: Point[], rest: Point[]) {
    const tip = trunk.at(-1)!
    // Keep at least one usable independent run, even for two-ended bundles.
    if (
      !rest.length ||
      Math.hypot(rest[0].x - tip.x, rest[0].y - tip.y) < 8 ||
      !clear(tip, rest[0]) ||
      !rest.some((p) => Math.hypot(p.x - tip.x, p.y - tip.y) >= 32)
    )
      return
    return () => {
      if (outgoing) {
        item.route.lead = trunk
        item.route.points = rest
      } else {
        item.route.tail = trunk
        item.route.points = rest.reverse()
      }
    }
  }
  // Share the corridor up to each departure, with the final pair splitting
  // at the earlier turn. The last wire continues on its own from there.
  for (const sign of [-1, 1]) {
    const runs = turns
      .filter((t) => sign * (t.y - hub.y) > 48 && t.points[t.i + 2])
      .sort((a, b) => sign * (a.y - b.y))
    if (runs.length < 2 || !runs.some((t) => dir * (t.points[t.i + 2].x - t.x) < 0)) continue
    const last = runs.at(-1)!
    // Try only columns the group already uses, nearest first. If all
    // conflict, leave the original grid routes intact.
    const columns = [...new Set(runs.map((t) => t.x))].sort((a, b) => dir * (a - b))
    for (const x of columns) {
      const corner = { x, y: hub.y }
      if (!clear(hub, corner) || !clear(corner, { x, y: last.y })) continue
      const edits = runs.map((t, i) => {
        const y = t === last ? runs.at(-2)!.y : t.y
        const rest = t.points.slice(t.i + 2)
        const dx = rest[0].x - x
        if (
          Math.abs(dx) < 12 ||
          dx * (rest[0].x - t.x) <= 0 ||
          (i && Math.abs(t.y - runs[i - 1].y) < 12)
        )
          return
        if (t === last) {
          if (!clear({ x, y: t.y }, rest[0])) return
          rest.unshift({ x, y: t.y })
        }
        return attachment(t, [corner, { x, y }], rest)
      })
      if (edits.every(Boolean)) {
        edits.forEach((apply) => apply!())
        break
      }
    }
  }
  // Forward routes leave the common horizontal track at different columns.
  const forward = turns
    .filter(
      (t) =>
        !t.route[outgoing ? 'lead' : 'tail'] && dir * (t.x - hub.x) > 48 && Math.abs(t.y - hub.y) > 32,
    )
    .sort((a, b) => dir * (a.x - b.x))
  if (
    forward.length < 2 ||
    !clear(hub, { x: forward.at(-1)!.x, y: hub.y }) ||
    forward.some((t, i) => i && Math.abs(t.x - forward[i - 1].x) < 12)
  )
    return
  const edits = forward.map((t) => {
    const last = t === forward.at(-1)
    const tip = { x: last ? forward.at(-2)!.x : t.x, y: hub.y }
    const rest = t.points.slice(t.i + 1)
    if (!clear({ x: t.x, y: hub.y }, rest[0])) return
    if (last) rest.unshift({ x: t.x, y: hub.y })
    return attachment(t, [tip], rest)
  })
  if (edits.every(Boolean)) edits.forEach((apply) => apply!())
}

// Keep exact straight runs through both junctions. The visible path and
// animation span the binding, while pointer selection stops at the junctions.
export function wirePaths(source: Point, target: Point, route: WireRoute) {
  const { fork, join, points } = route
  const start = route.lead?.at(-1) ?? fork ?? source,
    end = route.tail?.at(-1) ?? join ?? target
  const lead = route.lead && fork ? rounded([fork, ...route.lead]) : ''
  const tail = route.tail && join ? rounded([...route.tail].reverse().concat(join)) : ''
  const branch = rounded([start, ...points, end])
  const path =
    (fork ? `M${source.x} ${source.y} L` : 'M') +
    (lead ? lead + ' L' : '') +
    branch +
    (tail ? ' L' + tail : '') +
    (join ? ` L${target.x} ${target.y}` : '')
  return { path, branch: 'M' + branch, lead, tail }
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
