import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { grantOf, parseSession } from '../src/main/client.ts'
import { newIdentity } from '../src/main/delivery-protocol.ts'
import type { Device, LocalStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { Problem } from '../src/shared.ts'
import { grant } from './fixture.ts'

// Only the isolated renewal test imports this in place of browser pairing.
export { exchangeTiming } from '../src/main/pair.ts'
export let pairPersonal: typeof import('../src/main/pair.ts').pairPersonal

async function withSyntheticPairing() {
  const url = import.meta.resolve('../src/main/workbench.ts') + '?synthetic-renewal'
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url && specifier === './pair.ts')
        return { shortCircuit: true, url: import.meta.url }
      return next(specifier, context)
    }
  })
  try {
    return ((await import(url)) as typeof import('../src/main/workbench.ts')).Workbench
  } finally {
    hook.deregister()
  }
}

const origin = 'http://127.0.0.1:1'
const installationId = '1'.repeat(32)
function gate() {
  let open!: () => void
  const waiting = new Promise<void>(resolve => (open = resolve))
  return { open, waiting }
}

// Real Workbench, Connection and delivery controller. Only the store and
// peer are synthetic. Keep the live device to stage work between awaits.
async function fixture(t: TestContext, mode?: 'background' | 'blocked' | 'renewal') {
  const session = parseSession({ ...grant(), device_id: installationId })
  const device: Device = { installationId, session }
  const prior = grant().refresh_token
  if (mode === 'background') device.superseded = [session.refresh, prior]
  const background = gate()
  let settled = false
  const calls: string[] = []
  const drops: string[] = []
  const faults = new Set<string>()
  const receipt = newIdentity()
  const cancellations: boolean[] = []
  const writes: Device[] = []
  const store = {
    async identity() {
      return { id: installationId }
    },
    async restore() {
      if (mode === 'blocked') throw new Problem('installation')
      return { device, signer: { id: installationId } }
    },
    async profile() {
      return {}
    },
    async last() {},
    async write(d: Device) {
      writes.push(structuredClone(d))
    },
    async writeDelivery(d: Device, edit: (target: Device) => void) {
      edit(d)
      await this.write(d)
    },
    async dropClientState(owner: string) {
      drops.push(owner)
    }
  }
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === origin + '/v1/models') return Response.json({ data: [{ id: 'chat-a' }] })
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 4 })
    const body = JSON.parse(String(init.body))
    if (url === origin + '/api/v1/desktop/delivery/v1/cancel') {
      cancellations.push(body.delivery_id === receipt.id && body.delivery_secret === receipt.secret)
      if (faults.has('cancel')) throw Error('offline')
      return Response.json({ version: 1, delivery_id: receipt.id, phase: 'cancelled' })
    }
    if (url !== origin + '/api/v1/desktop/revoke') throw Error('unexpected request')
    const token = body.refresh_token
    calls.push(token)
    if (mode === 'background' && token === prior && !settled) {
      if (calls.indexOf(prior) !== calls.lastIndexOf(prior)) throw Error('duplicate retirement')
      await background.waiting
      settled = true
    }
    if (faults.has(token)) throw Error('offline')
    return new Response(null, { status: 204 })
  })
  const host: Host = {
    origin,
    store: store as unknown as LocalStore,
    runtime: { node: 'unused', worker: 'unused', scratch: 'unused' },
    processEnv: {},
    deliveryTiming: { attempts: 1 },
    notify() {},
    theme: () => false,
    folder: async () => undefined,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => assert.fail(),
    reveal: async () => assert.fail(),
    open: async () => assert.fail()
  }
  const Bench = mode === 'renewal' ? await withSyntheticPairing() : Workbench
  const bench = new Bench(host)
  await bench.init()
  const harness = () => {
    bench.state.workspace = 'fixture'
    const native = bench.harness('fixture', () => {})
    const stop = t.mock.method(native.connection, 'stop')
    return {
      connection: native.connection,
      expire: () => native.onUsage(1, 401),
      stops: () => stop.mock.callCount()
    }
  }
  // One outstanding offline intent, one live session, a superseded grant
  // and an uncommitted replacement, all distinct for the same owner.
  const queued = grant().refresh_token
  const replacement = parseSession({ ...grant(), device_id: installationId })
  if (mode !== 'blocked') {
    device.retiring = [queued]
    device.superseded ??= [prior]
    if (mode !== 'renewal') device.pending = replacement.refresh
  }
  const inputs = [queued, session.refresh, prior, replacement.refresh]
  const counts = () => inputs.map(token => calls.filter(call => call === token).length)
  return {
    bench,
    device,
    session,
    prior,
    background,
    calls,
    drops,
    writes,
    faults,
    inputs,
    counts,
    harness,
    receipt,
    cancellations,
    replacement,
    store
  }
}

for (const order of ['manual only', 'expiry first', 'manual first', 'expiry only']) {
  test('overlapping sign-out and quit retire each input once, ' + order, async t => {
    const { bench, harness, drops, counts, writes, calls } = await fixture(t)
    const { expire, stops } = harness()
    const actions = []
    if (order.startsWith('expiry')) expire()
    if (order !== 'expiry only') {
      actions.push(bench.action({ type: 'logout' }), bench.action({ type: 'logout' }))
    }
    if (order === 'manual first') expire()
    await Promise.all([...actions, bench.close()])
    await tick()
    expire()
    assert.equal(stops(), 1)
    assert.deepEqual(drops, ['100'])
    assert.equal(calls.length, 4)
    assert.deepEqual(counts(), [1, 1, 1, 1])
    const last = writes.at(-1)!
    assert.equal(last.installationId, installationId)
    assert.ok(!last.session && !last.pending && !last.superseded && !last.retiring?.length)
  })
}

test('a 401 cannot bypass manual stream grace or start a second stop from an abort callback', async t => {
  const { bench, harness, drops, counts } = await fixture(t)
  const { connection, expire, stops } = harness()
  const grace = gate()
  connection.signal.addEventListener('abort', expire, { once: true })
  const logout = bench.action({ type: 'logout' }, grace.waiting)
  expire()
  await tick()
  const earlyStops = stops()
  grace.open()
  await logout
  await bench.close()
  assert.equal(earlyStops, 0)
  assert.equal(stops(), 1)
  assert.deepEqual(drops, ['100'])
  assert.deepEqual(counts(), [1, 1, 1, 1])
})

for (const failure of [false, true]) {
  test('a pending background retirement is shared with expiry, offline = ' + failure, async t => {
    const { bench, harness, calls, counts, faults, writes, prior, background } = await fixture(
      t,
      'background'
    )
    assert.deepEqual(counts(), [0, 0, 1, 0])
    if (failure) faults.add(prior)
    harness().expire()
    const logout = bench.action({ type: 'logout' })
    await tick()
    background.open()
    await logout
    await tick()
    assert.equal(calls.length, 4)
    assert.deepEqual(counts(), [1, 1, 1, 1])
    assert.equal(bench.state.offlineRevoke, failure)
    assert.equal(writes.at(-1)?.retiring?.length ?? 0, Number(failure))
    if (failure) {
      assert.equal(bench.state.issue, 'revoke')
      faults.clear()
      await bench.action({ type: 'retryRevoke' })
      assert.deepEqual(counts(), [1, 1, 2, 1])
      assert.ok(!bench.state.offlineRevoke && !writes.at(-1)?.retiring?.length)
    }
    await bench.close()
  })
}

test('offline expiry retains every grant and the exact interrupted consent until retry', async t => {
  const { bench, harness, device, session, receipt, faults, inputs, writes, counts, cancellations } =
    await fixture(t)
  device.delivery = {
    v: 1,
    origin,
    ...receipt,
    stage: 'cancelling',
    created: Date.now(),
    binding: {
      mode: 'renewal',
      owner: session.owner,
      replaces: grantOf(session.refresh),
      images: true,
      wallets: true
    }
  }
  for (const input of [...inputs, 'cancel']) faults.add(input)
  harness().expire()
  await bench.action({ type: 'logout' })
  assert.deepEqual(counts(), [1, 1, 1, 1])
  assert.deepEqual(cancellations, [true])
  assert.equal(writes.at(-1)?.retiring?.length, 4)
  assert.equal(writes.at(-1)?.delivery?.stage, 'cancelling')
  assert.equal(bench.state.issue, 'revoke')
  faults.clear()
  await bench.action({ type: 'retryRevoke' })
  assert.deepEqual(counts(), [2, 2, 2, 2])
  assert.deepEqual(cancellations, [true, true])
  assert.ok(!bench.state.offlineRevoke && !writes.at(-1)?.retiring?.length && !writes.at(-1)?.delivery)
  await bench.close()
})

test('retry settles only outstanding grants and receipts, never the draft warning', async t => {
  const { bench, device, session, receipt, faults, prior, store, counts, cancellations } = await fixture(t)
  device.delivery = {
    v: 1,
    origin,
    ...receipt,
    stage: 'cancelling',
    created: Date.now(),
    binding: {
      mode: 'renewal',
      owner: session.owner,
      replaces: grantOf(session.refresh),
      images: true,
      wallets: true
    }
  }
  const drop = t.mock.method(store, 'dropClientState', async () => {
    throw new Problem('storage')
  })
  faults.add(prior)
  faults.add('cancel')
  const out = await bench.action({ type: 'logout' })
  assert.equal(out.issue, 'revoke')
  assert.equal(out.draftCleanupUnconfirmed, true)
  assert.equal(out.offlineRevoke, true)
  assert.deepEqual(counts(), [1, 1, 1, 1])
  faults.delete(prior)
  const pending = await bench.action({ type: 'retryRevoke' })
  assert.equal(pending.issue, 'cancelPending')
  assert.equal(pending.draftCleanupUnconfirmed, true)
  assert.equal(pending.offlineRevoke, true)
  faults.clear()
  const done = await bench.action({ type: 'retryRevoke' })
  assert.equal(done.issue, undefined)
  assert.ok(!done.offlineRevoke && !done.revoking && !device.delivery)
  assert.equal(done.draftCleanupUnconfirmed, true)
  assert.equal(drop.mock.callCount(), 1)
  assert.deepEqual(counts(), [1, 1, 2, 1])
  assert.deepEqual(cancellations, [true, true, true])
  await bench.close()
})

for (const finalWrite of [false, true]) {
  test('guarded device removal refused, final device write succeeds = ' + finalWrite, async t => {
    const { bench, device, drops, counts, store } = await fixture(t)
    device.unsent = { old: 'old mirror' }
    let attempts = 0
    let forgets = 0
    Object.assign(store, {
      async forget() {
        forgets++
        throw new Problem('storage')
      }
    })
    store.write = async () => {
      if (++attempts === 1 || !finalWrite) throw new Problem('storage')
    }
    const out = await bench.action({ type: 'logout' })
    assert.equal(out.issue, finalWrite ? undefined : 'storage')
    assert.equal(out.draftCleanupUnconfirmed, finalWrite ? undefined : true)
    assert.equal(device.unsent, undefined)
    assert.equal(attempts, 2)
    assert.equal(forgets, 1)
    assert.deepEqual(drops, ['100'])
    assert.deepEqual(counts(), [1, 1, 1, 1])
    await bench.close()
  })
}

test('a failed provisional login cannot dismiss the previous owner’s warning', async t => {
  const { bench, store, drops } = await fixture(t, 'renewal')
  const drop = store.dropClientState.bind(store)
  store.dropClientState = async owner => {
    await drop(owner)
    if (owner === '100') throw new Problem('storage')
  }
  assert.equal((await bench.action({ type: 'logout' })).draftCleanupUnconfirmed, true)
  const next = parseSession({ ...grant(200), device_id: installationId })
  pairPersonal = async () => ({ session: next, delivered: false })
  const write = store.write.bind(store)
  store.write = async d => {
    if (d.session === next) throw new Problem('storage')
    await write(d)
  }
  const failed = await bench.action({ type: 'login' })
  assert.equal(failed.issue, 'storage')
  assert.ok(!failed.account)
  assert.equal(failed.draftCleanupUnconfirmed, true)
  assert.deepEqual(drops, ['100', '200', '200'])
  await bench.close()
})

test('a failed installation restore cannot start cleanup', async t => {
  const { bench, calls, writes, drops } = await fixture(t, 'blocked')
  await Promise.all([bench.action({ type: 'logout' }), bench.action({ type: 'retryRevoke' }), bench.close()])
  assert.equal(bench.state.restoreBlocked, true)
  assert.equal(bench.state.issue, 'installation')
  assert.equal(bench.state.draftCleanupUnconfirmed, undefined)
  assert.equal(calls.length + writes.length + drops.length, 0)
})

test('expiry and manual logout report a failed final write and only retry unconfirmed work', async t => {
  const { bench, store, harness, prior, faults, counts, drops } = await fixture(t)
  const write = store.write.bind(store)
  store.write = async d => {
    if (!d.session && d.retiring?.length === 1) throw new Problem('storage')
    await write(d)
  }
  faults.add(prior)
  harness().expire()
  const result = await bench.action({ type: 'logout' })
  await tick()
  assert.equal(result.issue, 'storage')
  assert.equal(result.offlineRevoke, true)
  assert.equal(result.draftCleanupUnconfirmed, undefined)
  assert.deepEqual(drops, ['100'])
  faults.clear()
  await bench.action({ type: 'retryRevoke' })
  assert.deepEqual(counts(), [1, 1, 2, 1])
  assert.ok(!bench.state.offlineRevoke)
  await bench.close()
})

test('a late 401 from a read after quit cannot sign out the retained session', async t => {
  const { bench, device, harness, calls, drops, writes } = await fixture(t)
  const { connection, stops } = harness()
  const reply = gate()
  t.mock.method(connection, 'usage', async () => {
    await reply.waiting
    throw new Problem('expired')
  })
  const sync = bench.action({ type: 'sync' })
  await bench.close()
  reply.open()
  await sync
  assert.equal(stops(), 1)
  assert.ok(device.session)
  assert.equal(calls.length + drops.length + writes.length, 0)
})

test('logout waiting for an occupied action and quit both join an intervening expiry', async t => {
  const { bench, harness, background, counts, drops } = await fixture(t, 'background')
  const { connection, expire, stops } = harness()
  const reply = gate()
  t.mock.method(connection, 'usage', async () => {
    await reply.waiting
    throw new Problem('denied')
  })
  const sync = bench.action({ type: 'sync' })
  let settled = 0
  const logout = bench.action({ type: 'logout' }).then(() => ++settled)
  expire()
  const quit = bench.close().then(() => ++settled)
  await tick()
  reply.open()
  await sync
  await tick()
  const early = settled
  background.open()
  await Promise.all([logout, quit])
  assert.equal(early, 0)
  assert.equal(stops(), 1)
  assert.deepEqual(drops, ['100'])
  assert.deepEqual(counts(), [1, 1, 1, 1])
})

for (const when of ['before logout', 'after logout']) {
  test('discard a renewal whose pending write fails ' + when, async t => {
    const { bench, store, device, replacement, counts, harness, writes } = await fixture(t, 'renewal')
    pairPersonal = async () => ({ session: replacement, delivered: false })
    const { expire } = harness()
    const pending = gate()
    const reply = gate()
    const write = store.write.bind(store)
    store.write = async d => {
      if (d.pending !== replacement.refresh) return write(d)
      pending.open()
      await reply.waiting
      throw new Problem('storage')
    }
    const rejected = assert.rejects(
      bench.renewImages(),
      (e: unknown) => e instanceof Problem && e.code === 'storage'
    )
    await pending.waiting
    if (when === 'before logout') {
      reply.open()
      await rejected
      assert.deepEqual(counts(), [0, 0, 0, 1])
      assert.ok(device.session && !device.pending)
    }
    expire()
    await bench.action({ type: 'logout' })
    reply.open()
    await rejected
    await bench.close()
    assert.deepEqual(counts(), [1, 1, 1, 1])
    assert.ok(!writes.at(-1)?.retiring?.length)
  })
}

test('a delayed grant callback skips a queue entry already confirmed by sign-out', async t => {
  const { bench, store, replacement, counts, harness, writes } = await fixture(t, 'renewal')
  const { expire } = harness()
  const stored = gate()
  const reply = gate()
  const write = store.write.bind(store)
  store.write = async d => {
    await write(d)
    if (d.superseded?.includes(replacement.refresh)) {
      stored.open()
      await reply.waiting
    }
  }
  pairPersonal = async (_origin, _open, _show, _signal, _device, options) => {
    await options?.retire?.(Promise.resolve(replacement))
    throw new Problem('denied')
  }
  const cancelled = assert.rejects(
    bench.renewImages(),
    (e: unknown) => e instanceof Problem && e.code === 'renewCancelled'
  )
  await stored.waiting
  expire()
  await bench.action({ type: 'logout' })
  assert.deepEqual(counts(), [1, 1, 1, 1])
  reply.open()
  await cancelled
  await bench.close()
  assert.deepEqual(counts(), [1, 1, 1, 1])
  assert.ok(!writes.at(-1)?.retiring?.length)
})
