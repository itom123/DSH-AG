/** Local Electron carrier only; intentionally imports no historical AG runtime entry. */
import { app, BrowserWindow, ipcMain, Menu, session } from 'electron'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readiness, shellIdentity } from './index.mjs'
import { ownsReadinessRequest } from './sender.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const page = join(here, 'index.html')
const pageUrl = pathToFileURL(page).href
const flags = process.argv.filter(value => value.startsWith('--ag-'))
let edition = 'personal'
if (flags.length === 1 && flags[0] === '--ag-edition=managed') edition = 'managed'
else if (flags.length > 0 && !(flags.length === 1 && flags[0] === '--ag-edition=personal')) {
  throw new Error('Expected --ag-edition=personal or --ag-edition=managed')
}
const identity = shellIdentity(edition)
app.setName(identity.name)
// Dedicated diagnostic data: never select production AG, DSH or another edition's home.
app.setPath('userData', join(app.getPath('appData'), identity.directory))
app.setPath('sessionData', join(app.getPath('userData'), 'session'))
app.setAppUserModelId(identity.id)

async function main() {
  if (!app.requestSingleInstanceLock()) { app.quit(); return }
  await app.whenReady()
  Menu.setApplicationMenu(null)
  const local = session.fromPartition(identity.partition)
  local.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  local.setPermissionCheckHandler(() => false)
  local.on('will-download', event => event.preventDefault())
  const files = new Set(['index.html', 'page.js', 'style.css'].map(name => pathToFileURL(join(here, name)).href))
  local.webRequest.onBeforeRequest((details, respond) => respond({ cancel: !files.has(details.url) }))
  const window = new BrowserWindow({
    title: identity.name, width: 900, height: 720, minWidth: 580, minHeight: 440, show: false,
    webPreferences: {
      session: local, preload: join(here, 'preload.cjs'), sandbox: true,
      contextIsolation: true, nodeIntegration: false, webSecurity: true,
      webviewTag: false, devTools: false, spellcheck: false, navigateOnDragDrop: false
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-attach-webview']) {
    window.webContents.on(event, e => e.preventDefault())
  }
  const channel = 'ag-entry:readiness'
  ipcMain.handle(channel, (event, ...args) => {
    if (!ownsReadinessRequest(event, window, pageUrl, args.length)) throw new Error('Denied')
    return readiness(edition)
  })
  const reveal = () => {
    if (window.isDestroyed()) return
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  }
  app.on('second-instance', reveal)
  app.on('activate', reveal)
  window.once('closed', () => {
    ipcMain.removeHandler(channel)
    app.removeListener('second-instance', reveal)
    app.removeListener('activate', reveal)
    app.quit()
  })
  window.once('ready-to-show', reveal)
  try { await window.loadFile(page) }
  catch (error) { window.destroy(); throw error }
}

main().catch(() => {
  // No environment, account, path, or stack is exposed to renderer/log output.
  process.stderr.write('AG integration shell failed to open. Runtime remains held.\n')
  app.exit(1)
})
