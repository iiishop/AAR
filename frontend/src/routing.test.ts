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
