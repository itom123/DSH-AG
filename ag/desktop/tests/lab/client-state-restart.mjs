// Restart and account isolation of DSH's own drafts and layout (audit F2),
// through the production entry, the shipped harness preload and the real DSH
// page. Nothing in this file reimplements the preload or the main process.
// Synthetic grants, a loopback AG service and a temporary profile only. The
// window stays hidden; dialogs, browser hand-off and the OS vault are stubs.
//
// Windows, this checkout:  node tests/lab/client-state-restart.mjs
// Windows, staged release: AG_SHIPPED=<app>\resources\runtime node tests/lab/client-state-restart.mjs --asar
// Mac, staged release:     AG_QA_ELECTRON=".../AG Capture.app/Contents/MacOS/Electron" AG_SHIPPED=<runtime>
//                          AG_MAC_NODE=<runtime>/node node tests/lab/client-state-restart.mjs --asar
import assert from 'node:assert/strict'
import { closeElectron, mainProcess, watchElectron } from './owned-process.mjs'
import journal from './host-journal.cjs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { listenLocal } from '../../src/main/loopback.ts'
import { checksum } from '../../src/main/files.ts'
import { grant } from '../fixture.ts'

// HOLD before any launch, including the first profile seed. The parent
// journal dies with main. Neither a file from the Host's exit handler nor
// a disconnect alone can attest its OS exit. There is no independent
// creation-time observer on either platform yet. No environment override.
function requireCrashObserver() {
  throw Error('HOLD: independent Host disconnect and exit observation required')
}
requireCrashObserver()
const { default: playwright } = await import('./owned-playwright.cjs')
const root = resolve(import.meta.dirname, '../..')
const mac = process.platform === 'darwin'
const packaged = process.argv.includes('--asar')
const executablePath = mac
  ? process.env.AG_QA_ELECTRON
  : join(root, 'node_modules/electron/dist/electron.exe')
if (mac) {
  // Never start a foreground app unattended: check the background-only QA bundle first.
  assert.ok(executablePath?.endsWith('/AG Capture.app/Contents/MacOS/Electron'))
  const info = join(dirname(executablePath), '..', 'Info.plist')
  for (const key of ['LSUIElement', 'LSBackgroundOnly'])
    assert.equal(
      execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', info], { encoding: 'utf8' }).trim(),
      'true'
    )
  assert.ok(process.env.AG_SHIPPED && process.env.AG_MAC_NODE, 'Mac runs use the staged runtime')
}
const resources = packaged ? dirname(process.env.AG_SHIPPED ?? '') : null
if (packaged) {
  assert.equal(basename(resources).toLowerCase(), 'resources')
  assert.equal(await realpath(resources), resources)
}
const entry = pathToFileURL(
  join(packaged ? join(resources, 'app.asar') : join(root, 'dist'), 'main', 'index.mjs')
)
const temp = await realpath(tmpdir())
const home = await mkdtemp(join(temp, 'ag-restart-'))
const data = join(home, 'profile')
const folder = join(home, 'Documents E')
const output = join(root, '.tmp-native')
for (const dir of [data, folder, output]) await mkdir(dir, { recursive: true })
await writeFile(join(data, 'ag-language'), 'zh')
await writeFile(join(folder, 'counts.csv'), 'label,count\norchid,17\n')

// Two synthetic accounts. Only the AG authorization and catalog are fixtures.
const accounts = { a: grant(100, 7), b: grant(200, 8) }
let signing = accounts.a
const requests = []
const server = createServer(async (req, res) => {
  requests.push(req.url)
  res.setHeader('Content-Type', 'application/json')
  if (req.url === '/api/v1/desktop/capabilities') return res.end('{"version":1,"pkce":"S256"}')
  if (req.url === '/api/v1/desktop/token') return res.end(JSON.stringify(signing))
  if (req.url === '/api/v1/desktop/revoke') return res.end('{}')
  const known = Object.values(accounts).some(a => req.headers.authorization === 'Bearer ' + a.access_token)
  if (!known) return res.writeHead(401).end('{}')
  if (req.url === '/v1/models') return res.end('{"data":[{"id":"claude-contract"},{"id":"gpt-contract"}]}')
  if (req.url === '/v1/usage')
    return res.end('{"mode":"unrestricted","remaining":8,"balance":8,"usage":{"total":{"requests":0}}}')
  // The one message this test sends is accepted by the local Host. Its model
  // request stops at the transport trap in main.cjs, so no model is called.
  res.writeHead(400).end('{}')
})
const site = 'http://127.0.0.1:' + (await listenLocal(server))

const file = join(home, 'main.cjs')
await writeFile(
  file,
  `
const {app,BrowserWindow,dialog,shell,safeStorage}=require('electron')
require(${JSON.stringify(join(import.meta.dirname, 'host-journal.cjs'))}).observeHosts(${JSON.stringify(entry.href)})
// Run the exact entry from disk. No inspector switch or test-only preload is
// added to the artifact; only OS-facing calls are replaced below.
if(${packaged}){
  Object.defineProperty(process,'resourcesPath',{value:${JSON.stringify(resources)}})
  Object.defineProperty(app,'isPackaged',{get:()=>true})
}
if(process.platform==='darwin'){
  app.setActivationPolicy('prohibited')
  app.dock?.hide()
  BrowserWindow.prototype.showInactive=function(){}
  app.on('browser-window-created',(_,win)=>win.on('show',()=>{win.hide();app.exit(97)}))
}
// A key derived from this temporary profile replaces the OS vault on both
// platforms: no keychain or credential store is read or written.
{
  const crypto=require('node:crypto'), key=crypto.createHash('sha256').update(${JSON.stringify(home)}).digest()
  safeStorage.isAsyncEncryptionAvailable=async()=>true
  safeStorage.encryptStringAsync=async s=>{
    const iv=crypto.randomBytes(12), box=crypto.createCipheriv('aes-256-gcm',key,iv)
    return Buffer.concat([iv,box.update(s,'utf8'),box.final(),box.getAuthTag()])
  }
  safeStorage.decryptStringAsync=async b=>{
    const box=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12))
    box.setAuthTag(b.subarray(-16))
    return {result:Buffer.concat([box.update(b.subarray(12,-16)),box.final()]).toString('utf8'),shouldReEncrypt:false}
  }
}
app.setPath('home',${JSON.stringify(home)})
app.setPath('userData',${JSON.stringify(data)})
app.setPath('sessionData',${JSON.stringify(data)})
app.setPath('temp',${JSON.stringify(home)})
app.setPath('downloads',${JSON.stringify(folder)})
app.on('browser-window-created',(_event,win)=>{
  win.setFocusable(false)
  win.setIgnoreMouseEvents(true)
  win.setSkipTaskbar(true)
  win.setOpacity(0)
})
BrowserWindow.prototype.show=function(){}
BrowserWindow.prototype.focus=function(){}
app.testDialogs=[]
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(folder)}]})
dialog.showErrorBox=()=>{app.testDialogs.push('error')}
// Every confirmation is declined: this test never runs a graph, opens a link or generates.
dialog.showMessageBox=async(...args)=>{app.testDialogs.push('message');return {response:0}}
// Keep the production entry's transport on loopback. No external traffic.
const site='https://api.getag.org', local=new URL(${JSON.stringify(site)})
const send=globalThis.fetch
globalThis.fetch=async(address,options)=>{
  const dst=new URL(address)
  if(dst.username||dst.password)throw Error('Unexpected credentials in URL')
  if(dst.origin===site){
    if(!['/api/v1/desktop/capabilities','/api/v1/desktop/token','/api/v1/desktop/revoke','/v1/models','/v1/usage'].includes(dst.pathname))throw Error('Unexpected remote request')
    return send(new URL(dst.pathname,local),{...options,redirect:'error'})
  }
  if(dst.hostname!=='127.0.0.1'||dst.protocol!=='http:')throw Error('Unexpected destination')
  return send(dst,{...options,redirect:'error'})
}
shell.openExternal=async address=>{
  const link=new URL(address)
  const redirect=new URL(link.searchParams.get('redirect_uri'))
  if(link.origin!==site||redirect.hostname!=='127.0.0.1'||redirect.pathname!=='/ag/callback')throw Error('Unsafe fixture')
  redirect.searchParams.set('state',link.searchParams.get('state'))
  redirect.searchParams.set('code','a'.repeat(43))
  if((await fetch(redirect)).status!==200)throw Error('Callback')
}
import(${JSON.stringify(entry.href)})
`
)
const env = { HOME: home, USERPROFILE: home, TEMP: home, TMP: home, APPDATA: home, LOCALAPPDATA: home }
if (mac)
  Object.assign(env, {
    CFFIXED_USER_HOME: home,
    TMPDIR: home + '/',
    LANG: 'en_US.UTF-8',
    AG_MAC_NODE: process.env.AG_MAC_NODE
  })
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
const options = {
  env,
  executablePath,
  args: [
    '--user-data-dir=' + data,
    '--disable-background-networking',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    ...(mac
      ? ['--noerrdialogs', '--use-mock-keychain', '--disable-breakpad', '--disable-crash-reporter']
      : []),
    file
  ],
  timeout: 30000
}

let app, tab, proof
let launchCount = 0
let confirmed = false
const pause = ms => new Promise(done => setTimeout(done, ms))
const shell = zh => tab.getByRole('button', { name: zh, exact: true }).first()
// Evaluate a function in the native page's main world, as DSH's own code runs.
const page = (fn, arg) =>
  app.evaluate(
    async ({ BrowserWindow }, { source, arg }) => {
      const view = BrowserWindow.getAllWindows()[0]?.contentView.children[0]
      const wc = view?.webContents
      if (!wc || wc.isDestroyed() || wc.isLoadingMainFrame() || !wc.getURL().startsWith('http://127.0.0.1:'))
        return undefined
      return wc.executeJavaScript('(' + source + ')(' + JSON.stringify(arg) + ')')
    },
    { source: String(fn), arg }
  )
async function until(fn, arg, label, ms = 90000, every = 250) {
  const start = Date.now()
  for (;;) {
    const value = await page(fn, arg).catch(() => undefined)
    if (value) return value
    if (Date.now() - start > ms) throw Error('Timed out: ' + label)
    await pause(every)
  }
}
// The DSH keys the harness mirrors (see src/main/client-state.ts), read as the page holds them.
const allowlisted = () => {
  const out = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (
      /^dsh\.(conversation\.|composer-draft-attachments-unloaded\.|layout\.widths$|sidebar-right\.v1\.)/.test(
        key
      )
    )
      out[key] = localStorage.getItem(key)
  }
  return out
}
async function launch() {
  if (launchCount && !confirmed) throw Error('Previous shutdown unconfirmed')
  confirmed = false
  proof = journal.launch({
    root,
    data,
    file: join(home, 'hosts-' + ++launchCount),
    source: entry.href,
    shipped: packaged ? join(resources, 'runtime') : undefined,
    macNode: env.AG_MAC_NODE
  })
  app = await playwright._electron.launch({ ...options, env: { ...env, ...proof.env } })
  watchElectron(app, proof)
  await mainProcess(app)
  tab = await app.firstWindow()
  tab.setDefaultTimeout(30000)
  await tab.waitForSelector('.caption')
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setOpacity(0)
    win.setIgnoreMouseEvents(true)
    win.setSkipTaskbar(true)
    win.webContents.setBackgroundThrottling(false)
    if (process.platform !== 'darwin') win.showInactive()
    else if (win.isVisible() || win.isFocused() || win.getOpacity() !== 0)
      throw Error('Expected an invisible app')
  })
}
async function close() {
  if (!app) return
  const closing = app
  app = undefined
  proof.confirm(await closeElectron(closing))
  confirmed = true
}

// Preserve the 150 ms test boundary. Never substitute a normal close,
// self-written witness or guessed exit code for the missing crash evidence.
async function crash() {
  requireCrashObserver()
}

// Accounts are told apart by their synthetic key (7 for A, 8 for B).
const state = () => tab.evaluate(async () => (await window.ag.send({ type: 'state' })).account?.keyId ?? null)
async function signIn(account) {
  signing = account
  await shell('用 AG 账户登录').click()
  await tab.waitForFunction(async () => !!(await window.ag.send({ type: 'state' })).account)
  // A known folder opens the workbench directly; otherwise choose the fixture folder.
  for (const start = Date.now(); Date.now() - start < 20000; await pause(250)) {
    if (await page(() => true).catch(() => false)) return
    if (
      await shell('选择本地文件夹')
        .isVisible()
        .catch(() => false)
    ) {
      await shell('选择本地文件夹').click()
      return
    }
  }
  throw Error('Neither the folder choice nor the workbench appeared')
}
// The workbench opens by itself once an account and folder are known.
async function workbench() {
  await until(
    () => !!document.querySelector('[contenteditable="true"][role="textbox"]:not([inert] *)'),
    null,
    'DSH composer'
  )
  return until(() => window.dshDesktop?.protocolVersion === 1 && location.href, null, 'harness preload')
}
async function type(text) {
  await page(() => {
    document.querySelector('[contenteditable="true"][role="textbox"]:not([inert] *)').focus()
    return true
  })
  await app.evaluate(async ({ BrowserWindow }, text) => {
    await BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.insertText(text)
  }, text)
}
const composerText = () =>
  page(
    () => document.querySelector('[contenteditable="true"][role="textbox"]:not([inert] *)')?.innerText ?? ''
  )
async function signOut() {
  await tab.evaluate(async () => {
    await window.ag.send({ type: 'logout' })
  })
  await tab.waitForFunction(async () => {
    const s = await window.ag.send({ type: 'state' })
    return !s.account && !s.revoking && !s.offlineRevoke
  })
}
// The encrypted record for one owner, as LocalStore names it.
const store = join(data, 'local', checksum('https://api.getag.org'))
const record = owner => join(store, 'client-' + checksum(owner))
const exists = path =>
  readFile(path).then(
    () => true,
    () => false
  )
async function plaintext(needle) {
  const hits = []
  for (const name of await readdir(data, { recursive: true }).catch(() => [])) {
    const bytes = await readFile(join(data, name)).catch(() => null)
    if (bytes && (bytes.includes(needle) || bytes.includes(Buffer.from(needle, 'utf16le')))) hits.push(name)
  }
  return hits
}

const draftA = 'Restart draft A ' + 'orchid '.repeat(12).trim()
const draftB = 'Second account draft B'
// The composer notice for a draft that will not survive closing (src/native/composer.jsx).
const unsaved = '未能保存本机草稿，请在关闭窗口前自行保留文字。'
const sessionWith = text => {
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key.startsWith('dsh.conversation.') && localStorage.getItem(key).includes(text)) return key
  }
}
const chipIn = () =>
  document
    .querySelector(
      '[contenteditable="true"][role="textbox"]:not([inert] *) [data-composer-chip="reference"] [title]'
    )
    ?.getAttribute('title')
const input = events =>
  app.evaluate(async ({ BrowserWindow }, events) => {
    const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents
    for (const event of events) wc.sendInputEvent(event)
  }, events)
// The left edge of DSH's sidebar handle, which follows the saved width.
const handle = () => {
  const el = document.querySelector('[data-side="sidebar"]')
  const r = el?.getBoundingClientRect()
  return r && { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), left: Math.round(r.x) }
}
async function dragSidebar(by) {
  const { x, y } = await until(handle, null, 'sidebar handle')
  await input([
    { type: 'mouseMove', x, y },
    { type: 'mouseDown', x, y, button: 'left', clickCount: 1 }
  ])
  await input([{ type: 'mouseMove', x: x + by, y, button: 'left', modifiers: ['leftButtonDown'] }])
  await pause(150)
  await input([{ type: 'mouseUp', x: x + by, y, button: 'left', clickCount: 1 }])
}
const report = { platform: process.platform, packaged, electron: null, phases: [] }
try {
  // 1. Account A widens the sidebar, types a draft and picks a file with
  //    DSH's own @ menu.
  await launch()
  report.electron = await app.evaluate(() => process.versions.electron)
  await signIn(accounts.a)
  const origin = await workbench()
  await dragSidebar(60)
  const widths = await until(() => localStorage.getItem('dsh.layout.widths'), null, 'DSH stores the width')
  const edge = (await page(handle)).left
  await type(draftA + ' ')
  await type('@')
  const option = await until(
    () => {
      const el = document.querySelector('#dsh-slash-option-reference-0')
      if (!el || el.innerText.trim() !== 'counts.csv') return
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    },
    null,
    'DSH reference menu'
  )
  await input(
    ['mouseMove', 'mouseDown', 'mouseUp'].map(type => ({ ...option, type, button: 'left', clickCount: 1 }))
  )
  await until(chipIn, null, 'reference chip')
  await type(' and the totals')
  const key = await until(
    text => {
      for (let i = 0; i < localStorage.length; i++) {
        const name = localStorage.key(i)
        const value = name.startsWith('dsh.conversation.') && JSON.parse(localStorage.getItem(name))
        if (value?.draft?.references?.length && value.draft.text.includes(text)) return name
      }
    },
    'and the totals',
    'DSH stores the draft with its reference'
  )
  const before = await page(allowlisted)
  await pause(1500)
  assert.ok(
    !(await page(text => document.body.innerText.includes(text), unsaved)),
    'A kept draft raises no notice'
  )
  await close()
  assert.ok(await exists(record('100')), 'Record for account A')
  assert.deepEqual(await plaintext(draftA), [], 'No draft text in plaintext on disk')
  report.phases.push({ phase: 'A typed', keys: Object.keys(before).length })

  // 2. Restart: a new loopback port and partition, DSH's entries before boot,
  //    and DSH renders the same text and chip. Then the draft is sent.
  await launch()
  assert.equal(await state(), 7)
  const again = await workbench()
  assert.notEqual(new URL(again).port, new URL(origin).port, 'A new port, so a new origin')
  const after = await page(allowlisted)
  assert.equal(after[key], before[key], 'Draft restored byte for byte')
  assert.equal(after['dsh.layout.widths'], widths, 'Layout restored')
  assert.equal((await page(handle)).left, edge, 'DSH lays out the restored width')
  await until(text => document.body.innerText.includes(text), draftA, 'DSH shows the restored draft')
  assert.equal(await until(chipIn, null, 'restored chip'), 'counts.csv')
  assert.equal(requests.filter(url => url.endsWith('/token')).length, 1, 'No second authorization')
  report.phases.push({ phase: 'A restored', keys: Object.keys(after).length, chip: true })
  await input(['keyDown', 'char', 'keyUp'].map(type => ({ type, keyCode: type === 'char' ? '\r' : 'Enter' })))
  // DSH empties the composer only once the Host has accepted the message.
  await until(
    k => !JSON.parse(localStorage.getItem(k) ?? '{}').draft?.text,
    key,
    'Host accepted the message',
    20000,
    50
  )
  // Ending the process 150 ms later leaves no time for the 400 ms poll or
  // the 350 ms write debounce: only an immediate save keeps the sent text out.
  await pause(150)
  await crash()

  // 3. After the crash the sent text does not come back. A 100 KiB draft
  //    is kept without the old 64 KiB notice; one past 256 KiB is named.
  await launch()
  await workbench()
  await pause(1200)
  assert.equal(await page(sessionWith, draftA), undefined, 'Sent draft not restored')
  assert.ok(!(await composerText()).includes(draftA))
  await type('k'.repeat(100 * 1024))
  await pause(1500)
  assert.ok(!(await page(text => document.body.innerText.includes(text), unsaved)), 'No 64 KiB notice')
  await type('m'.repeat(170 * 1024))
  await until(text => document.body.innerText.includes(text), unsaved, 'Unsaved notice past 256 KiB')
  report.phases.push({ phase: 'A sent and crashed', restored: false, notice: true })

  // 4. Sign-out erases the record, layout included. Account B starts empty.
  await signOut()
  assert.ok(!(await exists(record('100'))), 'Sign-out erased account A')
  await signIn(accounts.b)
  await workbench()
  assert.equal(await state(), 8)
  const fresh = await page(allowlisted)
  assert.ok(!JSON.stringify(fresh).includes('orchid') && !JSON.stringify(fresh).includes('kkkk'))
  assert.equal(fresh['dsh.layout.widths'], undefined, "B does not inherit A's layout")
  await type(draftB)
  await until(sessionWith, draftB, 'DSH stores B')
  await close()
  report.phases.push({ phase: 'B isolated', keys: Object.keys(fresh).length })

  // 5. B restarts into B's draft only. Then A signs in again to nothing.
  await launch()
  assert.equal(await state(), 8)
  await workbench()
  await until(text => document.body.innerText.includes(text), draftB, 'B restored')
  await signOut()
  assert.ok(!(await exists(record('200'))) && !(await exists(record('100'))))
  await signIn(accounts.a)
  await workbench()
  const empty = await page(allowlisted)
  for (const text of ['orchid', 'kkkk', draftB]) assert.ok(!JSON.stringify(empty).includes(text), text)
  assert.equal(empty['dsh.layout.widths'], undefined, 'Sign-out erased the layout too')
  report.phases.push({ phase: 'A after sign-out', keys: Object.keys(empty).length })
  report.dialogs = await app.evaluate(({ app }) => app.testDialogs)
  report.requests = requests
  await close()
  report.ok = true
  console.log(JSON.stringify(report))
} catch (error) {
  report.ok = false
  report.error = String(error?.message ?? error).slice(0, 300)
  console.log(JSON.stringify(report))
  process.exitCode = 1
} finally {
  if (app)
    await close().catch(() => {
      confirmed = false
    })
  report.exitConfirmed = confirmed
  server.close()
  server.closeAllConnections()
  await writeFile(join(output, 'client-state-restart.json'), JSON.stringify(report, null, 2) + '\n')
  assert.equal(dirname(home), temp)
  assert.ok(basename(home).startsWith('ag-restart-') && (await realpath(home)) === home)
  if (confirmed) await rm(home, { force: true, recursive: true, maxRetries: 10, retryDelay: 200 })
}
