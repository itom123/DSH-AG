// No launcher, Electron, Host, OS actions or sockets. The journal is confined
// to an in-memory filesystem, IPC double and process-local event emitter.
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { compileFunction, runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { posix, win32 } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import crypto from 'node:crypto'
import { ownPipes } from './playwright-owner.cjs'
import { electronProfile } from './owned-process.mjs'
import {
  checkMacPlist,
  checkScreenObserver,
  platformSettings,
  screenCommand,
  takeScreen
} from './screen-launch.mjs'
import { assertPackagedEnvironment, assertPackagedReceipt } from '../../scripts/evidence-tier.mjs'
import policy from './playwright-policy.cjs'
import { checkShutdown, screenWitness } from '../../scripts/qa-customer.mjs'
import { commands, plan } from '../../scripts/origin-probe.mjs'
import { screenChecks, screenArgs } from '../../scripts/qa-screens.mjs'

const script = readFileSync(new URL('host-journal.cjs', import.meta.url), 'utf8')
const challenge = compileFunction(script, ['module', 'require', 'process'])
const pin = 'a'.repeat(64)
const noop = () => {}

test('both platform plans, the ordinary suite and exact isolated CLI', () => {
  for (const [i, row] of screenChecks.entries()) {
    checkScreenObserver('darwin', row.name)
    if (row.name === 'appearance') assert.throws(() => checkScreenObserver('win32', row.name), /HOLD/)
    else checkScreenObserver('win32', row.name)
    for (const full of [true, false]) {
      const spec = plan(row, full)
      const pins = { name: row.name, customer: spec.args.includes('--asar'), full, buildSHA: pin }
      const args = commands(pin, full)[i].slice(1)
      const check = values => screenCommand(row.name, pins.customer, values, pins)
      check(args)
      for (const flag of ['--voice', '--brand-before', '--frame-scale=1.5', '--screen=mark', '--inspect'])
        assert.throws(() => check([...args, flag]))
      assert.throws(() => check(args.slice(1)))
    }
    const args = screenArgs(row.name)
    screenCommand(row.name, args.includes('--asar'), args)
    if (!args.includes('--asar')) assert.throws(() => screenCommand(row.name, true, plan(row, true).args))
  }
  assert.throws(() => takeScreen({ env: { AG_SCREEN_FIXTURE: 'f'.repeat(32) } }))
  assert.throws(
    () => policy.launchOptions('electron', { env: { AG_SCREEN_FIXTURE: 'f'.repeat(32) } }),
    /Unverified/
  )
  const desktop = 'E:\\qa\\desktop',
    tmp = desktop + '\\.tmp-native-customer'
  const win = overrides =>
    platformSettings(
      'win32',
      'x64',
      { SystemRoot: 'C:\\Windows', TEMP: tmp, TMP: tmp, ...overrides },
      desktop,
      tmp,
      win32
    )
  assert.equal(win().env.PATH, 'C:\\Windows\\System32')
  for (const patch of [
    { TEMP: desktop },
    { TMP: 'x' },
    { SystemRoot: '\\\\remote\\Windows' },
    { AG_QA_ELECTRON: 'other' }
  ])
    assert.throws(() => win(patch))
  const dir = '/private/tmp/ag-capture-abc123',
    home = dir + '/home'
  const shell = dir + '/AG Capture.app/Contents/MacOS/Electron'
  const mac = (overrides, arch = 'arm64') =>
    platformSettings(
      'darwin',
      arch,
      {
        HOME: home,
        CFFIXED_USER_HOME: home,
        TMPDIR: dir + '/',
        AG_QA_ELECTRON: shell,
        AG_SCREEN_MAC_SHA256: pin,
        AG_SCREEN_PLIST_SHA256: pin,
        ...overrides
      },
      '/qa/desktop',
      '/qa/desktop/.tmp-native',
      posix
    )
  assert.equal(mac().shell, shell)
  assert.throws(() => mac({}, 'x64'))
  for (const patch of [
    { HOME: dir },
    { CFFIXED_USER_HOME: dir },
    { AG_QA_ELECTRON: shell.replace('AG Capture', 'Electron') },
    { AG_SCREEN_MAC_SHA256: undefined },
    { AG_SCREEN_PLIST_SHA256: 'unverified' }
  ])
    assert.throws(() => mac(patch))
  const xml = `<plist><dict>
  <key>LSUIElement</key><true/><key>LSBackgroundOnly</key><true/>
  <key>NSQuitAlwaysKeepsWindows</key><false/>
  <key>CFBundleIdentifier</key><string>org.getag.qa.isolated</string>
  <key>CFBundleName</key><string>AG Capture</string>
  <key>CFBundleDisplayName</key><string>AG Capture</string></dict></plist>`
  checkMacPlist(xml)
  for (const change of [
    xml.replace('true', 'false'),
    xml.replace('org.getag.qa', 'org.other'),
    xml.replace('<dict>', '<dict><key>NSCameraUsageDescription</key><string>test</string>'),
    xml + '<key>LSUIElement</key><true/>'
  ])
    assert.throws(() => checkMacPlist(change))
})

test('screen driver force reports failure without sending a signal, even after late drain', async () => {
  let signals = 0
  const child = Object.assign(new EventEmitter(), {
    pid: 7,
    killed: false,
    exitCode: null,
    signalCode: null,
    stdio: [],
    kill() {
      signals++
    }
  })
  const owner = ownPipes(child, {
    failed: noop,
    exited: noop,
    retire: noop,
    cooperativeOnly: true,
    clock: { setTimeout: () => 1, clearTimeout: noop }
  })
  const closing = owner.force()
  child.exitCode = 0
  child.emit('exit', 0, null)
  child.emit('close', 0, null)
  await assert.rejects(closing, /cooperative shutdown unconfirmed/)
  assert.equal(signals, 0)
})

function simulation(platform, fault, phase) {
  const path = platform === 'win32' ? win32 : posix
  const home = platform === 'win32' ? 'E:\\qa\\home' : '/qa/home'
  const files = new Map()
  const fs = {
    readFileSync: file => files.get(file),
    realpathSync: file => file,
    lstatSync: file => ({ isFile: () => files.has(file), nlink: 1, size: files.get(file).length }),
    writeFileSync(file, text, { flag }) {
      if (flag === 'wx') assert.ok(!files.has(file))
      files.set(file, (files.get(file) ?? '') + text)
    }
  }
  const pending = new Set()
  const clock = {
    setTimeout(fn) {
      pending.add(fn)
      return fn
    },
    clearTimeout(fn) {
      pending.delete(fn)
    }
  }
  const profile = electronProfile(clock)
  const launches = []
  let hosts = 0,
    closes = 0
  async function step(n) {
    const bad = n === phase ? fault : ''
    const ack = Promise.withResolvers()
    const prelogin = n === 1
    const proc = Object.assign(new EventEmitter(), { platform, env: {} })
    const child = () =>
      Object.assign(new EventEmitter(), {
        pid: 7,
        killed: false,
        connected: true,
        exitCode: null,
        signalCode: null,
        stdio: [],
        kill: assert.fail,
        send(msg, done) {
          done()
          return true
        }
      })
    const host = child(),
      main = child()
    const cp = {
      spawn: () => {
        hosts++
        return host
      }
    }
    const modules = {
      'node:fs': fs,
      'node:path': path,
      'node:module': { syncBuiltinESMExports: noop },
      'node:crypto': crypto,
      'node:child_process': cp
    }
    const module = {}
    challenge(module, key => modules[key], proc)
    const journal = module.exports
    const source = 'file:///qa/main.mjs'
    const file = path.join(home, String(n))
    const proof = journal.launch({
      file,
      root: home,
      data: home,
      shipped: path.join(home, 'runtime'),
      source,
      guard: 'file:///qa/private-guard.mjs',
      scenario: prelogin ? 'prelogin' : 'screen'
    })
    proc.env = { ...proof.env }
    const app = new EventEmitter()
    const shell = { app, dialog: {} }
    const end = (child, code, close = code) => {
      child.exitCode = code
      child.emit('exit', code, null)
      child.emit('close', close, null)
    }
    const electron = Object.freeze({
      async launch() {
        if (bad === 'launch') throw Error('creation refused')
        if (bad !== 'missingPipe')
          ownPipes(main, { failed: noop, exited: noop, retire: noop, cooperativeOnly: true, clock })
        journal.observeHosts(source, noop, shell)
        if (bad === 'rendererCrash') app.emit('render-process-gone', {}, {}, { reason: 'crashed' })
        if (bad === 'focus') app.focus()
        if (bad === 'hiddenError') shell.dialog.showErrorBox()
        if ((!prelogin && bad !== 'noHost') || bad === 'preloginHost') {
          const { node, profiles, entry } = JSON.parse(proof.env.AG_LAB_JOURNAL)
          const cwd = path.join(profiles, 'a'.repeat(64))
          cp.spawn(node, ['--expose-internals', entry], {
            cwd,
            windowsHide: true,
            env: { DSH_HOME: cwd },
            stdio: ['ignore', 'ignore', 'ignore', 'ipc']
          })
          host.send({ type: 'init' }, noop)
          host.emit('message', { type: 'ready' })
          if (bad === 'earlyStop') host.send({ type: 'stop' }, noop)
        }
        if (bad === 'priorExit') end(main, 0)
        return {
          process: () => main,
          evaluate: async fn => (bad === 'noAck' ? false : bad === 'lateAck' ? ack.promise : fn(shell)),
          async close() {
            closes++
            if (bad === 'closeReject') throw Error('refused close')
            if (bad !== 'noQuit') app.emit('before-quit')
            if (!prelogin && bad !== 'noHost') {
              if (bad !== 'earlyStop') host.send({ type: 'stop' }, noop)
              if (bad !== 'missingStopped') host.emit('message', { type: 'stopped' })
              if (bad === 'duplicateStopped') host.emit('message', { type: 'stopped' })
              host.connected = false
              host.emit('disconnect')
              end(host, bad === 'hostExit' ? 1 : 0)
            }
            proc.emit('exit', 0)
            if (bad === 'swappedJournal') files.set(file, files.get(path.join(home, '1')))
            if (bad === 'pipeFailure') main.emit('error', Error('unconfirmed'))
            if (bad === 'pipeStatus') end(main, 0, 1)
            else end(main, bad === 'mainExit' ? 1 : 0)
            if (bad === 'launcherFailure') process.exitCode = 1
            return bad !== 'closeRefused'
          }
        }
      }
    })
    let record
    const state = {
      proof,
      prelogin,
      started() {
        record = {}
        launches.push(record)
      },
      network: {
        confirm() {
          if (bad === 'lostNetwork') throw Error('missing')
          return true
        }
      },
      record(shutdown, confirmed) {
        assert.ok(confirmed)
        record.shutdown = shutdown
      }
    }
    await profile.launch(() => electron.launch(), state)
    const closed = profile.close()
    assert.equal(profile.close(), closed)
    if (bad === 'lateAck') {
      await Promise.resolve()
      assert.equal(pending.size, 1)
      for (const fire of pending) fire()
      await assert.rejects(closed, /shutdown unconfirmed/)
      ack.resolve(true)
    }
    await closed
  }
  return async () => {
    const prior = process.exitCode
    try {
      const run = async () => {
        await step(1)
        await step(2)
      }
      if (fault) {
        await assert.rejects(run())
        await assert.rejects(profile.launch(assert.fail), /unresolved/)
        await assert.rejects(profile.close())
        assert.throws(() => checkShutdown('mark', launches))
        assert.equal(launches.filter(x => x.shutdown).length, phase - 1)
        if (fault === 'lateAck') {
          assert.equal(pending.size, 0)
          assert.equal(closes, phase - 1)
        }
        if (fault === 'preloginHost') assert.equal(hosts, 0)
      } else {
        await run()
        checkShutdown('mark', launches)
        assert.equal(hosts, 1)
        assert.equal(closes, 2)
        assert.equal(pending.size, 0)
      }
    } finally {
      process.exitCode = prior
    }
  }
}

for (const platform of ['win32', 'darwin'])
  test(platform + ' joins one application, journal and drain and rejects 22 shutdown failures', async () => {
    await screenWitness.run(Object.freeze({}), simulation(platform))
    assert.equal(screenWitness.getStore(), undefined)
    let rejected = 0
    for (const phase of [1, 2]) {
      for (const reason of [
        'launch',
        'priorExit',
        'noAck',
        'mainExit',
        'missingPipe',
        'pipeFailure',
        'pipeStatus',
        'launcherFailure',
        ...(phase === 1
          ? ['preloginHost']
          : ['noHost', 'missingStopped', 'duplicateStopped', 'hostExit', 'swappedJournal'])
      ]) {
        await simulation(platform, reason, phase)()
        rejected++
      }
      for (const reason of ['closeReject', 'closeRefused', 'noQuit', 'lostNetwork', 'lateAck'])
        await simulation(platform, reason, phase)()
    }
    assert.equal(rejected, 22)
    for (const bad of ['earlyStop', 'rendererCrash', 'focus', 'hiddenError'])
      await simulation(platform, bad, 2)()
  })

// The dev tier on an in-memory Windows tree. The real screen-launch.mjs body,
// policy and launcher run with fake processes; no Electron or review build.
function devTier(args = ['--vi', '--english']) {
  const { join } = win32
  const root = 'E:\\qa\\desktop'
  const system = 'C:\\Windows'
  const out = 'E:\\qa\\evidence\\vi-dev-after'
  const scratch = join(root, '.tmp-native', 'dev')
  const home = join(scratch, 'ag-shell-abc123')
  const data = join(home, 'profile')
  const boot = join(home, 'main.cjs')
  const shell = join(root, 'node_modules/electron/dist/electron.exe')
  const entry = join(root, 'dist/main/review.mjs')
  const site = 'http://127.0.0.1:50001'
  const hash = text => crypto.createHash('sha256').update(text).digest('hex')
  const disk = new Map()
  const dirs = new Set([root, out, home, data])
  const add = (file, text) => {
    disk.set(file, Buffer.from(text))
    return hash(text)
  }
  const winShell = add(shell, 'reviewed electron')
  add(entry, 'review entry')
  const href = file => 'file:///' + file.replaceAll('\\', '/')
  const bootstrap =
    'inert\nimport(process.env.AG_TEST_BEFORE_NAME?null:' + JSON.stringify(href(entry)) + ')\n'
  add(boot, bootstrap)
  const env = { AG_DEV_EVIDENCE: '1', AG_DEV_EVIDENCE_OUT: out, SystemRoot: system }
  const proc = {
    execArgv: [],
    platform: 'win32',
    arch: 'x64',
    env,
    argv: ['node', join(root, 'tests/lab/electron-native.mjs'), ...args]
  }
  const exists = file => disk.has(file) || dirs.has(file)
  const local = { origin: true }
  const imports = {
    ...win32,
    path: win32,
    process: proc,
    root,
    same: isDeepStrictEqual,
    sha: hash,
    fileHash: file => hash(disk.get(file)),
    existsSync: exists,
    lstatSync: file => ({ isFile: () => disk.has(file), isDirectory: () => dirs.has(file), nlink: 1 }),
    realpathSync: file => {
      if (!exists(file)) throw Error('ENOENT')
      return file
    },
    readdirSync: dir => [...disk.keys(), ...dirs].filter(file => win32.dirname(file) === dir),
    mkdirSync: dir => dirs.add(dir),
    readFileSync: file => disk.get(file),
    pathToFileURL: file => ({ href: href(file) }),
    screenWitness: { getStore: () => undefined },
    peer: { localOrigin: value => local.origin && value === site },
    policy: { assertParent: policy.assertParent, winShell }
  }
  const text = readFileSync(new URL('screen-launch.mjs', import.meta.url), 'utf8')
  const body = text
    .slice(text.indexOf('const permits ='))
    .replaceAll('export function ', 'function ')
    .replaceAll('import.meta.dirname', "'lab'")
    .replaceAll('import.meta.url', "'file:///inert'")
  const free = ['createRequire', 'json', 'paths', 'pinned', 'trees', 'customerScratch', 'launchCount']
  const names = [
    ...Object.keys(imports),
    ...free,
    'needsChat',
    'screenOptions',
    'screenArgs',
    'journal',
    'hostnet'
  ]
  const guard = compileFunction(body + '\nreturn { devFixture, takeDevScreen, takeScreen }', names)(
    ...Object.values(imports),
    ...names.slice(Object.keys(imports).length).map(() => undefined)
  )
  const server = { listening: true, address: () => ({ address: '127.0.0.1', port: 50001 }) }
  const options = () => ({
    executablePath: shell,
    timeout: 22000,
    args: ['--user-data-dir=' + data, '--disable-background-networking', boot],
    env: {
      HOME: home,
      USERPROFILE: home,
      TEMP: home,
      TMP: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      SystemRoot: system,
      WINDIR: system,
      PATH: join(system, 'System32'),
      AG_REVIEW_ORIGIN: site,
      AG_DEV_EVIDENCE: '1'
    }
  })
  const launch = (fixture, value = options(), patch = {}) =>
    fixture.launch({ home, data, bootstrap, id: undefined, site, server, options: value, ...patch })
  return { guard, proc, env, disk, dirs, add, launch, options, server, local, out, shell, entry, boot, home }
}

const devFaults = [
  o => (o.executablePath = 'E:\\qa\\other\\electron.exe'),
  o => (o.timeout = 60000),
  o => o.args.splice(1, 0, '--inspect'),
  o => (o.args[0] = '--user-data-dir=E:\\qa\\profile'),
  o => (o.env.NODE_OPTIONS = '--require=x'),
  o => (o.env.ELECTRON_RUN_AS_NODE = '1'),
  o => (o.env.PLAYWRIGHT_BROWSERS_PATH = '0'),
  o => (o.env.AG_SHIPPED = 'E:\\qa\\runtime'),
  o => (o.env.AG_SCREEN_FIXTURE = 'f'.repeat(32)),
  o => (o.env.TEMP = 'E:\\qa\\temp'),
  o => (o.env.APPDATA = 'C:\\Users\\someone\\AppData\\Roaming'),
  o => (o.env.PATH = 'C:\\Windows\\System32;E:\\qa\\bin'),
  o => (o.env.AG_REVIEW_ORIGIN = 'http://example.com:50001'),
  o => delete o.env.AG_DEV_EVIDENCE
]

test('a dev permit is one-use and admits only its own request, twice', () => {
  const d = devTier()
  const state = d.launch(d.guard.devFixture(d.env))
  assert.throws(() => d.guard.takeDevScreen(structuredClone(state.request)), /Unverified/)
  const check = d.guard.takeDevScreen(state.request)
  assert.throws(() => d.guard.takeDevScreen(state.request), /Unverified/)
  check(structuredClone(state.request))
  check(structuredClone(state.request))
  assert.throws(() => check(structuredClone(state.request)), /Unverified/)
  state.started()
  assert.throws(() => state.started(), /Unverified/)
})

test('a dev launch without its permit, or with any other launch input, is refused', () => {
  for (const env of [{ AG_DEV_EVIDENCE: '1' }, { AG_DEV_EVIDENCE: '0' }, { AG_DEV_EVIDENCE: '1', HOME: 'x' }])
    assert.throws(() => policy.launchOptions('electron', { env }, noop), /Unverified/)
  for (const fault of devFaults) {
    const d = devTier()
    const value = d.options()
    fault(value)
    const state = d.launch(d.guard.devFixture(d.env), value)
    assert.throws(() => d.guard.takeDevScreen(state.request)(structuredClone(state.request)), /Unverified/)
  }
  for (const change of [
    d => d.add(d.shell, 'other electron'),
    d => d.add(d.entry, 'rebuilt review entry'),
    d => d.add(d.boot, 'other bootstrap'),
    d => (d.server.listening = false)
  ]) {
    const d = devTier()
    const state = d.launch(d.guard.devFixture(d.env))
    const check = d.guard.takeDevScreen(state.request)
    check(structuredClone(state.request))
    change(d)
    assert.throws(() => check(structuredClone(state.request)), /Unverified/)
  }
  for (const [fault, error] of [
    [d => (d.env.AG_SHIPPED = 'E:\\qa\\runtime'), /Unverified/],
    [d => (d.env.AG_DEV_EVIDENCE = '0'), /Unverified/],
    [d => (d.env.NODE_OPTIONS = '--require=x'), /parent settings/],
    [d => (d.env.ELECTRON_RUN_AS_NODE = '1'), /parent settings/],
    [d => (d.env.AG_DEV_EVIDENCE_OUT = 'E:/qa/evidence/vi-dev-after'), /Unverified/],
    [d => d.add(win32.join(d.out, 'old.png'), 'png'), /Unverified/],
    [d => (d.proc.argv = [...d.proc.argv.slice(0, 2), '--hub']), /Unverified/],
    [d => d.proc.argv.push('--customer'), /Unverified/],
    [d => (d.proc.platform = 'darwin'), /Unverified/],
    [d => d.proc.execArgv.push('--inspect'), /Unverified/],
    [d => d.add(d.shell, 'unreviewed electron'), /Unverified/],
    [d => d.disk.delete(d.entry), /Unverified/]
  ]) {
    const d = devTier()
    fault(d)
    assert.throws(() => d.guard.devFixture(d.env), error)
  }
  for (const patch of [
    { id: 'e'.repeat(32) },
    { home: 'E:\\qa\\ag-shell-abc123' },
    { data: 'E:\\qa\\desktop\\.tmp-native\\dev\\ag-shell-abc123\\AG Desktop' }
  ]) {
    const d = devTier()
    assert.throws(() => d.launch(d.guard.devFixture(d.env), d.options(), patch), /Unverified/)
  }
  const d = devTier()
  d.local.origin = false
  assert.throws(() => d.launch(d.guard.devFixture(d.env)), /Unverified/)
  // The English run has exactly two launches, each after the previous shutdown.
  const e = devTier()
  const fixture = e.guard.devFixture(e.env)
  const first = e.launch(fixture)
  assert.throws(() => e.launch(fixture), /Unverified/)
  e.guard.takeDevScreen(first.request)
  assert.throws(() => fixture.finish(), /Unverified/)
})

test('a dev permit cannot satisfy packaged verification', () => {
  const d = devTier()
  const state = d.launch(d.guard.devFixture(d.env))
  assert.throws(() => d.guard.takeScreen(state.request), /Unverified/)
  const marked = { ...state.request, env: { ...state.request.env, AG_SCREEN_FIXTURE: 'f'.repeat(32) } }
  assert.throws(() => d.guard.takeScreen(marked), /Unverified/)
  assert.throws(() => d.guard.takeDevScreen(marked), /Unverified/)
  // The packaged attempt neither consumed nor widened the dev permit.
  const check = d.guard.takeDevScreen(state.request)
  assert.throws(() => check(structuredClone(marked)), /Unverified/)
  assert.throws(() => assertPackagedEnvironment({ AG_DEV_EVIDENCE: '1' }), /Dev evidence/)
  assert.throws(() => assertPackagedEnvironment({ AG_DEV_EVIDENCE_OUT: 'E:\\qa' }), /Dev evidence/)
  assertPackagedEnvironment({ AG_SHIPPED: 'E:\\qa\\runtime' })
  for (const receipt of [{ tier: 'dev' }, { schema: 'ag-dev-evidence/1', tier: 'packaged' }])
    assert.throws(() => assertPackagedReceipt(receipt), /Dev evidence/)
})

test('packaged launches without their permit are still refused', () => {
  const id = 'f'.repeat(32)
  for (const env of [
    { AG_SCREEN_FIXTURE: id },
    { AG_SCREEN_FIXTURE: id, AG_SHIPPED: 'E:\\qa\\runtime' },
    { AG_SCREEN_FIXTURE: id, AG_DEV_EVIDENCE: '1' }
  ])
    assert.throws(() => policy.launchOptions('electron', { env }, noop), /Unverified/)
  assert.throws(() => takeScreen({ env: { AG_SCREEN_FIXTURE: id } }), /Unverified/)
  const d = devTier()
  assert.throws(() => d.guard.takeScreen(d.options()), /Unverified/)
})

test('a dev launch is owned by the launcher and stopped with exit and drain, never a signal', async () => {
  const d = devTier(['--vi'])
  const fixture = d.guard.devFixture(d.env)
  const state = d.launch(fixture)
  const real = createRequire(import.meta.url)
  const policyModule = { exports: {} }
  compileFunction(readFileSync(new URL('playwright-policy.cjs', import.meta.url), 'utf8'), [
    'module',
    'require',
    '__dirname'
  ])(
    policyModule,
    name => (name === './screen-launch.mjs' ? d.guard : real(name)),
    'E:\\qa\\desktop\\tests\\lab'
  )
  const launcherModule = { exports: {} }
  const modules = {
    'node:async_hooks': real('node:async_hooks'),
    'node:crypto': real('node:crypto'),
    'node:util': real('node:util'),
    'node:path': { win32 },
    './playwright-owner.cjs': real('./playwright-owner.cjs'),
    './playwright-policy.cjs': policyModule.exports
  }
  runInNewContext(readFileSync(new URL('playwright-launcher.cjs', import.meta.url), 'utf8'), {
    module: launcherModule,
    process: { env: {} },
    require: name => modules[name],
    console: { error: noop }
  })
  const driver = launcherModule.exports
  const child = Object.assign(new EventEmitter(), {
    pid: 9,
    stdio: [],
    killed: false,
    exitCode: null,
    signalCode: null,
    signals: 0,
    kill() {
      this.signals++
      return true
    },
    stop() {
      this.exitCode = 0
      this.emit('exit', 0, null)
      this.emit('close', 0, null)
    }
  })
  let spawns = 0
  const hooks = { added: 0, removed: 0, add: () => hooks.added++, remove: () => hooks.removed++ }
  const spawn = (file, args, options) => {
    spawns++
    assert.equal(file, d.shell)
    assert.deepEqual(options.env, state.request.env)
    assert.ok(options.shell === false && options.detached === false)
    return child
  }
  const call = {
    command: d.shell,
    args: ['--inspect=0', '--remote-debugging-port=0', ...state.request.args],
    env: { ...state.request.env },
    stdio: 'pipe',
    shell: false,
    onExit: noop
  }
  const raw = {
    async launch() {
      await Promise.resolve()
      driver.launchProcess(call, spawn, hooks)
      assert.throws(() => driver.launchProcess(call, spawn, hooks), /unowned/)
      return { process: () => child, close: async () => child.stop() }
    }
  }
  const profile = electronProfile()
  const app = await profile.launch(() => driver.launch('electron', raw, state.request), state)
  assert.equal(app.process(), child)
  assert.equal(spawns, 1)
  assert.equal(hooks.added, 1)
  // The permit is spent: neither a retry nor a copy can launch again.
  await assert.rejects(driver.launch('electron', raw, state.request), /Unverified/)
  await profile.close()
  assert.deepEqual([child.exitCode, child.signals, hooks.removed, spawns], [0, 0, 1, 1])
  fixture.finish()
})
