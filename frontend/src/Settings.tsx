import { Info } from './Info'
import { useEffect, useRef, useState } from 'react'
import { Rejection, type SettingsResult, type SettingsValues as Values } from './api'
import { edit, reason, type Graph, type Contribution } from './graph'
import type { Host } from './useHost'

type Snapshot = { values: Values; settingsRevision: number }
type Edit = Snapshot & { base: Values; revision: number }
function snapshot(result: SettingsResult) {
  const { settingsRevision, status, values } = result
  if (
    !Number.isSafeInteger(settingsRevision) ||
    settingsRevision < 0 ||
    !((status === 'ok' && values) || (status === 'no_data' && values === null))
  )
    return undefined
  return { values: values ?? {}, settingsRevision, status }
}
export type Draft = Edit & { pluginId: string; digest: string; schema: string }
const display = (value: Values[string]) =>
  typeof value === 'boolean' ? (value ? '是' : '否') : String(value ?? '—')
const equal = (a: Values, b: Values) => Object.keys({ ...a, ...b }).every((k) => a[k] === b[k])
export function Settings({
  item,
  host,
  graph,
  active,
  inspect,
  draft,
  setDraft,
}: {
  item: Contribution
  host: Host
  graph: Graph
  active: boolean
  inspect: () => void
  draft?: Edit
  setDraft: (value?: Edit) => void
}) {
  const target = item.id
  const fields = item.page!.fields
  const owner = target.slice(0, target.lastIndexOf('/') + 1)
  const connected = (port: string) =>
    graph.bindings.some(
      (l) => l.from === graph.console.pluginId + '/management/' + port && l.to.startsWith(owner),
    )
  const read = connected('query'),
    write = connected('command')
  const [remote, setRemote] = useState<Snapshot>()
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [retry, setRetry] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const pending = useRef(false)
  const conflict =
    draft &&
    remote &&
    (draft.revision !== graph.revision ||
      draft.settingsRevision !== remote.settingsRevision ||
      !equal(draft.base, remote.values))
  const values = draft?.values ?? remote?.values ?? {}
  async function query(signal: AbortSignal) {
    const result = await host.call<SettingsResult>('ports/query', signal, { target, operation: 'get' })
    const current = snapshot(result)
    if (!current) throw new Rejection(503, 'invalid_result')
    return current
  }
  useEffect(() => {
    setRemote(undefined)
    if (!read) {
      setDraft(undefined)
      setMessage('')
      return
    }
    if (!active || host.stale) return
    const c = (controller.current = new AbortController())
    setMessage('正在读取…')
    query(c.signal).then(
      (value) => {
        if (c.signal.aborted) return
        setRemote(value)
        setMessage(value.status === 'no_data' ? '还没有保存过设置' : '')
      },
      (err) => {
        if (!c.signal.aborted) {
          if (err instanceof Rejection && [403, 404].includes(err.status)) setDraft(undefined)
          setMessage('读取失败，' + reason(err.message))
        }
      },
    )
    return () => {
      c.abort()
      pending.current = false
      setSaving(false)
    }
  }, [active, read, graph.revision, retry, host.stale])
  async function save() {
    if (!draft || !remote || pending.current || conflict || host.stale || host.busy || !write) return
    const payload: Values = Object.create(null)
    for (const f of fields) {
      const value = Object.hasOwn(values, f.key) ? values[f.key] : ''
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
    pending.current = true
    setSaving(true)
    setMessage('正在保存…')
    const signal = controller.current!.signal
    let committed = false
    try {
      const result = await host.call<{ status: string; settingsRevision: number }>(
        'ports/command',
        signal,
        {
          ...edit(graph),
          target,
          operation: 'save',
          payload,
          expectedSettingsRevision: draft.settingsRevision,
        },
        true,
      )
      if (result.status !== 'saved') throw Error()
      committed = true
      const current = await query(signal)
      setRemote(current)
      if (current.settingsRevision === result.settingsRevision && equal(payload, current.values)) {
        setDraft(undefined)
        setMessage('已保存 · 已回读')
      } else setMessage('已提交，回读时设置已变化')
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof Rejection && [403, 404].includes(error.status)) {
        setDraft(undefined)
        setRemote(undefined)
      }
      if (error instanceof Rejection && error.status === 409) {
        const latest = error.current
        if (
          error.message === 'settings_conflict' &&
          latest &&
          'settingsRevision' in latest &&
          latest.revision === graph.revision
        ) {
          const current = snapshot(latest)
          if (current) {
            setRemote(current)
            setMessage('')
            return
          }
        }
        setRetry((x) => x + 1)
      }
      setMessage(
        committed
          ? '已提交，暂时无法核对'
          : error instanceof Rejection
            ? reason(error.message)
            : '结果待核对',
      )
    } finally {
      if (!signal.aborted) {
        pending.current = false
        setSaving(false)
      }
    }
  }
  if (!active) return null
  return (
    <main className="wrap form">
      <div className="heading line">
        <h1>{item.label}</h1>
        <button onClick={inspect}>查看连接</button>
      </div>
      <section>
        <Info title="页面端口">
          <code>{target}</code>
        </Info>
        {(!read || !write) && (
          <aside>
            同一部件缺少 {!read && 'Query '} {!write && 'Command '}连接，请检查端口。
          </aside>
        )}
        <p className={message.includes('已回读') ? 'ok' : ''} role="status">
          {[message, draft && '有未保存的草稿'].filter(Boolean).join(' · ')}
        </p>
        {!host.stale && conflict && (
          <aside role="alert">
            装配或设置已变化，请逐项核对
            <table>
              <thead>
                <tr>
                  <th>字段</th>
                  <th>我的草稿</th>
                  <th>宿主当前</th>
                </tr>
              </thead>
              <tbody>
                {fields.map((f) => (
                  <tr key={f.key}>
                    <td>{f.label}</td>
                    <td>{display(values[f.key])}</td>
                    <td>{display(remote.values[f.key])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="actions">
              <button onClick={() => setDraft(undefined)}>使用宿主值</button>
              <button
                onClick={() => {
                  // Only carry local edits forward. Untouched fields belong to the newer snapshot.
                  const changes = Object.entries(draft.values).filter(
                    ([key, value]) => String(value) !== String(draft.base[key] ?? ''),
                  )
                  setDraft({
                    settingsRevision: remote.settingsRevision,
                    values: { ...remote.values, ...Object.fromEntries(changes) },
                    base: remote.values,
                    revision: graph.revision,
                  })
                  setMessage('')
                }}
              >
                保留我的草稿
              </button>
            </div>
          </aside>
        )}
        {read && (remote || draft) && (
          <form
            onKeyDown={(e) => {
              if (
                (e.ctrlKey || e.metaKey) &&
                e.key.toLowerCase() === 's' &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault()
                if (!e.repeat) void save()
              }
            }}
            onSubmit={(e) => {
              e.preventDefault()
              void save()
            }}
          >
            {remote &&
              !host.stale &&
              fields.map((f) => {
                const value = Object.hasOwn(values, f.key) ? values[f.key] : ''
                const id = target + '/' + f.key
                const change = (v: string | boolean) => {
                  if (pending.current) return
                  setDraft({
                    base: draft?.base ?? remote.values,
                    settingsRevision: draft?.settingsRevision ?? remote.settingsRevision,
                    revision: draft?.revision ?? graph.revision,
                    values: { ...values, [f.key]: v },
                  })
                }
                return (
                  <label key={f.key}>
                    {f.label}
                    {f.required === false ? '（选填）' : ''}
                    {f.type === 'boolean' ? (
                      <select
                        id={id}
                        disabled={!write}
                        aria-disabled={saving}
                        value={String(value)}
                        onChange={(e) => change(e.target.value === '' ? '' : e.target.value === 'true')}
                      >
                        <option disabled={saving} value="">
                          请选择
                        </option>
                        <option disabled={saving} value="true">
                          是
                        </option>
                        <option disabled={saving} value="false">
                          否
                        </option>
                      </select>
                    ) : (
                      <input
                        id={id}
                        disabled={!write}
                        readOnly={saving}
                        maxLength={f.type === 'text' ? (f.maxLength ?? 256) : undefined}
                        value={String(value)}
                        onChange={(e) => change(e.target.value)}
                      />
                    )}
                  </label>
                )
              })}
            <div className="actions">
              <button
                className="primary"
                aria-keyshortcuts="Control+s Meta+s"
                disabled={!write || !draft || !remote || saving || host.busy || host.stale || !!conflict}
              >
                {saving ? '正在保存' : '保存设置'}
              </button>
            </div>
          </form>
        )}
        <button disabled={!read || saving || host.stale} onClick={() => setRetry((x) => x + 1)}>
          重新读取
        </button>
      </section>
    </main>
  )
}
