import { useEffect, useRef, useState } from 'react'
import { request, Rejection, snapshot, type Config, type Session, type Snapshot } from './api'

export type Access = {
  session: Session
  onClear: (reason: string) => void
  onSession: (session: Session) => void
}

export function useHost({ session, onClear, onSession }: Access) {
  const [view, setView] = useState<Snapshot>()
  const [busy, setBusy] = useState(true)
  const [stale, setStale] = useState(false)
  const [message, setMessage] = useState('')
  const [backup, setBackup] = useState('')
  const operation = useRef<AbortController | null>(null)
  const passive = useRef<AbortController | null>(null)
  const [checked, setChecked] = useState(new Date())
  const [pending, setPending] = useState(false)
  const writing = useRef(false)
  const config = view?.status.config
  const subjectId = view?.status.subjectId

  // Serialize mutations with their read-back. Never replay an ambiguous write.
  async function run(path?: string, body?: object, accepted?: () => void) {
    if (operation.current || writing.current) return
    passive.current?.abort()
    const controller = (operation.current = new AbortController())
    const { signal } = controller
    setBusy(true)
    setMessage('')
    let receipt = ''
    let minimum = config?.revision ?? 0
    try {
      if (path) {
        const result = await request<{
          revision?: number
          backupPath?: string
          authenticated?: boolean
        }>(path, signal, body, session.csrfToken)
        if (signal.aborted) return
        if (path === 'auth/logout') {
          if (result.authenticated !== false) throw new Error()
          const channel = new BroadcastChannel('aar-logout')
          channel.postMessage('logout')
          channel.close()
          onClear('已退出管理台。')
          return
        }
        if (path === 'host/recovery/rebuild-storage') {
          if (!result.backupPath) throw new Error()
          setBackup(result.backupPath)
          minimum = 0
        } else if (path !== 'host/rescan') {
          if (result.revision !== minimum + 1) throw new Error()
          minimum = result.revision
          accepted?.()
          receipt = '已发布修订 ' + minimum + '。'
        }
      }
      if (stale && !path) {
        const current = await request<Session>('auth/session', signal)
        if (signal.aborted) return
        if (current.csrfToken !== session.csrfToken) {
          onSession(current)
          return
        }
      }
      const next = await snapshot(signal)
      if (signal.aborted) return
      if (
        next.status.subjectId === subjectId &&
        next.status.config &&
        next.status.config.revision < minimum
      )
        throw new Error()
      setView(next)
      setChecked(new Date())
      setStale(false)
      if (view && next.status.subjectId && next.status.subjectId !== subjectId) {
        if (path !== 'host/recovery/rebuild-storage') setBackup('')
        setMessage('主体已变更，旧草稿已清除。请核对当前主体 ID 和配置。')
        return
      }
      setMessage(path === 'host/rescan' ? '已重新扫描，请查看诊断。' : receipt)
      return next
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof Rejection) {
        if (error.status === 401) return onClear('会话已失效，请重新登录。')
        if (error.status === 409 && error.message === 'subject_changed') {
          setView(undefined)
          setBackup('')
          setStale(true)
          setMessage('主体已变更，本次操作未写入，旧草稿已清除。请点击“刷新状态”核对主体 ID 和配置。')
          return
        }
        if (error.status === 409 && error.current && 'credentials' in error.current && view) {
          setView({
            ...view,
            status: { ...view.status, config: error.current },
            panels: null,
            ports: null,
            graph: null,
          })
          setMessage('宿主修订冲突，本次操作未应用。请刷新状态核对面板和配置。')
          return
        }
        if (error.cycle) {
          setMessage('启动依赖成环，未应用 ' + error.cycle.join(' → '))
          return
        }
        if (error.status === 403 && error.message !== 'csrf_invalid') {
          setMessage('操作未获授权，请核对插件权限并刷新状态。')
          setStale(true)
          return
        }
        if (error.status === 403) {
          try {
            const updated = await request<Session>('auth/session', signal)
            if (!signal.aborted) {
              onSession(updated)
              setMessage('会话已更新，本次操作未执行。请刷新状态后重试。')
              setStale(true)
            }
          } catch {
            if (!signal.aborted) onClear('无法验证会话，请重新登录。')
          }
          return
        }
        if (error.status === 400) {
          setMessage('请求未通过校验，请检查引用字段及唯一键。')
          return
        }
      }
      setStale(true)
      setMessage(
        (receipt || (path ? '操作结果未确认。' : '')) +
          '请检查宿主连接和存储权限，刷新状态核对结果后再操作。',
      )
    } finally {
      if (!signal.aborted) {
        operation.current = null
        setBusy(false)
      }
    }
  }

  useEffect(() => {
    void run()
    return () => {
      operation.current?.abort()
      operation.current = null
    }
  }, [])

  function failed(error: unknown) {
    if (error instanceof Rejection) {
      if (error.status === 401) return onClear('会话已失效，请重新登录。')
      if (error.message === 'subject_changed') {
        setView(undefined)
        setStale(true)
        setBackup('')
        setMessage('主体已变更，请刷新状态。')
        return
      }
      if (error.message === 'csrf_invalid') return onClear('会话已变更，请重新登录。')
      if (error.status >= 500 && !error.message) {
        setStale(true)
        setMessage('结果待核对，请重新连接。')
        return
      }
      if ([403, 404, 409, 503].includes(error.status)) queueMicrotask(() => void refresh())
      return
    }
    passive.current?.abort()
    setStale(true)
    setMessage('操作结果未确认，请刷新状态核对。')
  }
  async function refresh(verifySession = false) {
    if (operation.current || writing.current) return
    passive.current?.abort()
    const controller = (passive.current = new AbortController())
    try {
      if (verifySession) {
        const current = await request<Session>('auth/session', controller.signal)
        if (controller.signal.aborted) return
        if (current.csrfToken !== session.csrfToken) {
          onSession(current)
          return
        }
      }
      const next = await snapshot(controller.signal)
      if (controller.signal.aborted) return
      setView(next)
      setChecked(new Date())
      if (next.status.subjectId !== subjectId) setBackup('')
      return next
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof Rejection && (error.status === 401 || error.message === 'subject_changed'))
        failed(error)
      else setStale(true)
    } finally {
      if (passive.current === controller) passive.current = null
    }
  }
  useEffect(() => {
    const sync = (event?: Event) => {
      if (!document.hidden && !stale) void refresh(!!event)
    }
    const offline = () => {
      passive.current?.abort()
      setStale(true)
    }
    window.addEventListener('offline', offline)
    const timer = setInterval(() => {
      if (!passive.current) sync()
    }, 5000)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(timer)
      window.removeEventListener('offline', offline)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
      passive.current?.abort()
    }
  }, [subjectId, stale])
  async function call<T>(
    path: string,
    signal: AbortSignal,
    body?: object,
    write = false,
    remove = false,
    headers?: Record<string,string>,
  ): Promise<T> {
    if (write) {
      if (writing.current || operation.current || stale) throw new Rejection(409, 'busy')
      passive.current?.abort()
      writing.current = true
      setPending(true)
    }
    try {
      const response = await request<T>(path, signal, body, session.csrfToken, remove, headers)
      if (signal.aborted) throw signal.reason
      return response
    } catch (error) {
      if (
        (remove && path.startsWith('ports/ui-launch/')) ||
        (error instanceof Rejection && error.message === 'ui_launch_invalid')
      )
        throw error
      // Staging alone cannot install or grant access. A failed transfer does
      // not prove the session is offline. Let the panel offer a manual retry.
      if (
        !signal.aborted &&
        path === 'ports/ui-stage' &&
        (!(error instanceof Rejection) || error.status >= 500)
      )
        throw new Rejection(0, 'stage_unconfirmed')
      // Settings verifies the session and graph itself before a bounded rebase.
      const rebase =
        (path === 'ports/command' || path === 'ports/ui-call') &&
        error instanceof Rejection &&
        error.status === 409 &&
        ['settings_conflict', 'revision_conflict'].includes(error.message)
      if (!signal.aborted && !rebase) failed(error)
      throw error
    } finally {
      if (write) {
        writing.current = false
        setPending(false)
      }
    }
  }

  function publish(action: string, fields: object = {}, accepted?: () => void) {
    if (!subjectId || !config || stale) return
    return run(
      'host/' + action,
      {
        ...fields,
        expectedSubjectId: subjectId,
        expectedRevision: config.revision,
        changeId: crypto.randomUUID(),
      },
      accepted,
    )
  }
  return { view, busy: busy || pending, checked, refresh, call, stale, message, backup, run, publish }
}

export type Host = ReturnType<typeof useHost>
