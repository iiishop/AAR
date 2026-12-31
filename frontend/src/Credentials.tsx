import { useRef, useState } from 'react'
import { KeyRound, Plus, Trash2 } from 'lucide-react'
import type { Config, Credential } from './api'
import {
  fields,
  keys,
  compare,
  resolve,
  same,
  type Draft,
  type Change,
} from '../../backend/plugins/official/manager/status/ui/merge.mjs'

export function Credentials({
  config,
  locked,
  onDraftStart,
  save,
}: {
  config: Config
  locked: boolean
  onDraftStart: () => void
  save: (credentials: Credential[], accepted: () => void) => void
}) {
  const [draft, setDraft] = useState<Draft & { ids: string[] }>()
  const [open, setOpen] = useState<{ revision: number; change: Change }>()
  const trigger = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  // A peer may already have published exactly this draft.
  if (draft && draft.base !== config.revision && same(draft.rows, config.credentials)) {
    setDraft(undefined)
    setOpen(undefined)
  }
  const rows = draft?.rows ?? config.credentials
  const ids = draft?.ids ?? rows.map((_, i) => String(i))
  const changes =
    draft && draft.base !== config.revision ? compare(draft.original, rows, config.credentials) : []
  const active =
    open?.revision === config.revision &&
    changes.find((c) => c.key === open.change.key && c.index === open.change.index)
  const invalid =
    rows.some((row) => keys.some((key) => !row[key].trim())) ||
    new Set(rows.map((row) => row.key)).size !== rows.length

  function edit(next: Credential[], nextIds = ids) {
    setOpen(undefined)
    if (same(next, config.credentials)) return setDraft(undefined)
    if (!draft) onDraftStart()
    setDraft({
      base: draft?.base ?? config.revision,
      original: draft?.original ?? config.credentials,
      rows: next,
      ids: nextIds,
    })
  }
  function close() {
    setOpen(undefined)
    trigger.current?.focus()
  }
  function marker(index?: number, key?: keyof Credential) {
    const change = changes.find((c) => c.index === index && c.key === key)
    if (!change) return
    return (
      <button
        type="button"
        className="change"
        disabled={locked}
        aria-expanded={active === change}
        onClick={(e) => {
          trigger.current = e.currentTarget
          setOpen(active === change ? undefined : { revision: config.revision, change })
        }}
      >
        {change.title}
      </button>
    )
  }
  function review(index?: number) {
    if (!draft || !active || active.index !== index) return
    const change = active,
      current = draft
    function choose(keep: boolean) {
      const next = resolve(current, config, change, keep)
      setDraft(next && { ...next, ids })
      setOpen(undefined)
      heading.current?.focus()
    }
    return (
      <div
        className="comparison"
        role="group"
        aria-label={change.key ? fields[change.key] + '差异' : '凭据差异'}
      >
        {change.key ? (
          <div className="line">
            <b>{fields[change.key]}</b>
            本地 <b>{rows[index!][change.key] || '（空）'}</b> 服务端{' '}
            <b>{config.credentials[index!][change.key]}</b>
          </div>
        ) : same(draft.original, config.credentials) ? (
          <span>
            修订 {draft.base} → {config.revision} · 凭据引用未变
          </span>
        ) : (
          <div className="remote">
            服务端引用
            {config.credentials.length
              ? config.credentials.map((row) => (
                  <div className="line" key={row.key}>
                    {keys.map((k) => (
                      <span key={k}>
                        {fields[k]} <b>{row[k]}</b>
                      </span>
                    ))}
                  </div>
                ))
              : '为空'}
          </div>
        )}
        <div className="line">
          <button type="button" disabled={locked} onClick={() => choose(true)}>
            {change.key ? '保留本地' : '保留草稿并更新基准'}
          </button>
          <button type="button" disabled={locked} onClick={() => choose(false)}>
            使用服务端版本
          </button>
          <button type="button" onClick={close}>
            取消
          </button>
        </div>
      </div>
    )
  }
  return (
    <section
      id="credentials"
      data-dirty={!!draft}
      data-route-dirty={!!draft}
      onKeyDown={(e) => {
        if (active && e.key === 'Escape' && !e.nativeEvent.isComposing) close()
      }}
    >
      <div className="line">
        <div className="line">
          <h2 ref={heading} tabIndex={-1}>
            <KeyRound />
            凭据引用
          </h2>
          {draft && !changes.length && <small>未保存</small>}
          {marker()}
        </div>
        <button
          disabled={locked || rows.length >= 256}
          onClick={() =>
            edit(
              [...rows, { key: '', provider: '', referenceId: '', label: '' }],
              [...ids, crypto.randomUUID()],
            )
          }
        >
          <Plus />
          添加引用
        </button>
      </div>
      {review()}
      <p>只填写外部凭据的标识，请勿输入密钥或密码。保存会替换整份引用列表。</p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (draft && !invalid && !changes.length && !locked) save(rows, () => setDraft(undefined))
        }}
      >
        {!rows.length && <p className="empty">{draft ? '保存后将清空全部引用。' : '暂无凭据引用'}</p>}
        {rows.map((row, i) => (
          <div className="row" key={ids[i]}>
            {keys.map((key) => (
              <div key={key}>
                <div className="fieldTitle">
                  <label htmlFor={'credential-' + ids[i] + key}>{fields[key]}</label>
                  {marker(i, key)}
                </div>
                <input
                  id={'credential-' + ids[i] + key}
                  required
                  disabled={locked}
                  autoComplete="off"
                  maxLength={256}
                  value={row[key]}
                  onChange={(e) =>
                    edit(rows.map((item, j) => (j === i ? { ...item, [key]: e.target.value } : item)))
                  }
                />
              </div>
            ))}
            <button
              disabled={locked}
              aria-label="移除引用"
              type="button"
              onClick={() =>
                edit(
                  rows.filter((_, j) => i !== j),
                  ids.filter((_, j) => i !== j),
                )
              }
            >
              <Trash2 />
            </button>
            {review(i)}
          </div>
        ))}
        <div className="actions">
          <button className="primary" disabled={locked || !draft || invalid || !!changes.length}>
            保存配置
          </button>
          {draft && !changes.length && (
            <button type="button" disabled={locked} onClick={() => setDraft(undefined)}>
              放弃草稿
            </button>
          )}
          {invalid && <small>请填写全部字段，唯一键不能重复。</small>}
        </div>
      </form>
    </section>
  )
}
