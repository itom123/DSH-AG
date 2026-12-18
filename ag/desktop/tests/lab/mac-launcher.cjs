// Runs only in the disposable, background-only QA copy constructed by
// test-mac-launcher. No such entry, environment flag or inspector is present
// in the customer app. Fail before importing the product on any isolation error.
const assert = require('node:assert/strict')
const { join, dirname } = require('node:path')
const { writeFileSync, realpathSync, mkdirSync } = require('node:fs')
const { app, BrowserWindow, dialog, shell, safeStorage } = require('electron')
const tmp = process.env.AG_LAUNCH_ROOT
const die = code => app.exit(code)
app.setActivationPolicy('prohibited')
app.dock?.hide()
if (app.dock) app.dock.setIcon = () => {} // Keep the hidden fixture off the desktop.
dialog.showErrorBox = () => die(71)
dialog.showMessageBox = async () => die(72)
shell.openExternal = async () => die(73)
safeStorage.encryptStringAsync = safeStorage.decryptStringAsync = async () => die(74)
function stop(code, error) {
  const frame = /probe\.cjs:(\d+)/.exec(error?.stack ?? '')?.[1] ?? '0'
  const kind = String(error?.code ?? error?.name ?? 'Unknown')
    .replace(/[^A-Za-z0-9_]/g, '')
    .slice(0, 32)
  process.stderr.write('AG_STAGE ' + kind + ' ' + frame + '\n')
  return die(code)
}
process.on('uncaughtException', e => stop(75, e))
process.on('unhandledRejection', e => stop(76, e))
assert.ok(app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64')
assert.equal(tmp, realpathSync(tmp))
assert.equal(process.env.HOME, join(tmp, 'home'))
assert.equal(dirname(process.execPath), join(tmp, 'AG Desktop.app', 'Contents', 'MacOS'))
assert.equal(__dirname, join(tmp, 'AG Desktop.app', 'Contents', 'Resources', 'app.asar'))
const data = join(tmp, 'session')
mkdirSync(data, { recursive: true, mode: 0o700 })
assert.equal(realpathSync(data), data)
app.setPath('userData', data)
app.setPath('sessionData', data)
app.setPath('temp', tmp)
app.on('session-created', s => {
  s.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_, answer) => answer({ cancel: true })
  )
  s.setPermissionRequestHandler((_view, _name, done) => done(false))
  s.setPermissionCheckHandler(() => false)
})
globalThis.fetch = async () => {
  throw new Error('Offline probe')
}
BrowserWindow.prototype.showInactive = BrowserWindow.prototype.focus = function () {}
let reached = false
BrowserWindow.prototype.show = function () {
  reached = true
}
const wait = ms => new Promise(r => setTimeout(r, ms))
app.on('browser-window-created', (_event, win) => {
  win.setIgnoreMouseEvents(true)
  win.setFocusable(false)
  win.setSkipTaskbar(true)
  win.setOpacity(0)
  win.on('show', () => {
    win.hide()
    die(77)
  })
  const view = win.webContents
  view.on('render-process-gone', () => die(78))
  view.once('did-finish-load', async () => {
    const seen=new Set()
    for (let i = 0; i < 70; i++) {
      await wait(160)
      const details = await view.executeJavaScript(
        'window.ag.language().then(lang => ({lang,loaded:document.readyState==="complete",signin:Array.from(document.querySelectorAll("button")).some(b=>b.innerText.includes(lang==="en"?"Sign in with AG":"用 AG 账户登录") && b.offsetWidth>0),isolated:typeof require==="undefined" && typeof process==="undefined"}))'
      )
      if (!details.signin || !reached || seen.has(details.lang)) continue
      assert.ok(['zh','en'].includes(details.lang))
      assert.ok(details.loaded && details.isolated && !win.isVisible())
      assert.equal(view.isDevToolsOpened(), false)
      assert.ok(view.getURL().includes('/app.asar/ui/index.html'))
      const image = await view.capturePage()
      const size = image.getSize()
      assert.ok(!image.isEmpty() && !win.isVisible() && size.width >= 600 && size.height >= 400)
      assert.ok(view.getOSProcessId() > 0 && view.getOSProcessId() !== process.pid)
      const prefs = view.getLastWebPreferences()
      assert.ok(prefs.contextIsolation && prefs.sandbox && !prefs.nodeIntegration && !prefs.devTools)
      writeFileSync(join(tmp, details.lang==='zh'?'signin.png':'signin-en.png'), image.toPNG(), { flag: 'wx' })
      seen.add(details.lang)
      if (seen.size===1) {
        await view.executeJavaScript('document.querySelector(".ag-language").click()')
        continue
      }
      writeFileSync(
        join(tmp, 'result.json'),
        JSON.stringify({
          ...details,
          languages:[...seen].sort(),
          ...size,
          hidden: true,
          showSuppressed: reached,
          renderer: true,
          sandbox: true,
          inspector: false,
          realUser: false
        }),
        { flag: 'wx' }
      )
      return app.exit(0)
    }
    die(79)
  })
})
setTimeout(() => die(80), 27000)
import('./main/index.mjs').catch(e => stop(81, e))
