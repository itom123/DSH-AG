// Hidden-window acceptance probe for closing, background running, reopening and
// quitting the desktop shell (DSH parity F1 + F12), and for the workbench
// shortcuts the shell receives (Close Page, Settings).
//
// Real: the Electron main process (dist/main/review.mjs), the shell renderer,
// the DSH Host (runtime/host.mjs) in an isolated profile, its quit-inspection
// IPC, Schedule service and session-auto-resume bundle, the AG local model
// route, the workbench's shortcut client and the shell's native key routing,
// the single-instance lock and a real second launch.
// Synthetic: a loopback AG sign-in and model server whose streams the probe
// holds and releases. No account, credential, user data or network beyond
// 127.0.0.1; the Host runs with an offline guard.
// Stand-ins, named in the report: message boxes, the notification-area icon,
// OS focus, window display, the folder picker, the key store, key presses
// (injected into the workbench view, not typed on a keyboard), and the OS
// events for Dock activation, session end and power-off.
//
// Keys, on both platforms: webContents.sendInputEvent puts keyDown, char and
// keyUp events into Chromium's input pipeline for the workbench view, where a
// real key press also arrives: the shell's before-input-event routing first
// (upstream keyboard.ts), then the page. They never pass the OS input queue,
// a keyboard layout or IME, and on macOS never the NSMenu key-equivalent
// dispatch: a synthetic event has no NSEvent, so Electron cannot offer it to
// the application menu. A menu accelerator (Command-W, Command-, and the Edit
// menu's Command-A/C/V/X/Z) is therefore checked by clicking its menu item,
// and the key checks assert only what the shell and the page do. A key that
// the hidden macOS runner cannot route (no focused frame in a window that was
// never shown) is reported as unsupported, not as passed or failed.
//
//   node tests/lab/lifecycle-shell.mjs [--evidence=<dir>] [--keep]
//   macOS: node scripts/test-mac.mjs --lifecycle (hidden AG Capture.app, see that script)
import playwright from './owned-playwright.cjs'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { bounded, closeFixture, closeElectron, waitChild } from './owned-process.mjs'
import { watchLaunch, lifecycleExit, hostRunning, hostEnded } from './lifecycle-owner.mjs'
import { isolatedHostHome } from './isolated-host-home.mjs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import * as zlib from 'node:zlib'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { listenLocal } from '../../src/main/loopback.ts'
import { hostStreamGrace } from '../../src/main/native.ts'
import { grant } from '../fixture.ts'

const root = resolve(import.meta.dirname, '../..')
const mac = process.platform === 'darwin'
const executablePath = mac
  ? process.env.AG_QA_ELECTRON
  : join(root, 'node_modules/electron/dist/electron.exe')
if (mac) {
  // Never launch the foreground app unattended. Check both keys in the QA
  // bundle before Electron or the OS can display anything.
  assert.ok(executablePath?.endsWith('/AG Capture.app/Contents/MacOS/Electron'))
  const info = join(dirname(executablePath), '..', 'Info.plist')
  for (const key of ['LSUIElement', 'LSBackgroundOnly'])
    assert.equal(
      execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info], { encoding: 'utf8' }).trim(),
      'true'
    )
  assert.ok(process.env.AG_SHIPPED && process.env.AG_MAC_NODE)
}
const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
const evidence = resolve(option('evidence') ?? join(root, '.tmp-native', 'lifecycle'))
const keep = process.argv.includes('--keep')
const bundle = join(root, 'dist/main/review.mjs')
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'ag-lifecycle-'))
const home = join(work, 'home')
const data = join(home, 'profile')
const folder = join(home, 'Documents E')
for (const dir of [evidence, data, folder]) await mkdir(dir, { recursive: true })
await writeFile(join(folder, 'notes.md'), 'Lifecycle probe workspace.\n')

// ---------------------------------------------------------------- report
const report = {
  probe: 'lifecycle-shell',
  platform: process.platform + '-' + process.arch,
  entry: 'dist/main/review.mjs',
  started: new Date().toISOString(),
  real: [
    'Electron main process and shell renderer (review entry)',
    'DSH Host process, isolated DSH_HOME, quit-inspection IPC',
    'DSH Schedule service with seeded tasks; session-auto-resume bundle (switched on)',
    'AG local model route with loopback streams held by the probe',
    'workbench shortcut client, the shell shortcut IPC, before-input-event routing and application menu',
    'single-instance lock and a real second launch',
    'process exits of the shell and the Host'
  ],
  standIns: [
    'message box: dialog.showMessageBox records options and owner; the probe answers',
    'tray: product import of Tray resolves to a recording class (node:module registerHooks)',
    mac
      ? 'window display: never shown (LSUIElement/LSBackgroundOnly bundle); show() calls counted; hide() runs the original, its calls counted (macOS sends no hide event for a window it never displayed)'
      : 'window display: show() -> showInactive() on a transparent, click-through, non-focusable window without taskbar button',
    'OS focus: focus()/app.focus() counted; isFocused() forced true only for the keyboard checks',
    'keys: webContents.sendInputEvent into the workbench view (Chromium input path, shell before-input-event); no physical keyboard' +
      (mac ? '; never the NSMenu key-equivalent dispatch' : ''),
    ...(mac
      ? ['menu: application menu items clicked by the probe (their accelerators are not injectable)']
      : []),
    'minimize: counted, never performed',
    'folder picker, OS key store and external browser: synthetic',
    'OS events emitted by the probe: ' + (mac ? 'Dock activate, power-off' : 'session-end')
  ],
  launches: [],
  checks: [],
  notes: []
}
let failures = 0
const startedAt = Date.now()
function check(id, ok, detail = {}, { soft = false } = {}) {
  report.checks.push({
    id,
    ok: !!ok,
    ...(soft ? { soft } : {}),
    seconds: Math.round((Date.now() - startedAt) / 1000),
    ...detail
  })
  if (!ok) {
    failures++
    console.log('FAIL', id, JSON.stringify(detail).slice(0, 600))
    if (!soft) throw Object.assign(Error('Check failed: ' + id), { counted: true })
  } else console.log('ok  ', id)
}
// Neither passed nor failed: this runner cannot produce the condition the
// check needs. Listed in the result as unsupported, with the reason.
function unsupported(id, reason, detail = {}) {
  report.checks.push({
    id,
    ok: null,
    outcome: 'unsupported',
    reason,
    seconds: Math.round((Date.now() - startedAt) / 1000),
    ...detail
  })
  console.log('n/a ', id, '(' + reason + ')')
}

// ---------------------------------------------------------------- copy
const copy = {
  zh: {
    signIn: '用 AG 账户登录',
    choose: '选择本地文件夹',
    workspace: '工作台',
    quit: '退出 AG_>？',
    quitButtons: ['退出 AG_>', '取消'],
    close: '让 AG_> 在后台继续运行？',
    closeButtons: ['在后台运行', '退出 AG_>', '取消'],
    intro: ['关闭窗口后任务会继续。可从系统托盘或再次打开 AG_> 回到窗口。', '', '如果退出：'],
    active: '正在运行的回合、后台作业和生成任务会被中断。',
    unknown: '无法确认是否还有任务在运行，退出可能会中断它们。',
    terminals: '打开的终端会关闭，终端里正在运行的命令也会停止。',
    scheduled: 'AG_> 关闭期间，定时任务不会运行。',
    noReplay: '再次打开时不会自动重发被中断的模型请求。',
    tray: 'AG_> 正在后台运行',
    trayMenu: ['打开 AG_>', '-', '退出 AG_>'],
    closePage: '关闭页面或窗口',
    settings: '设置…'
  },
  en: {
    signIn: 'Sign in with AG',
    choose: 'Choose local folder',
    workspace: 'Workspace',
    quit: 'Quit AG_>?',
    quitButtons: ['Quit AG_>', 'Cancel'],
    close: 'Keep AG_> running in the background?',
    closeButtons: ['Keep running in background', 'Quit AG_>', 'Cancel'],
    intro: [
      'Work continues after the window closes. Return to it from the system tray or by opening AG_> again.',
      '',
      'If you quit:'
    ],
    active: 'Running turns, background jobs and generation will be interrupted.',
    unknown: 'AG_> could not confirm whether tasks are still running. Quitting may interrupt them.',
    terminals: 'Open terminals will close, and commands running in them will stop.',
    scheduled: 'Scheduled tasks will not run while AG_> is closed.',
    noReplay: 'Interrupted model requests are not resent automatically when AG_> reopens.',
    tray: 'AG_> is running in the background',
    trayMenu: ['Open AG_>', '-', 'Quit AG_>'],
    closePage: 'Close Page or Window',
    settings: 'Settings…'
  }
}
// Expected lines, derived independently from the work the Host reported.
function lines(t, work) {
  const out = []
  if (work.active) out.push(t.active)
  else if (work.unknown) out.push(t.unknown)
  if (work.terminals) out.push(t.terminals)
  if (work.scheduled) out.push(t.scheduled)
  if (work.active || work.unknown) out.push(t.noReplay)
  return out
}
function expectBox(id, box, t, kind, work, owner) {
  const quit = kind === 'quit'
  const expected = {
    type: mac ? 'warning' : 'none',
    title: 'AG_>',
    message: quit ? t.quit : t.close,
    buttons: quit ? t.quitButtons : t.closeButtons,
    defaultId: 0,
    cancelId: quit ? 1 : 2,
    noLink: true,
    detail: (quit ? lines(t, work) : [...t.intro, ...lines(t, work)]).join('\n'),
    owner,
    icon: !mac
  }
  const actual = Object.fromEntries(Object.keys(expected).map(key => [key, box?.[key]]))
  check(id, box && JSON.stringify(actual) === JSON.stringify(expected), { expected, actual })
}

// ---------------------------------------------------------------- loopback AG and model fixture
const fixture = { ...grant(), group_name: 'Lifecycle · 验收', group_platform: 'composite' }
const requests = []
const held = new Map()
const paths = []
const server = createServer(async (req, res) => {
  paths.push(req.method + ' ' + req.url.split('?')[0])
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/api/v1/desktop/capabilities') return res.end(JSON.stringify({ version: 1, pkce: 'S256' }))
  if (req.url === '/api/v1/desktop/token') {
    for await (const _ of req);
    return res.end(JSON.stringify(fixture))
  }
  if (req.url === '/api/v1/desktop/revoke') return res.end('{}')
  if (req.headers.authorization !== 'Bearer ' + fixture.access_token) return res.writeHead(401).end('{}')
  if (req.url === '/v1/models')
    return res.end(JSON.stringify({ data: [{ id: 'claude-contract' }, { id: 'gpt-contract' }] }))
  if (req.url === '/v1/usage')
    return res.end(
      JSON.stringify({
        mode: 'unrestricted',
        planName: 'Lifecycle',
        remaining: 28.53,
        balance: 28.53,
        usage: { total: { requests: 0, total_tokens: 0, actual_cost: 0 } }
      })
    )
  if (req.url === '/v1/chat/completions') return chat(req, res)
  res.writeHead(404).end('{}')
})
async function chat(req, res) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks))
  const last = body.messages.at(-1)
  // DSH may append reminder messages after the person's text: the newest
  // marker in any user message names the Turn.
  let marker = null
  for (const message of body.messages.filter(m => m.role === 'user'))
    for (const match of JSON.stringify(message.content ?? '').matchAll(/(?:HoldTurnAG|ScheduledTurnAG)-\d+/g))
      marker = match[0]
  const entry = {
    seq: requests.length,
    at: Date.now(),
    launch: current?.label,
    model: body.model,
    marker,
    tools: (body.tools ?? []).length,
    messages: body.messages.length,
    lastRole: last?.role,
    held: false,
    released: null,
    finished: null,
    aborted: null
  }
  requests.push(entry)
  res.setHeader('Content-Type', 'text/event-stream')
  res.on('close', () => {
    if (!res.writableFinished) entry.aborted = Date.now()
  })
  const frame = (delta, finish = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-lifecycle',
      created: 1,
      model: body.model,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: finish }]
    }) +
    '\n\n'
  res.write(frame({ role: 'assistant', content: '' }))
  // Only an Agent Turn (with tools) is held; any auxiliary request answers at once.
  if (marker && entry.tools > 0 && last?.role === 'user') {
    entry.held = true
    res.write(frame({ content: 'Working ' }))
    await new Promise(resolve => {
      held.set(marker, () => {
        entry.released = Date.now()
        resolve()
      })
      res.once('close', resolve)
    })
    held.delete(marker)
    if (entry.aborted || res.destroyed) return
  }
  res.write(frame({ content: marker ? 'LifecycleReply ' + marker : 'LifecycleReply' }))
  res.write(frame({}, 'stop'))
  res.end('data: [DONE]\n\n')
  entry.finished = Date.now()
}
const site = 'http://127.0.0.1:' + (await listenLocal(server))
const turns = marker => requests.filter(r => r.marker === marker && r.tools > 0)

// ---------------------------------------------------------------- offline guard for the Host
const blockedLog = join(work, 'blocked.log')
const guard = join(work, 'offline.mjs')
await writeFile(
  guard,
  `import net from 'node:net'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const local = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)
const note = host => { try { appendFileSync(${JSON.stringify(blockedLog)}, String(host) + '\\n') } catch {} }
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof first === 'object' ? first.host : args[1]
  if (typeof host === 'string' && !local(host)) { note(host); throw Error('Outside the lifecycle lab') }
  return connect.apply(this, args)
}
const request = globalThis.fetch
globalThis.fetch = (address, ...rest) => {
  const host = new URL(address.url ?? address).hostname
  if (!local(host)) { note(host); return Promise.reject(Error('Outside the lifecycle lab')) }
  return request(address, ...rest)
}
syncBuiltinESMExports()
`,
  { flag: 'wx' }
)

// ---------------------------------------------------------------- Electron launches
const env = {
  AG_REVIEW_ORIGIN: site,
  HOME: home,
  USERPROFILE: home,
  TEMP: home,
  TMP: home,
  APPDATA: home,
  LOCALAPPDATA: home,
  ...(mac
    ? {
        CFFIXED_USER_HOME: home,
        TMPDIR: home + '/',
        LANG: 'en_US.UTF-8',
        SHELL: '/bin/zsh',
        AG_MAC_NODE: process.env.AG_MAC_NODE
      }
    : {})
}
if (process.env.AG_SHIPPED) env.AG_SHIPPED = process.env.AG_SHIPPED
for (const key of [
  'PATH',
  'SystemRoot',
  'WINDIR',
  'ProgramData',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'PATHEXT',
  'COMSPEC',
  'SYSTEMDRIVE'
])
  if (process.env[key]) env[key] = process.env[key]
const entry = join(import.meta.dirname, 'lifecycle-preload.cjs')
const args = [
  '--user-data-dir=' + data,
  '--disable-background-networking',
  '--noerrdialogs',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  ...(mac
    ? ['--use-mock-keychain', '--disable-breakpad', '--disable-crash-reporter', '--mute-audio']
    : ['--disable-features=CalculateNativeWinOcclusion']),
  entry
]
let current
async function launch(label, language) {
  await writeFile(join(data, 'ag-language'), language)
  const config = join(work, 'config-' + label + '.json')
  await writeFile(
    config,
    JSON.stringify({
      bundle,
      home,
      data,
      folder,
      origin: site,
      guard: pathToFileURL(guard).href,
      shim: join(work, 'electron-shim-' + label + '.mjs'),
      final: join(work, 'final-' + label + '.json')
    })
  )
  const started = Date.now()
  const app = await playwright._electron.launch({
    executablePath,
    args,
    env: { ...env, AG_LIFECYCLE_CONFIG: config },
    timeout: 30000
  })
  current = watchLaunch({ label, language, t: copy[language], app, config, started })
  const tab = await app.firstWindow()
  tab.setDefaultTimeout(30000)
  tab.on('pageerror', error => report.notes.push(label + ' shell error: ' + error.message.slice(0, 160)))
  await tab.waitForSelector('.caption')
  current.tab = tab
  report.launches.push({ label, language, pid: current.proc.pid })
  return current
}
const evaluate = (h, fn, arg) => h.app.evaluate(fn, arg)
async function state(h) {
  return evaluate(h, ({ app, BrowserWindow, Menu }) => {
    const p = app.lifecycleProbe
    const win = BrowserWindow.fromId(p.windowId)
    const view = win && !win.isDestroyed() ? win.contentView.children[0] : undefined
    const describe = menu =>
      menu?.items.map(item => ({
        id: item.id,
        label: item.label,
        role: item.role,
        enabled: item.enabled,
        accelerator: item.accelerator,
        submenu: describe(item.submenu)
      }))
    return {
      boxes: p.boxes,
      trays: p.trays,
      counters: { ...p.counters },
      host: JSON.parse(JSON.stringify(p.host)),
      hides: [...p.hides],
      blocked: p.blocked,
      marks: { ...p.marks },
      inputs: [...(p.inputs ?? [])],
      keySeen: [...(p.keySeen ?? [])],
      ignoreMenu: [...(p.ignoreMenu ?? [])],
      windows: BrowserWindow.getAllWindows().length,
      window: win && {
        id: win.id,
        destroyed: win.isDestroyed(),
        visible: !win.isDestroyed() && win.isVisible(),
        minimized: !win.isDestroyed() && win.isMinimized(),
        opacity: win.isDestroyed() ? null : win.getOpacity(),
        focusable: win.isDestroyed() ? null : win.isFocusable()
      },
      view: view && { id: view.webContents.id, url: view.webContents.getURL(), visible: view.getVisible() },
      menu: describe(Menu.getApplicationMenu()) ?? null
    }
  })
}
async function until(h, predicate, label, timeout = 30000) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeout) {
    last = await state(h)
    if (predicate(last)) {
      // The product removes the tray on the next turn of the event loop.
      await delay(300)
      return state(h)
    }
    await delay(150)
  }
  throw Error('Timed out: ' + label + ' ' + JSON.stringify(last).slice(0, 900))
}
async function untilValue(fn, label, timeout = 30000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await fn()
    if (value) return value
    await delay(150)
  }
  throw Error('Timed out: ' + label)
}
const product = (h, fn, arg) =>
  evaluate(
    h,
    async ({ app, BrowserWindow }, [source, value]) => {
      const win = BrowserWindow.fromId(app.lifecycleProbe.windowId)
      const wc = win.contentView.children[0].webContents
      return wc.executeJavaScript('(' + source + ')(' + JSON.stringify(value) + ')')
    },
    [String(fn), arg ?? null]
  )
const box = async (h, seq) => (await until(h, s => s.boxes.length > seq, 'box ' + seq, 20000)).boxes[seq]
const answer = (h, seq, response) =>
  evaluate(h, ({ app }, [seq, response]) => app.lifecycleProbe.answer(seq, response), [seq, response])
const closeWindow = (h, times = 1) =>
  evaluate(
    h,
    ({ app, BrowserWindow }, times) => {
      app.lifecycleProbe.marks.closeRequested = Date.now()
      const win = BrowserWindow.fromId(app.lifecycleProbe.windowId)
      for (let i = 0; i < times; i++) win.close()
    },
    times
  )
const quitApp = h =>
  evaluate(h, ({ app }) => {
    app.lifecycleProbe.marks.quitRequested = Date.now()
    app.quit()
  }).catch(() => {})
const waitExit = h => lifecycleExit(h, evidence)
// A real second launch with the same profile and entry. It must hand over to
// the running shell and exit before creating any window.
async function secondLaunch(h) {
  const child = spawn(executablePath, args, {
    env: { ...env, AG_LIFECYCLE_CONFIG: h.config, AG_LIFECYCLE_ROLE: 'second' },
    stdio: 'ignore',
    windowsHide: true
  })
  return waitChild(child, 30000)
}
async function openWorkbench(h) {
  const t = h.t
  const button = name => h.tab.getByRole('button', { name, exact: true }).first()
  await h.tab.waitForFunction(
    names => [...document.querySelectorAll('button')].some(b => names.includes(b.innerText.trim())),
    [t.signIn, t.workspace, t.choose]
  )
  if (await button(t.signIn).isVisible()) {
    await button(t.signIn).click()
    await h.tab.waitForTimeout(800)
    await button(t.choose).click()
  } else if (
    await button(t.choose)
      .isVisible()
      .catch(() => false)
  )
    await button(t.choose).click()
  await button(t.workspace).click()
  await untilValue(
    async () =>
      (await state(h)).view?.url?.startsWith('http://127.0.0.1') &&
      (await product(h, () => !!document.querySelector('[contenteditable="true"][role="textbox"]')).catch(
        () => false
      )),
    'native workbench',
    120000
  )
  return until(h, s => s.host.ready.length > 0, 'Host ready', 60000)
}
async function sendTurn(h, text) {
  await product(h, () => document.querySelector('[contenteditable="true"][role="textbox"]').focus())
  await evaluate(
    h,
    ({ app, BrowserWindow }, text) =>
      BrowserWindow.fromId(app.lifecycleProbe.windowId).contentView.children[0].webContents.insertText(text),
    text
  )
  const selector = 'button[aria-label="发送消息"]:enabled,button[aria-label="Send message"]:enabled'
  await untilValue(() => product(h, s => !!document.querySelector(s), selector), 'send button', 15000)
  await product(h, s => document.querySelector(s).click(), selector)
}
// ---------------------------------------------------------------- keys
// Each press reaches the workbench view as Chromium receives a real one:
// keyDown, a char event when it types text, keyUp (see the header).
const P = mac ? 'Cmd' : 'Ctrl'
const primary = mac ? 'meta' : 'control'
const composer = '[contenteditable="true"][role="textbox"]'
const press = (h, keys) =>
  evaluate(
    h,
    ({ app, BrowserWindow }, keys) => {
      const wc = BrowserWindow.fromId(app.lifecycleProbe.windowId).contentView.children[0].webContents
      for (const [keyCode, text, modifiers = []] of keys) {
        wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
        if (text) wc.sendInputEvent({ type: 'char', keyCode: text, modifiers })
        wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
      }
    },
    keys
  )
const key = (h, keyCode, modifiers = []) => press(h, [[keyCode, null, modifiers]])
const focusComposer = h => product(h, s => document.querySelector(s).focus(), composer)
const draftText = h =>
  product(h, s => document.querySelector(s)?.innerText.replace(/\s+/g, ' ').trim() ?? null, composer).catch(
    () => null
  )
const draft = 'keysdraft14'
// Why this runner cannot route keys (hidden macOS window only), or null.
let keyGap = null
// Close the window to the background. Windows asks while work would be lost
// (the probe answers Keep running); macOS hides at once without asking.
async function closeToBackground(h, inspect) {
  const before = await state(h)
  await closeWindow(h)
  if (mac) {
    const s = await until(h, s => s.hides.length > before.hides.length, 'macOS close hides')
    const r = macBackground(before, s)
    check(
      'macOS close hides without a box (one original hide(); same window, view and Host; nothing sent)',
      hid(r),
      r
    )
    return s
  }
  const b = await box(h, before.boxes.length)
  if (inspect) inspect(b, await state(h))
  await answer(h, b.seq, 0)
  return until(h, s => !s.window.visible && s.trays.length > before.trays.length, 'hidden with tray')
}
// macOS: what one close to the Dock did since `before`. The runner never
// displays the window, so macOS sends no 'hide' event; the evidence is the
// calls that reached the original hide() (preload). It hid when there was
// exactly one, on this window, the window, its view and the Host were kept,
// and no box, quit or quit inspection followed. `shortcuts` is what the
// workbench may receive: nothing, or the one command of a menu item.
function macBackground(before, s, shortcuts = 0) {
  const calls = s.hides.slice(before.hides.length)
  return {
    hideCalls: calls.length,
    original: s.marks.hideOriginal === true,
    thisWindow: calls.every(c => c.window === before.window.id),
    windowKept:
      s.windows === 1 &&
      !s.window.destroyed &&
      s.window.id === before.window.id &&
      !!s.view &&
      s.view.id === before.view?.id &&
      s.view.url === before.view?.url,
    hostKept:
      s.host.pids.length === before.host.pids.length &&
      s.host.exits.length === before.host.exits.length &&
      s.host.instances.every(instance => hostRunning(s, instance)),
    boxes: s.boxes.length - before.boxes.length,
    quits: s.counters.beforeQuit - before.counters.beforeQuit,
    inspections: s.host.sent.length - before.host.sent.length,
    shortcuts: s.inputs.slice(before.inputs.length).map(i => i.commandId ?? i.code ?? i.kind),
    expectedShortcuts: shortcuts
  }
}
const hid = r =>
  r.hideCalls === 1 &&
  r.original &&
  r.thisWindow &&
  r.windowKept &&
  r.hostKept &&
  r.boxes === 0 &&
  r.quits === 0 &&
  r.inspections === 0 &&
  r.shortcuts.length === r.expectedShortcuts
// The window from the product's calls since `away`, the state right after it
// was hidden. Windows: the stand-in window really shows and hides. macOS: it
// is never displayed, so it came back when show() was called again since, and
// stayed hidden while it was not.
const revealed = (s, away) => (mac ? s.counters.show > away.counters.show : s.window.visible)
const stillHidden = (s, away) => (mac ? s.counters.show === away.counters.show : !s.window.visible)
const viewText = h => product(h, () => document.body.innerText)
const inspections = s => ({ sent: s.host.sent.length, answers: s.host.answers.length })
const lastAnswer = s => s.host.answers.at(-1)
const workOf = a => ({ active: a.activeTasks, terminals: a.terminals, scheduled: a.scheduledTasks })
const visible = s => (mac ? true : s.window.visible)

// Storage helpers: the Host's own JSON storages in its isolated DSH_HOME.
const dshHome = () => isolatedHostHome(join(data, 'harness'))
async function storage(name, optional = false) {
  const file = join(await dshHome(), 'storages', name + '.json')
  const value = readFile(file, 'utf8').then(JSON.parse)
  return optional ? value.catch(() => null) : value
}
// The Host's own Session log (zstd JSONL) that contains a marker, with its Turn end reasons.
async function sessionWith(marker) {
  if (typeof zlib.zstdDecompressSync !== 'function') return null
  const root = join(await dshHome(), 'sessions')
  for (const dir of await readdir(root).catch(() => []))
    for (const id of await readdir(join(root, dir)).catch(() => [])) {
      let text
      try {
        text = zlib
          .zstdDecompressSync(await readFile(join(root, dir, id, 'session.v4.jsonl.zstd')))
          .toString('utf8')
      } catch {
        continue
      }
      if (!text.includes(marker)) continue
      const ends = text.split('\n').flatMap(line => {
        try {
          const event = JSON.parse(line)
          return /turn\/end/.test(String(event.type ?? event.kind))
            ? [event.data?.reason ?? event.reason ?? null]
            : []
        } catch {
          return []
        }
      })
      return { id, ends }
    }
  return null
}

// ================================================================ run
// A watchdog can only ask the current lab instance to close. No scan,
// no escalation to other processes, no successful receipt on timeout.
const watchdog = setTimeout(() => {
  console.error('Lifecycle deadline exceeded; keeping scratch')
  failures++
  const app = current?.app
  if (!app) process.exit(2)
  void closeElectron(app, 10000).finally(() => process.exit(2))
}, 16 * 60000)
watchdog.unref()
try {
  // ------------------------------------------------------------ Launch 0: idle close (English)
  {
    const h = await launch('0-idle', 'en')
    let s = await state(h)
    check('window hidden from the desktop', s.window.opacity === 0 && s.window.focusable === false, {
      window: s.window
    })
    check('electron imports served by the tray stand-in shim', s.marks.electronImports?.includes('Tray'), {
      imports: s.marks.electronImports
    })
    if (!mac) check('Windows keeps no application menu', s.menu === null, { menu: s.menu })
    await openWorkbench(h)
    s = await state(h)
    const host = s.host.instances[0]
    check('Host runs with the offline guard', s.host.guarded >= 1 && !!host, { guarded: s.host.guarded })
    if (mac) {
      // macOS closing only hides; an idle Command-Q then quits without asking.
      await closeToBackground(h)
      await quitApp(h)
    } else await closeWindow(h)
    const exit = await waitExit(h)
    const f = exit.final
    if (mac) {
      check(
        'idle quit (macOS) exits without a box',
        exit.code === 0 && f.boxes.length === 0 && hostEnded(exit.final, host),
        {
          code: exit.code,
          boxes: f.boxes.length
        }
      )
    } else {
      check('idle close quits without a box (Windows)', exit.code === 0 && f.boxes.length === 0, {
        code: exit.code,
        boxes: f.boxes.length
      })
      check(
        'idle Host answered the quit inspection over IPC',
        f.host.answers.length === 1 &&
          JSON.stringify(workOf(f.host.answers[0])) ===
            JSON.stringify({ active: false, terminals: false, scheduled: false }),
        { answers: f.host.answers }
      )
      check(
        'Host stopped with the shell',
        f.host.exits.some(e => e.instance === host && e.code === 0) && hostEnded(exit.final, host),
        {
          exits: f.host.exits
        }
      )
    }
  }

  // ------------------------------------------------------------ profile changes between launches
  const dsh = await dshHome()
  const manifest = join(dsh, 'profiles', 'desktop', 'package.json')
  const profile = JSON.parse(await readFile(manifest, 'utf8'))
  assert.ok(Array.isArray(profile.dsh?.profile?.bundles))
  if (!profile.dsh.profile.bundles.includes('@deepseek-ai/dsh-session-auto-resume'))
    profile.dsh.profile.bundles.push('@deepseek-ai/dsh-session-auto-resume')
  await writeFile(manifest, JSON.stringify(profile, null, 2) + '\n')
  const scheduleFile = join(dsh, 'storages', 'schedule.json')
  const seedSchedule = async tasks => {
    let unit
    try {
      unit = JSON.parse(await readFile(scheduleFile, 'utf8'))
    } catch {
      unit = { unit: { name: 'schedule', version: 2 }, global: null, tables: { tasks: {} } }
    }
    unit.tables ??= {}
    unit.tables.tasks ??= {}
    for (const [id, task] of Object.entries(tasks)) unit.tables.tasks[id] = task
    await mkdir(dirname(scheduleFile), { recursive: true })
    await writeFile(scheduleFile, JSON.stringify(unit, null, 2) + '\n')
  }
  await seedSchedule({
    'lifecycle-far': {
      record: {
        id: 'lifecycle-far',
        kind: 'at',
        title: 'Lifecycle far',
        prompt: 'Lifecycle far task. Never due during the probe.',
        scheduledAt: '2099-01-01T01:00:00.000Z'
      },
      status: 'active'
    }
  })

  // ------------------------------------------------------------ Launch A: Chinese lifecycle
  {
    const h = await launch('A-zh', 'zh')
    const t = h.t
    let s = await openWorkbench(h)
    const host = s.host.instances[0]
    const windowId = s.window.id
    const viewId = s.view.id
    const viewURL = s.view.url
    check('workbench shown in the hidden window', s.windows === 1 && visible(s) && s.view.visible, {
      window: s.window
    })

    // A2. The Host does not answer: the shell waits for the deadline, then asks.
    await evaluate(h, ({ app }) => {
      app.lifecycleProbe.dropInspection = true
    })
    let before = s.boxes.length
    await quitApp(h)
    let b = await box(h, before)
    s = await state(h)
    const waited = b.at - s.marks.quitRequested
    check('unanswered inspection waits for the 2 s deadline', waited >= 1900 && waited < 5000, {
      waitedMs: waited,
      sent: s.host.sent.at(-1)
    })
    expectBox('fallback quit box (zh)', b, t, 'quit', { unknown: true }, !mac)
    await answer(h, b.seq, 1)
    await evaluate(h, ({ app }) => {
      app.lifecycleProbe.dropInspection = false
    })
    await delay(800)
    s = await state(h)
    check('Cancel keeps the shell and Host', visible(s) && s.host.pids.length === 1 && hostRunning(s, host), {
      window: s.window,
      hosts: s.host.pids
    })

    // A3. Only a schedule is active. Windows: closing asks, Cancel stays.
    // macOS: closing hides at once; Command-Q asks.
    before = s.boxes.length
    let asked = inspections(s)
    if (mac) {
      const shown = s
      await closeWindow(h)
      s = await until(h, s => s.hides.length > shown.hides.length, 'macOS close hides')
      const r = macBackground(shown, s)
      check(
        'macOS close hides without asking or inspecting (one original hide(); same window and Host)',
        hid(r),
        r
      )
      await quitApp(h)
    } else await closeWindow(h)
    b = await box(h, before)
    s = await state(h)
    let reply = lastAnswer(s)
    check(
      'Host reports an active schedule whose Session is not loaded',
      reply &&
        reply.scheduledTasks === true &&
        reply.activeTasks === false &&
        s.host.sent.length === asked.sent + 1,
      { reply }
    )
    expectBox(
      'schedule-only ' + (mac ? 'quit' : 'close') + ' box (zh)',
      b,
      t,
      mac ? 'quit' : 'close',
      workOf(reply),
      !mac
    )
    await answer(h, b.seq, mac ? 1 : 2)
    await delay(600)
    s = await state(h)
    check('Cancel keeps the window and Host', visible(s) && hostRunning(s, host), { window: s.window })

    // A4-A5. A live Turn; repeated requests join one box. Cancel.
    // Windows: two close clicks and a quit. macOS: three quits (close never asks).
    await sendTurn(h, 'HoldTurnAG-1 Please answer briefly.')
    await untilValue(
      () => turns('HoldTurnAG-1').length === 1 && turns('HoldTurnAG-1')[0].held,
      'held Turn 1',
      60000
    )
    s = await state(h)
    before = s.boxes.length
    asked = inspections(s)
    const focusBefore = s.counters.focus + s.counters.appFocus
    await evaluate(
      h,
      ({ app, BrowserWindow }, mac) => {
        const win = BrowserWindow.fromId(app.lifecycleProbe.windowId)
        if (mac) {
          app.quit()
          app.quit()
        } else {
          win.close()
          win.close()
        }
        app.quit()
      },
      mac
    )
    b = await box(h, before)
    await delay(900)
    s = await state(h)
    reply = lastAnswer(s)
    check(
      'repeated close/quit requests join one box and one inspection',
      s.boxes.length === before + 1 &&
        s.host.sent.length === asked.sent + 1 &&
        s.counters.focus + s.counters.appFocus === focusBefore + 2,
      {
        boxes: s.boxes.length - before,
        inspections: s.host.sent.length - asked.sent,
        focus: s.counters.focus + s.counters.appFocus - focusBefore
      }
    )
    check('Host reports the running Turn', reply?.activeTasks === true, { reply })
    expectBox(
      'live-work ' + (mac ? 'quit' : 'close') + ' box (zh)',
      b,
      t,
      mac ? 'quit' : 'close',
      { ...workOf(reply), active: true },
      !mac
    )
    await answer(h, b.seq, mac ? 1 : 2)
    await delay(800)
    s = await state(h)
    check(
      'Cancel leaves the Turn streaming, nothing resent',
      visible(s) &&
        turns('HoldTurnAG-1').length === 1 &&
        !turns('HoldTurnAG-1')[0].aborted &&
        hostRunning(s, host),
      { turn: turns('HoldTurnAG-1') }
    )

    // A6. Keep running in the background, finish the Turn hidden, reopen by a second launch.
    s = await closeToBackground(h)
    const away = s
    const tray = s.trays.at(-1)
    if (!mac)
      check(
        'background shows a tray entry (stand-in) with Chinese labels and a non-empty icon',
        tray &&
          !tray.destroyed &&
          tray.empty === false &&
          tray.tooltip === t.tray &&
          JSON.stringify(tray.menu) === JSON.stringify(t.trayMenu),
        { tray }
      )
    check('Host keeps running while hidden', hostRunning(s, host) && s.host.pids.length === 1, {
      hosts: s.host.pids
    })
    held.get('HoldTurnAG-1')()
    await untilValue(() => turns('HoldTurnAG-1')[0].finished, 'Turn 1 finished', 30000)
    await untilValue(
      async () => (await viewText(h)).includes('LifecycleReply HoldTurnAG-1'),
      'reply shown',
      30000
    )
    s = await state(h)
    check('Turn completes while the window is hidden', stillHidden(s, away), {
      window: s.window,
      shows: s.counters.show - away.counters.show
    })
    const second = await secondLaunch(h)
    s = await until(h, s => s.counters.secondInstance > 0 && revealed(s, away), 'second launch reveals')
    check(
      'second launch reopens the same window, view, session and Host',
      second.code === 0 &&
        s.windows === 1 &&
        s.window.id === windowId &&
        s.view.id === viewId &&
        s.view.url === viewURL &&
        s.host.pids.length === 1 &&
        hostRunning(s, host) &&
        (mac || !!s.trays.at(-1).destroyed),
      {
        second,
        window: s.window,
        shows: s.counters.show - away.counters.show,
        view: { same: s.view.id === viewId, sameURL: s.view.url === viewURL },
        tray: s.trays.at(-1)
      }
    )
    check('one send: reopening resent nothing', turns('HoldTurnAG-1').length === 1, {
      requests: requests.map(r => ({ marker: r.marker, tools: r.tools, launch: r.launch }))
    })

    // A7. Tray click, tray Open and tray Quit (Windows); Dock activation (macOS).
    await sendTurn(h, 'HoldTurnAG-2 Please answer briefly.')
    await untilValue(() => turns('HoldTurnAG-2')[0]?.held, 'held Turn 2', 60000)
    const toBackground = () => closeToBackground(h)
    if (mac) {
      s = await toBackground()
      const shows = s.counters.show
      await evaluate(h, ({ app }) => app.emit('activate', {}, false))
      s = await until(h, s => s.counters.show > shows, 'Dock activate reveals')
      check('Dock activation (stand-in event) reveals the same window', s.window.id === windowId, {})
    } else {
      s = await toBackground()
      const traysBefore = s.trays.length
      await evaluate(h, ({ app }) => app.lifecycleProbe.trayObjects.at(-1).emit('click'))
      s = await until(h, s => s.window.visible, 'tray click reveals')
      check(
        'tray click reopens the same window and removes the tray',
        s.window.id === windowId && !!s.trays[traysBefore - 1].destroyed,
        {
          tray: s.trays[traysBefore - 1]
        }
      )
      s = await toBackground()
      await evaluate(
        h,
        ({ app }, label) =>
          app.lifecycleProbe.trayObjects
            .at(-1)
            .menu.items.find(i => i.label === label)
            .click(),
        t.trayMenu[0]
      )
      s = await until(h, s => s.window.visible, 'tray Open reveals')
      check('tray Open reopens the same window', s.window.id === windowId && !!s.trays.at(-1).destroyed, {})
      s = await toBackground()
      before = s.boxes.length
      await evaluate(
        h,
        ({ app }, label) =>
          app.lifecycleProbe.trayObjects
            .at(-1)
            .menu.items.find(i => i.label === label)
            .click(),
        t.trayMenu[2]
      )
      b = await box(h, before)
      s = await state(h)
      reply = lastAnswer(s)
      expectBox(
        'tray Quit asks without an owner window while hidden (zh)',
        b,
        t,
        'quit',
        { ...workOf(reply), active: true },
        false
      )
      await answer(h, b.seq, 1)
      await delay(800)
      s = await state(h)
      check(
        'Cancel from the tray keeps it hidden and running',
        !s.window.visible && !s.trays.at(-1).destroyed && hostRunning(s, host),
        {
          tray: s.trays.at(-1)
        }
      )
      await secondLaunch(h)
      s = await until(h, s => s.window.visible, 'second launch reveals again')
      check(
        'tray removed once the window is back',
        !!s.trays.at(-1).destroyed && s.trays.every(x => x.destroyed),
        {
          trays: s.trays.length
        }
      )
    }
    check(
      'Turn 2 still streaming after the reopen paths',
      !turns('HoldTurnAG-2')[0].aborted && turns('HoldTurnAG-2').length === 1,
      {}
    )

    // A9. Quit while Turn 2 runs: confirm. The shell and Host stop; the stream is cut.
    s = await state(h)
    before = s.boxes.length
    await quitApp(h)
    b = await box(h, before)
    s = await state(h)
    reply = lastAnswer(s)
    expectBox('quit box with a running Turn (zh)', b, t, 'quit', { ...workOf(reply), active: true }, !mac)
    const confirmed = Date.now()
    await answer(h, b.seq, 0)
    const exit = await waitExit(h)
    check(
      'confirmed quit stops the shell and the Host',
      exit.code === 0 && exit.final.host.exits.some(e => e.instance === host) && hostEnded(exit.final, host),
      { code: exit.code, exits: exit.final.host.exits }
    )
    await untilValue(() => turns('HoldTurnAG-2')[0].aborted, 'Turn 2 stream cut', 10000).catch(() => null)
    const cut = turns('HoldTurnAG-2')[0]
    check('the interrupted Turn stream was cut, not completed', !!cut.aborted && !cut.finished, {
      turn: cut
    })
    // The Host ends the stream itself; a Host that hung would lose it after the grace period.
    check(
      'the model stream stopped within the grace period after the quit was confirmed',
      !!cut.aborted && cut.aborted - confirmed < hostStreamGrace + 1000,
      { afterConfirmMs: cut.aborted && cut.aborted - confirmed, graceMs: hostStreamGrace }
    )
  }
  // What the quit itself left behind. Nothing is seeded: the Host's own Session
  // log and session-auto-resume storage are read as the quit wrote them.
  let resume = await storage('session_auto_resume', true)
  report.notes.push(
    'session_auto_resume after launch A: ' + JSON.stringify(resume?.tables?.running ?? null).slice(0, 300)
  )
  const interrupted = await sessionWith('HoldTurnAG-2')
  const lastEnd = interrupted?.ends.at(-1)
  report.interruptedTurn = interrupted && { session: interrupted.id, lastEnd }
  check('the interrupted Turn is in a Session log with an end record', !!interrupted?.ends.length, {
    interrupted: report.interruptedTurn
  })
  // As in upstream Desktop: the shutdown disposes the running Turn. Before the
  // fix the shell cut the stream first and the Turn failed with TRANSPORT.
  check(
    'the quit ended the running Turn as interrupted by the shutdown, not as a transport error',
    (lastEnd?.kind === 'aborted' && lastEnd.reason?.kind === 'disposed') || lastEnd?.kind === 'interrupted',
    { lastEnd }
  )
  const resumeId = interrupted?.id
  check(
    'the quit left the interrupted Session marked for a decision (session-auto-resume)',
    !!resumeId && !!resume?.tables?.running?.[resumeId],
    { running: resume?.tables?.running ?? null, settled: resume?.global?.settled ?? null }
  )

  // ------------------------------------------------------------ Launch B: English, restart and schedule
  const dueAt = new Date(Date.now() + 75000)
  await seedSchedule({
    'lifecycle-soon': {
      record: {
        id: 'lifecycle-soon',
        kind: 'at',
        title: 'Lifecycle soon',
        prompt: 'ScheduledTurnAG-1 Scheduled lifecycle check.',
        scheduledAt: dueAt.toISOString()
      },
      status: 'active'
    }
  })
  {
    const h = await launch('B-en', 'en')
    const t = h.t
    const sentBefore = requests.length
    let s = await openWorkbench(h)
    const host = s.host.instances[0]
    const windowId = s.window.id
    await delay(8000)
    check(
      'restart resends no interrupted Turn',
      turns('HoldTurnAG-1').length === 1 && turns('HoldTurnAG-2').length === 1,
      {
        newRequests: requests.slice(sentBefore).map(r => ({ marker: r.marker, tools: r.tools }))
      }
    )
    resume = await storage('session_auto_resume', true)
    const marker = resume?.tables?.running?.[resumeId]
    check(
      'resume bundle holds the interrupted Session for a decision and sends nothing',
      marker?.awaitingDecision === true && requests.slice(sentBefore).filter(r => r.tools > 0).length === 0,
      { marker, newTurns: requests.slice(sentBefore).filter(r => r.tools > 0).length }
    )
    const card =
      (await untilValue(
        async () => {
          const text = await viewText(h).catch(() => '')
          return /Continue selected|Continue all/.test(text) && text
        },
        'recovery card',
        15000
      ).catch(() => null)) ?? (await viewText(h).catch(() => ''))
    check('recovery card asks before continuing (English)', /Continue selected|Continue all/.test(card), {
      excerpt: card.match(/.{0,60}Continue.{0,60}/)?.[0] ?? null
    })

    // B3. English close box with an active schedule; keep running in the background.
    let before, b, reply
    s = await closeToBackground(h, (b, s) =>
      expectBox('schedule close box (en)', b, t, 'close', workOf(lastAnswer(s)), true)
    )
    const away = s
    if (!mac)
      check(
        'tray stand-in in English',
        s.trays.at(-1).tooltip === t.tray &&
          JSON.stringify(s.trays.at(-1).menu) === JSON.stringify(t.trayMenu),
        { tray: s.trays.at(-1) }
      )

    // B4. The due schedule fires while the window is hidden and runs one Turn.
    await untilValue(
      () => turns('ScheduledTurnAG-1')[0]?.held,
      'scheduled Turn delivered',
      Math.max(30000, dueAt - Date.now() + 60000)
    )
    s = await state(h)
    check('schedule fired while the window was hidden', stillHidden(s, away), {
      window: s.window,
      shows: s.counters.show - away.counters.show,
      dueAt
    })
    before = s.boxes.length
    if (mac) await quitApp(h)
    else
      await evaluate(
        h,
        ({ app }, label) =>
          app.lifecycleProbe.trayObjects
            .at(-1)
            .menu.items.find(i => i.label === label)
            .click(),
        t.trayMenu[2]
      )
    b = await box(h, before)
    s = await state(h)
    reply = lastAnswer(s)
    check('Host reports the scheduled Turn as running', reply?.activeTasks === true, { reply })
    expectBox(
      'quit box during the scheduled Turn (en)',
      b,
      t,
      'quit',
      { ...workOf(reply), active: true },
      false
    )
    await answer(h, b.seq, 1)
    held.get('ScheduledTurnAG-1')()
    await untilValue(() => turns('ScheduledTurnAG-1')[0].finished, 'scheduled Turn finished', 30000)
    s = await state(h)
    check(
      'scheduled Turn ran once without showing the window',
      turns('ScheduledTurnAG-1').length === 1 && stillHidden(s, away),
      {
        scheduled: turns('ScheduledTurnAG-1'),
        shows: s.counters.show - away.counters.show
      }
    )
    await secondLaunch(h)
    s = await until(h, s => s.counters.secondInstance > 0 && revealed(s, away), 'reveal (en)')
    check('same window after the scheduled run', s.window.id === windowId && hostRunning(s, host), {
      shows: s.counters.show - away.counters.show
    })
    before = s.boxes.length
    await quitApp(h)
    b = await box(h, before)
    s = await state(h)
    reply = lastAnswer(s)
    expectBox('quit box with only the schedule (en)', b, t, 'quit', workOf(reply), !mac)
    await answer(h, b.seq, 0)
    const exit = await waitExit(h)
    check('confirmed quit (en) stops both processes', exit.code === 0 && hostEnded(exit.final, host), {
      code: exit.code
    })
  }
  const schedule = await storage('schedule')
  const soon = schedule.tables.tasks['lifecycle-soon']
  check(
    'the delivered schedule is recorded once and ended; the far task stays active',
    soon?.status === 'ended' &&
      !!soon?.lastDelivery &&
      schedule.tables.tasks['lifecycle-far']?.status === 'active',
    {
      soon: {
        status: soon?.status,
        delivered: !!soon?.lastDelivery,
        history: soon?.deliveryHistory?.records?.length
      }
    }
  )

  // ------------------------------------------------------------ Launch C: restart, keyboard close, OS end
  {
    const h = await launch('C-zh', 'zh')
    const t = h.t
    const sentBefore = requests.length
    let s = await openWorkbench(h)
    const host = s.host.instances[0]
    await delay(6000)
    check(
      'second restart: no Turn and no scheduled delivery is replayed',
      requests.slice(sentBefore).filter(r => r.tools > 0).length === 0,
      {
        newRequests: requests.slice(sentBefore).map(r => ({ marker: r.marker, tools: r.tools }))
      }
    )
    // F12: the workbench marks its document so DSH's shortcut client runs as
    // Desktop and publishes its shortcuts to the shell (menu accelerators,
    // Settings and Close Page).
    s = await state(h)
    report.shortcutsBridge = {
      dataPlatform: await product(h, () => document.documentElement.dataset.platform ?? null).catch(
        () => 'error'
      ),
      bridge: await product(h, () => ({
        get: typeof window.dshDesktop?.shortcuts?.get,
        keyboard: typeof window.dshDesktop?.keyboard?.subscribe
      })).catch(() => null),
      shellHandlers: (s.marks.handles ?? []).filter(c => c.includes('shortcuts')),
      getCalls: s.counters.shortcutsGet ?? 0,
      revision: s.marks.shortcutRevision ?? null,
      error: s.marks.shortcutError ?? null
    }
    check(
      'workbench publishes its shortcuts to the shell (needed for Ctrl/Cmd+W and the macOS Settings item)',
      report.shortcutsBridge.dataPlatform === (mac ? 'macos' : 'win32') &&
        report.shortcutsBridge.getCalls > 0 &&
        report.shortcutsBridge.revision !== null,
      report.shortcutsBridge
    )
    // The mark must not turn on DSH's own macOS window chrome, which AG draws in
    // its caption above the view. Compare with upstream's darwin value, set and
    // restored inside one synchronous script, so nothing renders in between.
    report.chromeAudit = await product(h, () => {
      const root = document.documentElement
      const read = () => {
        const style = getComputedStyle(root)
        return {
          topClearance: style.getPropertyValue('--dsh-frame-top-clearance').trim(),
          overlayTop: style.getPropertyValue('--dsh-frame-overlay-top').trim()
        }
      }
      const mark = root.dataset.platform
      const current = read()
      root.dataset.platform = 'darwin'
      const darwin = read()
      root.dataset.platform = mark
      return { mark, current, darwin, restored: root.dataset.platform === mark }
    })
    check(
      'the platform mark leaves DSH macOS window chrome off (darwin would add its traffic-light strip)',
      report.chromeAudit.restored &&
        report.chromeAudit.darwin.topClearance === '48px' &&
        report.chromeAudit.current.topClearance === '' &&
        report.chromeAudit.current.overlayTop === '',
      report.chromeAudit
    )
    const settingsOpen = () =>
      product(h, () => !!document.querySelector('[data-shortcut-modal="settings"]')).catch(() => false)
    const newInputs = (from, to) => to.inputs.slice(from.inputs.length)
    await evaluate(h, ({ app }) => {
      app.lifecycleProbe.focusStandIn = true
    })
    if (mac) {
      // Menu: while the workbench is shown, Settings and Close Page or Window
      // follow its published shortcuts; until then Command-W is a plain close.
      s = await until(
        h,
        s =>
          JSON.stringify(s.menu).includes('dsh-settings-open') &&
          JSON.stringify(s.menu).includes('dsh-page-close'),
        'workbench menu',
        20000
      ).catch(() => state(h))
      const appMenu = s.menu?.[0]?.submenu ?? []
      const windowMenu =
        s.menu?.find(item => item.submenu?.some(entry => entry.role === 'minimize'))?.submenu ?? []
      const settings = appMenu.find(item => item.id === 'dsh-settings-open')
      const close = windowMenu.at(-1)
      report.macMenu = { settings, close }
      check(
        'macOS menu has Settings… and a Command-W close item',
        settings?.label === t.settings && (close?.id === 'dsh-page-close' || close?.role === 'close'),
        report.macMenu
      )
      check(
        'macOS Settings… is enabled and Command-W is Close Page or Window (needs published shortcuts)',
        settings?.enabled === true &&
          close?.id === 'dsh-page-close' &&
          close?.label === t.closePage &&
          close?.enabled === true &&
          close?.accelerator === 'Command+W',
        report.macMenu
      )
      const shows = s.counters.show
      const hides = s.hides.length
      let before = s
      await evaluate(h, ({ Menu }) => Menu.getApplicationMenu().getMenuItemById('dsh-settings-open').click())
      const opened = await untilValue(settingsOpen, 'Settings opens', 10000).catch(() => false)
      s = await state(h)
      check('Settings… reveals the window and opens workbench settings', s.counters.show > shows && opened, {
        opened,
        inputs: newInputs(before, s)
      })
      // Command-W through the installed menu item (focused window passed explicitly).
      const commandW = () =>
        evaluate(h, ({ Menu, BrowserWindow, app }) => {
          const win = BrowserWindow.fromId(app.lifecycleProbe.windowId)
          Menu.getApplicationMenu().getMenuItemById('dsh-page-close').click(undefined, win, win.webContents)
        })
      before = await state(h)
      await commandW()
      const closedPage = await untilValue(
        async () => !(await settingsOpen()),
        'Settings closes',
        10000
      ).catch(() => false)
      await delay(600)
      s = await state(h)
      check(
        'Command-W (menu) closes the open Settings page first; the window stays',
        closedPage && s.hides.length === hides && s.boxes.length === before.boxes.length,
        { closedPage, hideCalls: s.hides.length - hides, inputs: newInputs(before, s) }
      )
      before = s
      await commandW()
      s = await until(h, s => s.hides.length > hides, 'Command-W hides', 15000).catch(() => state(h))
      // The menu item's own command is the one thing the workbench receives.
      const r = macBackground(before, s, 1)
      check(
        'Command-W (menu) closes to the Dock without a box (one original hide(); same window and Host)',
        hid(r) &&
          JSON.stringify(r.shortcuts) === JSON.stringify(['page.close']) &&
          s.boxes.every(b => b.done),
        { ...r, counters: s.counters, inputs: newInputs(before, s) }
      )
      // macOS keys follow below. Bring the window back first; show() is a
      // stand-in there and never displays it.
      const hidden = s.counters.show
      await evaluate(h, ({ app }) => app.emit('activate', {}, false))
      s = await until(h, s => s.counters.show > hidden, 'Dock activate reveals', 10000).catch(() => state(h))
    }
    // Keys, Windows and macOS. A listener added after the shell's own records
    // what the shell decided for each key, and setIgnoreMenuShortcuts calls
    // show whether it kept the application menu off that key. A draft is
    // typed into the composer first and must survive every step.
    {
      const id = {
        path: 'injected keys reach the shell from the focused frame (runner precondition)',
        text: 'typed text reaches the composer through key events (keyDown, char, keyUp)',
        plain: 'keys that are no shortcut still reach the workbench (text editing and Tab unaffected)',
        all: mac
          ? 'Cmd+A is left to the page and the Edit menu (no shell delivery)'
          : 'Ctrl+A is left to the editor and selects the draft (no shell delivery)',
        settings: P + '+, opens workbench Settings through the shell, once (key event)',
        settingsClose: P + '+W closes the open Settings page first; the window stays (key event)',
        files: P + '+P opens the workspace Files page in the right sidebar and focuses it (key event)',
        page: P + '+W closes the focused right-sidebar page before the window (key event)',
        window: mac
          ? 'Cmd+W key closes the window to the Dock without a box (key event)'
          : 'Ctrl+W key reaches the window close decision (hidden runner: needs a focused frame)',
        menu: 'the shell keeps the application menu off the keys it routes, and only those',
        draft: 'the draft survives every shortcut and the close decision'
      }
      await evaluate(h, ({ app, BrowserWindow }) => {
        const p = app.lifecycleProbe
        const wc = BrowserWindow.fromId(p.windowId).contentView.children[0].webContents
        p.keySeen = []
        p.ignoreMenu = []
        wc.on('before-input-event', (event, input) => {
          const frame = wc.focusedFrame
          p.keySeen.push({
            type: input.type,
            code: input.code,
            control: input.control,
            meta: input.meta,
            prevented: event.defaultPrevented,
            frame: frame === null ? null : frame === wc.mainFrame ? 'main' : 'child'
          })
        })
        const ignore = wc.setIgnoreMenuShortcuts
        wc.setIgnoreMenuShortcuts = function (value) {
          p.ignoreMenu.push(value)
          return ignore.call(this, value)
        }
      })
      await product(
        h,
        s => {
          window.__agKeys = []
          addEventListener('keydown', e => window.__agKeys.push({ code: e.code, meta: e.metaKey }), true)
          document.querySelector(s).focus()
        },
        composer
      )
      const pageKeys = () => product(h, () => window.__agKeys).catch(() => [])
      // The on-screen Session's right sidebar: its pages, and where focus is.
      const sidebar = () =>
        product(h, () => {
          const active = document.activeElement
          const roots = [...document.querySelectorAll('[data-sidebar-right-session]')].filter(
            root => !root.closest('[hidden], [aria-hidden="true"]')
          )
          const root = roots.find(root => root.contains(active)) ?? roots[0]
          const pane = active?.closest('[data-dockkit-pane], [data-dockkit-float]')
          return {
            session: root?.dataset.sidebarRightSession ?? null,
            pages: [
              ...new Set(
                [...(root?.querySelectorAll('[data-dockkit-tab]') ?? [])].map(e => e.dataset.dockkitTab)
              )
            ],
            focused: !!root?.contains(active),
            pane: pane ? (pane.hasAttribute('data-dockkit-float') ? 'float' : 'dock') : null,
            active: active?.tagName.toLowerCase() ?? null
          }
        }).catch(() => null)
      // What the shell did with one key: seen, kept from the page, handed over once.
      const route = (from, to, code) => {
        const down = to.keySeen.slice(from.keySeen.length).find(k => k.type === 'keyDown' && k.code === code)
        const inputs = newInputs(from, to)
        return {
          code,
          seen: !!down,
          prevented: !!down?.prevented,
          frame: down ? down.frame : 'not seen',
          delivered: inputs.filter(i => i.kind === 'keyboard' && i.code === code && i[primary] === true)
            .length,
          inputs: inputs.length,
          ignoreMenu: to.ignoreMenu.slice(from.ignoreMenu.length)
        }
      }
      const routes = []
      const drafts = []
      // 0. Can this runner route a key at all? A window that was never shown
      // (macOS) may have no focused frame, and the shell then leaves every key
      // to the page, as it does for any unfocused window.
      let before = await state(h)
      await key(h, 'Right')
      await delay(300)
      let s2 = await state(h)
      let r = route(before, s2, 'ArrowRight')
      const missing = !r.seen
        ? 'an injected key did not reach before-input-event'
        : r.frame === null
          ? 'no focused frame in the window; the shell routes keys only from a focused frame'
          : null
      if (missing && mac) {
        keyGap = 'hidden macOS runner: ' + missing
        for (const name of Object.keys(id)) unsupported(id[name], keyGap, name === 'path' ? { route: r } : {})
        report.notes.push('keys: ' + keyGap + '. The menu items above remain the shortcut evidence.')
      } else {
        check(id.path, !missing, { route: r })
        // 1. Typed text and keys that are no shortcut reach the editor; the
        //    shell hands nothing over.
        before = s2
        const empty = await draftText(h)
        await press(
          h,
          [...draft].map(c => [c, c])
        )
        await delay(400)
        s2 = await state(h)
        let keys = await pageKeys()
        const typed = s2.keySeen.slice(before.keySeen.length).filter(k => k.type === 'keyDown')
        const text = await draftText(h)
        check(
          id.text,
          empty === '' &&
            text === draft &&
            typed.length === draft.length &&
            !typed.some(k => k.prevented) &&
            newInputs(before, s2).length === 0 &&
            [...draft].every(c =>
              keys.some(k => k.code === (/\d/.test(c) ? 'Digit' : 'Key') + c.toUpperCase())
            ),
          { empty, text, seen: typed.length, inputs: newInputs(before, s2) }
        )
        before = s2
        await key(h, 'Left')
        await key(h, 'Tab', ['shift'])
        await delay(400)
        s2 = await state(h)
        keys = await pageKeys()
        check(
          id.plain,
          ['KeyA', 'ArrowLeft', 'Tab'].every(code => keys.some(k => k.code === code)) &&
            newInputs(before, s2).length === 0,
          { keys: keys.slice(-3), inputs: newInputs(before, s2) }
        )
        // Select All is no workbench shortcut. On macOS it is an Edit menu
        // item, which an injected key cannot reach: only the shell's part counts.
        await focusComposer(h)
        before = await state(h)
        await key(h, 'A', [primary])
        await delay(400)
        s2 = await state(h)
        r = route(before, s2, 'KeyA')
        routes.push(r)
        const selected = await product(h, () => String(getSelection()).replace(/\s+/g, ' ').trim())
        keys = await pageKeys()
        check(
          id.all,
          r.seen &&
            !r.prevented &&
            r.inputs === 0 &&
            (mac ? keys.some(k => k.code === 'KeyA' && k.meta) : selected === draft),
          { route: r, selected }
        )
        await key(h, 'Right')
        // 2. Primary+, opens Settings through the shell, once: it toggles, so a
        //    second delivery would close it again.
        await focusComposer(h)
        before = await state(h)
        await key(h, ',', [primary])
        const opened = await untilValue(settingsOpen, 'Settings opens', 10000).catch(() => false)
        await delay(400)
        s2 = await state(h)
        r = route(before, s2, 'Comma')
        routes.push(r)
        keys = await pageKeys()
        check(
          id.settings,
          opened && r.prevented && r.delivered === 1 && r.inputs === 1 && !keys.some(k => k.code === 'Comma'),
          { opened, route: r }
        )
        // 3. Primary+W closes the open Settings page first. The window stays.
        before = s2
        await key(h, 'W', [primary])
        const closedPage = await untilValue(
          async () => !(await settingsOpen()),
          'Settings closes',
          10000
        ).catch(() => false)
        await delay(800)
        s2 = await state(h)
        r = route(before, s2, 'KeyW')
        routes.push(r)
        check(
          id.settingsClose,
          closedPage &&
            s2.counters.close === before.counters.close &&
            (s2.counters.closeWindowIPC ?? 0) === (before.counters.closeWindowIPC ?? 0) &&
            s2.boxes.length === before.boxes.length &&
            visible(s2) &&
            r.delivered === 1 &&
            r.inputs === 1,
          { closedPage, route: r, closes: s2.counters.close - before.counters.close }
        )
        drafts.push({ after: P + '+, and ' + P + '+W', text: await draftText(h) })
        // 4. A focused right-sidebar page closes before the window: Primary+P
        //    opens the workspace Files page and focuses it, Primary+W closes it.
        await focusComposer(h)
        const pagesBefore = await sidebar()
        before = await state(h)
        await key(h, 'P', [primary])
        await untilValue(
          async () => (await sidebar())?.pages.some(page => !pagesBefore?.pages.includes(page)),
          'Files page',
          10000
        ).catch(() => null)
        await delay(600)
        s2 = await state(h)
        r = route(before, s2, 'KeyP')
        routes.push(r)
        const files = await sidebar()
        const page = files?.pages.find(page => !pagesBefore?.pages.includes(page)) ?? null
        check(id.files, !!page && files.focused && r.prevented && r.delivered === 1 && r.inputs === 1, {
          route: r,
          before: pagesBefore,
          after: files
        })
        before = s2
        await key(h, 'W', [primary])
        const left = await untilValue(
          async () => {
            const x = await sidebar()
            return x && !x.pages.includes(page) ? x : null
          },
          'page closes',
          10000
        ).catch(() => null)
        await delay(800)
        s2 = await state(h)
        r = route(before, s2, 'KeyW')
        routes.push(r)
        check(
          id.page,
          !!left &&
            r.delivered === 1 &&
            r.inputs === 1 &&
            s2.counters.close === before.counters.close &&
            (s2.counters.closeWindowIPC ?? 0) === (before.counters.closeWindowIPC ?? 0) &&
            s2.boxes.length === before.boxes.length &&
            visible(s2),
          { page, after: left, route: r }
        )
        drafts.push({ after: P + '+P and ' + P + '+W', text: await draftText(h) })
        // 5. With no page left, Primary+W asks the shell to close the window:
        //    one request and one decision under the close rules. Windows asks
        //    (schedule active); macOS closes to the Dock without asking.
        await focusComposer(h)
        before = await state(h)
        await key(h, 'W', [primary])
        s2 = await until(h, s => s.counters.close > before.counters.close, P + '+W close', 10000).catch(() =>
          state(h)
        )
        await delay(500)
        s2 = await state(h)
        r = route(before, s2, 'KeyW')
        routes.push(r)
        keys = await pageKeys()
        const reached = s2.counters.close > before.counters.close
        // macOS: the key's own input is the one thing the workbench receives.
        const away = mac ? macBackground(before, s2, 1) : null
        check(
          id.window,
          reached &&
            s2.counters.close === before.counters.close + 1 &&
            (s2.counters.closeWindowIPC ?? 0) === (before.counters.closeWindowIPC ?? 0) + 1 &&
            r.delivered === 1 &&
            r.inputs === 1 &&
            !keys.some(k => k.code === 'KeyW') &&
            (!mac || hid(away)),
          {
            ...(mac ? { hidden: away } : {}),
            closes: s2.counters.close - before.counters.close,
            closeWindowIPC: (s2.counters.closeWindowIPC ?? 0) - (before.counters.closeWindowIPC ?? 0),
            route: r
          }
        )
        report.notes.push(P + '+W route: ' + (reached ? 'key' : 'not reached'))
        if (reached && !mac) {
          const b = await box(h, before.boxes.length)
          expectBox(
            'Ctrl+W close box with the schedule (zh)',
            b,
            t,
            'close',
            workOf(lastAnswer(await state(h))),
            true
          )
          await answer(h, b.seq, 2)
          await delay(600)
          s2 = await state(h)
          check(
            'Ctrl+W Cancel keeps the window, view and Host; one box',
            s2.window.visible &&
              s2.view?.id === before.view?.id &&
              hostRunning(s2, host) &&
              s2.boxes.length === before.boxes.length + 1 &&
              s2.host.sent.length === before.host.sent.length + 1,
            { window: s2.window }
          )
        }
        if (mac) {
          const shows = s2.counters.show
          await evaluate(h, ({ app }) => app.emit('activate', {}, false))
          await until(h, s => s.counters.show > shows, 'Dock activate reveals', 10000).catch(() => null)
        }
        drafts.push({ after: P + '+W (window)', text: await draftText(h) })
        // The shell turns the menu's shortcuts off for each key it routes and
        // leaves them on for any other key, so a real Command-W or Command-,
        // cannot reach the menu item with the same accelerator as well.
        const bound = routes.filter(x => x.code !== 'KeyA')
        const other = routes.filter(x => x.code === 'KeyA')
        check(
          id.menu,
          bound.every(x => x.ignoreMenu.length > 0 && x.ignoreMenu.every(Boolean)) &&
            other.every(x => x.ignoreMenu.length > 0 && !x.ignoreMenu.some(Boolean)),
          { routes: routes.map(x => [x.code, x.ignoreMenu]) }
        )
        // DSH keeps the draft in its conversation storage, which the shell's
        // draft mirror saves.
        const stored = await untilValue(
          () =>
            product(
              h,
              draft =>
                Object.keys(localStorage).some(
                  key =>
                    key.startsWith('dsh.conversation.') && (localStorage.getItem(key) ?? '').includes(draft)
                ),
              draft
            ).catch(() => false),
          'stored draft',
          5000
        ).catch(() => false)
        const last = await draftText(h)
        check(id.draft, last === draft && drafts.every(x => x.text === draft) && stored === true, {
          drafts,
          last,
          stored
        })
      }
      // Per key: seen by the shell, kept from the page, deliveries, menu shortcuts off.
      report.keyPath = {
        unsupported: keyGap,
        routes,
        catalog: (await state(h)).marks.shortcutCatalog ?? null
      }
    }
    await evaluate(h, ({ app }) => {
      app.lifecycleProbe.focusStandIn = false
    })
    // OS end of session never waits on a confirmation (synthetic OS event).
    s = await state(h)
    const boxes = s.boxes.length
    if (mac) {
      await evaluate(h, ({ powerMonitor }) => powerMonitor.emit('shutdown'))
      await quitApp(h)
    } else {
      await evaluate(h, ({ app, BrowserWindow }) =>
        BrowserWindow.fromId(app.lifecycleProbe.windowId).emit('session-end')
      )
      await closeWindow(h)
    }
    const exit = await waitExit(h)
    check(
      'session end quits at once despite the active schedule',
      exit.code === 0 && exit.final.boxes.length === boxes && hostEnded(exit.final, host),
      {
        code: exit.code,
        boxes: exit.final.boxes.length - boxes
      }
    )
  }

  // ------------------------------------------------------------ Launches D and E: a draft, then an idle close key
  // Nothing is left to run (the far task is removed), so Ctrl+W quits on
  // Windows without asking; on macOS Command-W hides and Command-Q then
  // quits without asking. The draft from launch C, and a character typed
  // just before the key, must come back after the restart.
  const lastTasks = JSON.parse(await readFile(scheduleFile, 'utf8'))
  delete lastTasks.tables.tasks['lifecycle-far']
  await writeFile(scheduleFile, JSON.stringify(lastTasks, null, 2) + '\n')
  const restart = [
    'the draft from launch C comes back after the restart',
    P +
      '+W right after typing ' +
      (mac ? 'hides, and Command-Q quits the idle app' : 'quits the idle app') +
      ' without a box',
    'a draft typed just before ' + P + '+W closed the idle app comes back after the restart'
  ]
  if (keyGap) for (const id of restart) unsupported(id, keyGap)
  else {
    {
      const h = await launch('D-en', 'en')
      const s = await openWorkbench(h)
      const host = s.host.instances[0]
      await evaluate(h, ({ app }) => {
        app.lifecycleProbe.focusStandIn = true
      })
      const restored = await untilValue(
        async () => ((await draftText(h)) === draft ? draft : null),
        'restored draft',
        20000
      ).catch(() => draftText(h))
      check(restart[0], restored === draft, { restored })
      // Caret to the end, as a click there would put it; then one character
      // and, at once, the close key.
      await product(
        h,
        s => {
          const field = document.querySelector(s)
          field.focus()
          getSelection().selectAllChildren(field)
          getSelection().collapseToEnd()
        },
        composer
      )
      const typed = await state(h)
      await press(h, [
        ['x', 'x'],
        ['W', null, [primary]]
      ])
      // macOS: the close hides first (one original hide() call), then Command-Q quits.
      let away = null
      if (mac) {
        const closed = await until(
          h,
          s => (s.counters.closeWindowIPC ?? 0) > 0 && s.hides.length > typed.hides.length,
          'Cmd+W hides',
          10000
        )
        away = macBackground(typed, closed, 1)
        await quitApp(h)
      }
      const exit = await waitExit(h)
      check(
        restart[1],
        exit.code === 0 &&
          exit.final.boxes.length === 0 &&
          exit.final.counters.closeWindowIPC === 1 &&
          hostEnded(exit.final, host) &&
          (!mac || hid(away)),
        {
          ...(mac ? { hidden: away } : {}),
          code: exit.code,
          boxes: exit.final.boxes.length,
          closeWindowIPC: exit.final.counters.closeWindowIPC,
          answers: exit.final.host.answers.map(workOf),
          inputs: exit.final.inputs.slice(-1)
        }
      )
    }
    {
      const h = await launch('E-zh', 'zh')
      const s = await openWorkbench(h)
      const host = s.host.instances[0]
      const restored = await untilValue(
        async () => ((await draftText(h)) === draft + 'x' ? draft + 'x' : null),
        'restored draft',
        20000
      ).catch(() => draftText(h))
      // Soft: a lost character is a product finding; the global checks still run.
      check(restart[2], restored === draft + 'x', { restored }, { soft: true })
      await quitApp(h)
      const exit = await waitExit(h)
      check(
        'idle quit (zh) exits without a box',
        exit.code === 0 && exit.final.boxes.length === 0 && hostEnded(exit.final, host),
        {
          code: exit.code,
          boxes: exit.final.boxes.length
        }
      )
    }
  }

  // ------------------------------------------------------------ global checks
  const blocked = (await readFile(blockedLog, 'utf8').catch(() => '')).trim()
  check('no traffic left 127.0.0.1', blocked === '', {
    blocked: blocked.split('\n').filter(Boolean).slice(0, 5)
  })
  check(
    'every model request reached only the loopback fixture and each Turn was sent once',
    ['HoldTurnAG-1', 'HoldTurnAG-2', 'ScheduledTurnAG-1'].every(m => turns(m).length === 1),
    { turns: requests.filter(r => r.tools > 0).map(r => r.marker) }
  )
} catch (error) {
  if (!error?.counted) failures++
  report.error = String(error?.stack ?? error)
    .split('\n')
    .slice(0, 6)
    .join('\n')
  console.log('Probe stopped:', report.error)
  if (current?.app) {
    report.lastState = await bounded(state(current), 2000, 'Snapshot timeout').catch(() => null)
    await closeElectron(current.app).catch(() => report.notes.push('Electron exit unconfirmed'))
  }
} finally {
  clearTimeout(watchdog)
  for (const release of held.values()) release()
  await closeFixture(server)
  if (process.exitCode) failures++
  const finalHome = await dshHome().catch(() => {
    failures++
    report.notes.push('Unconfirmed Host profile layout. Retain scratch.')
  })
  report.finished = new Date().toISOString()
  report.requests = requests
  report.paths = [...new Set(paths)]
  report.result = {
    checks: report.checks.length,
    passed: report.checks.filter(c => c.ok).length,
    failed: failures,
    unsupported: report.checks.filter(c => c.ok === null).length
  }
  await writeFile(join(evidence, 'lifecycle-report.json'), JSON.stringify(report, null, 2) + '\n')
  if (finalHome)
    for (const name of ['schedule', 'session_auto_resume'])
      await copyFile(
        join(finalHome, 'storages', name + '.json'),
        join(evidence, 'storage-' + name + '.json')
      ).catch(() => {})
  if (!keep && !failures) {
    assert.equal(dirname(work), temp)
    assert.ok(basename(work).startsWith('ag-lifecycle-') && (await realpath(work)) === work)
    await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  console.log(JSON.stringify(report.result))
  // Playwright can keep a connection open after a failed launch.
  process.exit(failures || process.exitCode ? 1 : 0)
}
