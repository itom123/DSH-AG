// Synthetic adversarial envelopes. These are not claims about real service responses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readOk } from '../../src/main/managed/contract.ts'
import { errorFromResponse } from '../../src/main/managed/proof/index.ts'
import { managedIssue, readQuota } from '../../src/main/managed/index.ts'
import { device, world, enrolAndSignIn, assertNoLeaks, PIN, settle } from './sim/composed-rig.ts'

const revoked = 'MANAGED_DEVICE_REVOKED'
const good = { code: revoked, message: revoked }
const nested = { error: { ...good, type: 'managed_error' } }
const chat = { body: '{"model":"fixture-chat-alias","messages":[]}' }
const hostile: [string, number, unknown][] = [
  ['unknown gateway type', 403, { error: { ...good, type: 'other' } }],
  ['diagnostic message', 403, { ...good, message: 'diagnostic' }],
  ['unexpected data', 403, { ...good, data: null }],
  ['gateway diagnostic', 403, { error: { ...nested.error, message: 'diagnostic' } }],
  ['gateway extra data', 403, { error: { ...nested.error, data: {} } }],
  ['duplicate', 403, '{"code":"MANAGED_UNKNOWN","code":"MANAGED_DEVICE_REVOKED","message":"x"}'],
  [
    'escaped duplicate',
    403,
    '{"code":"MANAGED_UNKNOWN","co\\u0064e":"MANAGED_DEVICE_REVOKED","message":"x"}'
  ],
  [
    'nested duplicate',
    403,
    '{"error":{"type":"x","message":"x","code":"unknown","code":"MANAGED_DEVICE_REVOKED"}}'
  ],
  ['conflicting codes', 403, { ...good, error: { code: 'MANAGED_PAIRING_DENIED' } }],
  ['two matching codes', 403, { ...good, ...nested }],
  ['unknown flat and recognized nested', 403, { code: 'unknown', ...nested }],
  ['invalid nested', 403, { ...good, error: [] }],
  ['invalid type', 403, { error: { ...good, type: [revoked] } }],
  ['array code', 403, { code: [revoked], message: revoked }],
  ['array body', 403, [good]],
  ['array message', 403, { code: revoked, message: [] }],
  ['message only', 403, { message: revoked }],
  ['no message', 403, { code: revoked }],
  ['numeric middleware code', 403, { code: 403, reason: revoked, message: 'x' }],
  ['stringified JSON', 403, JSON.stringify(JSON.stringify(good))],
  ['wrong status', 429, good],
  ['wrong nested status', 401, nested],
  ['unsolicited redirect', 307, good],
  ['wrong success status', 202, good],
  ['wrong PIN lock status', 403, { code: 'MANAGED_PIN_LOCKED', message: 'x' }],
  ['wrong reapproval status', 500, { code: 'MANAGED_REAUTHORIZE_REQUIRED', message: 'x' }],
  ['too long', 403, { ...good, pad: 'x'.repeat(17000) }],
  ['second value', 403, JSON.stringify(good) + ' null']
]
for (const route of ['gateway', 'quota'] as const) {
  test(route + ' ambiguous, invalid and status-mismatched errors have no lifecycle authority', async () => {
    const w = world()
    const desk = device(w, 'desk')
    await enrolAndSignIn(w, desk, w.server.addEmployee())
    const before = desk.controller.binding()
    const failures: string[] = []
    for (const [label, status, body] of hostile) {
      w.server.forceNext(route, status, body)
      const result = desk.keep(
        await (route === 'gateway' ? desk.controller.gateway('chat', chat) : readQuota(desk.controller))
      )
      if (
        result.ok ||
        !desk.store.record?.session ||
        !desk.store.record.enrolment ||
        desk.phase() !== 'offline'
      )
        failures.push(label)
      if (desk.phase() === 'offline') {
        assert.equal(desk.engine.isOpen, false)
        await desk.controller.revalidate()
      }
      if (desk.phase() !== 'active') break
    }
    assert.deepEqual(failures, [])
    assert.deepEqual(desk.controller.binding(), before)
    assert.equal(desk.used[route], hostile.length)
    assertNoLeaks(w, [desk], [PIN])
    desk.controller.dispose()
  })
}

test('raw display mapping and proof agree on canonical statuses and reject collisions', () => {
  for (const [label, status, body] of hostile) {
    const display = managedIssue(status, typeof body === 'string' ? body : JSON.stringify(body))
    assert.equal(display.removesInstallation || display.clearsSession, false, label)
    assert.notEqual(errorFromResponse(status, body).reason, 'server', label)
  }
  for (const body of [good, nested]) {
    assert.equal(errorFromResponse(403, body).code, revoked)
    assert.equal(managedIssue(403, body).removesInstallation, true)
  }
  for (const status of [402, 429, 502, 503]) {
    const code = 'MANAGED_ACCESS_UNAVAILABLE'
    assert.equal(
      errorFromResponse(status, { error: { code, message: code, type: 'permission_error' } }).code,
      code
    )
  }
})

test('split UTF-8 error body validates before destructive reactions, preserving valid nested PIN_LOCKED 429', async t => {
  const w = world()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, w.server.addEmployee())
  const routed = globalThis.fetch
  t.after(() => {
    globalThis.fetch = routed
    desk.controller.dispose()
  })
  globalThis.fetch = async (input, init) => {
    const response = await routed(input, init)
    if (response.status === 200) return response
    const bytes = new Uint8Array(await response.arrayBuffer())
    const body = new ReadableStream({
      start(c) {
        for (const byte of bytes) c.enqueue(Uint8Array.of(byte))
        c.close()
      }
    })
    return new Response(body, { status: response.status, headers: response.headers })
  }
  w.server.forceNext(
    'gateway',
    403,
    '{"code":"UNKNOWN","co\\u0064e":"MANAGED_DEVICE_REVOKED","message":"🧪"}'
  )
  assert.deepEqual(await desk.controller.gateway('chat', chat), {
    ok: false,
    code: 'UNEXPECTED_RESPONSE',
    status: 403
  })
  assert.equal(desk.phase(), 'offline')
  await desk.controller.revalidate()
  const code = 'MANAGED_PIN_LOCKED'
  w.server.forceNext('gateway', 429, {
    error: { code, type: 'managed_error', message: '🧪 secret diagnostic' }
  })
  assert.equal((await desk.controller.gateway('chat', chat)).ok, false)
  await desk.controller.revalidate()
  assert.equal(desk.phase(), 'active')
  w.server.forceNext('gateway', 429, { error: { code, type: 'managed_error', message: code } })
  assert.deepEqual(desk.keep(await desk.controller.gateway('chat', chat)), { ok: false, code, status: 429 })
  await settle()
  assert.equal(desk.phase(), 'signed_out')
  assert.equal(desk.controller.status().pinLocked, true)
  assert.ok(desk.store.record?.enrolment)
  assertNoLeaks(w, [desk], [PIN, 'secret diagnostic'])
})

test('capabilities alone cannot reopen after an authoritative outage', async () => {
  const w = world()
  const desk = device(w, 'desk')
  await enrolAndSignIn(w, desk, w.server.addEmployee())
  const code = 'MANAGED_NOT_AVAILABLE'
  for (let i = 0; i < 2; i++) w.server.forceNext('challenge', 503, { code, message: code })
  assert.deepEqual(await readQuota(desk.controller), { ok: false, code })
  const start = desk.engine.calls.length
  await w.clock.advance(61_000)
  assert.equal(desk.phase(), 'unavailable')
  assert.equal(
    desk.engine.calls.slice(start).some(e => e.kind === 'open'),
    false
  )
  await w.clock.advance(61_000)
  assert.equal(desk.phase(), 'active')
  desk.controller.dispose()
})

test('a known code cannot make a malformed reply destructive or acknowledge a disconnect', async () => {
  const w = world()
  const desk = device(w, 'strict')
  await enrolAndSignIn(w, desk, w.server.addEmployee())
  const before = desk.controller.binding()
  for (const body of [
    nested,
    { ...good, message: 'diagnostic' },
    { ...good, data: {} },
    { error: { ...nested.error, extra: 'x' } },
    { ...nested, ok: true }
  ]) {
    w.server.forceNext('quota', 403, body)
    assert.equal((await readQuota(desk.controller)).ok, false)
    assert.equal(desk.phase(), 'offline')
    assert.ok(desk.store.record?.enrolment)
    await desk.controller.revalidate()
    assert.deepEqual(desk.controller.binding(), before)
  }
  assert.equal(readOk({ ok: true, data: {} }), false)
  assert.equal(readOk({ ok: true }), true)
  w.server.forceNext('disconnect', 200, { ok: true, error: 'no' })
  await desk.controller.disconnect()
  assert.equal(desk.controller.status().revocation, 'pending')
  await desk.controller.flushRetirement()
  assert.equal(desk.controller.status().revocation, 'confirmed')
  desk.controller.dispose()
})

for (const route of ['quota', 'gateway'] as const) {
  test(
    route + ' requires JSON authority, retains pairing on ambiguity and honours a real revocation',
    async t => {
      const w = world()
      const desk = device(w, 'media')
      await enrolAndSignIn(w, desk, w.server.addEmployee())
      const routed = globalThis.fetch
      t.after(() => {
        globalThis.fetch = routed
        desk.controller.dispose()
      })
      let media = ''
      globalThis.fetch = async (input, init) => {
        const response = await routed(input, init)
        if (response.status !== 403) return response
        response.headers.set('content-type', media)
        return response
      }
      const read = () =>
        route === 'quota' ? readQuota(desk.controller) : desk.controller.gateway('chat', chat)
      for (media of ['text/plain', 'application/json; charset=utf-16', 'application/json, text/plain']) {
        w.server.forceNext(route, 403, route === 'quota' ? good : nested)
        assert.equal((await read()).ok, false)
        assert.equal(desk.phase(), 'offline')
        assert.ok(desk.store.record?.enrolment)
        assert.ok(!desk.engine.isOpen)
        await desk.controller.revalidate()
        assert.equal(desk.phase(), 'active')
      }
      media = 'application/json; charset=UTF-8'
      // Conforming refusal alone: stop spending, keep pairing, confirm with one signed binding read.
      w.server.forceNext(route, 403, route === 'quota' ? good : nested)
      assert.equal((await read()).ok, false)
      assert.equal(desk.phase(), 'signed_out')
      assert.equal(desk.engine.isOpen, false)
      await settle()
      assert.equal(desk.phase(), 'signed_out')
      assert.ok(desk.store.record?.enrolment && !desk.store.record.session)
      const spendBefore = desk.used.gateway ?? 0
      const spendAttempt = await desk.controller.gateway('chat', chat)
      assert.equal(spendAttempt.ok, false)
      assert.equal(desk.used.gateway ?? 0, spendBefore)
      assert.equal(w.net.ops('media').filter(op => op === 'binding').length, 1)
      // A real server-side revocation is honoured once the binding confirms it.
      assert.deepEqual(await desk.controller.signIn(PIN), { ok: true })
      await settle()
      w.server.revokeDevice(desk.controller.status().device?.id as string)
      w.server.forceNext(route, 403, route === 'quota' ? good : nested)
      assert.equal((await read()).ok, false)
      assert.equal(desk.phase(), 'signed_out')
      assert.equal(desk.engine.isOpen, false)
      const revokedSpend = desk.used.gateway ?? 0
      const revokedAttempt = await desk.controller.gateway('chat', chat)
      assert.equal(revokedAttempt.ok, false)
      assert.equal(desk.used.gateway ?? 0, revokedSpend)
      await settle()
      assert.equal(desk.phase(), 'revoked')
      assert.ok(!desk.store.record?.enrolment)
    }
  )
}
