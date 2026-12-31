export async function mount(root, host) {
  const { status } = await host.ports.query({ contract: 'Host.Status.Query', operation: 'snapshot' })
  root.textContent = status.ready ? '宿主运行正常' : '宿主需要恢复'
}
