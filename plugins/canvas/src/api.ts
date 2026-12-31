import type { Layout, Graph, Contribution } from './graph'

export type Snapshot = {
  graph: Graph
  layout: Layout | null
  layoutError?: string
  pluginsPath: string
  panelOverrides: Record<string, boolean>
  contributions: Contribution[]
}
export type Result = {
  outcome: 'committed' | 'cancelled' | 'locate'
  pluginId?: string
  contributionId?: string
}
export type FileEntry = { path: string; file: File }
type Context = {
  pluginId: string
  target: string
  label: string
  subjectId: string
  draftDiscarded?: boolean
  focus?: { pluginId: string; nonce: string }
}
export interface Bridge {
  readonly context: Context
  subscribe(callback: (event: { type: string }) => void): () => void
  ports: {
    query<T>(params: object): Promise<T>
    command<T>(params: object): Promise<T>
  }
  panel: {
    draft?: string
    setDirty(dirty: boolean, draft?: string): void
    setImpacted(ids: string[]): void
  }
  plugins: { stageReview(files: FileEntry[], targetPort: string): Promise<Result> }
  navigation: {
    reviewPlugin(id: string): Promise<Result>
    openContribution(id: string): Promise<void>
    openRecovery(): Promise<void>
  }
}
export class Rejection extends Error {
  constructor(
    readonly status: number,
    code: string,
    readonly current?: Layout,
    readonly cycle?: string[],
  ) {
    super(code)
  }
}
export function reject(e: unknown): never {
  if (e instanceof Error && 'details' in e) {
    const { status, current, cycle } = e.details as Rejection
    throw new Rejection(status, e.message, current, cycle)
  }
  throw e
}
