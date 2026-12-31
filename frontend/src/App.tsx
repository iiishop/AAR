import { Brand } from './Brand'
import { Console } from './Console'
import { request, Rejection, type Session } from './api'
import { LockKeyhole, CircleCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

type Health = { name: string; version: string; utcTime: string }
type Connection = 'loading' | 'failed' | Health

async function checkHealth(signal: AbortSignal): Promise<Health> {
  const response = await fetch('/api/health', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error('Health check failed')

  const data = await response.json()
  if (
    data?.status !== 'ok' ||
    typeof data.name !== 'string' ||
    !data.name.trim() ||
    typeof data.version !== 'string' ||
    !data.version.trim() ||
    typeof data.utcTime !== 'string' ||
    !data.utcTime.endsWith('Z') ||
    !Number.isFinite(Date.parse(data.utcTime))
  ) {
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

    checkHealth(controller.signal)
      .then(
        (health) => {
          if (!controller.signal.aborted) setConnection(health)
        },
        () => {
          if (!controller.signal.aborted) setConnection('failed')
        },
      )
      .finally(() => window.clearTimeout(timeout))

    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [connection])

  function retry() {
    setConnection('loading')
  }

  if (typeof connection !== 'object')
    return (
      <main className="login">
        <section>
          <Brand />
          {connection === 'loading' ? (
            <p>连接中…</p>
          ) : (
            <>
              <strong className="error">连接失败</strong>
              <p>请确认 Aar.Daemon 已启动，且代理端口与服务端口一致。</p>
              <button onClick={retry}>重试</button>
            </>
          )}
        </section>
      </main>
    )
  return <Access health={connection} />
}

// Read only the dirty marker before unmounting the old session, never its draft.
function draftLoss() {
  return document.querySelector('[data-dirty=true]') ? '未保存的更改已丢失。' : ''
}

function Access({ health }: { health: Health }) {
  const [session, setSession] = useState<Session>()
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(true)
  const controller = useRef(new AbortController())

  function clear(reason: string) {
    controller.current.abort()
    setSession(undefined)
    setMessage(reason + draftLoss())
    setBusy(false)
  }

  async function authenticate(token?: string) {
    controller.current.abort()
    const current = (controller.current = new AbortController())
    setBusy(true)
    setMessage('')
    try {
      const result = await request<Session>(
        token ? 'auth/login' : 'auth/session',
        current.signal,
        token ? { token } : undefined,
      )
      if (!result.csrfToken || !Number.isFinite(Date.parse(result.expiresAt))) throw new Error()
      if (!current.signal.aborted) setSession(result)
    } catch (error) {
      if (!current.signal.aborted)
        setMessage(
          error instanceof Rejection && error.status === 401
            ? token
              ? '令牌无效，请重新输入。'
              : ''
            : '无法验证会话，请检查本地服务后重试。',
        )
    } finally {
      if (!current.signal.aborted) setBusy(false)
    }
  }

  useEffect(() => {
    void authenticate()
    const channel = new BroadcastChannel('aar-logout')
    channel.onmessage = () => clear('其他窗口已退出，请重新登录。')
    return () => {
      controller.current.abort()
      channel.close()
    }
  }, [])

  useEffect(() => {
    if (!session) return
    const timer = window.setTimeout(
      () => clear('会话已过期，请重新登录。'),
      Date.parse(session.expiresAt) - Date.now(),
    )
    return () => window.clearTimeout(timer)
  }, [session])

  if (session)
    return (
      <Console
        key={session.expiresAt + session.csrfToken}
        session={session}
        onClear={clear}
        onSession={(next) => {
          if (next.csrfToken === session.csrfToken && next.expiresAt === session.expiresAt) return
          const notice = draftLoss()
          setMessage(notice ? '会话已变更。' + notice : '')
          setSession(next)
        }}
        sessionNotice={
          message && (
            <div className="actions global" role="alert">
              {message}
              <button onClick={() => setMessage('')}>关闭</button>
            </div>
          )
        }
      />
    )
  return (
    <main className="login">
      <section>
        <Brand />
        <h1>登录本地宿主</h1>
        <p>
          从宿主数据目录的 <code>admin.token</code> 读取令牌。若已设置 <code>AAR_ADMIN_TOKEN</code>
          ，请使用该值。
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            const input = event.currentTarget.elements.namedItem('token') as HTMLInputElement
            const token = input.value
            input.value = ''
            if (token && !busy) void authenticate(token)
          }}
        >
          <label>
            管理令牌
            <input type="password" name="token" autoComplete="off" disabled={busy} required />
          </label>
          {message && (
            <p role="alert" className="error">
              {message}
            </p>
          )}
          <button className="primary" disabled={busy}>
            <LockKeyhole />
            {busy ? '验证中…' : '登录'}
          </button>
        </form>
        <footer>
          <strong className="ok">
            <CircleCheck />
            已连接
          </strong>{' '}
          {health.name} <code>{health.version}</code>
          <time dateTime={health.utcTime}>{health.utcTime}</time>
        </footer>
      </section>
    </main>
  )
}
