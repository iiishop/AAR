// The same entry can serve several contributions.
export async function mount(root, host) {
  const strip = document.createElement('div')
  strip.className = 'strip'
  strip.setAttribute('aria-hidden', 'true')
  function paint(count, hue = 232) {
    strip.replaceChildren(...Array.from({ length: count }, (_, i) => {
      const swatch = document.createElement('span')
      swatch.style.background = 'hsl(' + (hue + 86 * i / count) + ' 73% 68%)'
      return swatch
    }))
  }

  if (host.context.kind === 'settings') {
    root.innerHTML = '<label>色块数量 <output></output><input type="range" min="3" max="12"></label>'
    root.append(strip)
    const input = root.querySelector('input')
    const render = () => {
      const { values, writable } = host.settings.state
      input.disabled = !writable
      input.value = values.count ?? 6
      root.querySelector('output').value = values.count ?? '默认 6'
      paint(input.valueAsNumber)
    }
    input.oninput = () => host.settings.setField('count', input.valueAsNumber)
    render()
    return host.subscribe(event => {
      if (event.type === 'settings-state') render()
    })
  }

  const result = await host.ports.query({
    operation: 'get',
    targetPort: host.context.pluginId + '/main/edit',
  })
  const count = Math.max(3, Math.min(12, result.values?.count ?? 6))
  root.innerHTML = '<button>切换配色</button><output aria-live="polite"></output>'
  root.prepend(strip)
  let index = 0
  function show() {
    paint(count, [232, 152, 328][index])
    root.querySelector('output').value = ['鸢尾', '薄荷', '晚霞'][index] + ' · ' + count + ' 色'
  }
  root.querySelector('button').onclick = () => {
    index = (index + 1) % 3
    show()
  }
  show()
}
