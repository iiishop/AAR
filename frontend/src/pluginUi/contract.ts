import type {
  Config,
  Credential,
  Panel,
  Status,
  Ports,
  Rejection,
  SettingsResult,
  SettingsValues,
} from '../api'
import type { Graph, Field } from '../graph'

export type UiBundle = { entry: string; styles?: string[]; root?: string }
export type SettingsHostState = {
  fields: Field[]
  values: SettingsValues
  saved: SettingsValues
  settingsRevision: number
  conflicts: string[]
  dirty: boolean
  writable: boolean
  saving: boolean
  message: string
}
export type AarPluginUiContext = {
  pluginId: string
  target: string
  label: string
  kind: 'panel' | 'settings'
  subjectId: string
  revision: number
  configRevision?: number
  hostInputs?: string[]
  settingsDirty?: boolean
  settings?: SettingsHostState
}
export type StatusSnapshot = {
  status: Status
  panels: { revision: number | null; panels: Panel[] }
  ports: Ports
  gaps: Graph['gaps']
  conflicts: { pluginId: string; relativePath: string }[]
}
type StatusQuery = { contract: 'Host.Status.Query'; operation: 'snapshot'; targetPort?: string }
type Rescan = { contract: 'Host.Status.Command'; operation: 'rescan'; targetPort?: string }
type Change = {
  contract: 'Host.Status.Command'
  targetPort?: string
  expectedSubjectId: string
  expectedRevision: number
  changeId: string
} & (
  | { operation: 'toggle-panel'; payload: { panelId: string; enabled: boolean } }
  | { operation: 'save-credentials'; payload: { credentials: Credential[] } }
  | { operation: 'set-safe-mode'; payload: { enabled: boolean } }
  | { operation: 'restore-last-good'; payload: { confirm: true } }
)
export type StatusCall = StatusQuery | Rescan | Change
export type SettingsQuery = { contract?: 'Host.Management.Query'; operation: 'get'; targetPort?: string }
export type SettingsCommand = {
  contract?: 'Host.Management.Command'
  operation: 'save'
  targetPort?: string
  payload: SettingsValues
  expectedSubjectId: string
  expectedRevision: number
  expectedSettingsRevision: number
  changeId: string
}
type PortRequest = { targetPort: string; operation: string; payload?: unknown }
export type Query = SettingsQuery | (PortRequest & { contract?: 'Host.Management.Query' })
export type Command =
  | SettingsCommand
  | (PortRequest & Partial<Omit<SettingsCommand, 'operation' | 'targetPort' | 'payload'>>)
export type Choice = 'mine' | 'remote'
export type UiEvent =
  | { type: 'settings-state'; state: SettingsHostState }
  | { type: 'context-update'; context: AarPluginUiContext }
  | { type: 'dispose' }
export interface AarPluginUiHost {
  readonly context: AarPluginUiContext
  subscribe(listener: (event: UiEvent) => void): () => void
  ports: {
    query(params: StatusQuery): Promise<StatusSnapshot>
    command(params: Rescan): Promise<Status>
    command(params: Change): Promise<Config>
    query<T = SettingsResult>(params: Query): Promise<T>
    command<T = { status: 'saved'; settingsRevision: number }>(params: Command): Promise<T>
  }
  settings: {
    readonly state?: SettingsHostState
    setField(key: string, value: SettingsValues[string]): Promise<void>
    setValues(values: SettingsValues): Promise<void>
    resolveConflict(key: string, choice: Choice): Promise<void>
    resetDraft(): Promise<void>
    reload(): Promise<void>
    save(): Promise<void>
  }
  panel: { readonly draft?: string; setDirty(dirty: boolean, draft?: string): void }
  navigation: {
    openContribution(id: string): Promise<void>
    openRecovery(): Promise<void>
    reviewPlugin(pluginId: string): Promise<void>
    inspectPlugin(): Promise<void>
    requestFocusRecovery(): Promise<void>
  }
}
type Mounted = void | (() => void)
export interface AarPluginUiModule {
  mount(root: HTMLElement, host: AarPluginUiHost): Mounted | Promise<Mounted>
}
type Method = {
  [
    K in 'ports' | 'settings' | 'navigation'
  ]: `${K}.${Exclude<string & keyof AarPluginUiHost[K], 'state'>}`
}['ports' | 'settings' | 'navigation']
export type FrameMessage =
  | { type: 'aar:ready'; launchId: string }
  | { type: 'aar:mounted' }
  | { type: 'aar:dirty'; dirty: boolean; draft?: string }
  | { type: 'aar:resize'; height: number }
  | { type: 'aar:shortcut'; key: 'save' }
  | { type: 'aar:error'; message: string }
  | { type: 'aar:rpc'; id: string; method: Method; params: Record<string, unknown> }
export type HostMessage =
  | { type: 'aar:init'; launchId: string; draft?: string; context: AarPluginUiContext }
  | { type: 'aar:event'; event: UiEvent }
  | { type: 'aar:rpcResult'; id: string; ok: true; result: unknown }
  | {
      type: 'aar:rpcResult'
      id: string
      ok: false
      error: string
      details?: Pick<Rejection, 'status' | 'current' | 'cycle'>
    }
