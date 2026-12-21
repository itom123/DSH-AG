// Only synthetic objects and clocks. The journal runs with in-memory fs
// and a fake child_process module. Never import a live lab or its bootstrap.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import vm from 'node:vm'
import {
  bounded,
  closeElectron,
  closeFixture,
  electronProfile,
  crashMain,
  mainProcess,
  watchElectron,
  waitChild,
  labEnvironment
} from './owned-process.mjs'
import { ownPipes } from './playwright-owner.cjs'
import { observeHelpers } from './owned-process-nested.mjs'
import { hostScope } from './owned-process-host.mjs'
import { isolatedHostHome } from './isolated-host-home.mjs'
import { lockScope } from './owned-process-lock.mjs'
import { verifyFinal, hostRunning, hostEnded } from './lifecycle-owner.mjs'

class Clock {
  timers = new Set()
  setTimeout(fn) {
    this.timers.add(fn)
    return fn
  }
  clearTimeout(fn) {
    this.timers.delete(fn)
  }
  fire() {
    const [callback] = this.timers
    assert.ok(callback)
    this.timers.delete(callback)
    callback()
  }
}

class Child extends EventEmitter {
  pid = 701
  exitCode = null
  signalCode = null
  killed = false
  connected = true
  signals = []
  messages = []
  send(value, done) {
    this.messages.push(value.type)
    done(null)
    return true
  }
  kill(value) {
    this.signals.push(value)
    this.killed = true
    return true
  }
  reply(type) {
    this.emit('message', { type })
  }
  disconnect() {
    this.connected = false
    this.emit('disconnect')
  }
  end(code = 0, signal = null) {
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
  }
  close(code = this.exitCode, signal = this.signalCode) {
    this.emit('close', code, signal)
  }
}

function mainChild() {
  const child = new Child()
  child.stdio = []
  ownPipes(child, { clock: new Clock(), failed() {}, exited() {}, retire() {} })
  return child
}

const clean = { code: 0, signal: null }
const sourceText = name => readFileSync(join(import.meta.dirname, name), 'utf8')
const journalSource = sourceText('host-journal.cjs')
let sequence = 0
function journalFixture(scenario = 'normal') {
  const files = new Map()
  const children = []
  const fs = {
    writeFileSync(file, data, { flag }) {
      if (flag === 'wx') assert.equal(files.has(file), false)
      files.set(file, (files.get(file) ?? '') + data)
    },
    readFileSync: file => files.get(file)
  }
  const cp = {
    spawn(command, args) {
      const child = new Child()
      children.push({ command, args, child })
      return child
    }
  }
  const builtins = {
    'node:child_process': cp,
    'node:path': win32,
    'node:crypto': {
      createHmac,
      randomUUID: () => 'launch-' + ++sequence,
      randomBytes: () => Buffer.alloc(32, sequence)
    },
    'node:module': { syncBuiltinESMExports() {} },
    'node:fs': fs
  }
  const module = { exports: {} }
  const main = Object.assign(new EventEmitter(), { platform: 'win32', env: {} })
  vm.runInNewContext(journalSource, { module, process: main, require: name => builtins[name] })
  const journal = module.exports
  const config = {
    root: 'C:\\lab',
    data: 'C:\\lab\\profile',
    file: 'C:\\lab\\receipt',
    shipped: 'C:\\lab\\runtime',
    source: 'file:///C:/lab/main.mjs',
    guard: 'file:///C:/lab/guard.mjs',
    scenario
  }
  const proof = journal.launch(config)
  proof.bind(result => result === clean)
  const { node, profiles, entry } = JSON.parse(proof.env.AG_LAB_JOURNAL)
  const cwd = win32.join(profiles, 'a'.repeat(64))
  const opts = {
    cwd,
    env: { DSH_HOME: cwd },
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  }
  const snapshots = []
  Object.assign(main.env, proof.env, { SHELL: 'forbidden', Node_Options: 'forbidden' })
  const observe = (source = config.source) =>
    journal.observeHosts(source, (child, id, launch) => {
      const row = { id, launch, messages: [], exit: null }
      snapshots.push(row)
      child.on('message', ({ type }) => {
        if (['ready', 'failed'].includes(type)) row.messages.push({ type })
      })
      child.on('exit', (code, signal) => {
        row.exit = { code, signal }
      })
    })
  const spawn = (changes = {}, command = node, args = ['--expose-internals', entry]) =>
    cp.spawn(command, args, { ...opts, ...changes })
  return { files, config, journal, proof, node, entry, opts, snapshots, observe, spawn, main, children, cp }
}

function ordinary(child) {
  child.send({ type: 'init' }, () => {})
  child.reply('ready')
  child.send({ type: 'stop' }, () => {})
  child.reply('stopped')
  child.disconnect()
  child.end()
  child.close()
}

function settled(child, clock) {
  assert.equal(clock.timers.size, 0)
  for (const name of ['message', 'disconnect', 'exit', 'close'])
    assert.equal(child.listenerCount(name), Number(!!child.labCompletion && ['exit', 'close'].includes(name)))
  child.emit('error', Error('late transport error'))
}

export function ownershipChecks(test) {
  test('environment excludes inherited choices, account, shell and loader settings', () => {
    const env = labEnvironment('fixture', {
      Ag_Desktop_Host_Env: 'login-shell-interactive',
      NODE_OPTIONS: 'forbidden',
      SHELL: 'forbidden',
      HOME: 'personal',
      USERPROFILE: 'personal',
      AG_SHIPPED: 'elsewhere'
    })
    assert.equal(env.AG_DESKTOP_HOST_ENV, '')
    assert.equal(env.USERPROFILE, 'fixture')
    assert.doesNotMatch(JSON.stringify(env), /login-shell|forbidden|personal|elsewhere/)
  })

  test('exit starts a separate drain bound and queued callbacks cannot dispatch', async () => {
    const clock = new Clock(),
      first = new Child(),
      other = new Child()
    assert.equal(first.pid, other.pid)
    const done = waitChild(first, 5, clock)
    const [queued] = clock.timers
    first.end()
    assert.equal(clock.timers.has(queued), false)
    queued()
    first.close()
    assert.deepEqual(await done, clean)
    queued()
    assert.deepEqual(first.signals, [])
    assert.deepEqual(other.signals, [])
    settled(first, clock)
    await assert.rejects(waitChild(first, 5, clock))
  })
  for (const mode of [
    'close alone',
    'conflict',
    'duplicate close',
    'duplicate',
    'nonzero',
    'signal',
    'error',
    'late zero',
    'drain',
    'signalled',
    'no status'
  ]) {
    test('command rejects ' + mode + ' and retires listeners', async () => {
      const clock = new Clock(),
        child = new Child()
      const done = waitChild(child, 5, clock)
      const [queued] = clock.timers
      if (mode === 'error') child.emit('error', Error('failed'))
      if (mode === 'late zero') clock.fire()
      if (mode === 'signalled') child.killed = true
      if (mode === 'duplicate') child.end()
      if (mode !== 'close alone') {
        if (mode === 'signal') child.end(null, 'SIGTERM')
        else if (mode === 'no status') child.end(null, null)
        else child.end(mode === 'nonzero' ? 7 : 0)
      }
      if (mode === 'drain') clock.fire()
      else if (mode === 'conflict') child.close(7, null)
      else child.close(0, null)
      if (mode === 'duplicate close') child.close()
      queued()
      await assert.rejects(done)
      assert.deepEqual(child.signals, [])
      settled(child, clock)
    })
  }
  test('bounded removes its own timer on success and rejection', async () => {
    const clock = new Clock()
    assert.equal(await bounded(Promise.resolve(2), 1, 'test', clock), 2)
    await assert.rejects(bounded(Promise.reject(Error('refused')), 1, 'test', clock))
    assert.equal(clock.timers.size, 0)
  })
  for (const mode of [
    'clean',
    'no ack',
    'gone',
    'replaced',
    'transport',
    'timeout',
    'close only',
    'error',
    'signal'
  ]) {
    test('cooperative main shutdown ' + mode, async () => {
      const clock = new Clock(),
        child = mainChild(),
        other = new Child()
      let requests = 0
      const app = {
        process: () => child,
        async evaluate() {
          requests++
          if (mode === 'transport') throw Error('transport')
          return mode !== 'no ack'
        }
      }
      watchElectron(app)
      if (mode === 'gone') child.end()
      if (mode === 'replaced') app.process = () => other
      const closing = closeElectron(app, 1, clock)
      assert.equal(closing, closeElectron(app))
      if (mode === 'timeout') clock.fire()
      if (mode === 'close only') child.close(0, null)
      if (mode === 'error') child.emit('error', Error('transport'))
      if (mode === 'signal') child.end(null, 'SIGTERM')
      else child.end()
      if (mode !== 'close only') child.close()
      if (mode === 'clean') assert.deepEqual(await closing, clean)
      else await assert.rejects(closing)
      assert.equal(requests, ['gone', 'replaced'].includes(mode) ? 0 : 1)
      assert.deepEqual(child.signals, [])
      assert.deepEqual(other.signals, [])
      settled(child, clock)
    })
  }
  test('main identity cannot change or expire across the verification await', async () => {
    for (const mode of ['swapped', 'exited', 'mismatch']) {
      const child = mainChild(),
        other = new Child()
      const app = {
        process: () => child,
        async evaluate() {
          if (mode === 'swapped') app.process = () => other
          if (mode === 'exited') child.end()
          return mode === 'mismatch' ? 0 : child.pid
        }
      }
      await assert.rejects(mainProcess(app))
      await assert.rejects(crashMain(app, child))
      assert.deepEqual(child.signals, [])
      assert.deepEqual(other.signals, [])
    }
  })
  for (const mode of ['exact', 'refused', 'throw', 'timeout', 'exit 7', 'exit 0', 'wrong signal']) {
    test('direct main crash is single-use and exact: ' + mode, async () => {
      const child = mainChild(),
        clock = new Clock()
      const app = { process: () => child, evaluate: async () => child.pid }
      await assert.rejects(crashMain(app, child, 10, clock))
      assert.equal(await mainProcess(app), child)
      if (mode === 'refused') child.kill = () => false
      if (mode === 'throw')
        child.kill = () => {
          throw Error('refused')
        }
      const result = crashMain(app, child, 10, clock)
      if (mode === 'timeout') clock.fire()
      if (mode.startsWith('exit')) child.end(Number(mode.at(-1)))
      else child.end(null, mode === 'wrong signal' ? 'SIGTERM' : 'SIGKILL')
      child.close()
      if (mode === 'exact') assert.equal((await result).signal, 'SIGKILL')
      else await assert.rejects(result)
      await assert.rejects(crashMain(app, child, 10, clock))
      assert.ok(child.signals.length <= 1)
      settled(child, clock)
    })
  }
  for (const mode of [
    'clean',
    'no reply',
    'send error',
    'throw',
    'late send',
    'early disconnect',
    'exit first',
    'no disconnect',
    'duplicate',
    'wrong code',
    'timeout',
    'close only',
    'late zero',
    'error'
  ]) {
    test('direct Host ownership: ' + mode, async () => {
      const clock = new Clock(),
        hosts = hostScope(clock),
        child = new Child()
      const owner = hosts.spawn(() => child, 100)
      const ready = owner.start({ type: 'init' })
      child.reply('ready')
      await ready
      assert.throws(() => hosts.spawn(() => new Child(), 100))
      let callback
      if (mode === 'send error') child.send = (_, done) => done(Error('EPIPE'))
      if (mode === 'late send')
        child.send = (_, done) => {
          callback = done
        }
      if (mode === 'throw')
        child.send = () => {
          throw Error('EPIPE')
        }
      if (mode === 'early disconnect') child.disconnect()
      if (mode === 'exit first') child.end()
      if (mode === 'error') child.emit('error', Error('lost'))
      if (mode === 'late zero') clock.fire()
      const stopped = owner.stop()
      assert.equal(stopped, owner.stop())
      if (mode === 'timeout') for (const fn of [...clock.timers]) fn()
      if (mode !== 'no reply') child.reply('stopped')
      if (mode === 'duplicate') child.reply('stopped')
      if (mode !== 'no disconnect') child.disconnect()
      if (mode !== 'close only') child.end(mode === 'wrong code' ? 7 : 0)
      child.close()
      callback?.(null)
      if (mode === 'clean') {
        assert.deepEqual(await stopped, clean)
        await hosts.finish()
        assert.deepEqual(child.messages, ['init', 'stop'])
      } else {
        await assert.rejects(stopped)
        await assert.rejects(hosts.finish())
        assert.throws(() => hosts.spawn(() => new Child(), 10))
      }
      assert.deepEqual(child.signals, [])
      settled(child, clock)
    })
  }
  for (const [expected, code, pass] of [
    ['exit', 7, true],
    ['exit', 0, false],
    ['failed', 0, true],
    ['failed', 1, false],
    ['failed', 7, false]
  ]) {
    test('startup fixture ' + expected + ' exit ' + code, async () => {
      const child = new Child(),
        clock = new Clock(),
        hosts = hostScope(clock)
      const owner = hosts.spawn(() => child, 100)
      const first = owner.start({ type: 'init' }, expected)
      let stop
      if (expected === 'failed') {
        child.reply('failed')
        assert.equal((await first).type, 'failed')
        stop = owner.stop()
        assert.deepEqual(child.messages, ['init', 'stop'])
        child.reply('stopped')
      }
      child.disconnect()
      child.end(code)
      child.close()
      if (expected === 'exit') {
        await first
        assert.deepEqual(child.messages, ['init'])
        stop = owner.stop()
      }
      if (pass) {
        await stop
        await hosts.finish()
      } else {
        await assert.rejects(stop)
        await assert.rejects(hosts.finish())
      }
      settled(child, clock)
    })
  }
  for (const expected of ['ready', 'failed']) {
    for (const phase of ['premature', 'duplicate']) {
      test('direct Host ' + expected + ' rejects ' + phase + ' stopped', async () => {
        const child = new Child(),
          clock = new Clock(),
          hosts = hostScope(clock)
        const owner = hosts.spawn(() => child, 100)
        const start = owner.start({ type: 'init' }, expected)
        child.reply(expected)
        await start
        if (phase === 'premature') child.reply('stopped')
        const stop = owner.stop()
        child.reply('stopped')
        if (phase === 'duplicate') child.reply('stopped')
        child.disconnect()
        child.end()
        child.close()
        await assert.rejects(stop, phase === 'premature' ? /Premature/ : /Duplicate/)
        assert.deepEqual(child.messages, phase === 'premature' ? ['init'] : ['init', 'stop'])
        assert.deepEqual(child.signals, [])
        await assert.rejects(hosts.finish())
        assert.throws(() => hosts.spawn(assert.fail, 100), /unconfirmed/)
        settled(child, clock)
      })
    }
  }
  test('direct Host rollback cannot satisfy an ordinary start or release its slot', async () => {
    const child = new Child(),
      clock = new Clock(),
      hosts = hostScope(clock)
    const owner = hosts.spawn(() => child, 100)
    const start = owner.start({ type: 'init' })
    child.reply('failed')
    await assert.rejects(start, /startup outcome/)
    const stop = owner.stop()
    child.reply('stopped')
    child.disconnect()
    child.end()
    child.close()
    await assert.rejects(stop)
    assert.deepEqual(child.messages, ['init', 'stop'])
    assert.throws(() => hosts.spawn(assert.fail, 100), /unconfirmed/)
    settled(child, clock)
  })
  test('direct Host rollback cannot borrow a control write from the message API', async () => {
    const child = new Child(),
      clock = new Clock(),
      hosts = hostScope(clock)
    const owner = hosts.spawn(() => child, 100)
    const start = owner.start({ type: 'init' }, 'failed')
    assert.throws(() => owner.send({ type: 'init' }), /Reserved/)
    child.reply('failed')
    await start
    assert.throws(() => owner.send({ type: 'stop' }), /Reserved/)
    child.reply('stopped')
    child.disconnect()
    child.end()
    child.close()
    await assert.rejects(hosts.finish(), /Premature/)
    assert.deepEqual(child.messages, ['init'])
    settled(child, clock)
  })
  test('failed init cannot escape outer ownership or start the next profile', async () => {
    const clock = new Clock(),
      hosts = hostScope(clock),
      child = new Child()
    child.send = () => {
      throw Error('init failed')
    }
    const owner = hosts.spawn(() => child, 20)
    await assert.rejects(owner.start({ type: 'init' }))
    await assert.rejects(hosts.finish())
    assert.throws(() => hosts.spawn(() => new Child(), 10))
    settled(child, clock)
  })

  test('journal binds the exact launch and separates repeated synthetic process numbers', () => {
    const f = journalFixture('baseline')
    f.observe()
    assert.deepEqual(f.main.env, {})
    ordinary(f.spawn())
    ordinary(f.spawn())
    assert.equal(f.children[0].args[1], f.config.guard)
    f.main.emit('exit', 0)
    assert.equal(f.proof.confirm(clean, f.snapshots), 2)
    assert.throws(() => f.proof.confirm(clean, f.snapshots))
    const other = f.journal.launch(f.config)
    other.bind(result => result === clean)
    assert.throws(() => other.confirm(clean, f.snapshots))
    assert.doesNotMatch(f.files.get(f.config.file), /C:\\|AG_LAB|DSH_HOME/)
  })
  for (const mode of [
    'command',
    'argument',
    'prefix',
    'shell',
    'detached',
    'loader',
    'ipc',
    'cwd',
    'source',
    'extra helper',
    'active',
    'unrelated'
  ]) {
    test('journal refuses before dispatch: ' + mode, () => {
      const f = journalFixture()
      if (mode === 'source') return assert.throws(() => f.observe('file:///wrong'))
      f.observe()
      const mutate = {
        command: () => f.spawn({}, 'node'),
        argument: () => f.spawn({}, f.node, ['--expose-internals', 'other/host.mjs']),
        prefix: () => f.spawn({}, f.node, ['--import', 'other', '--expose-internals', f.entry]),
        shell: () => f.spawn({ shell: true }),
        detached: () => f.spawn({ detached: true }),
        loader: () => f.spawn({ env: { ...f.opts.env, Node_Options: 'bad' } }),
        ipc: () => f.spawn({ stdio: 'ignore' }),
        cwd: () => f.spawn({ cwd: 'other' }),
        'extra helper': () => f.spawn({ timeout: 20 }),
        active: () => f.spawn(),
        unrelated: () => f.spawn({}, f.node, ['other.mjs'])
      }
      if (mode === 'active') f.spawn()
      assert.throws(mutate[mode])
      assert.equal(f.children.length, Number(mode === 'active'))
    })
  }
  for (const mode of [
    'no disconnect',
    'unstopped',
    'no request',
    'duplicate',
    'late error',
    'partial',
    'code',
    'close only',
    'wrong close',
    'truncated',
    'corrupt',
    'wrong main',
    'wrong snapshot',
    'wrong phase',
    'snapshot missing',
    'snapshot stale',
    'snapshot empty',
    'snapshot conflict'
  ]) {
    test('journal cannot certify ' + mode, () => {
      const f = journalFixture('baseline')
      f.observe()
      const child = f.spawn()
      child.send({ type: 'init' }, () => {})
      child.reply('ready')
      if (mode !== 'no request') child.send({ type: 'stop' }, () => {})
      if (mode !== 'unstopped') child.reply('stopped')
      if (mode !== 'no disconnect') child.disconnect()
      if (mode !== 'close only') child.end(mode === 'code' ? 7 : 0)
      if (mode === 'duplicate') child.end()
      if (mode !== 'partial') child.close(mode === 'wrong close' ? 1 : 0, null)
      if (mode === 'late error') child.emit('error', Error('late'))
      if (mode !== 'wrong phase') f.main.emit('exit', 0)
      if (mode === 'truncated') f.files.set(f.config.file, '')
      if (mode === 'corrupt')
        f.files.set(f.config.file, f.files.get(f.config.file).replace('ready', 'failed'))
      if (mode === 'wrong snapshot') f.snapshots[0].id++
      if (mode === 'snapshot empty') f.snapshots.length = 0
      if (mode === 'snapshot stale') f.snapshots[0].launch = 'foreign'
      if (mode === 'snapshot conflict') f.snapshots[0].exit.code = 7
      const main = mode === 'wrong main' ? { code: 9, signal: null } : clean
      assert.throws(() => f.proof.confirm(main, mode === 'snapshot missing' ? undefined : f.snapshots))
      assert.throws(() => f.proof.confirm(clean, f.snapshots))
    })
  }
  for (const mode of [
    'exact',
    'numeric',
    'different',
    'wrong index',
    'no disconnect',
    'spontaneous',
    'stopped'
  ]) {
    test('recovery crash distinguishes ' + mode, () => {
      const f = journalFixture('main'),
        observer = f.observe(),
        child = f.spawn()
      child.send({ type: 'init' }, () => {})
      child.reply('ready')
      if (mode === 'different') {
        assert.throws(() => observer.crash(new Child()))
        return assert.deepEqual(child.signals, [])
      }
      if (mode === 'stopped') {
        child.send({ type: 'stop' }, () => {})
        return assert.throws(() => observer.crash(child))
      }
      if (mode !== 'spontaneous') assert.equal(observer.crash(child), 1)
      if (mode !== 'no disconnect') child.disconnect()
      if (mode === 'numeric') child.end(7)
      else child.end(null, 'SIGKILL')
      child.close()
      f.main.emit('exit', 0)
      if (mode === 'exact') assert.equal(f.proof.confirm(clean, f.snapshots, [1]), 1)
      else assert.throws(() => f.proof.confirm(clean, f.snapshots, mode === 'wrong index' ? [2] : [1]))
    })
  }
  test('the journal refuses a repeated stop before it reaches the transport', () => {
    const f = journalFixture()
    f.observe()
    const child = f.spawn()
    child.send({ type: 'init' }, () => {})
    child.reply('ready')
    child.send({ type: 'stop' }, () => {})
    assert.throws(() => child.send({ type: 'stop' }, () => {}))
    assert.deepEqual(child.messages, ['init', 'stop'])
  })
  for (const scenario of ['main', 'profile']) {
    for (const mode of [
      'confirmed',
      'no stop',
      'unsolicited code 1',
      'code 1',
      'missing init callback',
      'missing stop callback',
      'duplicate init callback',
      'late stop callback',
      'duplicate stopped',
      'wrong close',
      'wrong report',
      'no snapshot exit',
      'wrong owner'
    ]) {
      test('journal rollback ' + scenario + ' requires separate witnesses: ' + mode, () => {
        const f = journalFixture(scenario)
        const child = new Child()
        const callbacks = {}
        child.send = ({ type }, done) => {
          callbacks[type] = done
          return true
        }
        f.cp.spawn = () => child
        f.observe()
        f.spawn()
        child.send({ type: 'init' }, () => {})
        if (mode !== 'missing init callback') callbacks.init(null)
        child.reply('failed')
        if (!['no stop', 'unsolicited code 1'].includes(mode)) {
          child.send({ type: 'stop' }, () => {})
          if (mode === 'duplicate init callback') callbacks.init(null)
          else if (!['missing stop callback', 'late stop callback'].includes(mode)) callbacks.stop(null)
        }
        child.reply('stopped')
        if (mode === 'duplicate stopped') child.reply('stopped')
        child.disconnect()
        if (mode === 'late stop callback') callbacks.stop(null)
        child.end(mode.endsWith('code 1') ? 1 : 0)
        child.close(mode === 'wrong close' ? 1 : child.exitCode)
        f.main.emit('exit', 0)
        if (mode === 'wrong report') f.snapshots[0].messages[0].type = 'ready'
        if (mode === 'no snapshot exit') f.snapshots[0].exit = null
        const main = mode === 'wrong owner' ? { ...clean } : clean
        if (mode === 'confirmed') assert.equal(f.proof.confirm(main, f.snapshots), 1)
        else assert.throws(() => f.proof.confirm(main, f.snapshots))
        assert.throws(() => f.proof.confirm(clean, f.snapshots))
      })
    }
  }
  for (const scenario of ['normal', 'screen', 'terminal', 'baseline', 'exit']) {
    test('journal rollback cannot establish readiness for ' + scenario, () => {
      const { journal } = journalFixture()
      const child = new Child()
      let invalid = false,
        complete = false
      journal.observeProtocol(
        child,
        { id: 1, steps: [] },
        () => (invalid = true),
        () => (complete = true),
        scenario
      )
      child.send({ type: 'init' }, () => {})
      child.reply('failed')
      child.send({ type: 'stop' }, () => {})
      child.reply('stopped')
      child.disconnect()
      child.end()
      child.close()
      assert.ok(complete && invalid)
    })
  }
  for (const phase of ['Premature', 'Duplicate', 'Late']) {
    test('journal identifies the first invalid stopped event as ' + phase, () => {
      const { journal } = journalFixture()
      const child = new Child()
      const faults = []
      const row = { id: 1, steps: [] }
      let completions = 0
      journal.observeProtocol(
        child,
        row,
        error => faults.push(error?.message),
        () => completions++,
        'main'
      )
      child.send({ type: 'init' }, () => {})
      child.reply('failed')
      const stop = () => child.send({ type: 'stop' }, () => {})
      if (phase === 'Premature') {
        child.reply('stopped')
        assert.throws(stop, /Refused/)
        assert.deepEqual(child.messages, ['init'])
      } else {
        stop()
        if (phase === 'Duplicate') child.reply('stopped')
        else child.exitCode = 0
      }
      child.reply('stopped')
      assert.equal(faults[0], phase + ' Host stopped')
      child.disconnect()
      child.end()
      child.close()
      child.close(1)
      assert.equal(completions, 1)
      assert.equal(row.close.code, 0)
    })
  }
  test('recovery cannot reuse the expected exit-7 exception on a later spawn', () => {
    const f = journalFixture('exit')
    f.observe()
    for (let i = 0; i < 2; i++) {
      const child = f.spawn()
      child.send({ type: 'init' }, () => {})
      child.disconnect()
      child.end(7)
      child.close()
    }
    assert.throws(() => f.spawn())
    f.main.emit('exit', 0)
    assert.throws(() => f.proof.confirm(clean, f.snapshots))
  })
  test('lifecycle requires unique instances, exact exits and the matching final snapshot', () => {
    const host = {
      launch: 'fresh',
      instances: ['a', 'b'],
      receipts: ['a', 'b'].map(instance => ({
        instance,
        complete: true,
        exit: clean,
        close: clean,
        steps: ['init', 'ready', 'stop', 'stopped', 'disconnect']
      })),
      pids: [7, 7],
      exits: [{ instance: 'a', pid: 7, ...clean }]
    }
    const final = { host, phase: 'exit:0', pid: 8 }
    assert.ok(hostEnded(final, 'a'))
    assert.ok(hostRunning(final, 'b'))
    assert.equal(hostRunning(final, 'unknown'), false)
    const verify = value => verifyFinal(value, 'fresh', { pid: 8 }, clean)
    assert.throws(() => verify(final))
    host.exits.push({ instance: 'b', pid: 7, ...clean })
    verify(final)
    for (const change of [
      { launch: 'old' },
      { receipts: [] },
      { receipts: [host.receipts[0], host.receipts[0]] },
      ...[
        { invalid: true },
        { close: null },
        { complete: false },
        { steps: ['init', 'failed', 'stop', 'stopped', 'disconnect'] },
        { steps: ['init', 'ready', 'stop', 'stopped'] }
      ].map(change => ({ receipts: [host.receipts[0], { ...host.receipts[1], ...change }] })),
      { instances: ['a', 'a'] },
      { exits: [host.exits[0], host.exits[0]] },
      { pids: [8, 7] },
      { exits: [host.exits[0], { instance: 'b', pid: 7, code: null, signal: 'SIGTERM' }] }
    ])
      assert.throws(() => verify({ ...final, host: { ...host, ...change } }))
    assert.throws(() => verify({ ...final, phase: 'quit:0' }))
    assert.throws(() => verifyFinal(final, 'fresh', { pid: 8 }, { code: 7, signal: null }))
  })
  test('isolated Host home needs one canonical digest directory and both untouched locks', async () => {
    const base = join('lab', 'harness')
    const id = 'a'.repeat(64)
    const home = join(base, id)
    const pair = [id + '.host-main-v1', id + '.host']
    const valid = [id, ...pair]
    const select = (entries, fault, target) =>
      isolatedHostHome(base, {
        readdir: async path => {
          assert.equal(path, base)
          return [...entries]
        },
        realpath: async path => (path === target && fault === 'redirect' ? 'other' : path),
        lstat: async path => ({
          isDirectory: () => [base, home].includes(path) && !(path === target && fault === 'link'),
          isFile: () =>
            pair.some(name => path === join(base, name)) && !(path === target && fault === 'link'),
          size: Number(path === target && fault === 'nonempty'),
          nlink: path === target && fault === 'hard link' ? 2 : 1
        })
      })
    assert.equal(await select([...pair, id]), home)
    for (const entries of [
      [],
      [id],
      [id, pair[0]],
      [id, pair[1]],
      [id, pair[0], 'b'.repeat(64) + '.host'],
      [...valid, 'other'],
      [...valid, 'b'.repeat(64)],
      ...['-journal', '-wal', '-shm'].map(suffix => [...valid, pair[1] + suffix])
    ])
      await assert.rejects(select(entries))
    for (const name of [id.toUpperCase(), id.slice(1), 'g'.repeat(64)])
      await assert.rejects(select([name, name + '.host', name + '.host-main-v1']), /One isolated Host home/)
    for (const target of [base, home])
      for (const mode of ['link', 'redirect']) await assert.rejects(select(valid, mode, target))
    for (const name of pair)
      for (const mode of ['link', 'hard link', 'nonempty'])
        await assert.rejects(select(valid, mode, join(base, name)))
  })
  for (const mode of ['clean', 'early', 'nonzero', 'timeout', 'close alone', 'write error']) {
    test('nested lock release ' + mode, async () => {
      const helpersClock = new Clock(),
        helpers = lockScope(helpersClock),
        child = new Child()
      child.stdout = new EventEmitter()
      child.stdin = new EventEmitter()
      let writes = 0
      child.stdin.end = () => {
        writes++
        if (mode === 'write error') child.stdin.emit('error', Error('write failed'))
        if (mode === 'timeout') return
        if (mode !== 'close alone') child.end(mode === 'nonzero' ? 5 : 0)
        child.close(0, null)
      }
      const lock = helpers.lock(
        (_cmd, _args, opts) => {
          assert.equal(opts.windowsHide, true)
          assert.equal(opts.shell, false)
          return child
        },
        'fixture',
        'home',
        { SystemRoot: 'C:\\fake' }
      )
      child.stdout.emit('data', 'locked\r\n')
      const release = await lock
      if (mode === 'early') {
        child.end()
        child.close()
      }
      const done = release()
      assert.equal(release(), done)
      await Promise.resolve()
      if (mode === 'timeout') helpersClock.fire()
      if (mode === 'clean') {
        await done
        await helpers.finish()
      } else {
        await assert.rejects(done)
        await assert.rejects(helpers.finish())
        assert.throws(() => helpers.available())
      }
      assert.equal(writes, Number(mode !== 'early'))
      assert.deepEqual(child.signals, [])
      settled(child, helpersClock)
    })
  }

  for (const mode of [
    'clean',
    'open',
    'exit only',
    'bad status',
    'different',
    'blocked shell',
    'duplicate',
    'error'
  ]) {
    test('nested MCP observer rejects incomplete or unrelated work: ' + mode, () => {
      const starts = [],
        events = [],
        child = new Child()
      const proto = {
        spawn(opts) {
          starts.push(opts.file)
          return 0
        }
      }
      const observer = observeHelpers(proto, { work: 'fixture', node: 'node' }, e => events.push(e))
      const opts = {
        file: 'node',
        args: [
          'node',
          join(import.meta.dirname, 'mcp-search-fixture.mjs'),
          join('fixture', 'solo.jsonl'),
          join('fixture', 'solo.trace.jsonl')
        ]
      }
      if (mode === 'different' || mode === 'blocked shell') {
        if (mode === 'different') opts.args[2] = join('other', 'solo.jsonl')
        else opts.shell = true
        assert.throws(() => proto.spawn.call(child, opts))
        assert.equal(starts.length, 0)
      } else {
        proto.spawn.call(child, opts)
        if (mode === 'error') child.emit('error', Error('failed'))
        if (mode !== 'open') child.end(mode === 'bad status' ? 7 : 0)
        if (mode === 'duplicate') child.end()
        if (!['open', 'exit only'].includes(mode)) child.close()
      }
      const sealed = observer.seal()
      assert.equal(sealed.clean, mode === 'clean')
      const before = events.length
      assert.throws(() => proto.spawn.call(new Child(), opts))
      if (mode === 'open') {
        child.end()
        child.close()
      }
      assert.equal(events.length, before)
      assert.deepEqual(child.signals, [])
    })
  }
  for (const mode of ['armed', 'unarmed', 'wrong status', 'wrong operation']) {
    test('local speech requires a unique, deliberately cancelled synthesis: ' + mode, async () => {
      const child = new Child(),
        proto = {
          spawn() {
            return 0
          }
        }
      const observer = observeHelpers(proto, { speech: 'speech' })
      proto.spawn.call(child, {
        file: 'speech',
        args: mode === 'wrong operation' ? ['speech', '--voices'] : ['speech']
      })
      if (mode === 'wrong operation') return assert.throws(() => observer.armAbort())
      if (mode !== 'unarmed') observer.armAbort()
      child.emit('error', Object.assign(Error('abort'), { code: 'ABORT_ERR' }))
      child.end(null, mode === 'wrong status' ? 'SIGINT' : 'SIGTERM')
      child.close()
      if (mode === 'armed') {
        await observer.drain()
        observer.restore()
      } else await assert.rejects(observer.drain())
    })
  }
  for (const mode of ['clean', 'missing', 'wrong launch', 'pending', 'dropped start', 'bad exit']) {
    test('Host cannot outrun helper receipt: ' + mode, async () => {
      const clock = new Clock(),
        hosts = hostScope(clock),
        child = new Child()
      let launch
      const owner = hosts.spawn(
        url => {
          launch = JSON.parse(new URL(url).searchParams.get('lab')).launch
          return child
        },
        100,
        { work: 'fixture', node: 'node' }
      )
      const started = owner.start({ type: 'init' })
      child.reply('ready')
      await started
      if (mode !== 'dropped start')
        child.emit('message', { type: 'lab:helpers', launch, count: 1, pending: 1 })
      if (mode !== 'pending') child.emit('message', { type: 'lab:helpers', launch, count: 1, pending: 0 })
      const done = hosts.finish()
      const helpers = {
        launch: mode === 'wrong launch' ? 'other' : launch,
        count: 1,
        pending: 0,
        clean: mode !== 'bad exit'
      }
      child.emit('message', { type: 'stopped', helpers: mode === 'missing' ? undefined : helpers })
      child.disconnect()
      child.end()
      child.close()
      if (mode === 'clean') await done
      else await assert.rejects(done)
      settled(child, clock)
    })
  }
  for (const mode of ['normal', 'empty', 'missing', 'conflict', 'transport']) {
    test('recovery snapshot barrier: ' + mode, async () => {
      // Isolate the actual close method. None of the probe's imports run.
      const source = sourceText('recovery-ui.mjs')
      const start = source.indexOf('  async close() {', source.indexOf('class Shell {'))
      const method = source.slice(start, source.indexOf('\n}', start))
      let requests = 0
      const shell = vm.runInNewContext('new class {' + method + '}', {
        bounded: async promise => promise,
        ProbeFailure: Error,
        closeElectron: async () => {
          requests++
          if (mode === 'transport') throw Error('transport lost')
          return clean
        }
      })
      shell.app = { evaluate: async () => 0 }
      shell.run = { unconfirmed: true, sessions: [], report: { findings: [] } }
      shell.records = async () => []
      shell.hosts = async () => (mode === 'empty' ? [] : [{ id: 1 }])
      shell.dialogs = async () => {
        if (mode === 'missing') throw Error('snapshot lost')
        return []
      }
      shell.proof = {
        confirm() {
          if (mode === 'conflict') throw Error('conflict')
        }
      }
      if (mode === 'normal') await shell.close()
      else await assert.rejects(shell.close())
      await shell.close()
      assert.equal(requests, 1)
      assert.equal(shell.run.unconfirmed, mode !== 'normal')
    })
  }
  test('early setup failure still awaits the original Host before cleanup', async () => {
    const clock = new Clock(),
      hosts = hostScope(clock),
      child = new Child()
    const owner = hosts.spawn(() => child, 100)
    const first = owner.start({ type: 'init' })
    child.reply('ready')
    await first
    let released = false
    const cleanup = hosts.finish().then(() => {
      released = true
    })
    child.reply('stopped')
    child.disconnect()
    child.end()
    await Promise.resolve()
    assert.equal(released, false)
    child.close()
    await cleanup
    assert.equal(released, true)
    assert.deepEqual(child.messages, ['init', 'stop'])
    settled(child, clock)
  })
  test('login probes and inherited Host choices remain off at the lab boundary', () => {
    const probe = sourceText('host-environment-probe.mjs')
    assert.match(probe, /optIn: new Set\(\)/)
    assert.match(probe, /shell: \(\) => undefined/)
    assert.match(sourceText('parity-actions-kit.mjs'), /environment: \[\]/)
    for (const file of [
      'managed-ui',
      'managed-web',
      'search-choice',
      'search-choice-web',
      'paused-links',
      'reader-migration',
      'voice-boundary'
    ]) {
      const text = sourceText(file + '.mjs')
      assert.match(text, /hosts\.spawn\(/)
      assert.match(text, /'--import',\s*preload,/)
      if (file === 'reader-migration') assert.match(text, /await hosts\.finish\(\)\s+await removeScratch\(\)/)
      else assert.ok(text.lastIndexOf('await hosts.finish()') < text.lastIndexOf('await rm('))
      assert.match(text, /await hosts\.finish\(\)/)
    }
  })
  test('two nested starts cannot share one child and one terminal event', () => {
    const proto = { spawn: () => 0 }
    const child = new Child()
    const observer = observeHelpers(proto, { speech: 'speech' })
    const options = { file: 'speech', args: ['speech'] }
    proto.spawn.call(child, options)
    assert.throws(() => proto.spawn.call(child, options))
    child.end()
    child.close()
    assert.equal(observer.seal().clean, false)
  })
  test('no missing, borrowed or pre-existing Playwright completion can own another child', async () => {
    const a = mainChild(),
      b = new Child()
    assert.throws(() => watchElectron({ process: () => b }), /Unowned/)
    b.labCompletion = a.labCompletion
    assert.throws(() => watchElectron({ process: () => b }), /Unowned/)
    assert.throws(() => ownPipes(b, {}), /Reused/)
    a.end()
    a.close()
    assert.deepEqual(await a.labCompletion, clean)
    assert.throws(() => watchElectron({ process: () => a }), /fresh/)
  })

  for (const mode of [
    'normal',
    'drain error',
    'late close',
    'request rejected',
    'missing callback',
    'nonzero',
    'duplicate close',
    'replaced'
  ]) {
    test('Electron profile barrier: ' + mode, async () => {
      const clock = new Clock(),
        child = mainChild()
      const profile = electronProfile(clock)
      const request = Promise.withResolvers()
      let calls = 0
      const app = {
        process: () => child,
        close() {
          calls++
          return request.promise
        }
      }
      await profile.launch(() => app)
      const done = profile.close()
      assert.equal(profile.close(), done)
      await Promise.resolve()
      assert.equal(calls, 1)
      child.end(mode === 'nonzero' ? 1 : 0)
      await assert.rejects(profile.launch(assert.fail), /unresolved/)
      if (mode === 'drain error') child.emit('error', Error('late stream failure'))
      if (mode === 'replaced') app.process = () => new Child()
      if (mode === 'late close') clock.fire()
      child.close()
      if (mode === 'duplicate close') child.close()
      if (mode === 'request rejected') request.reject(Error('transport'))
      else if (mode === 'missing callback') clock.fire()
      else request.resolve()
      if (mode === 'normal') {
        await done
        assert.equal(profile.close(), undefined)
      } else {
        await assert.rejects(done)
        request.resolve()
        await assert.rejects(profile.close())
        await assert.rejects(profile.launch(assert.fail), /unresolved/)
      }
      assert.equal(clock.timers.size, 0)
      assert.deepEqual(child.signals, [])
    })
  }
  test('a delayed launch result after a failed close cannot reach the caller', async () => {
    const entering = Promise.withResolvers()
    const profile = electronProfile()
    const startup = profile.launch(() => entering.promise)
    await assert.rejects(profile.close(), /unconfirmed/)
    const child = mainChild()
    entering.resolve({ process: () => child })
    await assert.rejects(startup, /retired/)
    child.end()
    child.close()
    await assert.rejects(profile.launch(assert.fail), /unresolved/)
    assert.deepEqual(child.signals, [])
  })
  test('a rejected launch before a returned app reserves the profile', async () => {
    const profile = electronProfile()
    await assert.rejects(
      profile.launch(async () => {
        throw Error('incomplete launch')
      })
    )
    await assert.rejects(profile.close(), /unconfirmed/)
    await assert.rejects(profile.launch(assert.fail), /unresolved/)
  })
  for (const mode of ['clean', 'callback error', 'timeout', 'throw after callback']) {
    test('fixture cleanup: ' + mode, async () => {
      const clock = new Clock()
      let callback,
        closed = false
      const done = closeFixture(
        {
          close(fn) {
            callback = fn
          },
          closeAllConnections() {
            assert.equal(typeof callback, 'function')
            closed = true
            if (mode === 'throw after callback') {
              callback()
              throw Error('incomplete')
            }
          }
        },
        clock
      )
      if (mode === 'timeout') clock.fire()
      callback(mode === 'callback error' ? Error('incomplete') : null)
      if (mode === 'clean') await done
      else await assert.rejects(done, /incomplete|unconfirmed/)
      assert.ok(closed)
      assert.equal(clock.timers.size, 0)
    })
  }
  for (const mode of [
    'duplicate init',
    'rejected write',
    'delayed callback',
    'late disconnect',
    'failed without stopped'
  ]) {
    test('journal callback and status join: ' + mode, () => {
      const f = journalFixture('profile')
      const callbacks = []
      f.cp.spawn = () => {
        const child = new Child()
        child.send = (_, done) => {
          callbacks.push(done)
          return mode !== 'rejected write'
        }
        return child
      }
      f.observe()
      const child = f.spawn()
      child.send({ type: 'init' }, () => {})
      callbacks[0](null)
      if (mode === 'failed without stopped') {
        child.reply('failed')
        child.disconnect()
        child.end(1)
      } else {
        child.reply('ready')
        child.send({ type: 'stop' }, () => {})
        if (mode === 'duplicate init') callbacks[0](null)
        else if (mode !== 'delayed callback') callbacks[1](null)
        child.reply('stopped')
        if (mode === 'late disconnect') child.end()
        child.disconnect()
        if (mode === 'delayed callback') callbacks[1](null)
        if (mode !== 'late disconnect') child.end()
      }
      child.close()
      f.main.emit('exit', 0)
      assert.throws(() => f.proof.confirm(clean, f.snapshots))
    })
  }
  test('current failed Host without stopped cannot release a direct profile', async () => {
    const child = new Child(),
      clock = new Clock(),
      hosts = hostScope(clock)
    const owner = hosts.spawn(() => child, 100)
    const start = owner.start({ type: 'init' }, 'failed')
    child.reply('failed')
    await start
    child.disconnect()
    child.end(1)
    child.close()
    await assert.rejects(hosts.finish())
    assert.throws(() => hosts.spawn(assert.fail, 100), /unconfirmed/)
    settled(child, clock)
  })
  for (const mode of ['done', 'missing', 'duplicate', 'refused', 'error']) {
    test('nested helper progress delivery at seal: ' + mode, () => {
      let notify
      const sent = []
      const callbacks = []
      const process = {
        connected: true,
        send(value, callback) {
          sent.push(value)
          callbacks.push(callback)
          return mode !== 'refused'
        }
      }
      const source = sourceText('owned-process-preload.mjs')
      const block = source.slice(source.indexOf('  const send = process.send'), source.lastIndexOf('}'))
      vm.runInNewContext(block, {
        ChildProcess: class {},
        process,
        policy: {},
        launch: 'bound',
        observeHelpers(_proto, _policy, fn) {
          notify = fn
          return { seal: () => ({ clean: true, count: 1, pending: 0 }) }
        }
      })
      notify({ count: 1, pending: 1 })
      notify({ count: 1, pending: 0 })
      callbacks[0](null)
      if (mode === 'duplicate') callbacks[0](null)
      else if (mode !== 'missing') callbacks[1](mode === 'error' ? Error('lost') : null)
      process.send({ type: 'stopped' })
      callbacks[1](null)
      assert.equal(sent[2].helpers.launch, 'bound')
      assert.equal(sent[2].helpers.clean, mode === 'done')
    })
  }
  for (const mode of ['clean', 'no close', 'late callback', 'duplicate stop']) {
    test('lifecycle bootstrap requires all Host receipts: ' + mode, () => {
      const source = sourceText('lifecycle-preload.cjs')
      const tap = source.slice(source.indexOf('function tapHost'), source.indexOf('function denyTerminal'))
      const host = { launch: 'fresh', instances: [], receipts: [], pids: [], ready: [], exits: [] }
      const child = new Child(),
        { journal } = journalFixture()
      let delayed
      if (mode === 'late callback')
        child.send = (value, callback) => {
          if (value.type === 'stop') delayed = callback
          else callback(null)
          return true
        }
      vm.runInNewContext(tap + '\ntapHost(child)', {
        crypto: { randomUUID: () => 'unique' },
        child,
        probe: { host },
        config: {},
        require: name => {
          assert.equal(name, './host-journal.cjs')
          return journal
        },
        now: () => 0
      })
      child.send({ type: 'init' }, () => {})
      child.reply('ready')
      child.send({ type: 'stop' }, () => {})
      child.reply('stopped')
      if (mode === 'duplicate stop') child.reply('stopped')
      child.disconnect()
      child.end()
      if (mode !== 'no close') child.close()
      delayed?.(null)
      const verify = () => verifyFinal({ pid: 8, phase: 'exit:0', host }, 'fresh', { pid: 8 }, clean)
      if (mode === 'clean') verify()
      else assert.throws(verify, /Missing main or Host/)
    })
  }
  test('the Reader placeholder never reaches the underlying executable path', () => {
    const proto = { spawn: assert.fail }
    const observer = observeHelpers(proto, { placeholder: 'absent' })
    assert.throws(
      () =>
        proto.spawn.call(new Child(), {
          file: 'absent',
          args: ['absent', '--voices']
        }),
      /unavailable/
    )
    assert.deepEqual(observer.seal(), { count: 0, pending: 0, clean: true })
  })
  test('native customer publication follows the last owned close, fixture close and scratch removal', () => {
    const driver = sourceText('electron-native.mjs')
    assert.match(driver, /profile\.launch\([^]*?app\.firstWindow\(/)
    assert.match(driver, /await observeCustomer\(\)\s+await close\(\)[^]*?await launch\(\)/)
    assert.match(
      driver,
      /publishScreen = await probe\.run\([^]*?await close\(\)[^]*?await closeFixture\(server\)[^]*?await rm\(home,[^]*?await publishScreen\(\)/
    )
    assert.match(sourceText('screens.mjs'), /return async \(\) => \{\s*await writeFile\([^]*?flag: 'wx'/)
    assert.doesNotMatch(driver, /app\.close\(\)\.catch/)
  })
  test('outer parity barrier keeps scratch and joins both independent closes on failure', async () => {
    const browserCalls = [],
      hostCalls = [],
      removed = []
    const source = sourceText('harness-page.mjs')
    const start = source.indexOf('    await finishReview(')
    const code = source.slice(start, source.indexOf('    assert.equal(dirname(home)', start))
    const { finishReview } = await import('./review-owner.mjs')
    const cleanup = (browser, host) =>
      vm.runInNewContext('(async () => {' + code + 'removed.push(true)})()', {
        finishReview,
        browser,
        host,
        removed,
        process: {}
      })
    const host = { close: () => hostCalls.push(1) }
    await assert.rejects(cleanup(undefined, undefined), /unconfirmed/)
    await assert.rejects(cleanup(undefined, host), /unconfirmed/)
    await assert.rejects(
      cleanup(
        {
          close() {
            browserCalls.push(1)
            throw Error('browser')
          }
        },
        host
      ),
      /incomplete/
    )
    assert.deepEqual([browserCalls.length, hostCalls.length, removed.length], [1, 2, 0])
    await cleanup({ close() {} }, host)
    assert.deepEqual(removed, [true])
  })
  test('the bound main exit cannot be substituted or consumed twice', async () => {
    let consume
    const child = mainChild()
    const app = { process: () => child, evaluate: async () => true }
    watchElectron(app, { bind: fn => (consume = fn) })
    const close = closeElectron(app, 10, new Clock())
    child.end()
    child.close()
    const exit = await close
    assert.equal(consume({ ...exit }), false)
    assert.equal(consume(exit), true)
    assert.equal(consume(exit), false)
  })
  test('restart has no self-report path and refuses before any launch', () => {
    const source = sourceText('client-state-restart.mjs')
    const preflight = source.slice(
      source.indexOf('function requireCrashObserver'),
      source.indexOf('const { default: playwright')
    )
    assert.throws(() => vm.runInNewContext(preflight, {}), /independent Host disconnect and exit/)
    assert.doesNotMatch(source, /readFile\(witness|pendingHosts|crashMain\(/)
  })
  test('recovery stops after an unconfirmed launch, before a second seed or language', async () => {
    const source = sourceText('recovery-ui.mjs')
    const start = source.indexOf('    for (const name of setup.scenarios)')
    const loop = source.slice(start, source.indexOf('\n  } catch (error) {', start))
    const calls = []
    const run = { unconfirmed: false, shell: { close: async () => {} } }
    const execute = vm.runInNewContext('(async () => {' + loop + '})', {
      run,
      lang: 'en',
      setup: { scenarios: ['main', 'profile'] },
      report: { scenarios: {} },
      mainScenario: async () => {
        calls.push('uncertain')
        run.unconfirmed = true
        throw Error('uncertain')
      },
      profileScenario: async () => calls.push('seed'),
      exitScenario: null,
      describe: () => ({}),
      console: { log() {} }
    })
    await execute()
    assert.deepEqual(calls, ['uncertain'])
    assert.match(source, /if \(!report\.exitConfirmed\) break/)
    assert.match(source, /if \(report\.exitConfirmed\) \{\s*await chmod/)
  })
}
