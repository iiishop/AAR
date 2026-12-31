import { expect, it, vi } from 'vitest'
import { dispatch } from './rpc'
import type { Launch } from './Launch'
import type { FrameMessage } from './contract'

const context = {
  pluginId: 'other',
  target: 'other/main/panel',
  subjectId: 's',
  kind: 'panel',
  revision: 42,
  label: '面板',
} as const
const change = {
  contract: 'Host.Status.Command',
  expectedSubjectId: 's',
  expectedRevision: 1,
  changeId: 'change',
  operation: 'restore-last-good',
  payload: { confirm: true },
}
function setup() {
  const call = vi.fn(),
    navigate = vi.fn()
  const launch = { call, navigate } as unknown as Launch
  const signal = new AbortController().signal
  const send = (
    params: Record<string, unknown>,
    method: Extract<FrameMessage, { type: 'aar:rpc' }>['method'] = 'ports.command',
  ) => dispatch({ type: 'aar:rpc', id: '1', method, params }, context, launch, signal, vi.fn())
  return { call, signal, send, navigate }
}
it('forwards status calls without substituting the graph revision or accepting injected fields', () => {
  const { send, call, signal } = setup()
  send({ ...change, launchToken: 'untrusted' })
  expect(call).toHaveBeenCalledWith(change.contract, change, signal)
  const query = { contract: 'Host.Status.Query', operation: 'snapshot' }
  send(query, 'ports.query')
  expect(call).toHaveBeenCalledWith(query.contract, query, signal)
  const targetPort = 'other/main/data'
  send({ operation: 'get', targetPort }, 'ports.query')
  expect(call).toHaveBeenCalledWith(
    'Host.Management.Query',
    { operation: 'get', targetPort },
    signal,
  )
})
it.each([
  { operation: 'rebuild-storage' },
  { contract: 'Host.Management.Command' },
  { targetPort: 'other2/main/command' },
  { expectedSubjectId: 'old' },
  { payload: { confirm: false } },
  { expectedRevision: -1 },
])('rejects invalid status commands %o', (override) => {
  const { send, call } = setup()
  expect(() => send({ ...change, ...override })).toThrow('invalid_request')
  expect(call).not.toHaveBeenCalled()
})

it('preserves graph and layout revisions but never accepts a supplied ticket', () => {
  const { send, call, signal } = setup()
  const base = { expectedRevision: 2, expectedSubjectId: 's', changeId: 'next' }
  const query = {
    contract: 'Host.Plugins.Query',
    operation: 'preflight',
    ...base,
    payload: { actions: [{ kind: 'disable', pluginId: 'other' }] },
  }
  send({ ...query, launchToken: 'injected' }, 'ports.query')
  expect(call).toHaveBeenCalledWith(query.contract, query, signal)
  const save = {
    ...base,
    contract: 'Host.Plugins.Command',
    operation: 'save-layout',
    payload: { nodes: {}, viewport: { x: 0, y: 0, zoom: 1 } },
  }
  send({ ...save, launchToken: 'injected' })
  expect(call).toHaveBeenCalledWith(save.contract, save, signal)
  expect(() => send(query)).toThrow('invalid_request')
})
it.each([
  { kind: 'trust' },
  { kind: 'activate' },
  { kind: 'install' },
  { kind: 'enable', stageId: 'stage' },
])('keeps installer actions out of panel RPC %o', (action) => {
  const { send, call } = setup()
  for (const read of [true, false]) {
    expect(() =>
      send(
        {
          ...change,
          contract: read ? 'Host.Plugins.Query' : 'Host.Plugins.Command',
          operation: read ? 'preflight' : 'commit',
          payload: { actions: [action] },
        },
        read ? 'ports.query' : 'ports.command',
      ),
    ).toThrow('invalid_request')
  }
  expect(call).not.toHaveBeenCalled()
})
