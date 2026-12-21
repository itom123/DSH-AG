import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { basename } from 'node:path'
import test, { type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { grantOf, parseSession } from '../src/main/client.ts'
import { deliveryPath } from '../src/main/delivery-transport.ts'
import type { NativeWindow } from '../src/main/native.ts'
import { Product } from '../src/main/product.ts'
import type { Device } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { issue } from '../src/shared.ts'
import { grant } from './fixture.ts'
import fixture from './fixtures/delivery-v1.json' with { type: 'json' }

// Only this LocalStore import gets an in-memory filesystem and a dummy installation.
const files = new Map<string, Buffer>()
export async function readFile(path: string) {
  const bytes = files.get(basename(path))
  if (!bytes) throw Object.assign(Error(), { code: 'ENOENT' })
  return bytes
}
export async function writeFile(path: string, bytes: Buffer) {
  files.set(basename(path), bytes)
}
export async function rm(path: string) {
  files.delete(basename(path))
}
export async function rename(source: string, destination: string) {
  await writeFile(destination, await readFile(source))
  await rm(source)
}
export async function mkdir() {}
export const installation = () => ({ id: '1'.repeat(32) })
export function newInstallation(): never {
  throw Error('unexpected creation')
}
export { newInstallation as link, newInstallation as lstat, newInstallation as readdir }

async function memoryStore() {
  const url = import.meta.resolve('../src/main/storage.ts') + '?renewal-inspection'
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url && ['node:fs/promises', './installation.ts'].includes(specifier))
        return { shortCircuit: true, url: import.meta.url }
      return next(specifier, context)
    }
  })
  return (await import(url).finally(() => hook.deregister())) as typeof import('../src/main/storage.ts')
}

// Start with the local state after a lost ACK. One window, no pairing or real I/O.
async function setup(t: TestContext) {
  const { LocalStore } = await memoryStore()
  const origin = 'http://127.0.0.1:1'
  const receipt = fixture.examples.ack_active
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: fixture.inputs.time * 1000 })
  const session = parseSession(grant(receipt.profile.user_id))
  const prior = grantOf(session.refresh)
  const device: Device = {
    session,
    delivery: {
      v: 1,
      origin,
      id: receipt.delivery_id,
      secret: fixture.inputs.delivery_secret,
      binding: { mode: 'renewal', owner: session.owner, replaces: prior, images: true, wallets: true },
      stage: 'prepared',
      restart: 'review',
      created: Date.now(),
      grant: receipt.grant_id,
      profile: receipt.profile,
      deadline: receipt.ack_deadline
    }
  }
  files.clear()
  files.set('device', Buffer.from(JSON.stringify({ key: 'device', data: device })))
  files.set('installation', Buffer.from(JSON.stringify({ key: 'installation', data: 'AQ==' })))
  let reads = 0
  let pause: (() => Promise<void>) | undefined
  const store = new LocalStore('memory', origin, {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => Buffer.from(text),
    decryptStringAsync: async bytes => {
      const result = bytes.toString()
      if (JSON.parse(result).key === 'device') {
        reads++
        const wait = pause
        pause = undefined
        await wait?.()
      }
      return { result, shouldReEncrypt: false }
    }
  })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === origin + '/v1/models') return Response.json({ data: [{ id: 'chat-a' }] })
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 4 })
    if (url === origin + deliveryPath('status')) {
      calls.push('status')
      return Response.json({ ...receipt, session: null })
    }
    if (url === origin + deliveryPath('ack')) {
      calls.push('ack')
      return Response.json(receipt)
    }
    if (url === origin + deliveryPath('cancel')) {
      calls.push('cancel')
      return Response.json(fixture.examples.cancel)
    }
    calls.push('unexpected')
    throw Error('unexpected request')
  })
  const host = {
    origin,
    store,
    processEnv: {},
    deliveryTiming: { attempts: 1, acks: 1 },
    theme: () => false,
    notify() {}
  } as unknown as Host
  const bench = new Workbench(host)
  await bench.init()
  assert.ok(bench.state.deliveryChoice?.ready)
  bench.state.workspace = 'sample'
  const product = new Product(
    bench.harness('sample', () => {}),
    'sample',
    bench,
    { attachChannel: () => () => {} } as unknown as NativeWindow,
    () => {},
    () => {},
    async () => false,
    { environment: { activated: () => true } } as ConstructorParameters<typeof Product>[7]
  )
  t.after(product.dispose)
  reads = 0
  function holdRead() {
    let release!: () => void
    let reached = false
    const held = new Promise<void>(resolve => (release = resolve))
    pause = () => {
      reached = true
      return held
    }
    t.after(release)
    return {
      release,
      async check() {
        await tick()
        assert.ok(reached)
      }
    }
  }
  const run = () =>
    bench.chooseRenewal(bench.state.deliveryChoice!.ticket, 'continue').then(() => 'ok', issue)
  const stop = () => product.request('cancelRenewal', { attempt: bench.product().renewal?.attempt })
  const theme = (theme = 'dark') => product.request('theme', { theme })
  return { bench, host, calls, store, product, prior, holdRead, run, stop, theme, reads: () => reads }
}

for (const point of ['initial', 'stop recheck']) {
  for (const edit of ['none', 'earlier', 'draft', 'theme']) {
    for (const quit of [false, true]) {
      test(`renewal review stop during ${point}, ${edit}, quit = ${quit}`, async t => {
        const env = await setup(t)
        const { bench, product, store, calls, holdRead, stop, theme } = env
        if (edit === 'earlier') assert.ok('result' in (await theme()))
        if (edit === 'draft')
          assert.ok('result' in (await product.request('unsent', { id: 'session-2', text: 'pending' })))
        let read = holdRead()
        const job = env.run()
        await read.check()
        assert.ok('error' in (await product.request('cancelRenewal', { attempt: 'stale' })))
        if (point === 'stop recheck') {
          assert.ok('result' in (await stop()))
          const next = holdRead()
          read.release()
          read = next
          await read.check()
        }
        const before = files.get('device')
        if (edit === 'theme') assert.ok('result' in (await theme()))
        if (edit === 'draft') {
          t.mock.timers.tick(350)
          await tick()
        }
        const raced = edit === 'theme' || edit === 'draft'
        assert.equal(files.get('device') !== before, raced)
        if (point === 'initial') assert.ok('result' in (await stop()))
        const closing = quit ? bench.close() : undefined
        read.release()
        const result = await job
        await (closing ?? bench.close())
        const inspections = env.reads()
        const saved = await store.read()
        assert.deepEqual(
          { result, calls, pending: !!saved.delivery },
          { result: 'ok', calls: ['status', 'cancel'], pending: false }
        )
        assert.equal(inspections, raced ? 3 : 2)
        assert.ok(!saved.superseded && grantOf(saved.session!.refresh) === env.prior)
        if (edit === 'draft') assert.ok(Object.values(saved.unsent ?? {}).includes('pending'))
        if (edit === 'theme' || edit === 'earlier') assert.equal(saved.theme, 'dark')
      })
    }
  }
}

test('renewal review quit without a stop retains the choice and the edit', async t => {
  const env = await setup(t)
  const read = env.holdRead()
  const job = env.run()
  await read.check()
  assert.ok('result' in (await env.theme()))
  const closing = env.bench.close()
  read.release()
  assert.equal(await job, 'cancelled')
  await closing
  const saved = await env.store.read()
  assert.ok(saved.theme === 'dark' && saved.delivery?.restart === 'review')
  assert.deepEqual(env.calls, ['status'])
})

for (const mode of ['publish', 'late stop', 'limit']) {
  test('renewal review with consecutive local writes, ' + mode, async t => {
    const env = await setup(t)
    let publishing = false
    env.host.notify = state => {
      if (!publishing && state.deliveryChoice?.saving) {
        publishing = true
        if (mode === 'late stop') env.bench.cancelRenewal()
      }
    }
    let read = env.holdRead()
    const job = env.run()
    const edits = mode === 'limit' ? ['dark', 'light', 'dark'] : ['dark', 'light']
    for (const [i, theme] of edits.entries()) {
      await read.check()
      assert.ok('error' in (await env.product.request('cancelRenewal', { attempt: 'stale' })))
      assert.ok('result' in (await env.theme(theme)))
      const next = i + 1 < edits.length ? env.holdRead() : undefined
      read.release()
      if (next) read = next
    }
    const result = await job
    await env.bench.close()
    if (mode === 'limit') {
      assert.equal(result, 'storage')
      assert.equal(env.reads(), 3)
      assert.deepEqual(env.calls, ['status'])
      assert.ok((await env.store.read()).delivery)
    } else {
      assert.equal(result, 'ok')
      assert.ok(publishing)
      assert.deepEqual(env.calls, ['status', 'status', 'ack'])
      const saved = await env.store.read()
      assert.ok(!saved.delivery && saved.theme === 'light')
      assert.ok(grantOf(saved.session!.refresh) === fixture.inputs.grant_id)
      assert.ok(saved.superseded?.length === 1 && grantOf(saved.superseded[0]) === env.prior)
    }
  })
}

for (const file of ['device', 'installation']) {
  test('renewal review retry refuses different bytes for the same ' + file, async t => {
    const env = await setup(t)
    const read = env.holdRead()
    const job = env.run()
    await read.check()
    assert.ok('result' in (await env.theme()))
    // Same decoded value, different bytes after a successful local save.
    const changed = Buffer.concat([files.get(file)!, Buffer.from(' ')])
    files.set(file, changed)
    assert.ok('result' in (await env.stop()))
    read.release()
    assert.equal(await job, 'storage')
    await env.bench.close()
    assert.ok(files.get(file) === changed)
    assert.deepEqual(env.calls, ['status'])
    assert.equal(env.reads(), 2)
  })
}

for (const missing of ['original stamp', 'successful write']) {
  test('renewal review never retries without a known ' + missing, async t => {
    const env = await setup(t)
    if (missing === 'original stamp') Object.assign(env.store, { deviceRevision: () => undefined })
    else files.set('device', Buffer.concat([files.get('device')!, Buffer.from(' ')]))
    const read = env.holdRead()
    const job = env.run()
    await read.check()
    assert.equal('result' in (await env.theme()), missing === 'original stamp')
    assert.ok('result' in (await env.stop()))
    read.release()
    assert.equal(await job, 'storage')
    await env.bench.close()
    assert.deepEqual(env.calls, ['status'])
    assert.equal(env.reads(), 1)
  })
}
