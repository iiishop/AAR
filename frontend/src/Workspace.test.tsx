// @vitest-environment jsdom
import { it, expect, vi, afterEach, onTestFinished } from 'vitest'
import { render, screen, cleanup, act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { directory, upload } from './folders'
import { Installer, useImport } from './Install'
import { type Graph, type Package } from './graph'
import { useHost, type Host } from './useHost'
import { Rejection } from './api'

afterEach(cleanup)
const pkg = (pluginId: string) =>
  ({ manifest: { pluginId, name: pluginId, parts: [{ id: 'p', ports: [] }] } }) as unknown as Package
const g: Graph = {
  subjectId: 'subject',
  revision: 4,
  packages: [pkg('one'), pkg('two')],
  console: { pluginId: 'host.console', parts: [] },
  bindings: [],
  compatibility: [],
  gaps: [],
  detached: [],
  absent: [],
  diagnostics: [],
  retainedBindings: [],
}
const host = (call: unknown, graph = g) =>
  ({
    view: { graph, status: {}, ports: { contributions: [] } },
    call,
    run: vi.fn().mockResolvedValue({ graph, ports: { contributions: [] } }),
  }) as unknown as Host
it('reads directory batches through the empty batch, preserving relative paths', async () => {
  const files = Array.from({ length: 103 }, (_, i) => ({
    name: i ? i + '.txt' : 'aar-plugin.json',
    isFile: true,
    file: (done: (f: File) => void) => done(new File(['x'], i ? i + '.txt' : 'aar-plugin.json')),
  }))
  const batches = [files.slice(0, 100), files.slice(100), []]
  const readEntries = vi.fn((done) => done(batches.shift()))
  const entries = await directory(
    { isDirectory: true, createReader: () => ({ readEntries }) } as unknown as FileSystemEntry,
    new AbortController().signal,
  )
  expect(readEntries).toHaveBeenCalledTimes(3)
  expect(upload(entries).getAll('files')).toHaveLength(103)
  expect(() => upload([...entries, entries[0]])).toThrow(/重复/)
})
it('rejects overlapping imports, and ignores delayed directory reads after same-name retry', async () => {
  let release!: (f: FileSystemEntry[]) => void
  const root = {
    isDirectory: true,
    createReader: () => ({
      readEntries: (f: typeof release) => {
        release = f
      },
    }),
  } as unknown as FileSystemEntry
  const file = Object.assign(new File(['{}'], 'aar-plugin.json'), {
    webkitRelativePath: 'notes/aar-plugin.json',
  })
  const call = vi.fn().mockResolvedValue({ stageId: 'new' })
  const { result } = renderHook(() => useImport(host(call)))
  let first!: Promise<void>
  act(() => {
    first = result.current.start(root)
    void result.current.start([file])
  })
  expect(call).not.toHaveBeenCalled()
  await act(async () => {
    result.current.stop()
    await result.current.start([file])
    release([])
    await first
  })
  expect(call).toHaveBeenCalledTimes(1)
  expect(result.current.item).toEqual({ stageId: 'new' })
})
function openInstaller(
  call: ReturnType<typeof vi.fn>,
  split = false,
  disk?: Partial<Package>,
  keys?: string[],
) {
  // jsdom has no native modal lifecycle. Browser tests cover focus and Escape.
  const { showModal, close } = HTMLDialogElement.prototype
  onTestFinished(() => void Object.assign(HTMLDialogElement.prototype, { showModal, close }))
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  const view = host(call)
  const { result } = renderHook(() => useImport(view))
  const item = {
    digest: 'test-digest',
    targetPath: '/plugins/notes',
    stageId: 'test',
    conflict: false,
    manifest: {
      pluginId: 'notes',
      name: '笔记',
      source: '示例',
      version: '1',
      runtime: 'declarative',
      permissions: keys ?? (split ? ['read', 'write'] : ['use']),
      parts: [
        {
          id: 'main',
          optional: false,
          ports: ['Query', 'Command'].map((kind, index) => ({
            contract: 'Host.Management.' + kind,
            interaction: kind.toLowerCase(),
            direction: 'input' as const,
            id: kind,
            permission: split ? (index ? 'write' : 'read') : 'use',
            version: '1',
            scope: 'local',
            min: 0,
            max: null,
            autoConnect: true,
          })),
        },
      ],
    },
  }
  const pkg = {
    relativePath: 'notes',
    digest: item.digest,
    manifest: item.manifest,
    installed: true,
    installedDigest: item.digest,
    enabled: true,
    trusted: true,
    grants: ['read'],
    ...disk,
  } as Package
  act(() => result.current.setItem(disk ? pkg : item))
  const show = (current: Package) => (
    <Installer
      state={result.current}
      host={host(call, { ...g, revision: current === pkg ? 4 : 5, packages: disk ? [current] : [] })}
      done={vi.fn()}
      locate={vi.fn()}
    />
  )
  const { rerender } = render(show(pkg))
  return (grants: string[], changes?: Partial<Package>) => rerender(show({ ...pkg, grants, ...changes }))
}
it('keeps install-only free of grants and discards consent when switching back', async () => {
  const call = vi.fn().mockResolvedValue(g)
  openInstaller(call)
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.getByText('安装详情').getAttribute('aria-haspopup')).toBe('dialog')
  expect(screen.queryByText('SHA-256')).toBeNull()
  fireEvent.click(screen.getByText('安装并启用'))
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.getByText('读写本插件设置')).toBeTruthy()
  await waitFor(() => expect(call.mock.calls.at(-1)?.[2].actions[0].grants).toEqual(['use']))
  expect(call.mock.calls.every((c) => c[0] === 'plugins/preflight')).toBe(true)
  fireEvent.click(screen.getByText('返回'))
  const submit = screen.getByText('仅安装') as HTMLButtonElement
  await waitFor(() => expect(submit.disabled).toBe(false))
  fireEvent.click(submit)
  await waitFor(() => expect(call.mock.calls.at(-1)?.[0]).toBe('plugins/commit'))
  const action = call.mock.calls.at(-1)![2].actions[0]
  expect(action.kind).toBe('install')
  expect(action.grants).toBeUndefined()
})
it('keeps read and write independently selectable only when the manifest separates them', async () => {
  const call = vi.fn().mockResolvedValue(g)
  openInstaller(call, true)
  fireEvent.click(screen.getByText('安装并启用'))
  fireEvent.click(screen.getByRole('checkbox', { name: /读取此插件/ }))
  expect((screen.getByRole('checkbox', { name: /保存此插件/ }) as HTMLInputElement).checked).toBe(false)
  const submit = screen.getByText('同意并启用') as HTMLButtonElement
  await waitFor(() => expect(submit.disabled).toBe(false))
  fireEvent.click(submit)
  await waitFor(() => expect(call.mock.calls.at(-1)?.[0]).toBe('plugins/commit'))
  expect(call.mock.calls.at(-1)![2].actions[0].grants).toEqual(['read'])
})

it('keeps install blocked after a rejected check until a fresh preflight succeeds', async () => {
  const call = vi.fn().mockRejectedValueOnce(new Rejection(409, 'conflict')).mockResolvedValue(g)
  openInstaller(call)
  const retry = await screen.findByText('按最新装配重新预检')
  expect(screen.queryByText('仅安装')).toBeNull()
  fireEvent.click(retry)
  await waitFor(() => expect((screen.getByText('仅安装') as HTMLButtonElement).disabled).toBe(false))
  expect(call.mock.calls.map((c) => c[0])).toEqual(['plugins/preflight', 'plugins/preflight'])
})

it('keeps a restored disk digest disabled in the same transaction as install', async () => {
  const call = vi.fn().mockResolvedValue(g)
  openInstaller(call, false, { installedDigest: 'another-version', grants: ['use'] })
  const submit = screen.getByText('仅安装') as HTMLButtonElement
  await waitFor(() => expect(submit.disabled).toBe(false))
  fireEvent.click(submit)
  await waitFor(() => expect(call.mock.calls.at(-1)?.[0]).toBe('plugins/commit'))
  expect(call.mock.calls[0][2]).toEqual(call.mock.calls.at(-1)![2])
  expect(call.mock.calls[0][2].actions).toMatchObject([
    { kind: 'install', pluginId: 'notes' },
    { kind: 'disable', pluginId: 'notes' },
  ])
})

it('rebases current grants and preserves only explicit choices after another window replaces read with write', async () => {
  const call = vi.fn().mockResolvedValue(g)
  const update = openInstaller(call, true, {})
  fireEvent.click(screen.getByRole('checkbox', { name: /读取此插件/ }))
  update(['write'])
  fireEvent.click(screen.getByText('按最新装配重新预检'))
  await waitFor(() =>
    expect((screen.getByText('授权并启用', { selector: 'button' }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  )
  const labels = [...document.querySelectorAll('.grantList label')].map((x) => x.textContent)
  expect(labels[0]).toContain('新增')
  expect(labels[1]).toContain('撤回')
  fireEvent.click(screen.getByText('安装详情'))
  expect(document.querySelector('.packageInfo dl > dd:last-child')?.textContent).toBe('write')
  fireEvent.click(document.querySelector('.infoView button')!)
  fireEvent.click(screen.getByText('授权并启用', { selector: 'button' }))
  expect(call.mock.calls.at(-1)![2]).toMatchObject({
    expectedRevision: 5,
    actions: [{ grants: ['read'] }],
  })
})

it('blocks a single-action stage install that would silently activate historical trust', async () => {
  const call = vi.fn().mockResolvedValue({
    ...g,
    packages: [{ ...pkg('notes'), enabled: true, effective: true, relativePath: 'notes' }],
  })
  openInstaller(call)
  await screen.findByText(/已阻止安装/)
  expect(screen.queryByText('仅安装')).toBeNull()
  expect(call.mock.calls.map((c) => c[0])).toEqual(['plugins/preflight'])
})

it('requires fresh consent for an expanded digest despite a historical grant of the same name', async () => {
  const call = vi.fn().mockResolvedValue(g)
  openInstaller(call, false, { trusted: false, installedDigest: 'v1', grants: ['use'] })
  fireEvent.click(screen.getByText('安装并启用'))
  expect(screen.queryByText('已授权')).toBeNull()
  expect(screen.getByText('需重新授权')).toBeTruthy()
  expect(screen.queryByText('当前授权')).toBeNull()
  const consent = screen.getByText('同意并启用') as HTMLButtonElement
  await waitFor(() => expect(consent.disabled).toBe(false))
  fireEvent.click(consent)
  expect(call.mock.calls.at(-1)![2].actions).toMatchObject([{ kind: 'activate', grants: ['use'] }])
})

it('removes stale install when another window has already activated the disk package', async () => {
  const call = vi.fn().mockResolvedValue(g)
  const update = openInstaller(call, false, {
    installed: false,
    enabled: false,
    trusted: false,
    installedDigest: null,
    grants: [],
  })
  await waitFor(() => expect((screen.getByText('仅安装') as HTMLButtonElement).disabled).toBe(false))
  update(['use'], { installed: true, enabled: true, trusted: true, installedDigest: 'test-digest' })
  fireEvent.click(screen.getByText('按最新装配重新预检'))
  expect(screen.getByText('已在其他窗口安装并启用')).toBeTruthy()
  expect(screen.queryByText('仅安装')).toBeNull()
  expect(screen.queryByText('授权并启用')).toBeNull()
  expect(call).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('管理启用权限'))
  await waitFor(() =>
    expect(call.mock.calls.at(-1)![2]).toMatchObject({
      expectedRevision: 5,
      actions: [{ kind: 'activate' }],
    }),
  )
})

it('requires an explicit grant after revocation and drops the old digest if changed while open', async () => {
  const call = vi.fn().mockResolvedValue(g)
  const update = openInstaller(call, false, { trusted: false, grants: ['use'] })
  expect(screen.getByText('需重新授权')).toBeTruthy()
  expect(screen.queryByText('已授权')).toBeNull()
  update(['use'], { digest: 'replacement' })
  fireEvent.click(screen.getByText('按最新装配重新预检'))
  expect(screen.queryByText('授权并启用')).toBeNull()
  expect(screen.getByText(/包已变化/)).toBeTruthy()
  expect(call.mock.calls.every((c) => c[0] === 'plugins/preflight')).toBe(true)
})

it.each([false, true])(
  'groups duplicated permission keys once and commits only the intended grants (split=%s)',
  async (split) => {
    const call = vi.fn().mockResolvedValue(g)
    openInstaller(call, split, undefined, split ? ['read', 'read', 'write', 'write'] : ['use', 'use'])
    fireEvent.click(screen.getByText('安装并启用'))
    expect(document.querySelectorAll('.grantList .grant')).toHaveLength(split ? 2 : 1)
    expect(screen.queryAllByRole('checkbox')).toHaveLength(split ? 2 : 0)
    if (split) {
      fireEvent.click(screen.getByRole('checkbox', { name: /读取此插件/ }))
      expect((screen.getByRole('checkbox', { name: /保存此插件/ }) as HTMLInputElement).checked).toBe(
        false,
      )
    }
    const submit = screen.getByText('同意并启用') as HTMLButtonElement
    await waitFor(() => expect(submit.disabled).toBe(false))
    const checked = call.mock.calls.at(-1)![2]
    expect(checked.actions).toMatchObject([{ kind: 'activate', grants: [split ? 'read' : 'use'] }])
    fireEvent.click(submit)
    expect(call.mock.calls.at(-1)![0]).toBe('plugins/commit')
    expect(call.mock.calls.at(-1)![2]).toEqual(checked)
  },
)

it('isolates a failed panel upload without replaying it or masking session loss', async () => {
  const onClear = vi.fn()
  const send = vi
    .fn()
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json({ stageId: 'retry' }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (path) =>
      path === '/api/ports/ui-stage' ? send() : Response.json({ subjectId: 'subject' }),
    )
  onTestFinished(() => fetchMock.mockRestore())
  const { result } = renderHook(() =>
    useHost({
      session: { csrfToken: 'test', expiresAt: 'unused' },
      onClear,
      onSession: vi.fn(),
    }),
  )
  await waitFor(() => expect(result.current.busy).toBe(false))
  const stage = () =>
    result.current.call('ports/ui-stage', new AbortController().signal, new FormData(), true)
  for (const count of [1, 2]) {
    await act(async () => {
      await expect(stage()).rejects.toThrow('stage_unconfirmed')
    })
    expect(send).toHaveBeenCalledTimes(count)
    expect(result.current.stale).toBe(false)
    expect(result.current.busy).toBe(false)
    expect(onClear).not.toHaveBeenCalled()
  }
  await act(async () => {
    await expect(stage()).resolves.toEqual({ stageId: 'retry' })
    await expect(stage()).rejects.toMatchObject({ status: 401 })
  })
  expect(onClear).toHaveBeenCalledWith('会话已失效，请重新登录。')
})
