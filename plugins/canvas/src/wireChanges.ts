import { linkId, live, type Graph, type Link } from './graph'

export type Change = 'added' | 'removed' | 'activated' | 'inactive'
export function wireChanges(before: Graph, after?: Graph) {
  const changes = new Map<string, Change>()
  if (!after) return changes
  const previous = new Set(before.bindings.map(linkId))
  const next = new Set(after.bindings.map(linkId))
  const active = (graph: Graph, l: Link) => live(graph, l.from) && live(graph, l.to)
  for (const l of before.bindings) {
    const id = linkId(l)
    if (!next.has(id)) changes.set(id, 'removed')
    else if (active(before, l) !== active(after, l))
      changes.set(id, active(after, l) ? 'activated' : 'inactive')
  }
  for (const l of after.bindings) if (!previous.has(linkId(l))) changes.set(linkId(l), 'added')
  return changes
}
