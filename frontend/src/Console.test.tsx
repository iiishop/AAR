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
const panel = { panelId: 'canvas', label: '测试画布', enabled: false, active: false, fault: '加载异常' }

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
  await screen.findByText('其他窗口')
  screen.getByDisplayValue('草稿')
  expect((save as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByText('使用服务端版本'))
  screen.getByDisplayValue('其他窗口')
  fireEvent.click(screen.getByText('重新扫描'))
  await screen.findByLabelText('管理令牌')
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
    .mockResolvedValueOnce(Response.json({ error: 'subject_changed', current: null }, { status: 409 }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  const data = mount(post)
  fireEvent.change(await screen.findByDisplayValue('初始'), { target: { value: '旧草稿' } })
  fireEvent.click(screen.getByText('保存配置'))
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
