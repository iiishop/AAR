import { createRoot } from 'react-dom/client'
import { Canvas } from './Canvas'
import { useLayout } from './Layout'
import { useHost, type Host } from './useHost'
import type { Bridge } from './api'
import '@fontsource-variable/inter/index.css'
import './style.css'

function Workspace({ host }: { host: Host }) {
  const layout = useLayout(host)
  const { panel, context, navigation } = host.bridge
  return (
    <Canvas
      host={host}
      g={host.view!.graph}
      layout={layout}
      title={context.label}
      focus={context.focus}
      setImpacted={panel.setImpacted}
      open={(id) => void navigation.openContribution(id).catch(() => host.run())}
    />
  )
}
function App({ bridge }: { bridge: Bridge }) {
  const host = useHost(bridge)
  if (host.stale)
    return (
      <aside role="alert">
        插件状态待核对，请检查连接与授权。
        <button onClick={() => void host.run()}>重试</button>
        <button onClick={() => void bridge.navigation.openRecovery()}>宿主恢复</button>
      </aside>
    )
  if (!host.view) return <p role="status">正在读取插件目录…</p>
  return <Workspace host={host} />
}
export function mount(root: HTMLElement, bridge: Bridge) {
  const app = createRoot(root)
  app.render(<App bridge={bridge} />)
  return () => app.unmount()
}
