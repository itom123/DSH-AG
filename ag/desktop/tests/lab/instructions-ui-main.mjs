// Electron main for instructions-ui.mjs, never started any other way. It
// renders the real Settings → Global instructions pane (src/native) with
// the real tool and instruction managers (runtime/ag-ui) and the real
// consent text (src/main/instruction-review.ts). The window is never shown
// or focused, the home is synthetic, and every native dialog is scripted.
// The handler below follows product.ts and native-view.ts for these
// operations: plan, consent dialog, save, commit.
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { spawn } from 'node:child_process'
import { lockScope } from './owned-process-lock.mjs'
import { readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const config = JSON.parse(process.env.AG_INSTRUCTIONS_UI)
const load = path => import(pathToFileURL(join(config.root, path)).href)
const english = config.language === 'en'
app.setPath('home', config.home)
app.setPath('userData', config.data)
app.setPath('sessionData', config.data)
app.setPath('temp', config.temp)
if (process.platform === 'darwin') {
  app.setActivationPolicy('prohibited')
  app.dock?.hide()
}
BrowserWindow.prototype.show = function () {}
BrowserWindow.prototype.showInactive = function () {}
BrowserWindow.prototype.focus = function () {}

const report = { language: config.language, steps: {}, dialogs: [], shown: [], errors: [] }
const helpers = lockScope()
let finished
function finish(error) {
  if (error) report.errors.push(String(error?.stack ?? error))
  clearTimeout(deadline)
  finished ??= (async () => {
    try {
      await helpers.finish()
      report.helpersClosed = true
    } catch {
      report.errors.push('Lock release unconfirmed')
    }
    try {
      await writeFile(config.report, JSON.stringify(report, null, 2), { flag: 'wx' })
    } catch {
      report.errors.push('Missing report')
    }
    app.exit(report.errors.length ? 1 : 0)
  })()
  return finished
}
process.on('uncaughtException', finish)
process.on('unhandledRejection', finish)
const deadline = setTimeout(() => finish('Watchdog: the smoke test did not finish'), 80000).unref()
const answers = []
dialog.showMessageBox = async (...args) => {
  const options = args.at(-1)
  report.dialogs.push(structuredClone(options))
  return { response: answers.shift() ?? options.cancelId ?? 0 }
}
dialog.showErrorBox = (title, text) => report.errors.push('dialog: ' + title + ' ' + text)
shell.showItemInFolder = path => report.shown.push(path)
shell.openExternal = async () => report.errors.push('external link')

const [{ setLanguage }, { instructionDialog }, { instructionManager, instructionOps }, { toolManager }] =
  await Promise.all(
    [
      'src/i18n.ts',
      'src/main/instruction-review.ts',
      'runtime/ag-ui/instructions.mjs',
      'runtime/ag-ui/tools.mjs'
    ].map(load)
  ).catch(async error => {
    await finish(error)
    return new Promise(() => {})
  })
setLanguage(config.language)
const env = { DSH_HOME: config.account, DSH_AGENTS_HOME: join(config.account, 'agents') }
// No skill reader and no DSH: nothing here can scan a real folder.
const ctx = {
  skills: { registerProvider: () => () => {}, register: () => () => {} },
  mcpManager: { list: () => [] },
  on: () => () => {}
}
let prefs = { links: [], roots: [], muted: [] }
const notes = instructionManager({ home: config.home, env, interval: 100 })
const tools = toolManager(ctx, prefs, () => english, notes)
let win,
  answered = 0
async function approve(rows) {
  const first = rows[0]
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    ...instructionDialog(first),
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  if (response === 2) shell.showItemInFolder(first.target)
  return response === 1
}
async function product(arg) {
  const known = []
  if (arg?.op === 'instructions') return (await tools.request({ op: 'instructions', known })).instructions
  if (!instructionOps.has(arg?.op) || typeof arg.id !== 'string') throw Error('invalid')
  const { next, review, error } = await tools.request({
    op: 'plan',
    change: { op: arg.op, id: arg.id },
    known
  })
  if (error || !next || (arg.op === 'enableInstruction' && !review?.length)) throw Error('invalid')
  if (Array.isArray(review) && !(await approve(review)))
    return (await tools.request({ op: 'instructions', known })).instructions
  prefs = next
  return (await tools.request({ op: 'commit', prefs, scope: 'instructions', known })).instructions
}
ipcMain.handle('ag:product', async (_event, arg) => {
  try {
    return { result: await product(arg) }
  } catch (e) {
    return { error: e.message }
  } finally {
    answered++
  }
})

const page = code => win.webContents.executeJavaScript(code, true)
async function until(check, what, ms = 10000) {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw Error('Timed out: ' + what)
    await new Promise(resolve => setTimeout(resolve, 40))
  }
}
const rows = () =>
  page(`[...document.querySelectorAll('[data-ag-item]')].map(li => ({
    name: li.dataset.agItem,
    set: li.closest('[data-ag-set]')?.dataset.agSet,
    state: li.dataset.agStatus,
    chip: li.querySelector('.ag-tool-title small')?.textContent ?? null,
    info: li.querySelector('.ag-tool-info')?.textContent ?? '',
    actions: [...li.querySelectorAll('[data-ag-action]')].map(b => [b.dataset.agAction, b.getAttribute('aria-label') ?? b.textContent])
  }))`)
const row = async name => (await rows()).find(r => r.name === name)
const notices = () =>
  page(
    `[...document.querySelectorAll('[data-ag-slot]')].map(p => ({ slot: p.dataset.agSlot, role: p.getAttribute('role'), text: p.textContent }))`
  )
const idle = () =>
  until(
    () => page(`document.querySelector('.ag-instructions')?.getAttribute('aria-busy') === 'false'`),
    'idle'
  )
// One user action: wait for its product call to finish and the pane to settle.
async function act(selector) {
  const before = answered
  const clicked = await page(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)})
    if (!button || button.disabled) return false
    button.click()
    return true
  })()`)
  if (!clicked) throw Error('No enabled control ' + selector)
  await until(() => answered > before, 'answer to ' + selector)
  await idle()
}
const press = (name, action) =>
  act(`[data-ag-item=${JSON.stringify(name)}] [data-ag-action=${JSON.stringify(action)}]`)
const refresh = () => act('[data-ag-refresh]')
const copy = slot =>
  readFile(join(config.account, ...(slot === 'dsh' ? [] : ['agents']), 'AGENTS.md'), 'utf8').catch(() => null)
// Offscreen rendering has no on-screen window. Give the settled page time to
// reach the compositor, then capture it (or use the latest painted frame).
let frame
async function capture(name) {
  try {
    await new Promise(resolve => setTimeout(resolve, 300))
    const image = await win.webContents.capturePage().catch(() => frame)
    if (!image || image.isEmpty()) throw Error('no frame')
    await writeFile(
      join(config.output, 'instructions-' + config.language + '-' + name + '.png'),
      image.toPNG()
    )
  } catch (e) {
    report.warnings = [...(report.warnings ?? []), 'screenshot ' + name + ': ' + e.message]
  }
}
// Windows: another program keeps the copy open without delete sharing.
async function lock(file) {
  if (process.platform !== 'win32') return null
  if (finished) throw Error('Instruction lab is closing')
  return helpers.lock(spawn, file, config.temp)
}

async function run() {
  const agents = '~/.agents/AGENTS.md',
    codex = '~/.codex/AGENTS.md',
    gemini = '~/.gemini/GEMINI.md'
  const source = join(config.home, '.agents', 'AGENTS.md')
  await until(async () => (await rows()).length === 3, 'sources listed')
  await idle()
  const s = report.steps
  s.initial = { rows: await rows(), notices: await notices() }
  await capture('initial')
  // Preview and Cancel: nothing is saved or copied.
  answers.push(0)
  await press(agents, 'enableInstruction')
  s.cancel = { row: await row(agents), copy: await copy('agents'), dialog: report.dialogs.length }
  // "Show source file" opens the folder and saves nothing either.
  answers.push(2)
  await press(agents, 'enableInstruction')
  s.show = {
    row: await row(agents),
    copy: await copy('agents'),
    shown: report.shown.at(-1),
    source: await realpath(source)
  }
  // Link.
  answers.push(1)
  await press(agents, 'enableInstruction')
  s.link = { row: await row(agents), copy: await copy('agents') }
  await capture('linked')
  // The source changes: the copy is dropped without user action.
  await writeFile(source, 'Changed rule ' + config.language)
  await until(async () => (await copy('agents')) === null, 'copy withdrawn after a source edit')
  await refresh()
  s.change = { row: await row(agents), copy: await copy('agents') }
  await capture('changed')
  answers.push(1)
  await press(agents, 'enableInstruction')
  s.review = { row: await row(agents), copy: await copy('agents'), dialog: report.dialogs.at(-1) }
  // Pause and resume.
  const asked = report.dialogs.length
  await press(agents, 'disableInstruction')
  s.pause = { row: await row(agents), copy: await copy('agents'), asked: report.dialogs.length - asked }
  answers.push(1)
  await press(agents, 'enableInstruction')
  s.resume = { row: await row(agents), copy: await copy('agents'), dialog: report.dialogs.at(-1) }
  // Unlink.
  await press(agents, 'unlinkInstruction')
  s.unlink = { row: await row(agents), copy: await copy('agents') }
  // Unregistered text holds requests and remains untouched.
  await writeFile(join(config.account, 'AGENTS.md'), 'Written by hand')
  await refresh()
  s.foreign = { notices: await notices(), copy: await copy('dsh') }
  await capture('foreign')
  await rm(join(config.account, 'AGENTS.md'))
  // A copy AG cannot remove is reported until a refresh removes it.
  answers.push(1)
  await press(codex, 'enableInstruction')
  const release = await lock(join(config.account, 'agents', 'AGENTS.md'))
  if (release) {
    try {
      await press(codex, 'disableInstruction')
      s.stale = { row: await row(codex), notices: await notices(), copy: await copy('agents') }
      await capture('stale')
    } finally {
      await release()
    }
    await refresh()
    s.retried = { notices: await notices(), copy: await copy('agents') }
  }
  s.final = { rows: await rows(), secret: await row(gemini) }
}

async function main() {
  win = new BrowserWindow({
    show: false,
    width: 920,
    height: 980,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: config.preload,
      contextIsolation: true,
      sandbox: true,
      offscreen: true,
      backgroundThrottling: false
    }
  })
  win.setIgnoreMouseEvents(true)
  win.webContents.setFrameRate(15)
  win.webContents.on('paint', (_event, _dirty, image) => (frame = image))
  win.webContents.on('console-message', (event, legacyLevel, legacyMessage) => {
    const level = event?.level ?? legacyLevel
    if (level === 'error' || level === 3) report.errors.push('console: ' + (event?.message ?? legacyMessage))
  })
  win.webContents.on('render-process-gone', () => report.errors.push('renderer gone'))
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  await win.loadFile(config.page, { query: { lang: config.language } })
  await run()
}
app.on('window-all-closed', () => {})
// An ESM main finishes evaluating before Electron reports ready, so this
// must not be awaited at the top level.
app
  .whenReady()
  .then(main)
  .finally(() => tools.dispose())
  .then(
    () => finish(),
    e => finish(e)
  )
