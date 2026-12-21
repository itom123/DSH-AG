import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertNoLeaks, enrolAndSignIn, composedDevice, PIN, settle, world } from './sim/composed-rig.ts'

import { STATUS } from './sim/server.ts'
import type { ManagedCode } from '../../src/main/managed/proof/index.ts'

const LEAK = 'PRIVATE_SYNTHETIC_RAW_DIAGNOSTIC'
const CHAT = JSON.stringify({ model: 'synthetic-model', messages: [{ role: 'user', content: 'synthetic' }] })

test('fix 1: a session-ending gateway refusal reaches the caller with the server code, never CANCELLED', async () => {
  const cases: [ManagedCode, string][] = [
    ['MANAGED_REAUTHORIZE_REQUIRED', 'reauthorize_required'], // C: key/security epoch change on /v1/*
    ['MANAGED_DEVICE_REVOKED', 'revoked'], // C: device revoked while its session is still live
    ['MANAGED_PIN_LOCKED', 'signed_out'], // modelled
    ['MANAGED_PIN_REQUIRED', 'signed_out'] // modelled
  ]
  for (const [code, phase] of cases) {
    const w = world()
    const employee = w.server.addEmployee()
    const rig = composedDevice(w, `laptop-${phase}`)
    await enrolAndSignIn(w, rig, employee)
    const status = STATUS[code]
    if (code === 'MANAGED_DEVICE_REVOKED') w.server.revokeDevice(rig.controller.status().device?.id as string)
    if (code === 'MANAGED_REAUTHORIZE_REQUIRED') w.server.replaceKey(employee)
    w.server.forceNext('gateway', status, { code, message: code })
    const r = rig.keep(await rig.controller.gateway('chat', { body: CHAT }))
    assert.deepEqual(r, { ok: false, code, status }, `${code}: the caller learns why`)
    assert.equal(rig.phase(), 'signed_out', `${code}: the session ends immediately`)
    assert.equal(rig.engine.isOpen, false, `${code}: the engine is gated immediately`)
    assert.equal(rig.controller.binding(), null, `${code}: no session binding remains`)
    await settle()
    assert.equal(rig.phase(), phase, `${code}: the controller still reacts`)
    const before = rig.used['gateway'] ?? 0
    const again = rig.keep(await rig.controller.gateway('chat', { body: CHAT }))
    assert.equal(again.ok, false)
    assert.equal((rig.used['gateway'] ?? 0) - before, 0, `${code}: stale authority is refused locally`)
    assertNoLeaks(w, [rig], [LEAK])
  }

  const diagnosticWorld = world()
  const diagnosticRig = composedDevice(diagnosticWorld, 'diagnostic')
  await enrolAndSignIn(diagnosticWorld, diagnosticRig, diagnosticWorld.server.addEmployee())
  const diagnosticCode = 'MANAGED_PIN_REQUIRED'
  const diagnosticStatus = STATUS[diagnosticCode]
  diagnosticWorld.server.forceNext('gateway', diagnosticStatus, {
    code: diagnosticCode,
    message: `${LEAK} ${diagnosticCode}`
  })
  assert.deepEqual(await diagnosticRig.controller.gateway('chat', { body: CHAT }), {
    ok: false,
    code: 'UNEXPECTED_RESPONSE',
    status: diagnosticStatus
  })
  assert.equal(diagnosticRig.phase(), 'offline')
  assert.ok(diagnosticRig.store.record?.enrolment)
  await diagnosticRig.controller.revalidate()
  assert.equal(diagnosticRig.phase(), 'active')
  assertNoLeaks(diagnosticWorld, [diagnosticRig], [LEAK])
  diagnosticRig.controller.dispose()
})

test('fix 2: PIN_REQUIRED on sign-in moves the phase to pin_setup at once (status and engine agree)', async () => {
  const code = 'MANAGED_PIN_REQUIRED'
  const w = world()
  const employee = w.server.addEmployee()
  const rig = composedDevice(w, 'laptop')
  await enrolAndSignIn(w, rig, employee)
  assert.deepEqual(await rig.controller.signOut(), { ok: true })
  await w.clock.advance(1_000)
  w.server.forceNext('pin-signin', STATUS[code], { code, message: code })
  assert.deepEqual(rig.keep(await rig.controller.signIn(PIN)), { ok: false, code })
  const status = rig.controller.status()
  assert.equal(status.pinSet, false)
  assert.equal(status.phase, 'pin_setup', 'phase follows pinSet')
  assert.equal(rig.engine.lastGate()?.reason, 'pin_setup', 'engine gate reason follows the phase')
  assert.equal(rig.statuses.at(-1)?.phase, 'pin_setup', 'the published status agrees')

  const diagnosticWorld = world()
  const diagnosticEmployee = diagnosticWorld.server.addEmployee()
  const diagnosticRig = composedDevice(diagnosticWorld, 'diagnostic-pin')
  await enrolAndSignIn(diagnosticWorld, diagnosticRig, diagnosticEmployee)
  assert.deepEqual(await diagnosticRig.controller.signOut(), { ok: true })
  await diagnosticWorld.clock.advance(1_000)
  diagnosticWorld.server.forceNext('pin-signin', STATUS[code], { code, message: `${LEAK} ${code}` })
  assert.deepEqual(diagnosticRig.keep(await diagnosticRig.controller.signIn(PIN)), {
    ok: false,
    code: 'UNEXPECTED_RESPONSE'
  })
  const diagnosticStatus = diagnosticRig.controller.status()
  assert.equal(diagnosticStatus.pinSet, true)
  assert.notEqual(diagnosticStatus.phase, 'pin_setup')
  assertNoLeaks(w, [rig], [LEAK])
  assertNoLeaks(diagnosticWorld, [diagnosticRig], [LEAK])
  diagnosticRig.controller.dispose()
})
