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
  const config = view?.status.config
  const subjectId = view?.status.subjectId

  // Serialize mutations with their read-back. Never replay an ambiguous write.
  async function run(path?: string, body?: object, accepted?: () => void) {
    if (operation.current) return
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
      const next = await snapshot(signal)
      if (signal.aborted) return
      if (
        next.status.subjectId === subjectId &&
        next.status.config &&
        next.status.config.revision < minimum
      )
        throw new Error()
      setView(next)
      setStale(false)
      if (view && next.status.subjectId && next.status.subjectId !== subjectId) {
        if (path !== 'host/recovery/rebuild-storage') setBackup('')
        setMessage('主体已变更，旧草稿已清除。请核对当前主体 ID 和配置。')
        return
      }
      setMessage(path === 'host/rescan' ? '已重新扫描，请查看诊断。' : receipt)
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
        if (error.status === 409 && error.current && view) {
          setView({
            ...view,
            status: { ...view.status, config: error.current },
            panels: null,
            ports: null,
          })
          setMessage('修订冲突，未覆盖服务端配置。请核对凭据引用并刷新状态。')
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

  useEffect(() => {
    let controller = new AbortController()
    async function verify() {
      controller.abort()
      controller = new AbortController()
      const { signal } = controller
      try {
        const updated = await request<Session>('auth/session', signal)
        if (!signal.aborted && updated.csrfToken !== session.csrfToken) onSession(updated)
      } catch (error) {
        if (!signal.aborted && error instanceof Rejection && error.status === 401)
          onClear('会话已失效，请重新登录。')
      }
    }
    window.addEventListener('focus', verify)
    return () => {
      controller.abort()
      window.removeEventListener('focus', verify)
    }
  }, [session])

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
  return { view, busy, stale, message, backup, run, publish }
}
