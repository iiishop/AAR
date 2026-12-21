import { useEffect, useState } from 'react'

type Health = { name: string; version: string; utcTime: string }
type Connection = 'loading' | 'failed' | Health

async function checkHealth(signal: AbortSignal): Promise<Health> {
  const response = await fetch('/api/health', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Health check failed')

  const data = await response.json()
  if (data?.status !== 'ok' ||
      typeof data.name !== 'string' || !data.name.trim() ||
      typeof data.version !== 'string' || !data.version.trim() ||
      typeof data.utcTime !== 'string' || !data.utcTime.endsWith('Z') ||
      !Number.isFinite(Date.parse(data.utcTime))) {
    throw new Error('Invalid health response')
  }
  return data
}

export function App() {
  const [connection, setConnection] = useState<Connection>('loading')

  useEffect(() => {
    if (connection !== 'loading') return

    const controller = new AbortController()
    const timeout = window.setTimeout(() => {
      controller.abort()
      setConnection('failed')
    }, 10000)

    checkHealth(controller.signal).then(
      health => { if (!controller.signal.aborted) setConnection(health) },
      () => { if (!controller.signal.aborted) setConnection('failed') },
    ).finally(() => window.clearTimeout(timeout))

    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [connection])

  function retry() {
    setConnection('loading')
  }

  return (
    <main>
      <h1>AAR 管理台</h1>
      <h2>本地服务</h2>
      <div role="status">
        {connection === 'loading' && <p>连接中…</p>}
        {connection === 'failed' && (
          <>
            <strong className="error">连接失败</strong>
            <p>未能获取服务状态。请确认 Aar.Daemon 已启动，且代理端口与服务端口一致。</p>
            <button onClick={retry}>重试</button>
          </>
        )}
        {typeof connection === 'object' && (
          <>
            <strong className="success">已连接</strong>
            <dl>
              <dt>名称</dt><dd>{connection.name}</dd>
              <dt>版本</dt><dd>{connection.version}</dd>
              <dt>服务时间</dt><dd><time dateTime={connection.utcTime}>{connection.utcTime}</time></dd>
            </dl>
          </>
        )}
      </div>
    </main>
  )
}
