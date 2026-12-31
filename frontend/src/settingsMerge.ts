import type { SettingsValues as Values } from './api'
import type { Field } from './graph'

export type Snapshot = { values: Values; settingsRevision: number }
export type Edit = Snapshot & { base: Values; unresolved?: ReadonlySet<string> }

export function same(field: Field, a: Values[string], b: Values[string]) {
  const normalize = (value: Values[string]) =>
    field.type === 'integer' && /^-?\d+$/.test(String(value)) ? Number(value) : (value ?? '')
  return normalize(a) === normalize(b)
}

// Rebase onto the latest read. A disputed field stays explicit even when
// the user types its pre-conflict value again, including across page switches.
export function reconcile(fields: Field[], draft: Edit, current: Snapshot) {
  const values = { ...current.values }
  const conflicts = new Set<string>()
  let dirty = false
  for (const f of fields) {
    const k = f.key,
      local = draft.values[k],
      original = draft.base[k],
      remote = current.values[k]
    const disputed = draft.unresolved?.has(k)
    if (same(f, local, remote) || (!disputed && same(f, local, original))) continue
    dirty = true
    values[k] = local ?? ''
    if (disputed || !same(f, remote, original)) conflicts.add(k)
  }
  return {
    conflicts,
    edit: dirty
      ? { values, base: current.values, settingsRevision: current.settingsRevision, unresolved: conflicts }
      : undefined,
  }
}
