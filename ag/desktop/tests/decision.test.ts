import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as decisions from '../src/main/decision.ts'
import { closeBox, quitBox, idleWork } from '../src/main/lifecycle.ts'

const graph = (signal: AbortSignal) => ({
  type: 'question', message: 'Review', detail: 'Unique steps, attachments and unit rates',
  buttons: ['Cancel', 'All assignments', 'Run once'], defaultId: 0, cancelId: 0, signal
} as const)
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
  isDestroyed() { return false }
  getURL() { return this.mainFrame.url }
  getZoomFactor() { return 1 }
  setWindowOpenHandler() {}
  focus() { this.focused = true }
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
  bounds = { ...bounds }
  setBounds(next: typeof bounds) {
    assert.equal(this.visible, false)
    this.bounds = next
  }
  visible = true
  focused = true
  destroyed = false
  getBounds() { return bounds }
  getContentBounds() { return bounds }
  isVisible() { return this.visible }
  isMinimized() { return false }
  isFocused() { return this.focused }
  isDestroyed() { return this.destroyed }
  focus() { this.focused = true }
  show() { this.visible = true }
  destroy() { this.destroyed = true; this.emit('closed') }
}
function setup(natural = 147, zoom = 1) {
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
      this.bounds = { x: options.x!, y: options.y!, width: options.width!, height: options.height! }
      this.webContents.getZoomFactor = () => zoom
      dialogs.push(this)
    }
    setMenu() {}
    async loadURL(address: string) {
      assert.equal(address, decisions.decisionURL)
      this.webContents.emit('did-finish-load')
      this.webContents.input('ready', natural)
    }
  }
  let serial = 0
  const modules = new Map<string, unknown>([
    ['./decision.ts', decisions], ['../i18n.ts', { language: () => 'en' }],
    ['node:crypto', { randomUUID: () => String(++serial) }], ['node:path', { join: () => 'decision.cjs' }],
    ['electron', {
      BrowserWindow: Child,
      nativeTheme: { shouldUseDarkColors: true },
      screen: { getDisplayMatching: () => ({ workArea: bounds }) },
      session: { fromPartition: () => ({ setPermissionCheckHandler() {}, setPermissionRequestHandler() {} }) }
    }]
  ])
  const api = {} as {
    showDecision: (parent: Owner, base: string, box: unknown, signal: AbortSignal, valid?: () => boolean, page?: Page)
      => Promise<{ response: number }>
    focusDecision: (parent: Owner) => boolean
  }
  evaluate(api, (id: string) => { assert.ok(modules.has(id)); return modules.get(id) })
  return { owner, dialogs, ...api }
}

const linkBox = {
  purpose: 'request', type: 'question', link: true, message: 'Open link in your default browser?',
  detail: 'https://help.example.invalid:8443', buttons: ['Cancel', 'Open'], cancelId: 0, defaultId: 0
}

test('the link uses the actual isolated document height once and is centred before becoming visible', async () => {
  for (const [natural, zoom, expected] of [[1, 1, 147], [147, 1, 147], [184, 1.25, 230], [4096, 1, 308]]) {
    const { owner, dialogs, showDecision } = setup(natural, zoom)
    const run = showDecision(owner, '', linkBox, new AbortController().signal, () => true, owner.webContents)
    const [child] = dialogs
    const page = child.webContents
    assert.ok(child.visible)
    assert.equal(page.value.link, true)
    assert.equal(page.value.cancel, 0)
    assert.equal(page.value.primary, -1)
    assert.deepEqual({ ...child.bounds }, {
      x: 71, y: Math.round(11 + (344 - expected) / 2), width: 374, height: expected
    })
    page.input('ready', 222)
    assert.equal(child.bounds.height, expected)
    page.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Escape' })
    page.input('choice', 1)
    assert.equal((await run).response, 0)
    assert.ok(owner.webContents.focused)
  }
})

test('a failed measurement cannot show a prompt or imply consent, a long review stays bounded', async () => {
  for (const [natural, zoom] of [[0, 1], [-3, 1], [1.5, 1], [NaN, 1], [Infinity, 1], [145, 0]]) {
    const { owner, dialogs, showDecision } = setup(natural, zoom)
    const run = showDecision(owner, '', linkBox, new AbortController().signal)
    assert.equal(dialogs[0].visible, false)
    assert.ok(dialogs[0].destroyed)
    dialogs[0].webContents.input('choice', 1)
    assert.equal((await run).response, 0)
  }
  const { owner, dialogs, showDecision } = setup(810)
  const run = showDecision(owner, '', { ...linkBox, link: undefined, detail: 'row\n\n'.repeat(80) },
    new AbortController().signal)
  assert.equal(dialogs[0].bounds.width, 428)
  assert.equal(dialogs[0].bounds.height, 308)
  dialogs[0].emit('blur')
  assert.equal((await run).response, 0)
})

test('the real browser prompt discloses only the origin and opens the exact target on live approval', async () => {
  const nativeView = readFileSync(new URL('../src/main/native-view.ts', import.meta.url), 'utf8')
  const start = nativeView.indexOf('const link = (url: string) => {')
  const end = nativeView.indexOf('wc.setWindowOpenHandler', start)
  assert.ok(start > 0 && end > start)
  const handler = ts.transpileModule('class View { #epoch = 1; move() { this.#epoch++ } action() {' +
    'const epoch = this.#epoch; ' + nativeView.slice(start, end) + 'return link } }', {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS }
  }).outputText
  const create = compileFunction(handler + ';return new View()', ['ask', 'shell', 'tr', 'main'])
  const url = 'https://help.example.invalid:8443/private/path?code=sample#result'
  for (const path of ['cancel', 'approve', 'replaced']) {
    const prompts: decisions.RequestBox[] = []
    const opens: string[] = []
    const view = create(async (box: decisions.RequestBox) => {
      prompts.push(box)
      return { response: path === 'cancel' ? 0 : 1 }
    }, { openExternal: (target: string) => opens.push(target) }, (s: string) => s, (u: string) => u === 'http://app.invalid/')
    const link = view.action()
    for (const ignored of ['http://app.invalid/', 'file:///ignore', 'https://user@example.invalid/']) link(ignored)
    assert.equal(prompts.length, 0)
    link(url)
    if (path === 'replaced') view.move()
    await Promise.resolve()
    assert.equal(prompts.length, 1)
    const [box] = prompts
    assert.ok(box.link)
    assert.equal(box.defaultId, 0)
    assert.equal(box.cancelId, 0)
    const visible = decisions.presentation('id', { ...box, purpose: 'request' }, false, 'zh')
    assert.equal(visible.detail, linkBox.detail)
    assert.doesNotMatch(JSON.stringify(visible), /private|code=|sample|#result/)
    assert.deepEqual(opens, path === 'approve' ? [url] : [])
  }
})

test('soft breaks preserve the exact origin, including port, ASCII IDN spelling and literal addresses', () => {
  for (const origin of [
    'https://app.notion.com', 'https://applications.collections.archive.research-group.example.org:8443',
    'https://xn--bcher-kva.example:9443', 'http://127.0.0.1:8123', 'https://[2001:db8::1]:8443',
    'http://localhost', 'https://example.org.', 'https://' + 'a'.repeat(63) + '.example.com:8443'
  ]) {
    const parts = decisions.originParts(origin)
    assert.equal(parts.join(''), origin)
    assert.ok(parts.every(Boolean))
  }
  assert.deepEqual(decisions.originParts('https://app.notion.com'), ['https://', 'app.', 'notion.com'])
  assert.equal(decisions.originParts('https://example.org:8443').at(-1), 'example.org:8443')
  assert.equal(decisions.originParts('https://[2001:db8::1]:8443').length, 1)
  assert.equal(decisions.originParts('http://127.0.0.1:8123').length, 1)
})

test('the link preload waits for fonts, measures once and traps focus with Cancel first', async () => {
  // This exercises the actual preload with synthetic layout metrics. Real
  // line breaks, DPI and Electron focus transfer need the private-window test.
  const body = readFileSync(new URL('../src/main/decision-preload.ts', import.meta.url), 'utf8')
  const fragment = body.slice(body.indexOf('function mount('), body.indexOf('if (process.isMainFrame'))
  const script = ts.transpileModule(fragment, { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText
  const mount = compileFunction(script + ';return mount', ['document', 'window', 'icon', 'mono', 'ipcRenderer', 'originParts'])
  let loaded!: () => void
  const ready = new Promise<void>(resolve => { loaded = resolve })
  const messages: unknown[][] = []
  let active: ElementStub | undefined
  const events = new Map<string, (event: any) => void>()
  const node = (tag: string) => new ElementStub(tag)
  class ElementStub {
    tag: string
    style = {}
    textContent = ''
    children: ElementStub[] = []
    classList = { toggle() {}, add() {}, remove() {} }
    constructor(tag: string) { this.tag = tag }
    setAttribute() {}
    addEventListener() {}
    hasChildNodes() { return !!this.textContent || !!this.children.length }
    append(...children: (string | ElementStub)[]) {
      for (const child of children) {
        if (typeof child === 'string') this.textContent += child
        else this.children.push(child)
      }
    }
    replaceChildren(child: ElementStub) { this.children = [child] }
    focus() { active = this }
    getBoundingClientRect() { return { height: 146.92 } }
  }
  const doc = {
    documentElement: node('html'), head: node('head'), body: node('body'), createElement: node,
    fonts: { ready }, get activeElement() { return active }
  }
  const draw = mount(doc, { addEventListener: (event: string, fn: (event: any) => void) => events.set(event, fn) },
    node, 'data:font/woff2;base64,', { send: (...args: unknown[]) => messages.push(args) }, decisions.originParts)
  draw({ ...linkBox, labels: linkBox.buttons, kind: 'request', id: 'link', cancel: 0, primary: -1, danger: -1, lang: 'en' })
  assert.equal(messages.length, 0)
  loaded()
  await ready
  assert.deepEqual(messages, [['ag:decision-ready', 'link', 147]])
  const [head, details, footer] = doc.body.children[0].children
  assert.equal(head.children[0].tag, 'link')
  assert.equal(details.children[0].textContent, linkBox.detail)
  assert.deepEqual(details.children[0].children.map(node => node.tag), ['wbr', 'wbr'])
  assert.equal(active, footer.children[0])
  const tab = (shiftKey: boolean) => events.get('keydown')!({ key: 'Tab', shiftKey, preventDefault() {} })
  tab(true)
  assert.equal(active, details)
  tab(true)
  assert.equal(active, footer.children[1])
  tab(false)
  assert.equal(active, details)
  tab(false)
  assert.equal(active, footer.children[0])
  assert.equal(messages.length, 1)
})

test('current main frame, foreground and live permission are all required before a single dispatch', async () => {
  for (const path of ['approve', 'blur', 'escape', 'abort', 'navigate', 'frame', 'id', 'policy', 'focus', 'hidden', 'crash']) {
    const { owner, dialogs, showDecision, focusDecision } = setup()
    const ctl = new AbortController()
    let current = true
    const run = showDecision(owner, '', graph(ctl.signal), ctl.signal, () => current, owner.webContents)
    const [child] = dialogs
    assert.ok(child.visible && focusDecision(owner), path)
    const page = child.webContents
    if (path === 'blur') child.emit('blur')
    if (path === 'escape') page.emit('before-input-event', { preventDefault() {} }, { type: 'keyDown', key: 'Escape' })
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
