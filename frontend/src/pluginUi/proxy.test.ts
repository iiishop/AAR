import { expect, it } from 'vitest'
import config from '../../vite.config'

it('preserves the browser Host used to scope plugin script and style CSP', () => {
  expect(config.server?.proxy?.['/api']).toMatchObject({ changeOrigin: false })
})
