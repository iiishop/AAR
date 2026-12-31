import { flushSync } from 'react-dom'
import { useEffect, useState, type ReactNode } from 'react'
import { Installer, useImport } from '../Install'
import { Rejection } from '../api'
import type { Contribution, Graph } from '../graph'
import type { Host } from '../useHost'
import type {
  AarPluginUiContext,
  Command,
  Query,
  StatusCall,
  SettingsCommand,
  SettingsQuery,
} from './contract'

type Ticket = Pick<AarPluginUiContext, 'target' | 'kind'> & {
  digest: string
  launchId: string
  launchToken: string
  entryUrl: string
}
type CallArgs =
  | [
      contract: 'Host.Status.Query',
      params: Extract<StatusCall, { operation: 'snapshot' }>,
      signal: AbortSignal,
    ]
  | [
      contract: 'Host.Status.Command',
      params: Exclude<StatusCall, { operation: 'snapshot' }>,
      signal: AbortSignal,
    ]
  | [contract: 'Host.Management.Query', params: Query, signal: AbortSignal]
  | [contract: 'Host.Management.Command', params: Command, signal: AbortSignal]
  // useSettings calls the current page directly without a port contract.
  | [params: SettingsQuery | SettingsCommand, signal: AbortSignal]
export type Launch = {
  ticket: Ticket
  call: <T>(...args: CallArgs) => Promise<T>
  fail: () => void
  navigate: (method: string, id?: string) => void
}

// Both ticket lifetime and any in-memory panel draft follow the same authority.
export function launchScope(graph: Graph | null | undefined, pluginId: string, target: string) {
  const pkg = graph?.packages.find((p) => p.manifest.pluginId === pluginId && !p.conflict)
  if (!graph || !pkg?.trusted || !pkg.effective || !pkg.grants.includes('ui.execute')) return
  const prefix = pluginId + '/'
  const bindings = graph.bindings.filter(
    (link) => link.from.startsWith(prefix) || link.to.startsWith(prefix),
  )
  const key = JSON.stringify([
    graph.subjectId,
    pluginId,
    target,
    pkg.digest,
    [...pkg.grants].sort(),
    bindings.map(({ from, to }) => JSON.stringify([from, to])).sort(),
  ])
  return { key, digest: pkg.digest }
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
  const scope = launchScope(host.view?.graph, item.pluginId, item.id)
  if (host.stale) return null
  if (!scope || host.view?.status.config?.safeMode)
    return <aside role="alert">插件界面未获授权，请核对连接与权限。</aside>
  return (
    <Session
      key={scope.key}
      host={host}
      target={item.id}
      digest={scope.digest}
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
  async function call<T>(...args: CallArgs): Promise<T> {
    if (args.length === 2) {
      const [params, signal] = args
      return 'expectedSettingsRevision' in params
        ? call<T>('Host.Management.Command', params, signal)
        : call<T>('Host.Management.Query', params, signal)
    }
    const [contract, params, signal] = args
    const statusWrite = contract === 'Host.Status.Command'
    const serializeWrite =
      statusWrite || (contract === 'Host.Management.Command' && params.operation === 'save')
    try {
      return await host.call<T>(
        'ports/ui-call',
        signal,
        {
          ...params,
          launchToken: ticket!.launchToken,
          contract,
        },
        serializeWrite,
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
