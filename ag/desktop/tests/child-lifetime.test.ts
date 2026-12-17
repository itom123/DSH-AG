// Pure emitters and a manual clock. These cases never create a ChildProcess.
import test from 'node:test'
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { watchChild, watchHost } from '../src/main/child-lifetime.ts'
import { readShell, PROBE_MARK, childEnvironment } from '../src/main/host-environment.ts'

class Stub extends EventEmitter {
  exitCode: number | null = null
  signalCode: string | null = null
  killed = false
  connected = true
  sends = 0
  signals = 0
  disconnects = 0
  stdout = Object.assign(new EventEmitter(), { destroy() {}, resume() {} })
  get child() {
    return this as unknown as ChildProcess
  }
  send(message: unknown, callback: (error: Error | null) => void) {
    assert.deepEqual(message, { type: 'stop' })
    this.sends++
    callback(null)
  }
  kill() {
    this.signals++
    return false
  }
  disconnect() {
    this.disconnects++
    this.connected = false
    this.emit('disconnect')
  }
  exit(code: number | null = 0, signal: string | null = null) {
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
  }
  close() {
    this.emit('close', this.exitCode, this.signalCode)
  }
}

test('an orderly Host requires its stop reply, exit and matching close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new Stub()
  const host = watchHost(child.child)
  const stopped = host.stop()
  assert.equal(stopped, host.stop())
  t.mock.timers.tick(11999)
  assert.equal(child.sends, 1)
  assert.equal(child.signals, 0)
  child.emit('message', { type: 'stopped' })
  child.disconnect()
  child.exit()
  let settled = false
  void stopped.then(() => (settled = true))
  await Promise.resolve()
  t.mock.timers.tick(2)
  assert.equal(settled, false)
  assert.equal(child.signals, 0)
  child.close()
  assert.equal(await stopped, true)
})

test('a Host can acknowledge rollback during send after reporting failed init', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new Stub()
  const host = watchHost(child.child)
  const writes: unknown[] = []
  child.send = (message, callback) => {
    writes.push(message)
    child.emit('message', { type: writes.length === 1 ? 'failed' : 'stopped' })
    callback(null)
  }
  host.lifetime.send({ type: 'init' })
  const stopped = host.stop()
  child.disconnect()
  child.exit()
  child.close()
  assert.equal(await stopped, true)
  assert.deepEqual(writes, [{ type: 'init' }, { type: 'stop' }])
})

test('Host shutdown rejects ambiguous receipts and transport failures even before a late zero', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const mode of [
    'none',
    'premature',
    'duplicate',
    'late',
    'send',
    'throw',
    'disconnect',
    'error',
    'close',
    'code',
    'signal',
    'mismatch'
  ]) {
    const child = new Stub()
    const host = watchHost(child.child)
    if (mode === 'send') child.send = (_, cb) => cb(Error('closed'))
    if (mode === 'throw')
      child.send = () => {
        throw Error('failed')
      }
    if (mode === 'disconnect') child.disconnect()
    if (mode === 'premature') child.emit('message', { type: 'stopped' })
    const stopped = host.stop()
    const reply = () => child.emit('message', { type: 'stopped' })
    if (mode !== 'none' && mode !== 'late') reply()
    if (mode === 'duplicate') reply()
    if (mode === 'error') child.emit('error', Error('closed'))
    if (mode === 'close') child.emit('close', 0, null)
    if (mode === 'signal') child.exit(null, 'SIGTERM')
    else child.exit(mode === 'code' ? 9 : 0)
    if (mode === 'late') reply()
    if (mode === 'mismatch') child.emit('close', 1, null)
    else child.close()
    t.mock.timers.tick(12000)
    assert.equal(await stopped, false, mode)
    assert.equal(child.signals, 0, mode)
    if (mode === 'disconnect' || mode === 'premature') assert.equal(child.sends, 0, mode)
  }
})

test('a late write callback cannot certify worker cleanup after close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const timely of [true, false]) {
    const child = new Stub()
    const lifetime = watchChild(child.child)
    let delivered!: (error: Error | null) => void
    child.send = (_, callback) => {
      delivered = callback
    }
    lifetime.arm(8000)
    lifetime.send({ type: 'stop' })
    if (timely) delivered(null)
    child.exit()
    child.close()
    delivered(null)
    t.mock.timers.tick(10000)
    assert.equal(await lifetime.done, timely)
    assert.equal(child.signals + child.disconnects, 0)
  }
})

test('a Host receipt following the exit status cannot certify a stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new Stub()
  const stopped = watchHost(child.child).stop()
  child.exitCode = 0
  child.emit('message', { type: 'stopped' })
  child.exit()
  child.close()
  assert.equal(await stopped, false)
  assert.equal(child.signals + child.disconnects, 0)
})

test('direct exit retires the stop timer even with inherited pipes and no close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new Stub()
  const lifetime = watchChild(child.child)
  lifetime.arm(8000)
  t.mock.timers.tick(7999)
  child.exit()
  t.mock.timers.tick(2000)
  lifetime.cancel()
  assert.equal(await lifetime.done, false)
  assert.equal(child.signals + child.disconnects, 0)
  child.close()
  assert.equal(await lifetime.done, false)
})

test('no delayed escalation on loss of authority, including status before event delivery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const mode of ['exit', 'code', 'signal', 'error', 'killed', 'disconnect', 'closed']) {
    const child = new Stub()
    const lifetime = watchChild(child.child)
    lifetime.arm(8000)
    if (mode === 'exit') child.exit()
    if (mode === 'code') child.exitCode = 0
    if (mode === 'signal') child.signalCode = 'SIGTERM'
    if (mode === 'error') child.emit('error', Error('lost'))
    if (mode === 'killed') child.killed = true
    if (mode === 'disconnect') child.disconnect()
    if (mode === 'closed') child.close()
    const before = child.disconnects
    t.mock.timers.tick(8000)
    t.mock.timers.tick(2000)
    lifetime.cancel()
    assert.equal(child.signals, 0, mode)
    assert.equal(child.disconnects, before, mode)
    assert.equal(await lifetime.done, false, mode)
  }
})

test('a refused stop cannot become successful or target a second child', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = new Stub()
  const second = new Stub()
  const host = watchHost(first.child)
  const other = watchChild(second.child)
  const stopped = host.stop()
  t.mock.timers.tick(12000)
  host.lifetime.cancel()
  first.emit('message', { type: 'stopped' })
  first.exit()
  first.close()
  second.exit()
  second.close()
  assert.equal(first.signals + first.disconnects, 1)
  assert.equal(await stopped, false)
  assert.equal(second.signals + second.disconnects, 0)
  assert.equal(await other.done, true)
})

test('shell failures stay bounded without assuming POSIX termination', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const mode of ['timeout', 'output-limit', 'aborted']) {
    const writer = new Stub()
    const cancel = new AbortController()
    const read = readShell(writer.child, cancel.signal, { timeoutMs: 1500, maxBytes: 4096 })
    if (mode === 'timeout') t.mock.timers.tick(1500)
    else if (mode === 'output-limit') writer.stdout.emit('data', Buffer.alloc(4097))
    else cancel.abort()
    let resolved = false
    void read.then(() => (resolved = true))
    t.mock.timers.tick(1999)
    await Promise.resolve()
    assert.equal(resolved, false)
    t.mock.timers.tick(1)
    assert.deepEqual(await read, { error: mode })
    assert.equal(writer.exitCode, null)
    writer.exit()
    writer.close()
    cancel.abort()
    t.mock.timers.tick(20000)
    assert.equal(writer.signals, process.platform === 'win32' ? 1 : 0)
    assert.equal(writer.disconnects, 0)
  }
})

test('shell exit before inherited output, overflow or abort cannot dispatch another stop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const mode of ['abort', 'overflow', 'timeout', 'signal', 'error']) {
    const child = new Stub()
    const controller = new AbortController()
    const result = readShell(child.child, controller.signal, { timeoutMs: 100, maxBytes: 16 })
    if (mode === 'signal') child.exit(null, 'SIGTERM')
    else if (mode === 'error') child.emit('error', Error('lost'))
    else child.exit()
    if (mode === 'abort') controller.abort()
    if (mode === 'overflow') child.stdout.emit('data', Buffer.alloc(17))
    t.mock.timers.tick(2100)
    assert.ok('error' in (await result), mode)
    assert.equal(child.signals + child.disconnects, 0, mode)
  }
})

test('a frame is available while the shell runs but does not certify its exit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const child = new Stub()
  const result = readShell(child.child, undefined)
  const mark = '\0' + PROBE_MARK + '\0'
  child.stdout.emit('data', Buffer.from(mark + 'PATH=/one\0' + mark))
  const frame = await result
  assert.ok('stdout' in frame)
  child.exit(1)
  child.close()
  assert.equal(await frame.finished, false)
  assert.equal(child.signals, 0)
})

test('a synthetic account needs explicit consent and a clean shell to import a frame', async () => {
  const mark = '\0' + PROBE_MARK + '\0'
  let runs = 0
  for (const mode of ['default', 'cancelled', 'failed', 'clean']) {
    const result = await childEnvironment({
      platform: 'darwin',
      profile: 'native',
      source: { HOME: '/synthetic', NODE_OPTIONS: 'blocked', OPENAI_API_KEY: 'blocked' },
      optIn: mode === 'default' ? new Set() : new Set(['login-shell']),
      signal: mode === 'cancelled' ? AbortSignal.abort() : undefined,
      cache: new Map(),
      io: {
        shell: () => '/bin/zsh',
        uid: () => 501,
        read: async path => (path === '/etc/shells' ? '/bin/zsh' : ''),
        stat: async path =>
          path === '/bin/zsh'
            ? { file: true, directory: false, socket: false, uid: 0, mode: 0o755, size: 1 }
            : undefined,
        names: async () => [],
        run: async (shell, args, env) => {
          runs++
          assert.equal(shell, '/bin/zsh')
          assert.deepEqual(args.slice(0, 2), ['-l', '-c'])
          assert.equal(env.NODE_OPTIONS, undefined)
          assert.equal(env.OPENAI_API_KEY, undefined)
          return {
            stdout: Buffer.from(mark + 'JAVA_HOME=/fake\0' + mark),
            finished: Promise.resolve(mode === 'clean')
          }
        }
      }
    })
    assert.equal(result.env.JAVA_HOME, mode === 'clean' ? '/fake' : undefined)
    assert.equal(result.env.OPENAI_API_KEY, undefined)
  }
  assert.equal(runs, 2)
})
