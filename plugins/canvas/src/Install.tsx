import type { Result } from './api'
import { useEffect, useRef, useState } from 'react'
import { FolderOpen, FolderInput, UploadCloud } from 'lucide-react'
import { directory, upload } from './folders'
import { reason, type Package } from './graph'
import type { Host } from './useHost'
import { Rejection } from './api'

export function useImport(host: Host) {
  const [scanning, scan] = useState(false)
  const [scanFailed, report] = useState(false)
  async function rescan() {
    if (!host.writable || host.stale || host.busy || scanning || controller.current) return
    scan(true)
    report(false)
    try {
      const snapshot = await host.run('rescan')
      report(!snapshot?.graph)
    } finally {
      scan(false)
    }
  }
  const chooser = useRef<HTMLButtonElement>(null)
  const [item, receive] = useState<Result>()
  const [progress, setProgress] = useState('')
  const [manual, setManual] = useState(false)
  const [loading, load] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])
  async function start(source: File[] | FileSystemEntry | null | Promise<File[]>) {
    if (!host.writable || item || manual || controller.current || host.busy || host.stale) return
    load(true)
    const c = (controller.current = new AbortController())
    try {
      setProgress('正在读取文件夹…')
      if (source instanceof Promise) {
        source = await source
        if (!source.length || source.some((file) => !file.webkitRelativePath))
          throw Error(unreadable)
      }
      c.signal.throwIfAborted()
      const files = Array.isArray(source)
        ? source.map((file) => ({
            file,
            path: file.webkitRelativePath.split('/').slice(1).join('/'),
          }))
        : await directory(source, c.signal)
      c.signal.throwIfAborted()
      upload(files)
      setProgress('已读取 ' + files.length + ' 个文件，正在暂存…')
      const result = await host.review(files)
      c.signal.throwIfAborted()
      setProgress('')
      receive(result)
    } catch (e) {
      if (!c.signal.aborted)
        setProgress(
          e instanceof DOMException
            ? unreadable
            : e instanceof Rejection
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
    chooser,
    item,
    receive,
    async setItem(p: Package) {
      if (controller.current || !host.writable) return
      const c = (controller.current = new AbortController())
      load(true)
      try {
        const result = await host.review(p.manifest.pluginId)
        if (!c.signal.aborted) receive(result)
      } catch {
        if (!c.signal.aborted) setProgress('请核对权限与插件状态后重试')
      } finally {
        if (controller.current === c) {
          controller.current = null
          load(false)
        }
      }
    },
    progress,
    setProgress,
    manual,
    setManual,
    start,
    stop,
  }
}
type Importer = ReturnType<typeof useImport>
const unreadable = '无法读取拖入的文件夹，请点「选择文件夹」'

// Let the browser populate webkitRelativePath. Enumerating a dropped directory
// with readEntries can fail for a sandboxed document with an opaque origin.
export function FolderDrop({
  state,
  active,
  finish,
}: {
  state: Importer
  active: boolean
  finish: () => void
}) {
  const [pending, setPending] = useState<{ resolve: (files: File[]) => void }>()
  useEffect(() => {
    if (!pending) return
    function end() {
      pending?.resolve([])
      setPending(undefined)
    }
    if (!state.loading) {
      end()
      return
    }
    // Some browsers accept the drop but never dispatch change on read failure.
    const timer = setTimeout(end, 12000)
    return () => clearTimeout(timer)
  }, [state.loading, pending])
  if (!active && !pending) return null
  return (
    <input
      type="file"
      tabIndex={-1}
      aria-hidden="true"
      className="folderDrop"
      hidden={!active}
      {...{ webkitdirectory: '' }}
      onDragEnter={(e) => e.stopPropagation()}
      onDragOver={(e) => e.stopPropagation()}
      onDrop={(e) => {
        const items = Array.from(e.dataTransfer.items).filter((i) => i.kind === 'file')
        if (!('webkitdirectory' in e.currentTarget) || items.length !== 1) return
        let entry
        try {
          entry = items[0].webkitGetAsEntry?.()
        } catch {
          /* browser denied access */
        }
        if (!entry) {
          e.preventDefault()
          e.stopPropagation()
          finish()
          state.setProgress(unreadable)
          return
        }
        if (!entry.isDirectory) return
        e.stopPropagation()
        finish()
        const files = new Promise<File[]>((resolve) => {
          setPending({ resolve })
        })
        void state.start(files)
      }}
      onChange={(e) => {
        const files = Array.from(e.currentTarget.files ?? [])
        e.currentTarget.value = ''
        pending?.resolve(files)
        setPending(undefined)
      }}
    />
  )
}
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
export function Manual({ state, host }: { state: Importer; host: Host }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog ref={dialog} onCancel={() => state.setManual(false)}>
      <h2>手动放入目录</h2>
      <p>将完整插件文件夹复制到此目录，等待发现或重新扫描。</p>
      <Copy value={host.view!.pluginsPath} />
      <footer className="actions">
        <button onClick={() => state.setManual(false)}>关闭</button>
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
    </dialog>
  )
}
