import { useState } from 'react'
import { Search, Server, FolderOpen, Puzzle, RefreshCw } from 'lucide-react'
import { Flag } from './Nodes'
import {
  type Graph,
  type Package,
  type Link,
  type Action,
  nodeId,
  linkId,
  owner,
  reason,
  live,
} from './graph'

export function Directory({
  g,
  selected,
  locate,
  rescan,
  locked,
}: {
  g: Graph
  selected?: string
  locate: (id: string) => void
  rescan: () => void
  locked: boolean
}) {
  const [text, set] = useState('')
  const [closed, toggle] = useState<string[]>([])
  const filter = text.trim().toLowerCase()
  const matches = (...args: string[]) => args.join(' ').toLowerCase().includes(filter)
  const found = g.packages.filter((p) => matches(p.manifest.name, p.manifest.pluginId, p.relativePath))
  const host = matches(g.console.pluginId, '管理台')
  function tree(list: Package[], depth: number): React.ReactNode {
    const groups = new Map<string, Package[]>()
    for (const p of list) {
      const k = p.groupPath.split('/')[depth] || ''
      groups.set(k, [...(groups.get(k) ?? []), p])
    }

    return [...groups].map(([name, items]) => {
      let level = depth
      while (
        name &&
        items[0].groupPath.split('/')[level + 1] &&
        items.every(
          (p) => p.groupPath.split('/')[level + 1] === items[0].groupPath.split('/')[level + 1],
        )
      )
        level++
      const path = items[0].groupPath
        .split('/')
        .slice(0, level + 1)
        .join('/')
      const title = path.split('/').slice(depth).join(' / ')
      const open = !!filter || !closed.includes(path)
      const folder = name || depth === 0
      return (
        <div key={name}>
          {folder && (
            <button
              className="group plain"
              aria-expanded={open}
              onClick={() => toggle(open ? [...closed, path] : closed.filter((x) => x !== path))}
            >
              <FolderOpen />
              {title || '根目录'} · {items.length} {open ? '⌄' : '›'}
            </button>
          )}
          {(!folder || open) &&
            (name
              ? tree(items, level + 1)
              : items.map((p) => (
                  <button
                    key={p.relativePath}
                    className={'leaf plain ' + (selected === nodeId(p) ? 'sel' : '')}
                    title={p.relativePath}
                    onClick={() => locate(nodeId(p))}
                  >
                    <Puzzle />
                    <span>
                      {p.manifest.name}
                      {p.conflict && ' · ' + p.relativePath}
                    </span>
                    <Flag pkg={p} />
                  </button>
                )))}
        </div>
      )
    })
  }
  return (
    <>
      <div className="line">
        <h2>插件目录</h2>
        <button className="plain" aria-label="重新扫描" disabled={locked} onClick={rescan}>
          <RefreshCw />
        </button>
      </div>
      <div className="find">
        <Search />
        <input
          type="search"
          aria-label="搜索插件"
          placeholder="搜索名称、ID 或路径"
          value={text}
          onChange={(e) => set(e.target.value)}
        />
      </div>
      <div className="tree">
        {host && (
          <button
            className={'plain leaf ' + (selected === g.console.pluginId ? 'sel' : '')}
            onClick={() => locate(g.console.pluginId)}
          >
            <Server />
            管理台 · 宿主
          </button>
        )}
        {tree(found, 0)}
        {g.absent
          .filter((p) => matches(p.pluginId))
          .map((p) => (
            <button className="plain error" key={p.pluginId} onClick={() => locate(p.pluginId)}>
              {p.pluginId} · 文件缺失
            </button>
          ))}
        {!found.length && !host && <button onClick={() => set('')}>无结果 · 清空搜索</button>}
        {g.diagnostics.map((d, i) => (
          <small key={i}>
            {reason(d.code)} · {d.message}
          </small>
        ))}
      </div>
    </>
  )
}

export function Details({
  g,
  id,
  install,
  plan,
  pick,
  rewire,
  only,
}: {
  g: Graph
  id: string
  install: (p: Package) => void
  plan: (title: string, ...actions: Action[]) => void
  pick: (key: string) => void
  rewire: (link: Link, key: string) => void
  only?: Link
}) {
  const p = g.packages.find((x) => nodeId(x) === id)
  const pluginId = p?.manifest.pluginId ?? id
  const related = (l: Link) =>
    !p?.conflict &&
    (only ? linkId(l) === linkId(only) : owner(l.from) === pluginId || owner(l.to) === pluginId)
  const lifecycle = (title: string, kind: string, part?: string) => (
    <button onClick={() => plan(title, { kind, pluginId, part })}>{title}</button>
  )
  const parts = p?.manifest.parts ?? (id === g.console.pluginId ? g.console.parts : [])
  return (
    <div className="stack">
      <h2>{only ? '当前连接' : (p?.manifest.name ?? id)}</h2>
      {!only && (
        <>
          <code>{pluginId}</code>
          {p && (
            <>
              <Flag pkg={p} />
              {p.conflict &&
                g.packages
                  .filter((x) => x.manifest.pluginId === pluginId)
                  .map((x) => <code key={x.relativePath}>{x.relativePath}</code>)}
              <div className="actions">
                {!p.conflict && (
                  <button className="primary" onClick={() => install(p)}>
                    核对安装与授权
                  </button>
                )}
                {!p.conflict &&
                  (p.enabled
                    ? lifecycle('停用插件', 'disable')
                    : p.trusted && lifecycle('启用插件', 'enable'))}
              </div>
              {p.pendingRestart && <aside>待重启 · 核对信任和启用状态后重启宿主并重新登录。</aside>}
              <dl>
                <dt>发现路径</dt>
                <dd>{p.relativePath}</dd>
                <dt>磁盘版本</dt>
                <dd>{p.manifest.version}</dd>
                <dt>安装版本</dt>
                <dd>{p.installedVersion ?? '未安装'}</dd>
                <dt>加载版本</dt>
                <dd>{p.loadedVersion ?? '—'}</dd>
                <dt>授权</dt>
                <dd>
                  {p.trusted ? p.grants.join('、') || '无' : '未信任'} ·{' '}
                  {p.enabled ? '已启用' : '已停用'} · {p.effective ? '生效' : '未生效'}
                </dd>
                <dt>故障</dt>
                <dd>{p.fault || '无'}</dd>
              </dl>
              <details>
                <summary>来源与摘要</summary>
                {p.manifest.source}
                <code>{p.digest}</code>安装摘要 <code>{p.installedDigest}</code>
              </details>
            </>
          )}
          {!p && id !== g.console.pluginId && <aside>文件缺失，请恢复文件并重新扫描。</aside>}
          {!p?.conflict &&
            parts.map((part) => {
              const state = p?.parts.find((x) => x.id === part.id)
              return (
                <div key={part.id}>
                  <b>
                    {part.id} · {part.optional ? '可选' : '必需'} {state?.fault}
                  </b>
                  {part.optional &&
                    p?.installed &&
                    lifecycle(
                      state?.enabled ? '停用部件' : '启用部件',
                      state?.enabled ? 'disable' : 'enable',
                      part.id,
                    )}
                  {part.ports.map((x) => (
                    <button
                      className="plain"
                      key={x.id}
                      onClick={() => pick(id + '/' + part.id + '/' + x.id)}
                    >
                      {x.direction === 'input' ? '输入' : '输出'} · {x.contract} · {x.id}
                    </button>
                  ))}
                </div>
              )
            })}
        </>
      )}
      {g.bindings.filter(related).map(({ from, to }) => (
        <div key={from + to}>
          <code>{linkId({ from, to })}</code>
          {(!live(g, from) || !live(g, to)) && <div className="warn">已绑定，未生效</div>}
          <div className="actions">
            <button onClick={() => plan('确认断开', { kind: 'disconnect', from, to })}>断开</button>
            <button onClick={() => rewire({ from, to }, from)}>改接输入</button>
            <button onClick={() => rewire({ from, to }, to)}>改接输出</button>
          </div>
        </div>
      ))}
      {g.retainedBindings.filter(related).map(({ from, to, reason: r }) => (
        <div key={from + to}>
          保留的选择 · 未生效，占用自动连接名额 · {reason(r)}
          <code>{linkId({ from, to })}</code>
          <button onClick={() => plan('释放选择', { kind: 'disconnect', from, to })}>释放选择</button>
        </div>
      ))}
      {g.detached.filter(related).map(({ from, to }) => (
        <div key={from + to}>
          已主动断开 <code>{linkId({ from, to })}</code>
          <button onClick={() => plan('确认连接', { kind: 'connect', from, to })}>重新连接</button>
        </div>
      ))}
      {!only && p?.installed && !p.conflict && (
        <div className="actions">
          {lifecycle('撤回授权', 'revoke')}
          {lifecycle('卸载插件', 'uninstall')}
        </div>
      )}
    </div>
  )
}
