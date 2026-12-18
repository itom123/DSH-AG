// Ported to the composed client by time-combined/scripts/port-lifecycle-tests.py from
// ../../../lifecycle/test/pin.test.ts (sha256 66054efc...), then formatted with Prettier (desktop options).
// Changes: imports; beginMetered -> gateway(); composition nonce windows (see the script).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PIN, assertNoLeaks, device, enrolAndSignIn, pair, world } from '../sim/composed-rig.ts'

test('initial PIN keeps leading zeros on the wire and never signs in by itself', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await desk.controller.start()
  await pair(w, desk, employee)
  assert.equal(desk.phase(), 'pin_setup')
  assert.deepEqual(desk.keep(await desk.controller.setInitialPin('00012345')), { ok: true })
  const pinSet = w.net.log.filter(entry => entry.op === 'pin-set')
  assert.equal(pinSet.length, 1)
  assert.equal(pinSet[0]?.body, '{"pin":"00012345"}', 'a JSON string, zeros preserved, nothing else')
  assert.equal(desk.phase(), 'signed_out')
  await w.clock.advance(120_000)
  assert.ok(!w.net.ops('desk').includes('pin-signin'), 'setting a PIN does not sign in')
  assert.deepEqual(desk.keep(await desk.controller.signIn('00012345')), { ok: true })
  assert.equal(w.net.log.find(entry => entry.op === 'pin-signin')?.body, '{"pin":"00012345"}')
  assert.equal(desk.phase(), 'active')
  assertNoLeaks(w, [desk], ['00012345'])
  desk.controller.dispose()
})

test('malformed PINs are refused before any network call', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  const before = w.net.log.length
  const bad: unknown[] = [
    12345678,
    1234567,
    '1234567',
    '123456789',
    '１２３４５６７８',
    '1234 5678',
    '12345678\n',
    '',
    null
  ]
  for (const pin of bad) {
    const value = pin as string
    assert.deepEqual(desk.keep(await desk.controller.signIn(value)), {
      ok: false,
      code: 'INVALID_PIN_FORMAT'
    })
    assert.deepEqual(desk.keep(await desk.controller.setInitialPin(value)), {
      ok: false,
      code: 'INVALID_PIN_FORMAT'
    })
    assert.deepEqual(desk.keep(await desk.controller.setResetPin(value)), {
      ok: false,
      code: 'INVALID_PIN_FORMAT'
    })
  }
  assert.equal(w.net.log.length, before)
  desk.controller.dispose()
})

test('the first PIN wins across approved devices (compare-and-set)', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  const laptop = device(w, 'laptop')
  await desk.controller.start()
  await laptop.controller.start()
  await pair(w, desk, employee)
  await pair(w, laptop, employee, 'macos')
  assert.equal(desk.phase(), 'pin_setup')
  assert.equal(laptop.phase(), 'pin_setup')
  assert.deepEqual(desk.keep(await desk.controller.setInitialPin('11112222')), { ok: true })
  assert.deepEqual(laptop.keep(await laptop.controller.setInitialPin('33334444')), {
    ok: false,
    code: 'MANAGED_REVISION_CONFLICT'
  })
  assert.equal(laptop.phase(), 'signed_out', 'the existing PIN is used here too')
  assert.deepEqual(laptop.keep(await laptop.controller.signIn('33334444')), {
    ok: false,
    code: 'MANAGED_PIN_INVALID'
  })
  assert.deepEqual(laptop.keep(await laptop.controller.signIn('11112222')), { ok: true })
  assertNoLeaks(w, [desk, laptop], ['11112222', '33334444'])
  desk.controller.dispose()
  laptop.controller.dispose()
})

test('ten consecutive wrong PINs lock the employee until an owner reset', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  for (let i = 0; i < 9; i++) {
    assert.deepEqual(desk.keep(await desk.controller.signIn('99999999')), {
      ok: false,
      code: 'MANAGED_PIN_INVALID'
    })
  }
  assert.deepEqual(desk.keep(await desk.controller.signIn('99999999')), {
    ok: false,
    code: 'MANAGED_PIN_LOCKED'
  })
  assert.equal(desk.controller.status().pinLocked, true)
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: false, code: 'MANAGED_PIN_LOCKED' })
  assert.equal(desk.phase(), 'signed_out')
  assertNoLeaks(w, [desk], [PIN, '99999999'])
  desk.controller.dispose()
})

test('owner-approved reset: 5 s polls, old PIN locked, no automatic sign-in, both computers use the new PIN', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  const laptop = device(w, 'laptop')
  await enrolAndSignIn(w, desk, employee)
  await enrolAndSignIn(w, laptop, employee, 'macos')
  await desk.controller.signOut()
  await w.clock.advance(1_000)

  const reset = desk.keep(await desk.controller.requestPinReset())
  assert.ok(reset.ok)
  assert.equal(desk.phase(), 'reset_pending')
  assert.equal(desk.controller.status().request?.kind, 'pin_reset')
  const requestedAt = w.clock.now()
  await w.clock.advance(15_000)
  const polls = w.server.log
    .filter(entry => entry.op === 'pair-status' && entry.at >= requestedAt)
    .map(entry => entry.at)
  assert.equal(polls.length, 3)
  for (let i = 1; i < polls.length; i++) assert.ok(polls[i]! - polls[i - 1]! >= 5_000)
  assert.ok(polls[0]! - requestedAt >= 5_000)

  w.server.approve(w.server.requestByCode(reset.ok ? reset.matchingCode : '').id)
  await w.clock.advance(5_000)
  assert.equal(desk.phase(), 'reset_approved')
  assert.equal(desk.controller.status().pinLocked, true)

  // Approval revoked every employee session: the laptop is gated at its next policy contact.
  await w.clock.advance(60_000)
  assert.equal(laptop.phase(), 'signed_out')
  assert.equal(laptop.engine.isOpen, false)
  assert.deepEqual(laptop.keep(await laptop.controller.signIn(PIN)), {
    ok: false,
    code: 'MANAGED_PIN_LOCKED'
  })

  const NEW_PIN = '00000042'
  assert.deepEqual(desk.keep(await desk.controller.setResetPin(NEW_PIN)), { ok: true })
  assert.equal(desk.phase(), 'signed_out')
  const signIns = w.net.ops('desk').filter(op => op === 'pin-signin').length
  await w.clock.advance(60_000)
  assert.equal(
    w.net.ops('desk').filter(op => op === 'pin-signin').length,
    signIns,
    'no automatic sign-in after reset'
  )
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: false, code: 'MANAGED_PIN_INVALID' })
  assert.deepEqual(desk.keep(await desk.controller.signIn(NEW_PIN)), { ok: true })
  assert.deepEqual(laptop.keep(await laptop.controller.signIn(NEW_PIN)), { ok: true })
  assert.equal(w.server.liveSessions().length, 2)
  assertNoLeaks(w, [desk, laptop], [PIN, NEW_PIN])
  desk.controller.dispose()
  laptop.controller.dispose()
})

test('a reset never revives a revoked device and a PIN never enrols one', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  const laptop = device(w, 'laptop')
  await enrolAndSignIn(w, desk, employee)
  await enrolAndSignIn(w, laptop, employee, 'macos')
  await laptop.controller.signOut()
  await w.clock.advance(1_000)
  w.server.revokeDevice(laptop.controller.status().device?.id as string)
  assert.deepEqual(laptop.keep(await laptop.controller.requestPinReset()), {
    ok: false,
    code: 'MANAGED_DEVICE_REVOKED'
  })
  assert.equal(laptop.phase(), 'revoked')
  assert.equal(laptop.store.value, null)
  const before = w.net.log.length
  assert.deepEqual(laptop.keep(await laptop.controller.signIn(PIN)), { ok: false, code: 'INVALID_STATE' })

  const stranger = device(w, 'stranger')
  await stranger.controller.start()
  assert.deepEqual(stranger.keep(await stranger.controller.signIn(PIN)), { ok: false, code: 'INVALID_STATE' })
  assert.equal(w.net.log.length, before + 1, 'only the stranger start-up capabilities call')
  assert.equal(desk.phase(), 'active', 'other devices are unaffected')
  assertNoLeaks(w, [desk, laptop, stranger], [PIN])
  for (const rig of [desk, laptop, stranger]) rig.controller.dispose()
})

test('reset denial, cancellation and expiry return to sign-in', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  await desk.controller.signOut()
  await w.clock.advance(1_000)

  const denied = desk.keep(await desk.controller.requestPinReset())
  assert.ok(denied.ok)
  w.server.deny(w.server.requestByCode(denied.ok ? denied.matchingCode : '').id)
  await w.clock.advance(5_000)
  assert.equal(desk.phase(), 'signed_out')
  assert.equal(desk.controller.status().lastError, 'MANAGED_OWNER_DENIED')

  const cancelled = desk.keep(await desk.controller.requestPinReset())
  assert.ok(cancelled.ok)
  desk.controller.cancelPinReset()
  assert.equal(desk.phase(), 'signed_out')
  const polls = w.server.log.filter(entry => entry.op === 'pair-status').length
  await w.clock.advance(30_000)
  assert.equal(w.server.log.filter(entry => entry.op === 'pair-status').length, polls)
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: true }, 'old PIN still valid')
  await desk.controller.signOut()
  await w.clock.advance(1_000)

  // The cancelled request is still pending server-side until it expires; a new one waits for that.
  await w.clock.advance(300_000)
  const approved = desk.keep(await desk.controller.requestPinReset())
  assert.ok(approved.ok)
  w.server.approve(w.server.requestByCode(approved.ok ? approved.matchingCode : '').id)
  await w.clock.advance(5_000)
  assert.equal(desk.phase(), 'reset_approved')
  await w.clock.advance(300_000)
  assert.equal(desk.phase(), 'signed_out')
  assert.equal(desk.controller.status().lastError, 'MANAGED_REQUEST_EXPIRED')
  assert.deepEqual(desk.keep(await desk.controller.setResetPin('12121212')), {
    ok: false,
    code: 'INVALID_STATE'
  })
  assertNoLeaks(w, [desk], [PIN, '12121212'])
  desk.controller.dispose()
})
