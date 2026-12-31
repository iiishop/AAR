type UiBundle = { entry: string; styles?: string[]; root?: string }
export type Field = {
  key: string
  label: string
  type: 'integer' | 'text' | 'boolean'
  required?: boolean
  maxLength?: number
}
export type Contribution = {
  id: string
  contract: string
  label: string
  fault?: string
  renderer?: string
  pluginId: string
  panel?: {
    order?: number
    ui?: UiBundle
    description?: string
    sections?: { title: string; text: string }[]
  }
  page?: { ui?: UiBundle; fields: Field[]; title: string }
}
export type Port = {
  id: string
  direction: 'input' | 'output'
  contract: string
  version: string
  interaction: string
  scope: string
  permission: string
  min: number
  max: number | null
  autoConnect: boolean
  panel?: { title: string; ui?: UiBundle }
  page?: { title: string; ui?: UiBundle }
}
export type Part = { id: string; optional: boolean; ports: Port[] }
export type Manifest = {
  name: string
  pluginId: string
  permissions: string[]
  runtime: string
  source: string
  version: string
  parts: Part[]
}
export type Package = {
  relativePath: string
  groupPath: string
  manifest: Manifest
  digest: string
  installedDigest: string | null
  installedVersion: string | null
  loadedVersion: string | null
  enabled: boolean
  installed: boolean
  effective: boolean
  trusted: boolean
  conflict: boolean
  grants: string[]
  pendingRestart: boolean
  fault: string | null
  parts: { id: string; enabled: boolean; effective: boolean; fault: string | null }[]
}
export type Upload = Pick<Package, 'manifest' | 'digest' | 'conflict'> & {
  targetPath: string
  stageId: string
}
export type Link = { from: string; to: string }
export type Graph = {
  subjectId: string
  revision: number
  console: Pick<Manifest, 'pluginId' | 'parts'>
  packages: Package[]
  absent: { pluginId: string; installedVersion: string }[]
  bindings: Link[]
  retainedBindings: (Link & { reason: string })[]
  detached: Link[]
  compatibility: (Link & { reason: string | null })[]
  gaps: { port: string; missing: number; reason: string }[]
  diagnostics: { code: string; message: string }[]
}
export type Action = {
  kind: string
  part?: string
  pluginId?: string
  grants?: string[]
  digest?: string
  stageId?: string
  from?: string
  to?: string
}
export type Point = { x: number; y: number }
export type Layout = {
  subjectId: string
  revision: number
  nodes: Record<string, Point>
  viewport: Point & { zoom: number }
}
export const edit = (g: Pick<Graph, 'subjectId' | 'revision'>) => ({
  expectedSubjectId: g.subjectId,
  expectedRevision: g.revision,
  changeId: crypto.randomUUID(),
})
export const linkId = (l: Link) => l.from + ' → ' + l.to
export const nodeId = (p: Package) =>
  p.conflict ? 'conflict/' + p.relativePath : p.manifest.pluginId
export const owner = (key: string) => key.split('/')[0]
export const setting = 'Manager.UI.SettingsPage'
export function endpoints(g: Graph) {
  const ports = new Map<string, Port>()
  for (const item of [g.console, ...g.packages.filter((p) => !p.conflict).map((p) => p.manifest)])
    for (const part of item.parts)
      for (const port of part.ports) ports.set([item.pluginId, part.id, port.id].join('/'), port)
  return ports
}
export function live(g: Graph, key: string) {
  const [id, part] = key.split('/')
  return (
    id === g.console.pluginId ||
    g.packages.some(
      (p) =>
        p.manifest.pluginId === id &&
        !p.conflict &&
        p.parts.some((x) => x.id === part && x.effective),
    )
  )
}
export const reasons: Record<string, string> = {
  not_installed: '尚未安装',
  untrusted: '尚未信任或摘要已变化',
  permission: '缺少授权',
  disabled: '面板已停用',
  plugin_disabled: '插件已停用',
  part_disabled: '部件已停用',
  inactive: '部件未生效',
  unbound: '尚未连接',
  detached: '已主动断开',
  conflict: '同一 ID 或目标目录冲突',
  startup_cycle: '启动依赖成环',
  not_authorized: '未启用或未授权',
  ambiguous: '多个候选，请手动选择',
  port_missing: '端口缺失',
  connected: '已连接',
  capacity: '容量已满，请先选择要改接的线',
  revision_conflict: '修订冲突，未应用',
  digest_changed: '摘要已变化，请重新核对',
  stage_read_failed: '读取失败，未安装。请检查后重选',
  stage_unconfirmed: '暂存未确认，未安装。请重选文件夹',
  invalid_stage: '暂存失效，请重新选择',
  invalid_manifest: '清单无效，请检查格式与字段',
  package_limit: '包超限，最多 16 MiB、256 项、32 层，清单限 128 KiB',
  incomplete_package: '包文件不完整',
  invalid_path: '路径不合法',
  handler_fault: '处理器故障',
  port_unbound: '通路已断开',
  page_unavailable: '页面暂不可用',
}
export function reason(key: string) {
  return Object.hasOwn(reasons, key) ? reasons[key] : key
}
export function mismatch(
  g: Graph,
  ports: Map<string, Port>,
  start: string,
  end: string,
  replace?: Link,
) {
  const a = ports.get(start),
    b = ports.get(end)
  if (!a || !b) return '端口缺失'
  if (a.direction === b.direction) return '方向相同，请选择另一侧'
  if (a.contract !== b.contract) return '契约不符'
  if (a.interaction !== b.interaction) return '交互方式不符'
  if (a.scope !== b.scope) return '作用域不符'
  const [from, to] = a.direction === 'output' ? [start, end] : [end, start]
  if (g.bindings.some((x) => x.from === from && x.to === to)) return '已连接'
  const pair = g.compatibility.find((x) => x.from === from && x.to === to)
  if (!pair) return '无可用候选'
  const why = pair.reason
  if (why === 'version') return '版本不符 ' + a.version + ' / ' + b.version
  if (why === 'permission')
    return (
      [start, end]
        .flatMap((key) => {
          const p = g.packages.find((x) => x.manifest.pluginId === owner(key))
          if (!p) return []
          const permission = ports.get(key)!.permission
          return !p.trusted || !p.enabled || !p.grants.includes(permission)
            ? [owner(key) + ' 未启用或缺少 ' + permission]
            : []
        })
        .join('、') || '部件未启用'
    )
  if (why && !['manual_only', 'reserved', 'detached', 'capacity'].includes(why)) return reason(why)
  for (const key of [start, end]) {
    const used = g.bindings.filter(
      (l) => (l.from === key || l.to === key) && (!replace || linkId(l) !== linkId(replace)),
    )
    if (used.length >= (ports.get(key)!.max ?? Infinity))
      return reason('capacity') + ' · ' + used.map(linkId).join('、')
  }
  return ''
}
