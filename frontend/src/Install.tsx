import { Info } from './Info'
import { useEffect, useRef, useState } from 'react'
import {
  FolderOpen,
  FolderInput,
  UploadCloud,
  ShieldQuestion,
  Puzzle,
  RotateCcw,
  Cpu,
  ArrowLeft,
  Check,
} from 'lucide-react'
import { startReview, reconcile, plans, choose, effectiveGrants } from './installReview'
import { permissions } from './capabilities'
import { Preview } from './Preview'
import { directory, upload } from './folders'
import { reason, type Package, type Upload } from './graph'
import type { Host } from './useHost'
import { Rejection } from './api'

export function useImport(host: Host) {
  const [scanning, scan] = useState(false)
  const [scanFailed, report] = useState(false)
  async function rescan() {
    if (host.stale || host.busy || scanning || controller.current) return
    scan(true)
    report(false)
    try {
      const snapshot = await host.run('host/rescan', {})
      report(!snapshot?.graph)
    } finally {
      scan(false)
    }
  }
  const chooser = useRef<HTMLButtonElement>(null)
  const [item, setItem] = useState<Upload | Package>()
  const [progress, setProgress] = useState('')
  const [manual, setManual] = useState(false)
  const [loading, load] = useState(false)
  const origin = useRef<Element | null>(null)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function start(source: File[] | FileSystemEntry | null) {
    if (item || manual || controller.current || host.busy || host.stale) return
    origin.current = document.activeElement
    load(true)
    const c = (controller.current = new AbortController())
    try {
      setProgress('正在读取文件夹…')
      const files = Array.isArray(source)
        ? source.map((file) => ({
            file,
            path: file.webkitRelativePath.split('/').slice(1).join('/'),
          }))
        : await directory(source, c.signal)
      c.signal.throwIfAborted()
      const data = upload(files)
      setProgress('已读取 ' + files.length + ' 个文件，正在暂存…')
      const result = await host.call<Upload>('plugins/stage', c.signal, data, true)
      c.signal.throwIfAborted()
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
      if (controller.current === c) {
        controller.current = null
        load(false)
      }
    }
  }
  function stop() {
    controller.current?.abort()
    load(false)
    controller.current = null
    setProgress('已中断读取')
  }
  return {
    scanning,
    scanFailed,
    rescan,
    loading,
    origin,
    chooser,
    item,
    setItem,
    progress,
    setProgress,
    manual,
    setManual,
    start,
    stop,
  }
}
type Importer = ReturnType<typeof useImport>
export function ImportButtons({ state, host }: { state: Importer; host: Host }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      {state.progress && (
        <div role="status" className="feedback">
          {state.progress}
          {state.loading && state.progress.startsWith('正在读取') && (
            <button onClick={state.stop}>取消读取</button>
          )}
        </div>
      )}
      <div className="foot">
        <div className="label">
          <UploadCloud />
          拖入插件文件夹
        </div>
        <div className="actions">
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
            className="low"
            ref={state.chooser}
            aria-disabled={state.loading || host.busy || host.stale || !host.view?.graph}
            onClick={() => {
              if (state.loading || host.busy || host.stale || !host.view?.graph) return
              if (input.current && 'webkitdirectory' in input.current) input.current.click()
              else state.setProgress('浏览器不支持选择文件夹，请手动放入目录')
            }}
          >
            <FolderOpen />
            选择文件夹
          </button>
          <button disabled={state.loading} onClick={() => state.setManual(true)}>
            <FolderInput />
            手动放入目录
          </button>
        </div>
      </div>
    </>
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
  const [review, setReview] = useState(() => opened && graph && startReview(opened, graph))
  const item = review?.item ?? opened
  const originals = item?.conflict
    ? (graph?.packages.filter((p) => p.manifest.pluginId === item.manifest.pluginId) ?? [])
    : []
  const installed = item && 'installed' in item && item.installed
  const manage = review?.phase === 'disk_manage'
  const invalid = review?.phase === 'invalidated'
  const changed =
    review &&
    graph &&
    (review.reviewGraph.revision !== graph.revision ||
      graph.subjectId !== review.reviewGraph.subjectId)
  const intent = review?.intent
  const grants = review?.grants ?? []
  const locked = host.busy || host.stale || !!changed
  function select(next: 'activate' | 'trust' | 'install') {
    if (review && !locked) setReview(choose(review, next))
  }
  useEffect(() => {
    const body = dialog.current?.querySelector<HTMLElement>('.reviewBody')
    if (body) {
      body.scrollTop = 0
      body.focus({ preventScroll: true })
    }
  }, [intent])
  const [cleanup, setCleanup] = useState('')
  const cleaning = useRef(false)
  const stageId = item && 'stageId' in item ? item.stageId : undefined
  async function close(id?: string) {
    if (host.busy || cleaning.current) return
    if (stageId) {
      cleaning.current = true
      setCleanup('正在清理暂存')
      try {
        await host.call(
          'plugins/stage/' + stageId,
          new AbortController().signal,
          undefined,
          true,
          true,
        )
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
    const opener = stageId ? state.origin.current : document.activeElement
    el.showModal()
    return () => {
      el.close()
      if (opener instanceof HTMLElement)
        requestAnimationFrame(() => {
          if (
            state.chooser.current?.isConnected &&
            !el.open &&
            !document.querySelector('dialog[open]')
          ) {
            const dest =
              opener.isConnected && opener !== document.body && !opener.closest('[hidden]')
                ? opener
                : (document.querySelector<HTMLElement>('.leaf[aria-current=true]') ??
                  state.chooser.current)
            if (document.activeElement === document.body || document.activeElement === opener)
              dest?.focus({ preventScroll: true })
          }
        })
    }
  }, [])
  const m = item?.manifest
  const groups = m ? permissions(m) : []
  const prior = item && !invalid && !changed ? effectiveGrants(item) : []
  const single = groups.length === 1 && intent === 'activate'
  function delta(key: string) {
    if (prior.includes(key)) return grants.includes(key) ? '已授权' : '撤回'
    if (!item || !('trusted' in item) || !item.trusted) return installed ? '需重新授权' : '需授权'
    return grants.includes(key) ? '新增' : ''
  }
  const blocked = intent === 'activate' && groups.length > 0 && !grants.length
  const unavailable = cleanup || invalid || !graph || !review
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
      <div className="reviewBody" tabIndex={-1}>
        {host.stale && (
          <aside role="alert">
            已断线，操作结果待核对。<button onClick={() => host.run()}>重新连接</button>
          </aside>
        )}
        {manual ? (
          <>
            <h2>手动放入目录</h2>
            <p>将完整插件文件夹复制到此目录，等待发现或重新扫描。</p>
            <Copy value={host.view!.status.pluginsPath} />
            <footer className="actions">
              <button onClick={() => close()}>关闭</button>
              <button
                className="primary"
                disabled={host.busy || host.stale}
                onClick={() => {
                  state.setManual(false)
                  void state.rescan()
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
                <Info title="安装详情" className="packageButton">
                  <div className="packageInfo">
                    <h3>
                      {m.name} · {m.version}
                    </h3>
                    <dl>
                      <dt>声明来源</dt>
                      <dd>{m.source}（作者自述）</dd>
                      <dt>插件 ID</dt>
                      <dd>{m.pluginId}</dd>
                      <dt>目标位置</dt>
                      <dd>
                        <Copy
                          value={
                            'targetPath' in item
                              ? item.targetPath
                              : host.view!.status.pluginsPath + '/' + item.relativePath
                          }
                        />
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
                      {!invalid &&
                        !changed &&
                        'trusted' in item &&
                        !item.trusted &&
                        item.grants.length > 0 && (
                          <>
                            <dt>历史授权（不延续）</dt>
                            <dd>{item.grants.join('、')}</dd>
                          </>
                        )}
                      {prior.length > 0 && (
                        <>
                          <dt>当前授权</dt>
                          <dd>{prior.join('、')}</dd>
                        </>
                      )}
                    </dl>
                  </div>
                </Info>
                {!unavailable && !changed && (
                  <>
                    {installed && !manage && (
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
                    {!intent && (
                      <aside role="status">
                        {manage
                          ? 'enabled' in item && item.enabled
                            ? '已在其他窗口安装并启用'
                            : '已在其他窗口安装'
                          : '当前版本尚未安装'}
                      </aside>
                    )}
                    {(intent === 'activate' || intent === 'trust') && groups.length > 0 && (
                      <div className="grantList">
                        {groups.some((g) => g.key === 'ui.execute') && (
                          <aside>
                            界面脚本可读取页面输入并调用已授权的端口。仅信任来源可靠的包。未授权时无法打开自定义界面。
                          </aside>
                        )}
                        {groups.map(({ key, label, combined, items, name }) => {
                          const status = delta(key)
                          return (
                            <div key={key} className="grant">
                              <div className="scopes" aria-label={label}>
                                {items.map(({ icon: Icon, short }) => (
                                  <span key={short}>
                                    <Icon />
                                    {short}
                                  </span>
                                ))}
                              </div>
                              {single ? (
                                installed && <strong className="scopeStatus">{status}</strong>
                              ) : (
                                <label className="consent">
                                  <input
                                    type="checkbox"
                                    aria-label={(combined ? '一并允许' : '允许') + label + status}
                                    disabled={locked}
                                    checked={grants.includes(key)}
                                    onChange={(e) =>
                                      setReview({
                                        ...review,
                                        grants: e.target.checked
                                          ? [...grants, key]
                                          : grants.filter((x) => x !== key),
                                      })
                                    }
                                  />
                                  <Check aria-hidden="true" />
                                  <b>
                                    {name}
                                    {combined ? '一并允许' : '允许'}
                                  </b>
                                  <span className={status === '撤回' ? 'error' : 'ok'}>
                                    {status}
                                  </span>
                                </label>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
              {unavailable ? (
                <aside role="alert">
                  {cleanup ||
                    (item.conflict
                      ? '插件标识或目标目录已存在，无法覆盖原包' +
                        originals.map((p) => ' · ' + p.relativePath).join('')
                      : invalid
                        ? '包已变化或不可用，请重新打开'
                        : '插件服务不可用')}
                </aside>
              ) : changed ? (
                <aside role="status">
                  装配已更新 · r{review.reviewGraph.revision} → r{graph.revision}
                </aside>
              ) : (
                plans(review).map((plan) => (
                  <Preview
                    key={JSON.stringify([plan.base.revision, plan.actions])}
                    footerTarget={actions}
                    onRebase={(next) => setReview(reconcile(review, next))}
                    blocked={blocked}
                    host={host}
                    plan={plan}
                    cancel={() => close()}
                    done={(added) => {
                      state.setItem(undefined)
                      done(added)
                    }}
                  />
                ))
              )}
            </>
          )
        )}
      </div>
      {!manual && item && (
        <footer className="actions choices">
          <button disabled={host.busy} onClick={() => close()}>
            {cleanup ? '重试清理' : '取消'}
          </button>
          {item.conflict && !cleanup && originals.length === 1 && !originals[0].conflict && (
            <button onClick={() => close(item.manifest.pluginId)}>定位原包</button>
          )}
          {!unavailable &&
            (changed ? (
              <button
                disabled={host.busy || host.stale}
                onClick={() => setReview(reconcile(review, graph))}
              >
                按最新装配重新预检
              </button>
            ) : (
              <>
                {manage && groups.length > 0 && intent !== 'trust' && (
                  <button disabled={locked} onClick={() => select('trust')}>
                    仅调整授权
                  </button>
                )}
                {!intent && (
                  <button disabled={locked} onClick={() => select(manage ? 'activate' : 'install')}>
                    {manage ? '管理启用权限' : '查看安装选项'}
                  </button>
                )}
                {(intent === 'trust' || (!manage && intent === 'activate')) && (
                  <button disabled={locked} onClick={() => select(manage ? 'activate' : 'install')}>
                    <ArrowLeft />
                    返回
                  </button>
                )}
                <div className="submits" ref={setActions} />
                {intent === 'install' && groups.length > 0 && (
                  <button className="primary" disabled={locked} onClick={() => select('activate')}>
                    安装并启用
                  </button>
                )}
              </>
            ))}
        </footer>
      )}
    </dialog>
  )
}
