import { expect, it } from 'vitest'
import { allowed, choose, reconcile, startReview, effectiveGrants, plans } from './installReview'
import type { Package, Graph, Upload } from './graph'
const disk = {
  relativePath: 'notes',
  manifest: { pluginId: 'notes', permissions: ['use'] },
  digest: 'abc',
  grants: ['use'],
  trusted: false,
  installed: false,
} as Package
const installed = { ...disk, installed: true, installedDigest: 'abc', trusted: true }
const graph = (...packages: Package[]) => ({ packages, subjectId: 'test', revision: 7 }) as Graph
const stage = { manifest: disk.manifest, digest: 'abc', stageId: 's' } as Upload
it('invalidates missing, ambiguous, conflicting, moved and changed files and subject changes', () => {
  const initial = startReview(disk, graph(disk))
  for (const g of [
    graph(),
    graph(disk, disk),
    graph({ ...disk, conflict: true }),
    graph({ ...disk, digest: 'new' }),
    graph({ ...disk, relativePath: 'other' }),
    { ...graph(disk), subjectId: 'other' },
  ]) {
    const r = reconcile(initial, g)
    expect(r.phase).toBe('invalidated')
    expect(allowed(r.phase)).toEqual([])
    expect(plans(choose(r, 'install'))).toEqual([])
  }
})
it('keeps stage installs single action and blocks collisions', () => {
  const r = startReview(stage, graph())
  expect(r.phase).toBe('staged_install')
  expect(plans(r)[0].actions).toMatchObject([{ kind: 'install', stageId: 's' }])
  expect(reconcile(r, graph(disk)).phase).toBe('invalidated')
})
it('does not transfer consent between phases in either direction', () => {
  const a = choose(startReview(disk, graph(disk)), 'activate')
  const b = reconcile(a, graph(installed))
  expect(allowed(b.phase)).toEqual(['activate', 'trust'])
  expect(plans(choose(b, 'install'))).toEqual([])
  expect(b.grants).toEqual([])
  const c = reconcile(choose(b, 'trust'), graph(disk))
  expect(c.phase).toBe('disk_install')
  expect(plans(c)).toEqual([])
  expect(plans(choose(c, 'install'))[0].actions.map((a) => a.kind)).toEqual(['install', 'disable'])
  expect(effectiveGrants(c.item)).toEqual([])
})
it('offers two direct preflighted results without permissions', () => {
  const r = startReview({ ...stage, manifest: { ...stage.manifest, permissions: [] } }, graph())
  expect(plans(r).map((p) => p.actions[0].kind)).toEqual(['install', 'activate'])
})

it('preserves explicit split choices across management actions but never preselects a single proposal in trust-only mode', () => {
  const multi = { ...installed, manifest: { ...installed.manifest, permissions: ['read', 'write'] } }
  const edit = { ...startReview(multi, graph(multi)), grants: ['write'] }
  const trust = choose(edit, 'trust')
  expect(plans(trust)[0].actions).toMatchObject([{ kind: 'trust', grants: ['write'] }])
  expect(choose(trust, 'activate').grants).toEqual(['write'])
  const single = startReview(installed, graph(installed))
  expect(choose(single, 'trust').grants).toEqual([])
})
