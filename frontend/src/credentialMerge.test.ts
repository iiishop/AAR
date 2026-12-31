import { expect, it } from 'vitest'
import { compare, resolve } from '../../backend/plugins/official/manager/status/ui/merge.mjs'
import type { Config } from './api'

const item = { key: 'demo', provider: 'local', referenceId: 'one', label: 'initial' }
const original = [item]
const rows = [{ ...item, label: 'local' }]
const draft = { base: 1, original, rows }
const current = { revision: 2, credentials: [{ ...item, label: 'other', provider: 'remote' }] } as Config

it('separates revision churn, ambiguous keys and changes to other fields', () => {
  expect(compare(original, rows, original)).toEqual([{ title: '配置已更新' }])
  expect(compare(original, rows, [])).toEqual([{ title: '引用已更新' }])
  expect(compare(original, [{ ...item, key: 'renamed' }], current.credentials)).toEqual([
    { title: '引用已更新' },
  ])
  expect(compare(original, rows, current.credentials).map((c) => c.title)).toEqual([
    '提供方已更新',
    '名称冲突',
  ])
})
it('advances only after resolving all differences, preserving independent choices', () => {
  const [provider, label] = compare(original, rows, current.credentials)
  const next = resolve(draft, current, label, true)!
  expect(next.base).toBe(1)
  expect(compare(next.original, next.rows, current.credentials)).toEqual([provider])
  expect(resolve(next, current, provider, false)).toEqual({
    base: 2,
    original: current.credentials,
    rows: [{ ...rows[0], provider: 'remote' }],
  })
  expect(resolve(resolve(draft, current, label, false)!, current, provider, false)).toBeUndefined()
  expect(compare(next.original, next.rows, [{ ...item, label: 'newer' }])[0].title).toBe('名称冲突')
})
