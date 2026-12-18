// Hidden Electron acceptance test of Settings → Tools → Environment (F3) on Windows.
//
// The real review entry (dist/main/review.mjs), the real DSH Host from the locked dependencies
// (runtime/host.mjs) and the AG pane inside the hosted page. Only AG's HTTP service is a loopback
// fixture with two synthetic accounts. Input reaches the hosted view as browser-process events
// (webContents.sendInputEvent): the path a person's click or key takes and the one the F3 gesture
// gate listens to. Native dialogs are scripted (Cancel, Enter, Escape, Allow). The window is never
// shown or focused, so the window's focus is a stand-in the test controls.
//
// AG's own environment carries decoy proxy, certificate, SSH agent, PATH and key values. The
// proxies point at a loopback trap that never forwards. The run checks what the Host receives at
// each engine start (names, and same or absent only), that no decoy value reaches the page, the
// status, a dialog, the saved profile, the logs or the report, and that the trap sees no
// connection.
//
// env-focus14 adds negative cases to the original checks: keyboard focus stays on the switch
// through the dialog and after Cancel, Enter, Escape, Allow and a refusal; the busy switch ignores
// presses; focus is never pulled back after the person moves on or switches the view; a launch
// option naming what Windows cannot provide reads as unavailable and locks nothing; and a partly
// refused proxy colours only the refused names. Two original expectations change with the fix
// and say so in their names. Harness corrections: colours computed as color(srgb ...) are parsed,
// settle() lets the hidden page update as a shown window would, the TCP sampler ignores reused
// process IDs, and a quit box is answered only while the test itself closes AG.
//
//   node tests/lab/environment-ui.mjs              Chinese
//   node tests/lab/environment-ui.mjs --english    English
//   --no-matrix   skip the width, theme, text size and display scale screenshots
// Needs a fresh `pnpm build` (dist/ and runtime/). Windows only; other platforms skip.
// Output: .tmp-native/environment-ui/ ({zh,en}-environment.json and PNG panels).
import playwright from './owned-playwright.cjs'
import { electronProfile } from './owned-process.mjs'
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { listenLocal } from '../../src/main/loopback.ts'
import { grant } from '../fixture.ts'

if (process.platform !== 'win32') {
  console.log('environment-ui: Windows only, skipped')
  process.exit(0)
}
const root = resolve(import.meta.dirname, '../..')
const english = process.argv.includes('--english')
const matrix = !process.argv.includes('--no-matrix')
const lang = english ? 'en' : 'zh'
const output = join(root, '.tmp-native', 'environment-ui')
await mkdir(output, { recursive: true })
const en = JSON.parse(await readFile(join(root, 'src', 'en.json'), 'utf8'))
const t = zh => (english ? (en[zh] ?? zh) : zh)
const sha = text => createHash('sha256').update(text).digest('hex')
const pause = ms => new Promise(done => setTimeout(done, ms))

// ---------------------------------------------------------------- synthetic profile and decoys
const temp = await realpath(tmpdir())
const home = await mkdtemp(join(temp, 'ag-env-'))
const data = join(home, 'profile')
const folder = join(home, 'Documents E')
const mark = randomBytes(5).toString('hex')
const vault = join(home, 'decoy-ca-' + mark)
const decoyBin = join(home, 'decoy-bin-' + mark)
for (const dir of [data, folder, vault, decoyBin]) await mkdir(dir, { recursive: true })
await writeFile(join(data, 'ag-language'), lang)
await writeFile(join(folder, 'notes.txt'), 'synthetic workspace\n')
await writeFile(
  join(vault, 'bundle.pem'),
  '-----BEGIN CERTIFICATE-----\nZGVjb3ktY2EtY29udGVudC0' + mark + '\n-----END CERTIFICATE-----\n'
)
await writeFile(
  join(vault, 'git.pem'),
  '-----BEGIN CERTIFICATE-----\nZ2l0LWRlY295\n-----END CERTIFICATE-----\n'
)

// The proxies lead to this trap on a private loopback address. It never forwards: it keeps the
// request line's method and target host only, then closes the connection.
const trapHost = '127.83.117.91'
const trapped = []
const trap = createSocketServer(socket => {
  socket.once('data', chunk => {
    const [method, target] = chunk.toString('latin1').split('\r\n')[0].split(' ')
    trapped.push({
      method: String(method).slice(0, 12),
      target: String(target ?? '')
        .split('/')[0]
        .slice(0, 80)
    })
    socket.destroy()
  })
  socket.on('error', () => {})
  setTimeout(() => socket.destroy(), 1500)
})
await new Promise(done => trap.listen(0, trapHost, done))
const trapPort = trap.address().port
const decoys = {
  HTTPS_PROXY: 'http://' + trapHost + ':' + trapPort,
  HTTP_PROXY: 'http://agdecoy-' + mark + ':pw-' + mark + '-secret@' + trapHost + ':' + trapPort,
  ALL_PROXY: 'ftp://' + trapHost + ':' + trapPort,
  NO_PROXY: 'nobypass-' + mark + '.corp.invalid,.decoy-' + mark + '.invalid',
  SSL_CERT_FILE: join(vault, 'bundle.pem'),
  GIT_SSL_CAINFO: join(vault, 'git.pem'),
  REQUESTS_CA_BUNDLE: join(vault, 'absent-' + mark + '.pem'),
  CURL_CA_BUNDLE: vault,
  SSL_CERT_DIR: vault,
  SSH_AUTH_SOCK: '\\\\.\\pipe\\agent-decoy-' + mark,
  ANTHROPIC_API_KEY: 'sk-ant-decoy-' + mark
}
// Strings that must never appear outside AG's process environment and the Host's.
const secrets = [
  ...new Set([
    trapHost,
    ':' + trapPort,
    mark,
    'agdecoy-',
    'nobypass-',
    'decoy-ca-',
    'decoy-bin-',
    'agent-decoy-',
    'sk-ant-decoy',
    ...Object.values(decoys)
  ])
]
const leaks = (text, where) =>
  secrets.filter(s => text.includes(s)).map(s => where + ': ' + sha(s).slice(0, 10))

// ---------------------------------------------------------------- loopback AG with two accounts
const accounts = {
  a: { ...grant(100, 7), label: english ? 'Env Review A' : '环境验收甲', group_platform: 'composite' },
  b: { ...grant(200, 9), label: english ? 'Env Review B' : '环境验收乙', group_platform: 'composite' }
}
let signing = 'a'
const requests = []
let modelCalls = 0
const site = createServer(async (req, res) => {
  const path = req.url.split('?')[0]
  requests.push(req.method + ' ' + path)
  res.setHeader('Content-Type', 'application/json')
  for await (const _ of req);
  if (path === '/api/v1/desktop/capabilities') return res.end(JSON.stringify({ version: 1, pkce: 'S256' }))
  if (path === '/api/v1/desktop/token') return res.end(JSON.stringify(accounts[signing]))
  if (path === '/api/v1/desktop/revoke') return res.end('{}')
  const known = Object.values(accounts).some(a => req.headers.authorization === 'Bearer ' + a.access_token)
  if (!known) return res.writeHead(401).end('{}')
  if (path === '/v1/models')
    return res.end(JSON.stringify({ data: [{ id: 'claude-contract' }, { id: 'gpt-contract' }] }))
  if (path === '/v1/usage')
    return res.end(
      JSON.stringify({
        mode: 'unrestricted',
        remaining: 12.5,
        balance: 12.5,
        usage: { total: { requests: 0, total_tokens: 0, actual_cost: 0 } }
      })
    )
  if (path === '/v1/chat/completions') modelCalls++
  res.writeHead(404).end('{}')
})
const origin = 'http://127.0.0.1:' + (await listenLocal(site))

// ---------------------------------------------------------------- Electron bootstrap
// Runs before the unmodified review entry. Every hook records names, flags and counts only.
const bootstrap = join(home, 'main.cjs')
await writeFile(
  bootstrap,
  `
const { app, BrowserWindow, dialog, shell, safeStorage, Tray } = require('electron')
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process')
const lab = (app.envLab = { dialogs: [], answers: [], hold: 0, focus: true, spawns: [], shells: 0, inputs: {}, console: [], blocked: [], opened: [], errors: [], trays: 0 })
const own = name => process.env[name]
app.setPath('home', ${JSON.stringify(home)})
if (app.getPath('home') !== ${JSON.stringify(home)}) throw Error('Unexpected fixture profile')
app.setPath('userData', ${JSON.stringify(data)})
app.setPath('sessionData', ${JSON.stringify(data)})
app.setPath('temp', ${JSON.stringify(home)})
app.setPath('downloads', ${JSON.stringify(folder)})
// Never shown, focused, raised or in the taskbar. The window's focus is a stand-in that the test
// sets: the gate requires it, and a hidden window cannot hold the OS focus.
const realFocus = BrowserWindow.prototype.isFocused
app.on('browser-window-created', (_event, win) => {
  win.setFocusable(false)
  win.setIgnoreMouseEvents(true)
  win.setSkipTaskbar(true)
  win.setOpacity(0)
})
for (const name of ['show', 'showInactive', 'focus', 'moveTop', 'flashFrame']) BrowserWindow.prototype[name] = function () {}
BrowserWindow.prototype.isFocused = function () { return lab.focus }
lab.hidden = () => BrowserWindow.getAllWindows().map(w => ({ visible: w.isVisible(), focused: realFocus.call(w), opacity: w.getOpacity() }))
for (const name of ['setImage', 'setToolTip', 'setContextMenu']) {
  const original = Tray.prototype[name]
  Tray.prototype[name] = function (...args) { lab.trays++; return original.apply(this, args) }
}
// Offline: renderer and main-process requests may reach loopback only.
const local = address => { try { const u = new URL(address); return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) } catch { return false } }
app.on('session-created', s => s.webRequest.onBeforeRequest((details, done) => {
  const scheme = details.url.split(':')[0]
  if (['http', 'https', 'ws', 'wss'].includes(scheme) && !local(details.url)) {
    lab.blocked.push(scheme + ' ' + new URL(details.url).host)
    return done({ cancel: true })
  }
  done({})
}))
const send = globalThis.fetch
globalThis.fetch = async (address, options) => {
  const url = typeof address === 'string' || address instanceof URL ? String(address) : address.url
  if (!local(url)) { lab.blocked.push('fetch ' + new URL(url).host); throw Error('Lab: remote request blocked') }
  return send(address, options)
}
// What each Host or worker start receives: names, and for the decoys only same or absent.
const decoyNames = ${JSON.stringify(Object.keys(decoys))}
const bypass = own('NO_PROXY') + ',localhost,127.0.0.1,::1'
const describe = (kind, env) => ({
  kind,
  at: Date.now(),
  names: Object.keys(env).sort(),
  decoys: Object.fromEntries(decoyNames.map(n => [n, env[n] === undefined ? 'absent' : env[n] === own(n) ? 'same' : n === 'NO_PROXY' && env[n] === bypass ? 'own+loopback' : 'changed'])),
  optIn: env.AG_DESKTOP_HOST_ENV === undefined ? 'absent' : 'present',
  decoyPath: typeof env.PATH === 'string' && env.PATH.toLowerCase().includes(${JSON.stringify(decoyBin.toLowerCase())})
})
const spawn = cp.spawn
cp.spawn = function (command, args, options) {
  try {
    const list = Array.isArray(args) ? args : []
    const file = String(command).split(/[\\\\/]/).pop().toLowerCase()
    if (/^(ba|z|k|da|c|tc)?sh(\\.exe)?$/.test(file)) lab.shells++
    const script = list.find(a => typeof a === 'string' && /[\\\\/](host|worker)\\.mjs$/.test(a))
    if (script) lab.spawns.push(describe(script.endsWith('host.mjs') ? 'host' : 'worker', options?.env ?? {}))
  } catch (e) { lab.errors.push('spawn hook ' + e.message) }
  return spawn.apply(this, arguments)
}
require('node:module').syncBuiltinESMExports()
// Browser-process input reaching each WebContents, and the hosted page's console.
app.on('web-contents-created', (_event, wc) => {
  wc.on('input-event', (_e, input) => {
    const row = (lab.inputs[wc.id] ??= {})
    row[input.type] = (row[input.type] ?? 0) + 1
  })
  wc.on('console-message', (event, _level, message) => {
    if (lab.console.length < 600) lab.console.push(String(event?.message ?? message ?? '').slice(0, 500))
  })
})
// Scripted native dialogs. Environment confirmations take the next planned answer:
// cancel (first button), enter (the default button), escape (the cancel button) or accept.
const confirmations = new Set(${JSON.stringify([
    '允许代理设置',
    '允许 SSH 代理',
    '允许读取',
    en['允许代理设置'],
    en['允许 SSH 代理'],
    en['允许读取']
  ])})
const quitButtons = new Set(${JSON.stringify(['退出 AG_>', en['退出 AG_>']])})
dialog.showMessageBox = async (...args) => {
  const o = args.at(-1) ?? {}
  const record = {
    at: Date.now(),
    parent: args.length > 1 && args[0] instanceof BrowserWindow,
    title: o.title, type: o.type, message: o.message, detail: o.detail,
    buttons: o.buttons, defaultId: o.defaultId, cancelId: o.cancelId, noLink: o.noLink
  }
  if (!(o.buttons?.length === 2 && confirmations.has(o.buttons[1]))) {
    // The test closes AG between steps. On a loaded machine the Host's 2 s quit inspection can
    // time out, and the shell then asks before quitting. Only then the test answers Quit.
    const quit = lab.quitting && o.defaultId === 0 && quitButtons.has(o.buttons?.[0])
    if (quit) console.log('[env-lab] quit box accepted while closing')
    lab.dialogs.push({ ...record, kind: quit ? 'quit' : 'other' })
    return { response: quit ? 0 : o.cancelId ?? 0, checkboxChecked: false }
  }
  const plan = lab.answers.shift() ?? 'unplanned'
  // A person needs time to read the dialog; hold set by the test, 0 by default.
  if (lab.hold) await new Promise(done => setTimeout(done, lab.hold))
  const response = plan === 'accept' ? 1 : plan === 'enter' ? o.defaultId : plan === 'escape' ? o.cancelId : 0
  lab.dialogs.push({ ...record, kind: 'environment', plan, response })
  return { response, checkboxChecked: false }
}
dialog.showErrorBox = (title, content) => lab.dialogs.push({ kind: 'error', title, detail: content })
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(folder)}] })
// Sign-in completes against the loopback AG. No browser opens.
shell.openExternal = async address => {
  const link = new URL(address)
  if (link.origin !== process.env.AG_REVIEW_ORIGIN) { lab.opened.push(link.host); return }
  const redirect = new URL(link.searchParams.get('redirect_uri'))
  if (redirect.hostname !== '127.0.0.1' || redirect.pathname !== '/ag/callback') throw Error('Unsafe fixture')
  redirect.searchParams.set('state', link.searchParams.get('state'))
  redirect.searchParams.set('code', 'a'.repeat(43))
  const result = await send(redirect)
  if (result.status !== 200) throw Error('Callback')
}
shell.showItemInFolder = () => lab.opened.push('folder')
shell.openPath = async () => { lab.opened.push('path'); return '' }
// Helpers the test calls in this process.
lab.view = () => BrowserWindow.getAllWindows()[0]?.contentView.children[0]?.webContents
lab.exec = source => lab.view().executeJavaScript(source)
lab.input = events => { const wc = lab.view(); for (const e of events) wc.sendInputEvent(e) }
lab.insert = text => lab.view().insertText(text)
lab.counts = () => ({ ...(lab.inputs[lab.view()?.id] ?? {}) })
lab.size = (width, height) => BrowserWindow.getAllWindows()[0].setContentSize(width, height)
lab.bounds = () => ({ size: BrowserWindow.getAllWindows()[0].getContentSize(), view: BrowserWindow.getAllWindows()[0].contentView.children[0]?.getBounds(), zoom: lab.view()?.getZoomFactor() })
lab.capture = async rect => {
  const wc = lab.view()
  await wc.executeJavaScript('document.fonts.ready.then(()=>true)')
  wc.invalidate()
  await wc.capturePage()
  await new Promise(done => setTimeout(done, 170))
  return (await (rect ? wc.capturePage(rect) : wc.capturePage())).toPNG().toString('base64')
}
// Every encrypted record of this synthetic profile, decrypted in memory for the checks.
lab.records = async () => {
  const base = path.join(app.getPath('userData'), 'local')
  const out = []
  for (const site of fs.existsSync(base) ? fs.readdirSync(base) : [])
    for (const name of fs.readdirSync(path.join(base, site))) {
      try {
        const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(path.join(base, site, name)))
        out.push({ name, text: result })
      } catch (e) { out.push({ name, error: String(e.message).slice(0, 80) }) }
    }
  return out
}
import(${JSON.stringify(pathToFileURL(join(root, 'dist', 'main', 'review.mjs')).href)})
`
)

// ---------------------------------------------------------------- launch and close
const consoleLines = []
let app, tab
function launchEnv(extra) {
  const env = {
    AG_REVIEW_ORIGIN: origin,
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    PATH: decoyBin + ';' + process.env.PATH,
    ...decoys,
    ...extra
  }
  for (const key of [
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
  return env
}
const profile = electronProfile()
async function launch({ option, scale = 1 } = {}) {
  app = await profile.launch(() =>
    playwright._electron.launch({
      executablePath: join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
      env: launchEnv(option ? { AG_DESKTOP_HOST_ENV: option } : {}),
      args: [
        '--user-data-dir=' + data,
        '--disable-background-networking',
        '--disable-renderer-backgrounding',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--force-device-scale-factor=' + scale,
        bootstrap
      ],
      timeout: 30000
    })
  )
  report.launches++
  for (const stream of [app.process().stdout, app.process().stderr])
    stream?.on('data', chunk => consoleLines.push(...String(chunk).split('\n').slice(0, 50)))
  tab = await app.firstWindow()
  tab.setDefaultTimeout(30000)
  tab.on('console', message => consoleLines.push(message.text().slice(0, 500)))
  tab.on('pageerror', error => consoleLines.push('pageerror ' + error.message.slice(0, 300)))
  await tab.waitForSelector('.caption')
}
async function close() {
  try {
    if (app) {
      await harvest()
      await app.evaluate(({ app }) => {
        app.envLab.quitting = true
      })
    }
  } finally {
    await profile.close()
    app = undefined
  }
}

// ---------------------------------------------------------------- evidence across launches
const report = {
  test: 'tests/lab/environment-ui.mjs',
  testSha256: createHash('sha256')
    .update(await readFile(import.meta.filename))
    .digest('hex'),
  language: lang,
  platform: process.platform + ' ' + process.arch,
  started: new Date().toISOString(),
  standIns: [
    'window focus: BrowserWindow.isFocused returns a value the test sets (hidden window, never focused)',
    'native dialogs: dialog.showMessageBox scripted (cancel = first button, enter = defaultId, escape = cancelId, accept = second button)',
    'sign-in: shell.openExternal completes the loopback callback with a fixed code (no browser, PKCE not verified)',
    'AG service: loopback fixture with two synthetic accounts; no model call is made',
    'text size: --dsh-content-font-size set on the hosted page for the density screenshots'
  ],
  launches: 0,
  checks: [],
  observations: [],
  screens: [],
  dialogs: [],
  spawns: []
}
const harvested = {
  dialogs: [],
  spawns: [],
  blocked: [],
  opened: [],
  errors: [],
  console: [],
  trays: 0,
  shells: 0
}
async function harvest() {
  if (!app) return
  const lab = await app
    .evaluate(({ app }) => ({
      dialogs: app.envLab.dialogs.splice(0),
      spawns: app.envLab.spawns.splice(0),
      blocked: app.envLab.blocked.splice(0),
      opened: app.envLab.opened.splice(0),
      errors: app.envLab.errors.splice(0),
      console: app.envLab.console.splice(0),
      trays: app.envLab.trays,
      shells: app.envLab.shells
    }))
    .catch(() => null)
  if (!lab) return
  for (const key of ['dialogs', 'spawns', 'blocked', 'opened', 'errors', 'console'])
    harvested[key].push(...lab[key])
  harvested.trays += lab.trays
  harvested.shells += lab.shells
}
let failures = 0
function check(id, ok, detail) {
  report.checks.push({ id, ok: !!ok, ...(detail === undefined ? {} : { detail }) })
  if (!ok) {
    failures++
    console.log('FAIL', id, JSON.stringify(detail ?? '').slice(0, 600))
  } else console.log('ok  ', id)
  return !!ok
}
function must(id, ok, detail) {
  if (!check(id, ok, detail)) throw Error('Required step failed: ' + id)
}

// ---------------------------------------------------------------- outbound TCP sampling
const outbound = []
let sampling = true
async function sample() {
  while (sampling) {
    const pid = app?.process()?.pid
    if (pid)
      await new Promise(done =>
        execFile(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            // env-focus14: Windows reuses process IDs, so a long-running process whose parent
            // exited can name an AG process as its parent. Follow only children started after it.
            `$all=Get-CimInstance Win32_Process|Select-Object ProcessId,ParentProcessId,CreationDate;$born=@{};foreach($p in $all){$born[[int]$p.ProcessId]=$p.CreationDate};$ids=@(${pid});` +
              `do{$n=$ids.Count;$ids=@($ids+($all|?{$b=$born[[int]$_.ParentProcessId];$ids -contains $_.ParentProcessId -and $b -and $_.CreationDate -ge $b}|%{$_.ProcessId})|Select-Object -Unique)}while($ids.Count -gt $n);` +
              `Get-NetTCPConnection -ErrorAction SilentlyContinue|?{$ids -contains $_.OwningProcess -and $_.RemoteAddress -notmatch '^(127\\.|::1$|::$|0\\.0\\.0\\.0$)'}|%{$_.RemoteAddress+':'+$_.RemotePort+' '+$_.State}`
          ],
          { windowsHide: true, timeout: 15000 },
          (_error, stdout) => {
            for (const line of String(stdout ?? '')
              .split(/\r?\n/)
              .filter(Boolean))
              outbound.push(line.trim())
            done()
          }
        )
      )
    await pause(4000)
  }
}

// ---------------------------------------------------------------- hosted view helpers
const view = (fn, arg) =>
  app.evaluate(
    ({ app }, source) => app.envLab.exec(source),
    '(' + String(fn) + ')(' + JSON.stringify(arg ?? null) + ')'
  )
async function until(fn, label, { arg, ms = 30000 } = {}) {
  const end = Date.now() + ms
  for (;;) {
    const value = await view(fn, arg).catch(() => undefined)
    if (value) return value
    if (Date.now() > end) {
      const text = await view(() => document.body?.innerText.slice(-400)).catch(() => '')
      throw Error('Timed out: ' + label + ' | ' + String(text).replaceAll('\n', ' / '))
    }
    await pause(120)
  }
}
const inputs = events => app.evaluate(({ app }, list) => app.envLab.input(list), events)
const counts = () => app.evaluate(({ app }) => app.envLab.counts())
// Centre of the element when it is the topmost element there, else null.
const locate = selector =>
  view(css => {
    const el = document.querySelector(css)
    if (!el) return null
    el.scrollIntoView({ block: 'nearest' })
    const r = el.getBoundingClientRect()
    const x = Math.floor(r.x + r.width / 2),
      y = Math.floor(r.y + r.height / 2)
    const top = el.getRootNode().elementFromPoint(x, y)
    return top && (el === top || el.contains(top)) ? { x, y } : null
  }, selector)
let lastInput = 0
async function click(selector) {
  const point = await locate(selector)
  must('reachable: ' + selector, !!point, selector)
  const base = { x: point.x, y: point.y, button: 'left', clickCount: 1 }
  await inputs([
    { type: 'mouseMove', x: point.x, y: point.y },
    { type: 'mouseDown', ...base },
    { type: 'mouseUp', ...base }
  ])
  lastInput = Date.now()
  return point
}
async function press(keyCode, { char = false } = {}) {
  await inputs([
    { type: 'keyDown', keyCode },
    ...(char ? [{ type: 'char', keyCode }] : []),
    { type: 'keyUp', keyCode }
  ])
  lastInput = Date.now()
}
const answer = (...plans) => app.evaluate(({ app }, list) => app.envLab.answers.push(...list), plans)
const focus = value =>
  app.evaluate(({ app }, v) => {
    app.envLab.focus = v
  }, value)
const hold = ms =>
  app.evaluate(({ app }, v) => {
    app.envLab.hold = v
  }, ms)
const dialogCount = () =>
  app.evaluate(({ app }) => app.envLab.dialogs.filter(d => d.kind === 'environment').length)
const lastDialog = () =>
  app.evaluate(({ app }) => app.envLab.dialogs.filter(d => d.kind === 'environment').at(-1) ?? null)
// The page's own request API: what a script in the hosted page could call.
const api = (op, ...args) =>
  view(
    ([op, args]) =>
      window.__AG_PRODUCT__[op](...args).then(
        value => value,
        error => ({ thrown: String(error?.message ?? error) })
      ),
    [op, args]
  )
const status = async () => (await api('environment')).result
// No browser-process input in the last 2.3 s: the gate allows 2 s.
async function quiet() {
  const wait = lastInput + 2300 - Date.now()
  if (wait > 0) await pause(wait)
}
// env-focus14: a shown window updates style, layout and focus every frame. This hidden one may
// skip frames, so a switch disabled while a dialog is open could keep focus here only. Each poll
// lets the page update as a shown window would.
const frame = () =>
  view(() => {
    void document.body.getBoundingClientRect()
    return document.activeElement?.tagName ?? null
  }).catch(() => null)
// The outcome of an action: the expected number of confirmations, then a settled page.
async function settle(dialogs) {
  const end = Date.now() + 12000
  while (dialogs !== undefined && (await dialogCount()) < dialogs) {
    if (Date.now() > end) throw Error('Expected confirmation did not open')
    await frame()
    await pause(80)
  }
  await frame()
  await pause(350)
  await until(
    () => !document.querySelector('.ag-environment[aria-busy=true], .ag-tools[aria-busy=true]'),
    'page settled'
  )
}
const note = () =>
  view(() => ({
    status: document.querySelector('.ag-environment > [role=status]')?.textContent ?? null,
    alert: document.querySelector('.ag-environment > [role=alert]')?.textContent ?? null
  }))
const SWITCH = '.ag-environment [data-ag-environment=proxy] [role=switch]'
const row = id =>
  view(id => {
    const li = document.querySelector('.ag-environment [data-ag-environment="' + id + '"]')
    if (!li) return null
    const sw = li.querySelector('[role=switch]')
    return {
      state: li.dataset.agState,
      label: li.querySelector('.ag-tool-title small')?.textContent,
      tone: li.querySelector('.ag-tool-title small')?.dataset.state,
      title: li.querySelector('.ag-tool-title strong')?.textContent,
      summary: li.querySelector('button.ag-tool-info')?.textContent,
      switch: sw ? { checked: sw.getAttribute('aria-checked'), disabled: sw.disabled } : null,
      expanded: [...li.querySelectorAll('.ag-tool-expanded p')].map(p => p.textContent)
    }
  }, id)
const notes = async () =>
  (await view(() => [...document.querySelectorAll('.ag-environment > p')].map(p => p.textContent))) ?? []
const facts = () =>
  view(() =>
    [...document.querySelectorAll('.ag-environment-facts > div')].map(d => ({
      label: d.querySelector('dt')?.textContent,
      text: d.querySelector('dd')?.textContent,
      trouble: d.dataset.trouble
    }))
  )
const ready = () =>
  until(
    () =>
      !!document.querySelector('.ag-environment[aria-busy=false] [data-ag-environment=proxy]') &&
      !document.querySelector('.ag-tools[aria-busy=true]'),
    'environment ready'
  )
// env-focus14: where keyboard focus is, and the proxy switch's busy and disabled state.
const focused = () =>
  view(css => {
    const el = document.activeElement
    const sw = document.querySelector(css)
    return {
      onSwitch: !!sw && el === sw,
      element: el?.tagName ?? null,
      tab: el?.dataset?.agTab ?? null,
      info: !!el?.matches?.('button.ag-tool-info'),
      environment: !!document.querySelector('.ag-environment'),
      busy: sw?.getAttribute('aria-disabled') ?? null,
      disabled: sw ? sw.disabled : null
    }
  }, SWITCH)
// env-focus14: each Current engine fact by part, with its colour and contrast on the panel.
const factParts = () =>
  view(() => {
    const tools = document.querySelector('.ag-tools')
    if (!tools) return null
    // color-mix() computes to CSS Color 4 color(srgb r g b [/ a]) with 0-1 channels (env-focus14).
    const rgb = s => {
      const v = (String(s).match(/[\d.]+(?:e-?\d+)?/g) ?? []).map(Number)
      return /^color\(srgb\s/.test(String(s)) ? [v[0] * 255, v[1] * 255, v[2] * 255, ...v.slice(3)] : v
    }
    const lum = c => {
      const f = v => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
    }
    const paper = el => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor)
        if (c.length >= 3 && (c[3] ?? 1) > 0.5) return c
      }
      return [255, 255, 255]
    }
    const ratio = (a, b) => {
      const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
      return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100
    }
    const hex = c =>
      '#' +
      c
        .slice(0, 3)
        .map(v => Math.round(v).toString(16).padStart(2, '0'))
        .join('')
    const probe = document.createElement('span')
    probe.style.color = 'var(--ag-crit-ink)'
    tools.appendChild(probe)
    const crit = hex(rgb(getComputedStyle(probe).color))
    probe.remove()
    return {
      crit,
      facts: [...document.querySelectorAll('.ag-environment-facts > div')].map(d => ({
        label: d.querySelector('dt')?.textContent,
        trouble: d.dataset.trouble,
        dd: hex(rgb(getComputedStyle(d.querySelector('dd')).color)),
        parts: [...d.querySelectorAll('dd > span')].map(s => {
          const fg = rgb(getComputedStyle(s).color)
          return { text: s.textContent, trouble: s.dataset.trouble, fg: hex(fg), ratio: ratio(fg, paper(s)) }
        })
      }))
    }
  })
// env-focus14: the proxy fact keeps passed names out of the critical colour and gives each of the
// four refused names that colour at 4.5:1 or more.
function refusedOnly(name, scene) {
  const proxy = scene?.facts.find(f => f.label === words.proxyTitle)
  const passed = proxy?.parts.filter(p => p.trouble === 'false') ?? []
  const refused = proxy?.parts.filter(p => p.trouble === 'true') ?? []
  return check(
    name + ': only the refused names take the critical colour, at 4.5:1 or more',
    !!proxy &&
      proxy.dd !== scene.crit &&
      passed.length === 1 &&
      passed.every(p => p.fg !== scene.crit && p.ratio >= 4.5) &&
      refused.length === 4 &&
      refused.every(p => p.fg === scene.crit && p.ratio >= 4.5),
    proxy ?? scene
  )
}
// A passive recorder of what the page receives: event type, isTrusted, target kind.
const probe = () =>
  view(() => {
    if (window.__envProbe) return true
    const log = (window.__envProbe = [])
    for (const type of ['pointerdown', 'click', 'keydown'])
      addEventListener(
        type,
        e => {
          const target = e.target?.closest?.('[role=switch],[data-ag-tab],button')
          if (log.length < 400)
            log.push({
              type,
              trusted: e.isTrusted,
              target:
                target?.getAttribute('role') === 'switch' ? 'switch' : (target?.dataset?.agTab ?? 'other')
            })
        },
        true
      )
    return true
  })
const probed = () => view(() => window.__envProbe?.splice(0) ?? [])
async function tabTo(selector, max = 18) {
  for (let n = 0; n <= max; n++) {
    if (await view(css => !!document.activeElement?.matches?.(css), selector)) return n
    await press('Tab')
  }
  return -1
}

// ---------------------------------------------------------------- shell helpers
const shellText = zh =>
  english
    ? ({
        '用 AG 账户登录': 'Sign in with AG',
        选择本地文件夹: 'Choose local folder',
        工作台: 'Workspace',
        'AG 分组和设置': 'AG group and settings'
      }[zh] ?? zh)
    : zh
const button = name => tab.getByRole('button', { name: shellText(name), exact: true }).first()
async function surface() {
  await tab.waitForFunction(async () => !!(await window.ag.send({ type: 'state' })).account, null, {
    timeout: 30000
  })
  const end = Date.now() + 20000
  for (;;) {
    if (
      await button('选择本地文件夹')
        .isVisible()
        .catch(() => false)
    )
      await button('选择本地文件夹').click()
    else if (
      await button('工作台')
        .isVisible()
        .catch(() => false)
    )
      break
    if (Date.now() > end) throw Error('Workspace surface did not appear')
    await pause(200)
  }
  await button('工作台').click()
  const deadline = Date.now() + 90000
  for (;;) {
    const state = await app.evaluate(async ({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows()[0]?.contentView.children[0]
      const wc = view?.webContents
      if (!wc || wc.isLoadingMainFrame() || !wc.getURL() || wc.getURL() === 'about:blank') return null
      const page = await wc
        .executeJavaScript(
          '({composer:!!document.querySelector(\'[contenteditable="true"][role="textbox"]\'),isolated:typeof window.ag==="undefined"&&typeof require==="undefined"&&!!window.__AG_PRODUCT__})'
        )
        .catch(() => null)
      return page && { shown: view.getVisible(), ...page }
    })
    if (state?.shown && state.composer && state.isolated) break
    if (Date.now() > deadline) throw Error('Hosted view did not open')
    await pause(300)
  }
  await probe()
}
async function signIn(who) {
  signing = who
  await button('用 AG 账户登录').click()
  await surface()
}
async function signOut() {
  await button('AG 分组和设置').click()
  await tab.evaluate(async () => {
    await window.ag.send({ type: 'logout' })
  })
  await tab.waitForFunction(async () => {
    const state = await window.ag.send({ type: 'state' })
    return !state.account && !state.revoking && !state.offlineRevoke
  })
  await button('用 AG 账户登录').waitFor({ state: 'visible' })
}
async function theme(name) {
  await tab.evaluate(async choice => window.ag.send({ type: 'theme', theme: choice }), name)
  await until(dark => document.body.hasAttribute('data-ds-dark-theme') === dark, 'theme ' + name, {
    arg: name === 'dark'
  })
}
async function size(width, height = 860) {
  await app.evaluate(({ app }, [w, h]) => app.envLab.size(w, h), [width, height])
  const end = Date.now() + 8000
  for (;;) {
    const b = await app.evaluate(({ app }) => app.envLab.bounds())
    if (b.size[0] === width && b.view?.width === width) return b
    if (Date.now() > end) throw Error('Resize did not reach the view: ' + JSON.stringify(b))
    await pause(100)
  }
}

// ---------------------------------------------------------------- Settings → Tools → Environment
async function openEnvironment() {
  if (!(await view(() => !!document.querySelector('.ag-tools')))) {
    await click('[contenteditable="true"][role="textbox"]')
    await app.evaluate(({ app }, text) => app.envLab.insert(text), '/tools')
    await until(
      () =>
        [...document.querySelectorAll('[role=option]')].some(el =>
          el.innerText.trim().toLowerCase().replace(/^\//, '').startsWith('tools')
        ),
      'slash menu'
    )
    await press('Enter')
    await until(() => !!document.querySelector('.ag-tools[aria-busy=false]'), 'Tools settings')
  }
  await click('.ag-tools [data-ag-tab=environment]')
  await ready()
}
async function closeSettings() {
  await press('Escape')
  await until(() => !document.querySelector('.ag-tools'), 'settings closed', { ms: 8000 }).catch(() => {})
}

// ---------------------------------------------------------------- layout, contrast and truncation
const inspect = () =>
  view(() => {
    const env = document.querySelector('.ag-environment')
    const tools = document.querySelector('.ag-tools')
    if (!env || !tools) return null
    // color-mix() computes to CSS Color 4 color(srgb r g b [/ a]) with 0-1 channels (env-focus14).
    const rgb = s => {
      const v = (String(s).match(/[\d.]+(?:e-?\d+)?/g) ?? []).map(Number)
      return /^color\(srgb\s/.test(String(s)) ? [v[0] * 255, v[1] * 255, v[2] * 255, ...v.slice(3)] : v
    }
    const lum = c => {
      const f = v => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
    }
    const paper = el => {
      for (let e = el; e; e = e.parentElement) {
        const c = rgb(getComputedStyle(e).backgroundColor)
        if (c.length >= 3 && (c[3] ?? 1) > 0.5) return c
      }
      return [255, 255, 255]
    }
    const contrast = el => {
      if (!el) return null
      const [a, b] = [lum(rgb(getComputedStyle(el).color)), lum(paper(el))].sort((x, y) => y - x)
      return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100
    }
    const hex = c =>
      '#' +
      c
        .slice(0, 3)
        .map(v => Math.round(v).toString(16).padStart(2, '0'))
        .join('')
    const colours = el => (el ? { fg: hex(rgb(getComputedStyle(el).color)), bg: hex(paper(el)) } : null)
    const box = el => {
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    }
    const clipped = el => !!el && el.scrollWidth > el.clientWidth + 1
    const px = el => (el ? parseFloat(getComputedStyle(el).fontSize) : null)
    const panel = tools.closest('[role=dialog]') ?? tools.parentElement
    const rows = [...env.querySelectorAll('[data-ag-environment]')].map(li => {
      const title = li.querySelector('.ag-tool-title strong')
      const label = li.querySelector('.ag-tool-title small')
      const info = li.querySelector('button.ag-tool-info')
      const sw = li.querySelector('[role=switch]')
      return {
        id: li.dataset.agEnvironment,
        state: li.dataset.agState,
        height: box(li).h,
        title: { clipped: clipped(title), px: px(title), contrast: contrast(title) },
        label: {
          text: label?.textContent,
          clipped: clipped(label),
          px: px(label),
          weight: label ? getComputedStyle(label).fontWeight : null,
          tone: label?.dataset.state,
          contrast: contrast(label),
          ...colours(label)
        },
        summary: { clipped: clipped(info), px: px(info), contrast: contrast(info) },
        switch: sw
          ? {
              box: box(sw),
              checked: sw.getAttribute('aria-checked'),
              disabled: sw.disabled,
              name: sw.getAttribute('aria-label')
            }
          : null
      }
    })
    const tabs = [...tools.querySelectorAll('[data-ag-tab]')].map(b => ({
      id: b.dataset.agTab,
      text: b.textContent,
      pressed: b.getAttribute('aria-pressed'),
      clipped: clipped(b),
      box: box(b)
    }))
    // An AG colour token as the page resolves it, read from a transient probe element.
    const resolved = name => {
      const probe = document.createElement('span')
      probe.style.color = 'var(' + name + ')'
      tools.appendChild(probe)
      const value = hex(rgb(getComputedStyle(probe).color))
      probe.remove()
      return value
    }
    return {
      lang: document.documentElement.lang,
      dark: document.body.hasAttribute('data-ds-dark-theme'),
      uiSize: getComputedStyle(tools).getPropertyValue('--ag-ui-size').trim(),
      tokens: Object.fromEntries(
        [
          '--ag-paper',
          '--ag-ink',
          '--ag-secondary',
          '--ag-good-ink',
          '--ag-crit-ink',
          '--ag-line',
          '--ag-zone-connect'
        ].map(n => [n, resolved(n)])
      ),
      surface: hex(paper(env)),
      container: tools.clientWidth,
      // The ag-tools container's content width in its own em, as its container queries measure it.
      containerEm: (() => {
        const s = getComputedStyle(tools)
        const width = tools.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
        return Math.round((width / parseFloat(s.fontSize)) * 10) / 10
      })(),
      panel: box(panel),
      overflow: { panel: clipped(panel), tools: clipped(tools), environment: clipped(env) },
      tabs,
      tabLines: new Set(tabs.map(b => b.box.y)).size,
      rows,
      notes: [...env.querySelectorAll(':scope > p')].map(p => ({
        role: p.getAttribute('role'),
        contrast: contrast(p),
        px: px(p)
      })),
      facts: [...env.querySelectorAll('.ag-environment-facts > div')].map(d => ({
        columns: getComputedStyle(d).gridTemplateColumns.split(' ').length,
        dt: contrast(d.querySelector('dt')),
        dd: contrast(d.querySelector('dd')),
        ddColours: colours(d.querySelector('dd')),
        clipped: clipped(d.querySelector('dd'))
      }))
    }
  })
const panelRect = () =>
  view(() => {
    const tools = document.querySelector('.ag-tools')
    const panel = tools?.closest('[role=dialog]') ?? tools?.parentElement
    if (!panel) return null
    const r = panel.getBoundingClientRect()
    const x = Math.max(0, Math.floor(r.x)),
      y = Math.max(0, Math.floor(r.y))
    return {
      x,
      y,
      width: Math.min(Math.ceil(r.width), innerWidth - x),
      height: Math.min(Math.ceil(r.height), innerHeight - y)
    }
  })
async function shot(name, extra = {}) {
  await pause(260)
  const metrics = await inspect()
  const rect = await panelRect()
  const png = Buffer.from(await app.evaluate(({ app }, r) => app.envLab.capture(r), rect), 'base64')
  const file = lang + '-' + name + '.png'
  await writeFile(join(output, file), png)
  const bounds = await app.evaluate(({ app }) => app.envLab.bounds())
  report.screens.push({ file, window: bounds.size, ...extra, metrics, bytes: png.length })
  return metrics
}
// Truncation, density and contrast floors for an inspected scene.
function layout(name, m) {
  if (!m) return check(name + ': environment inspected', false)
  check(
    name + ': no horizontal overflow',
    !m.overflow.panel && !m.overflow.tools && !m.overflow.environment,
    m.overflow
  )
  check(
    name + ': row titles and state labels not truncated',
    m.rows.every(r => !r.title.clipped && !r.label.clipped),
    m.rows.map(r => [r.id, r.title.clipped, r.label.clipped])
  )
  check(
    name + ': tab labels not truncated',
    m.tabs.every(b => !b.clipped),
    m.tabs.map(b => [b.id, b.clipped])
  )
  check(
    name + ': text at least 12 px',
    m.rows.every(r => r.title.px >= 12 && r.label.px >= 12 && r.summary.px >= 12) &&
      m.notes.every(n => n.px >= 12),
    { rows: m.rows.map(r => [r.title.px, r.label.px, r.summary.px]), notes: m.notes.map(n => n.px) }
  )
  const contrasts = [
    ...m.rows.flatMap(r => [r.title.contrast, r.label.contrast, r.summary.contrast]),
    ...m.notes.map(n => n.contrast),
    ...m.facts.flatMap(f => [f.dt, f.dd])
  ].filter(v => v !== null)
  const low = m.rows
    .filter(r => r.label.contrast < 4.5)
    .map(r => ({ id: r.id, label: r.label.text, fg: r.label.fg, bg: r.label.bg, ratio: r.label.contrast }))
  check(name + ': text contrast at least 4.5:1', Math.min(...contrasts) >= 4.5, {
    min: Math.min(...contrasts),
    ...(low.length ? { low } : {})
  })
  // desktop/DESIGN.md: the engine facts fold to one column below 28em.
  check(
    name +
      ': Current engine has ' +
      (m.containerEm < 28 ? 'one column' : 'two columns') +
      ' at ' +
      m.containerEm +
      'em',
    m.facts.every(f => f.columns === (m.containerEm < 28 ? 1 : 2)),
    m.facts.map(f => f.columns)
  )
  const switches = m.rows.filter(r => r.switch)
  check(
    name + ': switch target at least 24 × 24 px',
    switches.every(r => r.switch.box.w >= 24 && r.switch.box.h >= 24),
    switches.map(r => r.switch.box)
  )
  return true
}

// ---------------------------------------------------------------- leak scan
async function scan(stage) {
  const found = []
  const dom = await view(() => {
    const parts = [document.documentElement.outerHTML, document.body.innerText]
    const walk = node => {
      for (const el of node.querySelectorAll('*'))
        if (el.shadowRoot) {
          parts.push(el.shadowRoot.innerHTML)
          walk(el.shadowRoot)
        }
    }
    walk(document)
    try {
      parts.push(JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }))
    } catch {}
    return parts.join('\n')
  })
  found.push(...leaks(dom, 'hosted page'))
  found.push(...leaks(await tab.content(), 'shell page'))
  found.push(...leaks(JSON.stringify(await api('environment')), 'status'))
  const records = await app.evaluate(({ app }) => app.envLab.records())
  for (const r of records) found.push(...leaks(r.text ?? '', 'record ' + r.name.split('-')[0]))
  const live = await app.evaluate(({ app }) => ({ dialogs: app.envLab.dialogs, console: app.envLab.console }))
  found.push(...leaks(JSON.stringify(live.dialogs) + JSON.stringify(harvested.dialogs), 'dialogs'))
  found.push(...leaks(live.console.join('\n') + harvested.console.join('\n'), 'hosted console'))
  found.push(...leaks(consoleLines.join('\n'), 'electron output'))
  // Every file of the synthetic profile except the decoy folders themselves and the bootstrap.
  let files = 0
  const walk = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const path = join(dir, entry.name)
      if (path === vault || path === decoyBin || path === bootstrap) continue
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile() && files < 40000) {
        const info = await stat(path).catch(() => null)
        if (!info || info.size > 8 << 20) continue
        const bytes = await readFile(path).catch(() => null)
        if (!bytes) continue
        files++
        found.push(
          ...leaks(
            bytes.toString('latin1') + '\n' + bytes.toString('utf16le'),
            'file ' + basename(dirname(path))
          )
        )
      }
    }
  }
  await walk(home)
  check(
    stage + ': no decoy value in page, status, records, dialogs, logs or ' + files + ' profile files',
    !found.length,
    found
  )
}
const profileName = owner => 'profile-' + sha(String(owner))
async function saved(owner) {
  const records = await app.evaluate(({ app }) => app.envLab.records())
  const record = records.find(r => r.name === profileName(owner))
  if (!record?.text) return null
  return JSON.parse(record.text).data?.environment ?? null
}
const lastHost = () =>
  app.evaluate(({ app }) => app.envLab.spawns.filter(s => s.kind === 'host').at(-1) ?? null)
const hostCount = () => app.evaluate(({ app }) => app.envLab.spawns.filter(s => s.kind === 'host').length)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ---------------------------------------------------------------- expected copy, from src/en.json
const words = {
  off: t('已关闭'),
  on: t('已开启'),
  pendingOn: t('下次启动开启'),
  pendingOff: t('下次启动关闭'),
  launch: t('启动选项已开启'),
  windows: t('Windows 不适用'),
  gesture: t('请直接点击开关，再在系统对话框中确认。'),
  invalid: t('无法完成此操作。请检查当前选择。'),
  declined: t('已取消，没有更改。'),
  savedPending: t('已保存，下次启动引擎时生效。'),
  saved: t('已保存。'),
  pendingNote: t('更改在下次启动引擎时生效，例如重启 AG 后。正在进行的任务不会中断。'),
  launchNote: t('启动 AG 时由环境变量 AG_DESKTOP_HOST_ENV 开启的集成不能在这里关闭。'),
  launchUnsupported: t('启动选项 AG_DESKTOP_HOST_ENV 包含此项，但此系统不支持，因此没有传递或运行任何内容。'),
  agentWindows: t('未传递：Windows 不适用'),
  proxyTitle: t('代理与证书'),
  agentTitle: t('SSH 代理'),
  shellTitle: t('登录 shell 路径'),
  dialog: {
    message: t('允许本机工具使用代理和证书设置？'),
    detail:
      t(
        'AG 会把自身环境中的 HTTP(S)_PROXY、ALL_PROXY、NO_PROXY 和 CA 证书路径传给此 AG 账户在这台设备上启动的本机工具。含用户名或密码的代理会被拒绝，本机回环始终直连。'
      ) +
      '\n\n' +
      t('下次启动引擎时生效，正在进行的任务不受影响。可随时在「设置 → 工具 → 环境」关闭。'),
    buttons: [t('取消'), t('允许代理设置')]
  }
}
const engineProxy =
  t('已传递') +
  ' HTTPS_PROXY, NO_PROXY, SSL_CERT_FILE, GIT_SSL_CAINFO, SSL_CERT_DIR · ' +
  [
    ['HTTP_PROXY', '含凭据'],
    ['ALL_PROXY', '协议不支持'],
    ['REQUESTS_CA_BUNDLE', '文件不可用'],
    ['CURL_CA_BUNDLE', '文件不可用']
  ]
    .map(([name, reason]) => t('已拒绝') + ' ' + name + ' (' + t(reason) + ')')
    .join(' · ')
const hostProxy = {
  HTTPS_PROXY: 'same',
  HTTP_PROXY: 'absent',
  ALL_PROXY: 'absent',
  NO_PROXY: 'own+loopback',
  SSL_CERT_FILE: 'same',
  GIT_SSL_CAINFO: 'same',
  REQUESTS_CA_BUNDLE: 'absent',
  CURL_CA_BUNDLE: 'absent',
  SSL_CERT_DIR: 'same',
  SSH_AUTH_SOCK: 'absent',
  ANTHROPIC_API_KEY: 'absent'
}
const hostNone = Object.fromEntries(Object.keys(hostProxy).map(name => [name, 'absent']))
const A = { version: 1, enabled: ['proxy'] }

// ---------------------------------------------------------------- the run
let stage = 'start'
const sampler = sample()
try {
  // 1. First start: account A, nothing chosen, no launch option.
  stage = 'first start'
  await launch()
  await signIn('a')
  await size(1250)
  await openEnvironment()
  must(
    'Environment tab selected by a trusted click',
    (await probed()).some(e => e.target === 'environment' && e.trusted && e.type === 'click')
  )
  const hidden = await app.evaluate(({ app }) => app.envLab.hidden())
  check(
    'window never visible or focused',
    hidden.every(w => !w.visible && !w.focused && w.opacity === 0),
    hidden
  )
  let host = await lastHost()
  check('Host without personal integrations: no decoy reaches it', same(host?.decoys, hostNone), host?.decoys)
  check('Host without the launch option variable', host?.optIn === 'absent')
  const first = await status()
  check(
    'status: Windows, unmanaged, nothing pending',
    first?.platform === 'win32' && first.managed === false && first.pending === false,
    first
  )
  check(
    'status: proxy off; SSH agent and login shell not offered on Windows',
    same(
      first?.choices.map(c => [c.id, c.offered, c.state]),
      [
        ['proxy', true, 'off'],
        ['ssh-agent', false, 'platform'],
        ['login-shell', false, 'platform']
      ]
    ),
    first?.choices
  )
  check('status: SSH_AUTH_SOCK reported as presence only', first?.agentAvailable === true)
  check(
    'status: engine report without proxy, agent or shell sections',
    !first?.engine?.proxy && !first?.engine?.agent && !first?.engine?.shell && same(first?.engine?.optIn, []),
    first?.engine
  )
  let r = await row('proxy')
  check(
    'row proxy: "' + words.off + '", switch unchecked and enabled',
    r?.state === 'off' &&
      r.label === words.off &&
      r.title === words.proxyTitle &&
      same(r.switch, { checked: 'false', disabled: false }),
    r
  )
  for (const [id, title] of [
    ['ssh-agent', words.agentTitle],
    ['login-shell', words.shellTitle]
  ]) {
    const other = await row(id)
    check(
      'row ' + id + ': "' + words.windows + '" without a switch',
      other?.state === 'platform' &&
        other.label === words.windows &&
        other.title === title &&
        other.switch === null,
      other
    )
  }
  const intro = await view(() => document.querySelector('.ag-tool-intro p')?.textContent)
  check(
    'intro: integrations need confirmation in a system dialog',
    intro === t('本机工具默认只使用系统目录和常见开发工具路径。开启下列集成需在系统对话框中确认。'),
    intro
  )
  const engine1 = await facts()
  check(
    'Current engine: PATH counts only',
    engine1.length === 1 &&
      engine1[0].label === 'PATH' &&
      new RegExp('^\\d+ ' + t('项沿用') + ' · \\d+ ' + t('项新增') + ' · \\d+ ' + t('项丢弃') + '$').test(
        engine1[0].text
      ),
    engine1
  )
  check(
    'footer: values are never shown or stored',
    (await notes()).includes(
      t(
        '只影响此账户在这台设备上启动的本机工具，纯聊天保持隔离。不修改系统设置或 shell 文件，不显示或保存变量值。'
      )
    )
  )

  // 2. The default page at two widths and in both themes.
  stage = 'visual matrix'
  for (const width of matrix ? [1250, 670] : [1250])
    for (const name of matrix ? ['light', 'dark'] : ['light']) {
      await theme(name)
      await size(width)
      await ready()
      layout('default ' + width + ' ' + name, await shot('default-' + width + '-' + name, { theme: name }))
    }
  await theme('light')
  await size(670)
  await click('.ag-environment [data-ag-environment="ssh-agent"] button.ag-tool-info')
  const agentFacts = (await row('ssh-agent'))?.expanded ?? []
  check(
    'SSH agent on Windows: named pipe owner cannot be confirmed; SSH_AUTH_SOCK set for AG but not passed',
    agentFacts.includes(t('AG 无法核对 Windows 命名管道的所有者，因此不传递 SSH_AUTH_SOCK。')) &&
      agentFacts.includes(t('AG 的环境中设置了 SSH_AUTH_SOCK，不会传给工具。')),
    agentFacts
  )
  layout('expanded 670 light', await shot('expanded-ssh-670-light', { theme: 'light' }))
  await click('.ag-environment [data-ag-environment="ssh-agent"] button.ag-tool-info')
  const shellSummary = (await row('login-shell'))?.summary
  check(
    'login shell on Windows: macOS only, no shell is run',
    shellSummary === t('仅适用于 macOS。Windows 上 AG 沿用系统与用户 PATH，不运行 shell 读取环境。'),
    shellSummary
  )

  // 3. Unintended script actions: none may open a dialog or save anything.
  stage = 'script actions'
  await probed()
  await quiet()
  const before = await dialogCount()
  await view(css => document.querySelector(css).click(), SWITCH)
  await settle()
  const scripted = await probed()
  check(
    'script click reaches the page untrusted',
    scripted.some(e => e.type === 'click' && e.target === 'switch' && !e.trusted),
    scripted
  )
  let n = await note()
  r = await row('proxy')
  check(
    'script click on the switch: refused with "' + words.gesture + '", no dialog, still off',
    n.alert === words.gesture && (await dialogCount()) === before && r.switch.checked === 'false',
    n
  )
  layout('refused 670 light', await shot('refused-670-light', { theme: 'light' }))
  const direct = await api('setEnvironment', 'proxy', true)
  check('page API without input: refused with the same message', direct?.error === words.gesture, direct)
  await click('.ag-tool-intro p')
  for (const [choice, enabled] of [
    ['ssh-agent', true],
    ['login-shell', true],
    ['login-shell-interactive', true],
    ['bogus', true],
    ['proxy', 'yes']
  ]) {
    const result = await api('setEnvironment', choice, enabled)
    check(
      'page API ' + choice + '=' + enabled + ' right after a real input: refused as invalid',
      result?.error === words.invalid,
      result
    )
  }
  check('unsupported choices never open a dialog', (await dialogCount()) === before)
  await quiet()
  await click('.ag-tool-intro p')
  await answer('cancel')
  const piggyback = await api('setEnvironment', 'proxy', true)
  check(
    'script call within 2 s of an unrelated real input: still needs the native dialog (Cancel → declined)',
    piggyback?.result?.outcome === 'declined' && (await dialogCount()) === before + 1,
    piggyback?.result?.outcome ?? piggyback
  )
  const second = await api('setEnvironment', 'proxy', true)
  check(
    'one input allows at most one dialog: the next call is refused',
    second?.error === words.gesture && (await dialogCount()) === before + 1,
    second
  )
  await click('.ag-tool-intro p')
  await pause(2300)
  const late = await api('setEnvironment', 'proxy', true)
  check('script call 2.3 s after a real input: refused', late?.error === words.gesture, late)
  await quiet()
  await focus(false)
  await click(SWITCH)
  await settle()
  n = await note()
  check(
    'real click while the window is not focused: refused, no dialog',
    n.alert === words.gesture &&
      (await dialogCount()) === before + 1 &&
      (await row('proxy')).switch.checked === 'false',
    n
  )
  await focus(true)
  check('nothing saved by any script action', (await saved(100)) === null)

  // 4. Real pointer and keyboard input with the native dialog: Cancel, Enter (default), Escape.
  stage = 'dialog answers'
  await probed()
  let count = await dialogCount()
  await answer('cancel')
  await click(SWITCH)
  await settle(count + 1)
  const shown = await lastDialog()
  check(
    'dialog: modal to the window, ' + lang + ' text, Cancel first, default and Escape answer',
    shown?.parent === true &&
      typeof shown.title === 'string' &&
      shown.title.startsWith('AG') &&
      shown.type === 'question' &&
      shown.message === words.dialog.message &&
      shown.detail === words.dialog.detail &&
      same(shown.buttons, words.dialog.buttons) &&
      shown.defaultId === 0 &&
      shown.cancelId === 0 &&
      shown.noLink === true,
    shown && { ...shown, at: undefined }
  )
  const clicks = await probed()
  check(
    'real click arrives trusted on the switch',
    clicks.some(e => e.type === 'click' && e.target === 'switch' && e.trusted),
    clicks
  )
  n = await note()
  check(
    'Cancel: "' + words.declined + '", still off, nothing saved',
    n.status === words.declined &&
      (await row('proxy')).switch.checked === 'false' &&
      (await saved(100)) === null,
    n
  )
  // env-focus14: the switch a person clicked still has focus after Cancel.
  let where = await focused()
  check('focus: after Cancel with the mouse the switch keeps focus', where.onSwitch, where)
  await click('.ag-tools [data-ag-tab=environment]')
  const tabs = await tabTo(SWITCH)
  const ring = await view(() => {
    const el = document.activeElement
    const s = getComputedStyle(el)
    return {
      visible: el.matches(':focus-visible'),
      outline: s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0,
      width: parseFloat(s.outlineWidth),
      colour: s.outlineColor,
      shadow: s.boxShadow !== 'none'
    }
  })
  check(
    'keyboard: the switch is reached with Tab (' + tabs + ' presses) and shows a focus ring',
    tabs >= 0 && ring.visible && (ring.outline || ring.shadow),
    ring
  )
  // desktop/DESIGN.md: keyboard focus 2px.
  check('focus ring is 2 px', ring.outline && ring.width === 2, ring)
  await shot('focus-670-light', { theme: 'light' })
  await probed()
  count = await dialogCount()
  await hold(600)
  await answer('enter')
  await press('Space')
  // env-focus14: while the dialog is open the switch is busy yet keeps focus, and presses on it,
  // real or scripted, start nothing.
  await pause(250)
  const during = await focused()
  check(
    'focus: while the dialog is open the switch keeps focus, aria-disabled and not disabled',
    during.onSwitch && during.busy === 'true' && during.disabled === false,
    during
  )
  await press('Space')
  await view(css => document.querySelector(css)?.click(), SWITCH)
  await settle(count + 1)
  await pause(400)
  const busyPresses = { dialogs: (await dialogCount()) - count, ...(await note()) }
  check(
    'busy switch: another Space and a script click during the dialog start no request',
    busyPresses.dialogs === 1 && busyPresses.alert === null && busyPresses.status === words.declined,
    busyPresses
  )
  let answered = await lastDialog()
  n = await note()
  check(
    'Space on the focused switch opens the dialog; Enter there picks Cancel (the default)',
    answered?.plan === 'enter' &&
      answered.response === 0 &&
      n.status === words.declined &&
      (await row('proxy')).switch.checked === 'false',
    { plan: answered?.plan, response: answered?.response, n }
  )
  // The dialog was open for 600 ms, as a person reading it would keep it.
  const after = await view(css => {
    const el = document.activeElement
    return { onSwitch: !!el?.matches?.(css), element: el?.tagName ?? null }
  }, SWITCH)
  check('keyboard: focus is back on the switch after the dialog closes', after.onSwitch, after)
  if (!after.onSwitch) {
    report.observations.push({
      id: 'keyboard-focus-after-dialog',
      activeElement: after.element,
      note: 'The switch is disabled while the request is busy, so it loses focus while the dialog is open; afterwards a keyboard user starts again from the page.'
    })
    await tabTo(SWITCH)
  }
  count = await dialogCount()
  await answer('escape')
  await press('Enter', { char: true })
  await settle(count + 1)
  answered = await lastDialog()
  await hold(0)
  check(
    'Enter on the focused switch opens the dialog; Escape picks Cancel',
    answered?.plan === 'escape' && answered.response === 0 && (await row('proxy')).switch.checked === 'false',
    { plan: answered?.plan, response: answered?.response }
  )
  where = await focused()
  check('focus: after Escape the switch keeps focus', where.onSwitch, where)
  await shot('focus-after-dialog-670-light', { theme: 'light', focus: where })
  if (!where.onSwitch) await tabTo(SWITCH)
  const keys = await probed()
  check(
    'keyboard activation arrives trusted',
    keys.some(e => e.type === 'keydown' && e.trusted),
    keys.slice(-6)
  )
  check('Cancel, Enter and Escape: nothing saved', (await saved(100)) === null)
  const gate = await counts()
  check(
    'browser-process input events reached the hosted view',
    (gate.mouseDown ?? 0) > 0 && (gate.mouseUp ?? 0) > 0 && (gate.rawKeyDown ?? 0) + (gate.keyDown ?? 0) > 0,
    gate
  )

  // env-focus14: a refused request keeps focus on the switch. The window focus stand-in is off,
  // so the main process refuses before any dialog.
  count = await dialogCount()
  await focus(false)
  await press('Space')
  await settle()
  n = await note()
  where = await focused()
  await focus(true)
  check(
    'focus: after a refused request the switch keeps focus and the refusal is announced',
    where.onSwitch && n.alert === words.gesture && (await dialogCount()) === count,
    { where, n }
  )
  if (!where.onSwitch) await tabTo(SWITCH)
  // env-focus14: when the person moves on while the dialog is open, the answer does not pull
  // focus back, whether they went to another control in the view or to another Tools tab.
  await hold(900)
  count = await dialogCount()
  await answer('cancel')
  await press('Space')
  await pause(250)
  await click('.ag-environment [data-ag-environment="ssh-agent"] button.ag-tool-info')
  await settle(count + 1)
  await pause(300)
  where = await focused()
  check(
    'focus: moved to another control during the dialog, it stays there after Cancel',
    where.info && !where.onSwitch && (await note()).status === words.declined,
    where
  )
  await click('.ag-environment [data-ag-environment="ssh-agent"] button.ag-tool-info')
  await click('.ag-tools [data-ag-tab=environment]')
  must('switch reached again with Tab', (await tabTo(SWITCH)) >= 0)
  count = await dialogCount()
  await answer('cancel')
  await press('Space')
  await pause(250)
  await click('.ag-tools [data-ag-tab=skill]')
  const end = Date.now() + 12000
  while ((await dialogCount()) < count + 1 && Date.now() < end) {
    await frame()
    await pause(80)
  }
  await pause(600)
  where = await focused()
  check(
    'focus: switched to another Tools tab during the dialog, focus stays on that tab',
    where.tab === 'skill' && !where.environment && (await dialogCount()) === count + 1,
    where
  )
  await hold(0)
  await click('.ag-tools [data-ag-tab=environment]')
  await ready()
  r = await row('proxy')
  check(
    'after switching back: still off, nothing saved, no stale notice',
    r.switch.checked === 'false' &&
      (await saved(100)) === null &&
      same(await note(), { status: null, alert: null }),
    { r, n: await note() }
  )

  // 5. Allow: saved for this account only, applied at the next engine start; off needs no dialog.
  stage = 'allow and off'
  count = await dialogCount()
  await answer('accept')
  await click(SWITCH)
  await settle(count + 1)
  n = await note()
  r = await row('proxy')
  check(
    'Allow: "' + words.pendingOn + '", switch on, "' + words.savedPending + '"',
    r.state === 'pending-on' &&
      r.label === words.pendingOn &&
      r.switch.checked === 'true' &&
      n.status === words.savedPending,
    { r, n }
  )
  where = await focused()
  check('focus: after Allow the switch keeps focus', where.onSwitch, where)
  check('restart note shown', (await notes()).includes(words.pendingNote))
  check('saved for account A: {version 1, [proxy]}', same(await saved(100), A))
  check('the running Host is not restarted', (await hostCount()) === 1)
  const pending = await shot('pending-670-light', { theme: 'light' })
  layout('pending 670 light', pending)
  // desktop/DESIGN.md: a pending state is ink and bold, not colour alone.
  const pendingLabel = pending?.rows.find(x => x.id === 'proxy')?.label
  check(
    'pending label in ink and bold',
    Number(pendingLabel?.weight) >= 600 && pendingLabel?.fg === pending?.tokens['--ag-ink'],
    { label: pendingLabel, ink: pending?.tokens['--ag-ink'] }
  )
  if (matrix) {
    await theme('dark')
    await size(1250)
    layout('pending 1250 dark', await shot('pending-1250-dark', { theme: 'dark' }))
    await theme('light')
    await size(670)
  }
  count = await dialogCount()
  await click(SWITCH)
  await settle()
  n = await note()
  r = await row('proxy')
  check(
    'turn off: no dialog, "' + words.off + '", "' + words.saved + '", record removed',
    (await dialogCount()) === count &&
      r.state === 'off' &&
      r.switch.checked === 'false' &&
      n.status === words.saved &&
      (await saved(100)) === null,
    { r, n }
  )
  where = await focused()
  check('focus: after turning off (no dialog) the switch keeps focus', where.onSwitch, where)
  check('turn off: no restart note left', !(await notes()).includes(words.pendingNote))
  await answer('accept')
  await click(SWITCH)
  await settle(count + 1)
  check(
    'allowed again: pending, saved',
    (await row('proxy')).state === 'pending-on' && same(await saved(100), A)
  )
  await scan('after the first choices')

  // 6. Next engine start: the Host gets the proxy names; the page shows names, never values.
  stage = 'restart'
  await close()
  await launch()
  await surface()
  host = await lastHost()
  check(
    'Host after restart: credential-free proxy, own bypass plus loopback, certificate paths; refused and unrelated values absent',
    same(host?.decoys, hostProxy),
    host?.decoys
  )
  check(
    'Host after restart: no shell started to read the environment',
    (await app.evaluate(({ app }) => app.envLab.shells)) === 0
  )
  await size(670)
  await openEnvironment()
  r = await row('proxy')
  check(
    'after restart: "' + words.on + '", no restart note',
    r.state === 'on' &&
      r.label === words.on &&
      r.switch.checked === 'true' &&
      !(await notes()).includes(words.pendingNote),
    r
  )
  const engine2 = await facts()
  const proxyFact = engine2.find(f => f.label === words.proxyTitle)
  check(
    'Current engine: passed and refused names with reasons, no values',
    proxyFact?.text === engineProxy && proxyFact.trouble === 'true',
    proxyFact
  )
  refusedOnly('Current engine, light', await factParts())
  if (matrix) {
    await theme('dark')
    const onDark = await shot('on-670-dark', { theme: 'dark' })
    layout('on 670 dark', onDark)
    refusedOnly('Current engine, dark', await factParts())
    // env-focus14: the dark settings surface uses the lifted connection colour from the existing
    // settings rule (settings-polish), so the ready label keeps 4.5:1 without a second rule here.
    const onLabel = onDark?.rows.find(x => x.id === 'proxy')?.label
    check(
      'dark: the ready label keeps 4.5:1 on the settings surface with the lifted connection colour',
      onLabel?.tone === 'ready' &&
        onLabel.contrast >= 4.5 &&
        onDark.tokens['--ag-good-ink'] !== onDark.tokens['--ag-zone-connect'],
      { label: onLabel, tokens: onDark?.tokens, surface: onDark?.surface }
    )
    await theme('light')
    await size(1250)
    const on = await shot('on-1250-light', { theme: 'light' })
    layout('on 1250 light', on)
    const line = on?.facts.find(f => f.ddColours?.fg === on.tokens['--ag-crit-ink'])
    if (line)
      report.observations.push({
        id: 'engine-line-colour',
        colour: line.ddColours,
        note: 'When any proxy name is refused, the whole Current engine line, passed names included, takes the critical colour.'
      })
    await size(670)
  }
  count = await dialogCount()
  await click(SWITCH)
  await settle()
  n = await note()
  r = await row('proxy')
  check(
    'turn off while running: "' + words.pendingOff + '", no dialog, record removed',
    r.state === 'pending-off' &&
      r.label === words.pendingOff &&
      n.status === words.savedPending &&
      (await dialogCount()) === count &&
      (await saved(100)) === null,
    { r, n }
  )
  layout('pending-off 670 light', await shot('pending-off-670-light', { theme: 'light' }))
  await answer('accept')
  await click(SWITCH)
  await settle(count + 1)
  n = await note()
  r = await row('proxy')
  check(
    'turn back on while running: one dialog, "' + words.on + '", "' + words.saved + '"',
    r.state === 'on' && n.status === words.saved && same(await saved(100), A),
    { r, n }
  )
  check('the proxy trap saw no connection', trapped.length === 0, trapped)

  // 7. Another account on this device: A's consent does not apply to B.
  stage = 'second account'
  await closeSettings()
  await signOut()
  await signIn('b')
  host = await lastHost()
  check("account B: its Host gets none of A's integrations", same(host?.decoys, hostNone), host?.decoys)
  await openEnvironment()
  r = await row('proxy')
  check('account B: proxy off', r.state === 'off' && r.switch.checked === 'false', r)
  count = await dialogCount()
  await answer('cancel')
  await click(SWITCH)
  await settle(count + 1)
  check(
    'account B cancels: nothing saved for B, A unchanged',
    (await note()).status === words.declined && (await saved(200)) === null && same(await saved(100), A)
  )

  // 8. The launch option: locked rows, and no personal consent comes from it.
  stage = 'launch option'
  await close()
  await launch({ option: 'proxy,ssh-agent,login-shell-interactive' })
  await surface()
  host = await lastHost()
  check(
    'launch option for B: Host gets the proxy names; SSH_AUTH_SOCK never passed on Windows',
    same(host?.decoys, hostProxy),
    host?.decoys
  )
  check(
    'launch option: no login shell started on Windows',
    (await app.evaluate(({ app }) => app.envLab.shells)) === 0
  )
  await size(670)
  await openEnvironment()
  const launched = await status()
  // env-focus14 changes this expectation: Windows provides neither row, so their state is
  // 'platform' (was 'launch'). The option still names them (launch true).
  check(
    'status with the launch option (SSH agent and login shell: platform, was launch)',
    same(
      launched?.choices.map(c => [c.id, c.state, c.launch, c.offered]),
      [
        ['proxy', 'launch', true, true],
        ['ssh-agent', 'platform', true, false],
        ['login-shell', 'platform', true, false]
      ]
    ),
    launched?.choices
  )
  r = await row('proxy')
  check(
    'launch option: proxy locked on, "' + words.launch + '"',
    r.state === 'launch' && r.label === words.launch && same(r.switch, { checked: 'true', disabled: true }),
    r
  )
  const agentRow = await row('ssh-agent')
  const shellRow = await row('login-shell')
  check(
    'launch option: no switch for SSH agent or login shell on Windows',
    agentRow.switch === null && shellRow.switch === null
  )
  check('launch note names AG_DESKTOP_HOST_ENV', (await notes()).includes(words.launchNote))
  const engine3 = await facts()
  // env-focus14 changes this expectation: on Windows the agent line gives the platform as the
  // reason (was "the socket is missing or not yours") and is not marked as trouble.
  check(
    'Current engine with the launch option: agent not passed (not on Windows, was socket missing), shell skipped (macOS only), neither as trouble',
    engine3.some(
      f => f.label === words.agentTitle && f.text === words.agentWindows && f.trouble === 'false'
    ) &&
      engine3.some(
        f => f.label === words.shellTitle && f.text === t('已跳过：') + t('仅 macOS') && f.trouble === 'false'
      ),
    engine3
  )
  if (agentRow.label === words.launch || shellRow.label === words.launch)
    report.observations.push({
      id: 'windows-launch-label',
      rows: { 'ssh-agent': agentRow.label, 'login-shell': shellRow.label },
      note: 'With AG_DESKTOP_HOST_ENV naming ssh-agent or login-shell(-interactive) on Windows, those rows show the launch label in the ready tone while the Host gets no SSH_AUTH_SOCK and no shell runs (Current engine says so).'
    })
  // env-focus14: what the option names but Windows does not provide reads as unavailable, in
  // the muted tone, and its facts say the option changed nothing.
  check(
    'launch option on Windows: SSH agent and login shell read "' + words.windows + '" in the muted tone',
    [agentRow, shellRow].every(
      x => x.state === 'platform' && x.label === words.windows && x.tone === 'muted'
    ),
    { agentRow, shellRow }
  )
  const unsupportedFacts = []
  for (const id of ['ssh-agent', 'login-shell']) {
    await click('.ag-environment [data-ag-environment="' + id + '"] button.ag-tool-info')
    unsupportedFacts.push((await row(id))?.expanded ?? [])
  }
  await click('.ag-environment [data-ag-environment="login-shell"] button.ag-tool-info')
  check(
    'launch option on Windows: both rows say the option changed nothing here',
    unsupportedFacts.every(list => list.includes(words.launchUnsupported)),
    unsupportedFacts
  )
  // The info-button clicks above leave the pointer over a summary; move it off before the photo.
  await inputs([{ type: 'mouseMove', x: 2, y: 2 }])
  layout('launch 670 light', await shot('launch-670-light', { theme: 'light' }))
  if (matrix) {
    await theme('dark')
    await size(1250)
    layout('launch 1250 dark', await shot('launch-1250-dark', { theme: 'dark' }))
    await theme('light')
  }
  // env-focus14: the locked switch stays truly disabled: Tab never lands on it.
  await click('.ag-tools [data-ag-tab=environment]')
  const lockedTabs = await tabTo(SWITCH, 14)
  r = await row('proxy')
  check(
    'launch option: the locked switch stays disabled and Tab skips it',
    lockedTabs === -1 && same(r.switch, { checked: 'true', disabled: true }),
    { lockedTabs, r }
  )
  await click('.ag-tool-intro p')
  count = await dialogCount()
  const unchanged = await api('setEnvironment', 'proxy', true)
  check(
    'launch option: turning proxy on asks nothing and saves nothing',
    unchanged?.result?.outcome === 'unchanged' &&
      (await dialogCount()) === count &&
      (await saved(200)) === null,
    unchanged?.result?.outcome ?? unchanged
  )
  await scan('with the launch option')

  // 8b. env-focus14: a launch option naming only what Windows does not provide changes nothing.
  stage = 'unsupported launch option'
  await close()
  await launch({ option: 'ssh-agent,login-shell' })
  await surface()
  host = await lastHost()
  check(
    'unsupported launch option: the Host gets no proxy and no SSH_AUTH_SOCK, and no shell starts',
    same(host?.decoys, hostNone) &&
      host?.optIn === 'absent' &&
      (await app.evaluate(({ app }) => app.envLab.shells)) === 0,
    host?.decoys
  )
  await size(670)
  await openEnvironment()
  const unsupported = await status()
  check(
    'unsupported launch option: status proxy off, SSH agent and login shell unavailable',
    same(
      unsupported?.choices.map(c => [c.id, c.state, c.launch, c.offered]),
      [
        ['proxy', 'off', false, true],
        ['ssh-agent', 'platform', true, false],
        ['login-shell', 'platform', true, false]
      ]
    ),
    unsupported?.choices
  )
  r = await row('proxy')
  check(
    'unsupported launch option: proxy switch off and usable',
    r.state === 'off' && r.label === words.off && same(r.switch, { checked: 'false', disabled: false }),
    r
  )
  const only = [await row('ssh-agent'), await row('login-shell')]
  check(
    'unsupported launch option: both rows "' + words.windows + '", muted, without a switch',
    only.every(
      x => x.state === 'platform' && x.label === words.windows && x.tone === 'muted' && x.switch === null
    ),
    only
  )
  check(
    'unsupported launch option: no note says an integration was turned on',
    !(await notes()).includes(words.launchNote),
    await notes()
  )
  const engine4 = await facts()
  check(
    'unsupported launch option: Current engine says not passed (not on Windows) and skipped (macOS only), neither as trouble',
    engine4.some(
      f => f.label === words.agentTitle && f.text === words.agentWindows && f.trouble === 'false'
    ) &&
      engine4.some(
        f => f.label === words.shellTitle && f.text === t('已跳过：') + t('仅 macOS') && f.trouble === 'false'
      ),
    engine4
  )
  layout('unsupported launch 670 light', await shot('unsupported-launch-670-light', { theme: 'light' }))
  await scan('with an unsupported launch option')
  await close()
  await launch()
  await surface()
  host = await lastHost()
  check(
    "without the launch option again: B's Host gets nothing (no implicit consent)",
    same(host?.decoys, hostNone),
    host?.decoys
  )
  await openEnvironment()
  r = await row('proxy')
  check(
    'without the launch option again: B off, nothing saved',
    r.state === 'off' && (await saved(200)) === null,
    r
  )

  // 9. Back to account A: its choice survived restarts and the other account.
  stage = 'account A again'
  await closeSettings()
  await signOut()
  await signIn('a')
  host = await lastHost()
  check('account A again: Host gets the proxy names', same(host?.decoys, hostProxy), host?.decoys)
  await openEnvironment()
  r = await row('proxy')
  check('account A again: proxy on', r.state === 'on' && r.switch.checked === 'true', r)

  // 10. Text size (density) and display scale.
  if (matrix) {
    stage = 'density'
    for (const [px, width] of [
      [22, 670],
      [13, 670],
      [22, 1250]
    ]) {
      await size(width)
      await view(v => {
        for (const el of [document.documentElement, document.body])
          el.style.setProperty('--dsh-content-font-size', v + 'px')
      }, px)
      await pause(250)
      const m = await shot('text' + px + '-' + width + '-light', { theme: 'light', text: px })
      layout('text ' + px + ' px at ' + width, m)
      check(
        'text ' + px + ' px reaches the AG rows',
        m?.rows.every(x => x.title.px === px),
        m?.rows.map(x => x.title.px)
      )
    }
    await view(() => {
      for (const el of [document.documentElement, document.body])
        el.style.removeProperty('--dsh-content-font-size')
    })
    await close()
    await launch({ scale: 1.5 })
    await surface()
    await size(670)
    await openEnvironment()
    layout('display scale 150% at 670', await shot('scale150-670-light', { theme: 'light', scale: 1.5 }))
  }
  await scan('end of run')
  check('no model request was made', modelCalls === 0, modelCalls)
  check('the proxy trap saw no connection in the whole run', trapped.length === 0, trapped)
} catch (error) {
  failures++
  report.error = { stage, message: String(error.message).slice(0, 600) }
  console.log('Failure at', stage, error.stack?.split('\n').slice(0, 6).join('\n'))
  if (app) await shot('failure-' + stage.replaceAll(' ', '-')).catch(() => {})
} finally {
  try {
    await close()
  } finally {
    sampling = false
    site.close()
    site.closeAllConnections()
    trap.close()
    await sampler
  }
}
// Totals across launches. Dialog texts are kept: they carry names only (scanned above).
report.dialogs = harvested.dialogs.map(({ at: _at, ...d }) => d)
report.spawns = harvested.spawns.map(({ at: _at, names, ...s }) => ({ ...s, names: names.length }))
report.offline = {
  blocked: harvested.blocked,
  externalOpens: harvested.opened,
  outboundTcpSamples: [...new Set(outbound)],
  trapConnections: trapped,
  modelCalls,
  requests: [...new Set(requests)]
}
report.trays = harvested.trays
// env-focus14: quit boxes the lab answered with Quit while closing AG between steps (loaded machine).
report.quitBoxesAccepted = consoleLines.filter(line => line.includes('[env-lab] quit box accepted')).length
report.errors = harvested.errors
check(
  'no remote request attempted, no external open, no outbound TCP sampled',
  !harvested.blocked.length && !harvested.opened.length && !outbound.length,
  report.offline
)
check('no tray icon created', harvested.trays === 0, harvested.trays)
report.failures = failures
report.finished = new Date().toISOString()
const text = JSON.stringify(report, null, 2)
const reportLeaks = leaks(text, 'report')
if (reportLeaks.length) {
  failures++
  console.log('FAIL the report would carry a decoy value', reportLeaks)
}
await writeFile(
  join(output, lang + '-environment.json'),
  reportLeaks.length
    ? JSON.stringify({ error: 'withheld: decoy value in report', reportLeaks }) + '\n'
    : text + '\n'
)
// Remove the synthetic profile: only the folder this run created.
if (
  !failures &&
  !process.exitCode &&
  dirname(home) === temp &&
  basename(home).startsWith('ag-env-') &&
  (await realpath(home)) === home
)
  await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
console.log(
  failures
    ? 'environment-ui ' + lang + ': ' + failures + ' failed of ' + report.checks.length
    : 'environment-ui ' + lang + ': ' + report.checks.length + ' checks passed'
)
if (failures) process.exitCode = 1
