// Pure comparison shared at build time with recovery. No panel or host access.
export const fields = { key: '唯一键', provider: '提供方', referenceId: '引用 ID', label: '名称' }
export const keys = Object.keys(fields)

export function same(a, b) {
  return a?.length === b.length && a.every((row, i) => keys.every((k) => row[k] === b[i][k]))
}

export function compare(original, rows, remote) {
  if (same(original, remote)) return [{ title: '配置已更新' }]
  // A renamed key, changed membership/order or legacy draft has no reliable
  // one-to-one mapping. Keep the whole-list choice explicit in that case.
  if (
    !original ||
    [rows, remote].some(
      (list) => list.length !== original.length || list.some((row, i) => row.key !== original[i].key),
    )
  )
    return [{ title: '引用已更新' }]

  const changes = []
  remote.forEach((row, index) => {
    for (const key of keys) {
      const initial = original[index][key],
        local = rows[index][key]
      if (initial === row[key] || local === row[key]) continue
      changes.push({ index, key, title: fields[key] + (initial === local ? '已更新' : '冲突') })
    }
  })
  return changes.length ? changes : [{ title: '引用已更新' }]
}

export function resolve(draft, current, change, keep) {
  const remote = current.credentials
  const { index, key } = change
  if (!key) return keep ? { base: current.revision, original: remote, rows: draft.rows } : undefined
  const accept = (list) => list.map((row, i) => (i === index ? { ...row, [key]: remote[i][key] } : row))
  const rows = keep ? draft.rows : accept(draft.rows)
  if (same(rows, remote)) return
  const original = accept(draft.original)
  // A choice acknowledges only this field. Never advance past another pending difference.
  if (compare(original, rows, remote).some((c) => c.key)) return { base: draft.base, original, rows }
  return { base: current.revision, original: remote, rows }
}
