// Project the pinned attachment component and its native document handlers.
// The cards, hook commit, transfer entries and intake sink are detached ports.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import vm from 'node:vm'

const workbench = '../scripts/workbench-ui.mjs'
const { supportEntries } = await import(workbench)
const entries = supportEntries((text: string, from: string, to: string, count = 1) => {
  assert.equal(text.split(from).length - 1, count, from)
  return text.split(from).join(to)
})
const [pkg, pin, render] = entries.find(([id]: string[]) => id === 'dsh-client-ui-attachment')
const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
const original = readFileSync(join(stock, '@deepseek-ai', pkg, 'lib/client.js'), 'utf8')
assert.equal(createHash('sha256').update(original).digest('hex'), pin)
const staged: string = render(original)
function part(from: string, to: string) {
  const i = staged.indexOf(from)
  const j = staged.indexOf(to, i)
  assert.ok(i >= 0 && j > i, from)
  return staged.slice(i, j)
}
const handlers =
  part('const FILE_DRAG_TOKEN_TYPE=', 'var ComposerAttachments_module_css_default=') +
  part('function ComposerAttachments(', 'var MessageImage_module_css_default=')

const png = { name: 'image.png', type: 'image/png' }
const folder = { name: 'Folder 2', type: '' }
const mixed = [{ name: 'A 1.txt', type: 'text/plain' }, folder, png]
const token = 'application/x-dsh-file'
const outside = { isConnected: true }
class Events extends EventEmitter {
  addEventListener = this.on
  removeEventListener = this.off
}

function fixture() {
  const cards = new Set<object>()
  const received: unknown[] = []
  const document = Object.assign(new Events(), {
    modal: false,
    querySelector: (): object | null => (document.modal ? {} : null),
    querySelectorAll: (selector: string) => (selector === '[data-composer-card]' ? cards : [])
  })
  const window = new Events()
  const jsx = (type: string, props: object) => ({ type, props })
  const context = vm.createContext(
    { document, window, react_jsx_runtime: { jsx, jsxs: jsx } },
    { codeGeneration: { strings: false, wasm: false } }
  )
  let steps = 0
  function run(code: string, inputs = {}) {
    assert.ok(++steps <= 80)
    Object.assign(context, inputs)
    return vm.runInContext(code, context, { timeout: 300 })
  }
  run(handlers)

  function card(id: string) {
    const node = {
      id,
      ownerDocument: document,
      isConnected: true,
      inert: false,
      visible: true,
      matches: (s: string) => s === '[data-composer-card]',
      closest: (s: string): object | null =>
        node.matches(s) || (node.inert && s.includes('[inert]')) ? node : null,
      checkVisibility: (): boolean => node.visible
    }
    cards.add(node)
    return node
  }
  function mount(node: ReturnType<typeof card>, canAcceptDrop = true) {
    let effect!: () => () => void
    let active = false
    const react = {
      useState: (v: unknown) => [v, (on: boolean) => (active = on)],
      useRef: (current: unknown) => ({ current }),
      useCallback: (fn: unknown) => fn,
      useMemo: (fn: () => unknown) => fn(),
      useEffect() {},
      useLayoutEffect: (fn: typeof effect) => (effect = fn)
    }
    const props = {
      attachments: [],
      useDocumentPortal: () => null,
      canAcceptDrop,
      readFileDrag: () => png,
      onAddFiles: (files: object[], directories: Set<object>) => {
        received.push([node.id, [...files], [...directories]])
      }
    }
    const marker = run('ComposerAttachments(props).props.children[0]', { props, react })
    assert.equal(marker.props.hidden, true)
    marker.props.ref.current = { closest: node.closest }
    const off = run('effect()', { effect })
    return { leave: () => run('off()', { off }), active: () => active }
  }
  function fire(type: string, target: object, types = ['Files'], path = [target]) {
    const dataTransfer = {
      types,
      files: mixed,
      items: [
        { kind: 'string' },
        ...mixed.map(file => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: file === folder }) }))
      ],
      dropEffect: 'unset'
    }
    const event = {
      type,
      target,
      dataTransfer,
      composedPath: () => [...path, document, window],
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      }
    }
    run(type === 'dragend' ? 'window.emit(event.type,event)' : 'document.emit(event.type,event)', { event })
    return { prevented: event.defaultPrevented, effect: dataTransfer.dropEffect }
  }
  return { card, mount, document, window, fire, received }
}

for (const reverse of [false, true]) {
  test('external drop uses the hit card, including a disabled hit, registration reversed=' + reverse, () => {
    const { card, mount, document, window, fire, received } = fixture()
    const a = card('A')
    const b = card('B')
    const views = (reverse ? [b, a] : [a, b]).map(node => mount(node, node === a))
    assert.equal(document.listenerCount('drop'), 1)
    for (const [node, effect] of [
      [a, 'copy'],
      [b, 'none']
    ] as const) {
      // The exposed event target is outside. The composed path includes the card.
      const path = [outside, node]
      fire('dragenter', outside, ['Files'], path)
      assert.deepEqual(fire('dragover', outside, ['Files'], path), { prevented: true, effect })
      assert.equal(views.filter(v => v.active()).length, 1)
      assert.equal(fire('drop', outside, ['Files'], path).prevented, true)
      assert.ok(views.every(v => !v.active()))
    }
    assert.equal(fire('dragover', outside).effect, 'none')
    fire('drop', outside)
    assert.deepEqual(received, [['A', mixed, [folder]]])
    for (const view of views) view.leave()
    assert.deepEqual(document.eventNames(), [])
    assert.deepEqual(window.eventNames(), [])
  })
}

test('main and sidebar own separate drops, collapse and detach recheck the destination', () => {
  const { card, mount, fire, received } = fixture()
  const a = card('A')
  const b = card('B')
  const main = mount(a)
  const sidebar = mount(b)
  fire('dragenter', a)
  assert.ok(main.active() && !sidebar.active())
  fire('dragover', b)
  assert.ok(!main.active() && sidebar.active())
  fire('drop', b)
  fire('drop', a)
  fire('drop', outside)
  fire('drop', a, ['Files'], [a, b])
  assert.deepEqual(received, [
    ['B', mixed, [folder]],
    ['A', mixed, [folder]]
  ])
  assert.equal(fire('dragover', b).effect, 'copy')
  b.inert = true
  fire('drop', b)
  assert.equal(fire('dragover', outside).effect, 'copy')
  fire('drop', outside)
  b.inert = false
  b.visible = false
  assert.equal(fire('dragover', b).effect, 'none')
  fire('drop', b)
  b.visible = true
  b.isConnected = false
  fire('drop', b)
  b.isConnected = true
  assert.equal(fire('dragover', b).effect, 'copy')
  sidebar.leave()
  assert.equal(sidebar.active(), false)
  fire('drop', b)
  const blocked = mount(b, false)
  fire('drop', b)
  blocked.leave()
  b.isConnected = false
  fire('drop', b)
  const duplicate = mount(a)
  fire('drop', a)
  duplicate.leave()
  fire('drop', outside)
  assert.deepEqual(
    received,
    ['B', 'A', 'A', 'A'].map(id => [id, mixed, [folder]])
  )
  main.leave()
})

test('a single ordinary composer keeps document drops and nested drag cleanup', () => {
  const { card, mount, fire, received } = fixture()
  const a = card('A')
  const main = mount(a)
  fire('dragenter', outside)
  fire('dragenter', a)
  fire('dragleave', outside)
  assert.ok(main.active())
  fire('dragend', a)
  assert.ok(!main.active())
  assert.deepEqual(fire('dragover', outside), { prevented: true, effect: 'copy' })
  fire('drop', outside)
  assert.deepEqual(received, [['A', mixed, [folder]]])
  main.leave()
})

test('modal guard, token-only card boundary and unrelated row gestures stay native', () => {
  const { card, mount, document, fire, received } = fixture()
  const a = card('A')
  const b = card('B')
  const main = mount(a)
  const sidebar = mount(b)
  document.modal = true
  assert.deepEqual(fire('dragover', a), { prevented: true, effect: 'none' })
  fire('drop', a)
  document.modal = false
  assert.equal(fire('drop', outside, [token]).prevented, false)
  assert.equal(fire('drop', a, ['application/x-dsh-session']).prevented, false)
  assert.equal(fire('dragover', b, [token]).effect, 'copy')
  assert.ok(!main.active() && !sidebar.active())
  fire('drop', b, [token])
  assert.deepEqual(received, [['B', [png], []]])
  sidebar.leave()
  main.leave()
})
