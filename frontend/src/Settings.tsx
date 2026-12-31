import { AlertTriangle, Network, RefreshCw } from 'lucide-react'
import type { SettingsValues as Values } from './api'
import { same } from './settingsMerge'
import { useSettings, type EditorProps } from './useSettings'
import { PluginLaunch } from './pluginUi/Launch'
import { Frame } from './pluginUi/Frame'
const display = (value: Values[string]) =>
  typeof value === 'boolean' ? (value ? '是' : '否') : String(value ?? '未填写')

export function Settings(props: EditorProps) {
  return props.item.page?.ui ? (
    <PluginLaunch host={props.host} item={props.item}>
      {(launch) => <Editor {...props} launch={launch} />}
    </PluginLaunch>
  ) : (
    <Editor {...props} />
  )
}
function Editor(props: EditorProps) {
  const { item, host, graph, draft, inspect, launch } = props
  const {
    target,
    fields,
    read,
    write,
    remote,
    message,
    review,
    setReview,
    saving,
    values,
    conflicts,
    controls,
  } = useSettings(props)
  const { save, reload } = controls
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
            onClick={reload}
          >
            <RefreshCw />
          </button>
        </div>
      </div>
      {(!read || !write) && <aside>缺少{!read ? '读取' : '保存'}连接，请检查端口。</aside>}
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
        {read && remote && !host.stale && (
          <>
            {launch && (
              <Frame
                launch={launch}
                inspect={inspect}
                controls={controls}
                context={{
                  target,
                  kind: 'settings',
                  label: item.label,
                  pluginId: item.pluginId,
                  subjectId: graph.subjectId,
                  revision: graph.revision,
                  settings: {
                    fields,
                    values,
                    saved: remote.values,
                    settingsRevision: remote.settingsRevision,
                    conflicts: [...conflicts],
                    dirty: !!draft,
                    writable: write,
                    saving,
                    message,
                  },
                }}
              />
            )}
            {fields.map((f) => {
              if (launch && !conflicts.has(f.key)) return null
              const key = f.key,
                id = target + '/' + key
              const value = Object.hasOwn(values, key) ? values[key] : ''
              const disputed = conflicts.has(key)
              const changed = !same(f, value, remote.values[key])
              const expanded = disputed && review === key
              const description = expanded
                ? id + '-conflict'
                : disputed
                  ? id + '-marker'
                  : undefined
              const change = (v: string | boolean) => controls.change({ [key]: v })
              const choose = (mine: boolean) => controls.choose(key, mine ? 'mine' : 'remote')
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
                    {launch ? (
                      <output id={id}>{display(value)}</output>
                    ) : f.type === 'boolean' ? (
                      <select
                        id={id}
                        aria-invalid={disputed}
                        aria-describedby={description}
                        disabled={!write}
                        value={String(value)}
                        onChange={(e) =>
                          change(e.target.value === '' ? '' : e.target.value === 'true')
                        }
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
          </>
        )}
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
