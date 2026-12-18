// Restart is a snapshot of acknowledged writes. The old packet can still arrive after dispose().
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  MemoryStore,
  PIN,
  assertNoLeaks,
  device,
  enrolAndSignIn,
  pair,
  settle,
  world
} from './sim/composed-rig.ts'

class FaultStore extends MemoryStore {
  block?: (value: Record<string, unknown>) => Promise<void>
  override async write(value: string) {
    await this.block?.(JSON.parse(value))
    await super.write(value)
  }
}

function barrier() {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}

async function ready() {
  const w = world()
  const store = new FaultStore()
  const desk = device(w, 'desk', store)
  const employee = w.server.addEmployee()
  await desk.controller.start()
  await pair(w, desk, employee)
  assert.deepEqual(await desk.controller.setInitialPin(PIN), { ok: true })
  await settle()
  const deviceId = desk.controller.status().device!.id
  return { w, desk, store, employee, deviceId, c: desk.controller }
}
const cancelled = { ok: false, code: 'CANCELLED' }
const unavailable = { ok: false, code: 'STORAGE_UNAVAILABLE' }
const ok = { ok: true }
const reject = async () => {
  throw new Error('synthetic private storage diagnostic')
}

for (const stage of ['request', 'response'] as const) {
  test('crash with a held PIN ' + stage + ' cannot displace the next session', async () => {
    const { w, desk, c, store, deviceId } = await ready()
    const held = w.net.hold('pin-signin', stage)
    const pending = c.signIn(PIN)
    await settle()
    assert.equal(desk.used['pin-signin'], 1)
    const disk = new MemoryStore()
    disk.value = store.value
    c.dispose()
    const next = device(w, 'desk', disk)
    await next.controller.start()
    const early = await next.controller.signIn(PIN)
    held.release()
    await pending
    await settle()
    assert.deepEqual(early, { ok: false, code: 'RETIREMENT_PENDING', retryAfterMs: 60_000 })
    assert.equal(next.used['pin-signin'], undefined)
    assert.equal(next.engine.isOpen, false)
    const duringRecovery = disk.record
    assert.equal(duringRecovery?.session, undefined)
    assert.ok(disk.record?.retirement?.quietUntil > 0)
    assert.equal(w.server.liveSessions(deviceId).length, 1)
    await w.clock.advance(59_999)
    assert.deepEqual(await next.controller.signIn(PIN), {
      ok: false,
      code: 'RETIREMENT_PENDING',
      retryAfterMs: 1
    })
    await w.clock.advance(1)
    assert.equal(w.server.liveSessions(deviceId).length, 0)
    assert.deepEqual(await next.controller.signIn(PIN), ok)
    const heldHash = createHash('sha256').update(disk.record?.session?.refreshToken).digest('hex')
    assert.deepEqual(
      w.server.liveSessions(deviceId).map(s => s.refreshHash),
      [heldHash]
    )
    assertNoLeaks(w, [desk, next], [PIN])
    next.controller.dispose()
  })
}

for (const stop of ['lock', 'signOut', 'cancelSignIn', 'suspend'] as const) {
  test(stop + ' during the challenge cancels immediately with no PIN or wait', async () => {
    const { w, desk, store, c } = await ready()
    const hold = w.net.hold('challenge', 'response')
    const pending = c.signIn(PIN)
    await settle()
    assert.equal(store.record?.retirement, undefined)
    await c[stop]()
    hold.release()
    assert.deepEqual(await pending, cancelled)
    if (stop === 'suspend') c.resume()
    await settle()
    assert.equal(desk.used['pin-signin'], undefined)
    assert.equal(store.record?.retirement, undefined)
    assert.deepEqual(await c.signIn(PIN), ok)
    assertNoLeaks(w, [desk], [PIN])
    c.dispose()
  })
}

test('signed PIN cannot leave while the final intent write is blocked, even across supersession', async () => {
  const { w, desk, store, c } = await ready()
  const gate = barrier()
  let writing = false
  store.block = async value => {
    if (value.retirement) {
      writing = true
      await gate.promise
    }
  }
  const pending = c.signIn(PIN)
  await settle()
  const pre = { writing, sent: !!desk.used['pin-signin'], open: desk.engine.isOpen }
  const locked = c.lock()
  const out = c.signOut()
  assert.equal(desk.engine.isOpen, false)
  gate.resolve()
  await Promise.all([locked, out])
  assert.deepEqual(pre, { writing: true, sent: false, open: false })
  assert.deepEqual(await pending, cancelled)
  assert.equal(desk.used['pin-signin'], undefined)
  assert.equal(store.record?.retirement, undefined)
  assert.equal(desk.phase(), 'signed_out')
  assert.deepEqual(await c.signIn(PIN), ok)
  assertNoLeaks(w, [desk], [PIN])
  c.dispose()
})

test('a delayed success after suspend and resume cannot reopen a session', async () => {
  const { w, desk, c, store, deviceId } = await ready()
  const hold = w.net.hold('pin-signin', 'response')
  const pending = c.signIn(PIN)
  await settle()
  c.suspend()
  c.resume()
  hold.release()
  assert.deepEqual(await pending, cancelled)
  await settle()
  assert.equal(store.record?.session, undefined)
  assert.equal(desk.engine.isOpen, false)
  assert.deepEqual(await c.signIn(PIN), { ok: false, code: 'RETIREMENT_PENDING', retryAfterMs: 60_000 })
  await w.clock.advance(60_000)
  assert.equal(w.server.liveSessions(deviceId).length, 0)
  assert.deepEqual(await c.signIn(PIN), ok)
  assertNoLeaks(w, [desk], [PIN])
  c.dispose()
})

test('a failed intent never sends a PIN or grants authority', async () => {
  const { w, desk, store, c } = await ready()
  store.block = reject
  assert.deepEqual(desk.keep(await c.signIn(PIN)), unavailable)
  assert.equal(desk.used['pin-signin'], undefined)
  assert.equal(desk.engine.isOpen, false)
  assert.equal(c.binding(), null)
  assertNoLeaks(w, [desk], [PIN, 'synthetic private storage diagnostic'])
  c.dispose()
})

test('write failure after a successful PIN preserves recovery intent and never opens', async () => {
  const { w, desk, store, c } = await ready()
  store.block = async record => {
    if (record.session) await reject()
  }
  assert.deepEqual(await c.signIn(PIN), unavailable)
  assert.equal(desk.used['pin-signin'], 1)
  assert.equal(
    desk.engine.calls.some(x => x.kind === 'open'),
    false
  )
  assert.ok(store.record?.retirement?.quietUntil > 0)
  assert.equal(store.record?.session, undefined)
  assertNoLeaks(w, [desk], [PIN])
  c.dispose()
})

test('lock while a session write is outstanding supersedes adoption and is durable', async () => {
  const { w, desk, store, c } = await ready()
  const gate = barrier()
  let committing = false
  store.block = async record => {
    if (record.session) {
      committing = true
      await gate.promise
    }
  }
  const pending = c.signIn(PIN)
  await settle()
  assert.ok(committing)
  const locked = c.lock()
  assert.equal(desk.engine.isOpen, false)
  gate.resolve()
  await locked
  await settle()
  assert.deepEqual(await pending, cancelled)
  assert.equal(
    desk.engine.calls.some(x => x.kind === 'open'),
    false
  )
  assert.equal(store.record?.session, undefined)
  assert.equal(desk.phase(), 'locked')
  assertNoLeaks(w, [desk], [PIN])
  c.dispose()
})

for (const action of ['lock', 'signOut', 'disconnect'] as const) {
  test(
    'failed ' + action + ' persistence gates locally and never dispatches or restores an old grant',
    async () => {
      const { w, desk, store, c } = await ready()
      assert.deepEqual(await c.signIn(PIN), ok)
      await settle()
      store.block = reject
      const result = c[action]()
      assert.equal(desk.engine.isOpen, false)
      await settle()
      assert.deepEqual(await result, unavailable)
      assert.equal(desk.used[action === 'signOut' ? 'signout' : action], undefined)
      assert.equal(c.binding(), null)
      c.dispose()
      const next = device(w, 'desk', store)
      await next.controller.start()
      assert.equal(next.engine.isOpen, false)
      assertNoLeaks(w, [desk, next], [PIN])
      next.controller.dispose()
    }
  )
}

test('a failed lock send-intent cannot authorize the signed lock or a replacement PIN', async () => {
  const { desk, c, store } = await ready()
  assert.deepEqual(await c.signIn(PIN), ok)
  await settle()
  store.block = async record => {
    if ((record.retirement as { quietUntil: number } | undefined)?.quietUntil) await reject()
  }
  await c.lock()
  await settle()
  assert.equal(desk.used['lock'], undefined)
  assert.equal(desk.engine.isOpen, false)
  assert.equal(c.status().lastError, 'STORAGE_UNAVAILABLE')
  assert.deepEqual(await c.signIn(PIN), unavailable)
  assert.equal(desk.used['pin-signin'], 1)
  c.dispose()
})

test('read failure and invalid records never start a new pairing over existing authority', async () => {
  for (const bad of ['read', 'empty', 'malformed', 'mixed', 'wrong key', 'employee', 'origin'] as const) {
    const { w, c, store } = await ready()
    assert.deepEqual(await c.signIn(PIN), ok)
    await settle()
    c.dispose()
    const record = store.record!
    if (bad === 'read')
      store.read = async () => {
        throw new Error('synthetic private storage diagnostic')
      }
    if (bad === 'mixed') record.retirement = { kind: 'signout', quietUntil: 1 }
    if (bad === 'wrong key') record.enrolment.secret = 'invalid'
    if (bad === 'employee') record.enrolment.employeeId = w.server.addEmployee()
    store.value = bad === 'malformed' ? '{' : bad === 'empty' ? '' : JSON.stringify(record)
    const before = w.net.log.length
    const next = device(w, bad === 'origin' ? 'different-origin' : 'desk', store)
    const status = await next.controller.start()
    assert.equal(status.lastError, 'STORAGE_UNAVAILABLE', bad)
    assert.equal(next.engine.isOpen, false, bad)
    assert.equal(w.net.log.length, before, bad)
    assert.deepEqual(
      await next.controller.startPairing({
        invitation: w.server.invite(w.server.addEmployee()),
        alias: 'new',
        hostname: 'example',
        os: 'windows',
        appVersion: '1'
      }),
      unavailable
    )
    next.controller.dispose()
  }
})

test('two devices retain independent intents, nonces and employee bindings', async () => {
  const { w, c, desk, store, employee } = await ready()
  const second = device(w, 'other')
  await enrolAndSignIn(w, second, employee)
  const held = w.net.hold('pin-signin', 'request', 'desk')
  const pending = c.signIn(PIN)
  await settle()
  const old = c.lock()
  await old
  await c.signOut()
  held.release()
  await pending
  await settle()
  assert.equal(store.record?.retirement?.kind, 'signout')
  assert.equal(second.phase(), 'active')
  assert.equal(second.store.record?.retirement, undefined)
  assert.notEqual(store.record?.enrolment.deviceId, second.store.record?.enrolment.deviceId)
  await w.clock.advance(60_000)
  assert.deepEqual(await c.signIn(PIN), ok)
  const nonces = w.server.log.flatMap(x => (x.nonce ? [x.nonce] : []))
  assert.equal(new Set(nonces).size, nonces.length)
  assertNoLeaks(w, [desk, second], [PIN])
  c.dispose()
  second.controller.dispose()
})
