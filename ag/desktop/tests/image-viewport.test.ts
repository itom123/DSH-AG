// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { bindImageViewport, imageFit, pinImagePoint } from '../src/native/viewport.mjs'
function geometry(w: number, h: number) {
  const style = { width: w + 'px', height: h + 'px' }
  let left = 0, top = 0
  const listeners = new Map<string, (e: any) => void>()
  const node = {
    clientWidth: 500, clientHeight: 300, clientLeft: 0, clientTop: 0,
    get scrollWidth() { return Math.max(this.clientWidth, parseFloat(style.width)) },
    get scrollHeight() { return Math.max(this.clientHeight, parseFloat(style.height)) },
    get scrollLeft() { return left },
    set scrollLeft(n) { left = Math.max(0, Math.min(n, this.scrollWidth - this.clientWidth)) },
    get scrollTop() { return top },
    set scrollTop(n) { top = Math.max(0, Math.min(n, this.scrollHeight - this.clientHeight)) },
    getBoundingClientRect: () => ({ left: 131, top: 75 }),
    addEventListener(type: string, fn: (event: unknown) => void) { listeners.set(type, fn) },
    removeEventListener(type: string) { listeners.delete(type) },
    setPointerCapture() {}, hasPointerCapture() { return true }, releasePointerCapture() {}
  }
  const surface = {
    style,
    getBoundingClientRect() {
      const width = parseFloat(style.width), height = parseFloat(style.height)
      return { width, height, left: 131 + Math.max(0, (node.clientWidth - width) / 2) - left,
        top: 75 + Math.max(0, (node.clientHeight - height) / 2) - top }
    }
  }
  const location = (x: number, y: number) => {
    const rect = surface.getBoundingClientRect()
    return [(x - rect.left) / rect.width, (y - rect.top) / rect.height]
  }
  return { node, surface, location, listeners }
}

test('cursor and toolbar preserve their own anchors on wide, tall and ordinary images', () => {
  for (const [w, h] of [[2000, 126], [126, 2000], [1350, 900]]) {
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
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: class {
    constructor(fn: () => void) { resize = fn }
    observe() {} disconnect() {}
  } })
  t.after(() => previous ? void Object.defineProperty(globalThis, 'ResizeObserver', previous) :
    void Reflect.deleteProperty(globalThis, 'ResizeObserver'))
  const { node, surface, location, listeners } = geometry(2000, 126)
  const api = bindImageViewport(node, surface, 2000, 126, () => {})
  let cancelled = 0, stopped = 0
  const wheel = (deltaY: number) => listeners.get('wheel')!({ clientX: 261, clientY: 225, deltaY,
    preventDefault() { cancelled++ }, stopPropagation() { stopped++ } })
  const point = location(261, 225)
  for (let i = 0; i < 10; i++) wheel(-8)
  assert.equal(cancelled, 10)
  assert.equal(stopped, 10)
  assert.ok(Math.abs(location(261, 225)[0] - point[0]) < 1e-9)
  api.step(1)
  for (const x of [-4000, 4000]) {
    listeners.get('pointerdown')!({ pointerId: 7, button: 0, clientX: 400, clientY: 150, preventDefault() {} })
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

test("sidebar preserves file bytes, drag, context, pan and non-image wheel semantics", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/image-viewport.test.ts:27 | Removed supportEntries and transformed pinned sidebar/lightbox. Needs public full image component preserving original file, drag and focus behavior.")
})

test("inline lightbox keeps the exact image, original menu, dismissal and focus return", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/image-viewport.test.ts:43 | Removed supportEntries and transformed pinned sidebar/lightbox. Needs public full image component preserving original file, drag and focus behavior.")
})
