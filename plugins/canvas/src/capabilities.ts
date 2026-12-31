import {
  ArrowDownToLine,
  ArrowUpFromLine,
  BookOpen,
  Database,
  FilePenLine,
  LayoutDashboard,
  PanelsTopLeft,
  SlidersHorizontal,
  SquareTerminal,
  Radio,
  Inbox,
  CircleHelp,
  type LucideIcon,
} from 'lucide-react'
import type { Manifest, Port } from './graph'

type Capability = { icon: LucideIcon; short: string; description: string }
const panel = { icon: LayoutDashboard, short: '管理面板', description: '显示管理面板' }
const page = { icon: SlidersHorizontal, short: '设置页', description: '提供设置页' }
const read = { icon: BookOpen, short: '读取设置', description: '读取此插件的设置' }
const write = { icon: FilePenLine, short: '保存设置', description: '保存此插件的设置' }
const edit = { icon: Database, short: '读写本插件设置', description: '读写此插件的设置' }
const pluginsRead = {
  icon: BookOpen,
  short: '读取插件图',
  description: '读取插件目录、授权、连接和布局',
}
const pluginsManage = {
  icon: Database,
  short: '管理插件',
  description: '暂存插件、扫描目录、修改连接与布局、启停插件、撤权和卸载',
}
const statusRead = {
  icon: BookOpen,
  short: '读取宿主状态',
  description: '读取宿主配置、凭据引用、本地路径和面板状态',
}
const statusManage = {
  icon: Database,
  short: '管理宿主',
  description: '重新扫描、启停面板、替换凭据引用、切换安全模式和恢复配置（可读取配置回执）',
}
const unknown = { icon: CircleHelp, short: '用途未知', description: '未声明对应端口，权限用途未知' }
const events = {
  input: { icon: Inbox, short: '接收插件事件', description: '接收相连插件的事件数据' },
  output: { icon: Radio, short: '向相连插件发事件', description: '向相连插件发送事件数据' },
}

export function portDisplay(contract: string) {
  switch (contract) {
    case 'Host.Plugins.Query':
      return pluginsRead
    case 'Host.Plugins.Command':
      return pluginsManage
    case 'Manager.UI.Panel':
      return panel
    case 'Manager.UI.SettingsPage':
      return page
    case 'Host.Status.Query':
      return statusRead
    case 'Host.Status.Command':
      return statusManage
    case 'Host.Management.Query':
      return read
    case 'Host.Management.Command':
      return write
    default:
      return { icon: Radio, short: contract }
  }
}

function scope(port: Port): Capability {
  const input = port.direction === 'input'
  if (input && port.contract === 'Host.Plugins.Query') return pluginsRead
  if (input && port.contract === 'Host.Plugins.Command') return pluginsManage
  if (input && port.contract === 'Host.Status.Query') return statusRead
  if (input && port.contract === 'Host.Status.Command') return statusManage
  if (input && port.contract === 'Host.Management.Query') return read
  if (input && port.contract === 'Host.Management.Command') return write
  if (!input && port.contract === 'Manager.UI.SettingsPage') return page
  if (!input && port.contract === 'Manager.UI.Panel') return panel
  if (port.interaction === 'event') return events[port.direction]
  const [icon, description]: [LucideIcon, string] =
    port.interaction === 'query'
      ? [input ? ArrowUpFromLine : ArrowDownToLine, input ? '响应数据查询' : '查询相连插件的数据']
      : port.interaction === 'command'
        ? [SquareTerminal, input ? '接受操作指令' : '向相连插件发送指令']
        : [PanelsTopLeft, input ? '接收界面内容' : '提供界面内容']
  return { icon, short: description, description }
}

export function purpose(port: Port) {
  return scope(port).description
}

export function permissionKeys(manifest: Manifest) {
  return [...new Set(manifest.permissions)]
}

export function permissions(manifest: Manifest) {
  const keys = permissionKeys(manifest)
  const ports = manifest.parts.flatMap((part) => part.ports)
  return keys.map((key, index) => {
    const group = ports.filter((p) => p.permission === key)
    const distinct = new Map(group.map(scope).map((value) => [value.description, value]))
    if (key === 'ui.execute')
      distinct.set(key, {
        icon: SquareTerminal,
        short: '运行界面脚本',
        description: '运行插件提供的界面脚本',
      })
    if (distinct.has(read.description) && distinct.has(write.description)) {
      distinct.delete(write.description)
      distinct.set(read.description, edit)
    }
    const items = distinct.size ? [...distinct.values()] : [unknown]
    const name = keys.length > 1 ? '权限 ' + (index + 1) + ' · ' : ''
    return {
      key,
      items,
      name,
      combined: group.length > 1,
      label: name + items.map((x) => x.description).join('、'),
      contracts: [...new Set(group.map((p) => p.contract))],
    }
  })
}
