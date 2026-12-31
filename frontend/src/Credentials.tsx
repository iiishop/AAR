import { useState } from 'react'
import { KeyRound, Plus, Trash2, TriangleAlert } from 'lucide-react'
import type { Config, Credential } from './api'

const fields = { key: '唯一键', provider: '提供方', referenceId: '引用 ID', label: '名称' }
const keys = Object.keys(fields) as (keyof Credential)[]
type Row = { id: string; value: Credential }
type Draft = { revision: number; rows: Row[] }

function toRows(config: Config) {
  return config.credentials.map((value, index) => ({ id: config.revision + '-' + index, value }))
}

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
  const [draft, setDraft] = useState<Draft>()
  const rows = draft?.rows ?? toRows(config)
  const conflict = draft && draft.revision !== config.revision
  const invalid =
    rows.some(({ value }) => keys.some((key) => !value[key].trim())) ||
    new Set(rows.map((row) => row.value.key)).size !== rows.length

  function edit(next: Row[]) {
    if (!draft) onDraftStart()
    setDraft({ revision: draft?.revision ?? config.revision, rows: next })
  }

  return (
    <section id="credentials" data-dirty={!!draft} data-route-dirty={!!draft}>
      <div className="line">
        <h2>
          <KeyRound />
          凭据引用
        </h2>
        <button
          disabled={locked || rows.length >= 256}
          onClick={() =>
            edit([
              ...rows,
              {
                id: crypto.randomUUID(),
                value: { key: '', provider: '', referenceId: '', label: '' },
              },
            ])
          }
        >
          <Plus />
          添加引用
        </button>
      </div>
      <p>只填写外部凭据的标识，请勿输入密钥或密码。保存会替换整份引用列表。</p>
      {conflict && (
        <aside role="alert">
          <strong>
            <TriangleAlert />
            草稿基于修订 {draft.revision}，当前服务端修订 {config.revision}
          </strong>
          {config.credentials.length === 0 ? (
            <p>服务端暂无引用。</p>
          ) : (
            <table>
              <thead>
                <tr>
                  {keys.map((key) => (
                    <th key={key}>{fields[key]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {config.credentials.map((item) => (
                  <tr key={item.key}>
                    {keys.map((key) => (
                      <td key={key}>{item[key]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="actions">
            <button disabled={locked} onClick={() => setDraft(undefined)}>
              使用服务端版本
            </button>
            <button disabled={locked} onClick={() => setDraft({ ...draft, revision: config.revision })}>
              保留草稿并更新基准
            </button>
          </div>
        </aside>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (draft && !invalid && !conflict && !locked)
            save(
              rows.map((row) => row.value),
              () => setDraft(undefined),
            )
        }}
      >
        {!rows.length && <p className="empty">{draft ? '保存后将清空全部引用。' : '暂无凭据引用'}</p>}
        {rows.map((row) => (
          <div className="row" key={row.id}>
            {keys.map((key) => (
              <label key={key}>
                {fields[key]}
                <input
                  required
                  disabled={locked}
                  maxLength={256}
                  value={row.value[key]}
                  onChange={(event) =>
                    edit(
                      rows.map((item) =>
                        item === row
                          ? { ...item, value: { ...item.value, [key]: event.target.value } }
                          : item,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <button
              disabled={locked}
              aria-label="移除引用"
              type="button"
              onClick={() => edit(rows.filter((item) => item !== row))}
            >
              <Trash2 />
            </button>
          </div>
        ))}
        <div className="actions">
          <button className="primary" disabled={locked || !draft || invalid || conflict}>
            保存配置
          </button>
          {draft && !conflict && (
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
