import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { inspect } from 'node:util'
import { setTimeout as pause } from 'node:timers/promises'
import { grantOf, parseSession, type Session } from '../src/main/client.ts'
import { DeliveryController, deliveryTiming, type DeliveryResult } from '../src/main/delivery.ts'
import {
  DeliveryProblem,
  deriveProofs,
  requestedScope,
  selectExchange,
  type DeliveryBinding,
  type DeliveryRecord
} from '../src/main/delivery-protocol.ts'
import fixture from './fixtures/delivery-v1.json' with { type: 'json' }
import { fakeAG, vault } from './delivery-fake.ts'
import { grant } from './fixture.ts'
import { Problem } from '../src/shared.ts'

// Synthetic loopback AG only (tests/delivery-fake.ts): fake grants and keys,
// no browser, account, model or provider. Short timings stand in for minutes.
const timing = { request: 2000, attempts: 3, acks: 3, backoff: 5, window: 5000 }
const sentinels = fixture.forbidden_sentinels

async function until(check: () => boolean, ms = 4000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw Error('Timed out waiting')
    await pause(5)
  }
}
function gate() {
  let open!: () => void
  const promise = new Promise<void>(resolve => (open = resolve))
  return { promise, open }
}
async function failure(work: Promise<unknown>) {
  const e = await work.then(
    () => assert.fail('expected a failure'),
    (e: unknown) => e
  )
  assert.ok(e instanceof DeliveryProblem, String(e))
  return e
}

async function setup(t: TestContext, renewal = false) {
  const fake = await fakeAG(t)
  const { ag } = fake
  const disk = vault()
  const old = renewal ? parseSession(grant(45)) : undefined
  disk.state.current = old
  const binding: DeliveryBinding = renewal
    ? { mode: 'renewal', owner: '45', replaces: grantOf(old!.refresh), ...requestedScope(ag.caps) }
    : { mode: 'login', ...requestedScope(ag.caps) }
  const controller = new DeliveryController({ origin: ag.origin, store: disk.store, timing })
  const secrets = new Set<string>()
  // The order is checked as each request arrives: identity before prepare,
  // grant and profile before ACK.
  ag.arrive.prepare = body => {
    secrets.add(body.delivery_secret)
    secrets.add(body.code_verifier)
    const r = disk.state.record()
    return r?.stage === 'preparing' &&
      r.id === body.delivery_id &&
      r.secret === body.delivery_secret &&
      r.pkce?.code === body.code
      ? undefined
      : 'record not durable before prepare'
  }
  ag.arrive.ack = body => {
    const r = disk.state.record()
    return r?.stage === 'prepared' && r.id === body.delivery_id && r.grant && r.profile
      ? undefined
      : 'grant and profile not durable before ACK'
  }
  // No output at all: no console line may carry a secret or proof.
  const lines: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
  const saved = methods.map(m => console[m])
  for (const m of methods) console[m] = (...args: unknown[]) => void lines.push(args.map(String).join(' '))
  t.after(() => methods.forEach((m, i) => (console[m] = saved[i])))
  // Everything secret this test saw, including derived proofs.
  const hidden = () => {
    const values = [...secrets]
    for (const r of ag.receipts.values())
      for (const secret of secrets)
        try {
          const p = deriveProofs(secret, r.grant, r.profile)
          values.push(p.access, p.refresh, ...p.wallets.map(w => w.access))
        } catch {
          // Not a delivery secret.
        }
    return values
  }
  const clean = (...things: unknown[]) => {
    for (const thing of things) {
      const text = [
        String(thing),
        (thing as Error)?.stack ?? '',
        inspect(thing, { depth: 6 }),
        JSON.stringify(thing) ?? ''
      ].join('\n')
      for (const secret of [...hidden(), ...sentinels])
        assert.ok(!text.includes(secret), 'leaked into ' + String(thing))
    }
    assert.deepEqual(lines, [])
    // Order violations seen on arrival, legacy exchanges and model calls.
    assert.deepEqual(ag.errors, [])
    assert.equal(ag.calls.legacy, 0)
    assert.equal(ag.calls.model, 0)
    for (const secret of hidden()) assert.ok(!fake.stored().includes(secret), 'AG kept a raw secret')
    for (const entry of disk.state.history) for (const s of sentinels) assert.ok(!entry.includes(s))
  }
  const restart = () => {
    const next = disk.restart()
    const again = new DeliveryController({ origin: ag.origin, store: next.store, timing })
    return { next, again }
  }
  // The process dies: its disk freezes and AG no longer hears from it.
  const crash = () => {
    disk.state.frozen = true
    ag.blackhole = true
  }
  return { ...fake, disk, old, binding, controller, clean, restart, crash, lines }
}

test('v1 login: durable before prepare and ACK, one key, no model call, no fallback', async t => {
  const { ag, authorize, only, liveKeys, disk, controller, binding, clean } = await setup(t)
  assert.equal(selectExchange(ag.caps), 'delivery-v1')
  const session = await controller.start(binding, authorize)
  const r = only()
  assert.equal(r.phase, 'active')
  assert.equal(liveKeys(), 1)
  assert.deepEqual(ag.order, ['prepare:200:pending', 'ack:200:active'])
  assert.deepEqual(disk.state.stages, ['preparing', 'prepared'])
  assert.equal(disk.state.record(), undefined)
  assert.equal(disk.state.commits, 1)
  assert.deepEqual(disk.state.session(), JSON.parse(JSON.stringify(session)))
  assert.equal(session.owner, '45')
  assert.equal(session.account.groupId, 31)
  assert.equal(session.account.keyId, 1234)
  assert.deepEqual(session.imageGroupIds, [31])
  assert.deepEqual(
    session.wallets?.map(w => [w.groupId, w.keyId]),
    [[7, undefined]]
  )
  assert.equal(session.deviceId, undefined)
  assert.equal(grantOf(session.refresh), r.grant)
  assert.deepEqual(ag.calls, {
    prepare: 1,
    status: 0,
    ack: 1,
    cancel: 0,
    refresh: 0,
    wallet: 0,
    legacy: 0,
    model: 0,
    replay: 0
  })
  assert.deepEqual(ag.errors, [])
  assert.equal(controller.busy, false)
  clean(session.account)
})

test('legacy stays legacy before capability; after opt-in nothing falls back', async t => {
  const { ag, authorize, disk, controller, binding, clean } = await setup(t)
  for (const caps of [
    { version: 1, pkce: 'S256' },
    { version: 1, pkce: 'S256', wallets: true, delivery_receipts_v1: false }
  ])
    assert.equal(selectExchange(caps), 'legacy')
  ag.plan.prepare = ['lose', 'lose', 'lose']
  ag.plan.status = ['lose']
  const e = await failure(controller.start(binding, authorize))
  assert.equal(e.failure, 'offline')
  assert.equal(e.code, 'offline')
  assert.equal(e.kept, true)
  // The receipt may exist: keep the record for status, never a legacy exchange.
  assert.equal(disk.state.record()?.stage, 'preparing')
  assert.equal(ag.calls.legacy, 0)
  assert.equal(ag.receipts.size, 0)
  clean(e)
})

test('a failed save before prepare sends nothing; before ACK it cancels the receipt', async t => {
  const { ag, authorize, disk, controller, binding, old, liveKeys, clean } = await setup(t, true)
  disk.state.failSave = r => r.stage === 'preparing'
  const first = await failure(controller.start(binding, authorize))
  assert.equal(first.failure, 'storage')
  assert.equal(first.kept, false)
  assert.equal(ag.calls.prepare, 0)
  assert.equal(disk.state.record(), undefined)
  disk.state.failSave = r => r.stage === 'prepared'
  const second = await failure(controller.start(binding, authorize))
  assert.equal(second.failure, 'storage')
  assert.equal(ag.calls.ack, 0)
  assert.deepEqual(ag.order, ['prepare:200:pending', 'cancel:200:cancelled'])
  assert.equal(liveKeys(), 0)
  assert.equal(disk.state.record(), undefined)
  assert.equal(disk.state.current, old)
  assert.equal(disk.state.commits, 0)
  clean(first, second)
})

test('a lost prepare answer: the identical retry returns the same receipt', async t => {
  const { ag, authorize, controller, binding, liveKeys, clean } = await setup(t)
  ag.plan.prepare = ['drop']
  const session = await controller.start(binding, authorize)
  assert.deepEqual(ag.order, ['prepare:200:pending', 'prepare:200:pending', 'ack:200:active'])
  assert.equal(ag.receipts.size, 1)
  assert.equal(liveKeys(), 1)
  clean(session.owner)
})

// An abrupt cut has no clean handoff. Unlike the old automatic adoption
// expectation, require a status-only review and name the exact choice before
// exercising the original ACK/refresh checks. The grant and retry oracles stay.
async function reviewed(controller: DeliveryController, saved: unknown) {
  const choice = await controller.resume(saved)
  assert.ok(choice.outcome === 'review' && choice.ready)
  return controller.resume(saved, undefined, choice.ticket)
}

test('crash after prepare: review then resume the stored receipt by status', async t => {
  const { ag, authorize, disk, controller, binding, restart, crash, clean } = await setup(t)
  ag.plan.prepare = [{ after: crash, drop: true }]
  const dead = await failure(controller.start(binding, authorize))
  assert.equal(dead.kept, true)
  assert.equal(disk.state.record()?.stage, 'preparing')
  ag.blackhole = false
  const { next, again } = restart()
  const result = await reviewed(again, next.state.record())
  assert.equal(result.outcome, 'committed')
  assert.deepEqual(ag.order, [
    'prepare:200:pending',
    'status:200:pending',
    'status:200:pending',
    'ack:200:active'
  ])
  assert.equal(next.state.record(), undefined)
  assert.equal(grantOf(next.state.session()!.refresh), [...ag.receipts.values()][0].grant)
  clean(dead, result.outcome)
})

test('a lost ACK answer: the idempotent ACK returns the same proofs, never a second key', async t => {
  const { ag, authorize, controller, binding, only, liveKeys, clean } = await setup(t)
  ag.plan.ack = ['drop']
  const session = await controller.start(binding, authorize)
  assert.deepEqual(ag.order, ['prepare:200:pending', 'ack:200:active', 'ack:200:active'])
  assert.equal(liveKeys(), 1)
  assert.equal(ag.nextKey, 1235)
  assert.equal(grantOf(session.access), only().grant)
  assert.equal(ag.calls.refresh, 0)
  clean(session.account)
})

test('status after a completely lost ACK budget cannot authorize a refresh', async t => {
  const { ag, authorize, controller, binding, disk, liveKeys, clean } = await setup(t)
  ag.plan.ack = ['drop', 'drop', 'drop']
  assert.equal((await failure(controller.start(binding, authorize))).kept, true)
  assert.equal(ag.order.at(-1), 'status:200:active')
  assert.equal(disk.state.record()?.stage, 'prepared')
  assert.equal(disk.state.commits, 0)
  assert.equal(ag.calls.refresh, 0)
  assert.equal((await controller.resume(disk.state.record())).outcome, 'committed')
  assert.equal(ag.calls.refresh, 0)
  assert.equal(liveKeys(), 1)
  clean()
})

test('a 410 followed by active status cannot prove access expiry or rotate a fresh grant', async t => {
  const { ag, authorize, controller, binding, disk, old, only, restart, clean } = await setup(t, true)
  ag.plan.ack = ['drop', { expiredAck: true }]
  const lost = await failure(controller.start(binding, authorize))
  assert.deepEqual(ag.order.slice(-3), ['ack:200:active', 'ack:410', 'status:200:active'])
  assert.ok(ag.clock < only().accessUntil)
  assert.ok(lost.kept && disk.state.current === old)
  assert.equal(disk.state.record()?.stage, 'prepared')
  assert.equal(disk.state.commits, 0)
  assert.equal(ag.calls.refresh, 0)
  await controller.close()
  const { next, again } = restart()
  assert.equal((await again.resume(next.state.record())).outcome, 'committed')
  assert.deepEqual(ag.order.slice(-2), ['status:200:active', 'ack:200:active'])
  assert.equal(ag.calls.refresh, 0)
  assert.ok(next.state.current && grantOf(next.state.current.refresh) === only().grant)
  clean(lost)
})

test('crash after ACK: recovery by ACK, or once by the initial refresh after access expiry', async t => {
  await t.test('within the access lifetime', async t => {
    const { ag, authorize, controller, binding, restart, crash, liveKeys, clean } = await setup(t)
    ag.plan.ack = [{ after: crash, drop: true }]
    const dead = await failure(controller.start(binding, authorize))
    assert.equal(dead.kept, true)
    ag.blackhole = false
    const { next, again } = restart()
    const result = await reviewed(again, next.state.record())
    assert.equal(result.outcome, 'committed')
    assert.deepEqual(ag.order, [
      'prepare:200:pending',
      'ack:200:active',
      'status:200:active',
      'status:200:active',
      'ack:200:active'
    ])
    assert.equal(ag.calls.refresh, 0)
    assert.equal(liveKeys(), 1)
    clean(dead)
  })
  await t.test('after the initial access expired', async t => {
    const { ag, authorize, controller, binding, restart, crash, only, liveKeys, clean } = await setup(t)
    ag.plan.ack = [{ after: crash, drop: true }]
    await failure(controller.start(binding, authorize))
    ag.blackhole = false
    ag.clock = only().accessUntil
    const { next, again } = restart()
    // Even at expiry, status alone cannot authorize rotation.
    ag.plan.ack = ['drop', 'drop', 'drop']
    const retry = await reviewed(again, next.state.record())
    assert.ok(retry.outcome === 'review' && retry.problem?.kept)
    assert.equal(ag.calls.refresh, 0)
    assert.equal(next.state.record()?.stage, 'prepared')
    const result = await again.resume(next.state.record(), undefined, retry.ticket)
    assert.equal(result.outcome, 'committed')
    const session = (result as Extract<DeliveryResult, { outcome: 'committed' }>).session
    assert.deepEqual(ag.order.slice(-2), ['status:200:active', 'ack:200:active'])
    assert.equal(ag.calls.refresh, 1)
    assert.equal(ag.calls.replay, 0)
    assert.equal(grantOf(session.refresh), only().grant)
    assert.notEqual(only().refresh, only().initialRefresh)
    assert.equal(liveKeys(), 1)
    clean(session.owner)
  })
  await t.test('a lost refresh answer is never replayed; the lost grant is cancelled', async t => {
    const { ag, authorize, controller, binding, restart, crash, only, liveKeys, clean } = await setup(t)
    ag.plan.ack = [{ after: crash, drop: true }]
    await failure(controller.start(binding, authorize))
    ag.blackhole = false
    ag.clock += 601
    ag.plan.refresh = ['drop']
    const { next, again } = restart()
    const kept = await reviewed(again, next.state.record())
    assert.ok(kept.outcome === 'review' && kept.problem?.kept)
    assert.equal(ag.calls.refresh, 1)
    assert.equal(next.state.record()?.stage, 'prepared')
    // Next start: status shows the rotation; the initial proof is not reused.
    const result = await again.resume(next.state.record(), undefined, kept.ticket)
    assert.equal(result.outcome, 'ended')
    assert.equal((result as { problem: DeliveryProblem }).problem.failure, 'lost')
    assert.equal(ag.calls.refresh, 1)
    assert.equal(ag.calls.replay, 0)
    assert.equal(only().phase, 'cancelled')
    assert.equal(liveKeys(), 0)
    assert.equal(next.state.record(), undefined)
    assert.equal(next.state.commits, 0)
    clean(kept.outcome)
  })
})

test('refresh then ACK: a stored newer session is kept; a lost one is cancelled exactly', async t => {
  const { ag, authorize, disk, controller, binding, only, liveKeys, clean } = await setup(t)
  let record: DeliveryRecord | undefined
  disk.state.entered = () => (record ??= disk.state.record())
  const session = await controller.start(binding, authorize)
  // The app rotates the grant through the existing refresh operation.
  const response = await fetch(ag.origin + '/api/v1/desktop/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: session.refresh })
  })
  const rotated = parseSession(await response.json())
  const calls = { ...ag.calls }
  // A record left behind next to the newer session: removed, nothing sent.
  const kept = vault()
  kept.state.current = rotated
  const stale = new DeliveryController({ origin: ag.origin, store: kept.store, timing })
  await kept.store.save(record!)
  kept.state.frozen = true
  assert.equal((await stale.resume(record)).outcome, 'kept')
  assert.equal(await stale.abandon(record), 'pending')
  assert.deepEqual(ag.calls, calls)
  kept.state.frozen = false
  assert.deepEqual(await stale.resume(record), { outcome: 'stored' })
  assert.deepEqual(ag.calls, calls)
  // A status that already proves rotation needs no ACK or new decision.
  const lost = vault()
  await lost.store.save(record!)
  ag.arrive.ack = () =>
    lost.state.record()?.stage === 'prepared' ? undefined : 'record not durable before ACK'
  const retry = new DeliveryController({ origin: ag.origin, store: lost.store, timing })
  const result = await retry.resume(lost.state.record())
  assert.equal(result.outcome, 'ended')
  assert.equal((result as { problem: DeliveryProblem }).problem.failure, 'lost')
  assert.deepEqual(ag.order.slice(-2), ['status:200:active', 'cancel:200:cancelled'])
  assert.equal(ag.calls.refresh, calls.refresh)
  assert.equal(ag.calls.replay, 0)
  assert.equal(only().phase, 'cancelled')
  assert.equal(liveKeys(), 0)
  assert.equal(lost.state.commits, 0)
  assert.equal(lost.state.record(), undefined)
  clean(result.outcome)
})

test('pending timeout: expired by AG, zero keys, the old session unchanged', async t => {
  const { ag, authorize, disk, controller, binding, old, liveKeys, clean } = await setup(t, true)
  const arrive = ag.arrive.ack!
  ag.arrive.ack = body => {
    ag.clock += 300
    return arrive(body)
  }
  const e = await failure(controller.start(binding, authorize))
  assert.equal(e.failure, 'expired')
  assert.equal(e.code, 'renewFailed')
  assert.equal(e.kept, false)
  assert.deepEqual(ag.order, ['prepare:200:pending', 'ack:410', 'status:200:expired'])
  assert.equal(liveKeys(), 0)
  assert.equal(ag.nextKey, 1234)
  assert.equal(disk.state.current, old)
  assert.equal(disk.state.record(), undefined)
  clean(e)
})

test('activating timeout: publication never completes; the exact cancel closes the key', async t => {
  const { ag, authorize, disk, controller, binding, old, only, liveKeys, clean } = await setup(t, true)
  ag.publish = false
  const e = await failure(controller.start(binding, authorize))
  assert.equal(e.failure, 'unavailable')
  // A renewal never reports a replacement failure as the active grant ending.
  assert.equal(e.code, 'renewFailed')
  assert.equal(e.kept, false)
  assert.deepEqual(ag.order.slice(-2), ['status:200:activating', 'cancel:200:cancelled'])
  assert.equal(only().phase, 'cancelled')
  assert.equal(ag.nextKey, 1235)
  assert.equal(liveKeys(), 0)
  assert.equal(disk.state.current, old)
  assert.equal(disk.state.commits, 0)
  clean(e)
})

test('slow publication: the same ACK resumes activating within the ACK budget', async t => {
  const { ag, authorize, disk, binding, liveKeys, clean } = await setup(t)
  assert.deepEqual(deliveryTiming, { request: 15000, attempts: 3, acks: 6, backoff: 500, window: 285000 })
  const controller = new DeliveryController({
    origin: ag.origin,
    store: disk.store,
    timing: { ...timing, acks: 6 }
  })
  ag.publish = false
  let acks = 0
  const arrive = ag.arrive.ack!
  ag.arrive.ack = body => {
    if (++acks === 4) ag.publish = true
    return arrive(body)
  }
  const session = await controller.start(binding, authorize)
  assert.deepEqual(ag.order, ['prepare:200:pending', 'ack:503', 'ack:503', 'ack:503', 'ack:200:active'])
  assert.equal(liveKeys(), 1)
  assert.equal(ag.nextKey, 1235)
  clean(session.owner)
})

test('cancel before a delayed prepare: the tombstone wins and nothing is allocated', async t => {
  const { ag, authorize, disk, controller, binding, clean } = await setup(t)
  const delayed = gate()
  ag.plan.prepare = [{ hold: delayed.promise }]
  const started = failure(controller.start(binding, authorize))
  await until(() => ag.calls.prepare === 1)
  assert.equal(await controller.cancel(), 'cancelled')
  delayed.open()
  await until(() => ag.order.length === 2)
  assert.deepEqual(ag.order, ['cancel:200:cancelled', 'prepare:409'])
  const e = await started
  assert.equal(e.failure, 'cancelled')
  assert.equal(e.code, 'denied')
  assert.equal(e.kept, false)
  assert.equal(ag.receipts.size, 0)
  assert.equal(ag.keys.size, 0)
  assert.equal(disk.state.record(), undefined)
  assert.equal(await controller.cancel(), 'idle')
  clean(e)
})

test('concurrent ACK and cancel: one serialized outcome, no active grant after cancel', async t => {
  await t.test('cancel reaches AG first', async t => {
    const { ag, authorize, disk, controller, binding, only, clean } = await setup(t)
    const delayed = gate()
    ag.plan.ack = [{ hold: delayed.promise }]
    const started = failure(controller.start(binding, authorize))
    await until(() => ag.calls.ack === 1)
    assert.equal(await controller.cancel(), 'cancelled')
    delayed.open()
    await until(() => ag.order.length === 3)
    assert.deepEqual(ag.order, ['prepare:200:pending', 'cancel:200:cancelled', 'ack:409'])
    assert.equal((await started).failure, 'cancelled')
    assert.equal(only().phase, 'cancelled')
    assert.equal(ag.keys.size, 0)
    assert.equal(disk.state.commits, 0)
    clean()
  })
  await t.test('the ACK activates first, its answer is delayed', async t => {
    const { ag, authorize, disk, controller, binding, only, liveKeys, clean } = await setup(t)
    const delayed = gate()
    ag.plan.ack = [{ answer: delayed.promise }]
    const started = failure(controller.start(binding, authorize))
    await until(() => ag.order.includes('ack:200:active'))
    assert.equal(await controller.cancel(), 'cancelled')
    delayed.open()
    assert.equal((await started).failure, 'cancelled')
    assert.deepEqual(ag.order, ['prepare:200:pending', 'ack:200:active', 'cancel:200:cancelled'])
    assert.equal(only().phase, 'cancelled')
    assert.equal(liveKeys(), 0)
    assert.equal(disk.state.commits, 0)
    assert.equal(disk.state.record(), undefined)
    clean()
  })
})

test('a commit already under way wins over cancel', async t => {
  const { ag, authorize, disk, controller, binding, only, clean } = await setup(t)
  const entered = gate()
  const release = gate()
  disk.state.entered = entered.open
  disk.state.holdCommit = release.promise
  const started = controller.start(binding, authorize)
  await entered.promise
  const cancel = controller.cancel()
  release.open()
  assert.equal(await cancel, 'committed')
  const session = await started
  assert.equal(only().phase, 'active')
  assert.equal(ag.calls.cancel, 0)
  assert.equal(disk.state.commits, 1)
  clean(session.owner)
})

test('active runtime loss fails closed: exact cancel, initial hashes never restored', async t => {
  const { ag, authorize, disk, controller, binding, only, liveKeys, clean } = await setup(t)
  ag.plan.ack = [{ after: () => void (only().runtime = false), drop: true }]
  const e = await failure(controller.start(binding, authorize))
  assert.equal(e.failure, 'unavailable')
  assert.deepEqual(ag.order, [
    'prepare:200:pending',
    'ack:200:active',
    'ack:503',
    'ack:503',
    'status:200:active',
    'cancel:200:cancelled'
  ])
  assert.equal(only().runtime, false)
  assert.equal(only().phase, 'cancelled')
  assert.equal(liveKeys(), 0)
  assert.equal(disk.state.commits, 0)
  assert.equal(ag.calls.model, 0)
  clean(e)
})

test('quota or consent refusal at ACK allocates nothing and keeps the old session', async t => {
  for (const [knob, failureCode, issueCode] of [
    ['quota', 'rate', 'rate'],
    ['denyGroup', 'group', 'renewFailed']
  ] as const)
    await t.test(knob, async t => {
      const { ag, authorize, disk, controller, binding, old, only, clean } = await setup(t, true)
      ag[knob] = true
      const e = await failure(controller.start(binding, authorize))
      assert.equal(e.failure, failureCode)
      assert.equal(e.code, issueCode)
      assert.equal(ag.keys.size, 0)
      assert.equal(only().phase, 'cancelled')
      assert.equal(disk.state.current, old)
      assert.equal(disk.state.record(), undefined)
      clean(e)
    })
})

test('renewal: account and scope are verified before any ACK', async t => {
  await t.test('another account in the browser', async t => {
    const { ag, authorize, disk, controller, old, only, clean } = await setup(t, true)
    const binding: DeliveryBinding = {
      mode: 'renewal',
      owner: '46',
      replaces: grantOf(old!.refresh),
      wallets: true,
      images: true
    }
    const e = await failure(controller.start(binding, authorize))
    assert.equal(e.failure, 'account')
    assert.equal(e.code, 'accountMismatch')
    assert.equal(ag.calls.ack, 0)
    assert.equal(only().phase, 'cancelled')
    assert.equal(disk.state.current, old)
    assert.deepEqual(disk.state.stages, ['preparing', 'cancelling'])
    clean(e)
  })
  await t.test('image scope that was not requested', async t => {
    const { ag, authorize, controller, only, clean } = await setup(t)
    const e = await failure(controller.start({ mode: 'login', wallets: true, images: false }, authorize))
    assert.equal(e.failure, 'scope')
    assert.equal(ag.calls.ack, 0)
    assert.equal(only().phase, 'cancelled')
    clean(e)
  })
  await t.test('the stored session changed meanwhile', async t => {
    const { ag, authorize, disk, controller, binding, only, clean } = await setup(t, true)
    const arrive = ag.arrive.prepare!
    ag.arrive.prepare = body => {
      const problem = arrive(body)
      disk.state.current = parseSession(grant(45))
      return problem
    }
    const e = await failure(controller.start(binding, authorize))
    assert.equal(e.failure, 'conflict')
    assert.equal(ag.calls.ack, 0)
    assert.equal(only().phase, 'cancelled')
    clean(e)
  })
})

test('hostile or malformed answers fail closed without leaking sentinels', async t => {
  const swapNonce = (text: string) =>
    text.replace(/("access_token":"agd1\.[\w-]{43}\.)([\w-])/, (_, a, c) => a + (c === 'A' ? 'B' : 'A'))
  const cases: [string, 'ack' | 'prepare', (text: string) => string][] = [
    [
      'balance in the receipt',
      'ack',
      text => text.replace('{"version":1', `{"version":1,"balance":"${sentinels[0]}"`)
    ],
    [
      'other device key in the session',
      'ack',
      text => text.replace('"protocol":', `"other_device_key":"${sentinels[3]}","protocol":`)
    ],
    ['an access proof that was not derived', 'ack', swapNonce],
    ['a session before ACK', 'prepare', text => text.replace('"session":null', '"session":{}')],
    ['upstream error as label', 'ack', text => text.replace(/"label":"[^"]*"/, `"label":"${sentinels[2]}"`)]
  ]
  for (const [name, endpoint, rewrite] of cases)
    await t.test(name, async t => {
      const { ag, authorize, disk, controller, binding, only, liveKeys, clean } = await setup(t)
      ag.plan[endpoint] = [{ rewrite }]
      const e = await failure(controller.start(binding, authorize))
      assert.equal(e.failure, 'protocol')
      assert.equal(e.kept, false)
      assert.equal(only().phase, 'cancelled')
      assert.equal(liveKeys(), 0)
      assert.equal(disk.state.commits, 0)
      assert.equal(disk.state.record(), undefined)
      clean(e)
    })
  await t.test('duplicate keys are never accepted', async t => {
    const { ag, authorize, disk, controller, binding, clean } = await setup(t)
    const duplicate = { rewrite: (text: string) => text.replace('"phase":', '"phase":"active","phase":') }
    ag.plan.ack = [duplicate, duplicate, duplicate]
    ag.plan.status = [duplicate]
    const e = await failure(controller.start(binding, authorize))
    assert.equal(e.kept, true)
    assert.equal(disk.state.commits, 0)
    assert.equal(disk.state.record()?.stage, 'prepared')
    clean(e)
  })
})

test('one attempt at a time; external abort cancels; close keeps the record for a restart', async t => {
  const { ag, authorize, disk, controller, binding, restart, clean } = await setup(t)
  const slow = gate()
  const first = controller.start(binding, async signal => {
    await slow.promise
    return authorize(signal)
  })
  assert.equal(controller.busy, true)
  assert.equal((await failure(controller.start(binding, authorize))).failure, 'busy')
  slow.open()
  await first
  assert.equal(controller.busy, false)
  // An abort signal from the caller is a cancel.
  disk.state.current = undefined
  const stop = new AbortController()
  const delayed = gate()
  ag.plan.ack = [{ hold: delayed.promise }]
  const aborted = failure(controller.start(binding, authorize, stop.signal))
  await until(() => ag.calls.ack === 2)
  stop.abort()
  assert.equal((await aborted).failure, 'cancelled')
  delayed.open()
  await until(() => ag.order.at(-1) === 'ack:409')
  // close(): nothing more is sent; the record survives for the next start.
  const parked = gate()
  ag.plan.ack = [{ hold: parked.promise }]
  const closing = failure(controller.start(binding, authorize))
  await until(() => ag.calls.ack === 3)
  const cancels = ag.calls.cancel
  await controller.close()
  const e = await closing
  assert.equal(e.kept, true)
  assert.equal(ag.calls.cancel, cancels)
  assert.equal(disk.state.record()?.stage, 'prepared')
  parked.open()
  await until(() => ag.order.at(-1) === 'ack:200:active')
  const { next, again } = restart()
  const result = await again.resume(next.state.record())
  assert.equal(result.outcome, 'committed')
  assert.equal(ag.receipts.size, 3)
  clean(e)
})

test('an unresolved stored record blocks a new attempt until it is abandoned', async t => {
  const { ag, authorize, disk, controller, binding, clean } = await setup(t)
  ag.plan.ack = ['lose', 'lose', 'lose']
  ag.plan.status = ['lose']
  await failure(controller.start(binding, authorize))
  const record = disk.state.record()
  const prepares = ag.calls.prepare
  const busy = await failure(controller.start(binding, authorize))
  assert.equal(busy.failure, 'busy')
  assert.equal(ag.calls.prepare, prepares)
  assert.equal(disk.state.record()?.id, record?.id)
  assert.equal(await controller.abandon(record), 'cancelled')
  const session = await controller.start(binding, authorize)
  assert.equal(ag.receipts.size, 2)
  clean(busy, session.owner)
})

test('a failed or refused switch cancels the delivered grant; the old session stays', async t => {
  const { ag, authorize, disk, controller, binding, old, liveKeys, clean } = await setup(t, true)
  disk.state.failCommit = true
  const write = await failure(controller.start(binding, authorize))
  assert.equal(write.failure, 'storage')
  assert.equal(write.code, 'storage')
  disk.state.failCommit = false
  const commit = disk.store.commit
  disk.store.commit = async () => {
    throw new Problem('cancelled')
  }
  const refused = await failure(controller.start(binding, authorize))
  assert.equal(refused.failure, 'conflict')
  disk.store.commit = commit
  assert.deepEqual(
    [...ag.receipts.values()].map(r => r.phase),
    ['cancelled', 'cancelled']
  )
  assert.equal(liveKeys(), 0)
  assert.equal(disk.state.current, old)
  assert.equal(disk.state.commits, 0)
  assert.equal(disk.state.record(), undefined)
  clean(write, refused)
})

test('sign-out abandons a stored record exactly; an unreachable AG keeps it as cancelling', async t => {
  const { ag, authorize, disk, controller, binding, only, liveKeys, clean } = await setup(t)
  ag.plan.ack = ['lose', 'lose', 'lose']
  ag.plan.status = ['lose']
  const e = await failure(controller.start(binding, authorize))
  assert.equal(e.kept, true)
  const record = disk.state.record()
  assert.equal(record?.stage, 'prepared')
  ag.blackhole = true
  assert.equal(await controller.abandon(record), 'pending')
  assert.equal(disk.state.record()?.stage, 'cancelling')
  ag.blackhole = false
  const result = await controller.resume(disk.state.record())
  assert.equal(result.outcome, 'ended')
  assert.equal((result as { problem: DeliveryProblem }).problem.failure, 'cancelled')
  assert.equal(only().phase, 'cancelled')
  assert.equal(liveKeys(), 0)
  assert.equal(disk.state.record(), undefined)
  assert.ok(!ag.order.some(entry => entry.startsWith('ack')))
  clean(e, result.outcome)
})

test('a prepare lost before AG saw it: the restart cancels exactly, a late copy cannot allocate', async t => {
  const { ag, authorize, disk, controller, binding, restart, crash, clean } = await setup(t)
  let body: Record<string, string> | undefined
  const arrive = ag.arrive.prepare!
  ag.arrive.prepare = b => {
    body = { ...b }
    crash()
    return arrive(b)
  }
  ag.plan.prepare = ['lose']
  const dead = await failure(controller.start(binding, authorize))
  assert.equal(dead.kept, true)
  assert.equal(disk.state.record()?.stage, 'preparing')
  ag.blackhole = false
  const { next, again } = restart()
  const result = await again.resume(next.state.record())
  assert.equal(result.outcome, 'ended')
  assert.equal((result as { problem: DeliveryProblem }).problem.failure, 'expired')
  assert.deepEqual(ag.order, ['status:404', 'cancel:200:cancelled'])
  assert.equal(next.state.record(), undefined)
  // The delayed original prepare arrives after all.
  ag.arrive.prepare = undefined
  const late = await fetch(ag.origin + '/api/v1/desktop/delivery/v1/prepare', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  assert.equal(late.status, 409)
  assert.deepEqual(await late.json(), {
    code: 409,
    reason: 'DESKTOP_DELIVERY_CANCELLED',
    message: 'DESKTOP_DELIVERY_CANCELLED'
  })
  assert.equal(ag.receipts.size, 0)
  assert.equal(ag.keys.size, 0)
  clean(dead, result.outcome)
})

test('invalid records and origins are refused before any request', async t => {
  const { ag, controller } = await setup(t)
  assert.throws(
    () => new DeliveryController({ origin: 'http://127.0.0.1:1/path', store: vault().store }),
    DeliveryProblem
  )
  for (const bad of [undefined, {}, { v: 1, origin: 'http://elsewhere:1' }])
    await assert.rejects(
      controller.resume(bad),
      (e: unknown) => e instanceof DeliveryProblem && e.failure === 'storage'
    )
  await assert.rejects(
    controller.abandon({ v: 2 }),
    (e: unknown) => e instanceof DeliveryProblem && e.failure === 'storage'
  )
  assert.deepEqual(
    Object.values(ag.calls).reduce((a, b) => a + b, 0),
    0
  )
})

test('the delivered session works with the existing Connection without a probe', async t => {
  const { ag, authorize, controller, binding, liveKeys } = await setup(t)
  const session: Session = await controller.start(binding, authorize)
  assert.equal(ag.calls.model, 0)
  const { Connection } = await import('../src/main/client.ts')
  const connection = new Connection(ag.origin, session, async () => undefined)
  // Secondary keys stay lazy: the wallet is bound on first use, as before.
  assert.equal(await connection.access(7), session.wallets![0].access)
  assert.equal(ag.calls.wallet, 1)
  assert.equal(liveKeys(), 2)
  assert.equal(await connection.access(), session.access)
  await connection.models()
  assert.equal(ag.calls.model, 1)
  await connection.stop()
})
