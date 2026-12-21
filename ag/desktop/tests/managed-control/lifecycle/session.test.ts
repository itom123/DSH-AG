// Ported to the composed client by time-combined/scripts/port-lifecycle-tests.py from
// ../../../lifecycle/test/session.test.ts (sha256 c30f2e9d...), then formatted with Prettier (desktop options).
// Changes: imports; beginMetered -> gateway(); composition nonce windows (see the script).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MemoryStore,
  PIN,
  assertNoLeaks,
  device,
  drain,
  enrolAndSignIn,
  settle,
  world
} from '../sim/composed-rig.ts'
import type { World } from '../sim/composed-rig.ts'

const chat = new TextEncoder().encode(
  '{"model":"fixture-chat-alias","messages":[{"role":"user","content":"hi"}]}'
)

function lastHeartbeatAt(w: World): number {
  const beats = w.server.log.filter(entry => entry.op === 'heartbeat' && entry.status === 200)
  return beats.at(-1)!.at
}

test('heartbeat every 60 s; gated 180 s after the last successful contact; recovers without a PIN', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const start = w.clock.now()
  await w.clock.advance(300_000)
  const beats = w.server.log
    .filter(entry => entry.op === 'heartbeat' && entry.at > start)
    .map(entry => entry.at)
  assert.equal(beats.length, 5)
  for (let i = 1; i < beats.length; i++) assert.equal(beats[i]! - beats[i - 1]!, 60_000)

  const since = w.clock.now() - lastHeartbeatAt(w)
  w.net.offline.add('desk')
  await w.clock.advance(180_000 - since - 1)
  assert.equal(desk.phase(), 'active', 'still inside the 180 s window')
  assert.equal(desk.engine.isOpen, true)
  await w.clock.advance(1)
  assert.equal(desk.phase(), 'offline', 'no active session beyond 180 s without policy contact')
  assert.equal(desk.engine.isOpen, false)
  assert.equal(desk.engine.lastGate()?.reason, 'offline')
  const refused = await desk.controller.gateway('chat', { body: chat })
  assert.deepEqual(refused, { ok: false, code: 'NETWORK_UNAVAILABLE', status: 0 })

  w.net.offline.delete('desk')
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'active')
  assert.equal(desk.engine.isOpen, true)
  assert.equal(w.net.ops('desk').filter(op => op === 'pin-signin').length, 1, 'no PIN needed to recover')
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('a delayed heartbeat answer counts from its send time, not its arrival', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const held = w.net.hold('heartbeat', 'response', 'desk')
  await w.clock.advance(60_000)
  const sentAt = lastHeartbeatAt(w)
  await w.clock.advance(25_000)
  held.release()
  await settle()
  w.net.offline.add('desk')
  await w.clock.advance(sentAt + 180_000 - w.clock.now() - 1)
  assert.equal(desk.phase(), 'active')
  await w.clock.advance(1)
  assert.equal(desk.phase(), 'offline', 'cutoff measured from the send time')
  desk.controller.dispose()
})

test('a late heartbeat answer after lock cannot reopen the engine', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const held = w.net.hold('heartbeat', 'response', 'desk')
  await w.clock.advance(60_000)
  await desk.controller.lock()
  const lockedAt = desk.engine.calls.length
  held.release()
  await w.clock.advance(5_000)
  assert.equal(desk.phase(), 'locked')
  assert.ok(desk.engine.calls.slice(lockedAt).every(call => call.kind === 'gate'))
  assert.equal(desk.engine.isOpen, false)
  desk.controller.dispose()
})

test('stale (regressed) policy versions are not policy contact', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const contact = lastHeartbeatAt(w)
  w.server.mutateNext('heartbeat', value => ({
    ...value,
    policy_version: (value.policy_version as number) - 1
  }))
  await w.clock.advance(60_000)
  assert.equal(desk.controller.status().lastError, 'UNEXPECTED_RESPONSE')
  w.net.offline.add('desk')
  await w.clock.advance(contact + 180_000 - w.clock.now())
  assert.equal(desk.phase(), 'offline', 'cutoff still counts from the last authoritative contact')
  desk.controller.dispose()
})

test('refresh is single-flight, rotates, persists and keeps the grants usable', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const before = desk.store.record?.session.refreshToken
  // Move wall time into the refresh lead window without firing the proactive refresh timer.
  w.clock.jumpWall(9 * 60_000 + 1_000)
  const grants = await Promise.all([1, 2, 3].map(() => desk.controller.gateway('chat', { body: chat })))
  assert.equal(w.net.ops('desk').filter(op => op === 'refresh').length, 1, 'one refresh for three callers')
  await settle()
  assert.notEqual(desk.store.record?.session.refreshToken, before, 'rotated refresh credential persisted')
  for (const grant of grants) {
    assert.ok(grant.ok)
    if (!grant.ok) continue
    assert.equal(grant.response.status, 200)
    await drain(grant)
  }
  assert.equal(w.server.gatewayCalls.length, 3, 'each grant was one verified gateway request')
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('absolute refresh expiry is never extended by rotation and ends the session on time', async () => {
  const w = world()
  w.server.refreshLifetimeMs = 15 * 60_000
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const signedInAt = w.clock.now()
  const absolute = signedInAt + 15 * 60_000
  w.server.mutateNext('refresh', value => ({
    ...value,
    refresh_expires_at: new Date(absolute + 86_400_000).toISOString()
  }))
  await w.clock.advance(9 * 60_000)
  assert.equal(w.net.ops('desk').filter(op => op === 'refresh').length, 1)
  assert.equal(
    desk.store.record?.session.refreshExpiresAt,
    absolute,
    'clamped to the original absolute expiry'
  )
  await w.clock.advance(absolute - w.clock.now() - 1)
  assert.equal(desk.phase(), 'active')
  await w.clock.advance(1)
  assert.equal(desk.phase(), 'signed_out', 'PIN required after absolute expiry')
  assert.equal(desk.store.record?.session, undefined)
  await w.clock.advance(5 * 60_000)
  const refreshes = w.server.log.filter(entry => entry.op === 'refresh')
  assert.equal(refreshes.length, 1, 'no refresh loop in the last minute and none after expiry')
  desk.controller.dispose()
})

test('a lost refresh answer leads to reuse revocation and a PIN sign-in, never a silent fork', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  w.net.drop('refresh', 'response', 'desk')
  await w.clock.advance(11 * 60_000)
  assert.equal(desk.phase(), 'signed_out')
  assert.equal(desk.controller.status().lastError, 'MANAGED_SESSION_EXPIRED')
  assert.equal(w.server.liveSessions().length, 0, 'reused refresh revoked the session')
  assert.equal(desk.store.record?.session, undefined)
  desk.controller.dispose()
})

test('a late refresh answer after sign-out never resurrects credentials', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const held = w.net.hold('refresh', 'response', 'desk')
  await w.clock.advance(9 * 60_000)
  await desk.controller.signOut()
  const gatedAt = desk.engine.calls.length
  held.release()
  await w.clock.advance(5_000)
  assert.equal(desk.phase(), 'signed_out')
  assert.equal(desk.store.record?.session, undefined)
  assert.ok(desk.engine.calls.slice(gatedAt).every(call => call.kind === 'gate'))
  assert.equal(w.server.liveSessions().length, 0, 'sign-out retired the rotated session too')
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('metered grants: route allowlist, exact proof, single use, isolation, no retries', async () => {
  // Composition: proof sends the gateway request itself (gateway()), so the caller can neither replay nor
  // alter a signed request. The original checks become: only the three advertised operations exist; the
  // server verifies proof over the /v1 path and the exact body; a nonce proof has seen is refused locally
  // (never re-signed or re-sent); a stale grant is aborted; a late failure of an old session changes nothing.
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const before = w.net.log.length
  for (const op of ['usage', 'responses', 'images/edits', 'models/fixture-chat-alias', 'profile', ''])
    assert.deepEqual(await desk.controller.gateway(op as 'chat'), {
      ok: false,
      code: 'INVALID_INPUT',
      status: 0
    })
  assert.equal(w.net.log.length, before, 'refused locally without network')

  const grant = await desk.controller.gateway('chat', { body: chat })
  assert.ok(grant.ok)
  if (!grant.ok) return
  assert.equal(grant.response.status, 200, 'proof signs the /v1 path and the exact body')
  await drain(grant)
  const signed = w.server.log.filter(entry => entry.op === 'gateway')
  assert.equal(signed.length, 1)
  const used = signed[0]?.nonce as string

  // The next challenge hands back the nonce proof already used: refused before signing, nothing sent.
  w.server.mutateNext('challenge', value => ({ ...value, nonce: used }))
  const replay = await desk.controller.gateway('chat', { body: chat })
  assert.deepEqual(replay, { ok: false, code: 'MANAGED_PROOF_INVALID', status: 0 }, 'nonce is single-use')
  assert.equal(w.server.log.filter(entry => entry.op === 'gateway').length, 1, 'never re-signed or re-sent')
  assert.equal(desk.phase(), 'active', 'a local refusal is not a sign-out')

  const held = w.net.hold('gateway', 'response', 'desk')
  const pending = desk.controller.gateway('chat', { body: chat })
  await settle()
  await desk.controller.lock()
  assert.deepEqual(await pending, { ok: false, code: 'CANCELLED', status: 0 }, 'aborted with its session')
  held.release()
  assert.deepEqual(await desk.controller.gateway('chat', { body: chat }), {
    ok: false,
    code: 'MANAGED_PIN_REQUIRED',
    status: 0
  })
  await w.clock.advance(1_000)
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })

  // A late failure from the old session (answered after a new sign-in) changes nothing.
  const refreshes = w.net.ops('desk').filter(op => op === 'refresh').length
  const late = w.net.hold('gateway', 'response', 'desk')
  w.server.forceNext('gateway', 401, {
    error: { code: 'MANAGED_SESSION_EXPIRED', type: 'managed_error', message: 'MANAGED_SESSION_EXPIRED' }
  })
  const stale = desk.controller.gateway('chat', { body: chat })
  await settle()
  const live = w.server.liveSessions(desk.controller.status().device?.id).length
  await desk.controller.lock()
  await w.clock.advance(1_000)
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  late.release()
  const outcome = await stale
  assert.deepEqual(outcome, { ok: false, code: 'CANCELLED', status: 0 })
  await settle()
  assert.equal(desk.phase(), 'active', 'a late failure from the old session changes nothing')
  assert.equal(w.net.ops('desk').filter(op => op === 'refresh').length, refreshes)
  assert.equal(live, 1)
  // Three requests left the device (the first chat, the held one and the late one); each with its own nonce.
  const sent = w.server.log.filter(entry => entry.op === 'gateway')
  assert.equal(sent.length, 3)
  assert.equal(new Set(sent.map(entry => entry.nonce)).size, 3, 'nothing was retried or replayed')
  assert.equal(w.server.gatewayCalls.length, 2, 'the forced late answer reached no handler')
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})

test('device reads return the raw shared-key payload and drop late answers', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  const laptop = device(w, 'laptop')
  await enrolAndSignIn(w, desk, employee)
  await enrolAndSignIn(w, laptop, employee, 'macos')
  const fromDesk = await desk.controller.readDevice('quota')
  const fromLaptop = await laptop.controller.readDevice('quota')
  assert.ok(fromDesk.ok && fromLaptop.ok)
  if (!fromDesk.ok || !fromLaptop.ok) return
  assert.deepEqual(fromDesk.json, fromLaptop.json, 'one assigned key: the same quota, not two balances')
  assert.equal((fromDesk.json as Record<string, unknown>).shared_across_devices, true)
  const models = await desk.controller.readDevice('models')
  assert.ok(models.ok)

  const held = w.net.hold('quota', 'response', 'desk')
  const pending = desk.controller.readDevice('quota')
  await settle()
  await desk.controller.signOut()
  held.release()
  assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
  assert.deepEqual(await desk.controller.readDevice('quota'), { ok: false, code: 'MANAGED_PIN_REQUIRED' })
  desk.controller.dispose()
  laptop.controller.dispose()
})

test('a restored or cached record grants nothing until the server confirms it', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const copy = new MemoryStore()
  copy.value = desk.store.value
  const deviceId = desk.controller.status().device?.id as string
  desk.controller.dispose()
  w.server.revokeDevice(deviceId)
  const restored = device(w, 'desk', copy)
  await restored.controller.start()
  assert.equal(restored.phase(), 'revoked')
  assert.equal(restored.engine.calls.filter(call => call.kind === 'open').length, 0, 'engine never opened')
  assert.equal(copy.value, null, 'revoked authority wiped')

  // Restart with a healthy record resumes only after heartbeat and refresh succeed.
  const w2 = world()
  const employee2 = w2.server.addEmployee()
  const first = device(w2, 'desk')
  await enrolAndSignIn(w2, first, employee2)
  first.controller.dispose()
  w2.net.offline.add('desk')
  const again = device(w2, 'desk', first.store)
  await again.controller.start()
  assert.equal(again.phase(), 'offline')
  assert.equal(again.engine.isOpen, false)
  w2.net.offline.delete('desk')
  await w2.clock.advance(60_000)
  assert.equal(again.phase(), 'active')
  assertNoLeaks(w2, [first, again], [PIN])
  again.controller.dispose()
})

test('image permission follows authoritative policy and reaches the engine view without a new sign-in', async () => {
  const w = world()
  const employee = w.server.addEmployee('Fixture Employee A', false)
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  assert.equal(desk.controller.status().images, false)
  w.server.setImages(employee, true)
  await w.clock.advance(60_000)
  const opens = desk.engine.calls.filter(call => call.kind === 'open')
  assert.equal(opens.at(-1)?.view?.images, true)
  assert.equal(desk.controller.status().images, true)
  assert.equal(w.net.ops('desk').filter(op => op === 'pin-signin').length, 1)
  await desk.controller.lock()
  assert.equal(desk.controller.status().images, false, 'never reported outside an active session')
  desk.controller.dispose()
})
