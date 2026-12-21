import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { createProductApi } from '@dsh-shell/preload-app.ts'
import { DESKTOP_IPC } from '@dsh-shell/ipc.ts'
import { clientStateChannel, mirrorClientState, unsentRequest } from './client-state.ts'
import { markWorkbenchPlatform } from './platform-mark.ts'

declare const __AG_EMPLOYEE__: boolean

// Native Desktop owns AG onboarding. No general IPC or account material is
// reachable from the hosted renderer or the documents in its sidebar.
if (process.isMainFrame && location.protocol === 'http:' && location.hostname === '127.0.0.1') {
  // Restore DSH's own saved layout, schedule and draft entries before its
  // scripts read them, then report changes to those entries only.
  const drafts = mirrorClientState({
    storage: localStorage,
    seed: () => ipcRenderer.sendSync(clientStateChannel, { type: 'seed' }),
    send: message => ipcRenderer.send(clientStateChannel, message),
    listen: receive => ipcRenderer.on(clientStateChannel, (_event, message) => receive(message)),
    watch: capture => {
      setInterval(capture, 400)
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') capture()
      })
      addEventListener('pagehide', () => capture())
    }
  })
  // As in upstream's product preload: mark the platform, then expose the
  // bridge. The shortcut client needs both to publish its shortcuts.
  markWorkbenchPlatform(document, window, process.platform)
  ipcRenderer.on('ag:workbench-chrome', (_event, chrome) => {
    const root = document.documentElement
    if (!root || !chrome || !Number.isFinite(chrome.height) || !Number.isFinite(chrome.trailing)) return
    root.style.setProperty('--ag-window-row', chrome.height + 'px')
    root.style.setProperty('--ag-window-buttons', chrome.trailing + 'px')
    root.style.setProperty('--ag-window-leading', chrome.leading + 'px')
    root.toggleAttribute('data-fullscreen', chrome.fullscreen === true)
    root.toggleAttribute('data-ag-safe', chrome.safe === true)
    root.dataset.agFailedPlugins = String(Number.isSafeInteger(chrome.plugins) ? chrome.plugins : 0)
    window.dispatchEvent(new Event('ag-workbench-chrome'))
  })
  // Display only. No request channel, identifiers or raw filesystem paths.
  ipcRenderer.once('ag:release-label', (_event, info) => {
    const root = document.documentElement
    if (!root || !info || typeof info.version !== 'string' || typeof info.mark !== 'string') return
    root.dataset.agVersion = info.version
    root.dataset.agBuild = info.mark
    root.dataset.agEdition = __AG_EMPLOYEE__ ? 'managed' : 'personal'
    root.dataset.agMode = info.mode
    window.dispatchEvent(new Event('ag-release-label'))
  })
  contextBridge.exposeInMainWorld('dshDesktop', createProductApi())
  const listen = (channel: string, callback: (event: unknown) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => callback(value)
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.off(channel, handler)
    }
  }
  // Profile notifications and invoke replies travel on independent queues.
  // A late read may only be replaced with a newer main-process snapshot.
  let seen = 0
  let notifications = 0
  function acceptProfile(value: unknown, since = notifications) {
    const sequence = (value as { catalogSequence?: unknown } | undefined)?.catalogSequence
    if (typeof sequence !== 'number') return true
    if (sequence < seen) return false
    // A renewed employee deadline leaves the terms version unchanged.
    // Reconcile a read that raced that notification, even at equal version.
    if (sequence === seen && since !== notifications) return false
    seen = sequence
    return true
  }
  const request = async (operation: string, arg?: unknown) => {
    const start = notifications
    const reply =
      __AG_EMPLOYEE__ && arg === undefined
        ? await ipcRenderer.invoke('ag:product', operation)
        : await ipcRenderer.invoke('ag:product', operation, arg)
    const nested = reply?.result?.profile
    if (acceptProfile(nested ?? reply?.result, start)) return reply
    const retry = notifications
    const latest = await ipcRenderer.invoke('ag:product', 'profile', { reconcile: true })
    if (!latest?.result) return latest
    const { profile, changed } = latest.result
    if (!acceptProfile(profile, retry)) return { error: changed }
    if (nested) reply.result.profile = profile
    else reply.result = profile
    return reply
  }
  // Use the existing owner-checked channel. Visibility and reconnect can
  // coincide with the OS resume event. Product shares their in-flight read.
  const refreshModels = __AG_EMPLOYEE__
    ? (...args: unknown[]) => (args.length ? Promise.reject(Error('Denied')) : request('refreshModels'))
    : (group?: number) => request('refreshModels', { group })
  // Reconnect after a real loss. Opening a picker, tab focus and ordinary
  // elapsed time never request a new catalogue.
  const verifyModels = __AG_EMPLOYEE__
    ? (...args: unknown[]) => (args.length ? Promise.reject(Error('Denied')) : request('verifyModels'))
    : (group?: number) => request('verifyModels', { group })
  addEventListener('online', () => void verifyModels().catch(() => {}))
  if (!__AG_EMPLOYEE__) addEventListener('offline', () => void request('offline').catch(() => {}))
  // Compile out the personal methods from the managed preload. No generic
  // operation, scope selector or credential input is offered to this page.
  // Keep the navigation generation inside the isolated world. A late
  // acknowledgement cannot be reused in a replacement document.
  let boot: number | undefined
  let mounted = false
  const acknowledge = () => {
    if (mounted && boot !== undefined) {
      ipcRenderer.send('ag:workbench-mounted', boot)
      boot = undefined
    }
  }
  ipcRenderer.once('ag:workbench-load', (_event, generation: number) => {
    boot = generation
    acknowledge()
  })
  const shared = {
    updates: {
      read: () => ipcRenderer.invoke('ag:updates', 'read'),
      check: () => ipcRenderer.invoke('ag:updates', 'check'),
      consent: (token: string) => ipcRenderer.invoke('ag:updates', 'consent', token),
      cancel: () => ipcRenderer.invoke('ag:updates', 'cancel'),
      watch: (fn: (value: unknown) => void) => listen('ag:updates-view', fn)
    },
    platform: process.platform,
    windowPreference: (value?: 'ask' | 'background' | 'quit') =>
      ipcRenderer.invoke('ag:window-controls', 'preference', value),
    windowAction: (value: 'device' | 'lock' | 'restore') =>
      ipcRenderer.invoke('ag:window-controls', 'action', value),
    workbenchMounted: () => {
      mounted = true
      acknowledge()
    },
    health: (sample: unknown) => ipcRenderer.send('ag:session-health', sample),
    language: (code?: string) => request('language', { code }),
    onLanguage: (fn: (value: unknown) => void) => listen('ag:language', fn),
    profile: () => request('profile'),
    refreshModels,
    verifyModels,
    rememberModel: (value: unknown) => request('rememberModel', value),
    unsent: (id: string, text?: string) => unsentRequest(drafts, request, id, text),
    draftHolds: (ids: unknown) => drafts.holds(ids),
    draftStatus: (listener: unknown) => drafts.status(listener),
    draftSettled: () => drafts.settle(),
    admissionSaved: () => drafts.save(),
    onProfile: (fn: (value: unknown) => void) =>
      listen('ag:profile', data => {
        if (!acceptProfile(data)) return
        if (__AG_EMPLOYEE__) ++notifications
        fn(data)
      })
  }
  contextBridge.exposeInMainWorld(
    '__AG_PRODUCT__',
    __AG_EMPLOYEE__
      ? { ...shared, employee: true }
      : {
          ...shared,
          tools: (action: unknown) => request('tools', action),
          // Status holds names, booleans and counts only. Turning a choice on also needs a real input
          // event and the native dialog in the main process; this call alone cannot do it.
          environment: () => request('environment'),
          setEnvironment: (choice: string, enabled: boolean) =>
            request('setEnvironment', { choice, enabled }),
          device: () => request('device'),
          registerDevice: () => request('registerDevice'),
          setDevice: (note: string, paused: number[], revision: number) =>
            request('setDevice', { note, paused, revision }),
          theme: (theme: string) => request('theme', { theme }),
          hideSidebarUsage: (hidden: boolean) => request('sidebarUsage', { hidden }),
          connect: (group: number) => request('connect', { group }),
          renewImages: () => request('renewImages'),
          chooseRenewal: (ticket: string, decision: string) => request('chooseRenewal', { ticket, decision }),
          cancelRenewal: (attempt: string) => request('cancelRenewal', { attempt }),
          retryCancellation: () => request('retryCancellation'),
          localSources: () => request('localSources'),
          localSessions: (source: string) => request('localSessions', { source }),
          localPreview: (key: string) => request('localPreview', { key }),
          localImport: (ticket: string) => request('localImport', { ticket }),
          localClear: () => request('localClear'),
          forkSaved: (id: string, command: string, through: number) =>
            request('forkSaved', { id, command, through }),
          pin: (id: string, pin: boolean) => request('pin', { id, pin }),
          replyTo: (id: string, from: string) => request('reply', { id, from }),
          tuning: (group: number, model: string, cap?: number, child?: string) =>
            request('tuning', { group, model, cap, child }),
          setDefault: (group: number, model: string) => request('default', { group, model }),
          manage: () => request('manage'),
          openProfile: () => request('openProfile'),
          logout: () => request('logout'),
          archive: () => request('archive'),
          onReviewUsage: (fn: (value: unknown) => void) => listen('ag:review-usage', fn)
        }
  )
  contextBridge.exposeInMainWorld('__DSH_DIRECTORY_PICKER__', {
    pick: () => ipcRenderer.invoke(DESKTOP_IPC.directoryPick)
  })
  contextBridge.exposeInMainWorld('__DSH_HOST_PATHS__', {
    pathFor: (file: File) => webUtils.getPathForFile(file)
  })
  // Bootstrap before first paint. The AG extension reconciles preferences
  // after the native config form is ready, not during provisional changes.
  contextBridge.exposeInMainWorld('__DSH_LOCALE__', {
    read: async () => {
      const { result } = await request('language')
      const code = result?.code === 'en' ? 'en' : 'zh'
      return { languages: [code, ...navigator.languages], preference: result?.explicit ? code : null }
    },
    onChange() {}
  })
}
