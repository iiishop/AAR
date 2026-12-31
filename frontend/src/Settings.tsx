import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Network, RefreshCw } from 'lucide-react'
import { Rejection, type SettingsResult, type SettingsValues as Values } from './api'
import { edit, reason, live, type Graph, type Contribution } from './graph'
import { reconcile, same, type Snapshot, type Edit } from './settingsMerge'
import type { Host } from './useHost'

function snapshot(result: SettingsResult, item: Contribution) {
  const { settingsRevision, status, values } = result
  if (
    (result.page && JSON.stringify(result.page) !== JSON.stringify(item.page)) ||
    !Number.isSafeInteger(settingsRevision) ||
    settingsRevision < 0 ||
    !((status === 'ok' && values) || (status === 'no_data' && values === null))
  )
    throw new Rejection(503, 'invalid_result')
  return { values: values ?? {}, settingsRevision, status }
}
export type Draft = Edit & { pluginId: string; digest: string; schema: string }
const display = (value: Values[string]) =>
  typeof value === 'boolean' ? (value ? '是' : '否') : String(value ?? '未填写')

export function pagePackage(graph: Graph, id: string, pluginId: string) {
  if (
    !live(graph, id) ||
    !graph.bindings.some(
      (l) => l.from === id && l.to === graph.console.pluginId + '/management/settings',
    )
  )
    return
  return graph.packages.find((p) => !p.conflict && p.manifest.pluginId === pluginId)
}

export function connected(graph: Graph, target: string, port: 'query' | 'command') {
  const owner = target.slice(0, target.lastIndexOf('/') + 1)
  return graph.bindings.some(
    (l) => l.from === graph.console.pluginId + '/management/' + port && l.to.startsWith(owner),
  )
}

export function Settings({
  item,
  host,
  graph,
  inspect,
  draft,
  setDraft,
}: {
  item: Contribution
  host: Host
  graph: Graph
  inspect: () => void
  draft?: Edit
  setDraft: (value?: Edit) => void
}) {
  const target = item.id,
    fields = item.page!.fields
  const read = connected(graph, target, 'query'),
    write = connected(graph, target, 'command')
  const [remote, setRemote] = useState<Snapshot>()
  const [message, setMessage] = useState('')
  const [review, setReview] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [retry, setRetry] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const pending = useRef(false)
  const latest = useRef(draft)
  const values = draft?.values ?? remote?.values ?? {}
  const conflicts = draft?.unresolved ?? new Set<string>()

  function update(next?: Edit) {
    latest.current = next
    setDraft(next)
  }
  function apply(current: Snapshot, local = latest.current) {
    setReview(undefined)
    const next = local && reconcile(fields, local, current).edit
    setRemote(current)
    update(next)
    return next
  }
  async function query(signal: AbortSignal) {
    return snapshot(
      await host.call<SettingsResult>('ports/query', signal, { target, operation: 'get' }),
      item,
    )
  }
  function fail(error: unknown) {
    if (error instanceof Rejection && [403, 404].includes(error.status)) {
      update()
      setRemote(undefined)
    }
    setMessage(error instanceof Rejection ? reason(error.message) : '结果待核对，请重新读取')
  }
  useEffect(() => {
    if (!read) {
      update()
      setRemote(undefined)
      return
    }
    if (host.stale) return
    const c = (controller.current = new AbortController())
    setRemote(undefined)
    setMessage('正在读取…')
    query(c.signal).then(
      (current) => {
        if (c.signal.aborted) return
        const next = apply(current)
        setMessage(!next && current.status === 'no_data' ? '还没有保存过设置' : '')
      },
      (err) => {
        if (!c.signal.aborted) fail(err)
      },
    )
    return () => {
      c.abort()
      pending.current = false
      setSaving(false)
    }
  }, [read, retry, host.stale])

  function validate(input: Values) {
    const payload: Values = Object.create(null)
    for (const f of fields) {
      const value = Object.hasOwn(input, f.key) ? input[f.key] : ''
      if (value === '' && f.required === false) continue
      if (
        value === '' ||
        (f.type === 'integer' &&
          (!/^-?\d+$/.test(String(value)) || +value < -2147483648 || +value > 2147483647))
      ) {
        setMessage(f.label + (f.type === 'integer' ? ' 请输入 32 位整数' : ' 为必填项'))
        document.getElementById(target + '/' + f.key)?.focus()
        return
      }
      payload[f.key] = f.type === 'integer' ? Number(value) : value
    }
    return payload
  }
  async function revalidate(signal: AbortSignal) {
    const verified = await host.refresh(true)
    const g = verified?.graph
    const contribution = verified?.ports?.contributions.find((c) => c.id === target)
    if (
      signal.aborted ||
      !g ||
      g.subjectId !== graph.subjectId ||
      verified.status.config?.safeMode ||
      !contribution ||
      contribution.pluginId !== item.pluginId ||
      contribution.contract !== item.contract ||
      JSON.stringify(contribution.page) !== JSON.stringify(item.page) ||
      !connected(g, target, 'query') ||
      !connected(g, target, 'command')
    )
      return
    const pkg = pagePackage(g, target, item.pluginId)
    if (pkg && pkg.digest === pagePackage(graph, target, item.pluginId)?.digest) return g
  }

  async function save() {
    if (conflicts.size) {
      document.getElementById(target + '/' + [...conflicts][0] + '-marker')?.focus()
      return
    }
    if (!draft || !remote || pending.current || host.stale || host.busy || !write) return
    const signal = controller.current!.signal
    const initial = draft
    const normalized = reconcile(fields, draft, remote).edit
    if (!normalized) {
      update()
      setMessage('已与宿主同步')
      return
    }
    let proposal = normalized,
      assembly = graph
    pending.current = true
    setSaving(true)
    setMessage('正在保存…')
    try {
      const maxRetries = 2
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const payload = validate(proposal.values)
        if (!payload) return
        let receipt: { status: string; settingsRevision: number }
        try {
          receipt = await host.call(
            'ports/command',
            signal,
            {
              ...edit(assembly),
              target,
              operation: 'save',
              payload,
              expectedSettingsRevision: proposal.settingsRevision,
            },
            true,
          )
        } catch (error) {
          if (signal.aborted) return
          // Only these explicit rejections prove the previous command did not run.
          if (
            !(error instanceof Rejection) ||
            error.status !== 409 ||
            !['revision_conflict', 'settings_conflict'].includes(error.message)
          )
            throw error
          const g = await revalidate(signal)
          if (signal.aborted) return
          if (!g) {
            setMessage('连接已变化，请重新读取')
            return
          }
          const data = error.current
          const current =
            error.message === 'settings_conflict' &&
            data &&
            'settingsRevision' in data &&
            data.revision === g.revision &&
            data.settingsRevision > proposal.settingsRevision
              ? snapshot(data, item)
              : await query(signal)
          if (signal.aborted) return
          const merged = reconcile(fields, proposal, current)
          if (
            !merged.edit ||
            merged.conflicts.size ||
            attempt === maxRetries ||
            latest.current?.values !== initial.values
          ) {
            const next = apply(current)
            setMessage(!next ? '已与宿主同步' : merged.conflicts.size ? '' : '设置已更新，请再保存')
            return
          }
          proposal = merged.edit
          assembly = g
          continue
        }
        if (receipt.status !== 'saved') throw new Error()
        const current = await query(signal)
        if (signal.aborted) return
        if (
          current.settingsRevision === receipt.settingsRevision &&
          !fields.every((f) => payload[f.key] === current.values[f.key])
        ) {
          apply(current)
          setMessage('回读值与提交不同，请检查')
          return
        }
        // Rebase only keystrokes made after this save started, never resend them.
        const local = latest.current
        const next = apply(current, local && { ...local, base: initial.values })
        setMessage(
          next
            ? ''
            : current.settingsRevision === receipt.settingsRevision
              ? '已保存 · 已回读'
              : '已读取更新的设置',
        )
        return
      }
    } catch (error) {
      if (!signal.aborted) {
        if (!(error instanceof Rejection) || error.status >= 500) {
          // A missing acknowledgement never authorizes another command.
          setRemote(undefined)
          setRetry((x) => x + 1)
        }
        fail(error)
      }
    } finally {
      if (!signal.aborted) {
        pending.current = false
        setSaving(false)
      }
    }
  }
  return (
    <section className="settingsEditor">
      <div className="line">
        <h2>{item.label}</h2>
        <div className="actions">
          <button className="plain" onClick={inspect}>
            <Network />
            查看连接
          </button>
          <button
            className="plain"
            aria-label="重新读取"
            title="重新读取"
            disabled={!read || saving || host.stale}
            onClick={() => setRetry((x) => x + 1)}
          >
            <RefreshCw />
          </button>
        </div>
      </div>
      {(!read || !write) && <aside>缺少{!read ? '读取' : '保存'}连接，请检查端口。</aside>}
      <form
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (!e.repeat) void save()
          }
        }}
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        {read &&
          remote &&
          !host.stale &&
          fields.map((f) => {
            const key = f.key,
              id = target + '/' + key
            const value = Object.hasOwn(values, key) ? values[key] : ''
            const disputed = conflicts.has(key)
            const changed = !same(f, value, remote.values[key])
            const expanded = disputed && review === key
            const description = expanded ? id + '-conflict' : disputed ? id + '-marker' : undefined
            const change = (v: string | boolean) => {
              setMessage('')
              const next = { ...values, [key]: v }
              const matchesRemote = same(f, v, remote.values[key])
              if (matchesRemote && review === key) setReview(undefined)
              if (
                !pending.current &&
                fields.every((field) => same(field, next[field.key], remote.values[field.key]))
              ) {
                update()
                return
              }
              const unresolved = new Set(conflicts)
              if (matchesRemote) unresolved.delete(key)
              update({
                base: remote.values,
                unresolved,
                settingsRevision: remote.settingsRevision,
                values: next,
              })
            }
            const choose = (mine: boolean) => {
              if (!draft) return
              const unresolved = new Set(conflicts)
              unresolved.delete(key)
              apply(remote, {
                ...draft,
                unresolved,
                values: mine ? values : { ...values, [key]: remote.values[key] ?? '' },
              })
              setMessage('')
              document.getElementById(id)?.focus()
            }
            return (
              <div
                className="settingField"
                key={key}
                onKeyDown={(e) => {
                  if (expanded && e.key === 'Escape') {
                    setReview(undefined)
                    document.getElementById(id + '-marker')?.focus()
                  }
                }}
              >
                <div className="fieldName">
                  <label htmlFor={id}>
                    {f.label}
                    {f.required === false ? '（选填）' : ''}
                  </label>
                  {disputed ? (
                    <button
                      type="button"
                      className="conflictMarker"
                      id={id + '-marker'}
                      aria-label={f.label + '的冲突'}
                      aria-expanded={expanded}
                      aria-controls={expanded ? id + '-conflict' : undefined}
                      onClick={() => setReview(expanded ? undefined : key)}
                    >
                      <AlertTriangle aria-hidden="true" />
                    </button>
                  ) : changed ? (
                    <span className="editDot" role="img" aria-label="已修改" />
                  ) : null}
                </div>
                <div>
                  {f.type === 'boolean' ? (
                    <select
                      id={id}
                      aria-invalid={disputed}
                      aria-describedby={description}
                      disabled={!write}
                      value={String(value)}
                      onChange={(e) => change(e.target.value === '' ? '' : e.target.value === 'true')}
                    >
                      <option value="">请选择</option>
                      <option value="true">是</option>
                      <option value="false">否</option>
                    </select>
                  ) : (
                    <input
                      id={id}
                      aria-invalid={disputed}
                      aria-describedby={description}
                      disabled={!write}
                      maxLength={f.type === 'text' ? (f.maxLength ?? 256) : undefined}
                      value={String(value)}
                      onChange={(e) => change(e.target.value)}
                    />
                  )}
                  {expanded && (
                    <div className="fieldChoice" id={id + '-conflict'}>
                      <span>
                        另一窗口 <b>{display(remote.values[key])}</b>
                      </span>
                      <div className="actions">
                        <button type="button" onClick={() => choose(false)}>
                          采用另一值
                        </button>
                        <button type="button" onClick={() => choose(true)}>
                          保留我的值
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        <div className="line settingSave">
          <span role="status" className={!draft ? 'idle' : ''}>
            {conflicts.size > 0 && (
              <span className="srOnly">
                待处理冲突：
                {fields
                  .filter((f) => conflicts.has(f.key))
                  .map((f) => f.label)
                  .join('、')}
              </span>
            )}
            {message || (draft ? '未保存' : '')}
          </span>
          <button
            className="primary"
            aria-keyshortcuts="Control+s Meta+s"
            disabled={
              !write || !draft || !remote || saving || host.busy || host.stale || !!conflicts.size
            }
          >
            {saving ? '正在保存' : '保存设置'}
          </button>
        </div>
      </form>
    </section>
  )
}
