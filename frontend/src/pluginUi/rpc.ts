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
function json(value: unknown, ancestors = new Set<object>()): boolean {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value !== 'object') return Number.isFinite(value)
  if (ancestors.has(value)) return false
  const array = Array.isArray(value)
  if (array ? Object.getPrototypeOf(value) !== Array.prototype : !record(value)) return false
  const keys = Reflect.ownKeys(value)
  if (array && keys.length !== value.length + 1) return false
  ancestors.add(value)
  const valid = keys.every((key, i) => {
    if (array && key === 'length') return true
    if (typeof key !== 'string' || (array && key !== String(i))) return false
    const field = Object.getOwnPropertyDescriptor(value, key)
    return !!field?.enumerable && 'value' in field && json(field.value, ancestors)
  })
  ancestors.delete(value)
  return valid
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
      contract,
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
    if (contract === 'Host.Plugins.Query' || contract === 'Host.Plugins.Command') {
      const query = contract === 'Host.Plugins.Query'
      if (query !== (method === 'ports.query')) return reject()
      if ((query && operation === 'snapshot') || (!query && operation === 'rescan'))
        return launch.call(contract, { contract, operation, targetPort }, signal)
      if (
        expectedSubjectId !== context.subjectId ||
        !revision(expectedRevision) ||
        typeof changeId !== 'string' ||
        !record(payload) ||
        !json(payload)
      )
        return reject()
      const base = {
        contract,
        targetPort,
        expectedSubjectId: context.subjectId,
        expectedRevision,
        changeId,
      } as const
      if (!query && operation === 'save-layout')
        return launch.call(
          contract,
          { ...base, operation, payload: { nodes: payload.nodes, viewport: payload.viewport } },
          signal,
        )
      const { actions } = payload
      if (
        operation !== (query ? 'preflight' : 'commit') ||
        !Array.isArray(actions) ||
        !actions.every(
          (a) =>
            record(a) &&
            a.stageId == null &&
            typeof a.kind === 'string' &&
            ['connect', 'disconnect', 'enable', 'disable', 'revoke', 'uninstall'].includes(a.kind),
        )
      )
        return reject()
      return launch.call(
        contract,
        { ...base, operation: query ? 'preflight' : 'commit', payload: { actions } },
        signal,
      )
    }
    if (method === 'ports.query' && contract === 'Host.Status.Query' && operation === 'snapshot')
      return launch.call(contract, { contract, operation, targetPort }, signal)
    if (method === 'ports.command' && contract === 'Host.Status.Command') {
      if (operation === 'rescan')
        return launch.call(contract, { contract, operation, targetPort }, signal)
      if (
        expectedSubjectId !== context.subjectId ||
        !revision(expectedRevision) ||
        typeof changeId !== 'string' ||
        !record(payload)
      )
        return reject()
      const base = {
        contract,
        targetPort,
        expectedSubjectId: context.subjectId,
        expectedRevision,
        changeId,
      } as const
      const { panelId, enabled, credentials, confirm } = payload
      if (
        operation === 'toggle-panel' &&
        typeof panelId === 'string' &&
        typeof enabled === 'boolean'
      )
        return launch.call(contract, { ...base, operation, payload: { panelId, enabled } }, signal)
      if (operation === 'set-safe-mode' && typeof enabled === 'boolean')
        return launch.call(contract, { ...base, operation, payload: { enabled } }, signal)
      if (operation === 'restore-last-good' && confirm === true)
        return launch.call(contract, { ...base, operation, payload: { confirm } }, signal)
      if (
        operation === 'save-credentials' &&
        Array.isArray(credentials) &&
        credentials.length <= 256 &&
        credentials.every(
          (c) =>
            record(c) &&
            ['key', 'label', 'provider', 'referenceId'].every((k) => typeof c[k] === 'string'),
        )
      )
        return launch.call(contract, { ...base, operation, payload: { credentials } }, signal)
      return reject()
    }
    if (
      contract !== undefined &&
      contract !== 'Host.Management.Query' &&
      contract !== 'Host.Management.Command'
    )
      return reject()
    if (
      (context.kind === 'panel' && targetPort === undefined) ||
      typeof operation !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(operation) ||
      (payload !== undefined && !json(payload))
    )
      return reject()
    const generic =
      targetPort !== undefined && (context.kind === 'panel' || targetPort !== context.target)
    if (generic && operation !== 'save') {
      const params = { targetPort, operation, payload }
      if (method === 'ports.query') return launch.call('Host.Management.Query', params, signal)
      if (
        (expectedSubjectId !== undefined && expectedSubjectId !== context.subjectId) ||
        (expectedRevision !== undefined && !revision(expectedRevision)) ||
        (expectedSettingsRevision !== undefined && !revision(expectedSettingsRevision)) ||
        (changeId !== undefined && typeof changeId !== 'string')
      )
        return reject()
      return launch.call(
        'Host.Management.Command',
        { ...params, expectedSubjectId, expectedRevision, expectedSettingsRevision, changeId },
        signal,
      )
    }
    if (method === 'ports.query' && operation === 'get')
      return launch.call('Host.Management.Query', { operation, targetPort }, signal)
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
        'Host.Management.Command',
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
  if (method === 'navigation.openRecovery') return launch.navigate(method)
  if (method === 'navigation.openContribution' && typeof p.id === 'string')
    return launch.navigate(method, p.id)
  if (method === 'navigation.reviewPlugin' && typeof p.pluginId === 'string')
    return launch.review(signal, p.pluginId)
  if (method === 'plugins.stageReview') {
    const { files, targetPort } = p
    if (
      !Array.isArray(files) ||
      files.length > 256 ||
      !files.every((f) => record(f) && typeof f.path === 'string' && f.file instanceof File) ||
      (targetPort !== undefined &&
        (typeof targetPort !== 'string' || !targetPort.startsWith(context.pluginId + '/')))
    )
      return reject()
    return launch.review(signal, files, targetPort)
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
