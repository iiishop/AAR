import { useEffect, useRef, useState } from 'react'
import { type Snapshot, type Bridge, type FileEntry, reject } from './api'
import { endpoints, live } from './graph'
export function useHost(bridge: Bridge) {
  const [view, setView] = useState<Snapshot>()
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const draft = useRef(bridge.panel?.draft)
  const generation = useRef(0)
  const pending = useRef(false)
  const queued = useRef(false)
  const writing = useRef(false)
  const prefix = bridge.context.target.slice(0, bridge.context.target.lastIndexOf('/') + 1)
  const command = prefix + 'pluginsCommand'
  const query = prefix + 'pluginsQuery'
  const graph = view?.graph
  const writable =
    !!graph &&
    live(graph, command) &&
    endpoints(graph).get(command)?.contract === 'Host.Plugins.Command' &&
    graph.bindings.some((l) => l.from.startsWith(graph.console.pluginId + '/') && l.to === command)
  async function run(path?: 'rescan') {
    if (writing.current) return
    const ticket = ++generation.current
    pending.current = true
    try {
      if (path) await call('rescan', new AbortController().signal, {}, true)
      const result = await bridge.ports.query<Snapshot>({
        contract: 'Host.Plugins.Query',
        operation: 'snapshot',
        targetPort: query,
      })
      if (ticket !== generation.current) return
      if (
        result.graph.subjectId !== bridge.context.subjectId ||
        (result.layout && result.layout.subjectId !== result.graph.subjectId)
      )
        throw Error()
      // Avoid rebuilding paths when a periodic snapshot is unchanged.
      setView((old) => (JSON.stringify(old) === JSON.stringify(result) ? old : result))
      setStale(false)
      return result
    } catch {
      if (ticket === generation.current) setStale(true)
    } finally {
      if (ticket === generation.current) {
        pending.current = false
        if (queued.current) {
          queued.current = false
          void run()
        }
      }
    }
  }
  useEffect(() => {
    void run()
    const refresh = () => {
      if (!document.hidden && !pending.current) void run()
    }
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'context-update' && !writing.current) {
        // Let an explicit post-commit readback finish before following the event.
        if (pending.current) queued.current = true
        else void run()
      }
    })
    const timer = setInterval(refresh, 5000)
    window.addEventListener('focus', refresh)
    return () => {
      generation.current++
      unsubscribe()
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [bridge])
  async function call<T>(
    path: 'rescan' | 'save-layout' | 'commit' | 'preflight',
    signal: AbortSignal,
    body: object,
    write = false,
  ): Promise<T> {
    signal.throwIfAborted()
    if (write) {
      if (writing.current || stale || !writable) throw Error()
      writing.current = true
      setBusy(true)
      if (path !== 'rescan') {
        generation.current++
        pending.current = false
      }
    }
    try {
      const { expectedRevision, expectedSubjectId, changeId, ...payload } = body as Record<
        string,
        unknown
      >
      const params = { expectedRevision, expectedSubjectId, changeId, payload }
      const result = write
        ? await bridge.ports.command<T>({
            ...params,
            contract: 'Host.Plugins.Command',
            targetPort: command,
            operation: path,
          })
        : await bridge.ports.query<T>({
            ...params,
            contract: 'Host.Plugins.Query',
            targetPort: query,
            operation: path,
          })
      signal.throwIfAborted()
      return result
    } catch (e) {
      if (!signal.aborted && e instanceof Error && e.message === 'revision_conflict')
        queueMicrotask(() => void run())
      return reject(e)
    } finally {
      if (write) {
        writing.current = false
        setBusy(false)
      }
    }
  }
  async function review(source: FileEntry[] | string) {
    if (!writable || stale || writing.current) throw Error()
    try {
      const result = await (typeof source === 'string'
        ? bridge.navigation.reviewPlugin(source)
        : bridge.plugins.stageReview(source, command))
      if (result.outcome !== 'cancelled') await run()
      return result
    } catch (e) {
      return reject(e)
    }
  }
  return { draft, view, busy, stale, run, call, review, bridge, writable }
}
export type Host = ReturnType<typeof useHost>
