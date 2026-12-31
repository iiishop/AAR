import { references } from './references.mjs'

function el(tag, ...children) {
  const node = document.createElement(tag)
  node.append(...children)
  return node
}
function action(label, click, style = '') {
  const button = el('button', label)
  button.type = 'button'
  button.className = style
  button.onclick = click
  return button
}
function details(title, ...children) {
  return el('details', el('summary', title), ...children)
}
function line(...children) {
  const node = el('div', ...children)
  node.className = 'line'
  return node
}
const reasons = {
  permission: '缺少授权',
  untrusted: '未信任或包已变化',
  not_installed: '尚未安装',
  plugin_disabled: '插件已停用',
  part_disabled: '部件已停用',
  inactive: '部件未生效',
  conflict: '同一标识存在多个包',
  detached: '已断开',
  unbound: '尚未连接',
  disabled: '已停用',
  startup_cycle: '启动依赖成环',
  ambiguous: '需手动选择连接',
  distribution_invalid: '发行配置无效，请检查路径与文件后重启。',
}
function describe(error) {
  const code = error?.message ?? error
  if (error?.details?.cycle) return '启动依赖成环，未应用 · ' + error.details.cycle.join(' → ')
  return (
    {
      permission: '权限或连接不足，请在宿主恢复中核对。',
      invalid_request: '请求未通过校验，请检查输入与连接。',
      revision_conflict: '配置已变化，本次未写入。请核对最新修订。',
      change_id_reused: '变更标识已使用，请刷新核对。',
      subject_changed: '主体已变更，请重新打开。',
      busy: '宿主正在处理其他操作，请稍后重试。',
      untrusted: '请先核对安装与授权。',
    }[code] ?? '结果未确认，请刷新状态核对。'
  )
}
function ports({ ports, contributions }, open) {
  const table = el(
    'table',
    el('thead', el('tr', ...['方向', '契约', '数量范围', '当前贡献'].map((t) => el('th', t)))),
  )
  const body = el('tbody')
  for (const port of ports) {
    const links = contributions.filter((c) => c.contract === port.contract)
    const cell = el('td')
    for (const c of links)
      cell.append(
        details(
          c.label,
          el('code', c.id),
          action('打开' + c.label, () => open(c.id), 'link'),
        ),
      )
    if (!links.length) cell.append(port.direction === 'input' ? '暂无贡献' : '—')
    body.append(
      el(
        'tr',
        el('td', port.direction === 'input' ? '输入' : '输出'),
        el('td', port.contract),
        el('td', port.min + ' – ' + (port.max ?? '不限')),
        cell,
      ),
    )
  }
  table.append(body)
  return el('section', el('h2', '管理端口'), table)
}

export function mount(root, host) {
  const { navigation, panel, context } = host
  const writable = context.hostInputs?.includes(context.pluginId + '/main/statusCommand')
  let busy = false,
    queued = false,
    disposed = false,
    snapshot
  const notice = el('div')
  notice.setAttribute('role', 'status')
  const summary = el('header')
  const panels = el('section')
  const config = el('section')
  let dismissLossPrompt, showingReceipt
  const credentials = references({
    el,
    line,
    action,
    panel,
    run,
    writable,
    onDirtyChange: () => {
      dismissLossPrompt?.()
      if (showingReceipt) report('')
    },
  })
  const bottom = el('div')
  const content = el('fieldset', summary, el('main', panels, config), credentials.node, bottom)
  const recovery = action('打开宿主恢复', () => navigate(navigation.openRecovery))
  const scan = action('重新扫描', () => run('rescan'), 'primary')
  const toolbar = line(
    notice,
    el(
      'div',
      recovery,
      action('刷新状态', () => run()),
      scan,
    ),
  )
  scan.hidden = !writable
  root.replaceChildren(toolbar, content)
  function report(text, warning = false, submitted = false) {
    showingReceipt = submitted
    notice.textContent = text
    notice.className = warning ? 'warning' : ''
    if (warning || submitted) notice.scrollIntoView({ block: 'nearest' })
  }
  async function navigate(fn) {
    try {
      await fn()
    } catch (error) {
      report(describe(error), true)
    }
  }
  let settingsDirty = context.settingsDirty
  // These controls are rebuilt from the authoritative snapshot. Local actions
  // (including cancel) and credential inputs stay available during a read.
  function commandButton(label, click, style) {
    const button = action(label, click, style)
    button.dataset.command = ''
    return button
  }
  function confirmAction(button, text, apply) {
    function dismiss() {
      button.disabled = busy
      prompt.replaceWith(button)
      if (dismissLossPrompt === dismiss) dismissLossPrompt = undefined
    }
    function cancel() {
      dismiss()
      button.focus()
    }
    const back = action('取消', cancel)
    const prompt = line(
      el('div', text),
      back,
      commandButton('确认' + button.textContent, apply, 'danger'),
    )
    prompt.classList.add('confirmAction')
    prompt.onkeydown = (event) => {
      if (event.key === 'Escape') cancel()
    }
    button.replaceWith(prompt)
    back.focus()
    return dismiss
  }
  function leave(button, safe, apply) {
    const lost = [credentials.dirty && '凭据引用', safe && settingsDirty && '插件设置'].filter(Boolean)
    if (!lost.length) return apply()
    dismissLossPrompt?.()
    dismissLossPrompt = confirmAction(button, '将丢弃未保存的' + lost.join('和') + '。', apply)
  }
  function render(data) {
    dismissLossPrompt = undefined
    const { status, panels: catalog, gaps, conflicts } = data
    const current = status.config
    const paths = details(
      '运行详情',
      el(
        'dl',
        ...[
          [
            '扫描位置',
            status.pluginsPath + (status.pluginsDirectoryExists ? ' · 目录存在' : ' · 目录不存在'),
          ],
          ['数据库', status.databasePath],
          ['主体 ID', status.subjectId],
        ].flatMap(([key, value]) => [el('dt', key), el('dd', value)]),
      ),
    )
    const list = catalog.panels
    const active = list.filter((p) => p.active).length
    summary.replaceChildren(
      line(
        el('strong', status.ready ? '宿主就绪' : '宿主降级'),
        el('span', active + ' / ' + list.length + ' 个面板可用'),
        el('span', '配置修订 ' + current.revision),
        paths,
      ),
    )
    if (!writable) summary.append(el('aside', '只读 · 管理端口未连接或未授权'))
    for (const d of status.diagnostics) summary.append(el('aside', reasons[d.code] ?? d.message))
    for (const g of gaps)
      summary.append(el('aside', g.port + ' 缺 ' + g.missing + ' · ' + (reasons[g.reason] ?? g.reason)))
    for (const c of conflicts)
      summary.append(el('aside', '包冲突 · ' + c.pluginId + ' · ' + c.relativePath))
    panels.replaceChildren(el('h2', '管理面板'))
    for (const p of [...list].sort((a, b) => Number(a.active) - Number(b.active))) {
      const label = p.active ? '已加载' : p.fault ? '加载失败' : (reasons[p.reason] ?? '未加载')
      const name = details(p.label, el('code', p.panelId))
      const state = el('span', label)
      state.className = p.active ? 'ok' : ''
      const row = line(name, state)
      const verify = ['permission', 'not_installed', 'untrusted', 'inactive'].includes(p.reason)
      if (verify)
        row.append(action('核对安装与授权', () => navigate(() => navigation.reviewPlugin(p.pluginId))))
      else if (!p.active && writable && p.reason !== 'conflict')
        row.append(
          commandButton(p.enabled ? '重试加载' : '启用', () =>
            run('toggle-panel', { panelId: p.panelId, enabled: true }),
          ),
        )
      if (writable && p.enabled && (p.active || !p.reason)) {
        const disable = () => run('toggle-panel', { panelId: p.panelId, enabled: false })
        const button = commandButton('停用', () =>
          p.panelId === context.target ? leave(button, false, disable) : disable(),
        )
        row.append(button)
      }
      panels.append(el('article', row))
      if (p.fault) panels.append(el('aside', p.fault))
    }
    config.replaceChildren(
      el('h2', '配置恢复'),
      el('p', '上次可用修订　', el('b', current.lastKnownGoodRevision ?? '—')),
    )
    if (writable) {
      const safe = commandButton('开启安全模式', () =>
        leave(safe, true, () => run('set-safe-mode', { enabled: true })),
      )
      const restore = commandButton('恢复上次可用配置', () =>
        confirmAction(
          restore,
          '将修订 ' + current.lastKnownGoodRevision + ' 重新发布为新配置，覆盖当前配置。',
          () => run('restore-last-good', { confirm: true }),
        ),
      )
      restore.disabled =
        current.lastKnownGoodRevision == null || !status.recoveryActions.includes('restore-last-good')
      safe.disabled = !status.recoveryActions.includes('safe-mode')
      config.append(line(safe, restore))
    }
    credentials.sync(current)
    bottom.replaceChildren(ports(data.ports, (id) => navigate(() => navigation.openContribution(id))))
  }

  // Serialize context notifications with the write and its authoritative read-back.
  async function run(operation, payload, passive = false) {
    if (disposed) return
    if (busy) {
      if (!operation) queued = true
      return
    }
    busy = true
    // Passive snapshots must not blur a focused editor or interrupt composition.
    content.disabled = !passive
    if (passive) {
      for (const button of content.querySelectorAll('[data-command]')) button.disabled = true
      credentials.setRefreshing(true)
    }
    scan.disabled = true
    const previousRevision = snapshot?.status.config.revision
    if (!passive) report(operation ? '正在提交…' : '正在读取…')
    let minimum = previousRevision ?? 0
    let failure,
      accepted = false
    if (operation) {
      try {
        const params = { contract: 'Host.Status.Command', operation }
        if (operation !== 'rescan')
          Object.assign(params, {
            payload,
            expectedSubjectId: context.subjectId,
            expectedRevision: snapshot.status.config.revision,
            changeId: crypto.randomUUID(),
          })
        const receipt = await host.ports.command(params)
        if (disposed) return
        accepted = true
        if (operation === 'save-credentials') {
          minimum = receipt.revision
          credentials.reset(receipt)
        }
      } catch (error) {
        if (disposed) return
        failure = describe(error)
        if (error.details?.current?.revision >= minimum) {
          minimum = error.details.current.revision
          credentials.sync(error.details.current)
        }
      }
    }
    try {
      do {
        queued = false
        const data = await host.ports.query({ contract: 'Host.Status.Query', operation: 'snapshot' })
        if (disposed) return
        if (data.status.subjectId !== context.subjectId) throw new Error('subject_changed')
        if (data.status.config.revision < minimum) throw new Error('revision_conflict')
        minimum = data.status.config.revision
        snapshot = data
      } while (queued)
      render(snapshot)
      content.disabled = false
      if (!passive || previousRevision !== snapshot.status.config.revision)
        report(
          failure ??
            (accepted
              ? operation === 'rescan'
                ? '已重新扫描'
                : '已提交 · 当前修订 ' + snapshot.status.config.revision
              : '状态已更新'),
          !!failure,
          accepted,
        )
    } catch (error) {
      content.disabled = true
      content.hidden = true
      report((accepted ? '已提交，状态待核对。' : (failure ?? '')) + describe(error), true)
    } finally {
      content.hidden = content.disabled
      if (passive) credentials.setRefreshing(false)
      scan.disabled = false
      busy = false
    }
  }
  const unsubscribe = host.subscribe((event) => {
    if (event.type === 'context-update') {
      settingsDirty = event.context.settingsDirty
      void run(undefined, undefined, true)
    }
  })
  void run()
  return () => {
    disposed = true
    unsubscribe()
  }
}
