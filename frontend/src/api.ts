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
  panelId: string
  label: string
  enabled: boolean
  active: boolean
  fault: string | null
}
export type Ports = {
  ports: { contract: string; direction: string; min: number; max: number | null }[]
  contributions: { id: string; contract: string; label: string; fault: string | null }[]
}

export class Rejection extends Error {
  constructor(
    readonly status: number,
    code: string,
    readonly current?: Config,
  ) {
    super(code)
  }
}

export async function request<T>(
  path: string,
  signal: AbortSignal,
  body?: object,
  csrf?: string,
): Promise<T> {
  const response = await fetch('/api/' + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    cache: 'no-store',
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json', ...(csrf && { 'X-Aar-Csrf': csrf }) } : {},
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => null)
    throw new Rejection(response.status, error?.error, error?.current)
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
  const [ports, result] = await Promise.all([
    request<Ports>('ports/console', signal).catch(optional),
    request<{ revision: number | null; panels: Panel[] }>('host/panels', signal).catch(optional),
  ])
  const panels = result && result.revision === (status.config?.revision ?? null) ? result.panels : null
  return { status, ports: result && !panels ? null : ports, panels }
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>
