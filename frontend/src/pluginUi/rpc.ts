import type { SettingsValues } from '../api'
import type { AarPluginUiContext, Choice, FrameMessage } from './contract'
import type { Launch } from './Launch'

export type Controls = {
  change: (values: SettingsValues) => void
  choose: (key: string, choice: Choice) => void
  reset: () => void
  reload: () => void
  save: () => Promise<void>
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}
function scalar(value: unknown): value is SettingsValues[string] {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  )
}
function values(value: unknown): value is SettingsValues {
  return record(value) && Object.values(value).every(scalar)
}
function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function reject(): never {
  throw new Error('invalid_request')
}

export function dispatch(
  { method, params: p }: Extract<FrameMessage, { type: 'aar:rpc' }>,
  context: AarPluginUiContext,
  launch: Launch,
  signal: AbortSignal,
  inspect: () => void,
  controls?: Controls,
) {
  if (!record(p)) return reject()
  if (method === 'ports.query' || method === 'ports.command') {
    const {
      targetPort,
      operation,
      payload,
      expectedSubjectId,
      expectedRevision,
      expectedSettingsRevision,
      changeId,
    } = p
    if (
      targetPort !== undefined &&
      (typeof targetPort !== 'string' || !targetPort.startsWith(context.pluginId + '/'))
    )
      return reject()
    if (method === 'ports.query' && operation === 'get')
      return launch.call({ operation, targetPort }, signal)
    if (
      method === 'ports.command' &&
      operation === 'save' &&
      values(payload) &&
      expectedSubjectId === context.subjectId &&
      revision(expectedRevision) &&
      revision(expectedSettingsRevision) &&
      typeof changeId === 'string'
    )
      return launch.call(
        {
          operation,
          targetPort,
          payload,
          expectedSubjectId,
          expectedRevision,
          expectedSettingsRevision,
          changeId,
        },
        signal,
      )
    return reject()
  }
  if (method === 'navigation.inspectPlugin') return inspect()
  if (method === 'navigation.requestFocusRecovery')
    return document.querySelector<HTMLElement>('header a.restore')?.focus()
  if (!controls) return reject()
  switch (method) {
    case 'settings.setField':
      if (typeof p.key === 'string' && scalar(p.value)) return controls.change({ [p.key]: p.value })
      break
    case 'settings.setValues':
      if (values(p.values)) return controls.change(p.values)
      break
    case 'settings.resolveConflict':
      if (typeof p.key === 'string' && (p.choice === 'mine' || p.choice === 'remote'))
        return controls.choose(p.key, p.choice)
      break
    case 'settings.resetDraft':
      return controls.reset()
    case 'settings.reload':
      return controls.reload()
    case 'settings.save':
      return controls.save()
  }
  return reject()
}
