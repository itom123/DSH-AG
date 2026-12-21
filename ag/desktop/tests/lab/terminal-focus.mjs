// Hidden-window lab check (Windows) for the DSH sidebar terminal inside the
// desktop shell: real terminal focus, the keys the shell routes from it
// (Ctrl+`, Ctrl+, and Ctrl+W, plus Ctrl+R), what reaches the terminal program,
// and the active work (a held Turn and the terminal's program) kept while the
// close decision is open, after Cancel and while the window is closed to the
// notification area. Restarts check what a restored terminal page starts.
//
// Real: the Electron main process (dist/main/review.mjs), the workbench, the
// DSH Host (runtime/host.mjs) with the pinned dsh-api-terminal-controller,
// dsh-subprocess-local with inert inspection and pipe transport, the sidebar terminal (xterm.js),
// the shell's key routing (upstream keyboard.ts), the close decision and the
// Host's quit inspection.
// Synthetic, each named in the report:
//   terminal program  the controller's documented `shell` profile, written to the
//                     isolated DSH home's cordis.patch.yml, starts
//                     tests/lab/terminal-recorder.mjs with the pinned node-win-x64
//                     node.exe. It is not a shell: it records the bytes the pipe
//                     delivers and echoes them. shellCandidates is empty, so no
//                     other shell is looked up either.
//   default shell     COMSPEC names a file that does not exist. A terminal started
//                     without that profile fails instead of starting cmd.exe (with
//                     AutoRun) or any profile of the person (Launch 3 shows it).
//   environment       HOME, USERPROFILE, TEMP, TMP, APPDATA and LOCALAPPDATA are a
//                     new temporary home; PATH is the Windows system folders.
//   the stand-ins of tests/lab/lifecycle-preload.cjs (message boxes, tray, window
//   display, OS focus, folder picker, key store) and keys injected with
//   webContents.sendInputEvent (no OS input queue, keyboard layout or IME).
// Every PTY has its own random recorder id. A request on its private
// stop file and two matching exit records replace OS process discovery.
// Review this lab and its guards before any live run.
import playwright from './owned-playwright.cjs'
import { bounded, closeFixture, closeElectron } from './owned-process.mjs'
import { watchLaunch, lifecycleExit, hostEnded, hostRunning } from './lifecycle-owner.mjs'
import { recorderState, verifiedRefusal } from './terminal-owner.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import policy from './terminal-policy.cjs'
import {
  journal,
  verifiedGuard,
  verifiedMain,
  verifiedRun,
  verifiedStart,
  verifiedWorkspace
} from './terminal-evidence.mjs'
import { createServer } from 'node:http'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { listenLocal } from '../../src/main/loopback.ts'
import { grant } from '../fixture.ts'

if (process.platform !== 'win32') {
  console.log('terminal-focus is a Windows lab check; macOS routes Command keys and is not covered here')
  process.exit(2)
}
const root = resolve(import.meta.dirname, '../..')
const executablePath = join(root, 'node_modules/electron/dist/electron.exe')
const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3)
const evidence = resolve(option('evidence') ?? join(root, '.tmp-native', 'terminal-focus'))
const keep = process.argv.includes('--keep')
const bundle = join(root, 'dist/main/review.mjs')
const preload = join(import.meta.dirname, 'lifecycle-preload.cjs')
const { node, recorder } = policy
const base = await realpath(tmpdir())
if (option('work') && resolve(option('work')) !== base) throw Error('Use the isolated lab temp root')
const work = await mkdtemp(join(base, 'ag-terminal-'))
const system = process.env.SystemRoot
const f = policy.fixture(work, system)
const { home, folder, recorderLog, spawnLog, blockedLog, profile, guardShell } = f
const data = join(home, 'profile')
for (const dir of [evidence, data, folder]) await mkdir(dir, { recursive: true })
await writeFile(join(folder, 'notes.md'), 'Terminal focus probe workspace.\n', { flag: 'wx' })
for (const file of [blockedLog, spawnLog, recorderLog]) await writeFile(file, '', { flag: 'wx' })
policy.verify(work)
const pinned = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).optionalDependencies[
  'node-win-x64'
]
assert.equal(pinned, '26.13.1')
const nodeVersion = 'v' + pinned
const same = (a, b) => {
  try {
    return realpathSync(a).toLowerCase() === realpathSync(b).toLowerCase()
  } catch {
    return String(a).toLowerCase() === String(b).toLowerCase()
  }
}

// ---------------------------------------------------------------- report
const report = {
  probe: 'terminal-focus',
  platform: process.platform + '-' + process.arch,
  entry: 'dist/main/review.mjs',
  started: new Date().toISOString(),
  terminalProgram: {
    kind: 'synthetic stand-in, not a shell (tests/lab/terminal-recorder.mjs)',
    executable: node,
    nodeVersion,
    args: profile.args,
    name: profile.name,
    seam: "DSH home cordis.patch.yml row 'terminal-controller': config.shell (dsh-api-terminal-controller Config.shell) and shellCandidates []",
    defaultShellGuard: guardShell
  },
  real: [
    'Electron main process and workbench (review entry)',
    'DSH Host process, isolated DSH_HOME, quit-inspection IPC',
    'pinned DSH controller and provider with lab-only resolver, inspector and transport adaptations',
    'sidebar terminal (xterm.js), its focus and the terminal.new, settings.open, page.close and page.refresh commands',
    'the shell before-input-event routing and shortcut IPC (upstream keyboard.ts)',
    'the close decision, Cancel, background running and Quit',
    'process exits of the shell, the Host and the terminal program'
  ],
  standIns: [
    'terminal program: pinned node.exe running tests/lab/terminal-recorder.mjs through the documented shell profile; not a shell',
    'direct hidden pipe child and private release marker. Native node-pty, TTY, ConPTY, resize and console control remain unverified',
    'empty app inventory and inert process inspector',
    'workspace-changes reports Git unavailable once during the held opening turn, before provider lookup',
    'default shell: COMSPEC points at a missing file, so the default terminal cannot start any shell',
    'environment: temporary HOME/USERPROFILE/TEMP/TMP/APPDATA/LOCALAPPDATA; PATH = Windows system folders',
    'message box: dialog.showMessageBox records options and owner; the probe answers',
    'tray: product import of Tray resolves to a recording class',
    'window display: show() -> showInactive() on a transparent, click-through, non-focusable window without taskbar button',
    'OS focus: focus()/app.focus() counted; isFocused() forced true for the key checks',
    'keys: webContents.sendInputEvent into the workbench view; no physical keyboard, layout or IME',
    'folder picker, OS key store and external browser: synthetic'
  ],
  launches: [],
  checks: [],
  notes: [],
  mainSpawns: []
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

// ---------------------------------------------------------------- copy
const copy = {
  zh: {
    signIn: '用 AG 账户登录',
    choose: '选择本地文件夹',
    workspace: '工作台',
    close: '让 AG_> 在后台继续运行？',
    closeButtons: ['在后台运行', '退出 AG_>', '取消'],
    intro: ['关闭窗口后任务会继续。可从系统托盘或再次打开 AG_> 回到窗口。', '', '如果退出：'],
    active: '正在运行的回合、后台作业和生成任务会被中断。',
    unknown: '无法确认是否还有任务在运行，退出可能会中断它们。',
    terminals: '打开的终端会关闭，终端里正在运行的命令也会停止。',
    scheduled: 'AG_> 关闭期间，定时任务不会运行。',
    noReplay: '再次打开时不会自动重发被中断的模型请求。',
    trayMenu: ['打开 AG_>', '-', '退出 AG_>'],
    missing: '此终端已不存在，请新建终端。',
    failed: '终端错误：'
  },
  en: {
    signIn: 'Sign in with AG',
    choose: 'Choose local folder',
    workspace: 'Workspace',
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
    trayMenu: ['Open AG_>', '-', 'Quit AG_>'],
    missing: 'This terminal no longer exists. Open a new terminal.',
    failed: 'Terminal error: '
  }
}
function lines(t, work) {
  const out = []
  if (work.active) out.push(t.active)
  else if (work.unknown) out.push(t.unknown)
  if (work.terminals) out.push(t.terminals)
  if (work.scheduled) out.push(t.scheduled)
  if (work.active || work.unknown) out.push(t.noReplay)
  return out
}
function expectCloseBox(id, box, t, work) {
  const expected = {
    type: 'none',
    title: 'AG_>',
    message: t.close,
    buttons: t.closeButtons,
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    detail: [...t.intro, ...lines(t, work)].join('\n'),
    owner: true,
    icon: true
  }
  const actual = Object.fromEntries(Object.keys(expected).map(key => [key, box?.[key]]))
  check(id, box && JSON.stringify(actual) === JSON.stringify(expected), { expected, actual })
}

// ---------------------------------------------------------------- loopback AG and model fixture
const fixture = { ...grant(), group_name: 'Terminal · 验收', group_platform: 'composite' }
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
        planName: 'Terminal',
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
  let marker = null
  for (const message of body.messages.filter(m => m.role === 'user'))
    for (const match of JSON.stringify(message.content ?? '').matchAll(/HoldTurnAG-\d+/g)) marker = match[0]
  const entry = {
    seq: requests.length,
    at: Date.now(),
    launch: current?.label,
    model: body.model,
    marker,
    tools: (body.tools ?? []).length,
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
      id: 'chatcmpl-terminal',
      created: 1,
      model: body.model,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: finish }]
    }) +
    '\n\n'
  res.write(frame({ role: 'assistant', content: '' }))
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
  res.write(frame({ content: marker ? 'TerminalReply ' + marker : 'TerminalReply' }))
  res.write(frame({}, 'stop'))
  res.end('data: [DONE]\n\n')
  entry.finished = Date.now()
}
const site = 'http://127.0.0.1:' + (await listenLocal(server))
const turns = marker => requests.filter(r => r.marker === marker && r.tools > 0)

// The preload constructs a fixed --import from the reviewed lab module.
const jsonl = async file => journal(await readFile(file, 'utf8'))
const ptySpawns = async (since = 0) =>
  (await jsonl(spawnLog)).filter(e => e.type === 'node-pty.spawn' && e.at >= since)
const status = async id => recorderState(await jsonl(spawnLog), await programs(), id)
const programs = async () => await jsonl(recorderLog)
const startsSince = async (since = 0) => (await programs()).filter(r => r.type === 'start' && r.at >= since)
const bytesOf = async (id, since = 0) =>
  (await programs())
    .filter(r => r.type === 'input' && r.id === id && r.at >= since)
    .map(r => r.hex)
    .join('')
const hex = text => Buffer.from(text, 'latin1').toString('hex')

// ---------------------------------------------------------------- Electron launches
const env = { ...f.env, AG_REVIEW_ORIGIN: site }
report.launchEnvironment = { names: Object.keys(env).sort(), PATH: env.PATH, COMSPEC: guardShell, home }
const args = [
  '--user-data-dir=' + data,
  '--disable-background-networking',
  '--noerrdialogs',
  '--disable-renderer-backgrounding',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-features=CalculateNativeWinOcclusion',
  preload
]
let current
async function launch(label, language) {
  await writeFile(join(data, 'ag-language'), language)
  const config = join(work, 'config-' + label + '.json')
  const launch = randomUUID()
  policy.verify(work)
  await writeFile(
    config,
    JSON.stringify({
      bundle,
      home,
      data,
      folder,
      origin: site,
      terminalHost: { work, system, label, launch },
      shim: join(work, 'electron-shim-' + label + '.mjs'),
      final: join(work, 'final-' + label + '.json')
    }),
    { flag: 'wx' }
  )
  const started = Date.now()
  const app = await playwright._electron.launch({
    executablePath,
    args,
    env: { ...env, AG_LIFECYCLE_CONFIG: config },
    timeout: 30000
  })
  current = watchLaunch({ launch, label, language, t: copy[language], app, config, started })
  const tab = await app.firstWindow()
  tab.setDefaultTimeout(30000)
  tab.on('pageerror', error => report.notes.push(label + ' shell error: ' + error.message.slice(0, 160)))
  await tab.waitForSelector('.caption')
  current.tab = tab
  report.launches.push({
    launch,
    label,
    language,
    pid: current.proc.pid,
    started: new Date(started).toISOString()
  })
  return current
}
const evaluate = (h, fn, arg) => h.app.evaluate(fn, arg)
// Processes the Electron main process started in this launch, read before it ends.
const collectMain = async h => {
  const s = await state(h).catch(() => null)
  for (const x of s?.mainSpawns ?? []) report.mainSpawns.push({ launch: h.label, ...x })
}
async function state(h) {
  return evaluate(h, ({ app, BrowserWindow }) => {
    const p = app.lifecycleProbe
    const win = BrowserWindow.fromId(p.windowId)
    const view = win && !win.isDestroyed() ? win.contentView.children[0] : undefined
    return {
      boxes: p.boxes,
      trays: p.trays,
      counters: { ...p.counters },
      host: JSON.parse(JSON.stringify(p.host)),
      blocked: p.blocked,
      marks: { ...p.marks },
      inputs: [...(p.inputs ?? [])],
      keySeen: [...(p.keySeen ?? [])],
      ignoreMenu: [...(p.ignoreMenu ?? [])],
      mainSpawns: [...(p.mainSpawns ?? [])],
      windows: BrowserWindow.getAllWindows().length,
      window: win && {
        id: win.id,
        destroyed: win.isDestroyed(),
        visible: !win.isDestroyed() && win.isVisible(),
        opacity: win.isDestroyed() ? null : win.getOpacity(),
        focusable: win.isDestroyed() ? null : win.isFocusable()
      },
      view: view && { id: view.webContents.id, url: view.webContents.getURL(), visible: view.getVisible() }
    }
  })
}
async function until(h, predicate, label, timeout = 30000) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeout) {
    last = await state(h)
    if (predicate(last)) {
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
const box = async (h, seq, timeout = 20000) =>
  (await until(h, s => s.boxes.length > seq, 'box ' + seq, timeout)).boxes[seq]
const answer = (h, seq, response) =>
  evaluate(h, ({ app }, [seq, response]) => app.lifecycleProbe.answer(seq, response), [seq, response])
const closeWindow = h =>
  evaluate(h, ({ app, BrowserWindow }) => {
    app.lifecycleProbe.marks.closeRequested = Date.now()
    BrowserWindow.fromId(app.lifecycleProbe.windowId).close()
  })
const waitExit = async h => {
  const exit = await lifecycleExit(h, evidence)
  const receipt = report.launches.at(-1)
  assert.equal(receipt.launch, h.launch)
  assert.ok(h.proc.labCompletion, 'Unowned Electron process')
  await bounded(h.proc.labCompletion, 6000, 'Missing Electron pipe receipt')
  assert.ok(verifiedMain(exit, h.launch, node, policy.script), 'Unverified main or Host receipt')
  receipt.hostPid = exit.final.host.pids[0]
  assert.ok(verifiedGuard(await jsonl(spawnLog), receipt), 'Unverified terminal guard receipt')
  assert.equal(await readFile(blockedLog, 'utf8'), '', 'Unexpected terminal operation')
  return exit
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
const composer = '[contenteditable="true"][role="textbox"]'
const focusComposer = h => product(h, s => document.querySelector(s).focus(), composer)
async function sendTurn(h, text) {
  await focusComposer(h)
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
const viewText = h => product(h, () => document.body.innerText)
async function dshHome() {
  const dir = join(data, 'harness')
  const entries = (await readdir(dir)).sort()
  const [only] = entries
  assert.match(only, /^[a-f0-9]{64}$/, 'One isolated Host home')
  // Main and Host retain two empty sibling lock files after a clean exit.
  // Do not ignore other entries, follow links, or touch either reservation.
  const locks = [only + '.host', only + '.host-main-v1']
  assert.deepEqual(entries, [only, ...locks], 'Unexpected Host home entries')
  const home = join(dir, only)
  assert.ok((await lstat(home)).isDirectory() && (await realpath(home)) === home, 'Unexpected Host home')
  for (const lock of locks) {
    const stat = await lstat(join(dir, lock))
    assert.ok(stat.isFile() && stat.size === 0 && stat.nlink === 1, 'Unexpected profile lock')
  }
  return home
}

// ---------------------------------------------------------------- keys
// keyDown, a char event when the key types text, keyUp: as Chromium receives a
// real press, after the shell's before-input-event routing.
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
const type = (h, text) =>
  press(
    h,
    [...text].map(c => [c, c])
  )
async function installKeyTaps(h) {
  await evaluate(h, ({ app, BrowserWindow }) => {
    const p = app.lifecycleProbe
    const wc = BrowserWindow.fromId(p.windowId).contentView.children[0].webContents
    p.keySeen = []
    p.ignoreMenu = []
    // Added after the shell's own listener: records what the shell decided.
    wc.on('before-input-event', (event, input) => {
      const frame = wc.focusedFrame
      p.keySeen.push({
        type: input.type,
        code: input.code,
        control: input.control,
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
  await product(h, () => {
    window.__agKeys = []
    addEventListener(
      'keydown',
      e => window.__agKeys.push({ code: e.code, control: e.ctrlKey, xterm: !!e.target?.closest?.('.xterm') }),
      true
    )
  })
}
const pageKeys = h => product(h, () => window.__agKeys ?? []).catch(() => [])
const newInputs = (from, to) => to.inputs.slice(from.inputs.length)
// What the shell did with one key: seen, kept from the page, handed over once.
const route = (from, to, code) => {
  const down = to.keySeen.slice(from.keySeen.length).find(k => k.type === 'keyDown' && k.code === code)
  const inputs = newInputs(from, to)
  return {
    code,
    seen: !!down,
    prevented: !!down?.prevented,
    frame: down ? down.frame : 'not seen',
    delivered: inputs.filter(i => i.kind === 'keyboard' && i.code === code && i.control === true).length,
    inputs: inputs.length,
    ignoreMenu: to.ignoreMenu.slice(from.ignoreMenu.length)
  }
}

// ---------------------------------------------------------------- the right sidebar and its terminals
const surface = h =>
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
        ...new Set([...(root?.querySelectorAll('[data-dockkit-tab]') ?? [])].map(e => e.dataset.dockkitTab))
      ],
      terminals: [...document.querySelectorAll('[data-sidebar-terminal]')].map(section => {
        const rows = section.querySelector('.xterm-rows')
        return {
          inSidebar: !!root?.contains(section),
          shown: section.getClientRects().length > 0,
          screen: rows
            ? [...rows.children]
                .map(row => row.textContent.replace(/\s+$/, ''))
                .filter(Boolean)
                .join('\n')
                .slice(-900)
            : null,
          status: section.querySelector('[role="status"]')?.textContent.trim() ?? null,
          alerts: [...section.querySelectorAll('[role="alert"]')].map(a =>
            a.textContent.trim().slice(0, 400)
          ),
          focused: section.contains(active)
        }
      }),
      focus: {
        tag: active?.tagName.toLowerCase() ?? null,
        xterm: !!active?.classList.contains('xterm-helper-textarea'),
        region: active?.closest('.xterm')
          ? 'terminal'
          : active?.matches('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
            ? 'editable'
            : 'page',
        sidebar: !!root?.contains(active),
        pane: pane ? (pane.hasAttribute('data-dockkit-float') ? 'float' : 'dock') : null
      },
      settings: !!document.querySelector('[data-shortcut-modal="settings"]')
    }
  }).catch(error => ({ error: String(error?.message ?? error).slice(0, 200), terminals: [], pages: [] }))
// Opens a Session from the workspace list, as a click on its row does.
const openSession = (h, id) =>
  product(
    h,
    selector => {
      const row = document.querySelector(selector)
      row?.click()
      return !!row
    },
    '[data-row-key=' + JSON.stringify('session:' + id) + ']'
  ).catch(() => false)
const focusTerminal = h =>
  product(h, () => {
    const area = [...document.querySelectorAll('[data-sidebar-terminal] .xterm-helper-textarea')].at(-1)
    area?.focus()
    return !!area && document.activeElement === area
  })
// Ancestors of the newest terminal section: tag and data-* attribute names only.
const structure = h =>
  product(h, () => {
    const out = []
    for (let e = document.querySelector('[data-sidebar-terminal]'); e && out.length < 14; e = e.parentElement)
      out.push(
        e.tagName.toLowerCase() +
          [...e.attributes]
            .filter(a => a.name.startsWith('data-') || a.name === 'role')
            .map(a => '[' + a.name + (a.name === 'role' ? '=' + a.value : '') + ']')
            .join('')
      )
    return out
  }).catch(() => null)

// ================================================================ run
const watchdog = setTimeout(() => {
  console.error('Terminal deadline exceeded; keeping scratch')
  failures++
  const app = current?.app
  if (!app) process.exit(2)
  void closeElectron(app, 10000).finally(() => process.exit(2))
}, 14 * 60000)
watchdog.unref()
const settle = async (ms = 600) => delay(ms)
let patchFile
try {
  // ------------------------------------------------------------ Launch 0: sign in, then the isolated DSH home exists
  {
    const h = await launch('0-setup', 'en')
    let s = await state(h)
    check('window hidden from the desktop', s.window.opacity === 0 && s.window.focusable === false, {
      window: s.window
    })
    s = await openWorkbench(h)
    const host = s.host.instances[0]
    check(
      'Host runs with the offline guard and the spawn tap',
      s.host.guarded >= 1 && s.host.pids.length === 1,
      {
        guarded: s.host.guarded
      }
    )
    await collectMain(h)
    await closeWindow(h)
    const exit = await waitExit(h)
    check(
      'idle close quits without a box; the Host ends',
      exit.code === 0 && exit.final.boxes.length === 0 && hostEnded(exit.final, host),
      {
        code: exit.code,
        boxes: exit.final.boxes.length
      }
    )
  }
  // ------------------------------------------------------------ the explicit terminal profile (official seam)
  // dsh-api-terminal-controller Config.shell: "Executable path or PATH name, verified
  // by the subprocess provider", a display name and args. The home patch layer
  // ($DSH_HOME/cordis.patch.yml) applies over the profile; AG's own overlay leaves
  // this row alone.
  patchFile = join(await dshHome(), 'cordis.patch.yml')
  const rows = [{ id: 'terminal-controller', config: { shell: profile, shellCandidates: [] } }]
  await writeFile(patchFile, JSON.stringify(rows, null, 2) + '\n', { flag: 'wx' })
  report.terminalProgram.patch = rows

  // ------------------------------------------------------------ Launch 1: the terminal, its keys and the active work
  {
    const h = await launch('1-terminal', 'zh')
    const t = h.t
    let s = await openWorkbench(h)
    const host = s.host.instances[0]
    const windowId = s.window.id
    const viewId = s.view.id
    check(
      'no terminal program before a terminal is opened',
      (await ptySpawns()).length === 0 && (await startsSince()).length === 0,
      {}
    )
    await installKeyTaps(h)
    await evaluate(h, ({ app }) => {
      app.lifecycleProbe.focusStandIn = true
    })
    // The active task: a Turn whose model stream the probe holds.
    const arm = join(work, 'workspace-turn.json')
    const receipt = report.launches.at(-1)
    receipt.workspaceNonce = randomUUID()
    await writeFile(arm, JSON.stringify({ launch: h.launch, nonce: receipt.workspaceNonce }), { flag: 'wx' })
    try {
      await sendTurn(h, 'HoldTurnAG-141 Please answer briefly.')
      await untilValue(() => turns('HoldTurnAG-141')[0]?.held, 'held Turn', 60000)
    } finally {
      await rm(arm)
    }
    assert.ok(verifiedWorkspace(await jsonl(spawnLog), receipt), 'Missing held-turn workspace receipt')
    const turn = () => turns('HoldTurnAG-141')[0]
    const routes = []

    // T1. Ctrl+` from the composer opens a terminal page; the workbench focuses its screen.
    await focusComposer(h)
    let before = await state(h)
    let opened = Date.now()
    await key(h, '`', ['control'])
    const spawned = async since =>
      await untilValue(
        async () => {
          const x = (await ptySpawns(since))[0]
          return x?.id ? x : null
        },
        'terminal spawn',
        20000
      ).catch(async () => (await ptySpawns(since))[0] ?? null)
    const spawn1 = await spawned(opened)
    const start1 = await untilValue(
      async () => (await startsSince(opened))[0],
      'terminal program',
      20000
    ).catch(() => null)
    let view = await untilValue(
      async () => {
        const v = await surface(h)
        return v.focus?.xterm && v.terminals.some(x => x.screen?.includes('AG lab terminal')) ? v : null
      },
      'terminal focused',
      20000
    ).catch(() => surface(h))
    let s2 = await state(h)
    let r = route(before, s2, 'Backquote')
    routes.push(r)
    report.dom = { terminalAncestors: await structure(h) }
    report.terminalSession = view.session
    check(
      'Ctrl+` opens a DSH terminal page in the right sidebar and the workbench focuses its screen (key event)',
      /^session-/.test(view.session ?? '') &&
        r.prevented &&
        r.delivered === 1 &&
        r.inputs === 1 &&
        view.terminals.length === 1 &&
        view.terminals[0].inSidebar &&
        view.focus.xterm &&
        view.focus.region === 'terminal' &&
        view.focus.sidebar &&
        view.focus.pane === 'dock',
      { route: r, view }
    )

    // T2. Proof of the launch, before any terminal key counts.
    const proof = {
      spawn: spawn1,
      program: start1,
      hostPid: s.host.pids[0]
    }
    report.launchProof = proof
    const pathEntries = String(start1?.env?.PATH ?? '')
      .split(';')
      .filter(Boolean)
    check(
      'the terminal runs the lab profile and nothing else: pinned node.exe + terminal-recorder.mjs, matched by PTY and recorder instance',
      !!spawn1 &&
        !!start1 &&
        (await ptySpawns()).length === 1 &&
        same(spawn1.file, node) &&
        JSON.stringify(spawn1.args) === JSON.stringify(profile.args) &&
        spawn1.useConptyDll === true &&
        spawn1.name === 'xterm-256color' &&
        spawn1.id === start1.id &&
        start1.ppid === proof.hostPid &&
        same(start1.execPath, node) &&
        start1.argv.length === 3 &&
        same(start1.argv[1], recorder) &&
        start1.argv[2] === '--log=' + recorderLog &&
        start1.execArgv.length === 0 &&
        verifiedStart(spawn1, start1, f, h.launch, proof.hostPid) &&
        start1.session === true &&
        same(start1.cwd, folder),
      { proof }
    )
    check(
      'the terminal program sees only the synthetic home and account names, the guarded COMSPEC and system PATH folders',
      ['TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].every(
        name => start1.env[name] === home
      ) &&
        start1.env.HOMEDRIVE + start1.env.HOMEPATH === home &&
        Object.values(start1.identity).every(value => value === 'synthetic' || value === 'absent') &&
        start1.env.COMSPEC === guardShell &&
        start1.env.TERM === 'xterm-256color' &&
        pathEntries.length > 0 &&
        pathEntries.every(
          entry =>
            entry.toLowerCase().startsWith(system.toLowerCase()) ||
            /^[a-z]:\\program files( \(x86\))?\\/i.test(entry) ||
            entry.toLowerCase().startsWith(home.toLowerCase())
        ) &&
        !start1.envNames.some(name => /^(NODE_OPTIONS|NODE_PATH|ELECTRON_|AG_)/i.test(name)) &&
        start1.envNames.filter(name => /^DSH_/i.test(name)).join() === 'DSH_SESSION_ID',
      { env: start1.env, envNames: start1.envNames, identity: start1.identity }
    )

    // T3. Typed text and Ctrl+C reach the terminal program; the shell hands nothing over.
    before = await state(h)
    let since = Date.now()
    await type(h, 'termkeys14')
    await key(h, 'Enter')
    await key(h, 'C', ['control'])
    const typed = await untilValue(
      async () => {
        const b = await bytesOf(start1.id, since)
        return b.includes(hex('termkeys14\r')) && b.includes('03') ? b : null
      },
      'typed bytes',
      10000
    ).catch(() => bytesOf(start1.id, since))
    await settle(400)
    s2 = await state(h)
    view = await surface(h)
    let keys = await pageKeys(h)
    const downs = s2.keySeen.slice(before.keySeen.length).filter(k => k.type === 'keyDown')
    check(
      'typed text, Enter and Ctrl+C reach the terminal program through xterm; no key is kept or handed over',
      typed === hex('termkeys14\r') + '03' &&
        downs.length === 12 &&
        !downs.some(k => k.prevented) &&
        newInputs(before, s2).length === 0 &&
        keys.some(k => k.code === 'KeyC' && k.control && k.xterm) &&
        view.terminals[0].screen?.includes('termkeys14') &&
        view.focus.xterm,
      { bytes: typed, keys: downs.length, inputs: newInputs(before, s2), screen: view.terminals[0]?.screen }
    )
    check(
      'Ctrl+C in the terminal does not stop the held Turn',
      turn().held && !turn().aborted && !turn().finished,
      {
        turn: turn()
      }
    )

    // T4. Ctrl+R in the terminal is the Windows Desktop page.refresh binding, not terminal input.
    before = await state(h)
    let seen = (await pageKeys(h)).length
    since = Date.now()
    await key(h, 'R', ['control'])
    await settle(800)
    s2 = await state(h)
    r = route(before, s2, 'KeyR')
    routes.push(r)
    view = await surface(h)
    keys = (await pageKeys(h)).slice(seen)
    check(
      'Ctrl+R in the terminal is kept from the terminal program and the page (Windows Desktop page.refresh binding)',
      r.prevented &&
        r.delivered === 1 &&
        (await bytesOf(start1.id, since)) === '' &&
        keys.length === 0 &&
        view.terminals.length === 1 &&
        s2.counters.close === before.counters.close &&
        s2.boxes.length === before.boxes.length,
      { route: r, view: { pages: view.pages, focus: view.focus } }
    )

    // T5. Ctrl+, from the terminal opens Settings once.
    const focusedBack = await focusTerminal(h)
    before = await state(h)
    seen = (await pageKeys(h)).length
    since = Date.now()
    await key(h, ',', ['control'])
    const settingsOpened = await untilValue(
      async () => (await surface(h)).settings,
      'Settings opens',
      10000
    ).catch(() => false)
    await settle(400)
    s2 = await state(h)
    r = route(before, s2, 'Comma')
    routes.push(r)
    keys = (await pageKeys(h)).slice(seen)
    check(
      'Ctrl+, in the focused terminal opens workbench Settings once; the terminal program receives nothing (key event)',
      focusedBack &&
        settingsOpened &&
        r.prevented &&
        r.delivered === 1 &&
        r.inputs === 1 &&
        keys.length === 0 &&
        (await bytesOf(start1.id, since)) === '',
      { opened: settingsOpened, route: r }
    )

    // T6. Ctrl+W closes Settings first; the window, the terminal and the Turn stay.
    before = s2
    since = Date.now()
    await key(h, 'W', ['control'])
    const settingsClosed = await untilValue(
      async () => !(await surface(h)).settings,
      'Settings closes',
      10000
    ).catch(() => false)
    await settle(800)
    s2 = await state(h)
    r = route(before, s2, 'KeyW')
    routes.push(r)
    view = await surface(h)
    check(
      'Ctrl+W closes the open Settings page first; window, terminal page and program stay (key event)',
      settingsClosed &&
        r.delivered === 1 &&
        r.inputs === 1 &&
        s2.counters.close === before.counters.close &&
        (s2.counters.closeWindowIPC ?? 0) === (before.counters.closeWindowIPC ?? 0) &&
        s2.boxes.length === before.boxes.length &&
        s2.window.visible &&
        view.terminals.length === 1 &&
        (await status(start1.id)) === 'running' &&
        (await bytesOf(start1.id, since)) === '' &&
        turn().held &&
        !turn().aborted,
      { closed: settingsClosed, route: r, focusAfter: view.focus }
    )
    report.notes.push('focus after Settings closed: ' + JSON.stringify(view.focus))

    // T7. Ctrl+W from the composer reaches the close decision; nothing stops before the answer.
    await focusComposer(h)
    before = await state(h)
    since = Date.now()
    await key(h, 'W', ['control'])
    let b = await box(h, before.boxes.length)
    s2 = await state(h)
    r = route(before, s2, 'KeyW')
    routes.push(r)
    let reply = s2.host.answers.at(-1)
    check(
      'Ctrl+W from the composer reaches the window close decision once (key event)',
      r.delivered === 1 &&
        s2.counters.close === before.counters.close + 1 &&
        (s2.counters.closeWindowIPC ?? 0) === (before.counters.closeWindowIPC ?? 0) + 1 &&
        s2.host.sent.length === before.host.sent.length + 1,
      { route: r }
    )
    check(
      'the Host reports the held Turn and the running terminal',
      reply?.activeTasks === true && reply?.terminals === true && reply?.scheduledTasks === false,
      { reply }
    )
    expectCloseBox('close box names the active Turn and the open terminal (zh)', b, t, {
      active: true,
      terminals: true,
      scheduled: false
    })
    await delay(1500)
    view = await surface(h)
    check(
      'while the close decision is open, the Turn, the terminal program and the Host keep running',
      !b.done &&
        turn().held &&
        !turn().aborted &&
        (await status(start1.id)) === 'running' &&
        hostRunning(await state(h), host) &&
        !(await programs()).some(x => x.type === 'exit' && x.id === start1.id) &&
        view.terminals.length === 1 &&
        (await bytesOf(start1.id, since)) === '',
      { turn: turn(), terminal: (await status(start1.id)) === 'running' }
    )
    // T8. Cancel keeps everything; the terminal still takes input.
    await answer(h, b.seq, 2)
    await settle(800)
    s2 = await state(h)
    await focusTerminal(h)
    since = Date.now()
    await type(h, 'aftercancel')
    const afterCancel = await untilValue(
      async () => ((await bytesOf(start1.id, since)) === hex('aftercancel') ? true : null),
      'input after Cancel',
      8000
    ).catch(() => false)
    check(
      'Cancel keeps the window, view, Host, held Turn and terminal program; the terminal still takes input',
      s2.window.visible &&
        s2.window.id === windowId &&
        s2.view?.id === viewId &&
        hostRunning(await state(h), host) &&
        s2.host.pids.length === 1 &&
        turn().held &&
        !turn().aborted &&
        (await status(start1.id)) === 'running' &&
        afterCancel === true &&
        s2.boxes.length === before.boxes.length + 1,
      { window: s2.window, afterCancel }
    )

    // T9. Keep running in background: the window closes to the tray, the work continues,
    // and reopening shows the same terminal.
    await focusComposer(h)
    before = await state(h)
    await key(h, 'W', ['control'])
    b = await box(h, before.boxes.length)
    await answer(h, b.seq, 0)
    s2 = await until(h, s => !s.window.visible && s.trays.length > before.trays.length, 'hidden with tray')
    await delay(1500)
    check(
      'Keep running in background closes the window to the tray; the Turn and terminal program keep running',
      !s2.window.visible &&
        hostRunning(await state(h), host) &&
        turn().held &&
        !turn().aborted &&
        (await status(start1.id)) === 'running' &&
        !(await programs()).some(x => x.type === 'exit' && x.id === start1.id),
      { window: s2.window, tray: s2.trays.at(-1) }
    )
    await evaluate(
      h,
      ({ app }, label) =>
        app.lifecycleProbe.trayObjects
          .at(-1)
          .menu.items.find(i => i.label === label)
          .click(),
      t.trayMenu[0]
    )
    s2 = await until(h, s => s.window.visible, 'tray Open reveals')
    await focusTerminal(h)
    since = Date.now()
    await type(h, 'afterreopen')
    const afterReopen = await untilValue(
      async () => ((await bytesOf(start1.id, since)) === hex('afterreopen') ? true : null),
      'input after reopening',
      8000
    ).catch(() => false)
    view = await surface(h)
    check(
      'tray Open shows the same window and view; the terminal page is still attached to the same program',
      s2.window.id === windowId &&
        s2.view?.id === viewId &&
        afterReopen === true &&
        view.terminals.length === 1 &&
        view.terminals[0].screen?.includes('termkeys14') &&
        view.terminals[0].screen?.includes('afterreopen'),
      { afterReopen, screen: view.terminals[0]?.screen }
    )
    // The held Turn then completes normally: it was never interrupted.
    held.get('HoldTurnAG-141')()
    await untilValue(() => turn().finished, 'Turn finished', 30000)
    await untilValue(async () => (await viewText(h)).includes('TerminalReply HoldTurnAG-141'), 'reply', 30000)
    check(
      'the held Turn completes after Cancel and background running, sent once',
      !turn().aborted && turns('HoldTurnAG-141').length === 1,
      { turn: turn() }
    )

    // T10. Ctrl+W in the focused terminal closes the terminal page before the window.
    await focusTerminal(h)
    before = await state(h)
    const pagesBefore = (await surface(h)).pages
    await key(h, 'W', ['control'])
    const closedProgram = await untilValue(
      async () => (await status(start1.id)) === 'ended',
      'terminal program ends',
      15000
    ).catch(() => false)
    await settle(800)
    s2 = await state(h)
    r = route(before, s2, 'KeyW')
    routes.push(r)
    view = await surface(h)
    check(
      'Ctrl+W in the focused terminal closes its page, which ends the terminal program; the window stays (key event)',
      r.prevented &&
        r.delivered === 1 &&
        view.terminals.length === 0 &&
        view.pages.length < pagesBefore.length &&
        closedProgram === true &&
        s2.counters.close === before.counters.close &&
        (s2.counters.closeWindowIPC ?? 0) === (before.counters.closeWindowIPC ?? 0) &&
        s2.boxes.length === before.boxes.length &&
        s2.window.visible,
      { route: r, pagesBefore, after: view.pages, programEnded: closedProgram }
    )
    check(
      'no Ctrl+W, Ctrl+R or Ctrl+, byte ever reached the terminal program',
      !(await programs())
        .filter(x => x.type === 'input')
        .some(x => /^(?:..)*?(17|12)/.test(x.hex) || x.text.includes(',')),
      {}
    )

    // T11. A second terminal: a new process with the same explicit profile, left open.
    await focusComposer(h)
    opened = Date.now()
    await key(h, '`', ['control'])
    const start2 = await untilValue(
      async () => (await startsSince(opened))[0],
      'second terminal program',
      20000
    )
    const spawn2 = await spawned(opened)
    await untilValue(async () => (await surface(h)).focus?.xterm, 'second terminal focused', 15000).catch(
      () => null
    )
    check(
      'a second Ctrl+` starts a new program with the same profile',
      start2.id !== start1.id &&
        spawn2?.id === start2.id &&
        same(spawn2.file, node) &&
        JSON.stringify(spawn2.args) === JSON.stringify(profile.args) &&
        same(start2.execPath, node) &&
        verifiedStart(spawn2, start2, f, h.launch, s.host.pids[0]) &&
        (await status(start2.id)) === 'running',
      { spawn2, program: { pid: start2.pid, ppid: start2.ppid } }
    )
    report.terminalProgram.secondPid = start2.pid

    // T12. Only the terminal is running: closing asks; Quit ends the Host and the program.
    await focusComposer(h)
    before = await state(h)
    await key(h, 'W', ['control'])
    b = await box(h, before.boxes.length)
    s2 = await state(h)
    reply = s2.host.answers.at(-1)
    check(
      'with only a terminal open the Host reports it and nothing else',
      reply?.activeTasks === false && reply?.terminals === true && reply?.scheduledTasks === false,
      { reply }
    )
    expectCloseBox('close box names only the open terminal (zh)', b, t, {
      active: false,
      terminals: true,
      scheduled: false
    })
    report.keyRoutes = routes
    report.shortcutCatalog = s2.marks.shortcutCatalog ?? null
    await collectMain(h)
    await answer(h, b.seq, 1)
    const exit = await waitExit(h)
    check(
      'Quit from the close box exits; the Host and the terminal program end',
      exit.code === 0 &&
        exit.final.boxes.length === before.boxes.length + 1 &&
        hostEnded(exit.final, host) &&
        (await status(start2.id)) === 'ended',
      { code: exit.code, boxes: exit.final.boxes.length }
    )
  }

  // ------------------------------------------------------------ Launch 2: restart with the profile
  // DSH: "Restored views reuse that identity ... a recovered view reports a missing
  // target without creating a replacement." The page saved for the open terminal
  // must not start a terminal program by itself.
  {
    const h = await launch('2-restart', 'en')
    const t = h.t
    const since = h.started
    let s = await openWorkbench(h)
    const host = s.host.instances[0]
    // A restart shows a new Session; the person opens the one with the terminal page.
    const shown = await untilValue(() => openSession(h, report.terminalSession), 'Session row', 20000).catch(
      () => false
    )
    await untilValue(
      async () => {
        const v = await surface(h)
        return v.session === report.terminalSession &&
          v.terminals.some(x => x.alerts.length > 0 || x.screen !== null)
          ? v
          : null
      },
      'restored terminal page',
      20000
    ).catch(() => null)
    await delay(3000)
    const view = await surface(h)
    const spawned = await ptySpawns(since)
    const started = await startsSince(since)
    report.restart = {
      shown,
      view,
      spawned: spawned.map(x => ({ file: x.file, args: x.args, id: x.id })),
      programs: started.map(x => ({ pid: x.pid, ppid: x.ppid }))
    }
    check(
      'restart: a restored terminal page starts no terminal program by itself (reports the missing terminal, as DSH)',
      shown &&
        view.session === report.terminalSession &&
        view.terminals.length >= 1 &&
        spawned.length === 0 &&
        started.length === 0 &&
        view.terminals.every(x => x.alerts.includes(t.missing)),
      report.restart,
      { soft: true }
    )
    await collectMain(h)
    s = await state(h)
    const before = s.boxes.length
    await closeWindow(h)
    const asked = await box(h, before, 5000).catch(() => null)
    if (asked) {
      report.notes.push('restart close asked: ' + JSON.stringify(s.host.answers.at(-1) ?? null))
      await answer(h, asked.seq, 1)
    }
    const exit = await waitExit(h)
    check(
      'restart run exits; the Host and any terminal program end',
      exit.code === 0 &&
        hostEnded(exit.final, host) &&
        (await Promise.all(started.map(x => status(x.id)))).every(x => x === 'ended'),
      { code: exit.code, asked: !!asked }
    )
  }

  // ------------------------------------------------------------ Launch 3: no profile, default shell blocked
  await rm(patchFile)
  {
    const h = await launch('3-default-blocked', 'en')
    const t = h.t
    const since = h.started
    let s = await openWorkbench(h)
    const host = s.host.instances[0]
    const shown = await untilValue(() => openSession(h, report.terminalSession), 'Session row', 20000).catch(
      () => false
    )
    await untilValue(
      async () => {
        const v = await surface(h)
        return v.session === report.terminalSession && v.terminals.some(x => x.alerts.length > 0) ? v : null
      },
      'restored terminal page',
      20000
    ).catch(() => null)
    await delay(3000)
    const restored = await surface(h)
    // Without the lab profile the only shell a restored page could start is the default one.
    check(
      'restart without the profile: the restored terminal page does not try to start the default shell',
      shown &&
        restored.session === report.terminalSession &&
        restored.terminals.length >= 1 &&
        restored.terminals.every(x => x.alerts.includes(t.missing)),
      { shown, restored: restored.terminals },
      { soft: true }
    )
    await installKeyTaps(h)
    await evaluate(h, ({ app }) => {
      app.lifecycleProbe.focusStandIn = true
    })
    await focusComposer(h)
    const count = restored.terminals.length
    const refusals = async () => (await jsonl(spawnLog)).filter(e => e.type === 'default-refused').length
    const beforeOpen = await refusals()
    assert.equal(beforeOpen, 0)
    assert.equal(await readFile(blockedLog, 'utf8'), '', 'Refusal before explicit open')
    const nonce = randomUUID()
    report.launches.at(-1).nonce = nonce
    const arm = join(work, 'default-request.json')
    await writeFile(arm, JSON.stringify({ launch: h.launch, session: report.terminalSession, nonce }), {
      flag: 'wx'
    })
    await key(h, '`', ['control'])
    const view = await untilValue(
      async () => {
        const v = await surface(h)
        return v.terminals.length > count && v.terminals.at(-1).alerts.some(a => a.startsWith(t.failed))
          ? v
          : null
      },
      'blocked terminal',
      20000
    ).catch(() => surface(h))
    const spawned = await ptySpawns(since)
    const started = await startsSince(since)
    await rm(arm)
    const denied = await refusals()
    report.defaultBlocked = {
      restored,
      view,
      spawned: spawned.length,
      started: started.length,
      beforeOpen,
      denied
    }
    check(
      'without the profile the default shell (COMSPEC) is blocked: no process starts and the page shows the failure',
      spawned.length === 0 &&
        started.length === 0 &&
        beforeOpen === 0 &&
        denied === 1 &&
        verifiedRefusal(await jsonl(spawnLog), h.launch, nonce) &&
        view.terminals.at(-1)?.alerts.some(a => a.startsWith(t.failed) && a.includes('no-default-shell.exe')),
      report.defaultBlocked
    )
    report.notes.push(
      'restart without profile, restored page: ' +
        JSON.stringify(restored.terminals.map(x => ({ alerts: x.alerts, status: x.status })))
    )
    await collectMain(h)
    s = await state(h)
    const before = s.boxes.length
    await closeWindow(h)
    const asked = await box(h, before, 5000).catch(() => null)
    if (asked) await answer(h, asked.seq, 1)
    const exit = await waitExit(h)
    check(
      'blocked run quits without a box; the Host ends',
      exit.code === 0 && !asked && hostEnded(exit.final, host),
      {
        code: exit.code,
        asked: !!asked
      }
    )
  }

  // ------------------------------------------------------------ global checks
  const blocked = await readFile(blockedLog, 'utf8')
  check('no unexpected network or command attempts in the Host guard', blocked === '', {
    blocked: blocked.split('\n').filter(Boolean).slice(0, 5)
  })
  const all = await jsonl(spawnLog)
  const shells = /(^|[\\/])(cmd|powershell|pwsh|bash|sh|zsh|wsl|conhost)(\.exe)?$/i
  check(
    'no shell was ever started: every node-pty spawn is the lab program, no child process is a shell',
    all.filter(e => e.type === 'node-pty.spawn').every(e => same(e.file, node)) &&
      !all.some(e => e.type.startsWith('child_process.') && shells.test(e.file)) &&
      // The main-process tap saw each launch start its Host, and nothing that is a shell.
      new Set(report.mainSpawns.filter(e => same(e.file, node)).map(e => e.launch)).size === 4 &&
      !report.mainSpawns.some(e => shells.test(e.file)),
    {
      ptySpawns: all.filter(e => e.type === 'node-pty.spawn').length,
      hostChildProcesses: all.filter(e => e.type.startsWith('child_process.')).map(e => basename(e.file)),
      mainChildProcesses: report.mainSpawns.map(e => e.launch + ' ' + basename(e.file))
    }
  )
  const ids = (await ptySpawns()).map(x => x.id)
  const receipts = await programs()
  check(
    'every PTY and recorder has one matching cooperative exit',
    verifiedRun(all, receipts, report.launches, f),
    { ids }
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
    report.lastSurface = await bounded(surface(current), 2000, 'Snapshot timeout').catch(() => null)
    await closeElectron(current.app).catch(() => report.notes.push('Electron exit unconfirmed'))
  }
} finally {
  clearTimeout(watchdog)
  for (const release of held.values()) release()
  await closeFixture(server)
  if (process.exitCode) failures++
  report.finished = new Date().toISOString()
  report.requests = requests
  report.paths = [...new Set(paths)]
  try {
    report.spawns = await jsonl(spawnLog)
    report.program = await programs()
    if (
      !failures &&
      ((await readFile(blockedLog, 'utf8')) !== '' ||
        !verifiedRun(report.spawns, report.program, report.launches, f))
    )
      throw Error('Inconsistent final terminal receipts')
  } catch {
    failures++
    report.notes.push('Final journals unreadable or inconsistent. Retain scratch.')
  }
  report.result = {
    checks: report.checks.length,
    passed: report.checks.filter(c => c.ok).length,
    failed: failures,
    soft: report.checks.filter(c => !c.ok && c.soft).map(c => c.id)
  }
  // Evidence names the lab's own paths; the real profile folder is replaced.
  let text = JSON.stringify(report, null, 2) + '\n'
  const real = process.env.USERPROFILE
  if (real)
    for (const form of [real, JSON.stringify(real).slice(1, -1)])
      text = text.split(form).join('%USERPROFILE%').split(form.toLowerCase()).join('%USERPROFILE%')
  await writeFile(join(evidence, 'terminal-focus-report.json'), text)
  if (!keep && !failures) {
    assert.equal(dirname(work), base)
    assert.ok(basename(work).startsWith('ag-terminal-') && (await realpath(work)) === work)
    await rm(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  console.log(JSON.stringify(report.result))
  process.exit(failures || process.exitCode ? 1 : 0)
}
