// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { fireEvent, within, waitFor } from '@testing-library/dom'
import { mount } from '../../../backend/plugins/official/manager/status/ui/main.mjs'

it('keeps a confirmed receipt across host synchronization and compares conflicting drafts', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  const ui = within(root)
  const context = { pluginId: 'example', subjectId: 's', hostInputs: ['example/main/statusCommand'] }
  let notify
  const config = {
    revision: 1,
    credentials: [{ key: 'k', provider: 'local', referenceId: 'demo', label: 'A' }],
  }
  const snapshot = () => ({
    status: { ready: true, subjectId: 's', config, diagnostics: [], recoveryActions: [] },
    ports: { ports: [], contributions: [] },
    panels: { panels: [] },
    gaps: [],
    conflicts: [],
  })
  const command = vi.fn(async ({ payload }) => {
    Object.assign(config, { revision: 2, credentials: payload.credentials })
    return config
  })
  const query = vi.fn(async () => structuredClone(snapshot()))
  const panel = { setDirty: vi.fn() }
  const dispose = mount(root, {
    context,
    panel,
    navigation: {},
    ports: { query, command },
    subscribe(fn) {
      notify = fn
      return () => {}
    },
  })
  ui.getByRole('status').scrollIntoView = vi.fn()
  fireEvent.input(await ui.findByDisplayValue('A'), { target: { value: 'B' } })
  const save = ui.getByText('保存配置')
  fireEvent.click(save)
  fireEvent.click(save)
  await ui.findByText(/已提交/)
  expect(command).toHaveBeenCalledTimes(1)
  notify({ type: 'context-update', context: { ...context, revision: 2, configRevision: 2 } })
  await waitFor(() => expect(query).toHaveBeenCalledTimes(3))
  expect(ui.getByRole('status').textContent).toContain('已提交')
  fireEvent.input(ui.getByDisplayValue('B'), { target: { value: 'C' } })
  config.revision = 3
  command.mockRejectedValueOnce(
    Object.assign(new Error('revision_conflict'), { details: { current: config } }),
  )
  fireEvent.click(save)
  const update = await ui.findByText('配置已更新')
  expect(root.querySelector('aside')).toBeNull()
  expect(ui.queryByText('名称冲突')).toBeNull()
  fireEvent.click(update)
  await ui.findByText('保留草稿并更新基准')
  expect(save.disabled).toBe(true)
  ui.getByDisplayValue('C')
  ui.getByText(/凭据引用未变/)
  fireEvent.click(ui.getByText('保留草稿并更新基准'))
  expect(save.disabled).toBe(false)
  expect(panel.setDirty).toHaveBeenLastCalledWith(
    true,
    JSON.stringify({
      base: 3,
      original: config.credentials,
      rows: [{ ...config.credentials[0], label: 'C' }],
    }),
  )
  dispose()
  root.remove()
})

it.each([1, 2])(
  'restores the draft only after reading revision %i and never replays it',
  async (revision) => {
    const root = document.createElement('div')
    const ui = within(root)
    const context = { pluginId: 'demo', subjectId: 's', hostInputs: ['demo/main/statusCommand'] }
    const row = { key: 'k', provider: 'provider', referenceId: 'demo', label: 'local' }
    const panel = { draft: JSON.stringify({ base: 1, rows: [row] }), setDirty: vi.fn() }
    const command = vi.fn()
    let resolve
    const query = () =>
      new Promise((done) => {
        resolve = done
      })
    const dispose = mount(root, {
      context,
      panel,
      navigation: {},
      ports: { query, command },
      subscribe: () => () => {},
    })
    expect(ui.queryByDisplayValue('local')).toBeNull()
    resolve({
      status: {
        ready: true,
        subjectId: 's',
        config: { revision, credentials: [{ ...row, label: 'remote' }] },
        diagnostics: [],
        recoveryActions: [],
      },
      ports: { ports: [], contributions: [] },
      panels: { panels: [] },
      gaps: [],
      conflicts: [],
    })
    await ui.findByDisplayValue('local')
    expect(ui.getByText('保存配置').disabled).toBe(revision !== 1)
    if (revision === 2) {
      fireEvent.click(ui.getByText('引用已更新'))
      ui.getByText('remote')
    }
    const restored = JSON.parse(panel.setDirty.mock.lastCall[1])
    expect(restored).toMatchObject(JSON.parse(panel.draft))
    expect(restored.original).toEqual(revision === 1 ? [{ ...row, label: 'remote' }] : undefined)
    fireEvent.click(ui.getByText(revision === 1 ? '放弃草稿' : '使用服务端版本'))
    ui.getByDisplayValue('remote')
    expect(panel.setDirty).toHaveBeenLastCalledWith(false)
    expect(command).not.toHaveBeenCalled()
    dispose()
  },
)

it('guards only destructive exits and preserves focus and input across passive updates', async () => {
  const root = document.createElement('div')
  document.body.append(root)
  const ui = within(root)
  const context = {
    pluginId: 'demo',
    target: 'self',
    subjectId: 's',
    hostInputs: ['demo/main/statusCommand'],
  }
  const config = {
    revision: 1,
    credentials: [{ key: 'k', label: 'initial', provider: 'demo', referenceId: '1' }],
  }
  const command = vi.fn(async () => config)
  let notify
  const panel = { setDirty: vi.fn() }
  const dispose = mount(root, {
    context,
    panel,
    navigation: {},
    subscribe(fn) {
      notify = fn
      return () => {}
    },
    ports: {
      command,
      query: async () =>
        structuredClone({
          status: { subjectId: 's', config, diagnostics: [], recoveryActions: ['safe-mode'] },
          ports: { ports: [], contributions: [] },
          panels: { panels: [{ panelId: 'self', label: 'status', enabled: true, active: true }] },
          gaps: [],
          conflicts: [],
        }),
    },
  })
  ui.getByRole('status').scrollIntoView = vi.fn()
  const input = await ui.findByDisplayValue('initial')
  input.focus()
  fireEvent.input(input, { target: { value: 'draft' } })
  config.revision++
  config.credentials[0].label = 'peer'
  notify({ type: 'context-update', context })
  expect(document.activeElement).toBe(input)
  const marker = await ui.findByText('名称冲突')
  expect(document.activeElement).toBe(input)
  fireEvent.click(marker)
  ui.getByText('peer')
  fireEvent.keyDown(ui.getByText('取消'), { key: 'Escape' })
  expect(document.activeElement).toBe(marker)
  fireEvent.click(marker)
  fireEvent.click(ui.getByText('保留本地'))
  expect(ui.queryByText('名称冲突')).toBeNull()
  expect(ui.getByText('保存配置').disabled).toBe(false)
  for (const name of ['开启安全模式', '停用']) {
    const button = ui.getByText(name)
    fireEvent.click(button)
    ui.getByText('将丢弃未保存的凭据引用。')
    expect(root.querySelector('aside')).toBeNull()
    fireEvent.keyDown(ui.getByText('取消'), { key: 'Escape' })
    expect(document.activeElement).toBe(button)
    ui.getByDisplayValue('draft')
  }
  expect(command).not.toHaveBeenCalled()
  fireEvent.input(ui.getByDisplayValue('draft'), { target: { value: 'peer' } })
  expect(panel.setDirty).toHaveBeenLastCalledWith(false)
  fireEvent.click(ui.getByText('开启安全模式'))
  expect(command).toHaveBeenCalledWith(
    expect.objectContaining({ operation: 'set-safe-mode', expectedRevision: 2 }),
  )
  dispose()
  root.remove()
})

it.each(['开启安全模式', '停用'])(
  'blocks writes during slow passive reads without losing focus or replaying %s',
  async (name) => {
    const root = document.createElement('div')
    document.body.append(root)
    const ui = within(root)
    const context = {
      pluginId: 'demo',
      target: 'self',
      subjectId: 's',
      hostInputs: ['demo/main/statusCommand'],
    }
    const config = {
      revision: 1,
      credentials: [{ key: 'key', provider: 'demo', referenceId: 'ref', label: 'initial' }],
    }
    const snapshot = () =>
      structuredClone({
        status: { subjectId: 's', config, diagnostics: [], recoveryActions: ['safe-mode'] },
        panels: { panels: [{ panelId: 'self', enabled: true, active: true, label: 'status' }] },
        ports: { ports: [], contributions: [] },
        gaps: [],
        conflicts: [],
      })
    const query = vi.fn(async () => snapshot())
    const command = vi.fn(async ({ payload }) => {
      config.credentials = structuredClone(payload.credentials)
      config.revision++
      return structuredClone(config)
    })
    let refresh
    const dispose = mount(root, {
      context,
      navigation: {},
      panel: { setDirty: vi.fn() },
      ports: { command, query },
      subscribe(fn) {
        refresh = () => fn({ type: 'context-update', context })
        return () => root.remove()
      },
    })
    const notice = ui.getByRole('status')
    notice.scrollIntoView = vi.fn()
    function delay() {
      const pending = Promise.withResolvers()
      query.mockReturnValueOnce(pending.promise)
      return () => pending.resolve(snapshot())
    }
    try {
      fireEvent.input(await ui.findByDisplayValue('initial'), { target: { value: 'first' } })
      const save = ui.getByText('保存配置')
      save.click()
      await ui.findByText(/已提交/)
      const input = ui.getByDisplayValue('first')
      fireEvent.input(input, { target: { value: 'second' } })
      ui.getByText(name).click()
      const confirm = ui.getByText('确认' + name)
      input.focus()
      const first = delay(),
        last = delay()
      refresh()
      refresh()
      expect(save.matches(':disabled')).toBe(true)
      expect(confirm.matches(':disabled')).toBe(true)
      expect(notice.textContent).not.toContain('已提交')
      save.click()
      confirm.click()
      ui.getByText('取消').click()
      expect(ui.getByText(name).matches(':disabled')).toBe(true)
      input.focus()
      first()
      await waitFor(() => expect(query).toHaveBeenCalledTimes(4))
      expect(document.activeElement).toBe(input)
      fireEvent.input(input, { target: { value: 'second edit' } })
      expect(save.matches(':disabled')).toBe(true)
      last()
      await waitFor(() => expect(save.matches(':disabled')).toBe(false))
      expect(command).toHaveBeenCalledTimes(1)
      expect(ui.getByText(name).matches(':disabled')).toBe(false)
      expect(document.activeElement).toBe(input)
      save.click()
      save.click()
      await ui.findByText(/已提交 · 当前修订 3/)
      expect(command).toHaveBeenCalledTimes(2)
      expect(command.mock.lastCall[0]).toMatchObject({
        operation: 'save-credentials',
        expectedRevision: 2,
        payload: { credentials: [{ label: 'second edit' }] },
      })
      const next = ui.getByDisplayValue('second edit')
      next.focus()
      const release = delay()
      refresh()
      fireEvent.input(next, { target: { value: 'third' } })
      expect(save.matches(':disabled')).toBe(true)
      for (const label of ['停用', '开启安全模式', '重新扫描'])
        expect(ui.getByText(label).matches(':disabled')).toBe(true)
      config.revision++
      config.credentials[0].label = 'peer'
      release()
      const marker = await ui.findByText('名称冲突')
      expect(document.activeElement).toBe(next)
      expect(save.matches(':disabled')).toBe(true)
      marker.click()
      ui.getByText('保留本地').click()
      expect(save.matches(':disabled')).toBe(false)
      expect(command).toHaveBeenCalledTimes(2)
    } finally {
      dispose()
    }
  },
)
