import { configureUpdates, updateExitIntent } from './updates/service.mjs'
import { desktopIdentity, displayName } from '../branding.ts'
import { tr, language, onLanguageChange } from '../i18n.ts'
import { chooseLanguage, initialiseLanguage } from './language.ts'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  safeStorage,
  session,
  shell,
  Tray,
  type MenuItemConstructorOptions
} from 'electron'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { frame, caption, lights, paper, brandAppearance } from '../chrome.ts'
import { printable } from './print.ts'
import { LocalStore } from './storage.ts'
import { NativeView } from './native-view.ts'
import { workspace } from './files.ts'
import type { NativeMenu } from './native-services.mjs'
import { idleWork, QuitDecision } from './lifecycle.ts'
import { closePreference } from './close-preference.ts'
import { ShellTray, trayArt } from './tray.ts'
import { Workbench } from './workbench.ts'
import { gestureGate } from './environment-settings.ts'
import { Problem, type Action, type Snapshot, type Theme } from '../shared.ts'
import { harnessFailure, recoveryOf, type HarnessResult } from '../startup-recovery.ts'

declare const __AG_REVIEW__: boolean

const identity = desktopIdentity(__AG_REVIEW__)
const windowTitle = () => (__AG_REVIEW__ ? tr('AG_> · 本机验收') : displayName)
import { cancelContentDecision, focusDecision, showDecision, showRequest } from './decision-window.ts'

const here = dirname(fileURLToPath(import.meta.url))
const page = join(here, '..', 'ui', 'index.html')
const production = 'https://api.getag.org'
function reviewOrigin() {
  const origin = process.env.AG_REVIEW_ORIGIN ?? ''
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(origin) || new URL(origin).origin !== origin) {
    dialog.showErrorBox(displayName, tr('请从审阅目录打开 AG Desktop Review.exe，等待本机服务启动。'))
    app.exit(1)
    return ''
  }
  return origin
}
const origin = __AG_REVIEW__ ? reviewOrigin() : production

async function external(address: string) {
  const url = new URL(address)
  if (
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.hash ||
    !['/oauth/desktop/authorize', '/usage', '/profile'].includes(url.pathname) ||
    (url.pathname !== '/oauth/desktop/authorize' && !!url.search)
  )
    throw new Problem('invalid')
  // The local review harness owns an isolated browser profile. Only public
  // authorization parameters cross this channel. Omitted in production builds.
  if (__AG_REVIEW__ && process.send) {
    process.send({ type: 'open', address })
    return
  }
  await shell.openExternal(url.href)
}
async function renderPDF(body: string) {
  const print = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      devTools: false,
      partition: 'ag-print'
    }
  })
  print.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  print.webContents.on('will-navigate', e => e.preventDefault())
  const timer = setTimeout(() => {
    if (!print.isDestroyed()) print.destroy()
  }, 30000)
  try {
    const markup = Buffer.from(printable(body), 'utf8')
    await print.loadURL('data:text/html;charset=utf-8;base64,' + markup.toString('base64'))
    return await print.webContents.printToPDF({
      pageSize: 'A4',
      preferCSSPageSize: true,
      printBackground: true
    })
  } finally {
    clearTimeout(timer)
    if (!print.isDestroyed()) print.destroy()
  }
}

const mac = process.platform === 'darwin'
let closing = false
// Shows the window again for a second launch, the Dock or the tray.
let reveal = () => {}
async function start() {
  // Only an unpackaged isolated contract run may point at the release payload.
  initialiseLanguage(app.getPath('userData'), app.getLocale())
  configureUpdates({ app, base: here, edition: 'personal', review: __AG_REVIEW__ })
  const fixture = __AG_REVIEW__ && !app.isPackaged ? process.env.AG_SHIPPED : undefined
  const runtime =
    fixture ?? (app.isPackaged ? join(process.resourcesPath, 'runtime') : join(here, '..', '..', 'runtime'))
  const node = mac
    ? app.isPackaged || fixture
      ? join(runtime, 'node')
      : (process.env.AG_MAC_NODE ?? 'node')
    : app.isPackaged || fixture
      ? join(runtime, 'node.exe')
      : join(runtime, '..', 'node_modules', 'node-win-x64', 'bin', 'node.exe')
  let preference: Theme = 'system'
  const appearance = () =>
    brandAppearance(
      preference,
      nativeTheme.shouldUseDarkColors,
      nativeTheme.shouldUseDarkColorsForSystemIntegratedUI
    )
  const shellPath = (art: string) =>
    mac ? join(here, art) : join(app.isPackaged ? process.resourcesPath : here, art.replace(/\.png$/, '.ico'))
  let shellIcon = shellPath(appearance().shell)
  let aboutIcon = ''
  // The way back to a window closed to keep work running. Its image is the
  // taskbar's real ICO, with the PNG of the same appearance as the fallback.
  const tray = new ShellTray({
    platform: process.platform,
    art: () => trayArt(appearance(), shellPath, art => join(here, art)),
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
  function syncArtwork() {
    const style = appearance()
    const next = shellPath(style.shell)
    if (mac) {
      // Changing a Dock image does not show a hidden Dock or request focus.
      if (!aboutIcon || next !== shellIcon) app.dock?.setIcon(next)
    } else if (!aboutIcon || next !== shellIcon) {
      if (process.platform === 'win32' && app.isPackaged && !__AG_REVIEW__) {
        win.setAppDetails({
          appId: identity.id,
          appIconPath: next,
          appIconIndex: 0,
          relaunchCommand: '"' + process.execPath + '"',
          relaunchDisplayName: displayName
        })
      }
      for (const window of [win, ...win.getChildWindows()]) {
        if (!window.isDestroyed()) window.setIcon(next)
      }
      // The tray follows the taskbar too, also while the window is hidden.
      tray.sync()
    }
    shellIcon = next
    const about = join(here, style.about)
    if (about !== aboutIcon) {
      app.setAboutPanelOptions({
        applicationName: identity.display,
        applicationVersion: app.getVersion(),
        ...(!mac && { iconPath: about })
      })
      aboutIcon = about
    }
    return style.dark
  }
  let workbenchMenu = (): NativeMenu | undefined => undefined
  const installMenu = () => {
    if (mac) {
      // While the workbench is on screen, Settings and Command-W follow its
      // current shortcuts, as in upstream Desktop. Command-W then closes the
      // focused page, or the window when no page is left. Closing only hides.
      const workbench = workbenchMenu()
      const page = (
        workbench?.fileMenu({ fileMenu: '', closePage: tr('关闭页面或窗口') }).submenu as
          MenuItemConstructorOptions[] | undefined
      )?.[0]
      // Until the workbench publishes its shortcuts, Command-W closes the window.
      const close: MenuItemConstructorOptions = page?.enabled ? page : { role: 'close' }
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          {
            role: 'appMenu',
            label: identity.display,
            submenu: [
              { role: 'about', label: tr('关于 AG_>') },
              { type: 'separator' },
              workbench?.settingsMenuItem(tr('设置…'), true, () => reveal()) ?? {
                label: tr('设置…'),
                enabled: false
              },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide', label: tr('隐藏 AG_>') },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: tr('退出 AG_>') }
            ]
          },
          { role: 'editMenu' },
          {
            label: tr('窗口'),
            submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }, close]
          }
        ])
      )
    } else Menu.setApplicationMenu(null)
  }
  installMenu()
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.on('will-download', event => event.preventDefault())
  const pdfSession = session.fromPartition('ag-pdf-viewer')
  pdfSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
  pdfSession.setPermissionCheckHandler(() => false)
  pdfSession.on('will-download', event => event.preventDefault())
  pdfSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, respond) => respond({ cancel: true })
  )
  const win = new BrowserWindow({
    title: windowTitle(),
    icon: shellIcon,
    show: false,
    width: 1250,
    height: 820,
    minWidth: 670,
    minHeight: 540,
    ...frame(process.platform, nativeTheme.shouldUseDarkColors),
    backgroundColor: paper(nativeTheme.shouldUseDarkColors),
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      devTools: !app.isPackaged,
      spellcheck: false,
      navigateOnDragDrop: false
    }
  })
  syncArtwork()
  win.webContents.on('dom-ready', () => win.webContents.send('ag:appearance', appearance().dark))
  // Windows can change its shell setting independently, even when the
  // app has a fixed colour preference. Read the new value after dispatch.
  if (process.platform === 'win32')
    for (const message of [0x001a, 0x031a]) {
      win.hookWindowMessage(message, () =>
        setImmediate(() => {
          if (!closing && !win.isDestroyed()) syncArtwork()
        })
      )
    }
  function updateFrame() {
    const dark = syncArtwork()
    win.setBackgroundColor(paper(dark))
    win.webContents.send('ag:appearance', dark)
    if (!mac) win.setTitleBarOverlay(caption(dark))
    return dark
  }
  if (mac) {
    const alignLights = () => {
      if (!win.isDestroyed() && !win.isFullScreen())
        win.setWindowButtonPosition(lights(win.webContents.getZoomFactor()))
    }
    win.on('leave-full-screen', alignLights)
    win.webContents.on('zoom-changed', () => setImmediate(alignLights))
    win.once('ready-to-show', alignLights)
  }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-attach-webview', e => e.preventDefault())
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.on('will-frame-navigate', e => e.preventDefault())
  win.webContents.on('page-title-updated', e => e.preventDefault())
  // Push notifications and invoke replies travel on separate Electron queues.
  // Never let a late pairing prompt replace a more recent authorized state.
  let revision = 0
  const snapshot = (state: Snapshot) => ({ ...state, revision: ++revision })
  const gesture = gestureGate()
  win.webContents.on('input-event', (_event, input) => gesture.input(input.type))
  const bench = new Workbench({
    origin,
    runtime: { node, worker: join(runtime, 'worker.mjs'), scratch: app.getPath('temp') },
    store: new LocalStore(app.getPath('userData'), origin, safeStorage),
    notify(state) {
      if (!win.isDestroyed()) {
        win.webContents.send('ag:update', snapshot(state))
        native.publish()
      }
    },
    open: external,
    theme(choice) {
      preference = choice
      // On macOS the two Electron theme readings are identical. Leave
      // the OS signal intact and use the AG and DSH preference for content.
      // Windows exposes a separate system colour for its taskbar.
      if (!mac) nativeTheme.themeSource = choice
      return updateFrame()
    },
    async folder() {
      const result = await dialog.showOpenDialog(win, {
        title: tr('选择工作区'),
        properties: ['openDirectory', 'createDirectory']
      })
      return result.canceled ? undefined : confirmFolder(result.filePaths[0])
    },
    async files(folder) {
      const result = await dialog.showOpenDialog(win, {
        title: tr('添加参考资料'),
        defaultPath: folder,
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: tr('文档和图片'), extensions: ['txt', 'md', 'csv', 'json', 'png', 'jpg', 'jpeg', 'webp'] }
        ]
      })
      return result.canceled ? [] : result.filePaths
    },
    renderPDF,
    async exportPath(folder, name) {
      const preferred = extname(name).slice(1).toLowerCase()
      const formats = [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'PDF', extensions: ['pdf'] },
        { name: tr('纯文本'), extensions: ['txt'] }
      ]
      const result = await dialog.showSaveDialog(win, {
        title: tr('另存为新文件'),
        defaultPath: join(folder, name),
        properties: ['showOverwriteConfirmation'],
        filters: formats.sort(
          (a, b) => Number(b.extensions[0] === preferred) - Number(a.extensions[0] === preferred)
        )
      })
      return result.canceled ? undefined : result.filePath
    },
    async reveal(path, open) {
      if (!open) return shell.showItemInFolder(path)
      if (extname(path).toLowerCase() === '.pdf') {
        // Display the verified local PDF in a separate sandbox without the
        // application's preload, desktop privileges or external navigation.
        const viewer = new BrowserWindow({
          parent: win,
          icon: shellIcon,
          width: 900,
          height: 760,
          webPreferences: {
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
            devTools: false,
            plugins: true,
            navigateOnDragDrop: false,
            session: pdfSession
          }
        })
        viewer.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        viewer.webContents.on('will-navigate', e => e.preventDefault())
        try {
          await viewer.loadFile(path)
        } catch {
          if (!viewer.isDestroyed()) viewer.destroy()
          throw new Problem('changed')
        }
        return
      }
      // An OS file association may execute a tool or open active content.
      // Use a fixed text reader for reviewed Markdown and plain text.
      const textReader = mac
        ? '/System/Applications/TextEdit.app/Contents/MacOS/TextEdit'
        : join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe')
      const reader = spawn(textReader, [path], {
        shell: false,
        stdio: 'ignore',
        detached: true
      })
      await once(reader, 'spawn').catch(() => {
        throw new Problem('file')
      })
      reader.unref()
    }
  })
  const native = new NativeView(win, here, __AG_REVIEW__)
  native.onMenu = () => {
    if (mac && !closing) installMenu()
  }
  workbenchMenu = () => native.menu()
  const init = bench.init()
  nativeTheme.on('updated', () => {
    if (win.isDestroyed() || closing) return
    const dark = updateFrame()
    if (bench.state.dark !== dark) {
      bench.state.dark = dark
      void init.then(() => {
        if (!closing) win.webContents.send('ag:update', snapshot(bench.state))
      })
    }
  })
  const unsubscribeLanguage = onLanguageChange(() => {
    if (closing || win.isDestroyed()) return
    installMenu()
    tray.relabel()
    win.setTitle(windowTitle())
    win.webContents.send('ag:language', language())
  })
  ipcMain.handle('ag:close-preference', (event, ...args: unknown[]) => {
    if (
      closing ||
      win.isDestroyed() ||
      args.length !== 1 ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href
    )
      throw Error('Denied')
    try {
      return preferenceOnClose(args[0])
    } catch {
      throw Error('Unavailable')
    }
  })
  ipcMain.handle('ag:language', (event, value?: unknown) => {
    if (
      closing ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href
    )
      throw new Error('Denied')
    if (value !== undefined) chooseLanguage(value)
    return language()
  })
  // The pinned DSH recovery rewrites the workbench profile. Ask every time. A one-launch safe start changes no file and needs none.
  async function confirmReset() {
    const { response } = await showRequest(
      win,
      here,
      {
        type: 'warning',
        title: displayName,
        message: tr('重置工作台插件设置？'),
        detail: tr(
          'AG 会将工作台“设置”和“插件”页共用的配置文件（如有）在原目录重命名为备份，恢复默认插件组合，再尝试正常启动。已安装的插件、会话、任务和 AG 设置都会保留。\n\n本账户 DSH 主目录中的手写配置仍可能生效。已链接的技能和 MCP 服务器保留各自的开关设置，已启用的仍可能运行。若启动再次失败，请暂停插件并检查该主目录中的 cordis.patch.yml。'
        ),
        buttons: [tr('取消'), tr('重置并重新打开')],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      },
      new AbortController().signal,
      () => !closing && !win.isDestroyed(),
      win.webContents
    )
    return response === 1 && !closing && !win.isDestroyed()
  }
  let signingOut: Promise<Snapshot> | undefined
  async function signOut() {
    await init
    // Start both operations. Only active model streams get grace. A failed
    // or unresponsive Host must never gate account retirement.
    const stopped = native.close()
    const [host, account] = await Promise.allSettled([
      stopped,
      bench.action({ type: 'logout' }, native.streamGrace)
    ])
    if (account.status === 'rejected') throw account.reason
    const result = account.value
    return host.status === 'rejected' && !result.issue ? { ...result, issue: 'engine' as const } : result
  }
  // Replies carry only a fixed category, an allowlisted code and the mode.
  ipcMain.handle('ag:harness', async (event, visible: unknown, refresh: unknown, recovery: unknown) => {
    const denied: HarnessResult = { ready: false, failure: 'unknown' }
    if (
      closing ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href ||
      typeof visible !== 'boolean' ||
      (refresh !== undefined && typeof refresh !== 'boolean') ||
      (recovery !== undefined && !recoveryOf(recovery))
    )
      return denied
    await init
    if (closing || signingOut) return denied
    if (!visible) {
      native.hide()
      return { ready: true }
    }
    const mode = recoveryOf(recovery)
    if (mode === 'reset' && !(await confirmReset())) return { ready: false, declined: true }
    if (closing || signingOut) return denied
    try {
      await native.show(bench, refresh === true || !!mode, mode)
      const plugins = native.failedPlugins
      return { ready: true, safe: native.safe, ...(plugins ? { plugins } : {}) }
    } catch (error) {
      return harnessFailure(error)
    }
  })
  ipcMain.handle('ag:action', async (event, action: Action) => {
    if (
      closing ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      event.senderFrame.url !== pathToFileURL(page).href ||
      !action ||
      typeof action !== 'object' ||
      typeof action.type !== 'string'
    )
      throw new Error('Denied')
    // Register synchronously after sender validation, before even awaiting
    // init. A concurrent quit joins this exact request.
    if (action.type === 'logout') {
      signingOut ??= signOut().finally(() => {
        signingOut = undefined
      })
      return snapshot(await signingOut)
    }
    await init
    if (closing || signingOut) throw new Problem('busy')
    if (
      (action.type === 'deliveryChoice' || action.type === 'cancelDelivery') &&
      !gesture.take(win.isFocused() && win.webContents.isFocused())
    )
      return snapshot({ ...bench.state, issue: 'invalid' })
    if (
      __AG_REVIEW__ &&
      action.type === 'reopenReview' &&
      process.send &&
      process.connected &&
      bench.state.account &&
      !bench.state.active
    ) {
      // Only the isolated launcher can restart its own process. No tokens,
      // paths, origin or other renderer-provided values cross this IPC.
      process.send({ type: 'reopen' }, undefined, undefined, error => {
        if (!error) finishQuit()
      })
      return snapshot(bench.state)
    }
    const previous = bench.state.workspace
    const result = await bench.action(action)
    native.publish()
    if (previous && result.workspace !== previous) await native.close()
    if ((action.type === 'login' || (action.type === 'deliveryChoice' && !previous)) && result.account)
      reveal()
    return snapshot(result)
  })
  let ready = false
  win.once('ready-to-show', () => {
    ready = true
    win.show()
    if (__AG_REVIEW__ && process.send) process.send({ type: 'ready' })
  })
  // Closing hides the window while the Host and its work keep running. Only
  // quitting stops them, and it asks first whenever there is work to lose.
  let sessionEnding = false,
    finished = false
  const background = () => {
    if (closing || win.isDestroyed()) return
    // Without a notification area, the taskbar keeps the way back.
    if (!tray.show()) return win.minimize()
    if (!win.isFullScreen()) return win.hide()
    // A hidden full-screen window would leave an empty space behind.
    win.once('leave-full-screen', () => {
      if (!closing && !win.isDestroyed()) win.hide()
    })
    win.setFullScreen(false)
  }
  reveal = () => {
    if (!ready || closing || win.isDestroyed() || focusDecision(win)) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  }
  win.on('show', () => {
    sessionEnding = false
    tray.hide()
  })
  const preferenceOnClose = closePreference(app.getPath('userData'), process.platform)
  native.windowPreference = preferenceOnClose
  const decision = new QuitDecision({
    preference: preferenceOnClose,
    platform: process.platform,
    inspect: () => {
      // A legacy task runs in the shell's own worker, outside the Host.
      const legacy = !!bench.state.active
      const host = native.inspectQuit()
      if (!host) return legacy ? Promise.resolve({ ...idleWork, active: true }) : undefined
      return legacy ? host.then(work => ({ ...work, active: true })) : host
    },
    show: (box, signal) => showDecision(win, here, box, signal),
    focus: () => {
      if (focusDecision(win)) return
      if (mac) app.focus({ steal: true })
      else if (!win.isDestroyed() && win.isVisible()) win.focus()
    }
  })
  // Another folder replaces this Host. Ask first when that would stop work.
  function confirmFolder(folder: string): Promise<string | undefined> {
    return decision.chooseFolder(folder, bench.state.workspace, workspace)
  }
  const finishQuit = (orderly = true) => {
    if (closing) return
    updateExitIntent({ orderly, sessionEnding, shutdownFailed: native.shutdownFailed })
    closing = true
    decision.dispose()
    tray.dispose()
    if (!win.isDestroyed()) win.hide()
    const stopped = native.close()
    // A sign-out already accepted by the shell must reach the Workbench
    // before close marks it unavailable for actions.
    const clean = stopped.then(
      () => orderly && !sessionEnding && !native.shutdownFailed,
      () => false
    )
    const drained = signingOut
      ? signingOut.finally(() => bench.close(undefined, clean))
      : bench.close(native.streamGrace, clean)
    void Promise.allSettled([stopped, drained]).then(results => {
      unsubscribeLanguage()
      ipcMain.removeHandler('ag:close-preference')
      ipcMain.removeHandler('ag:language')
      ipcMain.removeHandler('ag:action')
      ipcMain.removeHandler('ag:harness')
      finished = true
      if (native.shutdownFailed || results.some(result => result.status === 'rejected')) return app.exit(1)
      if (!win.isDestroyed()) win.destroy()
      app.quit()
    })
  }
  win.on('close', event => {
    event.preventDefault()
    if (closing) return
    if (sessionEnding) return finishQuit()
    cancelContentDecision(win)
    void decision.close().then(choice => {
      if (choice === 'quit') finishQuit()
      else if (choice === 'background') background()
    })
  })
  app.on('before-quit', event => {
    if (finished) return
    event.preventDefault()
    if (closing) return
    if (sessionEnding) return finishQuit()
    cancelContentDecision(win)
    void decision.quit().then(quit => {
      if (quit) finishQuit()
    })
  })
  // Shutdown, restart and log-off never wait on a confirmation.
  if (process.platform === 'win32')
    win.on('session-end', () => {
      sessionEnding = true
    })
  else {
    // macOS announces power-off before it asks to terminate. Another
    // application can still cancel it, so the window's return clears it.
    powerMonitor.on('shutdown', () => {
      sessionEnding = true
    })
    win.on('focus', () => {
      sessionEnding = false
    })
  }
  // The isolated launcher is gone: stop without asking.
  if (__AG_REVIEW__) process.on('disconnect', () => finishQuit(false))
  await win.loadFile(page)
  // Some backends adopt the initial document title during the first commit.
  // Keep the local review window distinguishable from the customer build.
  if (!win.isDestroyed()) win.setTitle(windowTitle())
}

// Keep Electron's existing profile, keychain namespace and single-instance
// lock. Never use a Windows-reserved character in app.setName or paths.
app.setName(identity.internal)
if (process.platform === 'win32') app.setAppUserModelId(identity.id)
if (!app.requestSingleInstanceLock()) app.quit()
else {
  // A second launch, a Dock click or the tray returns to the same window,
  // Host and running work. Nothing is reloaded or sent again.
  app.on('second-instance', () => reveal())
  app.on('activate', () => reveal())
  app.on('window-all-closed', () => app.quit())
  void app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox(displayName, tr('无法打开客户端，请检查安装文件和系统账户。'))
      app.exit(1)
    })
}
