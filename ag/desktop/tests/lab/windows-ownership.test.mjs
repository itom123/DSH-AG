// Run directly, with file reads only. No driver, executable, UI or service.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import { exerciseWindows, nativePicker, requireOwnedReview, requireWindowsLab } from './windows.mjs'
import { closeReview, finishReview, reviewEndpoint, reviewPage, verifyPdfViewer } from './review-owner.mjs'
import { hostScope } from './owned-process-host.mjs'
import { observeReaderHost } from './reader-host.mjs'

const source = name => readFileSync(join(import.meta.dirname, name), 'utf8')
const never = new Promise(() => {})
class Clock {
  timers = new Map()
  setTimeout(fn, ms) {
    this.timers.set(fn, ms)
    return fn
  }
  clearTimeout(fn) {
    this.timers.delete(fn)
  }
  fire(ms) {
    const due = [...this.timers].filter(([, time]) => time === ms)
    assert.ok(due.length)
    for (const [fn] of due) {
      this.timers.delete(fn)
      fn()
    }
  }
}

for (const name of [
  'window',
  'review',
  'workflow',
  'package-layout',
  'package-chat',
  'package-groups',
  'package-command'
]) {
  test(name + ' refuses before stack setup or package import', () => {
    assert.throws(() => requireWindowsLab(name, {}), /BLOCKED/)
    assert.throws(() => requireWindowsLab(name, { AG_PACKAGED_TEST: 'fixture' }), /override/)
    const packaged = name.startsWith('package-')
    const text = source(packaged ? name + '.mjs' : 'run.mjs')
    const gate = text.indexOf(packaged ? "requireWindowsLab('" + name + "')" : 'requireWindowsLab(name)')
    assert.ok(gate >= 0 && gate < text.indexOf('await import('))
    assert.doesNotMatch(text.slice(0, gate), /from '(?!node:|\.\/windows\.mjs)/)
    if (packaged) {
      assert.throws(() => requireOwnedReview(), /no owned offline attachment/)
      const ownedGate = text.indexOf('requireOwnedReview()')
      assert.ok(ownedGate > gate && ownedGate < text.indexOf('await import('))
    }
  })
}

test('manual-only modes never consult the supplied window or click a trigger', async () => {
  const unavailable = new Proxy(
    {},
    {
      get() {
        assert.fail('access to an external object')
      }
    }
  )
  assert.throws(
    () => requireWindowsLab('workflow', { AG_CHECK_READER: '1', AG_TEST_READER_ID: 'fixture' }),
    /UNSUPPORTED: external reader/
  )
  assert.throws(() => requireWindowsLab('review', { AG_CHECK_DIALOGS: '1' }), /UNSUPPORTED: native/)
  assert.throws(() => requireWindowsLab('unknown', {}), /BLOCKED/)
  assert.throws(() => nativePicker(unavailable, unavailable), /UNSUPPORTED/)
  await assert.rejects(exerciseWindows(unavailable, unavailable, unavailable), /UNSUPPORTED/)
  for (const name of ['frame', 'dialog', 'reader', 'launcher-smoke']) {
    const body = source(name + '.ps1')
      .replace(/^#.*$/gm, '')
      .trim()
    assert.match(body, /^throw '(?:UNSUPPORTED|BLOCKED): [^'\n]+'$/)
  }
})

test('the endpoint must be a unique complete loopback announcement', () => {
  const ws = 'ws://127.0.0.1:9876/devtools/browser/00000000-1111-2222-3333-444444444444'
  const line = 'DevTools listening on ' + ws
  assert.equal(reviewEndpoint('log\n' + line + '\r\n'), ws)
  for (const bad of [
    '',
    line + '\n' + line,
    line + '?redirect',
    line.replace('9876', '90000'),
    line.replace('127.0.0.1', 'example.test')
  ])
    assert.throws(() => reviewEndpoint(bad), /endpoint/)
})

function fakeChild() {
  // A second, unrelated object deliberately has the same synthetic number.
  return Object.assign(new EventEmitter(), {
    pid: 23,
    exitCode: null,
    signalCode: null,
    killed: false,
    connected: true
  })
}
function setup() {
  const clock = new Clock()
  const expected = 'file:///fixture/resources/app.asar/ui/index.html'
  const child = fakeChild()
  const page = Object.assign(new EventEmitter(), { url: () => expected, isClosed: () => false })
  const site = Object.assign(new EventEmitter(), {
    isConnected: () => true,
    contexts: () => [{ pages: () => [page] }]
  })
  return { clock, expected, child, page, site, ms: 42 }
}
function complete({ child, page }, code = 0, signal = null) {
  page.emit('close')
  child.exitCode = code
  child.signalCode = signal
  child.emit('exit', code, signal)
  child.emit('close', code, signal)
}
function retired({ clock, page, child, site }) {
  assert.equal(clock.timers.size, 0)
  for (const emitter of [page, child, site]) assert.deepEqual(emitter.eventNames(), [])
}

for (const mode of ['close', 'reopen', 'electron']) {
  test('prearmed synchronous shutdown for ' + mode, async () => {
    const f = setup()
    const unrelated = fakeChild()
    assert.equal(f.child.pid, unrelated.pid)
    assert.equal(reviewPage(f.site, f.expected), f.page)
    await closeReview({
      ...f,
      site: mode === 'electron' ? undefined : f.site,
      reopen: mode === 'reopen',
      request() {
        if (mode === 'reopen') f.child.emit('message', { type: 'reopen' })
        complete(f)
        return true
      }
    })
    retired(f)
    assert.equal(unrelated.exitCode, null)
    assert.deepEqual(unrelated.eventNames(), [])
  })
}
for (const [name, alter] of Object.entries({
  'prior zero exit': f => (f.child.exitCode = 0),
  'disconnected owner': f => (f.child.connected = false),
  'closed page': f => (f.page.isClosed = () => true),
  'same suffix under different root': f => (f.page.url = () => 'file:///elsewhere/ui/index.html'),
  'multiple contexts': f => (f.site.contexts = () => [{}, {}]),
  'multiple pages': f => (f.site.contexts = () => [{ pages: () => [f.page, f.page] }]),
  'replacement page': f => (f.site.contexts = () => [{ pages: () => [setup().page] }])
})) {
  test('zero dispatch on ' + name, async () => {
    const f = setup()
    alter(f)
    let calls = 0
    await assert.rejects(closeReview({ ...f, request: () => calls++ }), /Review|review/)
    assert.equal(calls, 0)
    retired(f)
  })
}

for (const [name, request, error] of [
  [
    'throw',
    () => {
      throw Error('rejected')
    },
    /rejected/
  ],
  [
    'explicitly refused request',
    f => {
      complete(f)
      return false
    },
    /not acknowledged/
  ],
  ['missing request receipt', f => complete(f), /not acknowledged/],
  [
    'rejected command followed by zero exit',
    f => {
      complete(f)
      return Promise.reject(Error('rejected'))
    },
    /rejected/
  ],
  [
    'late transport close',
    f => {
      f.site.emit('disconnected')
      complete(f)
    },
    /transport/
  ],
  [
    'IPC loss',
    f => {
      f.child.emit('disconnect')
      complete(f)
    },
    /IPC/
  ],
  [
    'crash',
    f => {
      f.page.emit('crash')
      complete(f)
    },
    /crashed/
  ],
  ['missing reopen', f => complete(f), /acknowledgment/],
  [
    'unsolicited reopen',
    f => {
      f.child.emit('message', { type: 'reopen' })
      complete(f)
    },
    /Unexpected/
  ],
  ['signal', f => complete(f, null, 'fixture'), /exit/],
  ['nonzero exit', f => complete(f, 3), /exit/],
  ['child error', f => f.child.emit('error', Error('fixture')), /fixture/]
]) {
  test('rejects ' + name, async () => {
    const f = setup()
    await assert.rejects(
      closeReview({ ...f, request: () => request(f), reopen: name === 'missing reopen' }),
      error
    )
    retired(f)
  })
}
for (const mode of ['reversed', 'duplicate exit', 'duplicate close', 'late reopen', 'refused reopen']) {
  test('review rejects ' + mode, async () => {
    const f = setup()
    await assert.rejects(
      closeReview({
        ...f,
        reopen: mode.endsWith('reopen'),
        request() {
          if (mode === 'reversed') f.child.emit('close', 0, null)
          if (mode === 'refused reopen') f.child.emit('message', { type: 'reopen' })
          complete(f)
          if (mode === 'duplicate exit') f.child.emit('exit', 0, null)
          if (mode === 'duplicate close') f.child.emit('close', 0, null)
          if (mode === 'late reopen') f.child.emit('message', { type: 'reopen' })
          return mode !== 'refused reopen'
        }
      }),
      /review|Review/
    )
    retired(f)
  })
}

for (const missing of ['command', 'page', 'exit', 'streams']) {
  test('one deadline also bounds missing ' + missing, async () => {
    const f = setup()
    const result = closeReview({
      ...f,
      request() {
        if (missing !== 'page') f.page.emit('close')
        if (missing !== 'exit') f.child.emit('exit', 0, null)
        if (missing !== 'streams') f.child.emit('close', 0, null)
        if (missing === 'command') return never
      }
    })
    f.clock.fire(42)
    await assert.rejects(result, /unconfirmed/)
    complete(f)
    retired(f)
  })
}

test('a browser rejection and a stalled cleanup still attempt the application stop and veto publication', async () => {
  const clock = new Clock()
  const calls = []
  const result = finishReview(
    [
      () => {
        throw Error('browser')
      },
      () => calls.push('app'),
      () => never
    ],
    42,
    clock
  )
  await Promise.resolve()
  clock.fire(42)
  await assert.rejects(result, error => error instanceof AggregateError && error.errors.length >= 2)
  assert.deepEqual(calls, ['app'])
  assert.equal(clock.timers.size, 0)
})

test('an explicit cleanup refusal vetoes publication after all attempts', async () => {
  let attempted = false
  await assert.rejects(
    finishReview([
      () => false,
      () => {
        attempted = true
      }
    ]),
    /cleanup incomplete/
  )
  assert.ok(attempted)
})

test('workflow and sample publication follow application and stack teardown', () => {
  const run = source('run.mjs')
  assert.match(run, /await withStack\([^]*?await publish\(\)/)
  const win = source('window.mjs')
  assert.match(win, /await workflowScenario\([^]*?await stop\(\)\s+return result/)
  assert.match(win, /await stop\(\)\s+return async \(\) => \{[^]*?'sample.json'[^]*?'desktop.json'/)
  assert.match(win, /main = app\.process\(\)[^]*?await app\.firstWindow\(/)
  assert.match(win, /current\.process\(\) === child/)
  assert.doesNotMatch(win, /Notepad|AG_TEST_READER_ID|powershell\.exe/i)
})

for (const mode of [
  'confirmed',
  'already open',
  'duplicate',
  'reused target',
  'trigger failed',
  'refused',
  'wrong destruction',
  'still listed',
  'late click'
]) {
  test('PDF viewer ' + mode, async () => {
    const clock = new Clock()
    const expected = 'file:///fixture/meeting.pdf'
    const target = { targetId: 'viewer', type: 'page', url: expected }
    const client = new EventEmitter()
    const started = Promise.withResolvers()
    const click = Promise.withResolvers()
    const closed = []
    let detached = false
    let entries =
      mode === 'already open' ? [target] : mode === 'reused target' ? [{ ...target, url: 'about:blank' }] : []
    client.detach = async () => {
      detached = true
    }
    client.send = async (method, params) => {
      if (method === 'Target.setDiscoverTargets') return {}
      if (method === 'Target.getTargets') return { targetInfos: entries }
      assert.equal(method, 'Target.closeTarget')
      closed.push(params.targetId)
      client.emit('Target.targetDestroyed', {
        targetId: mode === 'wrong destruction' ? 'other' : target.targetId
      })
      if (mode !== 'still listed') entries = []
      started.resolve()
      return { success: mode !== 'refused' }
    }
    const proof = verifyPdfViewer(
      client,
      expected,
      () => {
        if (mode === 'trigger failed') throw Error('trigger')
        entries = mode === 'duplicate' ? [target, { ...target, targetId: 'other' }] : [target]
        if (mode === 'late click') {
          started.resolve()
          return click.promise
        }
      },
      42,
      clock
    )
    if (mode === 'wrong destruction' || mode === 'late click') {
      await started.promise
      clock.fire(42)
    }
    if (mode === 'confirmed') await proof
    else await assert.rejects(proof, /PDF|trigger/)
    click.resolve()
    await Promise.resolve()
    assert.equal(detached, true)
    assert.deepEqual(client.eventNames(), [])
    assert.equal(clock.timers.size, 0)
    assert.deepEqual(
      closed,
      ['confirmed', 'refused', 'wrong destruction', 'still listed'].includes(mode) ? ['viewer'] : []
    )
  })
}

const ready = { type: 'ready', url: 'http://127.0.0.1:9876' }
function reader(mode) {
  const clock = new Clock()
  const child = fakeChild()
  const sent = []
  const direct = hostScope(clock).spawn(() => child)
  child.send = (message, reply) => {
    sent.push(message.type)
    if (message.type === 'init' && mode !== 'startup deadline')
      child.emit('message', mode === 'bad start' ? { type: 'failure' } : ready)
    if (message.type === 'stop') {
      if (mode === 'throw') throw Error('rejected')
      if (mode === 'refused') return false
      if (mode === 'callback error') reply(Error('rejected'))
      else if (mode !== 'no reply' && mode !== 'late callback') reply(null)
      if (mode !== 'missing acknowledgment') child.emit('message', { type: 'stopped' })
      if (mode === 'duplicate acknowledgment') child.emit('message', { type: 'stopped' })
      if (mode !== 'missing disconnect') {
        child.connected = false
        child.emit('disconnect')
      }
      child.exitCode = mode === 'nonzero' ? 2 : 0
      child.signalCode = mode === 'signal' ? 'fixture' : null
      if (mode !== 'missing exit') child.emit('exit', child.exitCode, child.signalCode)
      if (mode !== 'missing close') child.emit('close', 0, null)
      if (mode === 'late callback') reply(null)
      return true
    }
    reply(null)
    return true
  }
  return { owner: observeReaderHost(direct, clock), clock, child, sent }
}

for (const mode of [
  'normal',
  'bad start',
  'startup deadline',
  'refused',
  'throw',
  'callback error',
  'missing acknowledgment',
  'late callback',
  'missing disconnect',
  'prior acknowledgment',
  'duplicate acknowledgment',
  'missing exit',
  'missing close',
  'no reply',
  'signal',
  'nonzero',
  'prior exit',
  'disconnect',
  'lifetime deadline'
]) {
  test('reader owner ' + mode, async () => {
    const { owner, clock, child, sent } = reader(mode)
    const startup = owner.start({ type: 'init' })
    if (mode === 'startup deadline') clock.fire(60000)
    const failedStart = ['bad start', 'startup deadline'].includes(mode)
    if (failedStart) await assert.rejects(startup, /startup|deadline/)
    else assert.deepEqual(await startup, ready)
    const [stale] = clock.timers.keys()
    if (mode === 'prior acknowledgment') child.emit('message', { type: 'stopped' })
    if (mode === 'prior exit') child.emit('exit', 0, null)
    if (mode === 'disconnect') {
      child.connected = false
      child.emit('disconnect')
    }
    if (mode === 'lifetime deadline') clock.fire(300000)
    const stop = owner.stop()
    assert.equal(stop, owner.stop())
    if (mode === 'missing close') {
      await Promise.resolve()
      clock.fire(15000)
    }
    if (mode === 'normal') await stop
    else if (mode === 'missing disconnect') await assert.rejects(stop, /Host exited before IPC disconnect/)
    else await assert.rejects(stop, /Host|rejected|child exit|stopped/)
    stale()
    assert.equal(
      sent.filter(type => type === 'stop').length,
      ['prior exit', 'disconnect', 'prior acknowledgment'].includes(mode) ? 0 : 1
    )
    assert.equal(clock.timers.size, 0)
    assert.equal(child.listenerCount('message'), 0)
  })
}

for (const mode of [
  'normal',
  'foreign',
  'missing',
  'pending',
  'late init',
  'late handshake',
  'duplicate delivery'
]) {
  test('nested Reader ownership: ' + mode, async () => {
    const clock = new Clock(),
      child = fakeChild(),
      hosts = hostScope(clock)
    let launch, late
    const direct = hosts.spawn(
      url => {
        launch = JSON.parse(new URL(url).searchParams.get('lab')).launch
        return child
      },
      undefined,
      { placeholder: 'absent' }
    )
    const reader = observeReaderHost(direct, clock)
    const requests = []
    child.send = (m, callback) => {
      requests.push(m.type)
      if (m.type === 'init') child.emit('message', ready)
      if (
        (mode === 'late init' && m.type === 'init') ||
        (mode === 'late handshake' && m.type === 'ag:connected')
      ) {
        late = callback
        return true
      }
      callback(null)
      if (m.type === 'stop') {
        if (mode === 'duplicate delivery') callback(null)
        const helpers = {
          launch: mode === 'foreign' ? 'other' : launch,
          clean: true,
          count: 0,
          pending: Number(mode === 'pending')
        }
        child.emit('message', { type: 'stopped', helpers: mode === 'missing' ? undefined : helpers })
        child.connected = false
        child.emit('disconnect')
        child.exitCode = 0
        child.emit('exit', 0, null)
        child.emit('close', 0, null)
      }
      return true
    }
    const start = reader.start({ type: 'init' })
    if (mode.startsWith('late')) {
      if (mode === 'late handshake') {
        for (let step = 0; !late && step < 20; step++) await Promise.resolve()
      }
      clock.fire(mode === 'late init' ? 60000 : 5000)
      await assert.rejects(start, /timed out|deadline/)
    } else await start
    const stop = reader.stop()
    if (mode === 'normal') {
      await stop
      await hosts.finish()
    } else {
      late?.(null)
      await assert.rejects(stop)
      await assert.rejects(hosts.finish())
      assert.throws(() => hosts.spawn(assert.fail), /unconfirmed/)
    }
    assert.equal(requests.filter(type => type === 'stop').length, 1)
    assert.equal(clock.timers.size, 0)
  })
}

test('reader scratch and module link are removed only after successful proof', () => {
  const migration = source('reader-migration.mjs')
  assert.match(
    migration,
    /hosts\.spawn\([^]*?placeholder:[^]*?observeReaderHost\(direct\)[^]*?owner = launch[^]*?launch\.start\(/
  )
  assert.match(migration, /await launch\.stop\(\)\s+if \(owner === launch\) owner = undefined/)
  assert.match(migration, /if \(\s*owner \|\|[^]*?await unlink\(link\)[^]*?await rm\(work,/)
  assert.match(
    migration,
    /await removeScratch\(\)[^]*?report\.shutdown[^]*?await writeFile\(process.env.AG_LAB_REPORT/
  )
  assert.doesNotMatch(
    migration.slice(migration.lastIndexOf('} catch (error) {')),
    /unlink\(|\brm\(|removeScratch\(/
  )
})

// Execute only the scratch predicate with synthetic file identities and inert
// recorders. No module loader, live filesystem, or process object in the realm.
for (const mode of [
  'confirmed',
  'pending',
  'replaced root',
  'replaced junction',
  'wrong target',
  'directory',
  'unlink refused'
]) {
  test('scratch barrier ' + mode, async () => {
    const code = source('reader-migration.mjs').match(/async function removeScratch\(\) \{[^]*?\n\}/)[0]
    const temp = '/fixture'
    const work = temp + '/agh-reader-abc123'
    const runtime = work + '/runtime'
    const link = runtime + '/node_modules'
    const shared = '/modules'
    const calls = []
    const original = { dev: 1, ino: 2 }
    const originalLink = { dev: 1, ino: 3 }
    const result = runInNewContext('(' + code + ')()', {
      work,
      temp,
      runtime,
      link,
      shared,
      original,
      originalLink,
      owner: mode === 'pending',
      dirname: posix.dirname,
      basename: posix.basename,
      lstat: path =>
        path === link
          ? { dev: 1, ino: mode === 'replaced junction' ? 17 : 3, isSymbolicLink: () => mode !== 'directory' }
          : { dev: 1, ino: mode === 'replaced root' ? 18 : 2, isDirectory: () => true },
      realpath: path => (path === link ? (mode === 'wrong target' ? '/other' : shared) : path),
      unlink(path) {
        if (mode === 'unlink refused') throw Error('refused')
        calls.push(['unlink', path])
      },
      rm: path => calls.push(['remove', path])
    })
    if (mode === 'confirmed') await result
    else await assert.rejects(result, /unconfirmed|refused/)
    assert.deepEqual(
      calls,
      mode === 'confirmed'
        ? [
            ['unlink', link],
            ['remove', work]
          ]
        : []
    )
  })
}

test('studio frame retains the supplied page handle and verifies normal state after restore', () => {
  const frame = source('studio-frame.mjs')
  assert.match(frame, /--record-window[^]*?throw Error\('UNSUPPORTED:/)
  assert.match(frame, /await app\.browserWindow\(tab\)/)
  assert.match(frame, /!win\.isDestroyed\(\) && win\.isNormal\(\)/)
  assert.doesNotMatch(frame, /getAllWindows\(|getNativeWindowHandle\(|powershell\.exe|execFile/)
})
