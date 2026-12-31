import { useLayoutEffect, useState } from 'react'
import type { Snapshot } from './api'
import type { Contribution } from './graph'
import { launchScope } from './pluginUi/Launch'

type Draft = {
  workspace: boolean
  route: string
  pluginId: string
  label: string
  digest: string
  scope: string
  value: string
}

// Keep a notice, never the draft payload, once the host withdraws access.
type Loss = { label: string; digest: string; disabled: boolean; dismissed?: boolean }

export function usePanelDrafts(view: Snapshot | undefined, route: string) {
  const [drafts, setDrafts] = useState(new Map<string, Draft>())
  const [losses, setLosses] = useState(new Map<string, Loss>())
  const { graph, status, ports, panels } = view ?? {}
  const disabled = (id: string) =>
    status?.config?.panelOverrides?.[id] === false ||
    !!panels?.some((p) => p.panelId === id && !p.enabled)
  const unavailable = (id: string) =>
    disabled(id) || status?.config?.safeMode || panels?.some((p) => p.panelId === id && !p.active)

  // Missing snapshots suspend editors. Only authoritative changes invalidate them.
  const kept = new Map(
    [...drafts].filter(
      ([id, d]) =>
        (d.workspace || d.route === route) &&
        !unavailable(id) &&
        (!ports ||
          ports.contributions.some(
            (c) => c.id === id && c.pluginId === d.pluginId && c.renderer === 'plugin-ui',
          )) &&
        (!graph || launchScope(graph, d.pluginId, id)?.key === d.scope),
    ),
  )
  useLayoutEffect(() => {
    if (kept.size === drafts.size) return
    setDrafts(kept)
    const lost = [...drafts].filter(([id, d]) => d.workspace && !kept.has(id))
    if (lost.length) {
      const notices = lost.map(
        ([id, d]) => [id, { label: d.label, digest: d.digest, disabled: disabled(id) }] as const,
      )
      setLosses((previous) => new Map([...previous, ...notices]))
    }
  }, [drafts, ports, status, graph, panels, route])

  // Acknowledging the alert before re-enable must not erase the restoration hint.
  function dismiss(id: string) {
    setLosses((previous) => {
      const loss = previous.get(id)
      if (!loss) return previous
      const next = new Map(previous)
      next.set(id, { ...loss, dismissed: true })
      return next
    })
  }

  function update(item: Contribution, value?: string) {
    const scope = launchScope(graph, item.pluginId, item.id)
    if (scope && losses.has(item.id))
      setLosses((previous) => {
        if (value === undefined && !previous.get(item.id)?.dismissed) return previous
        const next = new Map(previous)
        next.delete(item.id)
        return next
      })
    setDrafts((previous) => {
      const next = new Map(previous)
      if (value !== undefined && scope)
        next.set(item.id, {
          workspace: item.panel?.layout === 'workspace',
          route,
          pluginId: item.pluginId,
          label: item.label,
          digest: scope.digest,
          scope: scope.key,
          value,
        })
      else next.delete(item.id)
      return next
    })
  }
  return { kept, losses, unavailable, update, dismiss }
}
