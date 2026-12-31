// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest'
import {
  render,
  screen,
  cleanup,
  act,
  fireEvent,
  renderHook,
  waitFor,
} from '@testing-library/react'
import { useLayout, positions } from './Layout'
import { Preview } from './Preview'
import { directory, upload } from './folders'
import { useImport } from './Install'
import { type Graph, type Layout, type Package, mismatch, endpoints } from './graph'
import { useHost, type Host } from './useHost'
import { Rejection, type Bridge } from './api'

afterEach(cleanup)
const pkg = (pluginId: string) =>
  ({
    manifest: { pluginId, name: pluginId, parts: [{ id: 'p', ports: [] }] },
  }) as unknown as Package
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
    view: { graph, layout, panelOverrides: {}, contributions: [] },
    call,
    run: vi.fn().mockResolvedValue({ graph, contributions: [] }),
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
  const call = vi.fn().mockResolvedValue({ outcome: 'committed' })
  const { result } = renderHook(() => useImport({ ...host(call), writable: true, review: call }))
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
  expect(result.current.item).toEqual({ outcome: 'committed' })
})
it('revokes stale preflight after an external graph change, requires fresh approval, sends exactly one identical commit', async () => {
  const call = vi.fn().mockResolvedValue(g)
  const done = vi.fn()
  const plan = {
    title: '确认连接',
    actions: [{ kind: 'connect', from: 'a/p/x', to: 'b/p/y' }],
    base: g,
  }
  const view = (graph: Graph) => (
    <Preview host={host(call, graph)} plan={plan} cancel={vi.fn()} done={done} />
  )
  const { rerender } = render(view(g))
  await waitFor(() =>
    expect((screen.getByText('确认连接') as HTMLButtonElement).disabled).toBe(false),
  )
  rerender(view({ ...g, revision: 5 }))
  expect(screen.queryByText('确认连接')).toBeNull()
  fireEvent.click(screen.getByText('按最新装配重新预检'))
  await waitFor(() =>
    expect((screen.getByText('确认连接') as HTMLButtonElement).disabled).toBe(false),
  )
  const button = screen.getByText('确认连接')
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
  expect(call.mock.calls.map((c) => c[0])).toEqual(['preflight', 'preflight', 'commit'])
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

it('does not cancel commit readback when the shell also reports a new revision', async () => {
  let notify!: () => void
  const snapshot = { graph: g, layout, contributions: [], panelOverrides: {} }
  const query = vi.fn().mockResolvedValue(snapshot)
  const bridge = {
    context: { target: 'test/p/show', subjectId: g.subjectId },
    ports: { query },
    subscribe: (cb: (e: object) => void) => {
      notify = () => cb({ type: 'context-update' })
      return () => {}
    },
  } as unknown as Bridge
  const { result } = renderHook(() => useHost(bridge))
  await waitFor(() => expect(result.current.view).toBeDefined())
  let resolve!: (v: object) => void
  query.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r
      }),
  )
  await act(async () => {
    const receipt = result.current.run()
    notify()
    resolve(snapshot)
    expect((await receipt)?.graph.revision).toBe(g.revision)
  })
  await waitFor(() => expect(query).toHaveBeenCalledTimes(3))
  expect(result.current.writable).toBe(false)
})

it('reserves all host ports when placing new nodes next to a populated column', () => {
  const console = {
    pluginId: g.console.pluginId,
    parts: [{ id: 'main', ports: Array(8).fill({}), optional: false }],
  }
  const saved = positions({ ...g, console }, { one: { x: 0, y: 600 } })
  expect(saved.two.y).toBeGreaterThan(32 + 90 + 8 * 48)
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

it.each([0, 5])(
  'shows the actual restored layout r%s after a discarded workspace draft',
  (revision) => {
    const h = host(vi.fn())
    h.view!.layout = { ...layout, revision }
    h.bridge = { context: { draftDiscarded: true } } as unknown as Bridge
    function Example() {
      return useLayout(h).controls
    }
    render(<Example />)
    expect(screen.getByRole('status').textContent).toContain(
      revision ? '布局 r5 · 已恢复上次保存的版本' : '布局 r0 · 已恢复初始布局',
    )
    expect((screen.getByText('保存布局') as HTMLButtonElement).disabled).toBe(true)
  },
)
