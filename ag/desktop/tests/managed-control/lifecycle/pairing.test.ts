// Ported to the composed client by time-combined/scripts/port-lifecycle-tests.py from
// ../../../lifecycle/test/pairing.test.ts (sha256 bf1520b7...), then formatted with Prettier (desktop options).
// Changes: imports; beginMetered -> gateway(); composition nonce windows (see the script).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PIN, assertNoLeaks, device, enrolAndSignIn, pair, settle, world } from '../sim/composed-rig.ts'

const pairingInput = (invitation: string) => ({
  invitation,
  alias: 'Desk',
  hostname: 'desk-host',
  os: 'windows' as const,
  appVersion: '0.9.0'
})

test('fresh anonymous capabilities gate every flow; 404, disabled and unsupported change nothing', async () => {
  for (const variant of ['404', 'disabled', 'protocol'] as const) {
    const w = world()
    const employee = w.server.addEmployee()
    if (variant === '404') w.server.capabilitiesStatus = 404
    if (variant === 'disabled')
      w.server.capabilities = { ...(w.server.capabilities as object), enabled: false }
    if (variant === 'protocol') w.server.capabilities = { ...(w.server.capabilities as object), protocol: 2 }
    const desk = device(w, 'desk')
    await desk.controller.start()
    assert.equal(desk.phase(), 'unavailable', variant)
    const result = desk.keep(await desk.controller.startPairing(pairingInput(w.server.invite(employee))))
    assert.deepEqual(result, { ok: false, code: 'MANAGED_NOT_AVAILABLE' })
    assert.deepEqual(w.net.ops('desk'), ['capabilities', 'capabilities'], 'no device operation was attempted')
    assert.deepEqual(desk.store.writes, [], 'nothing persisted or deleted')
    assert.equal(desk.engine.isOpen, false)
    assertNoLeaks(w, [desk])
    desk.controller.dispose()
  }
})

test('server disabling managed mode mid-session gates without signing out or deleting anything', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const stored = desk.store.value
  w.server.capabilities = { ...(w.server.capabilities as object), enabled: false }
  w.server.forceNext('heartbeat', 404, { code: 'MANAGED_NOT_AVAILABLE', message: 'MANAGED_NOT_AVAILABLE' })
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'unavailable')
  assert.equal(desk.engine.isOpen, false)
  assert.equal(desk.store.value, stored, 'enrolment and refresh material kept: not a sign-out instruction')
  assert.equal(desk.store.record?.retirement, undefined, 'no retirement queued')
  w.server.capabilities = { ...(w.server.capabilities as object), enabled: true }
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'active', 'renegotiated on the next heartbeat without a PIN')
  assert.ok(!w.net.ops('desk').slice(-6).includes('pin-signin'))
  assertNoLeaks(w, [desk])
  desk.controller.dispose()
})

test('pairing polls no faster than every five seconds and redeems exactly once', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await desk.controller.start()
  const invitation = w.server.invite(employee)
  const started = desk.keep(await desk.controller.startPairing(pairingInput(invitation)))
  assert.ok(started.ok)
  assert.equal(desk.phase(), 'pairing')
  assert.equal(desk.controller.status().request?.matchingCode, started.ok ? started.matchingCode : '')
  await w.clock.advance(31_000)
  const polls = w.server.log.filter(entry => entry.op === 'pair-status').map(entry => entry.at)
  const startedAt = (w.server.log.find(entry => entry.op === 'pair-start') as { at: number }).at
  assert.equal(polls.length, 6)
  assert.ok(polls[0]! - startedAt >= 5_000)
  for (let i = 1; i < polls.length; i++) assert.ok(polls[i]! - polls[i - 1]! >= 5_000)
  w.server.approve(w.server.requestByCode(started.ok ? started.matchingCode : '').id)
  await w.clock.advance(5_000)
  assert.equal(w.server.log.filter(entry => entry.op === 'pair-redeem').length, 1)
  assert.equal(desk.phase(), 'pin_setup')
  const record = desk.store.record as Record<string, any>
  assert.deepEqual(Object.keys(record).sort(), ['enrolment', 'scope', 'v'])
  assert.equal(record.enrolment.alias, 'Desk')
  await w.clock.advance(30_000)
  assert.equal(w.server.log.filter(entry => entry.op === 'pair-status').length, 7, 'polling stopped')
  assertNoLeaks(w, [desk], [invitation])
  desk.controller.dispose()
})

test('denied, expired and consumed-elsewhere requests end without credentials', async () => {
  const outcomes: Record<string, string | null> = {}
  for (const ending of ['denied', 'expired', 'consumed'] as const) {
    const w = world()
    const employee = w.server.addEmployee()
    const desk = device(w, 'desk')
    await desk.controller.start()
    const started = desk.keep(await desk.controller.startPairing(pairingInput(w.server.invite(employee))))
    assert.ok(started.ok)
    const request = w.server.requestByCode(started.ok ? started.matchingCode : '')
    if (ending === 'denied') w.server.deny(request.id)
    if (ending === 'consumed') request.state = 'consumed'
    await w.clock.advance(ending === 'expired' ? 300_000 : 5_000)
    outcomes[ending] = desk.controller.status().lastError
    assert.equal(desk.phase(), 'unpaired')
    assert.equal(desk.store.value, null)
    assert.equal(w.server.log.filter(entry => entry.op === 'pair-redeem').length, 0)
    const polls = w.server.log.filter(entry => entry.op === 'pair-status').length
    await w.clock.advance(60_000)
    assert.equal(w.server.log.filter(entry => entry.op === 'pair-status').length, polls, 'polling stopped')
    assertNoLeaks(w, [desk])
    desk.controller.dispose()
  }
  assert.deepEqual(outcomes, {
    denied: 'MANAGED_PAIRING_DENIED',
    expired: 'MANAGED_REQUEST_EXPIRED',
    consumed: 'MANAGED_REQUEST_USED'
  })
})

test('a lost v2 redeem recovers one issuance with the same approved device and a fresh proof', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await desk.controller.start()
  w.net.drop('pair-redeem', 'response', 'desk')
  const first = desk.keep(await desk.controller.startPairing(pairingInput(w.server.invite(employee))))
  assert.ok(first.ok)
  await w.clock.advance(5_000)
  w.server.approve(w.server.requestByCode(first.ok ? first.matchingCode : '').id)
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'pin_setup')
  assert.equal(w.server.log.filter(entry => entry.op === 'pair-redeem').length, 2)
  assert.equal(w.server.devicesOf(employee).length, 1)
  assert.equal(w.server.issued.filter(i => i.kind === 'device').length, 1)
  assert.equal(desk.controller.status().device?.id, w.server.devicesOf(employee)[0].id)
  assertNoLeaks(w, [desk])
  desk.controller.dispose()
})

test('cancel stops polling and a late approval is never redeemed', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await desk.controller.start()
  const started = desk.keep(await desk.controller.startPairing(pairingInput(w.server.invite(employee))))
  assert.ok(started.ok)
  const request = w.server.requestByCode(started.ok ? started.matchingCode : '')
  const held = w.net.hold('pair-status', 'response', 'desk')
  await w.clock.advance(5_000)
  w.server.approve(request.id)
  desk.controller.cancelPairing()
  held.release()
  await w.clock.advance(60_000)
  assert.equal(desk.phase(), 'unpaired')
  assert.equal(w.server.log.filter(entry => entry.op === 'pair-redeem').length, 0)
  assert.equal(desk.store.value, null)
  desk.controller.dispose()
})

test('cancelling during redemption revokes the late credential instead of adopting it', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await desk.controller.start()
  const started = desk.keep(await desk.controller.startPairing(pairingInput(w.server.invite(employee))))
  assert.ok(started.ok)
  w.server.approve(w.server.requestByCode(started.ok ? started.matchingCode : '').id)
  const held = w.net.hold('pair-redeem', 'response', 'desk')
  await w.clock.advance(5_000)
  desk.controller.cancelPairing()
  assert.equal(desk.phase(), 'unpaired')
  const busy = desk.keep(await desk.controller.startPairing(pairingInput(w.server.invite(employee))))
  assert.deepEqual(busy, { ok: false, code: 'BUSY' }, 'no new identity while a redemption is unresolved')
  held.release()
  await settle()
  await w.clock.advance(1_000)
  const [registered] = w.server.devicesOf(employee)
  assert.ok(registered)
  assert.equal(registered.status, 'revoked', 'the orphaned credential was revoked through disconnect')
  assert.equal(desk.controller.status().revocation, 'confirmed')
  assert.equal(desk.phase(), 'unpaired')
  assert.equal(desk.store.value, null)
  assert.equal(desk.engine.isOpen, false)
  assertNoLeaks(w, [desk])
  desk.controller.dispose()
})

test('an installation is fixed to one employee', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const other = w.server.addEmployee('Fixture Employee B')
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  const pairStarts = w.net.ops('desk').filter(op => op === 'pair-start').length
  const again = desk.keep(await desk.controller.startPairing(pairingInput(w.server.invite(other))))
  assert.deepEqual(again, { ok: false, code: 'INVALID_STATE' })
  assert.equal(w.net.ops('desk').filter(op => op === 'pair-start').length, pairStarts)

  // A heartbeat naming another employee is not policy contact.
  w.server.mutateNext('heartbeat', value => ({ ...value, employee_id: other }))
  await w.clock.advance(60_000)
  assert.equal(desk.controller.status().lastError, 'UNEXPECTED_RESPONSE')
  assert.equal(desk.controller.status().employee?.id, employee)

  // A sign-in grant for another identity is never adopted and is retired before the next sign-in.
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const deviceId = desk.controller.status().device?.id as string
  w.server.mutateNext('pin-signin', value => ({ ...value, employee_id: other }))
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: false, code: 'UNEXPECTED_RESPONSE' })
  assert.equal(desk.phase(), 'signed_out')
  await settle()
  assert.equal(desk.store.record?.session, undefined)
  const ops = w.net.ops('desk')
  assert.ok(
    ops.lastIndexOf('signout') > ops.lastIndexOf('pin-signin'),
    'retirement owed for the unadopted session'
  )
  assert.equal(w.server.liveSessions(deviceId).length, 0, 'the unadopted server session was retired')
  assert.equal(desk.store.record?.retirement, undefined)
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: true })
  assert.equal(w.server.liveSessions(deviceId).length, 1)
  assert.equal(desk.controller.status().employee?.id, employee)
  assertNoLeaks(w, [desk])
  desk.controller.dispose()
})

test('pairing input and protected storage are validated before any network call', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await desk.controller.start()
  const invitation = w.server.invite(employee)
  const bad = [
    { ...pairingInput(invitation), alias: 'a\u0000b' },
    { ...pairingInput(invitation), hostname: 'x'.repeat(81) },
    { ...pairingInput(invitation), appVersion: '' },
    { ...pairingInput(invitation), os: 'linux' as 'windows' },
    { ...pairingInput(invitation), invitation: invitation.replace('hgi1.', 'hgd1.') },
    { ...pairingInput(invitation), invitation: `${invitation}?x=1` }
  ]
  const before = w.net.log.length
  for (const input of bad)
    assert.deepEqual(desk.keep(await desk.controller.startPairing(input)), {
      ok: false,
      code: 'INVALID_INPUT'
    })
  assert.equal(w.net.log.length, before)
  desk.store.isAvailable = false
  assert.deepEqual(desk.keep(await desk.controller.startPairing(pairingInput(invitation))), {
    ok: false,
    code: 'STORAGE_UNAVAILABLE'
  })
  assert.equal(w.net.log.length, before)
  assertNoLeaks(w, [desk], [invitation])
  desk.controller.dispose()
})
