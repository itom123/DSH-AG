// AG supplies a WebContentsView below its titlebar instead of the upstream
// stand-alone BrowserWindow. Only that view's current main frame is trusted.
import { applicationUpdates } from './updates/service.mjs'
import { gestureGate } from './environment-settings.ts'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { app, clipboard, ipcMain } from 'electron'
import { diagnosticRing } from '../native/recovery.mjs'
import { windowCommand } from '../native/window-command.mjs'
import { tr } from '../i18n.ts'
import { DESKTOP_IPC as channels } from '@dsh-shell/ipc.ts'
import { DesktopBrowserGuests } from '@dsh-shell/browser-guests.ts'
import { installDesktopShortcuts } from '@dsh-shell/keyboard.ts'
import { installDesktopDirectoryPicker } from '@dsh-shell/directory-picker.ts'
import { installDesktopFileDrag } from '@dsh-shell/file-drag.ts'
import { installFileActions } from '@dsh-shell/file-actions.ts'
import { createDesktopSharedTextures } from '@dsh-shell/shared-texture/main.ts'
import { readDeviceInfo } from '@dsh-shell/device-info.ts'

export function mountServices(win, view, host, base, product, menu = () => {}, ask, windowControls = {}) {
  const contents = view.webContents
  const isolated = contents.session
  let closed = false
  const ownsURL = address => {
    try {
      const url = new URL(address)
      return !url.username && !url.password && url.origin === host.origin && url.protocol === 'http:'
    } catch {
      return false
    }
  }
  const gone = () => closed || win.isDestroyed() || contents.isDestroyed()
  const authorized = event =>
    !gone() &&
    event.sender === contents &&
    event.senderFrame === contents.mainFrame &&
    ownsURL(event.senderFrame.url) &&
    ownsURL(contents.getURL())
  function assertSender(event) {
    if (!authorized(event)) throw Error('Unknown desktop document')
    return owner
  }
  const owner = Object.assign(new EventEmitter(), {
    window: win,
    webContents: contents,
    ownsURL,
    assertSender,
    isDestroyed: gone,
    isFocused: () => win.isFocused() && view.getVisible(),
    isEnabled: () => win.isEnabled() && view.getVisible(),
    isMinimized: () => win.isMinimized(),
    restore: () => win.restore(),
    show: () => win.show(),
    focus: () => {
      win.focus()
      contents.focus()
    },
    close: () => win.close()
  })
  const getWindow = () => (gone() ? undefined : owner)
  const cleanup = []
  async function dispose() {
    if (closed) return
    closed = true
    owner.emit('closed')
    // Remove the IPC handlers synchronously before another account can mount.
    await Promise.allSettled(cleanup.reverse().map(async fn => fn()))
    owner.removeAllListeners()
  }
  function listen(emitter, event, fn) {
    emitter.on(event, fn)
    cleanup.push(() => emitter.off(event, fn))
  }
  function handle(channel, fn) {
    ipcMain.handle(channel, (event, ...args) => {
      assertSender(event)
      return fn(...args)
    })
    cleanup.push(() => ipcMain.removeHandler(channel))
  }
  try {
    // Live only for this WebContentsView. No disk, network or automatic
    // clipboard writes. The last samples survive a stalled child renderer.
    const ring = diagnosticRing()
    listen(ipcMain, 'ag:session-health', (event, sample) => {
      if (authorized(event)) ring.append(sample)
    })
    for (const name of ['responsive', 'unresponsive']) listen(contents, name, () => ring.append(name))
    listen(contents, 'render-process-gone', () => ring.append('gone'))
    let showing = false
    let deadKey = false
    const resetDeadKey = () => {
      deadKey = false
    }
    listen(contents, 'blur', resetDeadKey)
    listen(owner, 'blur', resetDeadKey)
    listen(contents, 'did-start-navigation', event => {
      if (event.isMainFrame && !event.isSameDocument) resetDeadKey()
    })
    function diagnostics(event, key) {
      if (key.type !== 'keyDown') return
      // Releasing or pressing a modifier doesn't finish a dead-key sequence.
      if (/^(Control|Alt|Shift|Meta)(Left|Right)$/.test(key.code)) return
      const afterDeadKey = deadKey
      deadKey = key.key === 'Dead'
      if (
        event.defaultPrevented ||
        key.code !== 'KeyD' ||
        !key.alt ||
        !key.shift ||
        !(process.platform === 'darwin' ? key.meta && !key.control : key.control && !key.meta) ||
        key.isAutoRepeat ||
        key.isComposing ||
        key.key === 'Process' ||
        key.modifiers.includes('altgr') ||
        deadKey ||
        afterDeadKey ||
        showing ||
        gone() ||
        !owner.isFocused() ||
        !owner.isEnabled() ||
        shortcuts.claimsShortcut(key)
      )
        return
      event.preventDefault()
      showing = true
      const text = ring.read()
      void ask({
        message: tr('会话诊断'),
        detail: tr('仅复制本窗口近期状态。没有对话、文件名、账户和原始请求编号。'),
        buttons: [tr('取消'), tr('复制诊断')],
        defaultId: 0,
        cancelId: 0
      })
        .then(({ response }) => {
          if (response === 1 && !gone()) clipboard.writeText(text)
        })
        .catch(() => {})
        .finally(() => {
          showing = false
        })
    }
    listen(win, 'blur', () => owner.emit('blur'))
    // As upstream, the application menu carries Close Page and Settings with
    // the person's current bindings. Rebuild it when those bindings change.
    let shortcuts
    const changed = () => {
      if (!closed && shortcuts)
        menu({ fileMenu: shortcuts.fileMenu, settingsMenuItem: shortcuts.settingsMenuItem })
    }
    shortcuts = installDesktopShortcuts(
      getWindow,
      host.directory,
      process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux',
      changed,
      () => ({ revision: 0, blocked: gone() || !view.getVisible() })
    )
    cleanup.push(() => shortcuts.dispose())
    shortcuts.attach(owner)
    // Configured DSH bindings consume the event before the app fallback.
    listen(contents, 'before-input-event', diagnostics)
    changed()
    const guests = new DesktopBrowserGuests(() => host.origin)
    guests.bind(owner, (guest, name) => shortcuts.attachGuest(owner, guest, name))
    handle(channels.browserAcquire, workspace => guests.acquire(contents, workspace))
    handle(channels.browserRelease, lease => guests.release(contents, lease))
    handle(channels.deviceInfo, () => readDeviceInfo())
    // This channel is scoped to the current workbench main frame only.
    // Native plugin update RPCs are untouched.
    const updateGesture = gestureGate()
    listen(contents, 'input-event', (_event, input) => updateGesture.input(input.type))
    handle('ag:updates', (...args) => {
      const [op, token] = args
      if (
        (op === 'consent' ? args.length !== 2 : args.length !== 1) ||
        !['read', 'check', 'consent', 'cancel'].includes(op)
      )
        throw Error('Denied')
      if (op === 'consent' && !updateGesture.take(owner.isFocused() && owner.isEnabled()))
        throw Error('Denied')
      return applicationUpdates.request(op, token)
    })
    cleanup.push(
      applicationUpdates.watch(view => {
        if (!gone()) contents.send('ag:updates-view', view)
      })
    )
    // Same origin/top-frame guard as the native file and product controls.
    // No arbitrary channel, generation, path or account operation is exposed.
    handle('ag:window-controls', (...args) =>
      windowCommand(windowControls, view.getVisible() && win.isEnabled(), args)
    )
    handle('ag:product', product.request)
    cleanup.push(product.dispose)
    installDesktopDirectoryPicker(getWindow)
    cleanup.push(() => ipcMain.removeHandler(channels.directoryPick))
    const downloads = new Set(isolated.listeners('will-download'))
    installFileActions(isolated, assertSender, () => host.origin)
    for (const listener of isolated.listeners('will-download')) {
      if (!downloads.has(listener)) cleanup.push(() => isolated.off('will-download', listener))
    }
    cleanup.push(
      () => ipcMain.removeHandler(channels.fileSave),
      () => ipcMain.removeHandler(channels.clipboardImageRead)
    )
    cleanup.push(installDesktopFileDrag(assertSender, host.resolveDragResource))
    const textures = createDesktopSharedTextures(
      app.isPackaged ? process.resourcesPath : join(base, '../..'),
      getWindow
    )
    cleanup.push(() => textures.dispose(), host.attachChannel(textures.channel))
    listen(ipcMain, channels.sharedTextureImported, (event, id, result) => {
      if (authorized(event) && Number.isSafeInteger(id)) textures.rendererImported(id, result)
    })
    listen(ipcMain, channels.sharedTextureReleased, (event, id) => {
      if (authorized(event) && Number.isSafeInteger(id)) textures.rendererReleased(id)
    })
    listen(contents, 'did-navigate', () => void textures.reset().catch(() => {}))
    listen(app, 'child-process-gone', (_event, details) => {
      if (details.type === 'GPU') void textures.reset({ gpuProcessGone: true }).catch(() => {})
    })
    return dispose
  } catch (error) {
    void dispose()
    throw error
  }
}
