import { fields, keys, compare, resolve, same } from './merge.mjs'

export function references({ el, line, action, panel, run, writable, onDirtyChange }) {
  let config,
    base,
    original,
    rows = [],
    refreshing = false,
    trigger
  const list = el('div')
  const title = el('h2', '凭据引用')
  title.tabIndex = -1
  const marker = el('div')
  const comparison = el('div')
  comparison.className = 'comparison'
  comparison.setAttribute('role', 'group')
  const hint = el('span', '请填写全部字段，唯一键不能重复。')
  const empty = el('p')
  const add = action('添加引用', () => {
    rows.push({ key: '', provider: '', referenceId: '', label: '' })
    changeDraft(true)
    list.lastChild.querySelector('input').focus()
  })
  const save = action(
    '保存配置',
    () => {
      if (base === config.revision && !save.disabled) run('save-credentials', { credentials: rows })
    },
    'primary',
  )
  const discard = action('放弃草稿', () => reset(config))
  const actions = line(save, discard, hint)
  const heading = line(line(title, marker), add)
  const node = el(
    'section',
    heading,
    el('p', '只填写外部凭据的标识，请勿输入密钥或密码。保存会替换整份引用列表。'),
    list,
    empty,
    actions,
  )
  node.id = 'credentials'
  node.onkeydown = (e) => {
    if (trigger && e.key === 'Escape' && !e.isComposing) close(true)
  }
  add.hidden = !writable
  function close(focus = false) {
    comparison.remove()
    trigger?.setAttribute('aria-expanded', 'false')
    if (focus) trigger?.focus()
    trigger = undefined
  }
  function review(change, button) {
    if (trigger === button) return close(true)
    close()
    trigger = button
    button.setAttribute('aria-expanded', 'true')
    const { index, key } = change
    function choose(keep) {
      const next = resolve({ base, original, rows }, config, change, keep)
      if (!next) reset(config)
      else {
        ;({ base, original, rows } = next)
        changeDraft(true)
      }
      title.focus()
    }
    comparison.setAttribute('aria-label', key ? fields[key] + '差异' : '凭据差异')
    let diff
    if (key)
      diff = line(
        el('b', fields[key]),
        '本地',
        el('b', rows[index][key] || '（空）'),
        '服务端',
        el('b', config.credentials[index][key]),
      )
    else if (same(original, config.credentials))
      diff = el('div', '修订 ' + base + ' → ' + config.revision + ' · 凭据引用未变')
    else {
      diff = el('div', config.credentials.length ? '服务端引用' : '服务端引用为空')
      diff.className = 'remote'
      for (const item of config.credentials)
        diff.append(line(...keys.map((k) => el('div', fields[k] + ' ', el('b', item[k])))))
    }
    comparison.replaceChildren(
      diff,
      line(
        action(key ? '保留本地' : '保留草稿并更新基准', () => choose(true)),
        action('使用服务端版本', () => choose(false)),
        action('取消', () => close(true)),
      ),
    )
    if (key) list.children[index].append(comparison)
    else heading.after(comparison)
  }
  function changeDraft(redraw = false) {
    const wasDirty = base !== undefined
    if (base === undefined) {
      base = config.revision
      original = config.credentials
    }
    if (same(rows, config.credentials)) {
      base = original = undefined
      panel.setDirty(false)
    } else panel.setDirty(true, JSON.stringify({ base, original, rows }))
    if (wasDirty !== (base !== undefined)) onDirtyChange()
    if (redraw) draw()
    validate()
  }
  function updateSave() {
    const invalid =
      rows.some((row) => keys.some((k) => !row[k].trim())) ||
      new Set(rows.map((r) => r.key)).size !== rows.length
    hint.hidden = !invalid
    save.disabled = refreshing || invalid || !config || base !== config.revision
  }
  function validate() {
    close()
    updateSave()
    actions.hidden = base === undefined
    add.disabled = rows.length >= 256
    empty.hidden = rows.length > 0
    empty.textContent = base === undefined ? '暂无凭据引用' : '保存后将清空全部引用。'
    marker.replaceChildren()
    for (const button of list.querySelectorAll('button.change')) button.remove()
    if (base === undefined) return
    if (base === config.revision) return marker.append(el('small', '未保存'))
    for (const change of compare(original, rows, config.credentials)) {
      const button = action(change.title, () => review(change, button), 'change')
      button.setAttribute('aria-expanded', 'false')
      const slot = change.key ? list.children[change.index].querySelector('.' + change.key) : marker
      slot.append(button)
    }
  }
  function draw() {
    list.replaceChildren()
    for (const row of rows) {
      const group = line()
      for (const key of keys) {
        const input = el('input')
        input.id = 'credential-' + list.children.length + key
        input.value = row[key]
        input.maxLength = 256
        input.required = true
        input.readOnly = !writable
        input.autocomplete = 'off'
        input.oninput = () => {
          row[key] = input.value
          changeDraft()
        }
        const label = el('label', fields[key])
        label.htmlFor = input.id
        const fieldTitle = el('div', label)
        fieldTitle.className = 'fieldTitle ' + key
        const field = el('div', fieldTitle, input)
        field.className = 'field'
        group.append(field)
      }
      if (writable)
        group.append(
          action('移除引用', () => {
            rows = rows.filter((r) => r !== row)
            changeDraft(true)
          }),
        )
      list.append(group)
    }
  }
  function reset(next) {
    if (base !== undefined) onDirtyChange()
    config = { ...next }
    rows = next.credentials.map((c) => ({ ...c }))
    base = original = undefined
    panel.setDirty(false)
    draw()
    validate()
  }
  function sync(next) {
    if (!config && writable && panel.draft) {
      const saved = JSON.parse(panel.draft)
      base = saved.base
      original = saved.original ?? (base === next.revision ? next.credentials : undefined)
      rows = saved.rows
      config = next
      return changeDraft(true)
    }
    if (config?.revision === next.revision) return
    if (base === undefined) return reset(next)
    config = { ...next }
    changeDraft()
  }
  return {
    node,
    reset,
    sync,
    setRefreshing(value) {
      refreshing = value
      updateSave()
    },
    get dirty() {
      return base !== undefined
    },
  }
}
