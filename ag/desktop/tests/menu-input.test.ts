import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

// Evaluate just the component and view-local input setup, without Electron or a renderer.
function section(file: string, first: string, next: string) {
  const text = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')
  const start = text.indexOf(first)
  const end = text.indexOf(next, start)
  assert.ok(start >= 0 && end > start, file)
  return text.slice(start, end)
}

test('Zoom shares one dismissal between the DSH layer and native cancel', () => {
  const jsx = section('native/visuals.jsx', 'function Zoom(', 'function Visual(')
  const { outputText } = ts.transpileModule(jsx, {
    fileName: 'Zoom.jsx',
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' }
  })
  const effects: (() => () => void)[] = []
  let layer!: { ref: unknown; dismiss: () => void }
  const scope = {
    h: (type: string, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useRef: (current: unknown) => ({ current }),
    useState: (value: number) => [value],
    useModalLayer(ref: unknown, open: boolean, dismiss: () => void) {
      assert.equal(open, true)
      layer = { ref, dismiss }
    },
    React: { useLayoutEffect: (effect: () => () => void) => effects.push(effect) },
    Icon: 'icon',
    Surface: 'surface',
    language: () => 'en',
    tr: String
  }
  const Zoom = new Function(...Object.keys(scope), outputText + '\nreturn Zoom')(...Object.values(scope))
  const calls: string[] = []
  const { type, props, children } = Zoom({ model: { title: 'Plot' }, close: () => calls.push('dismiss') })
  assert.equal(type, 'dialog')
  assert.equal(props.role, 'dialog')
  assert.equal(props['aria-modal'], 'true')
  assert.equal(props['aria-label'], 'Plot')
  assert.equal(layer.ref, props.ref)
  props.ref.current = { showModal: () => calls.push('show'), close: () => calls.push('close') }
  const cleanup = effects[0]()
  props.onClick({ currentTarget: props.ref.current, target: children[0] })
  assert.deepEqual(calls, ['show'])
  layer.dismiss()
  props.onCancel({ preventDefault: () => calls.push('prevent') })
  children[0].children.at(-1).props.onClick()
  cleanup()
  assert.deepEqual(calls, ['show', 'dismiss', 'prevent', 'close'])
})

for (const platform of ['win32', 'darwin']) {
  test(platform + ' diagnostics yield to DSH, recording and text input', async () => {
    const source = section('main/native-services.mjs', 'function mountServices(', 'const guests =')
    const win = Object.assign(new EventEmitter(), {
      isFocused: () => true,
      isEnabled: () => true,
      isDestroyed: () => false
    })
    const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false })
    let dialogs = 0
    let claimed = false
    const onKey = (event: Event) => {
      if (claimed) event.preventDefault()
    }
    let recording = false
    const shortcuts = {
      claimsShortcut: () => recording,
      attach: () => contents.on('before-input-event', onKey),
      dispose: () => contents.off('before-input-event', onKey)
    }
    const scope = {
      EventEmitter,
      process: { platform },
      ipcMain: new EventEmitter(),
      installDesktopShortcuts: () => shortcuts,
      diagnosticRing: () => ({ read: () => '' }),
      async ask() {
        dialogs++
        return { response: 0 }
      },
      tr: String
    }
    const mount = new Function(
      ...Object.keys(scope),
      source + 'return dispose } catch (error) { throw error } } return mountServices'
    )(...Object.values(scope))
    const dispose = mount(
      win,
      { webContents: contents, getVisible: () => true },
      {},
      undefined,
      undefined,
      undefined,
      scope.ask
    )
    const press = (extra = {}, handled = false) => {
      const event = new Event('before-input-event', { cancelable: true })
      if (handled) event.preventDefault()
      contents.emit(event.type, event, {
        type: 'keyDown',
        key: 'D',
        code: 'KeyD',
        meta: platform === 'darwin',
        control: platform === 'win32',
        alt: true,
        shift: true,
        modifiers: [],
        ...extra
      })
      return event.defaultPrevented
    }
    claimed = true
    assert.ok(press())
    claimed = false
    press({}, true)
    recording = true
    assert.ok(!press())
    recording = false
    for (const extra of [
      { isComposing: true },
      { isAutoRepeat: true },
      { modifiers: ['altgr'] },
      { key: 'Process' },
      { key: 'Dead' },
      { type: 'keyUp' },
      { code: 'ShiftLeft', key: 'Shift' },
      {}
    ]) {
      assert.ok(!press(extra))
    }
    assert.equal(dialogs, 0)
    assert.ok(press())
    assert.equal(dialogs, 1)
    await dispose()
    assert.equal(contents.listenerCount('before-input-event'), 0)
  })
}
