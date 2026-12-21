import assert from 'node:assert/strict'
import test from 'node:test'
import { allowance } from '../../src/main/managed/allowance.ts'
import { employeeMcp } from '../../src/main/managed/controller.ts'
import { mcpFixture } from '../mcp-fixture.ts'
import { PIN, assertNoLeaks, device, enrolAndSignIn, pair, settle, world } from './sim/composed-rig.ts'

const input = (invitation: string) => ({
  invitation,
  alias: 'Desk',
  hostname: '',
  os: 'windows' as const,
  appVersion: '1.0.0'
})
const denial = (code: string) => ({ code, message: code })

test('MCP opens only the current enrolment across refresh, lock, login, restart and both replacement paths', async t => {
  const p = await mcpFixture(t)
  const w = world()
  const employee = w.server.addEmployee()
  const first = device(w, 'desk')
  t.after(() => first.controller.dispose())
  await enrolAndSignIn(w, first, employee)
  const access = (d: typeof first) => {
    const binding = d.controller.binding()!
    assert.ok(binding)
    assert.deepEqual(Object.keys(binding).sort(), ['deviceId', 'employeeId', 'epoch', 'groupId'])
    assert.equal(
      employeeMcp({ ...binding }, p.store(), () => true),
      undefined
    )
    return employeeMcp(binding, p.store(), () => true)!(() => true)
  }
  const key = 'mcp-client/service-client-' + 'd'.repeat(64)
  const read = { action: 'read', key }
  const write = {
    action: 'put',
    key,
    version: null,
    record: {
      kind: 'grant',
      payload: {
        version: 1,
        type: 'mcp-oauth-client',
        issuer: 'https://issuer.fixture.invalid',
        information: { client_id: 'fixture' }
      }
    }
  }
  const original = access(first)
  assert.ok(Object(await original(write)).version)
  const id = first.controller.binding()!.deviceId
  await w.clock.advance(570000)
  assert.ok(first.used.refresh)
  assert.ok(Object(await original(read)).record)
  await first.controller.lock()
  await settle()
  assert.equal(Object(await original(read)).error, 'AG_MCP_STALE')
  assert.ok((await first.controller.signIn(PIN)).ok)
  assert.ok(Object(await access(first)(read)).record)
  assert.equal(Object(await original(write)).error, 'AG_MCP_STALE')
  first.controller.dispose()
  const next = device(w, 'desk', first.store)
  t.after(() => next.controller.dispose())
  await next.controller.start()
  await settle()
  assert.ok(Object(await access(next)(read)).record)
  for (const cancel of [false, true]) {
    await next.controller.signOut()
    await settle()
    const attempt = await next.controller.startPairing(
      input(w.server.invite(employee, cancel ? id : undefined))
    )
    assert.equal(attempt.ok, cancel)
    if (cancel) next.controller.cancelPairing()
    assert.ok((await next.controller.signIn(PIN)).ok)
    assert.ok(Object(await access(next)(read)).record)
  }
  const before = access(next)
  await next.controller.signOut()
  await settle()
  await pair(w, next, employee)
  assert.ok((await next.controller.signIn(PIN)).ok)
  assert.equal(next.controller.binding()!.deviceId, id)
  assert.equal(Object(await before(read)).error, 'AG_MCP_STALE')
  const replaced = access(next)
  assert.ok(!Object(await replaced(read)).record)
  assert.ok(Object(await replaced(write)).version)
  const fresh = device(w, 'other')
  t.after(() => fresh.controller.dispose())
  await fresh.controller.start()
  const invitation = await fresh.controller.startPairing(input(w.server.invite(employee, id)))
  assert.ok(invitation.ok)
  w.server.approve(w.server.requestByCode(invitation.matchingCode).id)
  await w.clock.advance(10000)
  await next.controller.revalidate()
  await settle()
  assert.equal(next.phase(), 'revoked')
  assert.equal(Object(await replaced(read)).error, 'AG_MCP_STALE')
  assert.ok((await fresh.controller.signIn(PIN)).ok)
  assert.notEqual(fresh.controller.binding()!.deviceId, id)
  assert.ok(!Object(await access(fresh)(read)).record)
  assert.equal((await p.files()).length, 2)
  assert.equal(w.server.gatewayCalls.length, 0)
  assertNoLeaks(w, [first, next, fresh])
})

test('old capabilities cannot start new pairing and do not orphan a legacy installation', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const old = device(w, 'old')
  await enrolAndSignIn(w, old, employee)
  await old.controller.signOut()
  await settle()
  w.server.capabilities = { ...(w.server.capabilities as object), features: { employee_key_quota: true } }
  const fresh = device(w, 'new')
  await fresh.controller.start()
  assert.deepEqual(await fresh.controller.startPairing(input(w.server.invite(employee))), {
    ok: false,
    code: 'MANAGED_DEVICE_KEY_UPGRADE_REQUIRED'
  })
  assert.equal(w.net.ops('new').includes('pair-start'), false)
  assert.deepEqual(await old.controller.signIn(PIN), { ok: true })
  assert.ok((await old.controller.readDevice('quota')).ok)
  assert.ok(!(await old.controller.readDevice('allowance')).ok)
  assert.equal(w.net.ops('old').includes('allowance'), false)
  assertNoLeaks(w, [old, fresh])
  old.controller.dispose()
  fresh.controller.dispose()
})

test('same-installation rotation can cancel, then recovers the approved device exactly once', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const d = device(w, 'desk')
  await enrolAndSignIn(w, d, employee)
  const id = d.controller.status().device!.id
  await d.controller.signOut()
  await settle()
  assert.ok(d.controller.canReplace)
  const before = d.store.value
  const started = await d.controller.startPairing(input(w.server.invite(employee, id)))
  assert.ok(started.ok)
  assert.equal(d.controller.status().device, null)
  d.controller.cancelPairing()
  assert.equal(d.store.value, before)
  assert.equal(d.controller.status().device?.id, id)
  assert.deepEqual(await d.controller.signIn(PIN), { ok: true })
  await d.controller.signOut()
  await settle()
  w.net.drop('pair-redeem', 'response', 'desk')
  await pair(w, d, employee)
  await w.clock.advance(5000)
  assert.equal(d.phase(), 'signed_out')
  assert.equal(d.controller.status().device?.id, id)
  assert.equal(w.server.devicesOf(employee).length, 1)
  assert.equal(w.server.issued.filter(i => i.kind === 'device').length, 2)
  const attempts = w.net.log.filter(r => r.op === 'pair-redeem').slice(-2)
  assert.deepEqual(JSON.parse(attempts[1].body), { ...JSON.parse(attempts[0].body), recover: true })
  const proofs = w.server.log.filter(r => r.op === 'pair-redeem').slice(-2)
  assert.ok(proofs[0].nonce && proofs[1].nonce && proofs[0].nonce !== proofs[1].nonce)
  assert.deepEqual(await d.controller.signIn(PIN), { ok: true })
  assertNoLeaks(w, [d])
  d.controller.dispose()
})

test('a restart after reauthorization requires the targeted owner approval and a new sign-in', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const d = device(w, 'desk')
  await enrolAndSignIn(w, d, employee)
  const id = d.controller.status().device!.id
  w.server.replaceKey(employee)
  await d.controller.revalidate()
  await settle()
  assert.equal(d.phase(), 'reauthorize_required')
  d.controller.dispose()
  const next = device(w, 'desk', d.store)
  await next.controller.start()
  await settle()
  assert.equal(next.phase(), 'reauthorize_required')
  assert.equal(next.controller.status().employee, null)
  assert.equal(next.controller.binding(), null)
  assert.equal(next.controller.canReplace, true)
  const calls = w.net.log.length
  assert.deepEqual(await next.controller.signIn(PIN), { ok: false, code: 'INVALID_STATE' })
  assert.deepEqual(await next.controller.requestPinReset(), { ok: false, code: 'INVALID_STATE' })
  assert.equal(w.net.log.length, calls)
  assert.equal((await next.controller.startPairing(input(w.server.invite(employee)))).ok, false)
  await pair(w, next, employee)
  assert.equal(next.controller.status().device?.id, id)
  assert.equal(next.controller.binding(), null)
  assert.deepEqual(await next.controller.signIn(PIN), { ok: true })
  assertNoLeaks(w, [d, next])
  next.controller.dispose()
})

test('two lost rotation receipts cannot replay, restore the old generation or open a workspace', async () => {
  const w = world()
  const employee = w.server.addEmployee()
  const d = device(w, 'desk')
  await enrolAndSignIn(w, d, employee)
  await d.controller.signOut()
  await settle()
  const old = d.store.value
  const attempts = () => w.net.ops('desk').filter(op => op === 'pair-redeem').length
  const before = attempts()
  w.net.drop('pair-redeem', 'response', 'desk')
  w.net.drop('pair-redeem', 'response', 'desk')
  await pair(w, d, employee)
  await w.clock.advance(600_000)
  assert.equal(attempts() - before, 2)
  assert.equal(w.server.issued.filter(i => i.kind === 'device').length, 2)
  assert.equal(d.store.value, old)
  d.controller.dispose()
  const restart = device(w, 'desk', d.store)
  await restart.controller.start()
  await settle()
  assert.equal(restart.phase(), 'revoked')
  assert.equal(restart.store.value, null)
  assert.equal(restart.controller.binding(), null)
  assert.equal(restart.engine.isOpen, false)
  assert.equal((await restart.controller.signIn(PIN)).ok, false)
  assert.equal(attempts() - before, 2)
  assert.equal(w.server.gatewayCalls.length, 0)
  assertNoLeaks(w, [d, restart])
  restart.controller.dispose()
})

test('signed allowance has exact scope, optional windows and dates, no private fields and explicit zero', async () => {
  const w = world()
  const d = device(w, 'desk')
  await enrolAndSignIn(w, d, w.server.addEmployee())
  const read = await d.controller.readDevice('allowance')
  assert.ok(read.ok)
  const { binding } = read
  const json = read.json as Record<string, unknown>
  const row = allowance(json, binding)
  assert.ok(row)
  assert.equal(row.windows[0].remaining, 0)
  assert.equal(row.windows[0].name, '7d')
  assert.ok(!('expiresAtMs' in row) && !('issuedAtMs' in row))
  const bare = { ...json, windows: [], key_mode: 'legacy' }
  assert.doesNotMatch(JSON.stringify(row), /employee_id|device_id|group_id|key_id|token/)
  assert.equal(allowance({ ...bare, remaining: 0 }, binding)?.remaining, 0)
  const locator = 'b'.repeat(64)
  assert.deepEqual(allowance({ ...json, history_locator_v1: locator }, binding), row)
  assert.equal(allowance({ ...bare, history_locator_v1: locator }, binding), undefined)
  for (const value of [null, false, 0, [locator], locator.toUpperCase(), '../' + locator, locator + '0'])
    assert.equal(allowance({ ...json, history_locator_v1: value }, binding), undefined)
  for (const patch of [
    { employee_id: 'other' },
    { device_id: '' },
    { group_id: 0 },
    { used: -1 },
    { issued_at: json.observed_at },
    { limit: null },
    { key_id: 1 },
    { expires_at: 'invalid' },
    { windows: [row.windows[0], row.windows[0]] }
  ])
    assert.equal(allowance({ ...bare, ...patch }, binding), undefined)
  const { limit: _, remaining: __, ...open } = json
  const unlimited = allowance(open, binding)!
  assert.ok(!('limit' in unlimited) && !('remaining' in unlimited))
  assertNoLeaks(w, [d])
  d.controller.dispose()
})

test('only matching device retirement removes v2 authority, with no effect from late old refusals', async () => {
  const w = world()
  const d = device(w, 'desk')
  const employee = w.server.addEmployee()
  await enrolAndSignIn(w, d, employee)
  const old = d.controller.binding()!
  const deny = () => w.server.forceNext('quota', 503, denial('MANAGED_ACCESS_UNAVAILABLE'))
  for (const code of ['MANAGED_LIMIT_REACHED', 'MANAGED_MODEL_UNAVAILABLE']) {
    w.server.forceNext('quota', code === 'MANAGED_LIMIT_REACHED' ? 429 : 403, denial(code))
    assert.equal((await d.controller.readDevice('quota')).ok, false)
  }
  assert.equal(w.net.ops('desk').includes('binding'), false)
  const gate = w.net.hold('binding', 'response', 'desk')
  w.server.mutateNext('binding', x => ({ ...x, state: 'retired' }))
  deny()
  await d.controller.readDevice('quota')
  await settle()
  deny()
  await d.controller.readDevice('quota')
  assert.equal(w.net.ops('desk').filter(x => x === 'binding').length, 1)
  await d.controller.signOut()
  await settle()
  await pair(w, d, employee)
  assert.deepEqual(await d.controller.signIn(PIN), { ok: true })
  gate.release()
  await settle()
  assert.equal(d.phase(), 'active')
  assert.notEqual(d.controller.binding()!.epoch, old.epoch)
  w.net.drop('binding', 'response', 'desk')
  deny()
  await d.controller.readDevice('quota')
  await settle()
  assert.equal(d.phase(), 'active')
  w.server.revokeDevice(old.deviceId)
  await d.controller.revalidate()
  await settle()
  assert.equal(d.phase(), 'revoked')
  assert.equal(d.controller.binding(), null)
  assert.equal(d.store.value, null)
  assert.equal(w.server.gatewayCalls.length, 0)
  assertNoLeaks(w, [d])
  d.controller.dispose()
})
