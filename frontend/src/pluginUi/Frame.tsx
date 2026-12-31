import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Rejection } from '../api'
import type { AarPluginUiContext, FrameMessage, HostMessage } from './contract'
import type { Launch } from './Launch'
import { dispatch, type Controls } from './rpc'

type Props = {
  launch: Launch
  context: AarPluginUiContext
  workspace?: boolean
  onImpact?: (ids: string[]) => void
  draft?: string
  onDraftStart?: () => void
  onDraft?: (value?: string) => void
  controls?: Controls
  inspect: () => void
}
export function Frame(props: Props) {
  const frame = useRef<HTMLIFrameElement>(null)
  const current = useRef(props)
  const channel = useRef<MessagePort | null>(null)
  const [height, resize] = useState(96)
  const {
    launch: { ticket },
    context,
  } = props
  function send(message: HostMessage) {
    channel.current?.postMessage(message)
  }
  useLayoutEffect(() => {
    const previous = current.current.context
    current.current = props
    if (JSON.stringify(previous) === JSON.stringify(context)) return
    send({ type: 'aar:event', event: { type: 'context-update', context } })
    if (context.settings)
      send({ type: 'aar:event', event: { type: 'settings-state', state: context.settings } })
  })
  useLayoutEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    const fail = () => current.current.launch.fail()
    const timer = setTimeout(fail, 15000)
    async function receive({ data }: MessageEvent<FrameMessage>) {
      if (signal.aborted) return
      const { launch, context, controls, inspect } = current.current
      switch (data?.type) {
        case 'aar:impact':
          if (
            context.kind === 'panel' &&
            Array.isArray(data.ids) &&
            data.ids.every((id) => typeof id === 'string')
          )
            current.current.onImpact?.(data.ids)
          break
        case 'aar:dirty':
          if (frame.current && context.kind === 'panel' && typeof data.dirty === 'boolean') {
            frame.current.dataset.dirty = String(data.dirty)
            if (data.dirty) current.current.onDraftStart?.()
            const valid =
              data.dirty && typeof data.draft === 'string' && data.draft.length <= 2 * 1024 * 1024
            frame.current.dataset.routeDirty = String(
              data.dirty && !(current.current.workspace && valid),
            )
            current.current.onDraft?.(valid ? data.draft : undefined)
          }
          break
        case 'aar:mounted':
          clearTimeout(timer)
          break
        case 'aar:error':
          fail()
          break
        case 'aar:resize':
          if (!current.current.workspace && Number.isFinite(data.height))
            resize(Math.min(4096, Math.max(48, data.height)))
          break
        case 'aar:shortcut':
          if (data.key === 'save') void controls?.save()
          break
        case 'aar:rpc': {
          const { id } = data
          if (typeof id !== 'string' || !id || id.length > 128) return
          try {
            // Commit keystrokes before processing a following save or patch.
            const result = await flushSync(() =>
              dispatch(data, context, launch, signal, inspect, controls),
            )
            if (!signal.aborted) send({ type: 'aar:rpcResult', id, ok: true, result })
          } catch (error) {
            if (!signal.aborted)
              send({
                type: 'aar:rpcResult',
                id,
                ok: false,
                details:
                  error instanceof Rejection
                    ? { status: error.status, current: error.current, cycle: error.cycle }
                    : undefined,
                error: error instanceof Rejection ? error.message : 'invalid_request',
              })
          }
        }
      }
    }
    function ready(event: MessageEvent) {
      const child = frame.current?.contentWindow
      if (
        !child ||
        event.source !== child ||
        event.origin !== 'null' ||
        event.data?.type !== 'aar:ready' ||
        event.data.launchId !== ticket.launchId ||
        channel.current
      )
        return
      const { port1, port2 } = new MessageChannel()
      channel.current = port1
      port1.onmessage = receive
      child.postMessage(
        {
          type: 'aar:init',
          launchId: ticket.launchId,
          context: current.current.context,
          draft: current.current.draft,
        } satisfies HostMessage,
        '*',
        [port2],
      )
    }
    window.addEventListener('message', ready)
    return () => {
      current.current.onImpact?.([])
      controller.abort()
      clearTimeout(timer)
      window.removeEventListener('message', ready)
      send({ type: 'aar:event', event: { type: 'dispose' } })
      channel.current?.close()
      channel.current = null
    }
  }, [ticket])
  return (
    <iframe
      ref={frame}
      data-dirty={props.draft !== undefined || undefined}
      data-route-dirty={(!props.workspace && props.draft !== undefined) || undefined}
      sandbox="allow-scripts allow-forms"
      referrerPolicy="no-referrer"
      title={context.label}
      src={ticket.entryUrl}
      style={{
        display: 'block',
        width: '100%',
        height: props.workspace ? '100%' : height,
        border: 0,
      }}
    />
  )
}
