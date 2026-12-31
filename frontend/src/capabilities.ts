import type { Manifest, Port } from './graph'

// Describe the declared port direction, not a promise that an event will fire.
export function purpose(port: Port) {
  const input = port.direction === 'input'
  if (input && port.contract === 'Host.Management.Query') return '读取此插件的设置'
  if (input && port.contract === 'Host.Management.Command') return '保存此插件的设置'
  if (!input && port.contract === 'Manager.UI.SettingsPage') return '提供设置页'
  if (!input && port.contract === 'Manager.UI.Panel') return '显示管理面板'
  switch (port.interaction) {
    case 'event':
      return input ? '接收相连插件的事件数据' : '向相连插件发送事件数据'
    case 'query':
      return input ? '响应数据查询' : '查询相连插件的数据'
    case 'command':
      return input ? '接受操作指令' : '向相连插件发送指令'
    default:
      return input ? '接收界面内容' : '提供界面内容'
  }
}

export function permissions(manifest: Manifest) {
  const ports = manifest.parts.flatMap((part) => part.ports)
  return manifest.permissions.map((key, index) => {
    const group = ports.filter((p) => p.permission === key)
    const hasInput = (contract: string) =>
      group.some((p) => p.direction === 'input' && p.contract === contract)
    const both = hasInput('Host.Management.Query') && hasInput('Host.Management.Command')
    const actions = new Set(
      group.map((p) =>
        both &&
        p.direction === 'input' &&
        ['Host.Management.Query', 'Host.Management.Command'].includes(p.contract)
          ? '读写此插件的设置'
          : purpose(p),
      ),
    )
    const scope = [...actions].join('、') || '未声明对应端口，权限用途未知'
    const name = manifest.permissions.length > 1 ? '权限 ' + (index + 1) + ' · ' : ''
    return {
      key,
      combined: group.length > 1,
      label: name + scope,
      contracts: [...new Set(group.map((p) => p.contract))],
    }
  })
}
