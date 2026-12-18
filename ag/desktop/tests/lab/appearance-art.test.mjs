// Inert Windows x64 ABI doubles. No real binding, OS, child, UI or file writes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import { checkScreenObserver } from './screen-launch.mjs'
import { checkShutdown, launchFor } from '../../scripts/qa-customer.mjs'
import { appearanceCheck } from '../../scripts/qa-appearance.mjs'

const source = name => readFileSync(new URL(name, import.meta.url), 'utf8')
const fixture = source('appearance-host.cjs')
const args = ['require', 'process', '__dirname']
const bytes = Buffer.from('inert binding')
const pin = createHash('sha256').update(bytes).digest('hex')
const proc = { type: 'browser', platform: 'win32', arch: 'x64', pid: 27 }
const approved = fixture.replace('const approvedBinding = null', "const approvedBinding = '" + pin + "'")
test('both Windows gates stay closed and the old helper has no executable action', () => {
  assert.throws(() => checkScreenObserver('win32', 'appearance'), /HOLD/)
  assert.throws(() => compileFunction(fixture, args)(assert.fail, proc), /HOLD/)
  assert.match(source('window-art.ps1'), /^#[^\n]*\nthrow 'HOLD: [^']+'\s*$/)
  assert.doesNotMatch(source('screen-appearance.mjs'), /child_process|\.ps1|powershell/i)
})

test('a different well-formed approval still refuses before the first import', () => {
  assert.throws(() => compileFunction(approved, args)(assert.fail, proc), /HOLD/)
})

test('all eight appearance frames and all four positive shutdown witnesses are required', () => {
  const frames = Object.keys(appearanceCheck.shots)
  assert.deepEqual(
    frames.map(f => launchFor('appearance', 'en-screen-' + f + '.png')),
    [1, 2, 3, 4, 2, 3, 2, 3]
  )
  const receipts = [0, 1, 1, 1].map(hosts => ({ shutdown: { code: 0, signal: null, drained: true, hosts } }))
  checkShutdown('appearance', receipts)
  for (const receipt of receipts) {
    for (const patch of [{ code: 1 }, { signal: 'unexpected' }, { drained: false }, { hosts: 2 }])
      assert.throws(() =>
        checkShutdown(
          'appearance',
          receipts.map(r => (r === receipt ? { shutdown: { ...r.shutdown, ...patch } } : r))
        )
      )
    assert.throws(() =>
      checkShutdown(
        'appearance',
        receipts.filter(r => r !== receipt)
      )
    )
  }
})

// Only this VM copy has a digest, for the string above. All imports, including
// the native extension, have to resolve in the closed dictionary below.
const reviewed = 'eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20'
const staged = compileFunction(approved.replace(reviewed, pin), args)
const binding = 'E:\\qa\\desktop\\node_modules\\@koromix\\koffi-win32-x64\\win32_x64\\koffi.node'
const prototypes = {
  kernel32: ['uint32_t GetCurrentThreadId()'],
  user32: [
    'uint32_t GetWindowThreadProcessId(void *, void *)',
    'intptr_t SendMessageTimeoutW(void *, uint32_t, uintptr_t, intptr_t, uint32_t, uint32_t, void *)',
    'int GetIconInfo(void *, void *)'
  ],
  gdi32: [
    'int GetObjectW(void *, int, void *)',
    'void *CreateCompatibleDC(void *)',
    'int GetDIBits(void *, void *, uint32_t, uint32_t, void *, void *, uint32_t)',
    'int DeleteDC(void *)',
    'int DeleteObject(void *)'
  ]
}
function fake(fault, attempt = 4) {
  const app = Object.assign(new EventEmitter(), {
    setAboutPanelOptions() {},
    testScreen: () => ({
      packaged: true,
      identity: 'AG Desktop',
      exactPage: true,
      contained: fault !== 'home',
      isolated: true,
      inspector: false
    })
  })
  const trace = []
  const hwnd = Buffer.alloc(fault === 'oversize' ? 9 : 8)
  const original = fault === 'broadcast' ? 0x10000ffffn : 0xffffffff81230010n
  hwnd.writeBigUInt64LE(original)
  class BrowserWindow extends EventEmitter {
    static getAllWindows() {
      return fault === 'ambiguous' ? [win, win] : [win]
    }
    webContents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isCrashed: () => fault === 'crashed',
      isLoadingMainFrame: () => fault === 'loading'
    })
    getNativeWindowHandle() {
      return hwnd
    }
    isDestroyed() {
      return false
    }
    isFocused() {
      return fault === 'focus'
    }
    isFocusable() {
      return fault === 'focusable'
    }
    getOpacity() {
      return fault === 'visible' ? 1 : 0
    }
    getBackgroundColor() {
      return fault === 'light content' ? '#ffffff' : '#000000'
    }
  }
  const win = new BrowserWindow()
  let n,
    stale = false
  const invalidate = () => {
    stale = true
    if (fault === 'fixture') env.AG_SCREEN_FIXTURE = 'b'.repeat(32)
    if (fault === 'navigation') win.webContents.emit('did-start-navigation')
    if (fault === 'contents') win.webContents.emit('destroyed')
    if (fault === 'closing') win.emit('close')
    if (fault === 'renderer') win.webContents.emit('render-process-gone')
    if (fault === 'new contents') win.webContents = new BrowserWindow().webContents
    if (fault === 'replacement after sample') app.emit('browser-window-created', {}, new BrowserWindow())
    if (fault === 'cache swap') load.cache[binding] = { exports: ffi }
  }
  const api = {
    GetCurrentThreadId: () => 8,
    GetWindowThreadProcessId(h, out) {
      assert.equal(h, original)
      assert.equal(out.length, 4)
      if (!(fault === 'stale pid' && trace.length)) out.writeUInt32LE(fault === 'pid' ? 28 : 27)
      if (fault === 'close during owner') win.emit('closed')
      return fault === 'thread' ? 9 : 8
    },
    SendMessageTimeoutW(h, msg, size, l, flags, ms, out) {
      assert.deepEqual([h, msg, l, flags, ms, out.length], [original, 0x7f, 0, 0x23, 1500, 8])
      trace.push(size)
      n = size ? 32 : 16
      if (fault === 'rebind') hwnd.writeBigUInt64LE(124n)
      if (fault === 'quit during send') app.emit('before-quit')
      if (fault !== 'no icon') out.writeBigUInt64LE(0xffffffff81230020n)
      return Number(fault !== 'timeout')
    },
    GetIconInfo(h, out) {
      assert.equal(h, 0xffffffff81230020n)
      assert.equal(out.length, 32)
      out.writeUInt32LE(1)
      out.writeBigUInt64LE(3n, 16)
      out.writeBigUInt64LE(4n, 24)
      return 1
    },
    GetObjectW(h, length, out) {
      assert.equal(h, 4n)
      assert.equal(length, 32)
      out.writeInt32LE(n, 4)
      out.writeInt32LE(fault === 'shape' ? n + 1 : n, 8)
      out.writeInt32LE(n * 4, 12)
      out.writeUInt16LE(fault === 'planes' ? 2 : 1, 16)
      out.writeUInt16LE(32, 18)
      return length
    },
    CreateCompatibleDC(arg) {
      assert.equal(arg, null)
      return 5n
    },
    GetDIBits(dc, h, start, count, px, head, usage) {
      assert.deepEqual([dc, h, start, count, head.readInt32LE(8), usage], [5n, 4n, 0, n, -n, 0])
      assert.deepEqual(
        [head.readUInt32LE(), head.readInt32LE(4), head.readUInt16LE(12), head.readUInt16LE(14), px.length],
        [40, n, 1, 32, n * n * 4]
      )
      if (fault === 'flipped') head.writeInt32LE(n, 8)
      if (fault === 'during read') win.emit('closed')
      if (fault === 'during copy') stale = true
      const dark = app.testBrand.shell
      if (fault !== 'transparent') for (let i = 7; i < px.length; i += 4) px[i] = 255
      px[((n / 4) * n + n / 2) * 4 + 2] = dark ? 0 : 255
      for (const x of [0.3, 0.7]) px[((n / 2) * n + Math.floor(x * n)) * 4 + 2] = dark ? 255 : 0
      return fault === 'short' ? n - 1 : n
    },
    DeleteDC(dc) {
      trace.push(dc)
      return fault !== 'dc'
    },
    DeleteObject(h) {
      trace.push(h)
      if (fault === 'cleanup throw' && h === 3n) throw Error('HOLD')
      return fault !== 'delete'
    }
  }
  const ffi = {
    version: fault === 'version' ? '3.1.0' : '3.1.1',
    type(name) {
      return { size: fault === 'abi' || ['int', 'uint32_t'].includes(name) ? 4 : 8 }
    },
    load(file) {
      const [, dll] = file.match(/^C:\\Windows\\System32\\(user32|kernel32|gdi32)\.dll$/)
      return {
        func(declaration) {
          assert.ok(prototypes[dll].includes(declaration))
          return api[declaration.match(/(\w+)\(/)[1]]
        }
      }
    }
  }
  const modules = new Map(
    Object.entries({
      electron: {
        app,
        BrowserWindow,
        nativeTheme: new EventEmitter(),
        ipcMain: { handle() {} },
        nativeImage: { createFromBitmap: () => ({ toPNG: () => Buffer.from('fake') }) }
      },
      'node:path': win32,
      'node:crypto': { createHash },
      'node:fs': {
        realpathSync: Object.assign(p => p, {
          native: p => (fault === 'alias' && p === binding ? p + '.other' : p)
        }),
        lstatSync: (file, options) => {
          const journal = /\\screen-host-([1-4])\.json$/.exec(file)
          if (journal) {
            const number = Number(journal[1])
            assert.equal(file, win32.join(env.HOME, 'screen-host-' + number + '.json'))
            if (number > attempt) return undefined
            let size = number === attempt ? 0n : 100n
            if (fault === 'open previous' && number === 2) size = 0n
            if (fault === 'completed current' && number === 4) size = 100n
            return {
              isFile: () => true,
              nlink: fault === 'journal link' ? 2n : 1n,
              dev: 1n,
              ino: BigInt(number) + (stale && fault === 'journal swap' ? 10n : 0n),
              size
            }
          }
          assert.equal(file, binding)
          return {
            isFile: () => true,
            nlink: (options?.bigint ? BigInt : Number)(fault === 'hardlink' ? 2 : 1),
            dev: 1n,
            ino: stale && fault === 'file swap' ? 8n : 7n,
            size: BigInt(bytes.length)
          }
        },
        readFileSync: () =>
          fault === 'drift' || (stale && ['late drift', 'during copy'].includes(fault))
            ? Buffer.from('different')
            : bytes
      },
      [binding]: ffi
    })
  )
  function load(key) {
    assert.ok(modules.has(key))
    if (key === binding) {
      assert.ok(!['alias', 'hardlink', 'cached', 'redirect', 'drift'].includes(fault))
      load.cache[key] = { exports: ffi, loaded: true }
    }
    return modules.get(key)
  }
  load.cache = fault === 'cached' ? { [binding]: { exports: ffi } } : {}
  load.resolve = key => (fault === 'redirect' ? key + '.other' : key)
  const env = {
    SystemRoot: 'C:\\Windows',
    HOME: 'E:\\qa\\desktop\\.tmp-native\\ag-shell-Ab1Cd2',
    AG_SCREEN_FIXTURE: 'a'.repeat(32),
    ...(attempt >= 3 && { AG_TEST_LOADING: '1' })
  }
  if (fault === 'other home') env.HOME = 'E:\\qa\\other\\ag-shell-Ab1Cd2'
  if (fault === 'customer') env.HOME = env.HOME.replace('.tmp-native', '.tmp-native-customer')
  staged(load, { ...proc, env }, 'E:\\qa\\desktop\\tests\\lab')
  if (fault === 'system') env.SystemRoot = 'D:\\Windows'
  app.emit('browser-window-created', {}, win)
  if (fault === 'replacement') app.emit('browser-window-created', {}, new BrowserWindow())
  if (fault === 'closed') win.emit('closed')
  if (fault === 'quit') app.emit('before-quit')
  if (fault === 'handle') hwnd.writeBigUInt64LE(124n)
  if (attempt >= 3 && fault !== 'held') app.testBrand.continueLoading()
  const sample = (dark, size) => {
    app.testBrand.simulate(dark)
    app.testBrand.calls.push(dark && fault !== 'wrong icon' ? 'ag-dark.ico' : 'ag.ico')
    return app.testBrand.windowIcon(fault === 'tab' ? new BrowserWindow() : win, dark, size)
  }
  return { sample, trace, invalidate, theme: app.testBrand }
}

test('the first three launches never install a window observer, even during light loading', () => {
  for (const attempt of [1, 2, 3]) {
    const { theme } = fake(undefined, attempt)
    assert.equal(typeof theme.continueLoading, attempt === 3 ? 'function' : 'undefined')
    assert.equal(theme.windowIcon, undefined)
  }
})

test('only the private fourth journal with three completed predecessors is eligible', () => {
  for (const fault of ['open previous', 'completed current', 'journal link', 'other home'])
    assert.throws(() => fake(fault), /HOLD/, fault)
  const { sample } = fake('customer')
  assert.equal(sample(false, 0).width, 16)
})

test('the dark restore refuses wrong shell artwork, size order or theme changes between sizes', () => {
  for (const [fault, dark, size, count] of [
    ['wrong icon', true, 0, 2],
    [undefined, false, 1, 0],
    [undefined, false, 0, 1],
    [undefined, true, 0, 1],
    [undefined, false, 0, 2],
    [undefined, true, 1, 2],
    [undefined, true, 0, 3]
  ]) {
    const { sample, trace } = fake(fault)
    for (let i = 0; i < count; i++) sample(i >= 2, i % 2)
    assert.throws(() => sample(dark, size), /HOLD/)
    assert.throws(() => sample(count >= 2, count % 2), /HOLD/)
    assert.equal(trace.length, 4 * count)
  }
})

test('four ordered WM_GETICON reads, original handle only, release copies and never the borrowed icon', () => {
  const { sample, trace } = fake()
  for (const dark of [false, true])
    for (const size of [0, 1]) {
      const r = sample(dark, size)
      assert.deepEqual(
        [r.width, r.height, r.plate, r.a, r.g, r.cornerAlpha],
        [size ? 32 : 16, size ? 32 : 16, dark ? 0 : 255, dark ? 255 : 0, dark ? 255 : 0, 0]
      )
    }
  assert.throws(() => sample(false, 0), /HOLD/)
  assert.deepEqual(
    trace,
    [0, 1, 0, 1].flatMap(i => [i, 5n, 3n, 4n])
  )
})

test('unverified ownership never dispatches and failure cannot be retried', () => {
  for (const fault of [
    'replacement',
    'tab',
    'closed',
    'quit',
    'ambiguous',
    'focus',
    'focusable',
    'visible',
    'handle',
    'home',
    'held',
    'light content',
    'pid',
    'thread',
    'drift',
    'alias',
    'hardlink',
    'cached',
    'redirect',
    'version',
    'abi',
    'system',
    'oversize',
    'broadcast',
    'loading',
    'crashed',
    'close during owner',
    'order'
  ]) {
    const { sample, trace } = fake(fault)
    assert.throws(() => sample(fault === 'order', 0), /HOLD/)
    assert.throws(() => sample(false, 0), /HOLD/)
    assert.deepEqual(trace, [])
  }
  const sent = ['timeout', 'no icon', 'rebind', 'stale pid', 'quit during send']
  const copied = ['shape', 'planes']
  const read = [
    'short',
    'dc',
    'delete',
    'cleanup throw',
    'transparent',
    'flipped',
    'during read',
    'during copy'
  ]
  for (const fault of [...sent, ...copied, ...read]) {
    const { sample, trace } = fake(fault)
    assert.throws(() => sample(false, 0), /HOLD/)
    assert.throws(() => sample(false, 0), /HOLD/)
    assert.deepEqual(
      trace,
      sent.includes(fault) ? [0] : copied.includes(fault) ? [0, 3n, 4n] : [0, 5n, 3n, 4n]
    )
  }
})

test('a stale binding, fixture or page between sizes permanently blocks the second dispatch', () => {
  for (const fault of [
    'late drift',
    'file swap',
    'journal swap',
    'cache swap',
    'fixture',
    'closing',
    'contents',
    'new contents',
    'replacement after sample',
    'renderer',
    'navigation'
  ]) {
    const { sample, trace, invalidate } = fake(fault)
    sample(false, 0)
    invalidate()
    assert.throws(() => sample(false, 1), /HOLD/, fault)
    assert.throws(() => sample(false, 1), /HOLD/, fault)
    assert.deepEqual(trace, [0, 5n, 3n, 4n])
  }
})
