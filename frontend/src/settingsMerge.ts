import type { SettingsValues as Values } from './api'
import type { Field } from './graph'

export type Snapshot = { values: Values; settingsRevision: number }
export type Edit = Snapshot & { base: Values }

export function same(field: Field, a: Values[string], b: Values[string]) {
  const normalize = (value: Values[string]) =>
    field.type === 'integer' && /^-?\d+$/.test(String(value)) ? Number(value) : (value ?? '')
  return normalize(a) === normalize(b)
}

// Keep the original base only for fields still in dispute. This lets a
// suspended draft reconstruct its choices against a newer read on return.
export function reconcile(fields: Field[], draft: Edit, current: Snapshot) {
  const base = { ...current.values },
    values = { ...current.values }
  const conflicts = new Set<string>()
  let dirty = false
  for (const f of fields) {
    const k = f.key,
      local = draft.values[k],
      original = draft.base[k],
      remote = current.values[k]
    if (same(f, local, original) || same(f, local, remote)) continue
    dirty = true
    values[k] = local ?? ''
    if (!same(f, remote, original)) {
      conflicts.add(k)
      base[k] = original
    }
  }
  return {
    conflicts,
    edit: dirty ? { values, base, settingsRevision: current.settingsRevision } : undefined,
  }
}
