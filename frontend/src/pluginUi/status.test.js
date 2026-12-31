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
  await ui.findByText('保留草稿并更新基准')
  expect(save.disabled).toBe(true)
  ui.getByDisplayValue('C')
  ui.getByText('B')
  fireEvent.click(ui.getByText('保留草稿并更新基准'))
  expect(save.disabled).toBe(false)
  expect(panel.setDirty).toHaveBeenLastCalledWith(
    true,
    JSON.stringify({ base: 3, rows: [{ ...config.credentials[0], label: 'C' }] }),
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
    if (revision === 2) ui.getByText('remote')
    expect(panel.setDirty).toHaveBeenLastCalledWith(true, panel.draft)
    fireEvent.click(ui.getByText(revision === 1 ? '放弃草稿' : '使用服务端版本'))
    ui.getByDisplayValue('remote')
    expect(panel.setDirty).toHaveBeenLastCalledWith(false)
    expect(command).not.toHaveBeenCalled()
    dispose()
  },
)
