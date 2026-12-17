import { BrowserWindow, nativeTheme, screen, session, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { language } from '../i18n.ts'
import { decisionGate, decisionURL, presentation, type DecisionBox, type RequestBox } from './decision.ts'

type Active = { lifecycle: boolean; cancel: () => void; focus: () => void }
const active = new WeakMap<BrowserWindow, Active>()

export function focusDecision(owner: BrowserWindow) {
  const pending = active.get(owner)
  pending?.focus()
  return !!pending
}

export function cancelContentDecision(owner: BrowserWindow) {
  const pending = active.get(owner)
  if (pending && !pending.lifecycle) pending.cancel()
}

export function showRequest(
  owner: BrowserWindow, base: string, box: RequestBox, signal: AbortSignal,
  current: () => boolean, source: WebContents
) {
  return showDecision(owner, base, { ...box, purpose: 'request' }, signal, current, source)
}

export async function showDecision(
  owner: BrowserWindow, base: string, box: DecisionBox, signal: AbortSignal,
  current: () => boolean = () => true, source?: WebContents
): Promise<{ response: number }> {
  const cancel = { response: box.cancelId }
  if (signal.aborted || owner.isDestroyed() || !current()) return cancel
  const view = presentation(randomUUID(), box, nativeTheme.shouldUseDarkColors, language())
  const lifecycle = view.kind === 'lifecycle'
  const graph = view.kind === 'graph'
  const existing = active.get(owner)
  if (existing) {
    if (lifecycle && !existing.lifecycle) existing.cancel()
    else {
      existing.focus()
      return cancel
    }
  }
  if (lifecycle) {
    // Explicit tray Quit must have a visible parent. Never open an orphan.
    if (owner.isMinimized()) owner.restore()
    if (!owner.isVisible()) owner.show()
    owner.focus()
  }
  if (!owner.isVisible() || owner.isMinimized() || (!lifecycle && !owner.isFocused())) return cancel
  const bounds = screen.getDisplayMatching(owner.getBounds()).workArea
  const frame = owner.getContentBounds()
  const preferredWidth = view.link ? 374 : graph ? 720 : lifecycle ? 536 : 476
  const width = Math.min(preferredWidth, Math.max(240, Math.min(frame.width, bounds.width) - 32))
  const height = Math.min(lifecycle ? 368 : 570, Math.max(210, Math.min(frame.height, bounds.height) - 36))
  const minHeight = Math.min(view.link ? 147 : view.kind === 'request' ? 160 : 230, height)
  const x = Math.max(bounds.x, Math.min(bounds.x + bounds.width - width, Math.round(frame.x + (frame.width - width) / 2)))
  const centerY = (size: number) =>
    Math.max(bounds.y, Math.min(bounds.y + bounds.height - size, Math.round(frame.y + (frame.height - size) / 2)))
  const reply = decisionGate(view)
  // A private, sandboxed, script-free document is above the WebContentsView.
  // It does not inherit the shell's preload, the Host session or the web API.
  return new Promise<{ response: number }>(resolve => {
    let child: BrowserWindow | undefined
    let shown = false, finished = false
    const finish = (response: number, restore = false) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      signal.removeEventListener('abort', dismiss)
      owner.off('closed', dismiss)
      owner.off('hide', dismiss)
      owner.off('minimize', dismiss)
      source?.off('destroyed', dismiss)
      source?.off('did-start-navigation', dismiss)
      if (active.get(owner) === pending) active.delete(owner)
      if (child && !child.isDestroyed()) child.destroy()
      if (restore && !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized()) {
        owner.focus()
        if (source && !source.isDestroyed() && current()) source.focus()
      }
      resolve({ response })
    }
    const dismiss = () => finish(view.cancel)
    const pending = { lifecycle, cancel: dismiss, focus: () => {
      if (shown && child && !child.isDestroyed()) child.focus()
    } }
    const timeout = setTimeout(dismiss, 10000)
    active.set(owner, pending)
    signal.addEventListener('abort', dismiss, { once: true })
    owner.once('closed', dismiss)
    owner.once('hide', dismiss)
    owner.once('minimize', dismiss)
    source?.once('destroyed', dismiss)
    source?.once('did-start-navigation', dismiss)
    try {
      const isolated = session.fromPartition('ag-decisions', { cache: false })
      isolated.setPermissionRequestHandler((_wc, _permission, answer) => answer(false))
      isolated.setPermissionCheckHandler(() => false)
      const popup = child = new BrowserWindow({
        parent: owner, modal: true, skipTaskbar: true, movable: false, resizable: false, x, y: centerY(height),
        frame: false, show: false, title: 'AG_>', autoHideMenuBar: true,
        width, height, minWidth: Math.min(320, width), minHeight,
        fullscreenable: false, minimizable: false, maximizable: false,
        backgroundColor: view.dark ? '#000000' : '#ffffff',
        webPreferences: {
          session: isolated, preload: join(base, 'decision.cjs'),
          contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
          webviewTag: false, devTools: false, spellcheck: false, navigateOnDragDrop: false
        }
      })
      popup.setMenu(null)
      const page = popup.webContents
      const valid = () => !finished && !signal.aborted && !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized() && current() &&
        !popup.isDestroyed() && !page.isDestroyed() && page.getURL() === decisionURL
      popup.on('closed', dismiss)
      popup.on('blur', dismiss)
      page.on('render-process-gone', dismiss)
      page.on('preload-error', dismiss)
      page.on('will-navigate', event => { event.preventDefault(); dismiss() })
      page.setWindowOpenHandler(() => ({ action: 'deny' }))
      page.on('before-input-event', (event, key) => {
        if (key.type === 'keyDown' && !key.isComposing && key.key === 'Escape') {
          event.preventDefault()
          finish(view.cancel, popup.isFocused())
        }
      })
      page.ipc.once('ag:decision-ready', (event, id, natural: unknown) => {
        if (!valid() || event.sender !== page || !event.senderFrame || event.senderFrame !== page.mainFrame ||
            id !== view.id || !owner.isFocused()) return dismiss()
        // The isolated preload may report one content height before first paint.
        // Width, screen bounds, centring and consent stay in the main process.
        if (view.kind === 'request') {
          if (typeof natural !== 'number' || !Number.isSafeInteger(natural) || natural < 1) return dismiss()
          try {
            const zoom = page.getZoomFactor()
            if (!Number.isFinite(zoom) || zoom <= 0) return dismiss()
            const size = Math.min(height, Math.max(minHeight, Math.ceil(natural * zoom)))
            if (size < height) popup.setBounds({ x, y: centerY(size), width, height: size })
          } catch {
            return dismiss()
          }
          if (!valid() || !owner.isFocused()) return dismiss()
        }
        clearTimeout(timeout)
        shown = true
        popup.show()
      })
      page.ipc.once('ag:decision-choice', (event, id, index) => {
        const trusted = valid() && shown && popup.isVisible() && popup.isFocused() &&
          event.sender === page && !!event.senderFrame && event.senderFrame === page.mainFrame
        finish(reply(id, index, trusted), trusted)
      })
      page.once('did-finish-load', () => {
        if (!valid() || shown) return dismiss()
        page.send('ag:decision-present', view)
      })
      void popup.loadURL(decisionURL).catch(dismiss)
    } catch {
      dismiss()
    }
  })
}
