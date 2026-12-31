// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('retries a failed health check through the same origin', async () => {
  const health = { status: 'ok', name: 'Aar.Daemon', version: '1.0', utcTime: '2026-01-01T00:00:00Z' }
  const request = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(Response.json(health))
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
  vi.stubGlobal('fetch', request)
  render(<App />)
  screen.getByText('连接中…')
  fireEvent.click(await screen.findByRole('button', { name: '重试' }))
  screen.getByText('连接中…')
  await screen.findByText('已连接')
  screen.getByText(health.version)
  screen.getByText(health.utcTime)
  // The health footer renders before Access checks the existing session.
  const login = await screen.findByRole('button', { name: '登录' })
  expect(login.hasAttribute('disabled')).toBe(false)
  expect(request).toHaveBeenCalledTimes(3)
  expect(request).toHaveBeenNthCalledWith(1, '/api/health', expect.anything())
  expect(request).toHaveBeenNthCalledWith(2, '/api/health', expect.anything())
  expect(request).toHaveBeenNthCalledWith(3, '/api/auth/session', expect.anything())
  expect(request).toHaveBeenCalledWith('/api/health', expect.anything())
})

it('rejects incomplete success responses', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ status: 'ok' })))
  render(<App />)
  await screen.findByText('连接失败')
})

it('cancels the pending request on unmount', () => {
  const request = vi.fn(() => new Promise<Response>(() => {}))
  vi.stubGlobal('fetch', request)
  const { unmount } = render(<App />)
  unmount()
  expect(request).toHaveBeenCalledWith('/api/health', expect.objectContaining({
    signal: expect.objectContaining({ aborted: true }),
  }))
})
