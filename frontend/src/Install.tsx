import { useEffect, useRef, useState } from 'react'
import {
  FolderOpen,
  UploadCloud,
  ShieldQuestion,
  Puzzle,
  ChevronDown,
  RotateCcw,
  Cpu,
  Power,
  Check,
} from 'lucide-react'
import { permissions } from './capabilities'
import { Preview } from './Preview'
import { directory, upload } from './folders'
import { reason, type Package, type Upload } from './graph'
import type { Host } from './useHost'
import { Rejection } from './api'

export function useImport(host: Host) {
  const chooser = useRef<HTMLButtonElement>(null)
  const [item, setItem] = useState<Upload | Package>()
  const [progress, setProgress] = useState('')
  const [manual, setManual] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function start(source: File[] | FileSystemEntry | null) {
    if (item || controller.current || host.busy || host.stale) return
    const c = (controller.current = new AbortController())
    try {
      setProgress('正在读取文件夹…')
      const files = Array.isArray(source)
        ? source.map((file) => ({ file, path: file.webkitRelativePath.split('/').slice(1).join('/') }))
        : await directory(source, c.signal)
      c.signal.throwIfAborted()
      const data = upload(files)
      setProgress('已读取 ' + files.length + ' 个文件，正在暂存…')
      const result = await host.call<Upload>('plugins/stage', c.signal, data, true)
      setProgress('')
      setItem(result)
    } catch (e) {
      if (!c.signal.aborted)
        setProgress(
          e instanceof Rejection
            ? reason(e.message)
            : e instanceof TypeError
              ? '暂存结果未知，请核对连接'
              : (e as Error).message,
        )
    } finally {
      if (controller.current === c) controller.current = null
    }
  }
  function stop() {
    controller.current?.abort()
    controller.current = null
    setProgress('已中断读取')
  }
  return { chooser, item, setItem, progress, setProgress, manual, setManual, start, stop }
}
type Importer = ReturnType<typeof useImport>
export function ImportButtons({ state, host }: { state: Importer; host: Host }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="drop">
      <UploadCloud />
      拖入插件文件夹
      <input
        type="file"
        hidden
        ref={input}
        {...{ webkitdirectory: '' }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length) void state.start(files)
        }}
      />
      <button
        className="primary"
        ref={state.chooser}
        disabled={host.busy || host.stale || !host.view?.graph}
        onClick={() => {
          if (input.current && 'webkitdirectory' in input.current) input.current.click()
          else state.setProgress('浏览器不支持选择文件夹，请手动放入目录')
        }}
      >
        <FolderOpen />
        选择文件夹
      </button>
      <button className="plain" onClick={() => state.setManual(true)}>
        手动放入目录
      </button>
      {state.progress && <small role="status">{state.progress}</small>}
      {state.progress.startsWith('正在读取') && <button onClick={state.stop}>取消读取</button>}
    </div>
  )
}
function Copy({ value }: { value: string }) {
  const [label, setLabel] = useState('复制')
  return (
    <>
      <code>{value}</code>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            setLabel('已复制')
          } catch {
            setLabel('请选中文本复制')
          }
        }}
      >
        {label}
      </button>
    </>
  )
}
export function Installer({
  state,
  host,
  done,
  locate,
}: {
  state: Importer
  host: Host
  done: (added?: string) => void
  locate: (id: string) => void
}) {
  const [actions, setActions] = useState<HTMLDivElement | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const { item: opened, manual } = state
  const graph = host.view?.graph
  const [base, setBase] = useState(graph)
  // Keep the reviewed file pinned, but derive grant changes from the live graph.
  const current =
    opened && 'installed' in opened
      ? graph?.packages.find(
          (p) =>
            p.manifest.pluginId === opened.manifest.pluginId &&
            p.digest === opened.digest &&
            !p.conflict,
        )
      : undefined
  const item = current ?? opened
  const installed = item && 'installed' in item && item.installed
  const same = installed && item.digest === item.installedDigest
  const [mode, setMode] = useState(same ? 'activate' : 'install')
  function choose(next: string) {
    setMode(next)
    setGrants([])
  }
  const [grants, setGrants] = useState<string[]>([])
  const [cleanup, setCleanup] = useState('')
  const cleaning = useRef(false)
  const stageId = item && 'stageId' in item ? item.stageId : undefined
  async function close(id?: string) {
    if (host.busy || cleaning.current) return
    if (stageId) {
      cleaning.current = true
      setCleanup('正在清理暂存')
      try {
        await host.call('plugins/stage/' + stageId, new AbortController().signal, undefined, true, true)
      } catch {
        cleaning.current = false
        setCleanup('未确认清理，请重试清理')
        return
      }
    }
    state.setManual(false)
    state.setItem(undefined)
    if (id) locate(id)
  }
  useEffect(() => {
    const el = dialog.current!
    const opener = stageId ? state.chooser.current : document.activeElement
    el.showModal()
    return () => {
      el.close()
      if (opener instanceof HTMLElement)
        requestAnimationFrame(() => {
          if (opener.isConnected && !el.open) opener.focus({ preventScroll: true })
        })
    }
  }, [])
  const m = item?.manifest
  const authorized = mode !== 'install'
  const groups = m ? permissions(m) : []
  const prior = installed ? item.grants : []
  function delta(key: string) {
    if (prior.includes(key)) return grants.includes(key) ? '已授权' : '撤回'
    return installed && grants.includes(key) ? '新增' : ''
  }
  const blocked = !!m && mode === 'activate' && m.permissions.length > 0 && !grants.length
  return (
    <dialog
      aria-label={m?.name ?? '手动放入目录'}
      className="installer"
      ref={dialog}
      data-dirty={!!stageId}
      onCancel={(e) => {
        e.preventDefault()
        void close()
      }}
    >
      <div className="reviewBody">
        {host.stale && (
          <aside role="alert">
            已断线，操作结果待核对。<button onClick={() => host.run()}>重新连接</button>
          </aside>
        )}
        {manual ? (
          <>
            <h2>手动放入目录</h2>
            <p>
              将完整包复制到下列目录的独立子目录中，等待自动发现或重新扫描，然后点击目录中的插件核对安装。
            </p>
            <Copy value={host.view!.status.pluginsPath} />
            <footer className="actions">
              <button onClick={() => close()}>关闭</button>
              <button
                className="primary"
                disabled={host.busy || host.stale}
                onClick={() => {
                  state.setManual(false)
                  void host.run('host/rescan', {})
                }}
              >
                重新扫描
              </button>
            </footer>
          </>
        ) : (
          item &&
          m && (
            <>
              <div className="packageReview">
                <div className="packageTitle">
                  <span className="packageGlyph">
                    <Puzzle />
                  </span>
                  <div>
                    <h2>
                      {m.name} <span>{m.version}</span>
                    </h2>
                    <div className="publisher">
                      <bdi>{m.source}</bdi>
                      <span>
                        <ShieldQuestion />
                        未验证
                      </span>
                    </div>
                  </div>
                </div>
                <details className="packageInfo">
                  <summary>
                    安装详情 <ChevronDown />
                  </summary>
                  <dl>
                    <dt>声明来源</dt>
                    <dd>{m.source}（作者自述）</dd>
                    <dt>插件 ID</dt>
                    <dd>{m.pluginId}</dd>
                    <dt>目标位置</dt>
                    <dd>
                      {'targetPath' in item
                        ? item.targetPath
                        : host.view!.status.pluginsPath + '/' + item.relativePath}
                    </dd>
                    <dt>SHA-256</dt>
                    <dd>
                      <Copy value={item.digest} />
                    </dd>
                    <dt>运行方式</dt>
                    <dd>{m.runtime}</dd>
                    {groups.map(({ key, label, contracts }) => (
                      <div className="grantInfo" key={key}>
                        <dt>{key}</dt>
                        <dd>
                          {label}
                          <br />
                          {contracts.join('、')}
                        </dd>
                      </div>
                    ))}
                    {prior.length > 0 && (
                      <>
                        <dt>当前授权</dt>
                        <dd>{prior.join('、')}</dd>
                      </>
                    )}
                  </dl>
                </details>
                {!item.conflict && (
                  <>
                    {installed && !same && (
                      <aside>替换 {item.installedVersion} · 摘要已变，请核对来源和权限</aside>
                    )}
                    {m.runtime !== 'declarative' && (
                      <aside>
                        <div className="codeRisk">
                          <span>
                            <Cpu />
                            宿主进程内运行，停用后仍驻留至退出
                          </span>
                          <span>
                            <RotateCcw />
                            启用后需重启并重新登录
                          </span>
                        </div>
                      </aside>
                    )}
                    {same ? (
                      <div className="actions">
                        {Object.entries({ activate: '授权并启用', trust: '仅调整授权' }).map(
                          ([key, label]) => (
                            <label key={key}>
                              <input
                                type="radio"
                                name="mode"
                                checked={mode === key}
                                disabled={host.busy}
                                onChange={() => choose(key)}
                              />
                              {label}
                            </label>
                          ),
                        )}
                      </div>
                    ) : (
                      <label className="enableChoice">
                        <Power />
                        安装后启用
                        <input
                          type="checkbox"
                          aria-label="安装后启用"
                          checked={authorized}
                          disabled={host.busy}
                          onChange={(e) => choose(e.target.checked ? 'activate' : 'install')}
                        />
                      </label>
                    )}
                    {authorized && groups.length > 0 && (
                      <div className="grantList">
                        {groups.map(({ key, label, combined, items, name }) => (
                          <label key={key} className="grant">
                            <span className="scopes" aria-hidden="true">
                              {items.map(({ icon: Icon, short }) => (
                                <span key={short}>
                                  <Icon />
                                  {short}
                                </span>
                              ))}
                            </span>
                            <span className="consent">
                              <input
                                type="checkbox"
                                aria-label={(combined ? '一并允许' : '允许') + label + delta(key)}
                                disabled={host.busy}
                                checked={grants.includes(key)}
                                onChange={(e) =>
                                  setGrants(
                                    e.target.checked
                                      ? [...grants, key]
                                      : grants.filter((x) => x !== key),
                                  )
                                }
                              />
                              <Check aria-hidden="true" />
                              <b>
                                {name}
                                {combined ? '一并允许' : '允许'}
                              </b>
                              {delta(key) && (
                                <span className={delta(key) === '撤回' ? 'error' : 'ok'}>
                                  {delta(key)}
                                </span>
                              )}
                            </span>
                          </label>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
              {cleanup || item.conflict || !base || !graph ? (
                <>
                  <aside role="alert">
                    {cleanup ||
                      (item.conflict ? '插件标识或目标目录已存在，无法覆盖原包' : '插件服务不可用')}
                  </aside>
                  <footer className="actions">
                    <button onClick={() => close()}>{cleanup ? '重试清理' : '取消'}</button>
                    {item.conflict && <button onClick={() => close(m.pluginId)}>定位原包</button>}
                  </footer>
                </>
              ) : (
                <Preview
                  key={JSON.stringify([mode, grants])}
                  footerTarget={actions}
                  onRebase={() => setBase(graph)}
                  blocked={blocked}
                  host={host}
                  plan={{
                    base,
                    title:
                      mode === 'activate'
                        ? same
                          ? '授权并启用'
                          : '安装并启用'
                        : mode === 'trust'
                          ? grants.length
                            ? '替换授权'
                            : '清空授权'
                          : '仅安装',
                    actions: [
                      {
                        kind: mode,
                        stageId,
                        digest: item.digest,
                        pluginId: m.pluginId,
                        grants: authorized ? grants : undefined,
                      },
                      // Disk installs can recover a historical trust record. Disable atomically.
                      ...(!authorized && !stageId ? [{ kind: 'disable', pluginId: m.pluginId }] : []),
                    ],
                  }}
                  cancel={() => close()}
                  done={(added) => {
                    state.setItem(undefined)
                    done(added)
                  }}
                />
              )}
            </>
          )
        )}
      </div>
      <div ref={setActions} />
    </dialog>
  )
}
