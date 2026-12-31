import { useLayoutEffect, useEffect, useRef, useState } from 'react'
import { RotateCcw, Save } from 'lucide-react'
import { edit, type Graph, type Layout, type Point, nodeId } from './graph'
import type { Host } from './useHost'
import { Rejection } from './api'

export function positions(graph: Graph, saved: Layout['nodes']) {
  const nodes = Object.assign(Object.create(null) as Record<string, Point>, saved)
  const consoleId = graph.console.pluginId
  nodes[consoleId] ??= { x: 496, y: 32 }
  // Reserve saved positions first, including absent packages. A rescan can
  // insert a package anywhere in directory order.
  const heights = new Map(
    graph.packages.map((p) => [
      nodeId(p),
      124 + p.manifest.parts.reduce((n, x) => n + 32 + 52 * x.ports.length, 0),
    ]),
  )
  heights.set(
    consoleId,
    124 + graph.console.parts.reduce((n, x) => n + 32 + 52 * x.ports.length, 0),
  )
  const columns = [0, 496].map((x) => ({ x, y: 0 }))
  function reserve(id: string, { x, y }: Point) {
    for (const col of columns)
      if (Math.abs(col.x - x) < 384) col.y = Math.max(col.y, y + (heights.get(id) ?? 220))
  }
  for (const [id, point] of Object.entries(nodes)) reserve(id, point)
  for (const id of heights.keys()) {
    if (Object.hasOwn(nodes, id)) continue
    const col = columns[0].y <= columns[1].y ? columns[0] : columns[1]
    nodes[id] = { ...col }
    reserve(id, nodes[id])
  }
  return nodes
}
export function useLayout(host: Host) {
  const remote = host.view!.layout
  const [initial] = useState(() =>
    host.draft?.current
      ? (JSON.parse(host.draft.current) as { base: Layout; draft: Layout })
      : undefined,
  )
  const [base, setBase] = useState<Layout | null>(initial?.base ?? remote)
  const [draft, setDraft] = useState<Layout | undefined>(initial?.draft)
  useLayoutEffect(() => {
    if (host.draft) {
      host.draft.current = draft ? JSON.stringify({ base, draft }) : undefined
      host.bridge.panel.setDirty(!!draft, host.draft.current)
    }
  }, [base, draft])
  const [undo, setUndo] = useState<Layout>()
  const [latest, setLatest] = useState<Layout>()
  const [message, setMessage] = useState(() =>
    host.bridge?.context.draftDiscarded && remote && !initial
      ? remote.revision === 0
        ? '· 已恢复初始布局'
        : '· 已恢复上次保存的版本'
      : '',
  )
  const [saving, setSaving] = useState(false)
  const [reset, setReset] = useState(0)
  const locked = useRef(false)

  const current = draft ?? base
  const saved = latest && latest.revision > (remote?.revision ?? -1) ? latest : remote
  const conflict = !!draft && saved && base && base.revision < saved.revision
  useEffect(() => {
    if (!draft && remote && (!base || remote.revision > base.revision)) {
      setBase(remote)
      setUndo(undefined)
      setReset((x) => x + 1)
    }
  }, [remote, draft])
  function update(changes: Partial<Layout>) {
    if (host.writable === false || !remote || !base || locked.current || conflict) return
    setUndo(undefined)
    setDraft((prior) => ({ ...(prior ?? base), ...changes }))
    setMessage('')
  }
  async function save() {
    if (!base || !draft || locked.current || conflict) return
    locked.current = true
    setSaving(true)
    try {
      const result = await host.call<Layout>(
        'save-layout',
        new AbortController().signal,
        { ...edit(base), nodes: draft.nodes, viewport: draft.viewport },
        true,
      )
      setBase(result)
      setDraft(undefined)
      setUndo(undefined)
      setLatest(result)
      setMessage('已保存')
    } catch (e) {
      if (
        e instanceof Rejection &&
        e.message === 'revision_conflict' &&
        e.current &&
        'nodes' in e.current
      )
        setLatest(e.current)
      setMessage('未保存，请核对后重试')
    } finally {
      locked.current = false
      setSaving(false)
    }
  }
  const controls = (
    <div className="actions" data-dirty={!!draft}>
      <small role="status">
        布局 {base && remote ? 'r' + base.revision : '不可用'}{' '}
        {saving ? '正在保存' : message || (draft ? '· 未保存' : '')}
      </small>
      {undo && (
        <button
          disabled={saving}
          onClick={() => {
            setDraft({ ...undo, revision: base!.revision })
            setUndo(undefined)
            setReset((x) => x + 1)
            setMessage('')
          }}
        >
          撤回还原
        </button>
      )}
      <button
        disabled={!draft || saving || !!conflict}
        onClick={() => {
          setUndo(draft)
          setDraft(undefined)
          setReset((x) => x + 1)
          setMessage('')
        }}
      >
        <RotateCcw />
        还原布局
      </button>
      <button
        disabled={!!conflict || host.busy || host.stale || !remote || !draft || saving}
        onClick={save}
      >
        <Save />
        保存布局
      </button>
      {conflict && (
        <Merge
          key={saved.revision}
          base={base}
          draft={draft}
          remote={saved}
          finish={(merged) => {
            setUndo(undefined)
            setBase(saved)
            setDraft(merged)
            setReset((x) => x + 1)
            setMessage('')
          }}
        />
      )}
    </div>
  )
  return { current, update, reset, dirty: !!draft, controls, saving: saving || !!conflict }
}
export type LayoutState = ReturnType<typeof useLayout>
function Merge({
  base,
  draft,
  remote,
  finish,
}: {
  base: Layout
  draft: Layout
  remote: Layout
  finish: (value?: Layout) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [local, setLocal] = useState<string[]>([])
  const get = (layout: Layout, k: string): Point => (k ? layout.nodes[k] : layout.viewport)
  return (
    <>
      <button className="why" onClick={() => ref.current?.showModal()}>
        布局冲突 · 核对
      </button>
      <dialog ref={ref}>
        <h2>
          本页基于 r{base.revision} · 宿主 r{remote.revision}
        </h2>
        <p>默认采用宿主布局。勾选要带回的本地更改，合并后请手动保存。</p>
        <table>
          <thead>
            <tr>
              <th>保留本地</th>
              <th>基准</th>
              <th>本地</th>
              <th>宿主</th>
            </tr>
          </thead>
          <tbody>
            {[
              ...new Set([
                '',
                ...Object.keys(base.nodes),
                ...Object.keys(remote.nodes),
                ...Object.keys(draft.nodes),
              ]),
            ].map((k) => {
              const points = [base, draft, remote].map((l) => get(l, k))
              const values = points.map((point) => JSON.stringify(point))
              if (values[1] === values[2]) return null
              return (
                <tr key={k}>
                  <td>
                    <label>
                      <input
                        type="checkbox"
                        disabled={values[0] === values[1]}
                        onChange={(e) =>
                          setLocal(e.target.checked ? [...local, k] : local.filter((x) => x !== k))
                        }
                      />
                      {k || '视口'}
                    </label>
                  </td>
                  {points.map((point, i) => (
                    <td key={i} title={values[i]}>
                      {point ? (
                        <>
                          {Number(point.x.toFixed(2))}, {Number(point.y.toFixed(2))}{' '}
                          {'zoom' in point && <div>{Math.round(Number(point.zoom) * 100)}%</div>}
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                  ))}
                </tr>
              )
            })}
          </tbody>
        </table>
        <footer className="actions">
          <button onClick={() => finish()}>采用宿主布局</button>
          <button
            className="primary"
            onClick={() =>
              finish({
                ...remote,
                nodes: {
                  ...remote.nodes,
                  ...Object.fromEntries(local.filter(Boolean).map((k) => [k, draft.nodes[k]])),
                },
                viewport: local.includes('') ? draft.viewport : remote.viewport,
              })
            }
          >
            合并到本地
          </button>
        </footer>
      </dialog>
    </>
  )
}
