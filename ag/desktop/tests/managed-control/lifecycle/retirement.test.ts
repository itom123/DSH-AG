// Ported to the composed client by time-combined/scripts/port-lifecycle-tests.py from
// ../../../lifecycle/test/retirement.test.ts (sha256 5df26b34...), then formatted with Prettier (desktop options).
// Changes: imports; beginMetered -> gateway(); composition nonce windows (see the script).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PIN, assertNoLeaks, device, enrolAndSignIn, pair, settle, world } from '../sim/composed-rig.ts'
import type { ComposedRig, World } from '../sim/composed-rig.ts'

async function active(): Promise<{ w: World; employee: string; desk: ComposedRig; deviceId: string }> {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  return { w, employee, desk, deviceId: desk.controller.status().device?.id as string }
}

test('lock, sign-out and disconnect have distinct, tested effects', async () => {
  const effects: Record<string, unknown> = {}
  for (const action of ['lock', 'signOut', 'disconnect'] as const) {
    const { w, desk, deviceId } = await active()
    const firstGate = desk.engine.calls.length
    await desk.controller[action]()
    const gate = desk.engine.calls[firstGate]
    const pendingPhase = desk.phase()
    const pendingRecord = desk.store.record
    await w.clock.advance(1_000)
    effects[action] = {
      gate: gate?.kind === 'gate' ? gate.reason : 'open',
      pendingPhase,
      pendingKeys: pendingRecord ? Object.keys(pendingRecord).sort() : null,
      phase: desk.phase(),
      keepsRegistration: !!desk.store.record?.enrolment,
      locked: desk.store.record?.enrolment?.locked ?? null,
      serverDevice: w.server.devices.get(deviceId)?.status,
      liveSessions: w.server.liveSessions(deviceId).length,
      revocation: desk.controller.status().revocation
    }
    assertNoLeaks(w, [desk], [PIN])
    desk.controller.dispose()
  }
  assert.deepEqual(effects, {
    lock: {
      gate: 'locked',
      pendingPhase: 'locked',
      pendingKeys: ['enrolment', 'retirement', 'scope', 'v'],
      phase: 'locked',
      keepsRegistration: true,
      locked: true,
      serverDevice: 'active',
      liveSessions: 0,
      revocation: 'none'
    },
    signOut: {
      gate: 'signed_out',
      pendingPhase: 'signed_out',
      pendingKeys: ['enrolment', 'retirement', 'scope', 'v'],
      phase: 'signed_out',
      keepsRegistration: true,
      locked: false,
      serverDevice: 'active',
      liveSessions: 0,
      revocation: 'none'
    },
    disconnect: {
      gate: 'disconnect_pending',
      pendingPhase: 'disconnect_pending',
      pendingKeys: ['disconnect', 'scope', 'v'],
      phase: 'unpaired',
      keepsRegistration: false,
      locked: null,
      serverDevice: 'revoked',
      liveSessions: 0,
      revocation: 'confirmed'
    }
  })
})

test('gating happens before any network call, even when the network hangs', async () => {
  for (const action of ['lock', 'signOut', 'disconnect'] as const) {
    const { w, desk } = await active()
    const held = w.net.hold('challenge', 'request', 'desk')
    const mark = w.sequence.n
    const pending = desk.controller[action]()
    assert.equal(desk.engine.isOpen, false, `${action} gated synchronously, before any await`)
    const gate = desk.engine.calls.find(call => call.seq > mark)
    assert.equal(gate?.kind, 'gate')
    await pending
    await settle()
    const network = w.net.log.filter(entry => entry.device === 'desk' && entry.seq > mark)
    assert.deepEqual(
      network.map(entry => entry.op),
      ['challenge'],
      'only the retirement proof is attempted, and it hangs'
    )
    assert.ok(network[0])
    assert.ok(network[0].seq > (gate?.seq ?? Infinity), 'gate precedes the first network call')
    held.release()
    await w.clock.advance(1_000)
    desk.controller.dispose()
  }
})

test('offline lock owes a narrow retirement; the PIN is not sent until it is acknowledged', async () => {
  const { w, desk, deviceId } = await active()
  w.net.offline.add('desk')
  await desk.controller.lock()
  await w.clock.advance(1_000)
  const record = desk.store.record as Record<string, any>
  assert.deepEqual(Object.keys(record.retirement).sort(), ['kind', 'quietUntil'], 'kind and deadline only')
  assert.equal(record.retirement.kind, 'lock')
  assert.equal(record.session, undefined, 'refresh material removed immediately')
  assert.deepEqual(desk.controller.status().retirement, { kind: 'lock', signInAfter: null })
  assert.deepEqual(await desk.controller.signIn(PIN), {
    ok: false,
    code: 'RETIREMENT_PENDING',
    retryAfterMs: 60_000
  })
  assert.equal(w.net.ops('desk').filter(op => op === 'pin-signin').length, 1, 'only the original sign-in')
  assert.equal(
    w.server.liveSessions(deviceId).length,
    1,
    'the old server session is still alive while offline'
  )

  w.net.offline.delete('desk')
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  const ops = w.net.ops('desk')
  assert.ok(ops.lastIndexOf('lock') < ops.lastIndexOf('pin-signin'), 'retirement flushed before the PIN')
  assert.equal(w.server.liveSessions(deviceId).length, 1, 'only the new session survives')
  assert.equal(desk.phase(), 'active')
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('an owed retirement survives restart and is flushed before the next PIN', async () => {
  const { w, desk, deviceId } = await active()
  w.net.offline.add('desk')
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  desk.controller.dispose()
  const restarted = device(w, 'desk', desk.store)
  w.net.offline.delete('desk')
  await restarted.controller.start()
  assert.deepEqual(await restarted.controller.signIn(PIN), { ok: true })
  const ops = w.net.ops('desk')
  assert.ok(ops.lastIndexOf('signout') < ops.lastIndexOf('pin-signin'))
  assert.equal(w.server.liveSessions(deviceId).length, 1)
  assert.equal(restarted.store.record?.retirement, undefined)
  restarted.controller.dispose()
})

test('a delayed lock delivery cannot kill the next session (nonce quiet window)', async () => {
  const { w, desk, deviceId } = await active()
  const held = w.net.hold('lock', 'request', 'desk')
  await desk.controller.lock()
  await w.clock.advance(31_000)
  assert.equal(desk.store.record?.retirement?.kind, 'lock', 'timed out: outcome unknown, still owed')
  const blocked = await desk.controller.signIn(PIN)
  assert.equal(blocked.ok, false)
  assert.equal(!blocked.ok && blocked.code, 'RETIREMENT_PENDING')
  // Composition: lost at the 30 s request timeout, window = loss + 60 s (the original: challenge + 60 s).
  assert.ok(!blocked.ok && (blocked.retryAfterMs as number) > 0 && (blocked.retryAfterMs as number) <= 60_000)
  assert.equal(
    w.net.ops('desk').filter(op => op === 'pin-signin').length,
    1,
    'PIN not sent inside the window'
  )

  await w.clock.advance((blocked.ok ? 0 : (blocked.retryAfterMs as number)) + 1)
  assert.equal(
    desk.store.record?.retirement,
    undefined,
    'a fresh retirement was acknowledged after the window'
  )
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  const live = w.server.liveSessions(deviceId)
  assert.equal(live.length, 1)

  held.release()
  await settle()
  const late = w.server.log.filter(entry => entry.op === 'lock')
  assert.equal(
    late.at(-1)?.code,
    'MANAGED_PROOF_INVALID',
    'the stale lock arrived with an expired nonce'
  )
  assert.equal(w.server.liveSessions(deviceId).length, 1, 'the new session survived')
  assert.equal(w.server.liveSessions(deviceId)[0]?.id, live[0]!.id)
  assert.equal(desk.phase(), 'active')
  desk.controller.dispose()
})

test('lock during an in-flight sign-in: the late session is never adopted and is retired before reuse', async () => {
  const { w, desk, deviceId } = await active()
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const held = w.net.hold('pin-signin', 'request', 'desk')
  const pending = desk.controller.signIn(PIN)
  await settle()
  await desk.controller.lock()
  assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
  held.release()
  await settle()
  const orphan = w.server.liveSessions(deviceId)
  assert.equal(orphan.length, 1, 'the delayed sign-in created a server session')
  assert.equal(desk.store.record?.session, undefined, 'never adopted locally')
  assert.equal(desk.engine.isOpen, false)

  const early = await desk.controller.signIn(PIN)
  assert.equal(!early.ok && early.code, 'RETIREMENT_PENDING')
  await w.clock.advance(60_000) // 60 s from dispatch
  assert.equal(orphan[0]?.revoked, true, 'the orphaned session was retired once its nonce window closed')
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  const live = w.server.liveSessions(deviceId)
  assert.equal(live.length, 1)
  assert.notEqual(live[0]!.id, orphan[0]!.id)
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('lock or cancel before the PIN leaves stops the sign-in; the PIN is never sent', async () => {
  for (const interrupt of ['lock', 'cancel'] as const) {
    const { w, desk } = await active()
    await desk.controller.signOut()
    await w.clock.advance(1_000)
    const signIns = w.net.ops('desk').filter(op => op === 'pin-signin').length
    const held = w.net.hold('capabilities', 'request', 'desk')
    const pending = desk.controller.signIn(PIN)
    await settle()
    if (interrupt === 'lock') await desk.controller.lock()
    else desk.controller.cancelSignIn()
    held.release()
    assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
    await w.clock.advance(5_000)
    assert.equal(
      w.net.ops('desk').filter(op => op === 'pin-signin').length,
      signIns,
      `${interrupt}: PIN never sent`
    )
    assert.equal(desk.phase(), interrupt === 'lock' ? 'locked' : 'signed_out')
    assert.equal(desk.store.record?.session, undefined)
    assert.deepEqual(await desk.controller.signIn(PIN), { ok: true }, 'nothing owed: no request had left')
    desk.controller.dispose()
  }
})

test('cancelling a sign-in whose answer is in flight retires the session it created', async () => {
  const { w, desk, deviceId } = await active()
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const held = w.net.hold('pin-signin', 'response', 'desk')
  const pending = desk.controller.signIn(PIN)
  await settle()
  desk.controller.cancelSignIn()
  assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
  held.release()
  await settle()
  const orphan = w.server.liveSessions(deviceId)
  assert.equal(orphan.length, 1)
  assert.equal(desk.store.record?.retirement?.kind, 'signout')
  await w.clock.advance(61_000) // past the dispatch window
  assert.equal(orphan[0]?.revoked, true)
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  assert.equal(w.server.liveSessions(deviceId).length, 1)
  desk.controller.dispose()
})

test('offline disconnect: pending until acknowledged, purpose-limited authority, fresh nonces', async () => {
  const { w, employee, desk, deviceId } = await active()
  w.net.offline.add('desk')
  await desk.controller.disconnect()
  assert.equal(desk.engine.isOpen, false)
  const record = desk.store.record as Record<string, any>
  assert.deepEqual(Object.keys(record).sort(), ['disconnect', 'scope', 'v'])
  assert.deepEqual(Object.keys(record.disconnect).sort(), ['deviceId', 'deviceToken', 'secret'])
  const from = w.net.log.length
  await w.clock.advance(185_000)
  assert.equal(desk.phase(), 'disconnect_pending')
  assert.equal(desk.controller.status().revocation, 'pending', 'never shown as revoked while unacknowledged')
  assert.equal(w.server.devices.get(deviceId)?.status, 'active')
  const attempts = w.net.log.slice(from).filter(entry => entry.device === 'desk')
  assert.ok(attempts.length >= 3)
  assert.ok(
    attempts.every(entry => entry.op === 'challenge'),
    'retry authority is used for disconnect only'
  )
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: false, code: 'INVALID_STATE' })
  assert.deepEqual(await desk.controller.lock(), { ok: false, code: 'INVALID_STATE' })
  assert.deepEqual(await desk.controller.gateway('models'), {
    ok: false,
    code: 'INVALID_STATE',
    status: 0
  })

  w.net.offline.delete('desk')
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'unpaired')
  assert.equal(desk.controller.status().revocation, 'confirmed')
  assert.equal(desk.store.value, null)
  assert.equal(w.server.devices.get(deviceId)?.status, 'revoked')
  const nonces = w.server.log
    .filter(entry => entry.device === deviceId && entry.nonce)
    .map(entry => entry.nonce)
  assert.equal(new Set(nonces).size, nonces.length, 'every attempt used a fresh nonce')
  await pair(w, desk, employee)
  assert.notEqual(desk.controller.status().device?.id, deviceId)
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('forgetting an unacknowledged disconnect is reported as unconfirmed', async () => {
  const { w, desk, deviceId } = await active()
  w.net.offline.add('desk')
  await desk.controller.disconnect()
  assert.deepEqual(await desk.controller.forgetPendingDisconnect(), { ok: true })
  assert.equal(desk.phase(), 'unpaired')
  assert.equal(desk.controller.status().revocation, 'unconfirmed')
  assert.equal(desk.store.value, null)
  assert.equal(w.server.devices.get(deviceId)?.status, 'active', 'truthful: the server was never told')
  desk.controller.dispose()
})

test('a new pairing first flushes an owed disconnect and refuses while it stays unacknowledged', async () => {
  const { w, employee, desk, deviceId } = await active()
  w.net.offline.add('desk')
  await desk.controller.disconnect()
  await w.clock.advance(1_000)
  assert.equal(desk.phase(), 'disconnect_pending', 'first attempt failed offline')
  w.net.offline.delete('desk')
  const input = {
    invitation: w.server.invite(employee),
    alias: 'Desk',
    hostname: 'desk-host',
    os: 'windows' as const,
    appVersion: '0.9.0'
  }
  w.net.drop('disconnect', 'request', 'desk')
  const pairStarts = w.net.ops('desk').filter(op => op === 'pair-start').length
  assert.deepEqual(await desk.controller.startPairing(input), { ok: false, code: 'RETIREMENT_PENDING' })
  assert.equal(
    w.net.ops('desk').filter(op => op === 'pair-start').length,
    pairStarts,
    'no new identity while the old one is unrevoked'
  )
  const started = await desk.controller.startPairing(input)
  assert.ok(started.ok)
  const ops = w.net.ops('desk')
  assert.ok(
    ops.lastIndexOf('disconnect') < ops.lastIndexOf('pair-start'),
    'old identity revoked before a new one pairs'
  )
  assert.equal(w.server.devices.get(deviceId)?.status, 'revoked')
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})
