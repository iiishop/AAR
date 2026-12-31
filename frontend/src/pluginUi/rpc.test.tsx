// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { request } from '../api'
import type { Contribution } from '../graph'
import type { Host } from '../useHost'
import type { AarPluginUiContext } from './contract'
import { PluginLaunch, type Launch } from './Launch'
import { dispatch } from './rpc'

afterEach(cleanup)

const panel: AarPluginUiContext = {
  pluginId: 'demo',
  target: 'demo/main/ui',
  label: 'Demo',
  kind: 'panel',
  subjectId: 'subject',
  revision: 1,
}
const settings = { ...panel, kind: 'settings' as const }
const targetPort = 'demo/main/data'
const signal = new AbortController().signal
const save = {
  operation: 'save' as const,
  payload: { enabled: true },
  expectedSubjectId: panel.subjectId,
  expectedRevision: 1,
  expectedSettingsRevision: 0,
  changeId: 'edit',
}

async function mount(context: AarPluginUiContext) {
  const ticket = {
    target: context.target,
    kind: context.kind,
    digest: '1',
    launchId: 'id',
    launchToken: 'token',
    entryUrl: '/api/plugin-ui/token/__aar_host__.html',
  }
  const pkg = {
    manifest: { pluginId: context.pluginId },
    trusted: true,
    effective: true,
    grants: ['ui.execute'],
    digest: ticket.digest,
  }
  const call = vi.fn().mockResolvedValue(undefined).mockResolvedValueOnce(ticket)
  const host = {
    view: { graph: { packages: [pkg], bindings: [] }, status: {} },
    call,
  } as unknown as Host
  const item = {
    pluginId: context.pluginId,
    id: context.target,
    page: context.kind === 'settings' ? {} : undefined,
  } as Contribution
  let launch: Launch
  render(
    <PluginLaunch host={host} item={item}>
      {(session) => {
        launch = session
        return null
      }}
    </PluginLaunch>,
  )
  await waitFor(() => expect(launch).toBeDefined())
  call.mockClear()
  function send(
    method: 'ports.query' | 'ports.command' | 'navigation.reviewPlugin' | 'plugins.stageReview',
    params: Record<string, unknown>,
    requestSignal = signal,
  ) {
    return dispatch(
      { type: 'aar:rpc', id: '1', method, params },
      context,
      launch,
      requestSignal,
      vi.fn(),
    )
  }
  return { call, send }
}

it('routes panel commands and polling independently while a command is pending', async () => {
  const { call, send } = await mount(panel)
  let finish!: () => void
  call.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  const start = send('ports.command', { targetPort, operation: 'start' })
  const payload = { filters: [null, false, 0.5, { key: 'a' }] }
  await send('ports.query', { targetPort, operation: 'items.poll', payload })
  await send('ports.command', { targetPort, operation: 'cancel', expectedRevision: 1 })
  expect(call.mock.calls).toEqual([
    [
      'ports/ui-call',
      signal,
      { launchToken: 'token', contract: 'Host.Management.Command', targetPort, operation: 'start' },
      false,
    ],
    [
      'ports/ui-call',
      signal,
      {
        launchToken: 'token',
        contract: 'Host.Management.Query',
        targetPort,
        operation: 'items.poll',
        payload,
      },
      false,
    ],
    [
      'ports/ui-call',
      signal,
      {
        launchToken: 'token',
        contract: 'Host.Management.Command',
        targetPort,
        operation: 'cancel',
        expectedRevision: 1,
      },
      false,
    ],
  ])
  finish()
  await start
})

it('rejects invalid targets, operations, concurrency fields and non-JSON data before forwarding', async () => {
  const { call, send } = await mount(panel)
  const cyclic: unknown[] = []
  cyclic.push(cyclic)
  for (const method of ['ports.query', 'ports.command'] as const) {
    for (const port of [undefined, 'demo2/main/data', null])
      expect(() => send(method, { targetPort: port, operation: 'get' })).toThrow('invalid_request')
    for (const operation of ['', 'a'.repeat(65), 'a b', '.read', '读', 42, 'save'])
      expect(() => send(method, { targetPort, operation })).toThrow('invalid_request')
    for (const payload of [
      cyclic,
      new Date(),
      Object.create(null),
      [Infinity],
      { x: undefined },
      () => {},
      1n,
    ])
      expect(() => send(method, { targetPort, operation: 'read', payload })).toThrow(
        'invalid_request',
      )
  }
  for (const fields of [
    { expectedSubjectId: 'other' },
    { expectedRevision: -1 },
    { expectedSettingsRevision: 0.5 },
    { changeId: 42 },
  ])
    expect(() => send('ports.command', { targetPort, operation: 'start', ...fields })).toThrow(
      'invalid_request',
    )
  expect(() => send('ports.command', save)).toThrow('invalid_request')
  expect(call).not.toHaveBeenCalled()
})

it('keeps settings get/save strict and serializes only save, including explicit targets', async () => {
  const { call, send } = await mount(settings)
  for (const port of [undefined, settings.target]) {
    for (const method of ['ports.command', 'ports.query'] as const)
      expect(() => send(method, { targetPort: port, operation: 'start' })).toThrow(
        'invalid_request',
      )
  }
  for (const fields of [
    { payload: { x: [] } },
    { expectedSubjectId: 'other' },
    { expectedRevision: -1 },
    { expectedSettingsRevision: undefined },
    { changeId: null },
  ])
    expect(() => send('ports.command', { ...save, ...fields })).toThrow('invalid_request')
  expect(call).not.toHaveBeenCalled()
  await send('ports.query', { operation: 'get' })
  expect(call).toHaveBeenLastCalledWith(
    'ports/ui-call',
    signal,
    expect.objectContaining({ contract: 'Host.Management.Query' }),
    false,
  )
  await send('ports.command', save)
  expect(call).toHaveBeenLastCalledWith(
    'ports/ui-call',
    signal,
    { ...save, contract: 'Host.Management.Command', launchToken: 'token' },
    true,
  )
  await send('ports.command', { targetPort, operation: 'start' })
  expect(call).toHaveBeenLastCalledWith(
    'ports/ui-call',
    signal,
    expect.objectContaining({ contract: 'Host.Management.Command' }),
    false,
  )
})

it('posts a generic command with the host CSRF header and ignores frame routing overrides', async () => {
  const { call, send } = await mount(panel)
  const fetch = vi.fn().mockResolvedValue(Response.json({ accepted: true }))
  vi.stubGlobal('fetch', fetch)
  try {
    call.mockImplementationOnce((path, signal, body) => request(path, signal, body, 'test-csrf'))
    expect(
      await send('ports.command', {
        operation: 'get',
        targetPort,
        payload: null,
        launchToken: 'ignored',
        contract: 'Host.Management.Query',
      }),
    ).toEqual({ accepted: true })
    expect(fetch).toHaveBeenCalledWith(
      '/api/ports/ui-call',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Aar-Csrf': 'test-csrf' }),
      }),
    )
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      operation: 'get',
      targetPort,
      payload: null,
      launchToken: 'token',
      contract: 'Host.Management.Command',
    })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('requires host approval for review and serializes stage requests without revealing a ticket', async () => {
  const { call, send } = await mount(panel)
  call.mockRejectedValueOnce(new Error('permission'))
  await expect(send('navigation.reviewPlugin', { pluginId: 'demo' })).rejects.toThrow('permission')
  expect(call.mock.calls[0]).toEqual([
    'ports/ui-review',
    signal,
    { launchToken: 'token', pluginId: 'demo' },
  ])
  const file = new File(['{}'], 'aar-plugin.json')
  let reject!: (reason: Error) => void
  call.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail
    }),
  )
  const params = { files: [{ file, path: file.name }], targetPort, launchToken: 'injected' }
  const first = send('plugins.stageReview', params)
  await expect(send('plugins.stageReview', params)).rejects.toThrow()
  await waitFor(() => expect(call).toHaveBeenCalledTimes(2))
  expect(call.mock.calls[1]).toEqual([
    'ports/ui-stage',
    signal,
    expect.any(FormData),
    true,
    false,
    { 'X-Aar-Ui-Launch': 'token', 'X-Aar-Ui-Port': targetPort },
  ])
  reject(new Error('permission'))
  await expect(first).rejects.toThrow('permission')
  expect(document.querySelector('dialog')).toBeNull()
})

it('snapshots panel files as bytes after validating the whole package and before staging', async () => {
  const { call, send } = await mount(panel)
  const manifest = new File(['{}'], 'aar-plugin.json')
  const binary = new File([new Uint8Array([0, 255, 42])], 'Reader.dll')
  const read = vi.spyOn(binary, 'arrayBuffer')
  const files = [
    { file: binary, path: 'lib/Reader.dll' },
    { file: manifest, path: manifest.name },
  ]
  await expect(send('plugins.stageReview', { files: [...files, ...files] })).rejects.toThrow()
  expect(read).not.toHaveBeenCalled()
  call.mockRejectedValue(new Error('stop before review'))
  read.mockRejectedValueOnce(new DOMException('file changed', 'NotReadableError'))
  await expect(send('plugins.stageReview', { files })).rejects.toThrow('stage_read_failed')
  expect(call).not.toHaveBeenCalled()
  await expect(send('plugins.stageReview', { files })).rejects.toThrow('stop before review')
  const body = call.mock.calls[0][2] as FormData
  const staged = body.getAll('files') as File[]
  expect(staged.map((f) => f.name)).toEqual(['lib/Reader.dll', 'aar-plugin.json'])
  expect(Array.from(new Uint8Array(await staged[0].arrayBuffer()))).toEqual([0, 255, 42])
  expect(read).toHaveBeenCalledTimes(2)
})

it('does not stage a late file read after its panel is closed', async () => {
  const { call, send } = await mount(panel)
  const file = new File(['{}'], 'aar-plugin.json')
  const controller = new AbortController()
  vi.spyOn(file, 'arrayBuffer').mockImplementationOnce(async () => {
    controller.abort()
    return new ArrayBuffer(2)
  })
  await expect(
    send('plugins.stageReview', { files: [{ file, path: file.name }] }, controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' })
  expect(call).not.toHaveBeenCalled()
})
