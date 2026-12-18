// Electron entry for the lifecycle and terminal lab probes only. It is never packaged.
// It isolates the process, installs clearly named OS stand-ins, taps the Host
// IPC channel, then imports the unmodified product bundle named in the config.
//
// Stand-ins (each is listed in the probe report):
//   message box      dialog.showMessageBox records the box and waits for the probe's answer;
//                    an AbortSignal closes it as cancelled, as Electron does.
//   tray             `import { Tray } from 'electron'` in the product bundle resolves to a
//                    recording class through node:module registerHooks; no icon is created.
//   window display   show() becomes showInactive() on a transparent, click-through,
//                    non-focusable window without a taskbar button (Windows); on macOS the
//                    window is never shown at all, as in tests/lab/electron-native.mjs.
//                    hide() is no stand-in: each call runs the original and is recorded.
//   OS focus         focus()/app.focus() are counted, never performed; isFocused() is true
//                    only while the probe enables the keyboard stand-in.
//   minimize         counted, never performed (only the tray-failure fallback minimizes).
//   folder picker, key store, external browser: synthetic, as in electron-native.mjs.
// Taps (observe only): the Host quit inspections, the workbench shortcut
// channels, and every shortcut input the shell delivers to the workbench.
'use strict'
const { app, BrowserWindow, dialog, shell, safeStorage } = require('electron')
const { EventEmitter } = require('node:events')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const mod = require('node:module')
const cp = require('node:child_process')
const crypto = require('node:crypto')

const config = JSON.parse(fs.readFileSync(process.env.AG_LIFECYCLE_CONFIG, 'utf8'))
const mac = process.platform === 'darwin'
const role = process.env.AG_LIFECYCLE_ROLE === 'second' ? 'second' : 'first'
const now = () => Date.now()
const probe = (app.lifecycleProbe = {
  role,
  boxes: [],
  trays: [],
  counters: {
    show: 0,
    hide: 0,
    focus: 0,
    appFocus: 0,
    minimize: 0,
    close: 0,
    beforeQuit: 0,
    secondInstance: 0,
    activate: 0,
    errorBox: 0
  },
  host: { instances: [], receipts: [], pids: [], sent: [], answers: [], exits: [], ready: [], guarded: 0 },
  hides: [],
  blocked: [],
  marks: {},
  focusStandIn: false,
  dropInspection: false,
  windowId: undefined
})

// ---- Isolation: the same paths and flags as tests/lab/electron-native.mjs.
if (mac) {
  app.setActivationPolicy('prohibited')
  app.dock?.hide()
}
app.setPath('home', config.home)
if (app.getPath('home') !== config.home) throw Error('Unexpected fixture profile')
app.setPath('userData', config.data)
app.setPath('sessionData', config.data)
app.setPath('temp', config.home)
app.setPath('downloads', config.folder)

// ---- Stand-in: OS key store (synthetic grants only, never the user's keychain or DPAPI).
const key = crypto.createHash('sha256').update(config.home).digest()
safeStorage.encryptStringAsync = async text => {
  const iv = crypto.randomBytes(12)
  const box = crypto.createCipheriv('aes-256-gcm', key, iv)
  return Buffer.concat([iv, box.update(text, 'utf8'), box.final(), box.getAuthTag()])
}
safeStorage.decryptStringAsync = async blob => {
  const box = crypto.createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12))
  box.setAuthTag(blob.subarray(-16))
  return {
    result: Buffer.concat([box.update(blob.subarray(12, -16)), box.final()]).toString('utf8'),
    shouldReEncrypt: false
  }
}

// ---- Loopback only, in this process and in the Host.
const local = host => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)
const fetchReal = globalThis.fetch
globalThis.fetch = (address, ...rest) => {
  const url = new URL(address?.url ?? address)
  if (url.protocol !== 'file:' && !local(url.hostname)) {
    probe.blocked.push({ where: 'shell', host: url.hostname, at: now() })
    return Promise.reject(Error('lifecycle probe: offline'))
  }
  return fetchReal(address, ...rest)
}
// ---- Tap: Host quit inspections. Init and credential messages are never read.
// Node defines send() on each child with an IPC channel, so the tap wraps the
// Host child's own method right after spawn.
function tapHost(child) {
  const pid = child.pid
  const instance = crypto.randomUUID()
  probe.host.instances.push(instance)
  probe.host.pids.push(pid)
  const row = { instance, steps: [] }
  probe.host.receipts.push(row)
  require('./host-journal.cjs').observeProtocol(
    child,
    row,
    () => {
      row.invalid = true
    },
    () => {
      row.complete = true
    }
  )
  child.on('message', m => {
    if (m?.type === 'quit-inspection')
      probe.host.answers.push({
        pid,
        requestId: m.requestId,
        activeTasks: m.activeTasks,
        scheduledTasks: m.scheduledTasks,
        terminals: m.terminals,
        ...(m.error === undefined ? {} : { error: String(m.error).slice(0, 120) }),
        at: now()
      })
    else if (m?.type === 'ready') probe.host.ready.push({ pid, at: now() })
  })
  child.on('exit', (code, signal) => probe.host.exits.push({ instance, pid, code, signal, at: now() }))
  if (config.terminalHost) child.on('error', () => probe.blocked.push({ where: 'Host error', at: now() }))
  const sendOwn = child.send
  if (typeof sendOwn !== 'function') return
  child.send = function (message, ...rest) {
    if (message?.type === 'quit-inspection') {
      // Stand-in for a Host that does not answer: the request never leaves the shell.
      const dropped = probe.dropInspection
      probe.host.sent.push({ pid, requestId: message.requestId, dropped, at: now() })
      if (dropped) {
        const callback = rest.find(item => typeof item === 'function')
        if (callback) setImmediate(() => callback(null))
        return true
      }
    }
    return sendOwn.call(this, message, ...rest)
  }
}
function denyTerminal(kind) {
  const row = { where: kind, at: now(), launch: config.terminalHost.launch }
  probe.blocked.push(row)
  const log = require('node:path').join(config.terminalHost.work, 'blocked.log')
  fs.appendFileSync(log, JSON.stringify(row) + '\n')
  throw Error('Refused ' + kind + ' in terminal lab')
}
const spawnReal = cp.spawn
cp.spawn = function (command, args, options) {
  const script = Array.isArray(args)
    ? args.find(a => typeof a === 'string' && /[\\/](?:host|worker)\.mjs$/.test(a))
    : undefined
  if (config.terminalHost) {
    if (probe.mainSpawns.length) return denyTerminal('duplicate Host')
    try {
      const approved = require('./terminal-policy.cjs').hostLaunch(config, command, args, options)
      probe.mainSpawns.push({ type: 'spawn', file: command, args: [...args], at: now() })
      args = approved.args
      options = approved.options
      probe.host.guarded++
    } catch {
      return denyTerminal('spawn')
    }
  } else if (script) {
    args = ['--import', config.guard, ...args]
    probe.host.guarded++
  }
  const child = spawnReal.call(this, command, args, options)
  if (script && /[\\/]host\.mjs$/.test(script)) tapHost(child)
  return child
}
if (config.terminalHost) {
  probe.mainSpawns = []
  for (const name of ['spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    cp[name] = () => denyTerminal(name)
  }
}
mod.syncBuiltinESMExports()

// ---- Stand-ins: window display, OS focus and minimize.
const showInactiveReal = BrowserWindow.prototype.showInactive
const isFocusedReal = BrowserWindow.prototype.isFocused
BrowserWindow.prototype.show = function () {
  probe.counters.show++
  if (!mac) showInactiveReal.call(this)
}
if (mac) BrowserWindow.prototype.showInactive = function () {}
// Tap: hide() runs the original, and each call is recorded once that has
// returned. macOS sends 'hide' only when a window it displayed goes away, and
// this runner never displays one there, so on macOS these calls are what
// shows that closing hid the window. Windows also counts 'hide' events below.
const hideReal = BrowserWindow.prototype.hide
probe.marks.hideOriginal = /\[native code\]/.test(Function.prototype.toString.call(hideReal))
BrowserWindow.prototype.hide = function () {
  const visible = !this.isDestroyed() && this.isVisible()
  const result = hideReal.call(this)
  probe.hides.push({ window: this.id, visible, at: now() })
  return result
}
BrowserWindow.prototype.focus = function () {
  probe.counters.focus++
}
BrowserWindow.prototype.minimize = function () {
  probe.counters.minimize++
}
BrowserWindow.prototype.isFocused = function () {
  return probe.focusStandIn ? true : isFocusedReal.call(this)
}
app.focus = () => {
  probe.counters.appFocus++
}
app.on('browser-window-created', (_event, win) => {
  win.setOpacity(0)
  win.setSkipTaskbar(true)
  win.setFocusable(false)
  win.setIgnoreMouseEvents(true)
  if (probe.windowId === undefined) probe.windowId = win.id
  win.on('close', () => probe.counters.close++)
  win.on('hide', () => probe.counters.hide++)
  // A macOS test window must never appear, even briefly. This hide is the
  // runner's own, so it is not recorded with the product's calls.
  if (mac)
    win.on('show', () => {
      hideReal.call(win)
      app.exit(97)
    })
})

// ---- Stand-in: native message boxes.
const pending = new Map()
probe.answer = (seq, response) => {
  const finish = pending.get(seq)
  if (!finish) return false
  finish(response)
  return true
}
dialog.showMessageBox = (...args) => {
  const options = args.at(-1) ?? {}
  const { signal, icon, ...shown } = options
  const record = {
    seq: probe.boxes.length,
    owner: args.length > 1 && args[0] instanceof BrowserWindow,
    icon: !!icon && !icon.isEmpty(),
    at: now(),
    ...shown,
    done: null,
    response: null
  }
  probe.boxes.push(record)
  return new Promise(resolve => {
    const finish = (response, how) => {
      if (record.done) return
      record.done = how
      record.response = response
      record.closedAt = now()
      pending.delete(record.seq)
      resolve({ response, checkboxChecked: false })
    }
    pending.set(record.seq, response => finish(response, 'answered'))
    if (signal?.aborted) finish(options.cancelId ?? 0, 'aborted')
    else signal?.addEventListener('abort', () => finish(options.cancelId ?? 0, 'aborted'), { once: true })
  })
}
dialog.showMessageBoxSync = () => {
  throw Error('lifecycle probe: unexpected synchronous message box')
}
dialog.showErrorBox = title => {
  probe.counters.errorBox++
  probe.marks.errorBox = String(title).slice(0, 80)
}
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [config.folder] })
dialog.showSaveDialog = async () => ({ canceled: true })

// ---- Stand-in: the external browser completes a synthetic loopback sign-in.
shell.openExternal = async address => {
  const link = new URL(address)
  if (link.origin !== config.origin) throw Error('Unexpected external link')
  if (link.pathname !== '/oauth/desktop/authorize') return
  const redirect = new URL(link.searchParams.get('redirect_uri'))
  if (redirect.hostname !== '127.0.0.1' || redirect.pathname !== '/ag/callback') throw Error('Unsafe fixture')
  redirect.searchParams.set('state', link.searchParams.get('state'))
  redirect.searchParams.set('code', 'a'.repeat(43))
  const result = await fetch(redirect)
  if (result.status !== 200) throw Error('Callback')
}

// ---- Stand-in: notification-area icon, served to the product bundle alone.
// The image handed to the notification area: emptiness, scale factors and the
// pixel width of each representation (getSize() reports DIPs).
const describeImage = image => {
  const scales = image?.getScaleFactors?.() ?? []
  return {
    empty: !image || image.isEmpty(),
    scales,
    sizes: scales.map(scale => Math.round(Math.sqrt(image.toBitmap({ scaleFactor: scale }).length / 4)))
  }
}
class TrayStandIn extends EventEmitter {
  constructor(image) {
    super()
    this.menu = undefined
    this.record = {
      seq: probe.trays.length,
      created: now(),
      ...describeImage(image),
      images: 1,
      tooltip: undefined,
      menu: [],
      destroyed: null
    }
    probe.trays.push(this.record)
    probe.trayObjects ??= []
    probe.trayObjects.push(this)
  }
  // Integrated ShellTray redraws in place when the shell appearance changes.
  setImage(image) {
    this.record.images++
    Object.assign(this.record, describeImage(image))
  }
  setToolTip(text) {
    this.record.tooltip = text
  }
  setContextMenu(menu) {
    this.menu = menu
    this.record.menu = menu ? menu.items.map(item => (item.type === 'separator' ? '-' : item.label)) : []
  }
  destroy() {
    if (!this.record.destroyed) this.record.destroyed = now()
    this.removeAllListeners()
  }
  isDestroyed() {
    return !!this.record.destroyed
  }
}
globalThis.__agLifecycleTray = TrayStandIn
const bundleURL = pathToFileURL(config.bundle).href
const text = fs.readFileSync(config.bundle, 'utf8')
const names = new Set()
for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"electron"/g))
  for (const part of match[1].split(',')) {
    const name = part.trim().split(/\s+as\s+/)[0]
    if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name)
  }
probe.marks.electronImports = [...names].sort()
if (names.has('Tray')) {
  const shim = config.shim
  fs.writeFileSync(
    shim,
    "import { createRequire } from 'node:module'\nconst electron = createRequire(import.meta.url)('electron')\n" +
      [...names]
        .map(name =>
          name === 'Tray'
            ? 'export const Tray = globalThis.__agLifecycleTray'
            : 'export const ' + name + ' = electron.' + name
        )
        .join('\n') +
      '\n'
  )
  const shimURL = pathToFileURL(shim).href
  mod.registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'electron' && context.parentURL === bundleURL)
        return { url: shimURL, format: 'module', shortCircuit: true }
      return next(specifier, context)
    }
  })
}

// ---- Tap: the workbench shortcut channels (upstream desktop keyboard.ts).
// Records the published shortcut revision and counts close-window requests.
const { ipcMain } = require('electron')
const handleReal = ipcMain.handle.bind(ipcMain)
probe.marks.handles = []
probe.counters.shortcutsGet = 0
ipcMain.handle = (channel, listener) => {
  if (String(channel).startsWith('dsh-desktop:')) probe.marks.handles.push(channel)
  if (channel === 'dsh-desktop:shortcuts-get' || channel === 'dsh-desktop:shortcuts-edit')
    return handleReal(channel, async (...args) => {
      probe.counters.shortcutsGet++
      // The commands the workbench publishes, with this device's default keys.
      const profile = 'desktop:' + (mac ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux')
      if (channel === 'dsh-desktop:shortcuts-get' && Array.isArray(args[1]))
        probe.marks.shortcutCatalog = args[1]
          .filter(entry => entry?.defaults?.[profile] && !entry.fixed)
          .map(
            entry =>
              entry.id + ' ' + [...entry.defaults[profile].modifiers, entry.defaults[profile].code].join('+')
          )
      try {
        const result = await listener(...args)
        const revision = result?.revision ?? result?.snapshot?.revision
        if (revision !== undefined) probe.marks.shortcutRevision = revision
        else probe.marks.shortcutShape = Object.keys(result ?? {}).slice(0, 8)
        return result
      } catch (error) {
        probe.marks.shortcutError = String(error?.message ?? error).slice(0, 120)
        throw error
      }
    })
  if (channel === 'dsh-desktop:shortcuts-close-window')
    return handleReal(channel, (...args) => {
      probe.counters.closeWindowIPC = (probe.counters.closeWindowIPC ?? 0) + 1
      return listener(...args)
    })
  return handleReal(channel, listener)
}
// Each shortcut the shell hands to the workbench (native keys and menu items).
probe.inputs = []
app.on('web-contents-created', (_event, contents) => {
  const sendReal = contents.send
  contents.send = function (channel, ...rest) {
    if (channel === 'dsh-desktop:shortcuts-input') {
      const input = rest[0] ?? {}
      probe.inputs.push({
        contents: contents.id,
        kind: input.kind,
        commandId: input.commandId,
        code: input.code,
        control: input.control,
        meta: input.meta,
        shift: input.shift,
        alt: input.alt,
        at: now()
      })
    }
    return sendReal.call(this, channel, ...rest)
  }
})

// ---- Taps on application events. Listeners only observe.
app.on('second-instance', () => probe.counters.secondInstance++)
app.on('activate', () => probe.counters.activate++)
app.on('before-quit', () => probe.counters.beforeQuit++)

// ---- The final state survives the process for the probe to read.
const snapshot = phase => ({
  phase,
  at: now(),
  pid: process.pid,
  boxes: probe.boxes,
  trays: probe.trays,
  counters: probe.counters,
  host: probe.host,
  hides: probe.hides,
  blocked: probe.blocked,
  ...(config.terminalHost ? { mainSpawns: probe.mainSpawns, launch: config.terminalHost.launch } : {}),
  marks: probe.marks,
  inputs: probe.inputs
})
const final = phase => {
  if (role !== 'first') return
  try {
    fs.writeFileSync(config.final, JSON.stringify(snapshot(phase)))
  } catch {
    if (config.terminalHost) denyTerminal('final receipt')
  }
}
app.on('will-quit', () => final('will-quit'))
app.on('quit', (_event, code) => final('quit:' + code))
process.on('exit', code => final('exit:' + code))
probe.snapshot = snapshot

import(bundleURL).catch(error => {
  probe.marks.importError = String(error?.message ?? error).slice(0, 200)
  final('import-error')
  app.exit(70)
})
