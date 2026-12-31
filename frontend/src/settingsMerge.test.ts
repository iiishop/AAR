import { expect, it } from 'vitest'
import { reconcile } from './settingsMerge'
import type { Field } from './graph'

const fields: Field[] = [
  { key: 'text', label: '内容', type: 'text' },
  { key: 'count', label: '数量', type: 'integer' },
  { key: 'active', label: '启用', type: 'boolean' },
  { key: 'hint', label: '备注', type: 'text', required: false },
]
const base = { text: '初始', count: 7, active: true, hint: '提示' }

it('merges typed integer and optional clears without treating false or zero as missing', () => {
  const draft = { settingsRevision: 1, base, values: { ...base, count: '0', hint: '' } }
  const result = reconcile(fields, draft, {
    settingsRevision: 2,
    values: { ...base, active: false, count: 0 },
  })
  expect(result.conflicts.size).toBe(0)
  expect(result.edit?.values).toEqual({ text: '初始', count: 0, active: false, hint: '' })
  expect(
    reconcile(fields, result.edit!, {
      settingsRevision: 3,
      values: { text: '初始', count: 0, active: false },
    }).edit,
  ).toBeUndefined()
})

it('keeps separate competing fields across a second refresh while carrying untouched fields forward', () => {
  const draft = { settingsRevision: 1, base, values: { ...base, text: '乙', count: '8' } }
  const first = reconcile(fields, draft, {
    settingsRevision: 2,
    values: { ...base, text: '甲', count: 9, active: false },
  })
  expect([...first.conflicts]).toEqual(['text', 'count'])
  expect(first.edit?.values.active).toBe(false)
  const second = reconcile(fields, first.edit!, {
    settingsRevision: 3,
    values: { ...base, text: '甲', count: 8, hint: '新提示' },
  })
  expect([...second.conflicts]).toEqual(['text'])
  expect(second.edit?.values).toEqual({ text: '乙', count: 8, hint: '新提示', active: true })
})

it('keeps a retyped old value disputed across reads until the remote value matches', () => {
  const first = reconcile(
    fields,
    { settingsRevision: 1, base, values: { ...base, count: '8' } },
    { settingsRevision: 2, values: { ...base, count: 9 } },
  )
  const retyped = { ...first.edit!, values: { ...base, count: '7' } }
  const next = reconcile(fields, retyped, {
    settingsRevision: 3,
    values: { ...base, count: 10, active: false },
  })
  expect([...next.conflicts]).toEqual(['count'])
  expect(next.edit?.values).toMatchObject({ count: '7', active: false })
  const matched = reconcile(fields, next.edit!, { settingsRevision: 4, values: base })
  expect(matched.conflicts.size).toBe(0)
  expect(matched.edit).toBeUndefined()
})
