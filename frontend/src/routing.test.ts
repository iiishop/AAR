import { it, expect } from 'vitest'
import { linkId } from './graph'
import { routeWires, wirePaths } from './routing'

const links = [
  { from: 'notes', to: 'reader' },
  { from: 'writer', to: 'reader' },
]
const ports = [
  { key: 'notes', x: 700, y: 50 },
  { key: 'writer', x: 700, y: 300 },
  { key: 'reader', x: 200, y: 150 },
]
const boxes = [
  { x: 500, y: 0, width: 200, height: 100 },
  { x: 500, y: 250, width: 200, height: 100 },
  { x: 200, y: 100, width: 200, height: 100 },
]

it('joins distinct branches before a shared input and routes returns through free lanes', () => {
  const paths = routeWires(boxes, ports, links)
  const [a, b] = links.map((l) => paths.get(linkId(l))!.points)
  const join = paths.get(linkId(links[0]))!.join!
  expect(join.y).toBe(ports[2].y)
  expect(join.x).toBeLessThan(ports[2].x - 50)
  expect(join).toEqual(paths.get(linkId(links[1]))!.join)
  expect(a.at(-1)?.y).toBeLessThan(b.at(-1)!.y)
  for (const path of [a, b]) {
    for (let i = 1; i < path.length; i++) {
      const p = path[i - 1],
        q = path[i]
      expect(p.x === q.x || p.y === q.y).toBe(true)
      for (const box of boxes) {
        expect(
          Math.max(p.x, q.x) < box.x ||
            Math.min(p.x, q.x) > box.x + box.width ||
            Math.max(p.y, q.y) < box.y ||
            Math.min(p.y, q.y) > box.y + box.height,
        ).toBe(true)
      }
    }
  }
  expect(Math.max(...a.map((p) => p.y))).toBeLessThan(250)
})

it('keeps different ports on one node independent even when both ends fan out and in', () => {
  const outputs = [
    { key: 'read', x: 700, y: 20 },
    { key: 'write', x: 700, y: 68 },
  ]
  const inputs = [
    { key: 'one', x: 200, y: 120 },
    { key: 'two', x: 200, y: 168 },
  ]
  const bindings = outputs.flatMap((a) => inputs.map((b) => ({ from: a.key, to: b.key })))
  const paths = routeWires(boxes, [...outputs, ...inputs], bindings)
  const [one, two, three, four] = bindings.map((l) => paths.get(linkId(l))!)
  expect(one.fork!.x).toBeGreaterThan(750)
  expect(one.fork).toEqual(two.fork)
  expect(three.fork).toEqual(four.fork)
  expect(one.fork).not.toEqual(three.fork)
  expect(one.join).toEqual(three.join)
  expect(two.join).toEqual(four.join)
  expect(one.join).not.toEqual(two.join)
  const { path, branch } = wirePaths(outputs[0], inputs[0], one)
  expect(path.startsWith('M700 20 L' + branch.slice(1))).toBe(true)
  expect(path.endsWith(' L200 120')).toBe(true)
  expect(branch).not.toContain('700 20')
  expect(branch).not.toContain('200 120')
})

it('moves the junction with the port and removes it when only one binding remains', () => {
  const moved = [ports[0], ports[1], { ...ports[2], x: 170, y: 170 }]
  const key = linkId(links[0])
  const together = routeWires(boxes, moved, links).get(key)!
  expect(together.join!.y).toBe(170)
  expect(together.join!.x).toBeLessThan(170)
  const single = routeWires(boxes, moved, [links[0]]).get(key)!
  expect(single.join).toBeUndefined()
  const { path, branch } = wirePaths(moved[0], moved[2], single)
  expect(branch).toBe(path)
  expect(routeWires(boxes, moved, links).get(key)).toEqual(together)
})

it.each([40, 46.25, 50, 55])(
  'leaves a separate lane for the short panel branch in a %i unit gap',
  (gap) => {
    const host = 320 + gap
    const nodes = [
      { x: 0, y: 0, width: 320, height: 188 },
      { x: 0, y: 260, width: 320, height: 140 },
      { x: 496, y: 388, width: 320, height: 140 },
      { x: host, y: 32, width: 352, height: 284 },
    ]
    const terminals = [
      { key: 'relay', x: 328, y: 104 },
      { key: 'canvas', x: 328, y: 364 },
      { key: 'status', x: 824, y: 492 },
      { key: 'panels', x: host - 8, y: 136 },
    ]
    const bindings = terminals.slice(0, 3).map(({ key }) => ({ from: key, to: 'panels' }))
    const routes = routeWires(nodes, terminals, bindings)
    const [relay, canvas, status] = bindings.map((l) => routes.get(linkId(l))!)
    expect(relay.join).toEqual(status.join)
    expect(relay.join).toEqual(canvas.join)
    const [a, b] = relay.points
    expect(a.y).toBeLessThan(b.y)
    for (const other of [status, canvas]) {
      for (let i = 1; i < other.points.length; i++) {
        const p = other.points[i - 1],
          q = other.points[i]
        if (p.x === q.x && Math.min(p.y, q.y) < b.y && Math.max(p.y, q.y) > a.y)
          expect(Math.abs(p.x - a.x)).toBeGreaterThan(7.5)
      }
    }
    expect(relay.short).toBe(true)
    expect(status.short).toBe(false)
  },
)

it.each([true, false])('shares successive runs only up to the next turn (outgoing %s)', (outgoing) => {
  const side = outgoing ? 1 : -1
  const home = { key: 'home', x: 0, y: 170 }
  const others = [300, 800, 1300].map((y, i) => ({ key: String(i), x: -500 * side, y }))
  const wires = others.map((t) => (outgoing ? { from: 'home', to: t.key } : { from: t.key, to: 'home' }))
  const nodes = [
    { x: outgoing ? -320 : 0, y: 0, width: 320, height: 200 },
    ...others.map((t) => ({ x: outgoing ? t.x : t.x - 320, y: t.y - 100, width: 320, height: 180 })),
  ]
  const routes = routeWires(nodes, [home, ...others], wires)
  const [a, b, c] = wires.map((w) => routes.get(linkId(w))!)
  const tips = [a, b, c].map((r) => (outgoing ? r.lead : r.tail)?.at(-1))
  expect(tips[0]).toBeDefined()
  expect(tips[0]!.x).toEqual(tips[1]!.x)
  expect(tips[1]!.y - tips[0]!.y).toBeGreaterThanOrEqual(17)
  expect(tips[1]).toEqual(tips[2])
  expect(b.points).not.toEqual(c.points)
})

// The first turn of the short write route shares x=854 with a later,
// unrelated return from Reader. Extending that column used to hide the return.
it.each([366.28, 367.62])(
  'keeps both levels of the write trunk off the Reader return at host x=%s',
  (host) => {
    const nodes = [
      [host, 32, 352, 284],
      [0, 0, 320, 188],
      [0, 260, 320, 140],
      [496, 388, 320, 140],
      [0, 468, 320, 284],
      [496, 596, 320, 284],
      [0, 832, 320, 348],
    ].map(([x, y, width, height]) => ({ x, y, width, height }))
    const terminal = (key: string, x: number, y: number) => ({ key, x, y })
    const terminals = [
      terminal('panels', host - 8, 136),
      terminal('settings', host - 8, 184),
      terminal('query', host + 360, 232),
      terminal('command', host + 360, 280),
      terminal('relay', 328, 104),
      terminal('changed', -8, 152),
      terminal('canvas', 328, 364),
      terminal('status', 824, 492),
      terminal('edit', 328, 572),
      terminal('read', -8, 620),
      terminal('write', -8, 668),
      terminal('notes', 328, 716),
      terminal('view', 824, 700),
      terminal('readerRead', 488, 748),
      terminal('readerWrite', 488, 796),
      terminal('updates', 488, 844),
      terminal('writerEdit', 328, 968),
      terminal('writerRead', -8, 1016),
      terminal('writerWrite', -8, 1064),
      terminal('writer', 328, 1112),
    ]
    const bindings = [
      ['edit', 'settings'],
      ['canvas', 'panels'],
      ['query', 'read'],
      ['query', 'readerRead'],
      ['query', 'writerRead'],
      ['command', 'write'],
      ['command', 'readerWrite'],
      ['command', 'writerWrite'],
      ['relay', 'panels'],
      ['status', 'panels'],
      ['notes', 'changed'],
      ['notes', 'updates'],
      ['view', 'settings'],
      ['writerEdit', 'settings'],
      ['writer', 'changed'],
    ].map(([from, to]) => ({ from, to }))
    const paths = routeWires(nodes, terminals, bindings)
    const route = (from: string, to: string) => paths.get(linkId({ from, to }))!
    const reader = route('view', 'settings')
    const near = route('command', 'readerWrite').lead!
    const far = route('command', 'writerWrite').lead!
    expect(route('command', 'write').lead).toEqual(far)
    expect(near[0]).toEqual(far[0])
    expect(near[1].x).toEqual(far[1].x)
    expect(reader.points[0].x).toEqual(reader.points[1].x)
    expect(near[1].y).toBeLessThan(reader.points[1].y)
    expect(far[1].y).toBeGreaterThan(reader.points[0].y)
    expect(Math.abs(far[1].x - reader.points[0].x)).toBeGreaterThan(7.5)
  },
)
