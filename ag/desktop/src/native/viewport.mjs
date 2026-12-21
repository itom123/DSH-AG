// These three functions also ship in the pinned image clients. All distances
// are CSS pixels inside the scrollport, never screen or toolbar coordinates.
export function imageFit(width, height, naturalWidth, naturalHeight) {
  if (!(naturalWidth > 0 && naturalHeight > 0 && width > 0 && height > 0)) return 1
  return Math.min(1, width / naturalWidth, height / naturalHeight)
}

export function pinImagePoint(node, surface, clientX, clientY) {
  const bounds = node.getBoundingClientRect()
  const old = surface.getBoundingClientRect()
  if (!(old.width > 0 && old.height > 0)) return () => {}
  const clamp = (n, max) => Math.min(max, Math.max(0, n))
  const x = clientX ?? bounds.left + node.clientLeft + node.clientWidth / 2
  const y = clientY ?? bounds.top + node.clientTop + node.clientHeight / 2
  const fx = clamp((x - old.left) / old.width, 1)
  const fy = clamp((y - old.top) / old.height, 1)
  return () => {
    // Re-read after layout. Margins change discontinuously when an axis
    // changes between centred and scrollable, including while zooming out.
    const next = surface.getBoundingClientRect()
    node.scrollLeft = clamp(
      node.scrollLeft + next.left + fx * next.width - x,
      node.scrollWidth - node.clientWidth
    )
    node.scrollTop = clamp(
      node.scrollTop + next.top + fy * next.height - y,
      node.scrollHeight - node.clientHeight
    )
  }
}

// Inline lightbox and AG diagrams have no native zoom controller. Do not
// attach this to document previews, which already have DSH pan and controls.
export function bindImageViewport(node, surface, width, height, changed) {
  let scale = 1,
    fitted = true,
    drag,
    previous
  const fit = () => imageFit(node.clientWidth, node.clientHeight, width, height)
  function zoom(value, x, y) {
    if (!node.clientWidth || !node.clientHeight) return
    const restore = pinImagePoint(node, surface, x, y)
    fitted = value === 'fit'
    scale = fitted ? fit() : Math.max(Math.min(0.25, fit()), Math.min(5, value))
    surface.style.width = width * scale + 'px'
    surface.style.height = height * scale + 'px'
    if (fitted) {
      node.scrollLeft = 0
      node.scrollTop = 0
    } else restore()
    previous = [node.clientWidth, node.clientHeight]
    changed(scale)
  }
  const resize = () => {
    if (!node.clientWidth || !node.clientHeight) return
    if (!previous || fitted) return zoom('fit')
    const [w, h] = previous
    // Track the previous centre only on axes that used to overflow.
    node.scrollLeft += Math.min(w, width * scale) / 2 - node.clientWidth / 2
    node.scrollTop += Math.min(h, height * scale) / 2 - node.clientHeight / 2
    previous = [node.clientWidth, node.clientHeight]
  }
  const wheel = event => {
    event.preventDefault()
    event.stopPropagation()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientHeight : 1
    const amount = Math.max(-40, Math.min(40, event.deltaY * unit))
    if (amount) zoom(scale * Math.exp(-amount * 0.01), event.clientX, event.clientY)
  }
  const down = event => {
    if (
      event.button !== 0 ||
      event.isPrimary === false ||
      (node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)
    )
      return
    event.preventDefault()
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY }
    node.setPointerCapture(drag.id)
  }
  const end = event => {
    if (!drag || (event && drag.id !== event.pointerId)) return
    if (node.hasPointerCapture(drag.id)) node.releasePointerCapture(drag.id)
    drag = undefined
  }
  const move = event => {
    if (!drag || drag.id !== event.pointerId) return
    if (!event.buttons) return end(event)
    node.scrollLeft += drag.x - event.clientX
    node.scrollTop += drag.y - event.clientY
    drag.x = event.clientX
    drag.y = event.clientY
  }
  const step = command => zoom(command === '+' ? scale * 1.25 : command === '-' ? scale / 1.25 : command)
  const key = event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'Home') zoom('fit')
    else if (event.key === '0') zoom(1)
    else if (event.key === '+' || event.key === '=') step('+')
    else if (event.key === '-') step('-')
    else return
    event.preventDefault()
    event.stopPropagation()
  }
  const events = {
    wheel,
    pointerdown: down,
    pointermove: move,
    pointerup: end,
    pointercancel: end,
    lostpointercapture: end,
    keydown: key
  }
  for (const [name, fn] of Object.entries(events)) node.addEventListener(name, fn, { passive: false })
  const watcher = new ResizeObserver(resize)
  watcher.observe(node)
  zoom('fit')
  return {
    step,
    dispose() {
      end()
      watcher.disconnect()
      for (const [name, fn] of Object.entries(events)) node.removeEventListener(name, fn)
    }
  }
}
