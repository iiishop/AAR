// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react'
import { Canvas } from './Canvas'
import { Rejection } from './api'
import { directoryRows } from './Directory'
import { packageStatus } from './Nodes'
import type { Graph, Package, Port } from './graph'
import type { LayoutState } from './Layout'
import type { Host } from './useHost'

const fitView = vi.fn()
vi.mock('@xyflow/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@xyflow/react')>()),
  ReactFlow: () => null,
  useReactFlow: () => ({ fitView, getInternalNode: () => undefined, getNode: () => undefined }),
  useViewport: () => ({ zoom: 1, x: 0, y: 0 }),
  useNodesInitialized: () => true,
}))
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
const pkg = (id: string, path: string, extra: Partial<Package> = {}) =>
  ({
    manifest: { pluginId: id, name: '记录', parts: [] },
    relativePath: path,
    groupPath: path.split('/').slice(0, -1).join('/'),
    installed: true,
    trusted: true,
    enabled: false,
    grants: [],
    parts: [],
    ...extra,
  }) as Package
const graph: Graph = {
  subjectId: 'a',
  revision: 1,
  packages: [pkg('two', 'team/group/b'), pkg('one', 'team/group/a', { enabled: true })],
  console: { pluginId: 'host.console', parts: [] },
  bindings: [],
  detached: [],
  gaps: [],
  retainedBindings: [],
  compatibility: [],
  absent: [{ pluginId: 'lost', installedVersion: '2.0' }],
  diagnostics: [{ code: 'invalid_manifest', message: 'bad/path' }],
}
const call = vi.fn().mockResolvedValue(graph)
function board(g = graph, flags: Partial<Host> = {}, setImpacted = vi.fn()) {
  return (
    <Canvas
      title="插件画布"
      host={
        {
          call,
          writable: true,
          view: { graph: g, contributions: [], panelOverrides: {} },
          run: vi.fn(),
          ...flags,
        } as Host
      }
      g={g}
      open={vi.fn()}
      setImpacted={setImpacted}
      layout={{ reset: 0 } as LayoutState}
    />
  )
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const search = () => screen.getByRole('searchbox') as HTMLInputElement
const query = (value: string) => fireEvent.change(search(), { target: { value } })
const tree = () => screen.getByRole('group', { name: '目录条目' })

it('keeps distinct labels and counts only outstanding issues once per row', () => {
  const states: Partial<Package>[] = [
    { enabled: true },
    {},
    { trusted: false },
    { installed: false, trusted: false },
    { pendingRestart: true },
    { pendingRestart: true, fault: 'failed' },
    { fault: 'failed', conflict: true },
  ]
  const packages = states.map((state, i) => pkg('p' + i, 'path' + i, state))
  expect(packages.map((p) => packageStatus(p).label)).toEqual([
    '已启用',
    '已停用',
    '待授权',
    '已发现',
    '待重启',
    '故障',
    '冲突',
  ])
  const rows = directoryRows({ ...graph, packages })
  expect(rows.filter((r) => r.attention)).toHaveLength(5)
  expect(rows[6]).toMatchObject({ id: 'conflict/path6', subtitle: 'path6' })
})
it('intersects search and attention across all sources, including missing and scan-only matches', () => {
  render(board())
  query(' TEAM / group \\ a ')
  expect(button(/记录 · one/).textContent).toContain('one')
  fireEvent.click(button('待处理 2'))
  expect(screen.getByText('没有匹配的条目')).toBeTruthy()
  query('lost')
  expect(screen.queryByText('没有匹配的条目')).toBeNull()
  expect(within(tree()).getAllByRole('button')).toHaveLength(1)
  fireEvent.click(button(/lost/))
  expect(button('查看详情')).toBeTruthy()
  query('invalid_manifest')
  expect(screen.queryByText('查看详情')).toBeNull()
  fireEvent.click(button(/扫描异常/))
  expect(screen.queryByText('查看详情')).toBeNull()
  expect(screen.getByText(/请检查清单格式/)).toBeTruthy()
  fireEvent.keyDown(search(), { key: 'Escape', isComposing: true })
  expect(search().value).toBe('invalid_manifest')
  fireEvent.keyDown(search(), { key: 'Escape' })
  expect(search().value).toBe('')
  expect(document.activeElement).toBe(search())
})
it('moves the tab stop independently of selection and restores hidden scroll and focus through details', () => {
  render(board())
  query('team')
  fireEvent.keyDown(search(), { key: 'ArrowDown' })
  const first = button(/记录 · one/),
    last = button(/记录 · two/)
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: 'End' })
  expect(document.activeElement).toBe(last)
  expect(first.tabIndex).toBe(-1)
  expect(last.hasAttribute('aria-current')).toBe(false)
  fireEvent.click(last)
  expect(screen.queryByText(/文件缺失/)).toBeNull()
  const box = tree()
  box.scrollTop = 211
  const inspect = button('查看详情')
  inspect.focus()
  fireEvent.click(inspect)
  box.scrollTop = 0
  expect(document.activeElement).toBe(button('返回目录'))
  fireEvent.click(button('返回目录'))
  expect(tree().scrollTop).toBe(211)
  expect(document.activeElement).toBe(last)
  expect(search().value).toBe('team')
  expect(last.getAttribute('aria-current')).toBe('true')
})
it.each([
  ['one', '停用插件', 'disable'],
  ['two', '启用插件', 'enable'],
  ['one', '撤回授权', 'revoke'],
  ['one', '卸载插件', 'uninstall'],
  ['one', '停用部件', 'disable', 'extra'],
  ['two', '启用部件', 'enable', 'extra'],
])(
  'sends JSON-safe actions for %s %s through preview and commit',
  async (pluginId, title, kind, part?: string) => {
    const g = structuredClone(graph)
    const item = g.packages.find((x) => x.manifest.pluginId === pluginId)!
    item.parts = [{ id: 'extra', enabled: item.enabled, effective: item.enabled, fault: null }]
    item.manifest.parts = [{ id: 'extra', optional: true, ports: [] }]
    render(board(g, { run: vi.fn().mockResolvedValue({ graph: g, contributions: [] }) }))
    fireEvent.click(button(new RegExp('记录 · ' + pluginId)))
    fireEvent.click(button('查看详情'))
    fireEvent.click(button(title))
    await waitFor(() => expect((button(title) as HTMLButtonElement).disabled).toBe(false))
    const actions = [part ? { kind, pluginId, part } : { kind, pluginId }]
    expect(call.mock.calls[0][0]).toBe('preflight')
    expect(call.mock.calls[0][2].actions).toStrictEqual(actions)
    fireEvent.click(button(title))
    await waitFor(() => expect(call.mock.calls[1]?.[0]).toBe('commit'))
    expect(call.mock.calls[1][2]).toStrictEqual(call.mock.calls[0][2])
  },
)

it.each([false, true])(
  'distinguishes all parts disabled from an inactive enabled part (%s)',
  async (enabled) => {
    const g = structuredClone(graph)
    const item = g.packages[1]
    item.effective = true
    item.parts = [{ id: 'extra', enabled: true, effective: true, fault: null }]
    item.manifest.parts = [{ id: 'extra', optional: true, ports: [] }]
    const predicted = structuredClone(g)
    predicted.packages[1].effective = false
    predicted.packages[1].parts[0].effective = false
    predicted.packages[1].parts[0].enabled = enabled
    call.mockResolvedValueOnce(predicted)
    render(board(g))
    fireEvent.click(button(/记录 · one/))
    fireEvent.click(button('查看详情'))
    fireEvent.click(button('停用部件'))
    await waitFor(() => expect((button('停用部件') as HTMLButtonElement).disabled).toBe(false))
    expect(!!screen.queryByText(/未生效，请核对授权和连接/)).toBe(enabled)
  },
)

it('marks navigation removed by whole-package preflight until cancellation', async () => {
  const g = structuredClone(graph)
  const item = g.packages[1]
  const port = {
    id: 'edit',
    contract: 'Manager.UI.SettingsPage',
    direction: 'output',
    page: { title: '内容' },
  } as Port
  item.parts = [{ id: 'main', enabled: true, effective: true, fault: null }]
  item.manifest.parts = [{ id: 'main', optional: false, ports: [port] }]
  g.bindings = [{ from: 'one/main/edit', to: 'host.console/main/settings' }]
  const mark = vi.fn()
  render(board(g, {}, mark))
  fireEvent.click(button(/记录 · one/))
  fireEvent.click(button('查看详情'))
  fireEvent.click(button('停用插件'))
  await waitFor(() => expect(mark).toHaveBeenLastCalledWith(['one/main/edit']))
  fireEvent.click(button('取消'))
  await waitFor(() => expect(mark).toHaveBeenLastCalledWith([]))
})

it('keeps a removed package selected only while its installation remains and previews actual uninstall', async () => {
  const { rerender } = render(board())
  fireEvent.click(button(/记录 · one/))
  const g = {
    ...graph,
    revision: 2,
    packages: [pkg('new', 'a')],
    absent: [{ pluginId: 'one', installedVersion: '1.3' }],
  }
  rerender(board(g))
  expect(fitView).toHaveBeenCalledTimes(1)
  expect(button(/one · 文件缺失/).getAttribute('aria-current')).toBe('true')
  fireEvent.click(button('查看详情'))
  expect(screen.getByText(/安装版本 1.3/)).toBeTruthy()
  const remove = button('卸载插件')
  remove.focus()
  fireEvent.click(remove)
  await waitFor(() =>
    expect(call.mock.calls[0]?.[2].actions).toStrictEqual([{ kind: 'uninstall', pluginId: 'one' }]),
  )
  fireEvent.click(button('取消'))
  expect(document.activeElement).toBe(button('卸载插件'))
  fireEvent.click(button('返回目录'))
  rerender(board({ ...g, revision: 3, absent: [] }))
  expect(screen.queryByText('查看详情')).toBeNull()
  expect(document.querySelector('.leaf[aria-current]')).toBeNull()
})
it('does not advertise or consume internal, blocked, cancelled or malformed drops', () => {
  const { container, rerender } = render(board())
  const work = container.querySelector('.work')!
  const overlay = () => container.querySelector('.dropTarget')
  const files = {
    dataTransfer: {
      types: ['Files'],
      items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) }],
    },
  }
  const text = { dataTransfer: { types: ['text/plain'] } }
  fireEvent.dragOver(work, text)
  expect(overlay()).toBeNull()
  fireEvent.dragStart(work)
  fireEvent.dragOver(work, files)
  expect(overlay()).toBeNull()
  fireEvent.dragEnd(work)
  for (const flags of [{ stale: true }, { busy: true }]) {
    rerender(board(graph, flags))
    fireEvent.dragOver(work, files)
    expect(overlay()).toBeNull()
  }
  rerender(board())
  fireEvent.click(button(/记录 · two/))
  fireEvent.dragEnter(work, files)
  expect(overlay()).toBeTruthy()
  fireEvent.blur(window)
  expect(overlay()).toBeNull()
  fireEvent.drop(work, files)
  expect(screen.getByText(/请拖入完整文件夹/)).toBeTruthy()
  expect(button(/记录 · two/).getAttribute('aria-current')).toBe('true')
  fireEvent.click(button('查看详情'))
  fireEvent.dragOver(work, files)
  expect(overlay()).toBeNull()
  fireEvent.drop(work, text)
  fireEvent.drop(work, files)
  expect(button('返回目录')).toBeTruthy()
  expect(call).not.toHaveBeenCalled()
})

it('keeps rescan focus, suppresses double clicks and invalidates state on subject change', async () => {
  let finish!: (value: unknown) => void
  const run = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const { rerender } = render(board(graph, { run: run as Host['run'] }))
  query('team')
  fireEvent.click(button(/记录 · one/))
  const refresh = button('重新扫描')
  refresh.focus()
  fireEvent.click(refresh)
  fireEvent.click(refresh)
  expect(run).toHaveBeenCalledTimes(1)
  expect(refresh.getAttribute('aria-busy')).toBe('true')
  finish(undefined)
  await screen.findByText(/未确认扫描结果/)
  expect(document.activeElement).toBe(refresh)
  expect(search().value).toBe('team')
  rerender(board({ ...graph, subjectId: 'new' }))
  expect(search().value).toBe('')
  expect(document.querySelector('.leaf[aria-current]')).toBeNull()
})

it('keeps conflict paths distinct and does not propose authorization for an isolated node', () => {
  const packages = ['a', 'b'].map((path) => pkg('shared', 'team/' + path, { conflict: true }))
  render(board({ ...graph, packages }))
  query('shared')
  const matches = within(tree()).getAllByRole('button')
  expect(matches.map((e) => e.textContent)).toEqual(['记录team/a冲突', '记录team/b冲突'])
  fireEvent.click(matches[1])
  expect(matches[1].getAttribute('aria-current')).toBe('true')
  fireEvent.click(button('查看详情'))
  expect(screen.queryByText('核对安装与授权')).toBeNull()
  expect(screen.queryByText('卸载插件')).toBeNull()
})

it.each(['team.reader', 'team.writer'])(
  'shows the exact missing installation %s throughout uninstall review',
  async (id) => {
    const absent = ['team.reader', 'team.writer'].map((pluginId) => ({
      pluginId,
      installedVersion: '1.0',
    }))
    render(board({ ...graph, absent }))
    fireEvent.click(button(new RegExp(id)))
    fireEvent.click(button('查看详情'))
    const remove = button('卸载插件')
    remove.focus()
    fireEvent.click(remove)
    await waitFor(() => expect(call).toHaveBeenCalled())
    const preview = within(document.querySelector<HTMLElement>('.preview')!)
    expect(preview.getByText(id)).toBeTruthy()
    expect(preview.getByText(/缺失/)).toBeTruthy()
    expect(preview.getByText(/移除安装和信任/)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.activeElement).toBe(button('卸载插件'))
  },
)

it.each([false, true])(
  'restores the independent directory cursor after details (deleted=%s)',
  (deleted) => {
    const { rerender } = render(board())
    query('team')
    fireEvent.keyDown(search(), { key: 'ArrowDown' })
    const first = button(/记录 · one/),
      last = button(/记录 · two/)
    fireEvent.click(first)
    fireEvent.keyDown(first, { key: 'End' })
    expect(document.activeElement).toBe(last)
    const inspect = button('查看详情')
    inspect.focus()
    fireEvent.click(inspect)
    if (deleted) rerender(board({ ...graph, revision: 2, packages: [graph.packages[1]] }))
    fireEvent.click(button('返回目录'))
    expect(document.activeElement).toBe(deleted ? first : last)
    expect(first.getAttribute('aria-current')).toBe('true')
  },
)
it('moves focus next to a deleted selection without selecting a replacement', () => {
  const { rerender } = render(board())
  query('team')
  fireEvent.keyDown(search(), { key: 'ArrowDown' })
  fireEvent.click(button(/记录 · one/))
  fireEvent.click(button('查看详情'))
  rerender(board({ ...graph, revision: 2, packages: [graph.packages[0]] }))
  fireEvent.click(button('返回目录'))
  expect(document.activeElement).toBe(button(/记录 · two/))
  expect(document.querySelector('.leaf[aria-current]')).toBeNull()
})

it('reveals a focused row only when new drop feedback clips it', () => {
  const { container } = render(board())
  query('team')
  const box = tree(),
    last = button(/记录 · two/)
  Object.defineProperty(box, 'clientHeight', {
    get: () => (container.querySelector('.feedback') ? 56 : 100),
  })
  const reveal = vi.fn()
  Object.defineProperties(last, {
    offsetTop: { value: 44 },
    offsetHeight: { value: 56 },
    scrollIntoView: { value: reveal },
  })
  last.focus()
  fireEvent.click(last)
  expect(reveal).not.toHaveBeenCalled()
  fireEvent.drop(container.querySelector('.work')!, {
    dataTransfer: { types: ['Files'], items: [{ kind: 'file' }] },
  })
  expect(document.activeElement).toBe(last)
  expect(reveal).toHaveBeenCalledWith({ block: 'nearest' })
})

it('reveals the matching original after staged conflict cleanup without clearing search', async () => {
  const review = vi.fn().mockResolvedValue({ outcome: 'locate', pluginId: 'one' })
  const { container } = render(board(graph, { review }))
  query('team')
  const original = button(/记录 · one/),
    reveal = vi.fn()
  Object.defineProperty(original, 'scrollIntoView', { value: reveal })
  fireEvent.click(button(/记录 · two/))
  const file = Object.assign(new File(['{}'], 'aar-plugin.json'), {
    webkitRelativePath: 'a/aar-plugin.json',
  })
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } })
  await waitFor(() => expect(reveal).toHaveBeenCalledWith({ block: 'nearest' }))
  expect(review).toHaveBeenCalledWith([{ path: 'aar-plugin.json', file }])
  expect(search().value).toBe('team')
  expect(document.activeElement).toBe(original)
  expect(original.getAttribute('aria-current')).toBe('true')
})

const many = {
  ...graph,
  packages: Array.from({ length: 28 }, (_, i) =>
    pkg('team.test' + (i + 10), 'team/dept/' + (i + 10)),
  ),
}

function openFromHint() {
  const inspect = button('查看详情')
  inspect.focus()
  fireEvent.click(inspect)
}

it.each(['wheel', 'End'])(
  'restores the last page independently of selection after %s',
  (method) => {
    render(board(many))
    query('team\\dept')
    const first = button(/team.test10/),
      last = button(/team.test37/),
      box = tree()
    const reveal = vi.fn()
    Object.defineProperty(box, 'clientHeight', { value: 516 })
    Object.defineProperties(first, {
      offsetTop: { value: 28 },
      offsetHeight: { value: 56 },
      scrollIntoView: { value: reveal },
    })
    Object.defineProperties(last, {
      offsetTop: { value: 1540 },
      offsetHeight: { value: 56 },
      scrollIntoView: { value: reveal },
    })
    first.focus()
    fireEvent.click(first)
    if (method === 'End') fireEvent.keyDown(first, { key: 'End' })
    else fireEvent.wheel(box, { deltaY: 1600 })
    box.scrollTop = 1080
    reveal.mockClear()
    openFromHint()
    box.scrollTop = 0
    fireEvent.click(button('返回目录'))
    expect(box.scrollTop).toBe(1080)
    expect(document.activeElement).toBe(method === 'End' ? last : first)
    expect(first.getAttribute('aria-current')).toBe('true')
    expect(search().value).toBe('team\\dept')
    expect(reveal).not.toHaveBeenCalled()
  },
)

it('returns to the search field when it filtered out the selection', () => {
  render(board(many))
  fireEvent.click(button(/team.test12/))
  search().focus()
  query('team.test3')
  openFromHint()
  fireEvent.click(button('返回目录'))
  expect(document.activeElement).toBe(search())
  expect(search().value).toBe('team.test3')
  expect(button(/team.test30/).hasAttribute('aria-current')).toBe(false)
  query('')
  expect(button(/team.test12/).getAttribute('aria-current')).toBe('true')
})

it('returns to row 21 without selecting it if row 20 disappears during inspection', () => {
  const { rerender } = render(board(many))
  query('team/dept')
  fireEvent.click(button(/team.test20/))
  openFromHint()
  rerender(
    board({
      ...many,
      revision: 2,
      packages: many.packages.filter((p) => p.manifest.pluginId !== 'team.test20'),
    }),
  )
  fireEvent.click(button('返回目录'))
  expect(document.activeElement).toBe(button(/team.test21/))
  expect(tree().querySelector('[aria-current=true]')).toBeNull()
})

it('restores the actual recovery control, falling back to its row after recovery', () => {
  const { rerender } = render(board())
  fireEvent.click(button(/lost/))
  const inspect = button('查看详情')
  inspect.focus()
  fireEvent.click(inspect)
  fireEvent.click(button('返回目录'))
  expect(document.activeElement).toBe(inspect)
  fireEvent.click(inspect)
  rerender(
    board({
      ...graph,
      revision: 2,
      absent: [],
      packages: [pkg('lost', 'back'), ...graph.packages],
    }),
  )
  fireEvent.click(button('返回目录'))
  expect(document.activeElement).toBe(button(/记录 · lost/))
})

it('adjusts a previously visible row only when the restored viewport clips it', () => {
  render(board())
  query('team')
  const box = tree(),
    last = button(/记录 · two/)
  let height = 100
  Object.defineProperty(box, 'clientHeight', { get: () => height })
  const reveal = vi.fn()
  Object.defineProperties(last, {
    offsetTop: { value: 44 },
    offsetHeight: { value: 56 },
    scrollIntoView: { value: reveal },
  })
  last.focus()
  fireEvent.click(last)
  openFromHint()
  height = 80
  fireEvent.click(button('返回目录'))
  expect(document.activeElement).toBe(last)
  expect(reveal).toHaveBeenCalledWith({ block: 'nearest' })
})

it('routes a native folder drop through the chooser checks and discards a cancelled read', async () => {
  const review = vi.fn().mockResolvedValue({ outcome: 'cancelled' })
  const { container } = render(board(graph, { review }))
  const work = container.querySelector('.work')!
  const dataTransfer = {
    types: ['Files'],
    items: [{ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }],
  }
  function drop() {
    fireEvent.dragEnter(work, { dataTransfer })
    const input = container.querySelector<HTMLInputElement>('.folderDrop')!
    Object.defineProperty(input, 'webkitdirectory', { value: true, configurable: true })
    expect(fireEvent.drop(input, { dataTransfer })).toBe(true)
    return input
  }
  const first = drop()
  fireEvent.click(button('取消读取'))
  const next = drop()
  const file = Object.assign(new File(['{}'], 'aar-plugin.json'), {
    webkitRelativePath: 'same/aar-plugin.json',
  })
  fireEvent.change(first, { target: { files: [file] } })
  expect(review).not.toHaveBeenCalled()
  fireEvent.change(next, { target: { files: [file] } })
  await waitFor(() => expect(review).toHaveBeenCalledTimes(1))
  expect(review).toHaveBeenCalledWith([{ path: 'aar-plugin.json', file }])
})
it('gives a local chooser fallback when the sandbox rejects enumeration', async () => {
  const review = vi.fn()
  const { container } = render(board(graph, { review }))
  const dir = {
    isDirectory: true,
    createReader: () => ({
      readEntries: (_: unknown, fail: (e: DOMException) => void) =>
        fail(new DOMException('A URI supplied to the API was malformed')),
    }),
  }
  fireEvent.drop(container.querySelector('.work')!, {
    dataTransfer: { types: ['Files'], items: [{ kind: 'file', webkitGetAsEntry: () => dir }] },
  })
  await screen.findByText('无法读取拖入的文件夹，请点「选择文件夹」')
  expect(button('选择文件夹').getAttribute('aria-disabled')).toBe('false')
  expect(review).not.toHaveBeenCalled()
})

it('keeps the search and allows selecting the same folder after an unconfirmed stage', async () => {
  const review = vi
    .fn()
    .mockRejectedValueOnce(new Rejection(0, 'stage_unconfirmed'))
    .mockResolvedValueOnce({ outcome: 'cancelled' })
  const { container } = render(board(graph, { review }))
  query('team')
  const file = Object.assign(new File(['{}'], 'aar-plugin.json'), {
    webkitRelativePath: 'Reader/aar-plugin.json',
  })
  const choose = () =>
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } })
  choose()
  await screen.findByText(/暂存未确认，未安装。请重选文件夹/)
  expect(search().value).toBe('team')
  expect(button('选择文件夹').getAttribute('aria-disabled')).toBe('false')
  choose()
  await waitFor(() => expect(screen.queryByText(/暂存未确认/)).toBeNull())
  expect(review).toHaveBeenCalledTimes(2)
})
