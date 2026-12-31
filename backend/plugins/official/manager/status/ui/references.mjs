const fields = { key: '唯一键', provider: '提供方', referenceId: '引用 ID', label: '名称' }
const keys = Object.keys(fields)

export function references({ el, line, action, panel, run, writable }) {
  let config,
    base,
    rows = []
  const list = el('div')
  const conflict = el('aside')
  const hint = el('span', '请填写全部字段，唯一键不能重复。')
  const empty = el('p')
  const add = action('添加引用', () => {
    rows.push({ key: '', provider: '', referenceId: '', label: '' })
    change()
    draw()
    list.lastChild.querySelector('input').focus()
  })
  const save = action('保存配置', () => run('save-credentials', { credentials: rows }), 'primary')
  const discard = action('放弃草稿', () => reset(config))
  const actions = line(save, discard, hint)
  const node = el(
    'section',
    line(el('h2', '凭据引用'), add),
    el('p', '只填写外部凭据的标识，请勿输入密钥或密码。保存会替换整份引用列表。'),
    conflict,
    list,
    empty,
    actions,
  )
  add.hidden = !writable
  function change() {
    base ??= config.revision
    panel.setDirty(true, JSON.stringify({ base, rows }))
    validate()
  }
  function validate() {
    const invalid =
      rows.some((row) => keys.some((k) => !row[k].trim())) ||
      new Set(rows.map((r) => r.key)).size !== rows.length
    hint.hidden = !invalid
    save.disabled = invalid || base !== config.revision
    actions.hidden = base === undefined
    add.disabled = rows.length >= 256
    empty.hidden = rows.length > 0
    empty.textContent = base === undefined ? '暂无凭据引用' : '保存后将清空全部引用。'
    conflict.hidden = base === undefined || base === config.revision
  }
  function draw() {
    list.replaceChildren()
    for (const row of rows) {
      const group = line()
      for (const key of keys) {
        const input = el('input')
        input.value = row[key]
        input.maxLength = 256
        input.required = true
        input.readOnly = !writable
        input.autocomplete = 'off'
        input.oninput = () => {
          row[key] = input.value
          change()
        }
        group.append(el('label', fields[key], input))
      }
      if (writable)
        group.append(
          action('移除引用', () => {
            rows = rows.filter((r) => r !== row)
            change()
            draw()
          }),
        )
      list.append(group)
    }
    validate()
  }
  function reset(next) {
    config = next
    rows = next.credentials.map((c) => ({ ...c }))
    base = undefined
    panel.setDirty(false)
    draw()
  }
  function sync(next) {
    // Restore only after a fresh, authorized snapshot. Never replay a save.
    if (!config && writable && panel.draft) {
      const saved = JSON.parse(panel.draft)
      base = saved.base
      rows = saved.rows
      config = next
      draw()
      change()
    }
    if (base === undefined) return reset(next)
    config = next
    validate()
    if (conflict.hidden) return
    const remote = el(
      'table',
      el('thead', el('tr', ...keys.map((k) => el('th', fields[k])))),
      el('tbody', ...config.credentials.map((c) => el('tr', ...keys.map((k) => el('td', c[k]))))),
    )
    conflict.replaceChildren(
      '草稿基于修订 ' + base + '，当前服务端修订 ' + config.revision,
      config.credentials.length ? remote : el('p', '服务端暂无引用。'),
      line(
        action('使用服务端版本', () => reset(config)),
        action('保留草稿并更新基准', () => {
          base = config.revision
          change()
        }),
      ),
    )
  }
  return { node, reset, sync }
}
