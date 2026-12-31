import { useEffect, useRef, useState } from 'react'
import { FolderOpen, UploadCloud } from 'lucide-react'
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
  const { item, manual } = state
  const [mode, setMode] = useState(
    item && 'installed' in item && item.installed && item.digest === item.installedDigest
      ? 'activate'
      : 'install',
  )
  const [grants, setGrants] = useState<string[]>([])
  const [cleanup, setCleanup] = useState('')
  const cleaning = useRef(false)
  const graph = host.view?.graph
  const [base] = useState(graph)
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
  const blocked = !!m && mode === 'activate' && m.permissions.length > 0 && !grants.length
  return (
    <dialog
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
              <div className="stack">
                <h2>
                  {m.name} · {m.version}
                </h2>
                <code>{m.pluginId}</code>
                <div className="warn">来源由作者声明，请自行核对来源和摘要后再授权</div>
                <dl>
                  <dt>声明来源</dt>
                  <dd>{m.source}</dd>
                  <dt>目标位置</dt>
                  <dd>
                    <details>
                      <summary>{'targetPath' in item ? m.pluginId : item.relativePath}</summary>
                      {'targetPath' in item
                        ? item.targetPath
                        : host.view!.status.pluginsPath + '/' + item.relativePath}
                    </details>
                  </dd>
                  <dt>SHA-256</dt>
                  <dd>
                    <Copy value={item.digest} />
                  </dd>
                  <dt>运行方式</dt>
                  <dd>
                    {m.runtime} ·{' '}
                    {m.runtime === 'declarative'
                      ? '授权启用并接通后立即生效'
                      : '进程内代码，仅授权可信包。需重启宿主并重新登录，停用后代码驻留到进程退出。'}
                  </dd>
                </dl>
                {!item.conflict && (
                  <div className="actions">
                    {Object.entries({
                      install: '仅安装',
                      activate: '安装并授权启用',
                      ...('installed' in item && item.installed ? { trust: '替换授权' } : {}),
                    }).map(([key, label]) => (
                      <label key={key}>
                        <input
                          type="radio"
                          name="mode"
                          disabled={host.busy}
                          checked={key === mode}
                          onChange={() => {
                            setMode(key)
                            setGrants([])
                          }}
                        />
                        {label}
                      </label>
                    ))}
                  </div>
                )}
                <b>声明权限 · {m.permissions.length}</b>
                {'grants' in item && (
                  <small>当前授权 {item.grants.join('、') || '无'}，授权操作将替换整个集合。</small>
                )}
                {m.permissions.map((k) => (
                  <label key={k}>
                    <input
                      type="checkbox"
                      disabled={!authorized || host.busy}
                      checked={grants.includes(k)}
                      onChange={(e) =>
                        setGrants(e.target.checked ? [...grants, k] : grants.filter((x) => x !== k))
                      }
                    />
                    {k} ·{' '}
                    {[
                      ...new Set(
                        m.parts.flatMap((p) =>
                          p.ports.filter((x) => x.permission === k).map((x) => x.contract),
                        ),
                      ),
                    ].join('、')}
                  </label>
                ))}
                {authorized && grants.length < m.permissions.length && (
                  <small>未授权的端口不能连接。请勾选所需权限。</small>
                )}
              </div>
              {cleanup || item.conflict || !base || !graph ? (
                <>
                  <aside role="alert">
                    {cleanup ||
                      (item.conflict ? '已有同一 ID 或目标目录，原包未改动' : '插件服务不可用')}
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
                  blocked={blocked}
                  host={host}
                  plan={{
                    base,
                    title:
                      mode === 'activate'
                        ? '确认安装并授权启用'
                        : mode === 'trust'
                          ? '确认替换授权'
                          : '确认安装',
                    actions: [
                      {
                        kind: mode,
                        stageId,
                        digest: item.digest,
                        pluginId: m.pluginId,
                        grants: authorized ? grants : undefined,
                      },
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
