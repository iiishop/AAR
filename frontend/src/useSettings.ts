import { useEffect, useState, useRef } from 'react'
import { Rejection, type SettingsResult, type SettingsValues as Values } from './api'
import { edit, reason, live, type Graph, type Contribution } from './graph'
import { reconcile, same, type Snapshot, type Edit } from './settingsMerge'
import type { Host } from './useHost'
import type { Launch } from './pluginUi/Launch'
import type { Choice } from './pluginUi/contract'
function snapshot(result: SettingsResult, item: Contribution) {
  const { settingsRevision, status, values } = result
  if (
    (result.page && JSON.stringify(result.page) !== JSON.stringify(item.page)) ||
    !Number.isSafeInteger(settingsRevision) ||
    settingsRevision < 0 ||
    !((status === 'ok' && values) || (status === 'no_data' && values === null))
  )
    throw new Rejection(503, 'invalid_result')
  return { values: values ?? {}, settingsRevision, status }
}
export type Draft = Edit & { pluginId: string; digest: string; schema: string }
export function pagePackage(graph: Graph, id: string, pluginId: string) {
  if (
    !live(graph, id) ||
    !graph.bindings.some(
      (l) => l.from === id && l.to === graph.console.pluginId + '/management/settings',
    )
  )
    return
  return graph.packages.find((p) => !p.conflict && p.manifest.pluginId === pluginId)
}

export function connected(graph: Graph, target: string, port: 'query' | 'command') {
  const owner = target.slice(0, target.lastIndexOf('/') + 1)
  return graph.bindings.some(
    (l) => l.from === graph.console.pluginId + '/management/' + port && l.to.startsWith(owner),
  )
}

export type EditorProps = {
  item: Contribution
  host: Host
  graph: Graph
  inspect: () => void
  draft?: Edit
  setDraft: (value?: Edit) => void
  launch?: Launch
}

export function useSettings({ item, host, graph, draft, setDraft, launch }: EditorProps) {
  const target = item.id,
    fields = item.page!.fields
  const read = connected(graph, target, 'query'),
    write = connected(graph, target, 'command')
  const [remote, setRemote] = useState<Snapshot>()
  const [message, setMessage] = useState('')
  const [review, setReview] = useState<string>()
  const [saving, setSaving] = useState(false)
  const [retry, setRetry] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const pending = useRef(false)
  const latest = useRef(draft)
  const values = draft?.values ?? remote?.values ?? {}
  const conflicts = draft?.unresolved ?? new Set<string>()

  function update(next?: Edit) {
    latest.current = next
    setDraft(next)
  }
  function apply(current: Snapshot, local = latest.current) {
    setReview(undefined)
    const next = local && reconcile(fields, local, current).edit
    setRemote(current)
    update(next)
    return next
  }
  async function query(signal: AbortSignal) {
    return snapshot(
      launch
        ? await launch.call<SettingsResult>({ operation: 'get' }, signal)
        : await host.call<SettingsResult>('ports/query', signal, { target, operation: 'get' }),
      item,
    )
  }
  function fail(error: unknown) {
    if (error instanceof Rejection && [403, 404].includes(error.status)) {
      update()
      setRemote(undefined)
    }
    setMessage(error instanceof Rejection ? reason(error.message) : '结果待核对，请重新读取')
  }
  useEffect(() => {
    if (!read) {
      update()
      setRemote(undefined)
      return
    }
    if (host.stale) return
    const c = (controller.current = new AbortController())
    setRemote(undefined)
    setMessage('正在读取…')
    query(c.signal).then(
      (current) => {
        if (c.signal.aborted) return
        const next = apply(current)
        setMessage(!next && current.status === 'no_data' ? '还没有保存过设置' : '')
      },
      (err) => {
        if (!c.signal.aborted) fail(err)
      },
    )
    return () => {
      c.abort()
      pending.current = false
      setSaving(false)
    }
  }, [read, retry, host.stale])

  function validate(input: Values) {
    const payload: Values = Object.create(null)
    for (const f of fields) {
      const value = Object.hasOwn(input, f.key) ? input[f.key] : ''
      if (value === '' && f.required === false) continue
      if (
        value === '' ||
        (f.type === 'integer' &&
          (!/^-?\d+$/.test(String(value)) || +value < -2147483648 || +value > 2147483647))
      ) {
        setMessage(f.label + (f.type === 'integer' ? ' 请输入 32 位整数' : ' 为必填项'))
        document.getElementById(target + '/' + f.key)?.focus()
        return
      }
      payload[f.key] = f.type === 'integer' ? Number(value) : value
    }
    return payload
  }
  async function revalidate(signal: AbortSignal) {
    const verified = await host.refresh(true)
    const g = verified?.graph
    const contribution = verified?.ports?.contributions.find((c) => c.id === target)
    if (
      signal.aborted ||
      !g ||
      g.subjectId !== graph.subjectId ||
      verified.status.config?.safeMode ||
      !contribution ||
      contribution.pluginId !== item.pluginId ||
      contribution.contract !== item.contract ||
      JSON.stringify(contribution.page) !== JSON.stringify(item.page) ||
      !connected(g, target, 'query') ||
      !connected(g, target, 'command')
    )
      return
    const pkg = pagePackage(g, target, item.pluginId)
    if (pkg && pkg.digest === pagePackage(graph, target, item.pluginId)?.digest) return g
  }

  async function save() {
    if (conflicts.size) {
      document.getElementById(target + '/' + [...conflicts][0] + '-marker')?.focus()
      return
    }
    if (!draft || !remote || pending.current || host.stale || host.busy || !write) return
    const signal = controller.current!.signal
    const initial = draft
    const normalized = reconcile(fields, draft, remote).edit
    if (!normalized) {
      update()
      setMessage('已与宿主同步')
      return
    }
    let proposal = normalized,
      assembly = graph
    pending.current = true
    setSaving(true)
    setMessage('正在保存…')
    try {
      const maxRetries = 2
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const payload = validate(proposal.values)
        if (!payload) return
        let receipt: { status: string; settingsRevision: number }
        try {
          const params = {
            ...edit(assembly),
            operation: 'save' as const,
            payload,
            expectedSettingsRevision: proposal.settingsRevision,
          }
          receipt = launch
            ? await launch.call(params, signal)
            : await host.call('ports/command', signal, { ...params, target }, true)
        } catch (error) {
          if (signal.aborted) return
          // Only these explicit rejections prove the previous command did not run.
          if (
            !(error instanceof Rejection) ||
            error.status !== 409 ||
            !['revision_conflict', 'settings_conflict'].includes(error.message)
          )
            throw error
          const g = await revalidate(signal)
          if (signal.aborted) return
          if (!g) {
            setMessage('连接已变化，请重新读取')
            return
          }
          const data = error.current
          const current =
            error.message === 'settings_conflict' &&
            data &&
            'settingsRevision' in data &&
            data.revision === g.revision &&
            data.settingsRevision > proposal.settingsRevision
              ? snapshot(data, item)
              : await query(signal)
          if (signal.aborted) return
          const merged = reconcile(fields, proposal, current)
          if (
            !merged.edit ||
            merged.conflicts.size ||
            attempt === maxRetries ||
            latest.current?.values !== initial.values
          ) {
            const next = apply(current)
            setMessage(!next ? '已与宿主同步' : merged.conflicts.size ? '' : '设置已更新，请再保存')
            return
          }
          proposal = merged.edit
          assembly = g
          continue
        }
        if (receipt.status !== 'saved') throw new Error()
        const current = await query(signal)
        if (signal.aborted) return
        if (
          current.settingsRevision === receipt.settingsRevision &&
          !fields.every((f) => payload[f.key] === current.values[f.key])
        ) {
          apply(current)
          setMessage('回读值与提交不同，请检查')
          return
        }
        // Rebase only keystrokes made after this save started, never resend them.
        const local = latest.current
        const next = apply(current, local && { ...local, base: initial.values })
        setMessage(
          next
            ? ''
            : current.settingsRevision === receipt.settingsRevision
              ? '已保存 · 已回读'
              : '已读取更新的设置',
        )
        return
      }
    } catch (error) {
      if (!signal.aborted) {
        if (!(error instanceof Rejection) || error.status >= 500) {
          // A missing acknowledgement never authorizes another command.
          setRemote(undefined)
          setRetry((x) => x + 1)
        }
        fail(error)
      }
    } finally {
      if (!signal.aborted) {
        pending.current = false
        setSaving(false)
      }
    }
  }

  function change(patch: Values) {
    if (!remote || !write || host.stale) throw new Error()
    const next = { ...values, ...patch }
    const unresolved = new Set(conflicts)
    for (const [key, v] of Object.entries(patch)) {
      const field = fields.find((f) => f.key === key)
      if (
        !field ||
        !(
          v === '' ||
          (field.type === 'boolean'
            ? typeof v === 'boolean'
            : field.type === 'integer'
              ? typeof v === 'string' || Number.isSafeInteger(v)
              : typeof v === 'string' && v.length <= (field.maxLength ?? 256))
        )
      )
        throw new Error()
      if (same(field, v, remote.values[key])) {
        unresolved.delete(key)
        if (review === key) setReview(undefined)
      }
    }
    setMessage('')
    if (!pending.current && fields.every((f) => same(f, next[f.key], remote.values[f.key])))
      return update()
    update({
      base: remote.values,
      unresolved,
      settingsRevision: remote.settingsRevision,
      values: next,
    })
  }
  function choose(key: string, choice: Choice) {
    if (!draft || !remote || !conflicts.has(key)) throw new Error()
    const unresolved = new Set(conflicts)
    unresolved.delete(key)
    apply(remote, {
      ...draft,
      unresolved,
      values: choice === 'mine' ? values : { ...values, [key]: remote.values[key] ?? '' },
    })
    setMessage('')
    document.getElementById(target + '/' + key)?.focus()
  }
  function reset() {
    if (pending.current) throw new Error()
    update()
    setReview(undefined)
    setMessage('')
  }
  function reload() {
    if (!pending.current) setRetry((x) => x + 1)
  }
  return {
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
    controls: { change, choose, reset, reload, save },
  }
}
