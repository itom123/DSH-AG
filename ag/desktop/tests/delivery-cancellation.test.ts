import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { nonce } from '../src/main/client.ts'
import { DeliveryController, type DeliveryStore } from '../src/main/delivery.ts'
import { DeliveryProblem, type DeliveryBinding, type DeliveryRecord } from '../src/main/delivery-protocol.ts'
import fixture from './fixtures/delivery-v1.json' with { type: 'json' }

// One cancellable response, a synthetic receipt and an atomic memory store.
// A fresh controller sees only the writes that succeeded before it started.
async function hold(t: TestContext, mode: DeliveryBinding['mode'], endpoint: 'prepare' | 'ack') {
  const { inputs, examples } = fixture
  const current = mode === 'renewal' ? nonce() : undefined
  const binding: DeliveryBinding = { mode, images: true, wallets: true }
  if (current) Object.assign(binding, { replaces: current, owner: String(examples.pending.profile.user_id) })
  const fault = { writes: 1, offline: true }
  const calls: string[] = []
  let stored: DeliveryRecord | undefined
  let commits = 0
  const store: DeliveryStore = {
    current: () => current,
    record: () => stored,
    save: async record => {
      if (record.stage === 'cancelling' && fault.writes-- > 0) throw Error('storage')
      stored = record
    },
    clear: async () => {
      stored = undefined
    },
    commit: async () => {
      commits++
      stored = undefined
    }
  }
  let reached!: () => void
  const waiting = new Promise<void>(resolve => (reached = resolve))
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const action = url.split('/').at(-1)!
    calls.push(action)
    if (action === 'cancel') {
      if (fault.offline) throw Error('offline')
      return Response.json(examples.cancel)
    }
    if (action === endpoint && calls.indexOf(action) === calls.length - 1) {
      reached()
      await new Promise<void>(resolve =>
        init.signal!.addEventListener('abort', () => resolve(), { once: true })
      )
    }
    return Response.json(action === 'ack' ? examples.ack_active : examples.pending)
  })
  const open = () =>
    new DeliveryController({
      origin: 'http://127.0.0.1:1',
      store,
      now: () => inputs.time * 1000,
      random: size =>
        size === 16
          ? Buffer.from(inputs.delivery_id, 'hex')
          : Buffer.from(inputs.delivery_secret, 'base64url'),
      timing: { backoff: 1 }
    })
  const controller = open()
  const result = controller
    .start(binding, async () => ({
      code: nonce(),
      verifier: nonce(),
      redirect: 'http://127.0.0.1:50123/ag/callback'
    }))
    .then(
      () => assert.fail('unexpected adoption'),
      (e: unknown) => {
        assert.ok(e instanceof DeliveryProblem && e.kept)
        return e.code
      }
    )
  await waiting
  return { controller, open, calls, fault, result, disk: () => stored, commits: () => commits }
}

for (const mode of ['login', 'renewal'] as const) {
  for (const endpoint of ['prepare', 'ack'] as const) {
    test(mode + ' cancellation survives a failed marker write during ' + endpoint, async t => {
      const h = await hold(t, mode, endpoint)
      assert.equal(await h.controller.cancel(), 'pending')
      assert.equal(await h.result, mode === 'login' ? 'denied' : 'renewCancelled')
      assert.equal(h.disk()?.stage, 'cancelling')
      assert.ok(!h.disk()?.pkce)
      assert.equal(h.calls.filter(c => c === 'cancel').length, 3)
      h.fault.offline = false
      const before = h.calls.length
      // No close hook: the durable marker must already be sufficient.
      assert.equal((await h.open().resume(h.disk())).outcome, 'ended')
      assert.deepEqual(h.calls.slice(before), ['cancel'])
      assert.equal(h.commits(), 0)
      assert.ok(!h.disk())
    })
  }

  test(mode + ' reports an unsaved cancellation and retries it on close', async t => {
    const h = await hold(t, mode, 'ack')
    h.fault.writes = Infinity
    assert.equal(await h.controller.cancel(), 'unconfirmed')
    assert.equal(await h.result, 'cancelUnconfirmed')
    assert.equal(h.disk()?.stage, 'prepared')
    const before = h.calls.length
    assert.equal((await h.controller.resume(h.disk())).outcome, 'kept')
    assert.deepEqual(h.calls.slice(before), ['cancel', 'cancel', 'cancel'])
    h.fault.writes = 0
    await h.controller.close()
    assert.equal(h.disk()?.stage, 'cancelling')
    assert.equal(h.commits(), 0)
  })
}

test('interruption without a cancel keeps the approved handoff recoverable', async t => {
  const h = await hold(t, 'renewal', 'ack')
  await h.controller.close()
  await h.result
  assert.equal(h.disk()?.stage, 'prepared')
  assert.equal((await h.open().resume(h.disk())).outcome, 'committed')
  assert.deepEqual(h.calls, ['prepare', 'ack', 'status', 'ack'])
  assert.equal(h.commits(), 1)
})

test('abandon during shutdown does not report an unsent cancel as complete', async t => {
  const h = await hold(t, 'login', 'ack')
  const closing = h.controller.close(false)
  const record = h.disk()
  assert.ok(record)
  assert.equal(await h.controller.abandon(record), 'pending')
  await closing
  await h.result
  assert.deepEqual(h.disk(), record)
  assert.deepEqual(h.calls, ['prepare', 'ack'])
})
