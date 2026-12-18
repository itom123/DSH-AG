// Loaded by the isolated QA host only. No OS appearance settings are written.
// In the background-only Mac bundle record the Dock request without making it.
// Independent of screen-launch's preflight HOLD. Only a reviewed source change
// may approve the reviewed x64 binding. Never resolve a package, PATH or env override.
const approvedBinding = null
const reviewedBinding = 'eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20'
function ensure(ok) {
  if (!ok) throw Error('HOLD: unverified Windows appearance observer')
}
if (process.platform === 'win32')
  ensure(process.type === 'browser' && process.arch === 'x64' && approvedBinding === reviewedBinding)
const { app, BrowserWindow, nativeTheme, ipcMain, nativeImage } = require('electron')
const { basename, join } = require('node:path')
const { lstatSync, readFileSync, realpathSync } = require('node:fs')
const { createHash } = require('node:crypto')
const mac = process.platform === 'darwin'
const calls = []
const setter = BrowserWindow.prototype.setIcon
BrowserWindow.prototype.setIcon = function (icon) {
  const result = setter.call(this, icon)
  calls.push(basename(icon))
  return result
}
if (mac && app.dock) app.dock.setIcon = icon => calls.push(basename(icon))
const about = app.setAboutPanelOptions.bind(app)
if (!mac) {
  const details = BrowserWindow.prototype.setAppDetails
  BrowserWindow.prototype.setAppDetails = function (options) {
    theme.relaunch = {
      path: options.appIconPath ? basename(options.appIconPath) : null,
      index: options.appIconIndex,
      sameCommand: options.relaunchCommand === '"' + process.execPath + '"',
      id: options.appId,
      title: options.relaunchDisplayName
    }
    return details.call(this, options)
  }
}
const theme = {
  calls,
  about: null,
  shell: null,
  simulated: false,
  dockAvailable: mac && !!app.dock,
  simulate(dark) {
    if (!this.simulated) {
      // The read comes directly from the OS until the very first synthetic switch.
      Object.defineProperty(nativeTheme, 'shouldUseDarkColorsForSystemIntegratedUI', {
        get: () => theme.shell
      })
    }
    this.simulated = true
    this.shell = dark
    nativeTheme.emit('updated')
  }
}
app.setAboutPanelOptions = options => {
  theme.about = options.iconPath ? basename(options.iconPath) : null
  return about(options)
}
app.testBrand = theme

function iconReader(system) {
  const file = join(__dirname, '../../node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node')
  const original = lstatSync(file, { bigint: true })
  // The host still needs an immutable private tree. A pathname and hash
  // cannot protect the native loader against a concurrent writer.
  const verify = () => {
    const stat = lstatSync(file, { bigint: true })
    ensure(
      realpathSync(file) === file &&
        realpathSync.native(file) === file &&
        require.resolve(file) === file &&
        stat.isFile() &&
        stat.nlink === 1n &&
        stat.dev === original.dev &&
        stat.ino === original.ino &&
        stat.ino > 0n &&
        process.env.SystemRoot === system &&
        createHash('sha256').update(readFileSync(file)).digest('hex') === approvedBinding
    )
  }
  ensure(/^[a-z]:\\Windows$/i.test(system) && !Object.hasOwn(require.cache, file))
  verify()
  const ffi = require(file)
  const entry = require.cache[file]
  const checkBinding = () => {
    verify()
    ensure(
      entry?.loaded === true &&
        entry === require.cache[file] &&
        entry.exports === ffi &&
        ffi.version === '3.1.1'
    )
  }
  checkBinding()
  // Raw .node exports type(). The package wrapper supplies sizeof().
  ensure(
    ['int', 'uint32_t'].every(type => ffi.type(type).size === 4) &&
      ['void *', 'intptr_t', 'uintptr_t'].every(type => ffi.type(type).size === 8)
  )
  const library = name => ffi.load(join(system, 'System32', name + '.dll'))
  const user = library('user32')
  const gdi = library('gdi32')
  const thread = library('kernel32').func('uint32_t GetCurrentThreadId()')
  const owner = user.func('uint32_t GetWindowThreadProcessId(void *, void *)')
  const send = user.func(
    'intptr_t SendMessageTimeoutW(void *, uint32_t, uintptr_t, intptr_t, uint32_t, uint32_t, void *)'
  )
  const info = user.func('int GetIconInfo(void *, void *)')
  const object = gdi.func('int GetObjectW(void *, int, void *)')
  const memory = gdi.func('void *CreateCompatibleDC(void *)')
  const bits = gdi.func('int GetDIBits(void *, void *, uint32_t, uint32_t, void *, void *, uint32_t)')
  const release = gdi.func('int DeleteDC(void *)')
  const dispose = gdi.func('int DeleteObject(void *)')

  return (hwnd, size, check) => {
    // Synchronous on the creating GUI thread. No dispatch to a foreign thread,
    // no handle search, window pixels, screen DC or fallback to the ICO on disk.
    checkBinding()
    const own = () => {
      check()
      const pid = Buffer.alloc(4)
      const tid = owner(hwnd, pid)
      ensure(tid && tid === thread() && pid.readUInt32LE() === process.pid)
      check()
    }
    const icon = Buffer.alloc(8)
    own()
    ensure(send(hwnd, 0x7f, size, 0, 0x23, 1500, icon)) // WM_GETICON, ICON_SMALL / ICON_BIG
    own()
    const handle = icon.readBigUInt64LE()
    const data = Buffer.alloc(32) // x64 ICONINFO, two owned bitmap copies
    ensure(handle && info(handle, data))
    const mask = data.readBigUInt64LE(16)
    const color = data.readBigUInt64LE(24)
    try {
      const bitmap = Buffer.alloc(32)
      ensure(data.readUInt32LE() && mask && color && mask !== color)
      ensure(object(color, bitmap.length, bitmap) === bitmap.length)
      const n = bitmap.readInt32LE(4)
      ensure(
        bitmap.readInt32LE() === 0 &&
          n >= 16 &&
          n <= 256 &&
          bitmap.readInt32LE(8) === n &&
          bitmap.readInt32LE(12) === n * 4 &&
          bitmap.readUInt16LE(16) === 1 &&
          bitmap.readUInt16LE(18) === 32
      )
      const header = Buffer.alloc(40 + 1024)
      header.writeUInt32LE(40)
      header.writeInt32LE(n, 4)
      header.writeInt32LE(-n, 8) // top-down BGRA
      header.writeUInt16LE(1, 12)
      header.writeUInt16LE(32, 14)
      const pixels = Buffer.alloc(n * n * 4)
      const dc = memory(null)
      ensure(dc)
      try {
        ensure(bits(dc, color, 0, n, pixels, header, 0) === n)
        ensure(
          header.readUInt32LE() === 40 &&
            header.readInt32LE(4) === n &&
            header.readInt32LE(8) === -n &&
            header.readUInt16LE(12) === 1 &&
            header.readUInt16LE(14) === 32 &&
            header.readUInt32LE(16) === 0
        )
      } finally {
        ensure(release(dc))
      }
      own()
      const red = (x, y) => {
        const offset = (Math.floor(y) * n + Math.floor(x)) * 4
        ensure(pixels[offset + 3]) // lost alpha must not turn invisible RGB into evidence
        return pixels[offset + 2]
      }
      const png = nativeImage.createFromBitmap(pixels, { width: n, height: n }).toPNG()
      return {
        width: n,
        height: n,
        plate: red(n / 2, n / 4),
        a: red((n * 3) / 10, n / 2),
        g: red((n * 7) / 10, n / 2),
        cornerAlpha: pixels[3],
        png: png.toString('base64')
      }
    } finally {
      // WM_GETICON lends the HICON. Only the copies belong to us.
      try {
        if (mask) ensure(dispose(mask))
      } finally {
        if (color && color !== mask) ensure(dispose(color))
      }
      checkBinding()
    }
  }
}

// Both restores wait for continueLoading. The bootstrap has already created
// this launch's exclusive, empty journal and appends to it only on exit.
// Use it to distinguish the restores, never as approval or proof of shutdown.
// The driver independently checks the authenticated counts before each restart.
function fourthJournal() {
  const home = process.env.HOME
  const name = basename(home)
  ensure(
    /^ag-shell-[A-Za-z0-9]{6}$/.test(name) &&
      ['.tmp-native', '.tmp-native-customer'].some(dir => home === join(__dirname, '../..', dir, name))
  )
  const journal = index => {
    const file = join(home, 'screen-host-' + index + '.json')
    const stat = lstatSync(file, { bigint: true })
    ensure(
      stat.isFile() &&
        stat.nlink === 1n &&
        stat.ino > 0n &&
        realpathSync(file) === file &&
        realpathSync.native(file) === file
    )
    return stat
  }
  if (journal(3).size === 0n) return
  for (const index of [1, 2, 3]) {
    const { size } = journal(index)
    ensure(size > 0n && size <= 4096n)
  }
  const current = journal(4)
  ensure(current.size === 0n)
  return () => {
    const stat = journal(4)
    ensure(
      process.env.HOME === home && stat.dev === current.dev && stat.ino === current.ino && stat.size === 0n
    )
  }
}

let released = false
const fourth = process.platform === 'win32' && process.env.AG_TEST_LOADING === '1' && fourthJournal()
if (fourth) {
  const fixture = process.env.AG_SCREEN_FIXTURE
  const system = process.env.SystemRoot
  let win,
    contents,
    hwnd,
    read,
    failed = false,
    busy = false,
    next = 0
  const retire = () => {
    failed = true
  }
  app.on('browser-window-created', (_, created) => {
    if (win) return retire()
    win = created
    contents = win.webContents
    const handle = win.getNativeWindowHandle()
    if (!Buffer.isBuffer(handle) || handle.length !== 8) return retire()
    hwnd = handle.readBigUInt64LE()
    // Reject null, broadcast and pseudo handles, including high-bit aliases.
    const low = BigInt.asUintN(32, hwnd)
    if (low <= 1n || low === 0xffffn || low >= 0xfffffffdn) return retire()
    if (hwnd !== low && hwnd !== BigInt.asUintN(64, BigInt.asIntN(32, low))) return retire()
    win.once('close', retire)
    win.once('closed', retire)
    contents.once('destroyed', retire)
    contents.once('render-process-gone', retire)
  })
  app.once('before-quit', retire)
  app.once('will-quit', retire)
  theme.windowIcon = (target, dark, size) => {
    const check = () => {
      fourth()
      const windows = BrowserWindow.getAllWindows()
      ensure(
        !failed &&
          released &&
          win &&
          target === win &&
          windows.length === 1 &&
          windows[0] === win &&
          !win.isDestroyed() &&
          win.webContents === contents &&
          !contents.isDestroyed() &&
          !contents.isCrashed() &&
          !contents.isLoadingMainFrame() &&
          !win.isFocused() &&
          !win.isFocusable() &&
          win.getOpacity() === 0 &&
          win.getBackgroundColor().toLowerCase() === '#000000' &&
          theme.simulated &&
          theme.shell === dark &&
          calls.at(-1) === (dark ? 'ag-dark.ico' : 'ag.ico') &&
          process.env.AG_SCREEN_FIXTURE === fixture &&
          process.env.AG_TEST_LOADING === '1'
      )
      const handle = win.getNativeWindowHandle()
      ensure(Buffer.isBuffer(handle) && handle.length === 8 && handle.readBigUInt64LE() === hwnd && !failed)
    }
    try {
      const expectedDark = next >= 2
      ensure(!busy && next < 4 && dark === expectedDark && size === next % 2)
      busy = true
      check()
      if (next === 0) contents.once('did-start-navigation', retire)
      const state = app.testScreen()
      ensure(
        state.packaged === true &&
          state.exactPage === true &&
          state.contained === true &&
          state.isolated === true &&
          state.inspector === false &&
          state.identity === 'AG Desktop' &&
          /^[a-f0-9]{32}$/.test(fixture)
      )
      check()
      read ??= iconReader(system)
      const image = read(hwnd, size, check)
      check()
      next++
      busy = false
      return image
    } catch (error) {
      retire()
      throw error
    }
  }
}

// On a warm restart hold only the first workbench opening long enough
// to sample the real, otherwise brief loading screen. No markup is replaced.
if (process.env.AG_TEST_LOADING === '1') {
  const handle = ipcMain.handle.bind(ipcMain)
  const ready = Promise.withResolvers()
  theme.continueLoading = fourth
    ? () => {
        released = true
        ready.resolve()
      }
    : ready.resolve
  ipcMain.handle = (name, fn) =>
    name !== 'ag:harness'
      ? handle(name, fn)
      : handle(name, async (...args) => {
          if (args[1] === true) await ready.promise
          return fn(...args)
        })
}
