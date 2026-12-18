// This entry exists only in the separately packaged employee ASAR. No
// runtime flag, web login, import of personal grants or review origin.
import { configureUpdates, updateExitIntent } from '../updates/service.mjs'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Tray,
  net,
  powerMonitor,
  safeStorage,
  session
} from 'electron'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { desktopIdentity } from '../../branding.ts'
import { frame, caption, paper } from '../../chrome.ts'
import { language, onLanguageChange, tr } from '../../i18n.ts'
import { acceptsAction, acceptsInput } from '../../managed-desktop.ts'
import { initialiseLanguage, chooseLanguage } from '../language.ts'
import { NativeView } from '../native-view.ts'
import { LocalStore } from '../storage.ts'
import { workspace } from '../files.ts'
import { cancelContentDecision, focusDecision, showDecision } from '../decision-window.ts'
import { closePreference } from '../close-preference.ts'
import { ShellTray } from '../tray.ts'
import { QuitDecision } from '../lifecycle.ts'
import { createManagedClient, fileProtectedStore } from './index.ts'
import { ManagedDesktop } from './desktop.ts'
import { EmployeeBench } from './bench.ts'

const identity = desktopIdentity(false, true)
const here = dirname(fileURLToPath(import.meta.url))
const page = join(here, '..', 'ui', 'index.html')
const origin = 'https://api.getag.org'
const mac = process.platform === 'darwin'
const os = mac ? 'macos' : 'windows'
let reveal = () => {}
async function start() {
  if (!app.isPackaged || (!mac && process.platform !== 'win32')) throw Error('Unsupported')
  configureUpdates({ app, base: here, edition: 'managed' })
  const home = app.getPath('userData')
  initialiseLanguage(home, app.getLocale())
  const root = join(home, 'managed')
  const runtimeRoot = join(process.resourcesPath, 'runtime')
  const runtime = {
    node: join(runtimeRoot, mac ? 'node' : 'node.exe'),
    worker: join(runtimeRoot, 'worker.mjs'),
    scratch: app.getPath('temp')
  }
  const store = new LocalStore(root, origin, safeStorage)
  const icon = () => join(here, nativeTheme.shouldUseDarkColors ? 'ag-dark.png' : 'ag.png')
  const partition = session.fromPartition('ag-employee-shell', { cache: false })
  partition.setPermissionRequestHandler((_wc, _perm, done) => done(false))
  partition.setPermissionCheckHandler(() => false)
  partition.on('will-download', e => e.preventDefault())
  const win = new BrowserWindow({
    show: false,
    title: identity.display,
    icon: icon(),
    width: 1250,
    height: 820,
    minWidth: 670,
    minHeight: 540,
    ...frame(process.platform, nativeTheme.shouldUseDarkColors),
    backgroundColor: paper(nativeTheme.shouldUseDarkColors),
    webPreferences: {
      session: partition,
      preload: join(here, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      spellcheck: false,
      navigateOnDragDrop: false
    }
  })
  const wc = win.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', e => e.preventDefault())
  wc.on('will-frame-navigate', e => e.preventDefault())
  wc.on('will-attach-webview', e => e.preventDefault())
  wc.on('page-title-updated', e => e.preventDefault())
  const native = new NativeView(win, here)
  let closing = false,
    finished = false,
    ending = false,
    sleeping = false,
    locked = false
  const live = () => !closing && !win.isDestroyed() && !wc.isDestroyed()
  reveal = () => {
    if (!live() || focusDecision(win)) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  const tray = new ShellTray({
    platform: process.platform,
    art: () => ({
      icon: join(
        process.resourcesPath,
        nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? 'ag-dark.ico' : 'ag.ico'
      ),
      fallback: icon()
    }),
    load: path => nativeImage.createFromPath(path),
    empty: () => nativeImage.createEmpty(),
    create: image => new Tray(image),
    tooltip: () => tr('AG_> 正在后台运行'),
    menu: () =>
      Menu.buildFromTemplate([
        { label: tr('打开 AG_>'), click: () => reveal() },
        { type: 'separator' },
        { label: tr('退出 AG_>'), click: () => app.quit() }
      ]),
    activate: () => reveal(),
    defer: step => setImmediate(step)
  })
  win.on('show', () => tray.hide())
  const appearance = () => {
    if (!live()) return
    tray.sync()
    const dark = nativeTheme.shouldUseDarkColors
    win.setBackgroundColor(paper(dark))
    if (!mac) {
      win.setTitleBarOverlay(caption(dark))
      win.setIcon(icon())
    } else app.dock?.setIcon(icon())
    wc.send('ag:appearance', dark)
  }
  wc.on('dom-ready', appearance)
  nativeTheme.on('updated', appearance)
  const preferenceOnClose = closePreference(app.getPath('userData'), process.platform)
  native.windowPreference = preferenceOnClose
  const decision = new QuitDecision({
    preference: preferenceOnClose,
    platform: process.platform,
    inspect: () => native.inspectQuit(),
    show: (box, signal) => showDecision(win, here, box, signal),
    focus: () => {
      if (!focusDecision(win)) reveal()
    }
  })
  const desktop: ManagedDesktop = new ManagedDesktop({
    store,
    language,
    create: hooks =>
      createManagedClient({
        ...hooks,
        origin,
        store: fileProtectedStore(safeStorage, join(root, 'installation.bin')),
        clock: {
          now: Date.now,
          monotonic: () => performance.now(),
          setTimer(ms, fn) {
            const id = setTimeout(fn, ms)
            return () => clearTimeout(id)
          }
        }
      }),
    installation: { os, hostname: '', alias: mac ? 'AG Mac' : 'AG Windows', appVersion: app.getVersion() },
    publish: view => {
      if (live()) wc.send('employee:update', view)
    },
    async choose(previous) {
      const result = await dialog.showOpenDialog(win, {
        title: tr('选择工作区'),
        properties: ['openDirectory', 'createDirectory']
      })
      if (!live() || result.canceled) return
      const path = await workspace(result.filePaths[0])
      return decision.chooseFolder(path, previous, workspace)
    },
    hide: () => {
      if (live()) native.hide()
    },
    close: () => native.close(),
    show: (route, binding, path, model, exited) =>
      native.show(
        new EmployeeBench(route, binding, store, runtime, path, model, exited, () => {
          if (!route.signal.aborted) void desktop.afterUsage()
        })
      )
  })
  const handle = (name: string, count: number, run: (...args: unknown[]) => unknown) => {
    ipcMain.handle(name, async (e, ...args: unknown[]) => {
      if (
        !live() ||
        args.length !== count ||
        wc !== e.sender ||
        !e.senderFrame ||
        e.senderFrame !== wc.mainFrame ||
        e.senderFrame.url !== pathToFileURL(page).href
      )
        throw Error('Denied')
      try {
        return await run(...args)
      } catch {
        throw Error('Unavailable')
      }
    })
  }
  native.windowAction = action => {
    if (!live() || locked || sleeping) throw Error('Unavailable')
    return desktop.action(desktop.snapshot().generation, action)
  }
  handle('employee:read', 0, () => desktop.snapshot())
  handle('employee:close-preference', 1, value => preferenceOnClose(value))
  handle('employee:language', 1, code => {
    if (code !== undefined && code !== 'zh' && code !== 'en') throw Error('Denied')
    if (code !== undefined) chooseLanguage(code)
    return language()
  })
  handle('employee:input', 3, (generation, op, value) => {
    if (locked || sleeping || !acceptsInput(generation, op, value)) throw Error('Denied')
    return desktop.secret(generation as number, op, value as string)
  })
  handle('employee:action', 3, (generation, op, model) => {
    if (locked || sleeping || !acceptsAction(generation, op, model)) throw Error('Denied')
    return desktop.action(generation as number, op, model as string | undefined)
  })
  const menu = () =>
    Menu.setApplicationMenu(
      mac
        ? Menu.buildFromTemplate([
            {
              role: 'appMenu',
              label: identity.display,
              submenu: [
                { role: 'about', label: tr('关于 AG_>') },
                native.menu()?.settingsMenuItem(tr('设置…'), true, reveal) ?? {
                  label: tr('设置…'),
                  enabled: false
                },
                { role: 'hide' },
                { role: 'quit', label: tr('退出 AG_>') }
              ]
            },
            { role: 'editMenu' },
            { role: 'windowMenu' }
          ])
        : null
    )
  native.onMenu = menu
  menu()
  const off = onLanguageChange(() => {
    if (live()) {
      menu()
      tray.relabel()
      wc.send('ag:language', language())
    }
  })
  // Offline is only a negative signal. Returning online always needs fresh
  // proof and a policy heartbeat before the workspace can be offered again.
  let offline = !net.isOnline()
  const wake = () => {
    if (sleeping || locked || offline || closing) return
    desktop.resume()
  }
  const screenLock = () => {
    locked = true
    cancelContentDecision(win)
    desktop.suspend(true)
  }
  powerMonitor.on('suspend', () => {
    sleeping = true
    cancelContentDecision(win)
    desktop.suspend()
  })
  powerMonitor.on('resume', () => {
    sleeping = false
    wake()
  })
  powerMonitor.on('lock-screen', screenLock)
  powerMonitor.on('unlock-screen', () => {
    locked = false
    wake()
  })
  if (offline) desktop.suspend()
  let clock = Date.now() - performance.now()
  const monitor = setInterval(() => {
    const next = !net.isOnline()
    const sample = Date.now() - performance.now()
    const jump = Math.abs(sample - clock) > 5000
    clock = sample
    if (next === offline && !jump) return
    offline = next
    if (offline) desktop.suspend()
    else wake()
  }, 1000)
  const finish = (orderly = true) => {
    if (closing) return
    updateExitIntent({ orderly, sessionEnding: ending, shutdownFailed: native.shutdownFailed })
    closing = true
    decision.dispose()
    clearInterval(monitor)
    tray.dispose()
    off()
    if (!win.isDestroyed()) win.hide()
    const finishQuit = (clean: boolean) => {
      finished = true
      if (!clean || native.shutdownFailed) return app.exit(1)
      if (!win.isDestroyed()) win.destroy()
      app.quit()
    }
    void desktop.dispose().then(
      () => finishQuit(true),
      () => finishQuit(false)
    )
  }
  app.on('before-quit', event => {
    if (finished) return
    event.preventDefault()
    if (ending) return finish()
    cancelContentDecision(win)
    if (!closing)
      void decision.quit().then(yes => {
        if (yes) finish()
      })
  })
  win.on('close', event => {
    event.preventDefault()
    if (closing) return
    if (ending) return finish()
    cancelContentDecision(win)
    void decision.close().then(choice => {
      if (!live()) return
      if (choice === 'quit') return finish()
      if (choice !== 'background') return
      if (!tray.show()) return win.minimize()
      if (!win.isFullScreen()) return win.hide()
      win.once('leave-full-screen', () => {
        if (live()) win.hide()
      })
      win.setFullScreen(false)
    })
  })
  win.on('session-end', () => {
    ending = true
    finish()
  })
  if (mac)
    powerMonitor.on('shutdown', () => {
      ending = true
    })
  wc.on('render-process-gone', () => finish(false))
  win.once('ready-to-show', reveal)
  await win.loadFile(page)
  if (live()) await desktop.start()
  if (locked) screenLock()
}
app.setName(identity.internal)
if (!mac) app.setAppUserModelId(identity.id)
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => reveal())
  app.on('activate', () => reveal())
  void app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox(identity.display, tr('无法打开客户端，请检查安装文件和系统账户。'))
      app.quit()
    })
}
