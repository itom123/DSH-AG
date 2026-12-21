// Ported to the composed client by time-combined/scripts/port-lifecycle-tests.py from
// ../../../lifecycle/test/fleet.test.ts (sha256 cd4dba9f...), then formatted with Prettier (desktop options).
// Changes: imports; beginMetered -> gateway(); composition nonce windows (see the script).

// Two devices, one employee, one assigned key: the fixture's lifecycle_assertions, one test each.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PIN, assertNoLeaks, device, drain, enrolAndSignIn, pair, world } from '../sim/composed-rig.ts'
import type { ComposedRig, World } from '../sim/composed-rig.ts'

const chat = new TextEncoder().encode('{"model":"fixture-chat-alias","messages":[]}')

async function fleet(): Promise<{ w: World; employee: string; desk: ComposedRig; laptop: ComposedRig }> {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  const laptop = device(w, 'laptop')
  await enrolAndSignIn(w, desk, employee, 'windows')
  await enrolAndSignIn(w, laptop, employee, 'macos')
  assert.notEqual(desk.controller.status().device?.id, laptop.controller.status().device?.id)
  return { w, employee, desk, laptop }
}

async function chatWorks(w: World, rig: ComposedRig): Promise<boolean> {
  const before = w.server.gatewayCalls.length
  const grant = await rig.controller.gateway('chat', { body: chat })
  if (!grant.ok) return false
  await drain(grant)
  return w.server.gatewayCalls.length === before + 1
}

function done(w: World, rigs: ComposedRig[]): void {
  assertNoLeaks(w, rigs, [PIN])
  for (const rig of rigs) rig.controller.dispose()
}

test('revoke_laptop_keeps_desktop', async () => {
  const { w, desk, laptop } = await fleet()
  w.server.revokeDevice(laptop.controller.status().device?.id as string)
  await w.clock.advance(60_000)
  assert.equal(laptop.phase(), 'revoked')
  assert.equal(laptop.engine.lastGate()?.reason, 'revoked')
  assert.equal(laptop.store.value, null)
  assert.equal(desk.phase(), 'active')
  assert.equal(await chatWorks(w, desk), true)
  assert.equal(await chatWorks(w, laptop), false)
  done(w, [desk, laptop])
})

test('pause_employee_stops_both (and resumes without a PIN)', async () => {
  const { w, employee, desk, laptop } = await fleet()
  w.server.pauseEmployee(employee)
  await w.clock.advance(60_000)
  for (const rig of [desk, laptop]) {
    assert.equal(rig.phase(), 'paused')
    assert.equal(rig.engine.isOpen, false)
    assert.equal(rig.engine.lastGate()?.reason, 'paused')
    assert.deepEqual(await rig.controller.gateway('chat', { body: chat }), {
      ok: false,
      code: 'MANAGED_EMPLOYEE_PAUSED',
      status: 0
    })
    assert.ok(rig.store.record?.session, 'pause keeps the session; it is reversible')
  }
  w.server.pauseEmployee(employee, false)
  await w.clock.advance(60_000)
  for (const rig of [desk, laptop]) {
    assert.equal(rig.phase(), 'active')
    assert.equal(rig.engine.isOpen, true)
    assert.equal(w.net.ops(rig.name).filter(op => op === 'pin-signin').length, 1)
  }
  done(w, [desk, laptop])
})

test('key_replacement_reauthorises_both', async () => {
  const { w, employee, desk, laptop } = await fleet()
  const oldIds = [desk, laptop].map(rig => rig.controller.status().device?.id)
  w.server.replaceKey(employee)
  await w.clock.advance(60_000)
  for (const rig of [desk, laptop]) {
    assert.equal(rig.phase(), 'reauthorize_required')
    assert.equal(rig.store.record?.session, undefined)
    assert.equal(rig.store.record?.enrolment.reauthorize, true)
    assert.equal(rig.controller.binding(), null)
    const before = w.net.log.length
    assert.deepEqual(
      await rig.controller.signIn(PIN),
      { ok: false, code: 'INVALID_STATE' },
      'PIN alone cannot fix it'
    )
    assert.equal(w.net.log.length, before)
  }
  await pair(w, desk, employee)
  assert.equal(desk.phase(), 'signed_out', 'renewed owner pairing; the PIN is still set')
  assert.equal(desk.controller.status().device?.id, oldIds[0], 'same installation after fresh approval')
  assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
  assert.equal(laptop.phase(), 'reauthorize_required', 'each affected device needs its own approval')
  done(w, [desk, laptop])
})

test('pin_reset_does_not_enrol_or_unrevoke', async () => {
  const { w, desk, laptop } = await fleet()
  w.server.revokeDevice(laptop.controller.status().device?.id as string)
  await w.clock.advance(60_000)
  assert.equal(laptop.phase(), 'revoked')
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const reset = await desk.controller.requestPinReset()
  assert.ok(reset.ok)
  w.server.approve(w.server.requestByCode(reset.ok ? reset.matchingCode : '').id)
  await w.clock.advance(5_000)
  assert.deepEqual(await desk.controller.setResetPin('76543210'), { ok: true })
  assert.deepEqual(await desk.controller.signIn('76543210'), { ok: true })
  assert.equal(laptop.phase(), 'revoked')
  assert.deepEqual(await laptop.controller.signIn('76543210'), { ok: false, code: 'INVALID_STATE' })
  const laptopDevice = w.server
    .devicesOf(desk.controller.status().employee?.id as string)
    .find(item => item.id !== desk.controller.status().device?.id)
  assert.equal(laptopDevice?.status, 'revoked', 'server record not revived')
  assertNoLeaks(w, [desk, laptop], [PIN, '76543210'])
  desk.controller.dispose()
  laptop.controller.dispose()
})

test('signout_preserves_registration', async () => {
  const { w, desk, laptop } = await fleet()
  const deviceId = laptop.controller.status().device?.id
  await laptop.controller.signOut()
  await w.clock.advance(1_000)
  assert.equal(laptop.phase(), 'signed_out')
  assert.equal(laptop.store.record?.enrolment.deviceId, deviceId)
  assert.equal(laptop.store.record?.session, undefined)
  assert.deepEqual(
    await laptop.controller.signIn(PIN),
    { ok: true },
    'back through PIN sign-in, no owner browser'
  )
  assert.equal(w.net.ops('laptop').filter(op => op === 'pair-start').length, 1)
  assert.equal(desk.phase(), 'active')
  done(w, [desk, laptop])
})

test('disconnect_requires_pairing', async () => {
  const { w, employee, desk, laptop } = await fleet()
  const oldId = laptop.controller.status().device?.id as string
  await laptop.controller.disconnect()
  await w.clock.advance(1_000)
  assert.equal(laptop.phase(), 'unpaired')
  assert.equal(laptop.controller.status().revocation, 'confirmed')
  assert.equal(w.server.devices.get(oldId)?.status, 'revoked')
  assert.deepEqual(await laptop.controller.signIn(PIN), { ok: false, code: 'INVALID_STATE' })
  assert.equal(desk.phase(), 'active', 'other devices remain valid')
  await pair(w, laptop, employee, 'macos')
  assert.notEqual(laptop.controller.status().device?.id, oldId)
  assert.deepEqual(await laptop.controller.signIn(PIN), { ok: true })
  done(w, [desk, laptop])
})

test('same_key_quota_is_not_duplicated', async () => {
  const { w, desk, laptop } = await fleet()
  const a = await desk.controller.readDevice('quota')
  const b = await laptop.controller.readDevice('quota')
  assert.ok(a.ok && b.ok)
  if (!a.ok || !b.ok) return
  const qa = a.json as Record<string, unknown>
  const qb = b.json as Record<string, unknown>
  assert.equal(qa.scope, 'employee_key')
  assert.equal(qa.shared_across_devices, true)
  assert.deepEqual(qa, qb, 'both devices see the one assigned key, unmodified; the controller never sums')
  assert.equal(await chatWorks(w, desk), true)
  assert.equal(await chatWorks(w, laptop), true)
  const attributed = new Set(w.server.gatewayCalls.map(call => call.deviceId))
  assert.equal(attributed.size, 2, 'server attributes each call to its own device id from validated proof')
  done(w, [desk, laptop])
})
