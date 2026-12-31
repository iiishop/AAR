import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const port = Number(process.env.AAR_PORT ?? 5179)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('AAR_PORT must be an integer between 1 and 65535.')
}

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    // Plugin asset CSP is scoped to the browser-facing origin and ticket path.
    proxy: { '/api': { target: `http://127.0.0.1:${port}`, changeOrigin: false } },
  },
})
