import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as decisions from '../src/main/decision.ts'
import { closeBox, quitBox, idleWork } from '../src/main/lifecycle.ts'

const graph = (signal: AbortSignal) =>
  ({
    type: 'question',
    message: 'Review',
    detail: 'Unique steps, attachments and unit rates',
    buttons: ['Cancel', 'All assignments', 'Run once'],
    defaultId: 0,
    cancelId: 0,
    signal
  }) as const
const work = { ...idleWork, active: true }
test('each page owns exactly one choice, details, interruption and close decisions cannot approve a graph', () => {
  const signal = new AbortController().signal
  const summary = { ...graph(signal), buttons: [...graph(signal).buttons] }
  const ask = decisions.presentation('first', summary, false, 'en')
  assert.equal(ask.kind, 'graph')
  assert.equal(ask.primary, 2)
  const detail = decisions.presentation('second', { ...summary, type: 'info' }, true, 'zh')
  assert.equal(detail.primary, -1)
  assert.equal(decisions.decisionGate(ask)(detail.id, 2, true), 0)
  for (const name of ['win32', 'darwin']) {
    const close = decisions.presentation('third', closeBox(work, name), false, 'zh')
    assert.equal(close.kind, 'lifecycle')
    assert.equal(close.primary, 0)
    assert.equal(close.cancel, 2)
    assert.equal(close.danger, 1)
    assert.equal(decisions.decisionGate(close)(ask.id, 1, true), close.cancel)
    const quit = decisions.presentation('fourth', quitBox(work, name), true, 'en')
    assert.equal(quit.danger, 0)
    assert.equal(quit.cancel, 1)
  }
  const reply = decisions.decisionGate(ask)
  assert.equal(reply(ask.id, 2, true), 2)
  assert.equal(reply(ask.id, 2, true), 0)
  for (const invalid of [-1, 0.5, 3, 42, NaN, '2', true, null, undefined]) {
    const reject = decisions.decisionGate(ask)
    assert.equal(reject(ask.id, invalid, true), 0)
    assert.equal(reject(ask.id, 2, true), 0)
  }
  const request = decisions.presentation('fifth', { ...summary, purpose: 'request' }, true, 'zh')
  assert.equal(request.kind, 'request')
  assert.equal(request.primary, -1)
  assert.equal(decisions.decisionGate(ask)(ask.id, 2, false), 0)
})

// Execute the real window controller against only in-memory frame, focus and
// owner events. No Electron, browser, renderer or provider is started here.
const source = readFileSync(new URL('../src/main/decision-window.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 }
})
const evaluate = compileFunction(outputText, ['exports', 'require'])
const bounds = { x: 28, y: 11, width: 460, height: 344 }
class Page extends EventEmitter {
  ipc = new EventEmitter()
  mainFrame = { url: decisions.decisionURL }
  value!: decisions.DecisionView
  focused = false
  isDestroyed() {
    return false
  }
  getURL() {
    return this.mainFrame.url
  }
  setWindowOpenHandler() {}
  focus() {
    this.focused = true
  }
  send(name: string, data: decisions.DecisionView) {
    assert.equal(name, 'ag:decision-present')
    this.value = data
  }
  input(kind = 'choice', choice = 2, id = this.value.id, frame = this.mainFrame) {
    this.ipc.emit('ag:decision-' + kind, { sender: this, senderFrame: frame }, id, choice)
  }
}
class Owner extends EventEmitter {
  webContents = new Page()
  visible = true
  focused = true
  destroyed = false
  getBounds() {
    return bounds
  }
  getContentBounds() {
    return bounds
  }
  isVisible() {
    return this.visible
  }
  isMinimized() {
    return false
  }
  isFocused() {
    return this.focused
  }
  isDestroyed() {
    return this.destroyed
  }
  focus() {
    this.focused = true
  }
  show() {
    this.visible = true
  }
  destroy() {
    this.destroyed = true
    this.emit('closed')
  }
}
function setup() {
  const owner = new Owner()
  const dialogs: Owner[] = []
  class Child extends Owner {
    constructor(options: Electron.BrowserWindowConstructorOptions) {
      super()
      this.visible = false
      assert.equal(options.parent, owner)
      assert.ok(options.modal && options.skipTaskbar && options.movable === false && options.frame === false)
      assert.ok(options.webPreferences?.sandbox && options.webPreferences.contextIsolation)
      assert.equal(options.webPreferences?.nodeIntegration, false)
      assert.ok(options.width! < bounds.width && options.height! < bounds.height)
      dialogs.push(this)
    }
    setMenu() {}
    async loadURL(address: string) {
      assert.equal(address, decisions.decisionURL)
      this.webContents.emit('did-finish-load')
      this.webContents.input('ready')
    }
  }
  let serial = 0
  const modules = new Map<string, unknown>([
    ['./decision.ts', decisions],
    ['../i18n.ts', { language: () => 'en' }],
    ['node:crypto', { randomUUID: () => String(++serial) }],
    ['node:path', { join: () => 'decision.cjs' }],
    [
      'electron',
      {
        BrowserWindow: Child,
        nativeTheme: { shouldUseDarkColors: true },
        screen: { getDisplayMatching: () => ({ workArea: bounds }) },
        session: {
          fromPartition: () => ({ setPermissionCheckHandler() {}, setPermissionRequestHandler() {} })
        }
      }
    ]
  ])
  const api = {} as {
    showDecision: (
      parent: Owner,
      base: string,
      box: unknown,
      signal: AbortSignal,
      valid?: () => boolean,
      page?: Page
    ) => Promise<{ response: number }>
    focusDecision: (parent: Owner) => boolean
  }
  evaluate(api, (id: string) => {
    assert.ok(modules.has(id))
    return modules.get(id)
  })
  return { owner, dialogs, ...api }
}

test('current main frame, foreground and live permission are all required before a single dispatch', async () => {
  for (const path of [
    'approve',
    'blur',
    'escape',
    'abort',
    'navigate',
    'frame',
    'id',
    'policy',
    'focus',
    'hidden',
    'crash'
  ]) {
    const { owner, dialogs, showDecision, focusDecision } = setup()
    const ctl = new AbortController()
    let current = true
    const run = showDecision(owner, '', graph(ctl.signal), ctl.signal, () => current, owner.webContents)
    const [child] = dialogs
    assert.ok(child.visible && focusDecision(owner), path)
    const page = child.webContents
    if (path === 'blur') child.emit('blur')
    if (path === 'escape')
      page.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Escape' })
    if (path === 'abort') ctl.abort()
    if (path === 'navigate') owner.webContents.emit('did-start-navigation')
    if (path === 'frame') page.input('choice', 2, page.value.id, { ...page.mainFrame })
    if (path === 'id') page.input('choice', 2, 'different')
    if (path === 'policy') current = false
    if (path === 'focus') child.focused = false
    if (path === 'hidden') owner.emit('hide')
    if (path === 'crash') page.emit('render-process-gone')
    page.input()
    page.input()
    assert.equal((await run).response, path === 'approve' ? 2 : 0, path)
    assert.equal(child.destroyed, true)
    assert.equal(focusDecision(owner), false)
    if (path === 'approve' || path === 'escape') assert.equal(owner.webContents.focused, true)
  }
})

test('a close interrupts graph consent, duplicate close and late graph replies cannot select Quit', async () => {
  const { owner, dialogs, showDecision } = setup()
  const signal = new AbortController().signal
  const run = showDecision(owner, '', graph(signal), signal)
  const close = () => showDecision(owner, '', closeBox(work, 'win32'), signal)
  const choice = close()
  assert.equal((await run).response, 0)
  assert.equal((await close()).response, 2)
  assert.equal(dialogs.length, 2)
  dialogs[0].webContents.input()
  dialogs[1].webContents.input('choice', 0)
  assert.equal((await choice).response, 0)
  owner.visible = false
  const tray = showDecision(owner, '', quitBox(work, 'win32'), signal)
  assert.ok(owner.visible)
  dialogs[2].webContents.input('choice', 1)
  assert.equal((await tray).response, 1)
})
