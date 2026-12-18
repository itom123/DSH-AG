// No launcher, Electron, Host, OS actions or sockets. The journal is confined
// to an in-memory filesystem, IPC double and process-local event emitter.
import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import { posix, win32 } from 'node:path'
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
