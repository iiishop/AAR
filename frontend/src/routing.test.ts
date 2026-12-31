import { it, expect } from 'vitest'
import { linkId } from './graph'
import { routeWires } from './routing'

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

it('separates sources at a shared input and routes returns through free lanes', () => {
  const paths = routeWires(boxes, ports, links)
  const [a, b] = links.map((l) => paths.get(linkId(l))!)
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
