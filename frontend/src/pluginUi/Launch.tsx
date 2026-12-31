import { flushSync } from 'react-dom'
import { useEffect, useState, type ReactNode } from 'react'
import { Installer, useImport } from '../Install'
import { Rejection } from '../api'
import type { Contribution } from '../graph'
import type { Host } from '../useHost'
import type { AarPluginUiContext, Command, Query, StatusCall } from './contract'

type Ticket = Pick<AarPluginUiContext, 'target' | 'kind'> & {
  digest: string
  launchId: string
  launchToken: string
  entryUrl: string
}
export type Launch = {
  ticket: Ticket
  call: <T>(params: Query | Command | StatusCall, signal: AbortSignal) => Promise<T>
  fail: () => void
  navigate: (method: string, id?: string) => void
}

export function PluginLaunch({
  host,
  item,
  children,
}: {
  host: Host
  item: Contribution
  children: (launch: Launch) => ReactNode
}) {
  const pkg = host.view?.graph?.packages.find(
    (p) => p.manifest.pluginId === item.pluginId && !p.conflict,
  )
  if (host.stale) return null
  if (
    !pkg?.trusted ||
    !pkg.effective ||
    !pkg.grants.includes('ui.execute') ||
    host.view?.status.config?.safeMode
  )
    return <aside role="alert">插件界面未获授权，请核对连接与权限。</aside>
  // Drop plugin-local data when a previously readable port goes away.
  const prefix = item.pluginId + '/'
  const bindings = host.view?.graph?.bindings.filter(
    (link) => link.from.startsWith(prefix) || link.to.startsWith(prefix),
  )
  return (
    <Session
      key={JSON.stringify([item.id, pkg.digest, pkg.grants, bindings])}
      host={host}
      target={item.id}
      digest={pkg.digest}
      kind={item.page ? 'settings' : 'panel'}
    >
      {children}
    </Session>
  )
}

function Session({
  host,
  target,
  digest,
  kind,
  children,
}: Pick<Ticket, 'target' | 'digest' | 'kind'> & {
  host: Host
  children: (launch: Launch) => ReactNode
}) {
  const review = useImport(host)
  const [attempt, retry] = useState(0)
  const [failed, setFailed] = useState(false)
  const [ticket, setTicket] = useState<Ticket>()
  useEffect(() => {
    let closed = false
    let issued: Ticket | undefined
    function release(t: Ticket) {
      void host
        .call(
          'ports/ui-launch/' + encodeURIComponent(t.launchToken),
          new AbortController().signal,
          undefined,
          false,
          true,
        )
        .catch(() => {})
    }
    // Collect late receipts too so rapid navigation cannot exhaust the snapshot pool.
    if (!failed)
      void host.call<Ticket>('ports/ui-launch', new AbortController().signal, { target }).then(
        (t) => {
          if (closed) return release(t)
          issued = t
          if (
            t.target !== target ||
            t.digest !== digest ||
            t.kind !== kind ||
            t.entryUrl !== '/api/plugin-ui/' + t.launchToken + '/__aar_host__.html'
          )
            setFailed(true)
          else setTicket(t)
        },
        () => {
          if (!closed) setFailed(true)
        },
      )
    return () => {
      closed = true
      if (issued) release(issued)
    }
  }, [attempt, failed])
  function restart() {
    setTicket(undefined)
    setFailed(false)
    retry((n) => n + 1)
  }
  if (failed)
    return (
      <aside role="alert" className="actions">
        插件界面加载失败，请检查包与权限。
        <button onClick={restart}>重新加载</button>
        <a href="#recovery">宿主恢复</a>
      </aside>
    )
  if (!ticket) return <p role="status">正在加载插件界面…</p>
  async function call<T>(params: Query | Command | StatusCall, signal: AbortSignal) {
    const statusWrite = params.contract === 'Host.Status.Command'
    const write = statusWrite || params.operation === 'save'
    try {
      return await host.call<T>(
        'ports/ui-call',
        signal,
        {
          ...params,
          launchToken: ticket!.launchToken,
          contract: params.contract ?? (write ? 'Host.Management.Command' : 'Host.Management.Query'),
        },
        write,
      )
    } catch (error) {
      if (!signal.aborted && error instanceof Rejection && error.message === 'ui_launch_invalid')
        flushSync(restart)
      throw error
    } finally {
      if (statusWrite && !signal.aborted) await host.refresh()
    }
  }
  function navigate(method: string, id?: string) {
    if (method === 'navigation.openRecovery') {
      location.hash = '#recovery'
      return
    }
    if (!id || host.stale || review.item) throw new Error()
    if (
      method === 'navigation.openContribution' &&
      host.view?.ports?.contributions.some((c) => c.id === id)
    ) {
      location.hash = '#/' + encodeURIComponent(id)
      return
    }
    const pkg = host.view?.graph?.packages.find((p) => p.manifest.pluginId === id && !p.conflict)
    if (method !== 'navigation.reviewPlugin' || !pkg || host.busy) throw new Error()
    review.setItem(pkg)
  }
  return (
    <>
      {children({ ticket, call, navigate, fail: () => setFailed(true) })}
      {review.item && (
        <Installer host={host} state={review} done={() => void host.refresh()} locate={() => {}} />
      )}
    </>
  )
}
