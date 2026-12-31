import { permissionKeys } from './capabilities'
import type { Graph, Package, Upload } from './graph'
import type { Plan } from './Preview'

type Item = Package | Upload
type Intent = 'install' | 'activate' | 'trust'
type Phase = 'invalidated' | 'staged_install' | 'disk_install' | 'disk_manage'
type Review = {
  reviewGraph: Graph
  item: Item
  phase: Phase
  intent?: Intent
  grants: string[]
}

export function effectiveGrants(item: Item) {
  return 'trusted' in item && item.trusted ? item.grants : []
}

export function allowed(phase: Phase): Intent[] {
  switch (phase) {
    case 'invalidated':
      return []
    case 'disk_manage':
      return ['activate', 'trust']
    default:
      return ['install', 'activate']
  }
}

export function choose(review: Review, intent: Intent): Review {
  if (!allowed(review.phase).includes(intent)) return review
  const permissions = permissionKeys(review.item.manifest)
  // Switching between management actions keeps only the user's individual selections.
  if (review.phase === 'disk_manage' && permissions.length > 1) return { ...review, intent }
  // A single indivisible scope is the proposal. The consent button commits it.
  return {
    ...review,
    intent,
    grants: intent === 'activate' && permissions.length === 1 ? permissions : [],
  }
}

export function startReview(opened: Item, reviewGraph: Graph): Review {
  const candidates = reviewGraph.packages.filter((p) => p.manifest.pluginId === opened.manifest.pluginId)
  let item = opened
  let phase: Phase = 'invalidated'
  if ('stageId' in opened) {
    if (!opened.conflict && !candidates.length) phase = 'staged_install'
  } else {
    const [pkg] = candidates
    if (
      candidates.length === 1 &&
      !pkg.conflict &&
      pkg.digest === opened.digest &&
      pkg.relativePath === opened.relativePath
    ) {
      item = pkg
      phase = pkg.installed && pkg.installedDigest === pkg.digest ? 'disk_manage' : 'disk_install'
    }
  }
  return choose(
    { reviewGraph, item, phase, grants: [] },
    phase === 'disk_manage' ? 'activate' : 'install',
  )
}

export function reconcile(previous: Review, graph: Graph): Review {
  const next = startReview(previous.item, graph)
  if (previous.reviewGraph.subjectId !== graph.subjectId || previous.phase === 'invalidated')
    return { ...next, phase: 'invalidated', intent: undefined, grants: [] }
  if (next.phase !== previous.phase) return { ...next, intent: undefined, grants: [] }
  return { ...next, intent: previous.intent, grants: previous.grants }
}

export function plans(review: Review): Plan[] {
  const { item, phase, reviewGraph: base, intent } = review
  if (!intent || !allowed(phase).includes(intent)) return []
  const keys = permissionKeys(item.manifest)
  const grants = keys.filter((key) => review.grants.includes(key))
  const pluginId = item.manifest.pluginId
  const disk = phase === 'disk_install'
  const manage = phase === 'disk_manage'
  const plan = (kind: Intent, title: string): Plan => ({
    base,
    title,
    actions: [
      {
        kind,
        pluginId,
        digest: item.digest,
        stageId: 'stageId' in item ? item.stageId : undefined,
        grants: kind === 'install' ? undefined : grants,
      },
      // Rollback can recover historic trust. Keep the disk install inert atomically.
      ...(kind === 'install' && disk ? [{ kind: 'disable', pluginId }] : []),
    ],
  })
  if (intent === 'install')
    return [plan('install', '仅安装'), ...(!keys.length ? [plan('activate', '安装并启用')] : [])]
  if (intent === 'trust') return [plan(intent, grants.length ? '替换授权' : '清空授权')]
  return [plan(intent, manage ? '授权并启用' : '同意并启用')]
}
