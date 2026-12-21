// In-process peer, fake clocks and memory storage. No platform power or renderer dependency.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { ManagedDesktop } from '../../src/main/managed/desktop.ts'
import { ManagedLifecycle } from '../../src/main/managed/controller.ts'
import { deviceView } from '../../src/ui/managed/view.ts'
import { MemoryStore, PIN, assertNoLeaks, settle, world, type World } from './sim/composed-rig.ts'
import { DeviceClock, splitDevice } from './sim/split-clock.ts'

function desk(t: TestContext, w: World = world(), store = new MemoryStore()) {
  const clock = new DeviceClock(w.clock)
  const rig = splitDevice(w, 'desk', clock, store, { challenge: 90, 'pair-status': 65 })
  rig.controller.dispose()
  const phases: string[] = []
  const app = new ManagedDesktop({
    create: hooks => ({
      wire: rig.wire,
      lifecycle: new ManagedLifecycle({ ...hooks, wire: rig.wire, store, clock })
    }),
    installation: { os: 'windows', hostname: '', alias: 'Desk', appVersion: '0.8.0' },
    publish: v => {
      phases.push(v.status.phase)
      rig.statuses.push(v.status)
    },
    choose: async () => undefined,
    show: async () => {
      throw new Error('unexpected workspace')
    },
    hide() {},
    close: async () => {}
  })
  const read = () => app.snapshot()
  const view = () => deviceView(read().status, 'en', read().now)
  const count = (op: string) => rig.used[op] ?? 0
  const invite = () => app.secret(read().generation, 'startPairing', w.server.invite(w.server.addEmployee()))
  const approve = () => w.server.approve(w.server.requestByCode(read().status.request!.matchingCode).id)
  const setup = async () => {
    await app.start()
    await invite()
    approve()
    await w.clock.advance(5_000)
    assert.equal(read().status.phase, 'pin_setup')
  }
  const ready = async () => {
    await setup()
    await app.secret(read().generation, 'setInitialPin', PIN)
    assert.equal(read().status.phase, 'signed_out')
  }
  const login = async () => {
    await ready()
    await app.secret(read().generation, 'signIn', PIN)
    await settle()
    assert.equal(read().status.phase, 'active')
  }
  const outage = async () => {
    w.server.forceNext(app.lifecycle.deviceKeys ? 'allowance' : 'quota', 404, {})
    await app.action(read().generation, 'refreshQuota')
    assert.equal(read().status.phase, 'unavailable')
    assert.ok(store.record?.session && !app.lifecycle.binding())
  }
  const approvedReset = async () => {
    await ready()
    await app.action(read().generation, 'requestPinReset')
    approve()
    await w.clock.advance(5_000)
    assert.equal(view().entry, 'setResetPin')
  }
  t.after(async () => {
    await app.dispose()
    assertNoLeaks(w, [rig], [PIN])
  })
  return {
    w,
    store,
    clock,
    app,
    read,
    view,
    count,
    invite,
    approve,
    setup,
    ready,
    login,
    outage,
    approvedReset,
    phases
  }
}

test('outage lock needs exact retirement and a new valid PIN, even after restart', async t => {
  const a = desk(t)
  await a.login()
  const id = a.read().status.device!.id
  await a.outage()
  a.w.net.offline.add('desk')
  a.app.suspend(true)
  assert.equal(a.view().step, 'securing')
  await settle()
  assert.equal(a.store.record?.retirement?.kind, 'lock')
  assert.ok(!a.store.record?.session)
  await a.app.dispose()
  a.w.net.offline.clear()
  const b = desk(t, a.w, a.store)
  b.w.server.forceNext('lock', 200, { ok: true, extra: null })
  await b.app.start()
  await settle()
  assert.ok(b.view().retry && !b.view().entry)
  await b.app.secret(b.read().generation, 'signIn', PIN)
  assert.equal(b.count('pin-signin'), 0)
  await b.app.action(b.read().generation, 'flushRetirement')
  assert.equal(b.read().status.phase, 'locked')
  await b.app.secret(b.read().generation, 'signIn', PIN.split('').reverse().join(''))
  assert.equal(b.read().status.lastError, 'MANAGED_PIN_INVALID')
  assert.ok(!b.phases.includes('active') && !b.read().models.length && !b.read().quota)
  await b.app.secret(b.read().generation, 'signIn', PIN)
  await settle()
  assert.equal(b.read().status.phase, 'active')
  assert.equal(b.read().status.device?.id, id)
  assert.equal(b.count('pin-signin'), 2)
})

test('outage lock persists across unlock before the cold store read completes', async t => {
  const a = desk(t)
  await a.login()
  await a.app.dispose()
  const b = desk(t, a.w, a.store)
  let release!: () => void
  const barrier = new Promise<void>(done => {
    release = done
  })
  const read = b.store.read.bind(b.store)
  b.store.read = async () => {
    await barrier
    return read()
  }
  const starting = b.app.start()
  await settle()
  b.app.suspend(true)
  b.app.resume()
  release()
  await starting
  await settle()
  assert.equal(b.count('lock'), 1)
  assert.equal(b.count('refresh'), 0)
  assert.ok(!b.phases.includes('active') && !b.store.record?.session)
  assert.equal(b.read().status.phase, 'locked')
})

for (const op of ['lock', 'signOut', 'disconnect'] as const) {
  test('outage local control and pending confirmation: ' + op, async t => {
    const r = desk(t)
    await r.login()
    const stale = r.read().generation
    await r.outage()
    const s = r.read().status
    for (const lang of ['en', 'zh'] as const) {
      const v = deviceView(s, lang, NaN)
      assert.ok(v.canEnd && v.canDisconnect && !v.identity && !v.entry && !v.quota)
      for (const blocked of [
        { ...s, device: null },
        { ...s, lastError: 'STORAGE_UNAVAILABLE' }
      ]) {
        const invalid = deviceView(blocked, lang, NaN)
        assert.ok(!invalid.canEnd && !invalid.canDisconnect)
      }
    }
    r.w.net.offline.add('desk')
    await r.app.action(stale, op)
    assert.ok(r.store.record?.session)
    await r.app.action(r.read().generation, op)
    await settle()
    assert.ok(!r.store.record?.session && r.view().retry && !r.view().entry)
    assert.equal(
      r.view().step,
      { lock: 'securing', signOut: 'retiring', disconnect: 'disconnect_pending' }[op]
    )
    assert.equal(!!r.store.record?.enrolment, op !== 'disconnect')
    r.app.suspend(true)
    r.w.net.offline.clear()
    r.app.resume()
    await settle()
    await r.app.action(r.read().generation, 'refresh')
    assert.equal(r.read().status.phase, { lock: 'locked', signOut: 'signed_out', disconnect: 'unpaired' }[op])
  })
}

for (const stage of ['capabilities', 'challenge'] as const) {
  for (const target of ['pair-start', 'pin-set', 'pin-reset'] as const) {
    test('queued ' + target + ' at ' + stage + ' cannot cross lock and immediate wake', async t => {
      const r = desk(t)
      if (target === 'pair-start') await r.app.start()
      else if (target === 'pin-set') await r.setup()
      else await r.ready()
      const before = r.count(target)
      const calls = r.count(stage)
      const held = r.w.net.hold(stage, 'response')
      const pending =
        target === 'pair-start'
          ? r.invite()
          : target === 'pin-set'
            ? r.app.secret(r.read().generation, 'setInitialPin', PIN)
            : r.app.action(r.read().generation, 'requestPinReset')
      await settle()
      assert.equal(r.count(stage), calls + 1)
      r.app.suspend(true)
      r.app.resume()
      held.release()
      await pending
      await r.w.clock.advance(10_000)
      assert.equal(r.count(target), before)
      assert.equal(r.read().status.request, null)
      assert.equal(r.count('pin-signin'), 0)
    })
  }
}

test('queued invitation during protected storage check cannot start after unlock', async t => {
  const r = desk(t)
  await r.app.start()
  const caps = r.count('capabilities')
  let release!: () => void
  r.store.available = () =>
    new Promise<boolean>(done => {
      release = () => done(true)
    })
  const pending = r.invite()
  r.app.suspend(true)
  r.app.resume()
  release()
  await pending
  assert.equal(r.count('capabilities'), caps)
  assert.equal(r.count('pair-start'), 0)
})

for (const sent of [false, true]) {
  test('redemption ' + (sent ? 'already sent is retired once' : 'in proof never dispatches'), async t => {
    const r = desk(t)
    await r.app.start()
    await r.invite()
    r.approve()
    const status = r.w.net.hold('pair-status', 'response')
    await r.w.clock.advance(5_000)
    const held = r.w.net.hold(sent ? 'pair-redeem' : 'challenge', 'response')
    status.release()
    await settle()
    assert.equal(r.count('challenge'), 3)
    assert.equal(r.count('pair-redeem'), Number(sent))
    r.app.suspend(true)
    r.app.resume()
    held.release()
    await r.w.clock.advance(10_000)
    assert.equal(r.count('pair-redeem'), Number(sent))
    assert.equal(r.count('disconnect'), Number(sent))
    assert.equal(r.read().status.phase, 'unpaired')
    assert.equal(r.store.value, null)
  })
}

for (const op of ['setInitialPin', 'setResetPin'] as const) {
  test('sent ' + op + ' reconciles once without a login or replay', async t => {
    const r = desk(t)
    if (op === 'setInitialPin') await r.setup()
    else await r.approvedReset()
    const before = r.count('pin-set')
    const held = r.w.net.hold('pin-set', 'response')
    const pending = r.app.secret(r.read().generation, op, PIN)
    await settle()
    assert.equal(r.count('pin-set'), before + 1)
    r.app.suspend(true)
    held.release()
    await pending
    r.app.resume()
    await r.w.clock.advance(10_000)
    assert.equal(r.count('pin-set'), before + 1)
    assert.equal(r.view().entry, 'signIn')
    assert.ok(!r.read().status.request && !r.count('pin-signin') && !r.store.record?.session)
  })
}

test('clock recovery rechecks the existing reset at cadence, even after repeated wake', async t => {
  const r = desk(t)
  await r.approvedReset()
  const before = r.count('pair-status')
  const id = r.read().status.request?.matchingCode
  r.app.suspend()
  r.clock.sleep(1_000, false)
  r.app.resume()
  assert.equal(r.view().entry, null)
  await r.app.action(r.read().generation, 'refresh')
  assert.equal(r.view().entry, 'setResetPin')
  await r.w.clock.advance(4_999)
  r.app.resume()
  assert.equal(r.count('pair-status'), before)
  await r.w.clock.advance(1)
  assert.equal(r.count('pair-status'), before + 1)
  assert.equal(r.read().status.request?.matchingCode, id)
  assert.equal(r.view().entry, 'setResetPin')
  assert.equal(r.count('pin-reset'), 1)
  assert.equal(r.count('pin-signin'), 0)
})

test('clock recovery cannot revive an expired reset after uncounted sleep', async t => {
  const r = desk(t)
  await r.approvedReset()
  r.app.suspend()
  r.clock.sleep(300_000, false)
  r.app.resume()
  await r.w.clock.advance(5_000)
  assert.equal(r.read().status.lastError, 'MANAGED_REQUEST_EXPIRED')
  assert.equal(r.read().status.request, null)
  assert.equal(r.count('pin-set'), 1)
})

test('clock bounds an unsampled ticket despite wall rollback and late timers', async t => {
  const r = desk(t)
  await r.app.start()
  await r.invite()
  const before = r.count('challenge')
  r.clock.stepWall(-86_400_000)
  r.clock.sleep(299_999, true)
  assert.equal(r.read().status.phase, 'pairing')
  r.clock.sleep(1, true)
  assert.equal(r.read().status.phase, 'unpaired')
  assert.equal(r.read().status.lastError, 'MANAGED_REQUEST_EXPIRED')
  await r.w.clock.advance(10_000)
  assert.equal(r.count('challenge'), before)
})
