// @vitest-environment jsdom
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Credentials } from './Credentials'
import { mount } from '../../backend/plugins/official/manager/status/ui/main.mjs'

afterEach(cleanup)

const row = { key: 'demo', provider: 'original', referenceId: 'ref', label: 'initial' }
const config = { revision: 1, credentials: [row] }
const remote = {
  revision: 2,
  credentials: [{ ...row, provider: 'sample-new', label: 'sample-new' }],
}

it.each(['recovery', 'status'])(
  '%s identifies the active field even for identical conflicts',
  async (entry) => {
    const save = vi.fn()
    let refresh, dispose
    if (entry === 'recovery') {
      const editor = (config) =>
        createElement(Credentials, { config, locked: false, onDraftStart: vi.fn(), save })
      const view = render(editor(config))
      refresh = () => view.rerender(editor(remote))
    } else {
      const root = document.createElement('div')
      document.body.append(root)
      let current = config
      dispose = mount(root, {
        context: { pluginId: 'demo', subjectId: 's', hostInputs: ['demo/main/statusCommand'] },
        navigation: {},
        panel: { setDirty: vi.fn() },
        subscribe(fn) {
          refresh = () => {
            current = remote
            fn({ type: 'context-update', context: {} })
          }
          return () => root.remove()
        },
        ports: {
          command: save,
          query: async () => ({
            status: { subjectId: 's', config: current, diagnostics: [], recoveryActions: [] },
            panels: { panels: [] },
            ports: { ports: [], contributions: [] },
            gaps: [],
            conflicts: [],
          }),
        },
      })
    }
    try {
      for (const field of ['提供方', '名称'])
        fireEvent.input(await screen.findByLabelText(field), { target: { value: 'sample-local' } })
      refresh()
      const provider = await screen.findByText('提供方冲突')
      fireEvent.click(provider)
      fireEvent.keyDown(screen.getByText('使用服务端版本'), { key: 'Escape' })
      expect(document.activeElement).toBe(provider)
      for (const field of ['提供方', '名称']) {
        fireEvent.click(screen.getByText(field + '冲突'))
        const accept = screen.getByRole('button', { name: '使用服务端版本' })
        accept.focus()
        const group = screen.getByRole('group', { name: field + '差异' })
        expect(group.contains(document.activeElement)).toBe(true)
        within(group).getByText(field)
        within(group).getByText('sample-local')
        within(group).getByText('sample-new')
      }
      // jsdom does not dispatch the native button click on Enter.
      expect(document.activeElement).toBe(screen.getByText('使用服务端版本'))
      fireEvent.click(document.activeElement)
      expect(screen.getByLabelText('名称').value).toBe('sample-new')
      expect(screen.getByLabelText('提供方').value).toBe('sample-local')
      expect(screen.queryByText('名称冲突')).toBeNull()
      screen.getByText('提供方冲突')
      expect(screen.getByText('保存配置').disabled).toBe(true)
      expect(save).not.toHaveBeenCalled()
    } finally {
      dispose?.()
    }
  },
)
