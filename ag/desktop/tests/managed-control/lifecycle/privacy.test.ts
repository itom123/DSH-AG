// Ported to the composed client by time-combined/scripts/port-lifecycle-tests.py from
// ../../../lifecycle/test/privacy.test.ts (sha256 a8da4c82...), then formatted with Prettier (desktop options).
// Changes: imports; beginMetered -> gateway(); composition nonce windows (see the script).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCAL_CODES, MANAGED_CODES } from '../../../src/main/managed/contract.ts'
import { PIN, assertNoLeaks, device, enrolAndSignIn, exposed, world } from '../sim/composed-rig.ts'

const DOCS =
  process.env.HARNESS_DOCS ??
  'E:/Documents E/Sub2API-ClawHub Project/worktrees/managed-harness-employees-20261213/docs/fork'
const fixture = JSON.parse(readFileSync(join(DOCS, 'HARNESS-MANAGED-V1.fixture.json'), 'utf8'))
const private_ = fixture.synthetic_private_source_only as Record<string, string>
const sentinels = Object.values(private_)
/** Numeric funding/usage figures must not leak even without their labels. */
const figures = sentinels
  .map(value => /\d+\.\d+/.exec(value)?.[0])
  .filter((value): value is string => !!value)
const SAFE = new Set<string>([...MANAGED_CODES, ...LOCAL_CODES])
const chat = new TextEncoder().encode('{"model":"fixture-chat-alias","messages":[]}')

test('privacy sentinels never cross into status, events, results, engine views or storage', async () => {
  const w = world()
  w.server.leakMessage = `upstream said: ${private_.raw_service_error} key=${private_.owner_raw_key}`
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)

  // An inconsistent diagnostic cannot authenticate an employee error.
  await desk.controller.signOut()
  await w.clock.advance(1_000)
  assert.deepEqual(desk.keep(await desk.controller.signIn('99999999')), {
    ok: false,
    code: 'UNEXPECTED_RESPONSE'
  })
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: true })

  // Owner balance or subscriptions inside a policy: rejected, never policy contact.
  w.server.mutateNext('heartbeat', value => ({
    ...value,
    owner_balance: private_.owner_balance,
    subscriptions: [private_.owner_subscriptions]
  }))
  await w.clock.advance(60_000)
  assert.equal(desk.controller.status().lastError, 'UNEXPECTED_RESPONSE')

  await desk.controller.revalidate()

  // Another employee's usage inside quota: not delivered to the quota helper.
  w.server.mutateNext('quota', value => ({
    ...value,
    other_employees: [{ usage: private_.other_employee_usage }]
  }))
  assert.deepEqual(desk.keep(await desk.controller.readDevice('quota')), {
    ok: false,
    code: 'UNEXPECTED_RESPONSE'
  })

  await desk.controller.revalidate()

  // Gateway funding/provider failures: the caller sees a safe code only.
  for (const [status, body] of [
    [503, { error: { code: 'MANAGED_ACCESS_UNAVAILABLE', type: 'x', message: private_.raw_service_error } }],
    [
      402,
      { error: { code: 'insufficient_funds', type: 'billing', message: `balance ${private_.owner_balance}` } }
    ],
    [500, { code: 500, message: private_.raw_service_error, data: { balance: private_.owner_balance } }]
  ] as const) {
    // proof sends the request; the forced answer is the server's, reduced to an allowlisted code.
    w.server.forceNext('gateway', status, body)
    const result = desk.keep(await desk.controller.gateway('chat', { body: chat }))
    assert.ok(!result.ok)
    const code = result.ok ? null : result.code
    assert.ok(code && SAFE.has(code), String(code))
    assert.equal(result.ok ? 0 : result.status, status)
    await desk.controller.revalidate()
  }

  // A refresh grant carrying a raw key is refused (fail closed) and the session it named is retired.
  w.server.mutateNext('refresh', value => ({ ...value, raw_key: private_.owner_raw_key }))
  await w.clock.advance(9 * 60_000)
  assert.equal(desk.phase(), 'signed_out')
  await w.clock.advance(1_000)
  assert.equal(w.server.liveSessions(desk.controller.status().device?.id).length, 0)

  // AG's normal envelope from shared middleware: normalised, message dropped.
  w.server.forceNext('capabilities', 500, { code: 500, message: private_.raw_service_error })
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: false, code: 'NETWORK_UNAVAILABLE' })
  assert.deepEqual(desk.keep(await desk.controller.signIn(PIN)), { ok: true })

  const outside = exposed(desk)
  for (const value of [...sentinels, ...figures]) assert.ok(!outside.includes(value), `leaked ${value}`)
  assertNoLeaks(w, [desk], [...sentinels, ...figures, PIN, '99999999'])
  for (const write of desk.store.writes) {
    const record = write === '<cleared>' ? {} : JSON.parse(write)
    assert.deepEqual(
      Object.keys(record).filter(
        key => !['v', 'scope', 'enrolment', 'session', 'retirement', 'disconnect'].includes(key)
      ),
      []
    )
  }
  desk.controller.dispose()
})

test('status and events are an allowlisted, credential-free surface in every phase', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, employee)
  w.server.pauseEmployee(employee)
  await w.clock.advance(60_000)
  w.server.pauseEmployee(employee, false)
  await w.clock.advance(60_000)
  w.net.offline.add('desk')
  await w.clock.advance(240_000)
  await desk.controller.lock()
  w.net.offline.delete('desk')
  await w.clock.advance(60_000)
  await desk.controller.disconnect()
  await w.clock.advance(1_000)
  const phases = new Set(desk.statuses.map(status => status.phase))
  for (const phase of ['active', 'paused', 'offline', 'locked', 'disconnect_pending', 'unpaired']) {
    assert.ok(phases.has(phase as never), phase)
  }
  const statusKeys = [
    'phase',
    'employee',
    'device',
    'group',
    'pinSet',
    'pinLocked',
    'images',
    'request',
    'retirement',
    'revocation',
    'lastError'
  ]
  for (const status of desk.statuses) assert.deepEqual(Object.keys(status), statusKeys)
  for (const event of desk.events) {
    assert.ok(['phase', 'operation', 'storage'].includes(event.type))
    if (event.type === 'operation')
      assert.ok(event.outcome === 'ok' || event.outcome === 'lost' || SAFE.has(event.outcome))
  }
  assertNoLeaks(w, [desk], [PIN])
  desk.controller.dispose()
})
