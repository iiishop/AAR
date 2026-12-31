import type { SettingsResult, SettingsValues } from '../api'
import type { Field } from '../graph'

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
  settings?: SettingsHostState
}
export type Query = { operation: 'get'; targetPort?: string }
export type Command = {
  operation: 'save'
  targetPort?: string
  payload: SettingsValues
  expectedSubjectId: string
  expectedRevision: number
  expectedSettingsRevision: number
  changeId: string
}
export type Choice = 'mine' | 'remote'
export type UiEvent =
  | { type: 'settings-state'; state: SettingsHostState }
  | { type: 'context-update'; context: AarPluginUiContext }
  | { type: 'dispose' }
export interface AarPluginUiHost {
  readonly context: AarPluginUiContext
  subscribe(listener: (event: UiEvent) => void): () => void
  ports: {
    query(params: Query): Promise<SettingsResult>
    command(params: Command): Promise<{ status: 'saved'; settingsRevision: number }>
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
  navigation: {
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
  | { type: 'aar:resize'; height: number }
  | { type: 'aar:shortcut'; key: 'save' }
  | { type: 'aar:error'; message: string }
  | { type: 'aar:rpc'; id: string; method: Method; params: Record<string, unknown> }
export type HostMessage =
  | { type: 'aar:init'; launchId: string; context: AarPluginUiContext }
  | { type: 'aar:event'; event: UiEvent }
  | { type: 'aar:rpcResult'; id: string; ok: true; result: unknown }
  | { type: 'aar:rpcResult'; id: string; ok: false; error: string }
