// @vitest-environment jsdom
import { it, expect, vi, afterEach, onTestFinished } from 'vitest'
import { render, screen, cleanup, act, fireEvent, renderHook, waitFor } from '@testing-library/react'
import { useLayout, positions } from './Layout'
import { Preview } from './Preview'
import { directory, upload } from './folders'
import { Installer, useImport } from './Install'
import { type Graph, type Layout, type Package, mismatch, endpoints } from './graph'
import type { Host } from './useHost'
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
const layout: Layout = {
  subjectId: 'subject',
  revision: 1,
  nodes: { one: { x: 0, y: 0 } },
  viewport: { x: 0, y: 0, zoom: 1 },
}
const host = (call: unknown, graph = g) =>
  ({
    view: { graph, layout, status: {}, ports: { contributions: [] } },
    call,
    run: vi.fn().mockResolvedValue({ graph, ports: { contributions: [] } }),
  }) as unknown as Host
it('reserves existing positions before a newly discovered earlier directory', () => {
  const saved = positions(g, {})
  const next = positions({ ...g, packages: [pkg('new'), ...g.packages] }, saved)
  expect(next.one).toEqual(saved.one)
  expect(Object.values(saved)).not.toContainEqual(next.new)
})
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
it('revokes stale preflight after an external graph change, requires fresh approval, sends exactly one identical commit', async () => {
  const call = vi.fn().mockResolvedValue(g)
  const done = vi.fn()
  const plan = { title: '确认连接', actions: [{ kind: 'connect', from: 'a/p/x', to: 'b/p/y' }], base: g }
  const view = (graph: Graph) => (
    <Preview host={host(call, graph)} plan={plan} cancel={vi.fn()} done={done} />
  )
  const { rerender } = render(view(g))
  await waitFor(() => expect((screen.getByText('确认连接') as HTMLButtonElement).disabled).toBe(false))
  rerender(view({ ...g, revision: 5 }))
  expect(screen.queryByText('确认连接')).toBeNull()
  fireEvent.click(screen.getByText('按最新装配重新预检'))
  await waitFor(() => expect((screen.getByText('确认连接') as HTMLButtonElement).disabled).toBe(false))
  const button = screen.getByText('确认连接')
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
  expect(call.mock.calls.map((c) => c[0])).toEqual([
    'plugins/preflight',
    'plugins/preflight',
    'plugins/commit',
  ])
  expect(call.mock.calls[1][2]).toEqual(call.mock.calls[2][2])
  expect(call.mock.calls[2][2].expectedRevision).toBe(5)
})
it('retains local coordinates on 409 until explicitly merged onto the newer layout', async () => {
  const current = { ...layout, revision: 2, nodes: { one: { x: 5, y: 5 }, two: { x: 7, y: 7 } } }
  const call = vi
    .fn()
    .mockRejectedValueOnce(new Rejection(409, 'revision_conflict', current))
    .mockResolvedValue({ ...current, revision: 3 })
  function Example() {
    const l = useLayout(host(call))
    return (
      <>
        <button onClick={() => l.update({ nodes: { one: { x: 9, y: 9 } } })}>移动</button>
        {l.controls}
      </>
    )
  }
  render(<Example />)
  fireEvent.click(screen.getByText('移动'))
  fireEvent.click(screen.getByText('保存布局'))
  await screen.findByText(/布局冲突/)
  expect(call).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByLabelText('one'))
  fireEvent.click(screen.getByText('合并到本地'))
  fireEvent.click(screen.getByText('保存布局'))
  await screen.findByText(/已保存/)
  expect(call.mock.calls[1][2]).toMatchObject({
    expectedRevision: 2,
    nodes: { one: { x: 9, y: 9 }, two: { x: 7, y: 7 } },
  })
})
it('uses port declarations, capacity and graph policy to decide valid manual replacements', () => {
  const from = 'a/p/out',
    to = 'b/p/in',
    old = { from, to: 'c/p/in' }
  const ports = endpoints(g)
  const output = {
    direction: 'output' as const,
    id: 'out',
    scope: 'local',
    contract: 'Example',
    interaction: 'event',
    version: '1.0.0',
    min: 0,
    max: 1,
    permission: 'use',
    autoConnect: false,
  }
  ports.set(from, output)
  ports.set(to, { ...output, id: 'in', direction: 'input' })
  const graph = { ...g, bindings: [old], compatibility: [{ from, to, reason: 'manual_only' }] }
  expect(mismatch(graph, ports, from, to)).toContain('容量已满')
  expect(mismatch(graph, ports, to, from, old)).toBe('')
  expect(
    mismatch({ ...graph, compatibility: [{ from, to, reason: 'version' }] }, ports, to, from, old),
  ).toContain('版本不符')
  expect(mismatch(graph, ports, from, from)).toContain('方向相同')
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

it.each([new Rejection(409, 'revision_conflict'), new DOMException('timeout', 'TimeoutError')])(
  'clears preflight highlights on failed commit without reporting success (%s)',
  async (error) => {
    const after = { ...g, revision: 5 }
    const call = vi.fn().mockResolvedValueOnce(after).mockRejectedValueOnce(error)
    const done = vi.fn(),
      impact = vi.fn()
    const plan = {
      title: '确认断开',
      base: g,
      actions: [{ kind: 'disconnect', from: 'a/p/x', to: 'b/p/y' }],
    }
    render(<Preview host={host(call)} plan={plan} cancel={vi.fn()} done={done} onImpact={impact} />)
    await waitFor(() => expect(impact).toHaveBeenLastCalledWith(after))
    fireEvent.click(screen.getByText('确认断开'))
    await screen.findByRole('alert')
    await waitFor(() => expect(impact).toHaveBeenLastCalledWith(undefined))
    expect(done).not.toHaveBeenCalled()
    expect(call).toHaveBeenCalledTimes(2)
  },
)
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
