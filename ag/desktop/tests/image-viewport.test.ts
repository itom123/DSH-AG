import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Script } from 'node:vm'

const { supportEntries } = await import(new URL('../scripts/workbench-ui.mjs', import.meta.url).href)
const { bindImageViewport, imageFit, pinImagePoint } = await import(
  new URL('../src/native/viewport.mjs', import.meta.url).href
)

function pinned(name: string) {
  const replace = (text: string, value: string, changed: string, count = 1) => {
    assert.equal(text.split(value).length - 1, count, value)
    return text.split(value).join(changed)
  }
  const pkg = 'dsh-client-ui-' + name
  const [, pin, render] = supportEntries(replace).find(([key]: string[]) => key === pkg)
  const root = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
  const raw = readFileSync(join(root, '@deepseek-ai', pkg, 'lib/client.js'), 'utf8')
  assert.equal(createHash('sha256').update(raw).digest('hex'), pin)
  const candidate = render(raw)
  new Script(candidate)
  return { raw, candidate }
}

test('sidebar preserves file bytes, drag, context, pan and non-image wheel semantics', () => {
  const { raw, candidate } = pinned('sidebar-documentpreview')
  for (const marker of [
    'new File([data]',
    'fileDrag,...contextMenuProps,resourceAddress',
    'original:file',
    'URL.createObjectURL(file)',
    'scrollportRef',
    'fitWidthZoom(viewportWidth,props.intrinsicWidth,props.horizontalInset)'
  ]) {
    assert.ok(raw.includes(marker), marker)
    assert.equal(candidate.split(marker).length, raw.split(marker).length)
  }
  const pan = (s: string) =>
    s.slice(s.indexOf('function bindImagePan('), s.indexOf('var ZoomViewport_module_css_default'))
  assert.match(pan(raw), /setPointerCapture/)
  assert.equal(pan(candidate), pan(raw))
  assert.equal(candidate.split('intrinsicWidth:width,imageHeight,').length, 2)
  assert.ok(candidate.includes('if((!image&&!event.ctrlKey)||props.signal.aborted)return;'))
  assert.ok(candidate.includes('if(image)event.stopPropagation();'))
  assert.ok(candidate.includes('if(restore)restore();else if(anchor===void 0)'))
})

test('inline lightbox keeps the exact image, original menu, dismissal and focus return', () => {
  const { raw, candidate } = pinned('primitives')
  for (const marker of [
    'image,src,alt,...contextMenuProps',
    'restoreRef.current?.focus()',
    'window.removeEventListener(`keydown`,onKeyDown,true)',
    'onMouseDown:onClose'
  ]) {
    assert.ok(raw.includes(marker), marker)
    assert.equal(candidate.split(marker).length, raw.split(marker).length)
  }
  assert.ok(candidate.includes("className: 'ag-image-canvas'"))
  assert.ok(candidate.includes('AgLightboxImage,{node:'))
})

// CSS flex-centering and browser scroll clamping, with independent offsets
// to catch a screen-relative or toolbar-relative anchor.
function geometry(w: number, h: number) {
  const style = { width: w + 'px', height: h + 'px' }
  let left = 0,
    top = 0
  const listeners = new Map<string, (e: any) => void>()
  const node = {
    clientWidth: 500,
    clientHeight: 300,
    clientLeft: 0,
    clientTop: 0,
    get scrollWidth() {
      return Math.max(this.clientWidth, parseFloat(style.width))
    },
    get scrollHeight() {
      return Math.max(this.clientHeight, parseFloat(style.height))
    },
    get scrollLeft() {
      return left
    },
    set scrollLeft(n) {
      left = Math.max(0, Math.min(n, this.scrollWidth - this.clientWidth))
    },
    get scrollTop() {
      return top
    },
    set scrollTop(n) {
      top = Math.max(0, Math.min(n, this.scrollHeight - this.clientHeight))
    },
    getBoundingClientRect: () => ({ left: 131, top: 75 }),
    addEventListener(type: string, fn: (event: unknown) => void) {
      listeners.set(type, fn)
    },
    removeEventListener(type: string) {
      listeners.delete(type)
    },
    setPointerCapture() {},
    hasPointerCapture() {
      return true
    },
    releasePointerCapture() {}
  }
  const surface = {
    style,
    getBoundingClientRect() {
      const width = parseFloat(style.width),
        height = parseFloat(style.height)
      return {
        width,
        height,
        left: 131 + Math.max(0, (node.clientWidth - width) / 2) - left,
        top: 75 + Math.max(0, (node.clientHeight - height) / 2) - top
      }
    }
  }
  const location = (x: number, y: number) => {
    const rect = surface.getBoundingClientRect()
    return [(x - rect.left) / rect.width, (y - rect.top) / rect.height]
  }
  return { node, surface, location, listeners }
}

test('cursor and toolbar preserve their own anchors on wide, tall and ordinary images', () => {
  for (const [w, h] of [
    [2000, 126],
    [126, 2000],
    [1350, 900]
  ]) {
    const { node, surface, location } = geometry(w, h)
    node.scrollLeft = 121
    node.scrollTop = 270
    const x = w > 500 ? 265 : 381
    const y = h > 300 ? 295 : 225
    const before = location(x, y)
    const restore = pinImagePoint(node, surface, x, y)
    surface.style.width = w * 1.5 + 'px'
    surface.style.height = h * 1.5 + 'px'
    restore()
    assert.deepEqual(location(x, y), before)
    const centre = location(381, 225)
    const second = pinImagePoint(node, surface)
    surface.style.width = w * 2 + 'px'
    surface.style.height = h * 2 + 'px'
    second()
    assert.deepEqual(location(381, 225), centre)
    const fit = imageFit(500, 300, w, h)
    assert.ok(w * fit <= 500 && h * fit <= 300)
  }
})

test('inline and chart gestures do not bubble, both ends are reachable, fit restores after resize', t => {
  let resize!: () => void
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: class {
      constructor(fn: () => void) {
        resize = fn
      }
      observe() {}
      disconnect() {}
    }
  })
  t.after(() =>
    previous
      ? void Object.defineProperty(globalThis, 'ResizeObserver', previous)
      : void Reflect.deleteProperty(globalThis, 'ResizeObserver')
  )
  const { node, surface, location, listeners } = geometry(2000, 126)
  const api = bindImageViewport(node, surface, 2000, 126, () => {})
  let cancelled = 0,
    stopped = 0
  const wheel = (deltaY: number) =>
    listeners.get('wheel')!({
      clientX: 261,
      clientY: 225,
      deltaY,
      preventDefault() {
        cancelled++
      },
      stopPropagation() {
        stopped++
      }
    })
  const point = location(261, 225)
  for (let i = 0; i < 10; i++) wheel(-8)
  assert.equal(cancelled, 10)
  assert.equal(stopped, 10)
  assert.ok(Math.abs(location(261, 225)[0] - point[0]) < 1e-9)
  api.step(1)
  for (const x of [-4000, 4000]) {
    listeners.get('pointerdown')!({
      pointerId: 7,
      button: 0,
      clientX: 400,
      clientY: 150,
      preventDefault() {}
    })
    listeners.get('pointermove')!({ pointerId: 7, buttons: 1, clientX: x, clientY: 150 })
    listeners.get('pointerup')!({ pointerId: 7 })
    assert.equal(node.scrollLeft, x > 0 ? 0 : 1500)
    api.step('+')
    api.step('-')
    assert.equal(node.scrollTop, 0)
  }
  node.clientWidth = 330
  node.clientHeight = 220
  resize()
  api.step('fit')
  assert.equal(surface.style.width, '330px')
  assert.equal(node.scrollLeft, 0)
  assert.equal(node.scrollTop, 0)
  api.dispose()
  assert.equal(listeners.size, 0)
})
