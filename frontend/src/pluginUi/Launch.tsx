import { flushSync } from 'react-dom'
import { validateFiles } from '../folders'
import type { Upload } from '../graph'
import type { PluginsCall, ReviewResult, StageFile } from './contract'
import { useRef, useEffect, useState, type ReactNode } from 'react'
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
  | [contract: PluginsCall['contract'], params: PluginsCall, signal: AbortSignal]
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
  review: (
    signal: AbortSignal,
    source: string | StageFile[],
    targetPort?: string,
  ) => Promise<ReviewResult>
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
    return (
      <aside role="alert">
        插件界面未获授权，请核对连接与权限。<a href="#recovery">宿主恢复</a>
      </aside>
    )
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

// Disk-backed Files cloned from a sandbox can be readable but fail when
// Chromium streams them as multipart. Validate the 16 MiB package before copying.
async function panelUpload(files: StageFile[], signal: AbortSignal) {
  validateFiles(files)
  const data = new FormData()
  for (const { path, file } of files) {
    signal.throwIfAborted()
    try {
      const bytes = await file.arrayBuffer()
      if (bytes.byteLength !== file.size) throw new Error()
      data.append('files', new Blob([bytes], { type: file.type }), path)
    } catch {
      throw new Rejection(0, 'stage_read_failed')
    }
  }
  return data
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
  const reviewing = useRef(false)
  const resolveReview = useRef<((result: ReviewResult) => void) | undefined>(undefined)
  function finish(result: ReviewResult) {
    resolveReview.current?.(result)
    resolveReview.current = undefined
    reviewing.current = false
  }
  async function requestReview(
    signal: AbortSignal,
    source: string | StageFile[],
    targetPort?: string,
  ) {
    if (reviewing.current || host.stale || host.busy || !ticket) throw new Error()
    reviewing.current = true
    const { launchToken } = ticket
    try {
      let item
      if (typeof source === 'string') {
        const checked = await host.call<{ digest: string; pluginId: string }>(
          'ports/ui-review',
          signal,
          { launchToken, pluginId: source },
        )
        item = host.view?.graph?.packages.find(
          (p) =>
            !p.conflict &&
            p.manifest.pluginId === source &&
            checked.pluginId === source &&
            p.digest === checked.digest,
        )
        if (!item) throw new Error()
      } else {
        const data = await panelUpload(source, signal)
        signal.throwIfAborted()
        item = await host.call<Upload>('ports/ui-stage', signal, data, true, false, {
          'X-Aar-Ui-Launch': launchToken,
          ...(targetPort && { 'X-Aar-Ui-Port': targetPort }),
        })
      }
      signal.throwIfAborted()
      review.origin.current = document.activeElement
      review.setItem(item)
      return new Promise<ReviewResult>((resolve) => {
        resolveReview.current = resolve
      })
    } catch (e) {
      reviewing.current = false
      if (!signal.aborted && e instanceof Rejection && e.message === 'ui_launch_invalid')
        flushSync(restart)
      throw e
    }
  }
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
    const hostWrite = contract === 'Host.Status.Command' || contract === 'Host.Plugins.Command'
    const serializeWrite =
      hostWrite || (contract === 'Host.Management.Command' && params.operation === 'save')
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
      if (hostWrite && !signal.aborted) await host.refresh()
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
    throw new Error()
  }
  return (
    <>
      {children({ ticket, call, navigate, review: requestReview, fail: () => setFailed(true) })}
      {review.item && (
        <Installer
          host={host}
          state={review}
          done={(contributionId) =>
            finish({
              outcome: 'committed',
              pluginId: review.item?.manifest.pluginId,
              contributionId,
            })
          }
          locate={(pluginId) => finish({ outcome: 'locate', pluginId })}
          cancelled={() => finish({ outcome: 'cancelled' })}
        />
      )}
    </>
  )
}
