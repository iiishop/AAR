import type { Contribution, Graph, Layout } from './graph'
export type Session = { csrfToken: string; expiresAt: string }
export type Credential = { key: string; provider: string; referenceId: string; label: string }
export type Config = {
  revision: number
  lastKnownGoodRevision: number | null
  safeMode: boolean
  credentials: Credential[]
  panelOverrides: Record<string, boolean>
}
export type Status = {
  subjectId: string | null
  ready: boolean
  error: string | null
  databasePath: string
  pluginsPath: string
  pluginsDirectoryExists: boolean
  config: Config | null
  diagnostics: { code: string; message: string }[]
  recoveryActions: string[]
}
export type Panel = {
  reason?: string
  pluginId?: string
  renderer?: string
  panelId: string
  label: string
  enabled: boolean
  active: boolean
  fault: string | null
}
export type Ports = {
  navigation?: { defaultPanel?: string | null; panelOrder?: string[] | null }
  ports: { contract: string; direction: string; min: number; max: number | null }[]
  contributions: Contribution[]
}

export type SettingsValues = Record<string, string | number | boolean>
export type SettingsResult = {
  page?: Contribution['page']
  status: 'ok' | 'no_data'
  values: SettingsValues | null
  settingsRevision: number
}

export class Rejection extends Error {
  constructor(
    readonly status: number,
    code: string,
    readonly current?: Config | Layout | (SettingsResult & { revision: number }),
    readonly cycle?: string[],
  ) {
    super(code)
  }
}

export async function request<T>(
  path: string,
  signal: AbortSignal,
  body?: object,
  csrf?: string,
  remove = false,
): Promise<T> {
  const response = await fetch('/api/' + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    cache: 'no-store',
    redirect: 'error',
    method: remove ? 'DELETE' : body ? 'POST' : 'GET',
    headers: {
      ...(body && !(body instanceof FormData) && { 'Content-Type': 'application/json' }),
      ...(csrf && { 'X-Aar-Csrf': csrf }),
    },
    body: body instanceof FormData ? body : JSON.stringify(body),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Rejection(response.status, error?.error, error?.current, error?.cycle)
  }
  return response.json()
}

// Keep recovery available even when one of the catalog endpoints fails.
export async function snapshot(signal: AbortSignal) {
  const status = await request<Status>('host/status', signal)
  const optional = (error: unknown) => {
    if (error instanceof Rejection && error.status === 401) throw error
    return null
  }
  const [ports, result, graph, layout] = await Promise.all([
    request<Ports>('ports/console', signal).catch(optional),
    request<{ revision: number | null; panels: Panel[] }>('host/panels', signal).catch(optional),
    request<Graph>('plugins/graph', signal).catch(optional),
    request<Layout>('canvas/layout', signal).catch(optional),
  ])
  if (
    (graph && graph.subjectId !== status.subjectId) ||
    (layout && layout.subjectId !== status.subjectId)
  )
    throw new Rejection(409, 'subject_changed')
  const panels = result && result.revision === (status.config?.revision ?? null) ? result.panels : null
  return { status, graph, layout, ports: result && !panels ? null : ports, panels }
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>
