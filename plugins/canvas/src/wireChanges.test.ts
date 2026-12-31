import { it, expect } from 'vitest'
import { linkId, type Graph } from './graph'
import { wireChanges } from './wireChanges'

const beforeLink = { from: 'first/p/send', to: 'reader/p/read' }
const afterLink = { from: 'second/p/send', to: 'reader/p/read' }
const other = { from: 'other/p/send', to: 'reader/p/read' }
const graph = {
  console: { pluginId: 'host' },
  packages: ['first', 'second', 'reader', 'other'].map((pluginId) => ({
    manifest: { pluginId },
    parts: [{ id: 'p', effective: true }],
  })),
  bindings: [beforeLink, other],
} as unknown as Graph

it('derives the two sides of a rewire only from a returned graph and leaves unrelated edges alone', () => {
  expect(wireChanges(graph)).toHaveProperty('size', 0)
  expect(wireChanges(graph, graph)).toHaveProperty('size', 0)
  expect(wireChanges(graph, { ...graph, bindings: [other, afterLink] })).toEqual(
    new Map([
      [linkId(beforeLink), 'removed'],
      [linkId(afterLink), 'added'],
    ]),
  )
})
it('distinguishes a dependency losing effect from a removed wire', () => {
  const next = structuredClone(graph)
  next.packages[0].parts[0].effective = false
  expect(wireChanges(graph, next)).toEqual(new Map([[linkId(beforeLink), 'inactive']]))
  expect(wireChanges(next, graph)).toEqual(new Map([[linkId(beforeLink), 'activated']]))
})
