// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const credential = { key: 'demo', provider: 'local', referenceId: '123', label: '初始' }
const config = {
  revision: 1,
  credentials: [credential],
  safeMode: false,
  lastKnownGoodRevision: 1,
  panelOverrides: {},
}
const panel = {
  panelId: 'canvas',
  label: '测试画布',
  enabled: false,
  active: false,
  fault: '加载异常',
}

function mount(write: (path: string, options: RequestInit) => Promise<Response>) {
  const data: Record<string, unknown> = {
    health: { status: 'ok', name: 'host', version: '1', utcTime: '2026-01-01T00:00:00Z' },
    'auth/session': { csrfToken: 'test', expiresAt: new Date(Date.now() + 3600000).toISOString() },
    'host/status': {
      ready: true,
      config,
      subjectId: 'subject',
      pluginsPath: '/test',
      databasePath: '/data',
      diagnostics: [],
      recoveryActions: ['rescan', 'safe-mode', 'restore-last-good'],
    },
    'host/panels': { revision: 1, panels: [panel] },
    'ports/console': { ports: [], contributions: [] },
  }
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) =>
    options.method === 'POST' ? write(url, options) : Response.json(data[url.slice(5)]),
  )
  render(<App />)
  return data
}

it('serializes saves, compares the 409 draft and clears private state on 401', async () => {
  let resolve!: (value: Response) => void
  const pending = new Promise<Response>((done) => {
    resolve = done
  })
  const post = vi
    .fn()
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  mount(post)
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '草稿' } })
  const save = screen.getByText('保存配置')
  fireEvent.click(save)
  fireEvent.click(save)
  expect(post).toHaveBeenCalledTimes(1)
  expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
    expectedSubjectId: 'subject',
    expectedRevision: 1,
    changeId: expect.any(String),
    credentials: [{ ...credential, label: '草稿' }],
  })
  const current = { ...config, revision: 2, credentials: [{ ...credential, label: '其他窗口' }] }
  resolve(Response.json({ error: 'revision_conflict', current }, { status: 409 }))
  const conflict = await screen.findByText('名称冲突')
  expect(document.querySelector('#credentials aside')).toBeNull()
  expect(screen.queryByText('其他窗口')).toBeNull()
  fireEvent.click(conflict)
  fireEvent.keyDown(screen.getByText('使用服务端版本'), { key: 'Escape' })
  expect(document.activeElement).toBe(conflict)
  expect(post).toHaveBeenCalledTimes(1)
  fireEvent.click(conflict)
  await screen.findByText('其他窗口')
  screen.getByDisplayValue('草稿')
  expect((save as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('使用服务端版本'))
  screen.getByDisplayValue('其他窗口')
  fireEvent.click(screen.getByText('重新扫描'))
  await screen.findByLabelText('管理令牌')
  expect(screen.queryByText(/未保存的更改已丢失/)).toBeNull()
  expect(screen.queryByDisplayValue('其他窗口')).toBeNull()
  expect(screen.queryByText('/data')).toBeNull()
})

it('keeps a failed panel reachable after an enable receipt', async () => {
  const data = mount(async (path) => {
    expect(path).toBe('/api/host/panels/canvas/enable')
    Object.assign(data['host/status'] as object, { config: { ...config, revision: 2 } })
    data['host/panels'] = { revision: 2, panels: [{ ...panel, enabled: true }] }
    return Response.json({ ...config, revision: 2 })
  })
  fireEvent.click(await screen.findByText('启用'))
  await screen.findByText('重试加载')
  screen.getByText('加载异常')
  await waitFor(() => expect(screen.queryByText('已加载')).toBeNull())
})

it('warns for a retained settings draft before safe mode, but keeps recovery credentials', async () => {
  history.replaceState(null, '', '/')
  const post = vi.fn(async () =>
    Response.json({ status: 'ok', settingsRevision: 1, values: { text: 'original' } }),
  )
  settings(post)
  await openSettings()
  fireEvent.change(await screen.findByDisplayValue('original'), { target: { value: 'edited' } })
  await moveTo('#recovery')
  const safe = await screen.findByText('开启安全模式')
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: 'local-draft' } })
  const calls = post.mock.calls.length
  fireEvent.click(safe)
  screen.getByText('将丢弃未保存的插件设置。')
  fireEvent.keyDown(screen.getByText('取消'), { key: 'Escape' })
  expect(document.activeElement).toBe(safe)
  fireEvent.click(safe)
  fireEvent.click(screen.getByText('取消'))
  expect(post.mock.calls).toHaveLength(calls)
  screen.getByDisplayValue('local-draft')
  history.replaceState(null, '', '/')
})

it('clears the recovery draft when the peer publishes identical content', async () => {
  const post = vi.fn()
  const data = mount(post)
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: 'same' } })
  expect(document.querySelector('#credentials')?.getAttribute('data-dirty')).toBe('true')
  Object.assign(data['host/status'] as object, {
    config: { ...config, revision: 2, credentials: [{ ...credential, label: 'same' }] },
  })
  fireEvent.focus(window)
  await waitFor(() =>
    expect(document.querySelector('#credentials')?.getAttribute('data-dirty')).toBe('false'),
  )
  screen.getByDisplayValue('same')
  expect(post).not.toHaveBeenCalled()
})

it('locks ambiguous writes until refreshed and requires explicit rebasing', async () => {
  const post = vi
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  const data = mount(post)
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '草稿' } })
  const save = screen.getByText('保存配置') as HTMLButtonElement
  fireEvent.click(save)
  await screen.findByText(/操作结果未确认/)
  expect(save.disabled).toBe(true)
  Object.assign(data['host/status'] as object, { config: { ...config, revision: 2 } })
  fireEvent.click(screen.getByText('刷新状态'))
  fireEvent.click(await screen.findByText('配置已更新'))
  expect(screen.queryByText('名称冲突')).toBeNull()
  const rebase = await screen.findByText('保留草稿并更新基准')
  expect(save.disabled).toBe(true)
  fireEvent.click(rebase)
  fireEvent.click(save)
  await screen.findByLabelText('管理令牌')
  expect(post).toHaveBeenCalledTimes(2)
  expect(JSON.parse(post.mock.calls[1][1].body).expectedRevision).toBe(2)
})

it('ignores a late write after logout from another tab', async () => {
  let resolve!: (value: Response) => void
  const pending = new Promise<Response>((done) => {
    resolve = done
  })
  mount(() => pending)
  fireEvent.click(await screen.findByText('启用'))
  const channel = new BroadcastChannel('aar-logout')
  channel.postMessage('logout')
  channel.close()
  await screen.findByLabelText('管理令牌')
  await act(async () => {
    resolve(Response.json({ ...config, revision: 2 }))
  })
  await waitFor(() => expect(screen.queryByText('测试画布')).toBeNull())
  expect(screen.queryByDisplayValue('初始')).toBeNull()
})

it('renders bound contributions and rejects stale panel state', async () => {
  const data = mount(async () => Response.json({}))
  const contract = 'Manager.UI.SettingsPage'
  data['ports/console'] = {
    ports: [{ contract, direction: 'input', min: 0, max: null }],
    contributions: [{ contract, id: 'settings', label: '设置入口' }],
  }
  await screen.findByText(/设置入口/)
  data['host/panels'] = { revision: 0, panels: [panel] }
  fireEvent.click(screen.getByText('刷新状态'))
  await screen.findByText(/面板状态待核对/)
  expect(screen.queryByText('启用')).toBeNull()
  expect(screen.queryByText(/设置入口/)).toBeNull()
})

it('discards the old subject after a rejected rebased save and requires a fresh snapshot', async () => {
  const current = { ...config, revision: 2 }
  const post = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: 'revision_conflict', current }, { status: 409 }))
    .mockResolvedValueOnce(
      Response.json({ error: 'subject_changed', current: null }, { status: 409 }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  const data = mount(post)
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '旧草稿' } })
  fireEvent.click(screen.getByText('保存配置'))
  fireEvent.click(await screen.findByText('配置已更新'))
  fireEvent.click(await screen.findByText('保留草稿并更新基准'))
  fireEvent.click(screen.getByText('保存配置'))
  await screen.findByText(/主体已变更.*未写入.*刷新状态/)
  expect(JSON.parse(post.mock.calls[1][1].body)).toMatchObject({
    expectedSubjectId: 'subject',
    expectedRevision: 2,
  })
  expect(screen.queryByDisplayValue('旧草稿')).toBeNull()
  expect(screen.queryByText('保留草稿并更新基准')).toBeNull()
  expect(screen.queryByText('保存配置')).toBeNull()
  Object.assign(data['host/status'] as object, {
    subjectId: 'replacement',
    config: { ...current, credentials: [{ ...credential, label: '新主体' }] },
  })
  data['host/panels'] = { revision: 2, panels: [] }
  fireEvent.click(screen.getByText('刷新状态'))
  await screen.findByDisplayValue('新主体')
  expect(screen.queryByDisplayValue('旧草稿')).toBeNull()
  fireEvent.click(screen.getByText('开启安全模式'))
  expect(JSON.parse(post.mock.calls[2][1].body)).toMatchObject({
    expectedSubjectId: 'replacement',
    expectedRevision: 2,
  })
  await screen.findByLabelText('管理令牌')
})

it('isolates a draft when refresh finds another subject at the same revision', async () => {
  const data = mount(vi.fn())
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '旧草稿' } })
  Object.assign(data['host/status'] as object, { subjectId: 'replacement' })
  fireEvent.click(screen.getByText('刷新状态'))
  await screen.findByText('replacement')
  expect(screen.queryByDisplayValue('旧草稿')).toBeNull()
  expect(screen.queryByText('保留草稿并更新基准')).toBeNull()
  await screen.findByText(/主体已变更/)
})

const page = {
  title: '笔记',
  fields: [{ key: 'text', type: 'text', label: '内容', required: true }],
}
const target = 'notes/main/edit'
async function openSettings() {
  await waitFor(() =>
    expect(screen.getByRole('link', { name: '设置' }).getAttribute('href')).toContain(
      encodeURIComponent(target),
    ),
  )
  fireEvent.click(screen.getByRole('link', { name: '设置' }))
}
function settings(post: (path: string, options: RequestInit) => Promise<Response>) {
  const data = mount(post)
  data['ports/console'] = {
    ports: [],
    contributions: [
      { id: target, contract: 'Manager.UI.SettingsPage', label: '笔记', pluginId: 'notes', page },
    ],
  }
  data['plugins/graph'] = {
    revision: 1,
    subjectId: 'subject',
    gaps: [],
    packages: [
      {
        relativePath: 'notes',
        manifest: { pluginId: 'notes', parts: [] },
        digest: '1',
        parts: [{ id: 'main', effective: true }],
      },
    ],
    console: { pluginId: 'host.console', parts: [] },
    bindings: [
      { from: target, to: 'host.console/management/settings' },
      ...['query', 'command'].map((k) => ({
        from: 'host.console/management/' + k,
        to: 'notes/main/' + k,
      })),
    ],
  }
  return data
}
it('invalidates a page and its late query after another window disconnects', async () => {
  let done!: (r: Response) => void
  const post = vi.fn(() => new Promise<Response>((r) => (done = r)))
  const data = settings(post)
  await openSettings()
  await waitFor(() => expect(post).toHaveBeenCalled())
  data['ports/console'] = { ports: [], contributions: [] }
  fireEvent.focus(window)
  await screen.findByText('此设置页已不可用')
  await act(async () =>
    done(Response.json({ status: 'ok', settingsRevision: 1, values: { text: 'expired' } })),
  )
  expect(screen.queryByDisplayValue('expired')).toBeNull()
  location.hash = ''
})
it('serializes settings commands, keeps the 409 draft and clears protected fields on 401', async () => {
  let writes = 0
  let remote = '原值'
  const data = settings(async (path) => {
    if (path.endsWith('query'))
      return Response.json({ status: 'ok', settingsRevision: 1, values: { text: remote } })
    writes++
    if (writes === 1) {
      remote = '其他窗口'
      Object.assign(data['plugins/graph'] as object, { revision: 2 })
      return Response.json({ error: 'revision_conflict' }, { status: 409 })
    }
    return new Response(null, { status: 401 })
  })
  await openSettings()
  fireEvent.change(await screen.findByDisplayValue('原值'), { target: { value: '未保存' } })
  const save = screen.getByText('保存设置')
  fireEvent.click(save)
  fireEvent.click(save)
  fireEvent.click(await screen.findByRole('button', { name: '内容的冲突' }))
  await screen.findByText('其他窗口')
  expect(writes).toBe(1)
  screen.getByDisplayValue('未保存')
  fireEvent.click(screen.getByText('保留我的值'))
  fireEvent.click(screen.getByText('保存设置'))
  await screen.findByLabelText('管理令牌')
  expect(screen.getByRole('alert').textContent).toContain('未保存的更改已丢失')
  expect(screen.queryByDisplayValue('未保存')).toBeNull()
  location.hash = ''
})
it('locks writes on offline, requires readback, then clears cached inputs on access loss', async () => {
  const post = vi.fn(async () =>
    Response.json({ status: 'ok', settingsRevision: 1, values: { text: '宿主值' } }),
  )
  const data = settings(post)
  await openSettings()
  fireEvent.change(await screen.findByDisplayValue('宿主值'), { target: { value: '本地草稿' } })
  fireEvent(window, new Event('offline'))
  await screen.findByText(/已断线/)
  expect((screen.getByText('保存设置') as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('重新连接'))
  await waitFor(() =>
    expect((screen.getByText('保存设置') as HTMLButtonElement).disabled).toBe(false),
  )
  screen.getByDisplayValue('本地草稿')
  data['ports/console'] = { ports: [], contributions: [] }
  fireEvent.focus(window)
  await screen.findByText('此设置页已不可用')
  expect(screen.queryByDisplayValue('本地草稿')).toBeNull()
  Object.assign(data['ports/console'] as object, {
    contributions: [
      { id: target, contract: 'Manager.UI.SettingsPage', label: '笔记', pluginId: 'notes', page },
    ],
  })
  fireEvent.focus(window)
  await screen.findByDisplayValue('宿主值')
  expect(screen.queryByDisplayValue('本地草稿')).toBeNull()
  location.hash = ''
})
it('renders declarative text literally and isolates unknown renderers', async () => {
  const data = mount(vi.fn())
  const contract = 'Manager.UI.Panel'
  data['ports/console'] = {
    ports: [],
    contributions: [
      {
        id: 'one/main/state',
        label: '面板一',
        contract,
        renderer: 'declarative',
        panel: { sections: [{ title: '标题', text: '<button>untrusted</button>' }] },
      },
      { id: 'two/main/state', label: '面板二', contract, renderer: 'unknown' },
    ],
  }
  fireEvent.click(await screen.findByRole('link', { name: '面板一' }))
  await screen.findByText('<button>untrusted</button>')
  expect(screen.queryByRole('button', { name: 'untrusted' })).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: '面板二' }))
  await screen.findByText(/此渲染器不可用/)
  fireEvent.click(screen.getByRole('link', { name: '宿主恢复' }))
  await screen.findByDisplayValue('初始')
  location.hash = ''
})

async function handshake() {
  const frame = await waitFor(() => {
    const el = document.querySelector('iframe')!
    expect(el?.contentWindow).toBeTruthy()
    return el
  })
  const send = vi.spyOn(frame.contentWindow!, 'postMessage')
  window.dispatchEvent(
    new MessageEvent('message', {
      source: frame.contentWindow,
      origin: 'null',
      data: { type: 'aar:ready', launchId: 'demo' },
    }),
  )
  const [init, , ports] = send.mock.calls[0] as unknown as [
    { draft?: string },
    string,
    MessagePort[],
  ]
  const port = ports![0] as MessagePort
  port.postMessage({ type: 'aar:mounted' })
  return { frame, init, port }
}
it.each(['panel 409', 'ports/console', 'plugins/graph'])(
  'retains both drafts across %s until verified',
  async (failure) => {
    let remote = '已发布'
    const writes: string[] = []
    const current = { ...config, revision: 2 }
    const data = settings(async (path) => {
      if (path.endsWith('ui-launch'))
        return Response.json({
          target: 'board',
          launchToken: 'test',
          launchId: 'demo',
          entryUrl: '/api/plugin-ui/test/__aar_host__.html',
          kind: 'panel',
          digest: '1',
        })
      if (path.endsWith('query'))
        return Response.json({ status: 'ok', settingsRevision: 1, values: { text: remote } })
      writes.push(path)
      return Response.json({ error: 'revision_conflict', current }, { status: 409 })
    })
    const ports = data['ports/console'] as { contributions: unknown[] }
    ports.contributions.push({
      id: 'board',
      label: '画布',
      contract: 'Manager.UI.Panel',
      renderer: 'plugin-ui',
      pluginId: 'board',
      panel: { layout: 'workspace' },
    })
    ;(data['plugins/graph'] as { packages: unknown[] }).packages.push({
      manifest: { pluginId: 'board', parts: [] },
      trusted: true,
      effective: true,
      grants: ['ui.execute'],
      digest: '1',
    })
    await openSettings()
    fireEvent.change(await screen.findByDisplayValue('已发布'), { target: { value: '本地' } })
    fireEvent.click(screen.getByRole('link', { name: '画布' }))
    const first = await handshake()
    first.port.postMessage({ type: 'aar:dirty', dirty: true, draft: 'zoom 2' })
    await waitFor(() => expect(first.frame.dataset.dirty).toBe('true'))
    fireEvent.click(screen.getByRole('link', { name: '宿主恢复' }))
    await screen.findByText('启用')
    const saved = data[failure]
    if (failure === 'panel 409') {
      fireEvent.click(screen.getByText('启用'))
      await screen.findByText(/修订冲突/)
      Object.assign(data['host/status'] as object, { config: current })
      data['host/panels'] = { revision: 2, panels: [panel] }
    } else {
      delete data[failure]
      fireEvent.click(screen.getByText('刷新状态'))
    }
    await waitFor(() => expect(screen.queryByRole('link', { name: '笔记' })).toBeNull())
    expect(screen.queryByDisplayValue('本地')).toBeNull()
    expect(document.querySelectorAll('[data-dirty=true]')).toHaveLength(2)
    data[failure] = saved
    remote = '另一个窗口'
    fireEvent.click(screen.getByText('刷新状态'))
    await openSettings()
    fireEvent.click(await screen.findByRole('button', { name: '内容的冲突' }))
    await screen.findByText('另一个窗口')
    screen.getByDisplayValue('本地')
    fireEvent.click(screen.getByText('保留我的值'))
    fireEvent.click(screen.getByRole('link', { name: '画布' }))
    expect((await handshake()).init.draft).toBe('zoom 2')
    expect(writes).toEqual(failure === 'panel 409' ? ['/api/host/panels/canvas/enable'] : [])
    location.hash = ''
  },
)

it.each(['session', 'subject', 'binding'])(
  'purges a suspended draft on confirmed %s loss',
  async (loss) => {
    const data = settings(async () =>
      Response.json({ status: 'ok', settingsRevision: 1, values: { text: '已发布' } }),
    )
    await openSettings()
    fireEvent.change(await screen.findByDisplayValue('已发布'), { target: { value: '私有草稿' } })
    const ports = data['ports/console']
    delete data['ports/console']
    fireEvent.focus(window)
    await waitFor(() => expect(screen.queryByRole('link', { name: '笔记' })).toBeNull())
    expect(document.querySelector('[data-dirty=true]')).toBeTruthy()
    const graph = data['plugins/graph'] as { bindings: { from: string }[]; subjectId: string }
    const saved = graph.bindings
    if (loss === 'session')
      Object.assign(data['auth/session'] as object, { csrfToken: 'replacement' })
    if (loss === 'subject') {
      graph.subjectId = 'replacement'
      Object.assign(data['host/status'] as object, { subjectId: graph.subjectId })
    }
    if (loss === 'binding') graph.bindings = saved.filter((l) => l.from !== target)
    fireEvent.focus(window)
    await waitFor(() => expect(document.querySelector('[data-dirty=true]')).toBeNull())
    if (loss === 'session')
      expect(screen.getByRole('alert').textContent).toContain('未保存的更改已丢失')
    graph.bindings = saved
    data['ports/console'] = ports
    fireEvent.focus(window)
    await screen.findByDisplayValue('已发布')
    expect(screen.queryByDisplayValue('私有草稿')).toBeNull()
    location.hash = ''
  },
)

it.each(['caret', 'selection', 'move'])(
  'keeps Ctrl+S focus and selection under delayed readback (%s)',
  async (mode) => {
    let saved = false
    let finish!: (r: Response) => void
    const readback = new Promise<Response>((resolve) => {
      finish = resolve
    })
    settings(async (path) => {
      if (path.endsWith('query'))
        return saved
          ? readback
          : Response.json({ status: 'ok', settingsRevision: 1, values: { text: '原值' } })
      saved = true
      return Response.json({ status: 'saved', settingsRevision: 2 })
    })
    await openSettings()
    const field = (await screen.findByDisplayValue('原值')) as HTMLInputElement
    fireEvent.change(field, { target: { value: 'abc' } })
    field.focus()
    const start = mode === 'selection' ? 1 : 2
    field.setSelectionRange(start, 2, 'backward')
    fireEvent.keyDown(field, { key: 's', ctrlKey: true })
    await waitFor(() => expect(saved).toBe(true))
    // jsdom doesn't blur a focused input when disabled, unlike Chromium.
    expect(field.disabled).toBe(false)
    expect(field.readOnly).toBe(false)
    const destination = mode === 'move' ? screen.getByText('查看连接') : field
    if (mode === 'move') destination.focus()
    await act(async () =>
      finish(Response.json({ status: 'ok', settingsRevision: 2, values: { text: 'abc' } })),
    )
    await screen.findByText(/已保存 · 已回读/)
    expect(document.activeElement).toBe(destination)
    expect(field.readOnly).toBe(false)
    if (mode !== 'move') {
      expect([field.selectionStart, field.selectionEnd, field.selectionDirection]).toEqual([
        start,
        2,
        'backward',
      ])
      field.setRangeText('x')
      expect(field.value).toBe(mode === 'selection' ? 'axc' : 'abxc')
    }
    location.hash = ''
  },
)

it.each(['same field', 'different fields', 'accept host'])(
  'keeps a delayed settings conflict until explicit resolution (%s)',
  async (mode) => {
    const initial = { text: '开端', count: 7 }
    let values = { ...initial }
    let settingsRevision = 1
    let reads = 0
    const writes: { changeId: string; payload: typeof values }[] = []
    let release!: (r: Response) => void
    const pending = new Promise<Response>((resolve) => {
      release = resolve
    })
    const schema = {
      ...page,
      fields: [...page.fields, { key: 'count', type: 'integer', label: '数量', required: true }],
    }
    const data = settings(async (path, options) => {
      if (path.endsWith('query')) {
        reads++
        return Response.json({ page: schema, status: 'ok', values, settingsRevision })
      }
      const body = JSON.parse(String(options.body))
      writes.push(body)
      if (writes.length === 1) return pending
      values = body.payload
      settingsRevision++
      return Response.json({ status: 'saved', settingsRevision })
    })
    const ports = data['ports/console'] as { contributions: { page: unknown }[] }
    ports.contributions[0].page = schema
    await openSettings()
    await screen.findByDisplayValue('开端')
    const same = mode !== 'different fields'
    const local = same ? '我的内容' : '8'
    fireEvent.change(screen.getByLabelText(same ? '内容' : '数量'), { target: { value: local } })
    fireEvent.click(screen.getByText('保存设置'))
    await waitFor(() => expect(writes).toHaveLength(1))
    values = { text: '先到达', count: 7 }
    settingsRevision = 2
    await act(async () =>
      release(
        Response.json(
          {
            error: 'settings_conflict',
            current: { page: schema, status: 'ok', values, settingsRevision, revision: 1 },
          },
          { status: 409 },
        ),
      ),
    )
    if (same) {
      const marker = await screen.findByRole('button', { name: '内容的冲突' })
      expect(screen.queryByText('先到达')).toBeNull()
      expect(screen.queryByText('采用另一值')).toBeNull()
      expect(screen.queryByRole('button', { name: '数量的冲突' })).toBeNull()
      fireEvent.keyDown(screen.getByLabelText('内容'), { key: 's', ctrlKey: true })
      expect(document.activeElement).toBe(marker)
      fireEvent.click(marker)
      await screen.findByText('先到达')
      fireEvent.keyDown(screen.getByText('采用另一值'), { key: 'Escape' })
      expect(screen.queryByText('先到达')).toBeNull()
      expect(document.activeElement).toBe(marker)
      fireEvent.click(marker)
      screen.getByDisplayValue(local)
      expect(screen.queryByText(/已保存 · 已回读/)).toBeNull()
      expect((screen.getByText('保存设置') as HTMLButtonElement).disabled).toBe(true)
      expect(reads).toBe(1)
    }
    expect(writes[0]).toMatchObject({
      expectedSubjectId: 'subject',
      expectedRevision: 1,
      expectedSettingsRevision: 1,
    })
    if (mode === 'accept host') {
      fireEvent.click(screen.getByText('采用另一值'))
      screen.getByDisplayValue('先到达')
      screen.getByDisplayValue('7')
      expect(writes).toHaveLength(1)
    } else {
      if (same) {
        fireEvent.click(screen.getByText('保留我的值'))
        screen.getByDisplayValue(local)
        expect(writes).toHaveLength(1)
        fireEvent.click(screen.getByText('保存设置'))
      }
      await screen.findByText(/已保存 · 已回读/)
      expect(writes).toHaveLength(2)
      expect(writes[1]).toMatchObject({
        expectedSettingsRevision: 2,
        expectedRevision: 1,
        payload: { text: same ? local : '先到达', count: same ? 7 : 8 },
      })
      expect(writes[1].changeId).not.toBe(writes[0].changeId)
    }
    location.hash = ''
  },
)

it.each([403, 404])('clears the settings draft when save loses access (%i)', async (status) => {
  settings(async (path) =>
    path.endsWith('query')
      ? Response.json({ status: 'ok', values: { text: '初稿' }, settingsRevision: 4 })
      : Response.json({ error: status === 403 ? 'permission' : 'port_unbound' }, { status }),
  )
  await openSettings()
  fireEvent.change(await screen.findByDisplayValue('初稿'), { target: { value: '私有草稿' } })
  fireEvent.click(screen.getByText('保存设置'))
  await waitFor(() => expect(screen.queryByDisplayValue('私有草稿')).toBeNull())
  expect(document.querySelector('[data-dirty=true]')).toBeNull()
  location.hash = ''
})

it('uses revision zero for no_data and detects a later revision even with identical readback', async () => {
  let command: unknown
  settings(async (path, options) => {
    if (path.endsWith('query'))
      return Response.json(
        command
          ? { status: 'ok', values: { text: '相同' }, settingsRevision: 2 }
          : { status: 'no_data', values: null, settingsRevision: 0 },
      )
    command = JSON.parse(String(options.body))
    return Response.json({ status: 'saved', settingsRevision: 1 })
  })
  await openSettings()
  await screen.findByText('还没有保存过设置')
  fireEvent.change(screen.getByLabelText('内容'), { target: { value: '相同' } })
  fireEvent.click(screen.getByText('保存设置'))
  await screen.findByText('已读取更新的设置')
  expect(command).toMatchObject({ expectedSettingsRevision: 0 })
  expect(screen.queryByText(/已保存 · 已回读/)).toBeNull()
  location.hash = ''
})

it('separates mixed contributions, preserves each draft and invalidates only the removed page', async () => {
  const data = settings(async () =>
    Response.json({ status: 'no_data', values: null, settingsRevision: 0 }),
  )
  const ports = data['ports/console'] as { contributions: Record<string, unknown>[] }
  const graph = data['plugins/graph'] as {
    packages: Record<string, unknown>[]
    bindings: { from: string; to: string }[]
  }
  const other = 'other/main/edit'
  ports.contributions.push(
    { ...ports.contributions[0], id: other, label: '统计', pluginId: 'other' },
    {
      contract: 'Manager.UI.Panel',
      id: 'notes/main/panel',
      label: '概览',
      pluginId: 'notes',
      renderer: 'declarative',
    },
  )
  graph.packages.push({ ...graph.packages[0], manifest: { pluginId: 'other', parts: [] } })
  graph.bindings.push(
    ...graph.bindings.map((l) => ({
      from: l.from.replace('notes/', 'other/'),
      to: l.to.replace('notes/', 'other/'),
    })),
  )
  await openSettings()
  await screen.findByLabelText('内容')
  expect(document.querySelector('header nav')!.textContent).toContain('概览')
  expect(document.querySelector('header nav')!.textContent).not.toMatch(/统计|笔记/)
  fireEvent.change(screen.getByLabelText('内容'), { target: { value: '草稿甲' } })
  const next = screen.getByRole('link', { name: '统计' })
  next.focus()
  fireEvent.click(next)
  const secondField = await screen.findByDisplayValue('')
  expect(document.activeElement === next).toBe(true)
  fireEvent.change(secondField, { target: { value: '草稿乙' } })
  fireEvent.click(screen.getByRole('link', { name: '笔记' }))
  await screen.findByDisplayValue('草稿甲')
  ports.contributions.shift()
  fireEvent.focus(window)
  await screen.findByText('此设置页已不可用')
  await waitFor(() => expect(document.querySelectorAll('[data-dirty=true]')).toHaveLength(1))
  fireEvent.click(screen.getByRole('link', { name: '设置' }))
  await screen.findByDisplayValue('草稿乙')
  location.hash = ''
})

it('keeps new keystrokes during save and never sends them with the previous intent', async () => {
  let finish!: (value: Response) => void
  const commands: unknown[] = []
  settings(async (path, options) => {
    if (path.endsWith('query'))
      return Response.json({
        status: 'ok',
        values: { text: commands.length ? '已提交' : '原值' },
        settingsRevision: commands.length,
      })
    commands.push(JSON.parse(String(options.body)))
    return new Promise((r) => {
      finish = r
    })
  })
  await openSettings()
  const input = (await screen.findByDisplayValue('原值')) as HTMLInputElement
  fireEvent.change(input, { target: { value: '已提交' } })
  input.focus()
  fireEvent.keyDown(input, { key: 's', ctrlKey: true })
  fireEvent.change(input, { target: { value: '已提交后续' } })
  input.setSelectionRange(3, 5, 'backward')
  fireEvent.keyDown(input, { key: 's', ctrlKey: true })
  await act(async () => finish(Response.json({ status: 'saved', settingsRevision: 1 })))
  await screen.findByText('未保存')
  expect(screen.getAllByRole('img', { name: '已修改' })).toHaveLength(1)
  expect(input.value).toBe('已提交后续')
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd, input.selectionDirection]).toEqual([
    3,
    5,
    'backward',
  ])
  expect(commands).toHaveLength(1)
  expect(commands[0]).toMatchObject({ payload: { text: '已提交' } })
  expect(screen.queryByText(/已保存 ·/)).toBeNull()
  location.hash = ''
})

it.each(['equal', 'assembly', 'limit', 'unknown'])(
  'handles %s without blind writes or unnecessary field choices',
  async (mode) => {
    const commands: { expectedRevision: number; changeId: string }[] = []
    const data = settings(async (path, options) => {
      if (path.endsWith('query'))
        return Response.json({
          status: 'ok',
          values: {
            text:
              commands.length &&
              (mode === 'unknown' || (mode === 'assembly' && commands.length > 1))
                ? '新值'
                : '原值',
          },
          settingsRevision: commands.length,
        })
      commands.push(JSON.parse(String(options.body)))
      if (mode === 'unknown') return Response.json({ error: 'handler_fault' }, { status: 503 })
      if (mode === 'assembly') {
        if (commands.length > 1) return Response.json({ status: 'saved', settingsRevision: 2 })
        data['plugins/graph'] = { ...(data['plugins/graph'] as object), revision: 2 }
        return Response.json({ error: 'revision_conflict' }, { status: 409 })
      }
      return Response.json(
        {
          error: 'settings_conflict',
          current: {
            page,
            status: 'ok',
            values: { text: mode === 'equal' ? '新值' : '原值' },
            settingsRevision: commands.length,
            revision: 1,
          },
        },
        { status: 409 },
      )
    })
    await openSettings()
    fireEvent.change(await screen.findByDisplayValue('原值'), { target: { value: '新值' } })
    fireEvent.click(screen.getByText('保存设置'))
    if (mode === 'unknown')
      await waitFor(() => expect(document.querySelector('[data-dirty=true]')).toBeNull())
    else
      await screen.findByText(
        mode === 'equal'
          ? '已与宿主同步'
          : mode === 'limit'
            ? '设置已更新，请再保存'
            : '已保存 · 已回读',
      )
    expect(commands).toHaveLength(mode === 'limit' ? 3 : mode === 'assembly' ? 2 : 1)
    if (mode === 'assembly') expect(commands[1].expectedRevision).toBe(2)
    expect(new Set(commands.map((c) => c.changeId)).size).toBe(commands.length)
    expect(screen.queryByText('保留我的值')).toBeNull()
    screen.getByDisplayValue('新值')
    location.hash = ''
  },
)

it.each(['schema', 'digest', 'command', 'subject'])(
  'does not retry a rejected command after a change to %s',
  async (loss) => {
    let commands = 0
    const data = settings(async (path) => {
      if (path.endsWith('query'))
        return Response.json({ status: 'ok', values: { text: '原值' }, settingsRevision: 1 })
      commands++
      const graph = data['plugins/graph'] as {
        subjectId: string
        packages: { digest: string }[]
        bindings: { from: string }[]
      }
      if (loss === 'schema') {
        const catalog = data['ports/console'] as { contributions: { page: typeof page }[] }
        catalog.contributions[0].page = { ...page, title: '已更换' }
      }
      if (loss === 'digest') graph.packages[0].digest = 'replacement'
      if (loss === 'command')
        graph.bindings = graph.bindings.filter((l) => !l.from.endsWith('/command'))
      if (loss === 'subject') {
        graph.subjectId = 'new'
        Object.assign(data['host/status'] as object, { subjectId: 'new' })
      }
      return Response.json({ error: 'revision_conflict' }, { status: 409 })
    })
    await openSettings()
    fireEvent.change(await screen.findByDisplayValue('原值'), { target: { value: '本地' } })
    fireEvent.click(screen.getByText('保存设置'))
    if (loss === 'command') await screen.findByText(/缺少保存连接/)
    else await waitFor(() => expect(screen.queryByDisplayValue('本地')).toBeNull())
    expect(commands).toBe(1)
    location.hash = ''
  },
)

it('marks only changed fields and clears a reverted draft without saving', async () => {
  settings(async () =>
    Response.json({ status: 'ok', values: { text: '原值' }, settingsRevision: 1 }),
  )
  await openSettings()
  const input = await screen.findByDisplayValue('原值')
  fireEvent.change(input, { target: { value: '修改' } })
  screen.getByRole('img', { name: '已修改' })
  expect(document.querySelector('.conflictMarker')).toBeNull()
  fireEvent.change(input, { target: { value: '原值' } })
  expect(document.querySelector('.editDot, [data-dirty=true]')).toBeNull()
  location.hash = ''
})

it.each([false, true])(
  'keeps a disputed quantity explicit when retyping its old value (edit text: %s)',
  async (editText) => {
    let values = { text: '开端', count: 7 }
    let settingsRevision = 1
    const writes: { payload: typeof values; expectedSettingsRevision: number }[] = []
    const data = settings(async (path, options) => {
      if (path.endsWith('query')) return Response.json({ status: 'ok', values, settingsRevision })
      const body = JSON.parse(String(options.body))
      writes.push(body)
      settingsRevision++
      if (writes.length === 1) {
        values = { ...values, count: 9 }
        return Response.json(
          {
            error: 'settings_conflict',
            current: { revision: 1, status: 'ok', values, settingsRevision },
          },
          { status: 409 },
        )
      }
      values = body.payload
      return Response.json({ status: 'saved', settingsRevision })
    })
    const ports = data['ports/console'] as { contributions: { page: unknown }[] }
    ports.contributions[0].page = {
      ...page,
      fields: [...page.fields, { key: 'count', type: 'integer', label: '数量' }],
    }
    await openSettings()
    const count = await screen.findByDisplayValue('7')
    fireEvent.change(count, { target: { value: '8' } })
    fireEvent.click(screen.getByText('保存设置'))
    await screen.findByRole('button', { name: '数量的冲突' })
    fireEvent.change(count, { target: { value: '7' } })
    if (editText) fireEvent.change(screen.getByLabelText('内容'), { target: { value: '乙更新' } })
    screen.getByDisplayValue('7')
    expect((screen.getByText('保存设置') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(count, { key: 's', ctrlKey: true })
    expect(writes).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: '数量的冲突' }))
    screen.getByText('9')
    fireEvent.click(screen.getByText('保留我的值'))
    fireEvent.click(screen.getByText('保存设置'))
    await screen.findByText(/已保存 · 已回读/)
    expect(writes).toHaveLength(2)
    expect(writes[1]).toMatchObject({
      expectedSettingsRevision: 2,
      payload: { text: editText ? '乙更新' : '开端', count: 7 },
    })
    screen.getByDisplayValue('7')
    location.hash = ''
  },
)

it('mounts a granted package panel in an opaque sandbox and releases it on exit', async () => {
  const target = 'unknown/p/show'
  const launchToken = 'A'.repeat(64)
  const entryUrl = '/api/plugin-ui/' + launchToken + '/__aar_host__.html'
  const post = vi.fn().mockResolvedValue(
    Response.json({
      target,
      launchToken,
      entryUrl,
      launchId: 'B'.repeat(64),
      kind: 'panel',
      digest: 'abc',
    }),
  )
  location.hash = '#/' + encodeURIComponent(target)
  const data = mount(post)
  data['plugins/graph'] = {
    subjectId: 'subject',
    revision: 2,
    bindings: [],
    console: { pluginId: 'host.console', parts: [] },
    packages: [
      {
        manifest: { pluginId: 'unknown', parts: [] },
        digest: 'abc',
        trusted: true,
        effective: true,
        grants: ['ui.execute'],
      },
    ],
  }
  data['ports/console'] = {
    contributions: [
      {
        id: target,
        pluginId: 'unknown',
        label: '独立控件',
        contract: 'Manager.UI.Panel',
        renderer: 'plugin-ui',
        panel: { ui: { entry: 'demo.js' } },
      },
    ],
  }
  const frame = await waitFor(() => {
    const el = document.querySelector('iframe')!
    expect(el).toBeTruthy()
    return el
  })
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms')
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(frame.getAttribute('src')).toBe(entryUrl)
  expect(post.mock.calls[0][0]).toBe('/api/ports/ui-launch')
  const send = vi.spyOn((frame as HTMLIFrameElement).contentWindow!, 'postMessage')
  for (const origin of ['https://example.org', 'null']) {
    window.dispatchEvent(
      new MessageEvent('message', {
        origin,
        source: (frame as HTMLIFrameElement).contentWindow,
        data: { type: 'aar:ready', launchId: origin === 'null' ? 'wrong' : 'B'.repeat(64) },
      }),
    )
  }
  expect(send).not.toHaveBeenCalled()
  const fetch = vi.spyOn(globalThis, 'fetch')
  cleanup()
  expect(fetch).toHaveBeenCalledWith(
    '/api/ports/ui-launch/' + launchToken,
    expect.objectContaining({ method: 'DELETE' }),
  )
  fetch.mockRestore()
  location.hash = ''
})

it('renews an expired UI ticket without replaying a save or losing rapid edits', async () => {
  let launches = 0,
    writes = 0
  const data = settings(async (path, options) => {
    const body = JSON.parse(String(options.body))
    if (path === '/api/ports/ui-launch') {
      const launchToken = String(++launches).repeat(64)
      return Response.json({
        target,
        kind: 'settings',
        digest: '1',
        launchId: launchToken,
        launchToken,
        entryUrl: '/api/plugin-ui/' + launchToken + '/__aar_host__.html',
      })
    }
    expect(path).toBe('/api/ports/ui-call')
    if (body.operation === 'get')
      return Response.json({ status: 'no_data', settingsRevision: 0, values: null })
    writes++
    expect(body).toMatchObject({
      contract: 'Host.Management.Command',
      payload: { text: 'ab' },
      expectedSettingsRevision: 0,
    })
    return Response.json({ error: 'ui_launch_invalid' }, { status: 401 })
  })
  const graph = data['plugins/graph'] as { packages: object[] }
  Object.assign(graph.packages[0], { trusted: true, effective: true, grants: ['ui.execute'] })
  const catalog = data['ports/console'] as { contributions: { page: object }[] }
  catalog.contributions[0].page = { ...page, ui: { entry: 'edit.js' } }
  await openSettings()
  async function connect(n: number) {
    const id = String(n).repeat(64)
    const child = await waitFor(() => {
      const frame = document.querySelector('iframe')!
      expect(frame.src).toContain(id)
      return frame.contentWindow!
    })
    const send = vi.spyOn(child, 'postMessage').mockImplementation(() => {})
    window.dispatchEvent(
      new MessageEvent('message', {
        source: child,
        origin: 'null',
        data: { type: 'aar:ready', launchId: id },
      }),
    )
    const [init, , ports] = send.mock.calls[0] as unknown as [
      { context: { settings: { values: object } } },
      string,
      MessagePort[],
    ]
    expect(JSON.stringify(init)).not.toContain('csrfToken')
    return { port: ports[0], init }
  }
  const { port } = await connect(1)
  for (const [method, params] of [
    ['ports.query', { operation: 'get', targetPort: 'other/main/edit' }],
    ['ports.command', { operation: 'save' }],
    ['settings.setField', { key: 'unknown', value: true }],
    ['navigation.logout', {}],
  ]) {
    const rejected = new Promise((resolve) => {
      port.onmessage = ({ data }) => {
        if (data.id === method) resolve(data)
      }
    })
    port.postMessage({ type: 'aar:rpc', id: method, method, params })
    expect(await rejected).toMatchObject({ ok: false, error: 'invalid_request' })
  }
  await act(async () => {
    for (const value of ['a', 'ab'])
      port.postMessage({
        type: 'aar:rpc',
        id: value,
        method: 'settings.setField',
        params: { key: 'text', value },
      })
    port.postMessage({ type: 'aar:shortcut', key: 'save' })
    port.postMessage({ type: 'aar:shortcut', key: 'save' })
    await new Promise<void>((resolve) => {
      port.onmessage = ({ data }) => {
        if (data.id === 'ab') resolve()
      }
    })
  })
  const next = await connect(2)
  expect(next.init.context.settings.values).toEqual({ text: 'ab' })
  expect(writes).toBe(1)
  expect(document.querySelector('[data-dirty=true]')).toBeTruthy()
  port.close()
  next.port.close()
  location.hash = ''
})

it('uses distribution order and default, then declared order, independently of renderer', async () => {
  history.replaceState(null, '', '/')
  const data = mount(vi.fn())
  const entries = ['a', 'b', 'c', 'd'].map((id, i) => ({
    id,
    label: id,
    contract: 'Manager.UI.Panel',
    renderer: 'declarative',
    panel: { order: [10, -2, 10, 500][i], description: 'page-' + id },
  }))
  const navigation = { defaultPanel: 'c', panelOrder: ['missing', 'd'] }
  data['ports/console'] = { ports: [], contributions: entries, navigation }
  await screen.findByText('page-c')
  expect(screen.getByRole('navigation').querySelectorAll('a').length).toBe(5)
  expect(
    [...screen.getByRole('navigation').querySelectorAll('a')].map((a) => a.textContent),
  ).toEqual(['d', 'b', 'a', 'c', '设置'])
  navigation.defaultPanel = 'missing'
  fireEvent.focus(window)
  await screen.findByText('page-d')
  entries.length = 0
  fireEvent.focus(window)
  await screen.findByRole('heading', { name: '宿主恢复' })
})

it('keeps disabled panel links distinct from recovery', async () => {
  history.replaceState(null, '', '#/canvas')
  const data = mount(vi.fn())
  data['plugins/graph'] = { subjectId: 'subject', packages: [], bindings: [] }
  await screen.findByText('此面板已不可用')
  expect(screen.getByRole('main').querySelector('a')?.hash).toBe('#recovery')
  expect(screen.queryByText('配置恢复')).toBeNull()
  history.replaceState(null, '', '/')
})

it.each([
  'mixed',
  'offline',
  'subject',
  'digest',
  'grants',
  'binding',
  'logout',
  'priority',
  'implicit mixed',
  'navigate',
])('restores a suspended panel draft only under the same authority (%s)', async (mode) => {
  history.replaceState(
    null,
    '',
    ['priority', 'implicit mixed', 'navigate'].includes(mode) ? '/' : '#/demo%2Fp%2Fui',
  )
  const target = 'demo/p/ui'
  const launchToken = 'A'.repeat(64)
  const post = vi.fn(async (path: string) => {
    if (path === '/api/auth/logout') return Response.json({ authenticated: false })
    return Response.json({
      target,
      launchToken,
      launchId: 'demo',
      kind: 'panel',
      digest: 'abc',
      entryUrl: '/api/plugin-ui/' + launchToken + '/__aar_host__.html',
    })
  })
  const data = mount(post)
  const pkg = {
    relativePath: 'demo',
    manifest: { pluginId: 'demo', name: 'Demo', parts: [] },
    trusted: true,
    effective: true,
    grants: ['ui.execute', 'read', 'manage'],
    digest: 'abc',
  }
  const graph = {
    subjectId: 'subject',
    revision: 1,
    packages: [pkg],
    bindings: [{ from: 'host.console/m/read', to: 'demo/p/read' }],
    console: { pluginId: 'host.console', parts: [] },
  }
  data['plugins/graph'] = graph
  data['ports/console'] = {
    ports: [],
    contributions: [
      {
        id: target,
        pluginId: 'demo',
        contract: 'Manager.UI.Panel',
        renderer: 'plugin-ui',
        label: '独立面板',
      },
    ],
  }
  const first = await handshake()
  first.port.postMessage({ type: 'aar:dirty', dirty: true, draft: 'local' })
  await waitFor(() => expect(first.frame.dataset.dirty).toBe('true'))
  if (mode === 'priority' || mode === 'implicit mixed') {
    const ports = data['ports/console'] as { contributions: unknown[] }
    ports.contributions.push(homePanel)
    if (mode === 'priority') {
      fireEvent.focus(window)
      await screen.findByRole('link', { name: homePanel.label })
      expect(document.querySelector('iframe')).toBe(first.frame)
      expect(first.frame.dataset.routeDirty).toBe('true')
      return
    }
  }
  if (mode === 'navigate') {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('confirm', confirm)
    await moveTo('#/demo%2Fp%2Fui')
    expect(confirm).not.toHaveBeenCalled()
    expect(document.querySelector('iframe')).toBe(first.frame)
    await moveTo('#settings')
    expect(location.hash).toBe('#/demo%2Fp%2Fui')
    expect(document.querySelector('iframe')).toBe(first.frame)
    await moveTo('#settings')
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-route-dirty=true]')).toBeNull()
    await moveTo('#/demo%2Fp%2Fui')
    expect((await handshake()).init.draft).toBeUndefined()
    history.replaceState(null, '', '/')
    return
  }
  if (mode === 'offline') fireEvent(window, new Event('offline'))
  else {
    data['host/panels'] = { revision: 2, panels: [] }
    fireEvent.focus(window)
  }
  await waitFor(() => expect(document.querySelector('iframe')).toBeNull())
  expect(document.querySelector('[data-dirty=true]')).toBeTruthy()
  if (mode === 'implicit mixed' || mode === 'mixed') {
    expect(document.querySelector('#credentials')).toBeNull()
    expect(document.querySelector('[data-route-dirty=true]')).toBeTruthy()
  }
  if (mode === 'logout') {
    vi.stubGlobal('confirm', () => true)
    fireEvent.click(screen.getByText('退出登录'))
    await screen.findByLabelText('管理令牌')
    expect(document.querySelector('[data-dirty=true]')).toBeNull()
  } else {
    const status = data['host/status'] as { config: typeof config; subjectId: string }
    status.config = { ...config, revision: 2 }
    data['host/panels'] = { revision: 2, panels: [] }
    if (mode === 'subject') status.subjectId = graph.subjectId = 'other'
    if (mode === 'digest') pkg.digest = 'changed'
    if (mode === 'grants') pkg.grants.pop()
    if (mode === 'binding') graph.bindings = []
    if (mode === 'offline') fireEvent.click(screen.getByText('重新连接'))
    else fireEvent.focus(window)
    if (mode === 'digest') {
      await screen.findByText('重新加载')
      pkg.digest = 'abc'
      fireEvent.focus(window)
    }
    const next = await handshake()
    expect(next.init.draft).toBe(
      ['offline', 'mixed', 'implicit mixed'].includes(mode) ? 'local' : undefined,
    )
    expect(post.mock.calls.every(([url]) => url === '/api/ports/ui-launch')).toBe(true)
  }
  history.replaceState(null, '', '/')
})

it('only folds the safe-mode catalog diagnostic into the existing recovery guidance', async () => {
  history.replaceState(null, '', '/#recovery')
  const data = mount(vi.fn())
  Object.assign(data['host/status'] as object, {
    config: { ...config, safeMode: true },
    diagnostics: [
      { code: 'safe_mode', message: 'Plugin catalog unavailable.' },
      { code: 'other', message: '独立故障' },
    ],
  })
  await screen.findByText(/安全模式已开启/)
  screen.getByText('独立故障')
  expect(screen.queryByText('Plugin catalog unavailable.')).toBeNull()
  history.replaceState(null, '', '/')
})

const homePanel = {
  id: 'home/main/page',
  contract: 'Manager.UI.Panel',
  label: '首页',
  renderer: 'declarative',
  panel: { order: 1, description: '首页内容' },
}

async function moveTo(hash: string) {
  await act(async () => {
    history.replaceState(null, '', '/' + hash)
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
}

it.each(['peer', 'local', 'rescan', 'subject', 'logout'])(
  'pins an implicit recovery draft across %s until explicit navigation or identity reset',
  async (mode) => {
    history.replaceState(null, '', '/')
    const safe = ['peer', 'local'].includes(mode)
    let revision = 1
    const data = mount(async (path, options) => {
      if (path === '/api/auth/logout') return Response.json({ authenticated: false })
      if (path === '/api/host/rescan') return Response.json(data['host/status'])
      const credentials = JSON.parse(String(options.body)).credentials ?? [credential]
      const next = { ...config, revision: ++revision, credentials }
      Object.assign(data['host/status'] as object, { config: next })
      data['host/panels'] = { revision, panels: [] }
      return Response.json(next)
    })
    const status = data['host/status'] as { config: typeof config; subjectId: string }
    status.config = { ...config, safeMode: safe }
    fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '本地' } })
    data['ports/console'] = { ports: [], contributions: [homePanel] }
    if (mode === 'subject') status.subjectId = 'other'
    if (mode === 'peer') {
      status.config = { ...config, revision: ++revision }
      data['host/panels'] = { revision, panels: [] }
    }
    if (mode === 'local') fireEvent.click(screen.getByText('退出安全模式'))
    else if (mode === 'rescan') fireEvent.click(screen.getByText('重新扫描'))
    else fireEvent.focus(window)
    await screen.findByRole('link', { name: '首页' })
    if (mode === 'subject') {
      await screen.findByText('首页内容')
      expect(document.querySelector('[data-dirty=true]')).toBeNull()
      return
    }
    screen.getByDisplayValue('本地')
    expect(document.querySelector('#credentials')?.getAttribute('data-route-dirty')).toBe('true')
    if (mode === 'logout') {
      vi.stubGlobal('confirm', () => true)
      fireEvent.click(screen.getByText('退出登录'))
      await screen.findByLabelText('管理令牌')
      expect(document.querySelector('[data-dirty=true]')).toBeNull()
      return
    }
    if (safe) {
      fireEvent.click(screen.getByText('配置已更新'))
      screen.getByText(/修订 1 → 2/)
      screen.getByText(/凭据引用未变/)
      expect((screen.getByText('保存配置') as HTMLButtonElement).disabled).toBe(true)
      fireEvent.click(screen.getByText(mode === 'peer' ? '使用服务端版本' : '保留草稿并更新基准'))
      if (mode === 'local') {
        fireEvent.click(screen.getByText('保存配置'))
        await screen.findByText(/已发布修订 3/)
      }
    } else fireEvent.click(screen.getByText('放弃草稿'))
    expect(document.querySelector('[data-route-dirty=true]')).toBeNull()
    screen.getByRole('heading', { name: '宿主恢复' })
    expect(location.hash).toBe('')
    await moveTo('#/home%2Fmain%2Fpage')
    await screen.findByText('首页内容')
    history.replaceState(null, '', '/')
  },
)

it('normalizes recovery without prompting, cancels leaving and discards only on confirmation', async () => {
  history.replaceState(null, '', '/')
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('confirm', confirm)
  const data = mount(vi.fn())
  data['plugins/graph'] = { subjectId: 'subject', packages: [], bindings: [], gaps: [] }
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '本地' } })
  await moveTo('#recovery')
  expect(confirm).not.toHaveBeenCalled()
  await moveTo('#settings')
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(location.hash).toBe('#recovery')
  screen.getByDisplayValue('本地')
  await moveTo('#settings')
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(document.querySelector('#credentials')).toBeNull()
  await moveTo('#recovery')
  screen.getByDisplayValue('初始')
  history.replaceState(null, '', '/')
})

it('keeps a recovery draft started while safe mode hides an explicitly linked panel', async () => {
  history.replaceState(null, '', '#/home%2Fmain%2Fpage')
  const data = mount(vi.fn())
  const status = data['host/status'] as { config: typeof config }
  status.config = { ...config, safeMode: true }
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '待确认' } })
  status.config = { ...config, revision: 2 }
  data['host/panels'] = { revision: 2, panels: [] }
  data['ports/console'] = { ports: [], contributions: [homePanel] }
  fireEvent.focus(window)
  await screen.findByRole('link', { name: '首页' })
  screen.getByDisplayValue('待确认')
  screen.getByText('配置已更新')
  history.replaceState(null, '', '/')
})

it('guards back from explicit recovery to a different implicit default', async () => {
  history.replaceState(null, '', '/')
  history.pushState(null, '', '#recovery')
  const confirm = vi.fn().mockReturnValue(false)
  vi.stubGlobal('confirm', confirm)
  const data = mount(vi.fn())
  data['ports/console'] = { ports: [], contributions: [homePanel] }
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '本地' } })
  history.back()
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
  expect(location.hash).toBe('#recovery')
  screen.getByDisplayValue('本地')
  history.replaceState(null, '', '/')
})

it('keeps settings and the draft open if a query is bound only on a sibling part', async () => {
  const show = HTMLDialogElement.prototype.showModal
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  try {
    const data = settings(async () =>
      Response.json({ status: 'ok', settingsRevision: 1, values: { text: '原文' } }),
    )
    const ports = data['ports/console'] as { contributions: unknown[] }
    ports.contributions.push({
      id: 'demo/main/show',
      pluginId: 'demo',
      renderer: 'plugin-ui',
      label: '检查器',
      contract: 'Manager.UI.Panel',
    })
    const graph = data['plugins/graph'] as { packages: unknown[]; bindings: unknown[] }
    graph.packages.push({
      manifest: {
        pluginId: 'demo',
        parts: [{ id: 'aux', ports: [{ id: 'read', contract: 'Host.Plugins.Query' }] }],
      },
      parts: [{ id: 'aux', effective: true }],
      digest: '1',
      trusted: true,
      effective: true,
      grants: ['ui.execute', 'host.plugins.read'],
    })
    graph.bindings.push({ from: 'host.console/p/query', to: 'demo/aux/read' })
    await openSettings()
    fireEvent.change(await screen.findByDisplayValue('原文'), { target: { value: '未完成' } })
    fireEvent.click(screen.getByText('查看连接'))
    await screen.findByText(/暂无可用的连接面板/)
    fireEvent.click(screen.getByText('返回'))
    expect(screen.getByDisplayValue('未完成')).toBeTruthy()
  } finally {
    HTMLDialogElement.prototype.showModal = show
    location.hash = ''
  }
})

it('confirms only the selected detached host input at the displayed graph revision', async () => {
  const query = { from: 'host.console/main/q', to: 'demo/main/q' }
  const command = { from: 'host.console/main/c', to: 'demo/main/c' }
  const detached = [query, command, { from: 'host.console/main/q', to: 'demo/other/q' }]
  const graph = {
    subjectId: 'subject',
    revision: 4,
    console: { pluginId: 'host.console', parts: [] },
    bindings: [] as typeof detached,
    compatibility: detached.map((l) => ({ ...l, reason: 'detached' })),
    detached,
    gaps: [{ port: query.to, missing: 1, reason: 'unbound' }],
    packages: [
      {
        enabled: true,
        trusted: true,
        grants: ['read'],
        digest: '1',
        manifest: {
          pluginId: 'demo',
          parts: [
            {
              id: 'main',
              ports: [
                { id: 'q', direction: 'input', contract: 'Host.Plugins.Query', permission: 'read' },
                {
                  id: 'c',
                  direction: 'input',
                  contract: 'Host.Plugins.Command',
                  permission: 'write',
                },
              ],
            },
          ],
        },
      },
    ],
  }
  const post = vi.fn(async (_path: string, _options: RequestInit) => {
    graph.bindings = [query]
    graph.compatibility = graph.compatibility.slice(1)
    return Response.json(graph)
  })
  const data = mount(post)
  data['plugins/graph'] = graph
  data['host/panels'] = {
    revision: 1,
    panels: [
      {
        ...panel,
        panelId: 'demo/main/ui',
        pluginId: 'demo',
        enabled: true,
        reason: 'inactive',
        fault: null,
      },
    ],
  }
  const reconnect = await screen.findByText('重新连接 · 读取插件图')
  expect(screen.queryByText('重新连接 · 管理插件')).toBeNull()
  const row = reconnect.closest('article')!
  expect(row.textContent).toContain('读取断开 · 不可用')
  expect(row.textContent).not.toContain(query.to)
  fireEvent.click(reconnect)
  expect(row.querySelector('aside')).toBeNull()
  expect(row.textContent).toContain('宿主 → 测试画布')
  expect(row.textContent).toContain('读取插件目录、授权、连接和布局')
  const details = row.querySelector('details')!
  expect(details.open).toBe(false)
  expect(details.textContent).toContain(query.from + ' → ' + query.to)
  expect(row.textContent!.split(query.to)).toHaveLength(2)
  fireEvent.click(screen.getByText('取消'))
  expect(document.activeElement).toBe(screen.getByText('重新连接 · 读取插件图'))
  expect(post).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('重新连接 · 读取插件图'))
  const apply = screen.getByText('确认重连')
  fireEvent.click(apply)
  fireEvent.click(apply)
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1))
  expect(post.mock.calls[0][0]).toBe('/api/plugins/commit')
  expect(JSON.parse(String(post.mock.calls[0][1].body))).toEqual({
    expectedSubjectId: 'subject',
    expectedRevision: 4,
    changeId: expect.any(String),
    actions: [{ kind: 'connect', ...query }],
  })
})

it('offers the real folder chooser next to the empty panel message', async () => {
  const data = mount(vi.fn())
  data['plugins/graph'] = { subjectId: 'subject', packages: [], gaps: [] }
  data['host/panels'] = { revision: 1, panels: [] }
  const empty = await screen.findByText('未发现面板')
  expect(empty.closest('section')!.contains(screen.getByText('选择文件夹'))).toBe(true)
  expect(screen.queryByText('拖入插件文件夹')).toBeNull()
})

it('shows a single read-only state and management scope before reconnecting an active panel', async () => {
  const post = vi.fn()
  const data = mount(post)
  const link = { from: 'host.console/main/manage', to: 'demo/main/manage' }
  data['plugins/graph'] = {
    subjectId: 'subject',
    revision: 4,
    console: { pluginId: 'host.console', parts: [] },
    bindings: [],
    gaps: [],
    compatibility: [{ ...link, reason: 'detached' }],
    packages: [
      {
        enabled: true,
        trusted: true,
        grants: ['write'],
        digest: '1',
        manifest: {
          pluginId: 'demo',
          parts: [
            {
              id: 'main',
              ports: [
                {
                  id: 'manage',
                  direction: 'input',
                  contract: 'Host.Plugins.Command',
                  permission: 'write',
                },
              ],
            },
          ],
        },
      },
    ],
  }
  data['host/panels'] = {
    revision: 1,
    panels: [
      {
        ...panel,
        panelId: 'demo/main/ui',
        pluginId: 'demo',
        enabled: true,
        active: true,
        fault: null,
      },
    ],
  }
  const reconnect = await screen.findByText('重新连接 · 管理插件')
  const row = reconnect.closest('article')!
  expect(row.textContent).toContain('管理断开 · 只读')
  expect(row.textContent).not.toContain('已加载')
  fireEvent.click(reconnect)
  expect(row.querySelector('aside')).toBeNull()
  expect(row.textContent).toContain('宿主 → 测试画布')
  expect(row.textContent).toContain('修改连接与布局、启停插件、撤权和卸载')
  expect(row.querySelector('details')?.open).toBe(false)
  fireEvent.click(screen.getByText('取消'))
  expect(post).not.toHaveBeenCalled()
})

it.each(['cancel', 'peer', 'dismiss', 'unrelated', 'clean'])(
  'scopes disable and draft loss to one workspace (%s)',
  async (mode) => {
    const target = 'demo/main/ui'
    const hash = '#/' + encodeURIComponent(target)
    history.replaceState(null, '', hash)
    const writes: string[] = []
    const data = mount(async (path) => {
      if (path.endsWith('/ui-launch'))
        return Response.json({
          target,
          launchToken: 'ticket',
          launchId: 'demo',
          entryUrl: '/api/plugin-ui/ticket/__aar_host__.html',
          kind: 'panel',
          digest: '1',
        })
      if (path.endsWith('/disable')) writes.push(path)
      return Response.json({ revision: 2 })
    })
    const item = {
      id: target,
      contract: 'Manager.UI.Panel',
      renderer: 'plugin-ui',
      pluginId: 'demo',
      label: '工作区',
      panel: { layout: 'workspace' },
    }
    data['plugins/graph'] = {
      subjectId: 'subject',
      revision: 1,
      bindings: [],
      gaps: [],
      compatibility: [],
      console: { pluginId: 'host.console', parts: [] },
      packages: [
        {
          manifest: { pluginId: 'demo', parts: [], name: 'Demo' },
          trusted: true,
          enabled: true,
          effective: true,
          grants: ['ui.execute'],
          digest: '1',
        },
      ],
    }
    function snapshot(disabled?: string) {
      const status = data['host/status'] as { config: typeof config }
      status.config = { ...config, panelOverrides: disabled ? { [disabled]: false } : {} }
      data['ports/console'] = {
        ports: [],
        contributions: [item, homePanel].filter((c) => c.id !== disabled),
      }
      data['host/panels'] = {
        revision: 1,
        panels: [item, homePanel].map((c) => ({
          panelId: c.id,
          label: c.label,
          enabled: c.id !== disabled,
          active: c.id !== disabled,
        })),
      }
    }
    snapshot()
    const first = await handshake()
    if (mode !== 'clean') {
      first.port.postMessage({ type: 'aar:dirty', dirty: true, draft: 'private draft' })
      await waitFor(() => expect(first.frame.dataset.dirty).toBe('true'))
    }
    if (mode === 'cancel' || mode === 'clean') {
      await moveTo('#recovery')
      const row = (await screen.findByText('工作区', { selector: 'b' })).closest('article')!
      fireEvent.click(row.querySelector('.actions button')!)
      if (mode === 'clean') {
        await waitFor(() => expect(writes).toHaveLength(1))
        expect(screen.queryByText('确认停用')).toBeNull()
      } else {
        expect(writes).toHaveLength(0)
        expect(screen.getByText('确认停用')).toBeTruthy()
        fireEvent.click(screen.getByText('取消'))
        expect(screen.queryByText('确认停用')).toBeNull()
        expect(document.activeElement).toBe(row.querySelector('.actions button'))
        fireEvent.click(row.querySelector('.actions button')!)
        fireEvent.click(screen.getByText('返回编辑'))
        expect((await handshake()).init.draft).toBe('private draft')
        expect(writes).toHaveLength(0)
      }
    } else {
      snapshot(mode === 'unrelated' ? homePanel.id : target)
      fireEvent.focus(window)
      if (mode !== 'unrelated') {
        await screen.findByText('此面板已不可用')
        expect(document.querySelector('iframe,[data-dirty=true]')).toBeNull()
        expect(screen.getByRole('alert').textContent).toContain('未保存的更改已丢失')
        expect(document.body.textContent).not.toContain('private draft')
        if (mode === 'dismiss') fireEvent.click(screen.getByText('关闭提示'))
        snapshot()
        fireEvent.focus(window)
        const next = await handshake()
        expect(next.init.draft).toBeUndefined()
        expect(next.init).toMatchObject({ context: { draftDiscarded: true } })
        expect(!!screen.queryByRole('alert')).toBe(mode === 'peer')
      } else {
        await waitFor(() => expect(screen.queryByRole('link', { name: '首页' })).toBeNull())
        expect(first.frame.isConnected).toBe(true)
        expect(screen.queryByRole('alert')).toBeNull()
        await moveTo('#recovery')
        await moveTo(hash)
        expect((await handshake()).init.draft).toBe('private draft')
      }
    }
    history.replaceState(null, '', '/')
  },
)
