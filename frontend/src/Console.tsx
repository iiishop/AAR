import {
  CircleCheck,
  CirclePause,
  FolderSearch,
  Info,
  LogOut,
  PanelsTopLeft,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  ShieldCheck,
  TriangleAlert,
  Unplug,
  Waypoints,
} from 'lucide-react'
import { Brand } from './Brand'
import { Credentials } from './Credentials'
import { useHost, type Access } from './useHost'
import type { Ports } from './api'

const help: Record<string, string> = {
  plugins_missing: '插件目录不存在。创建目录后可重新扫描，空宿主可正常运行。',
  plugins_empty: '未发现可用插件。添加插件后可重新扫描。',
  scan_failed: '扫描失败，请检查插件目录后重新扫描。',
  storage_readonly: '存储只读。请恢复数据库文件和父目录的写权限，然后重启宿主。',
  storage_corrupt: '数据库已损坏。可从外部备份恢复并重启，或备份损坏库后重建。',
  storage_unavailable: '存储不可用。请检查路径和权限，或从外部备份恢复后重启。',
  config_corrupt: '配置已损坏。请恢复上次可用配置，若无有效快照，请从外部备份恢复后重启。',
  config_unavailable: '配置不可用。请检查存储或从外部备份恢复后重启。',
}

export function Console(access: Access) {
  const { view, busy, stale, message, backup, run, publish } = useHost(access)
  const status = view?.status
  const config = status?.config
  const locked = busy || stale
  const can = (action: string) => !locked && status?.recoveryActions.includes(action)
  return (
    <>
      <header>
        <div className="line wrap">
          <Brand />
          <nav>
            <a href="#host">宿主概览</a>
            <a href="#panels">面板恢复</a>
            {config && <a href="#credentials">凭据引用</a>}
            <a href="#ports">管理端口</a>
          </nav>
          <button disabled={busy} onClick={() => run('auth/logout', {})}>
            <LogOut />
            退出登录
          </button>
        </div>
      </header>
      <main className="wrap" id="host">
        <div className="line heading">
          <h1>本地宿主</h1>
          <div className="actions">
            <button disabled={busy} onClick={() => run()}>
              <RefreshCw />
              刷新状态
            </button>
            <button className="primary" disabled={!can('rescan')} onClick={() => run('host/rescan', {})}>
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
              {status.diagnostics.map(({ code, message }, index) => (
                <div className={'diagnostic ' + (code.startsWith('plugins_') ? '' : 'warn')} key={index}>
                  {code.startsWith('plugins_') ? <Info /> : <TriangleAlert />}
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
                    if (confirm('将备份损坏库，创建新主体和空配置。原有数据不会自动导入。确定重建？'))
                      void run('host/recovery/rebuild-storage', { confirm: true })
                  }}
                >
                  备份并重建数据库
                </button>
              )}
            </section>
            <div className="split" id="panels">
              <section>
                <h2>
                  <PanelsTopLeft />
                  面板恢复
                </h2>
                {!view.panels ? (
                  <p>面板状态待核对，请刷新状态。</p>
                ) : !view.panels.length ? (
                  <div className="empty">
                    <Unplug />
                    未发现面板
                  </div>
                ) : (
                  view.panels.map((panel) => {
                    const path = 'panels/' + encodeURIComponent(panel.panelId)
                    return (
                      <article key={panel.panelId}>
                        <div className="line">
                          <b>{panel.label}</b>
                          {panel.fault ? (
                            <strong className="error">
                              <TriangleAlert />
                              加载失败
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
                        <code>{panel.panelId}</code>
                        {panel.fault && <p className="error">{panel.fault}</p>}
                        <div className="actions">
                          {!panel.active && (
                            <button
                              disabled={locked || !status.ready}
                              onClick={() => publish(path + '/enable')}
                            >
                              {panel.enabled ? '重试加载' : '启用'}
                            </button>
                          )}
                          {panel.enabled && (
                            <button
                              disabled={locked || !status.ready}
                              onClick={() => publish(path + '/disable')}
                            >
                              停用
                            </button>
                          )}
                        </div>
                      </article>
                    )
                  })
                )}
                <p>可在这里直接启用或停用面板，无需打开画布。</p>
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
                  <button
                    disabled={!can('safe-mode')}
                    onClick={() => publish('safe-mode', { enabled: !config?.safeMode })}
                  >
                    {config?.safeMode ? '退出' : '开启'}安全模式
                  </button>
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
            {config && (
              <Credentials
                key={status.subjectId}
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
                            {item.label} · {item.id} {item.fault}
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
