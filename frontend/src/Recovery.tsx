import { useRef, useState } from 'react'
import { disconnected, Reconnect } from './PanelConnections'
import { Info } from './Info'
import {
  CircleCheck,
  CirclePause,
  FolderSearch,
  Info as InfoIcon,
  PanelsTopLeft,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  TriangleAlert,
  Unplug,
  Waypoints,
} from 'lucide-react'

import { Credentials } from './Credentials'

import type { Ports } from './api'

import { type Host } from './useHost'
import { reason, setting } from './graph'
import { Installer, ImportButtons, useImport } from './Install'

const help: Record<string, string> = {
  distribution_invalid: '发行配置无效，未自动信任预装包。请检查配置文件和路径后重启。',
  plugins_missing: '插件目录不存在。创建目录后可重新扫描，空宿主可正常运行。',
  plugins_empty: '暂无已连接的页面。',
  scan_failed: '扫描失败，请检查插件目录后重新扫描。',
  storage_readonly: '存储只读。请恢复数据库文件和父目录的写权限，然后重启宿主。',
  storage_corrupt: '数据库已损坏。可从外部备份恢复并重启，或备份损坏库后重建。',
  storage_unavailable: '存储不可用。请检查路径和权限，或从外部备份恢复后重启。',
  config_corrupt: '配置已损坏。请恢复上次可用配置，若无有效快照，请从外部备份恢复后重启。',
  config_unavailable: '配置不可用。请检查存储或从外部备份恢复后重启。',
}

export function Recovery({
  settingsDirty,
  host,
  open,
  title,
  hasDraft,
  onDraftStart,
}: {
  settingsDirty: boolean
  host: Host
  open: (id: string) => void
  title: string
  hasDraft: (id: string) => boolean
  onDraftStart: () => void
}) {
  const { view, busy, stale, message, backup, run, publish } = host
  const state = useImport(host)
  const graph = view?.graph
  const status = view?.status
  const config = status?.config
  const locked = busy || stale
  const can = (action: string) => !locked && status?.recoveryActions.includes(action)
  return (
    <>
      <main className="wrap" id="host">
        <div className="line heading">
          <h1>{title}</h1>
          <div className="actions">
            <button disabled={busy} onClick={() => run()}>
              <RefreshCw />
              刷新状态
            </button>
            <button
              className="primary"
              disabled={!can('rescan')}
              onClick={() => run('host/rescan', {})}
            >
              <ScanSearch />
              重新扫描
            </button>
          </div>
        </div>
        <div className="notice" role="status">
          {busy ? '正在同步宿主状态…' : message}
        </div>
        {backup && (
          <p>
            损坏库已备份至 <code>{backup}</code>
          </p>
        )}
        {view && status && (
          <>
            <div className="split" id="panels">
              <section>
                <h2>
                  <PanelsTopLeft />
                  面板恢复
                </h2>
                {!view.panels ? (
                  <p>面板状态待核对，请刷新状态。</p>
                ) : !view.panels.length ? (
                  <>
                    <div className="empty">
                      <Unplug />
                      未发现面板
                    </div>
                    {graph && <ImportButtons state={state} host={host} />}
                  </>
                ) : (
                  [...view.panels]
                    .sort((a, b) => Number(a.active) - Number(b.active))
                    .map((panel) => {
                      const pkg = graph?.packages.find(
                        (p) => p.manifest.pluginId === panel.pluginId,
                      )
                      const links = graph && pkg ? disconnected(graph, pkg, panel.panelId) : []
                      const needsLink = links.some(({ to }) =>
                        graph?.gaps.some((g) => g.port === to),
                      )
                      const readMissing = links.some(
                        ({ port, to }) =>
                          port.contract === 'Host.Plugins.Query' &&
                          graph?.gaps.some((g) => g.port === to),
                      )
                      const manageMissing = links.some(
                        ({ port, to }) =>
                          port.contract === 'Host.Plugins.Command' &&
                          !graph?.bindings.some((l) => l.to === to),
                      )
                      const verify = ['permission', 'untrusted', 'not_installed'].includes(
                        panel.reason ?? '',
                      )
                      const path = 'panels/' + encodeURIComponent(panel.panelId)
                      return (
                        <article key={panel.panelId}>
                          <div className="line">
                            <div className="panelName">
                              <b>{panel.label}</b>
                              <Info title="面板标识" trigger={<InfoIcon />}>
                                <code>{panel.panelId}</code>
                              </Info>
                            </div>
                            {panel.fault ? (
                              <strong className="error">
                                <TriangleAlert />
                                加载失败
                              </strong>
                            ) : panel.enabled && !panel.active && readMissing ? (
                              <strong className="why">
                                <Unplug />
                                读取断开 · 不可用
                              </strong>
                            ) : panel.active && manageMissing ? (
                              <strong className="why">
                                <Unplug />
                                管理断开 · 只读
                              </strong>
                            ) : panel.active ? (
                              <strong className="ok">
                                <CircleCheck />
                                已加载
                              </strong>
                            ) : (
                              <strong>
                                <CirclePause />
                                {panel.enabled ? '未加载' : '已停用'}
                              </strong>
                            )}
                          </div>
                          {!panel.active && panel.reason && !needsLink && (
                            <p>
                              {reason(panel.reason)}
                              {!verify &&
                                panel.reason !== 'conflict' &&
                                ' · 将启用所需部件并恢复连接'}
                            </p>
                          )}
                          {panel.reason === 'conflict' &&
                            graph?.packages
                              .filter((x) => x.manifest.pluginId === panel.pluginId)
                              .map((x) => <code key={x.relativePath}>{x.relativePath}</code>)}
                          {graph?.gaps
                            .filter(
                              (g) =>
                                g.port.startsWith(panel.pluginId + '/') &&
                                !links.some((link) => link.to === g.port),
                            )
                            .map((g) => (
                              <details key={g.port} className="portDetails">
                                <summary>
                                  缺 {g.missing} 条连接 · {reason(g.reason)}
                                </summary>
                                <code>{g.port}</code>
                              </details>
                            ))}
                          {panel.fault && <p className="error">{panel.fault}</p>}
                          <div className="actions">
                            {graph &&
                              links.map((link) => (
                                <Reconnect
                                  key={JSON.stringify([
                                    graph.revision,
                                    pkg?.digest,
                                    link.from,
                                    link.to,
                                  ])}
                                  graph={graph}
                                  host={host}
                                  target={panel.label}
                                  link={link}
                                />
                              ))}
                            {!panel.active &&
                              !needsLink &&
                              (verify && pkg ? (
                                <button disabled={locked} onClick={() => state.setItem(pkg)}>
                                  核对安装与授权
                                </button>
                              ) : (
                                <button
                                  disabled={
                                    locked || !status.ready || panel.reason === 'conflict' || verify
                                  }
                                  onClick={async () => {
                                    const next = await publish(path + '/enable')
                                    if (
                                      next?.panels?.some(
                                        (p) => p.panelId === panel.panelId && p.active,
                                      ) &&
                                      next.ports?.contributions.some((x) => x.id === panel.panelId)
                                    )
                                      open(panel.panelId)
                                  }}
                                >
                                  {panel.enabled ? '重试加载' : '启用'}
                                </button>
                              ))}
                            {panel.enabled && (panel.active || !panel.reason) && (
                              <DisablePanel
                                key={config?.revision}
                                dirty={hasDraft(panel.panelId)}
                                locked={locked || !status.ready}
                                open={() => open(panel.panelId)}
                                disable={() => publish(path + '/disable')}
                              />
                            )}
                          </div>
                        </article>
                      )
                    })
                )}
              </section>
              <section>
                <h2>
                  <ShieldCheck />
                  配置恢复
                </h2>
                <p>
                  当前修订 <b>{config?.revision ?? '—'}</b>　 上次可用{' '}
                  <b>{config?.lastKnownGoodRevision ?? '—'}</b>
                </p>
                <div className="actions">
                  <SafeMode
                    key={JSON.stringify([status.subjectId, config?.revision, settingsDirty])}
                    enabled={!!config?.safeMode}
                    disabled={!can('safe-mode')}
                    settingsDirty={settingsDirty}
                    toggle={() => publish('safe-mode', { enabled: !config?.safeMode })}
                  />
                  <button
                    disabled={!can('restore-last-good') || config?.lastKnownGoodRevision == null}
                    onClick={() => {
                      if (confirm('将上次可用配置重新发布为新修订，确定恢复？'))
                        void publish('recovery/restore-last-good')
                    }}
                  >
                    <RotateCcw />
                    恢复上次可用配置
                  </button>
                </div>
                <p>安全模式会暂停所有插件贡献，保留宿主管理入口。</p>
              </section>
            </div>
            <section className="overview">
              <div className="line">
                <h2>
                  <FolderSearch />
                  运行状态
                </h2>
                <strong className={status.ready && !stale ? 'ok' : 'error'}>
                  {status.ready && !stale ? (
                    <>
                      <CircleCheck />
                      宿主就绪
                    </>
                  ) : (
                    <>
                      <TriangleAlert />
                      {stale ? '状态待核对' : '宿主降级'}
                    </>
                  )}
                </strong>
              </div>
              <dl>
                <dt>扫描位置</dt>
                <dd>
                  <code>{status.pluginsPath}</code> ·{' '}
                  {status.pluginsDirectoryExists ? '目录存在' : '目录不存在'}
                </dd>
                <dt>数据库</dt>
                <dd>
                  <code>{status.databasePath}</code>
                </dd>
                <dt>主体 ID</dt>
                <dd>
                  <code>{status.subjectId ?? '不可用'}</code>
                </dd>
              </dl>
              {status.diagnostics
                .filter((d) => !config?.safeMode || d.code !== 'safe_mode')
                .map(({ code, message }, index) => (
                  <div
                    className={'diagnostic ' + (code.startsWith('plugins_') ? '' : 'warn')}
                    key={index}
                  >
                    {code.startsWith('plugins_') ? <InfoIcon /> : <TriangleAlert />}
                    {help[code] ?? message}
                  </div>
                ))}
              {config?.safeMode && (
                <div className="diagnostic warn">
                  <ShieldCheck />
                  安全模式已开启，退出安全模式后才能加载插件。
                </div>
              )}
              {status.error === 'storage_corrupt' && can('rebuild-storage') && (
                <button
                  className="error"
                  onClick={() => {
                    if (
                      confirm('将备份损坏库，创建新主体和空配置。原有数据不会自动导入。确定重建？')
                    )
                      void run('host/recovery/rebuild-storage', { confirm: true })
                  }}
                >
                  备份并重建数据库
                </button>
              )}
            </section>
            {graph && (
              <section>
                <h2>
                  {!graph.packages.length
                    ? '尚未发现插件'
                    : !view.ports?.contributions.length
                      ? '已发现插件，尚无可用面板'
                      : '发现的插件'}
                </h2>
                {graph.packages.map((p) => (
                  <article className="line" key={p.relativePath}>
                    <div>
                      {p.manifest.name} · {p.relativePath} {p.conflict && '冲突'}
                    </div>
                    <button disabled={locked || p.conflict} onClick={() => state.setItem(p)}>
                      核对安装与授权
                    </button>
                  </article>
                ))}
                {view.panels?.length !== 0 && <ImportButtons state={state} host={host} />}
              </section>
            )}
            {(state.item || state.manual) && (
              <Installer state={state} host={host} done={() => {}} locate={() => {}} />
            )}
            {config && (
              <Credentials
                key={status.subjectId}
                onDraftStart={onDraftStart}
                config={config}
                locked={locked || !status.ready}
                save={(credentials, accepted) => publish('config', { credentials }, accepted)}
              />
            )}
            <PortList data={view.ports} />
          </>
        )}
      </main>
    </>
  )
}

function PortList({ data }: { data: Ports | null }) {
  return (
    <section id="ports">
      <h2>
        <Waypoints />
        管理端口
      </h2>
      {!data ? (
        <p>端口状态待核对，请刷新状态。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>方向</th>
              <th>契约</th>
              <th>数量范围</th>
              <th>当前贡献</th>
            </tr>
          </thead>
          <tbody>
            {data.ports.map((port) => {
              const bound = data.contributions.filter((item) => item.contract === port.contract)
              return (
                <tr key={port.contract}>
                  <td>{port.direction === 'input' ? '输入' : '输出'}</td>
                  <td>
                    <code>{port.contract}</code>
                  </td>
                  <td>
                    {port.min} – {port.max ?? '不限'}
                  </td>
                  <td>
                    {bound.length
                      ? bound.map((item) => (
                          <div key={item.id}>
                            {item.contract === setting ? (
                              <a
                                aria-label={'打开设置：' + item.label}
                                href={'#/' + encodeURIComponent(item.id)}
                              >
                                {item.label}
                              </a>
                            ) : (
                              item.label
                            )}{' '}
                            · {item.id} {item.fault}
                          </div>
                        ))
                      : '未绑定'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </section>
  )
}

function DisablePanel({
  dirty,
  locked,
  open,
  disable,
}: {
  dirty: boolean
  locked: boolean
  open: () => void
  disable: () => void
}) {
  const [confirming, confirm] = useState(false)
  const restoreFocus = useRef(false)
  if (!dirty || !confirming)
    return (
      <button
        ref={(button) => {
          if (button && restoreFocus.current) {
            restoreFocus.current = false
            button.focus()
          }
        }}
        disabled={locked}
        onClick={() => (dirty ? confirm(true) : disable())}
      >
        停用
      </button>
    )
  return (
    <div role="group" aria-label="停用面板" className="disablePanel">
      <span>停用会丢弃本窗口中此面板未保存的更改。</span>
      <div className="actions">
        <button
          autoFocus
          disabled={locked}
          onClick={() => {
            restoreFocus.current = true
            confirm(false)
          }}
        >
          取消
        </button>
        <button disabled={locked} className="error" onClick={disable}>
          确认停用
        </button>
        <button disabled={locked} className="primary" onClick={open}>
          返回编辑
        </button>
      </div>
    </div>
  )
}

function SafeMode({
  enabled,
  disabled,
  settingsDirty,
  toggle,
}: {
  enabled: boolean
  disabled: boolean
  settingsDirty: boolean
  toggle: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  function cancel() {
    setConfirming(false)
    button.current?.focus()
  }
  return (
    <div
      className="line safeToggle"
      onKeyDown={(event) => {
        if (confirming && event.key === 'Escape') cancel()
      }}
    >
      <button
        ref={button}
        disabled={disabled}
        onClick={() => {
          if (!enabled && settingsDirty) setConfirming(true)
          else toggle()
        }}
      >
        {enabled ? '退出' : '开启'}安全模式
      </button>
      {confirming && (
        <>
          将丢弃未保存的插件设置。
          <button autoFocus onClick={cancel}>
            取消
          </button>
          <button
            disabled={disabled}
            onClick={() => {
              setConfirming(false)
              toggle()
            }}
          >
            确认开启安全模式
          </button>
        </>
      )}
    </div>
  )
}
