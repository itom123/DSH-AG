import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import { grantOf, nonce, parseSession } from '../src/main/client.ts'
import { deliveryPath } from '../src/main/delivery-transport.ts'
import type { NativeWindow } from '../src/main/native.ts'
import { Product } from '../src/main/product.ts'
import type { Device } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import fixture from './fixtures/delivery-v1.json' with { type: 'json' }
import { grant } from './fixture.ts'

test('a delayed native Cancel cannot follow Check into Continue or a fresh renewal', async t => {
  const origin = 'http://127.0.0.1:1'
  const receipt = fixture.examples.pending
  const session = parseSession(grant(receipt.profile.user_id))
  const device: Device = {
    session,
    delivery: {
      v: 1,
      origin,
      id: receipt.delivery_id,
      secret: nonce(),
      binding: {
        mode: 'renewal',
        owner: session.owner,
        replaces: grantOf(session.refresh),
        images: true,
        wallets: true
      },
      stage: 'prepared',
      restart: 'review',
      created: Date.now(),
      grant: receipt.grant_id,
      profile: receipt.profile,
      deadline: receipt.ack_deadline
    }
  }
  // Hold each cancellable request for one turn. The caller can inspect the
  // abort synchronously, without a polling loop or a real browser or server.
  const held: AbortSignal[] = []
  let statuses = 0,
    cancels = 0,
    unexpected = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === origin + '/v1/models') return Response.json({ data: [{ id: 'chat-a' }] })
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 4 })
    if (url === origin + deliveryPath('status')) {
      if (++statuses === 1) throw Error('offline')
      if (statuses === 2) return Response.json(receipt)
      held.push(init.signal!)
      await tick()
      return Response.json(receipt)
    }
    if (url === origin + deliveryPath('cancel')) {
      cancels++
      return Response.json({ version: 1, delivery_id: receipt.delivery_id, phase: 'cancelled' })
    }
    if (url === origin + '/api/v1/desktop/capabilities') {
      held.push(init.signal!)
      await tick()
      throw Error('offline')
    }
    unexpected++
    throw Error('unexpected request')
  })
  const bench = new Workbench({
    origin,
    processEnv: {},
    deliveryTiming: { attempts: 1, acks: 1 },
    theme: () => false,
    notify() {},
    store: {
      restore: async () => ({ device, signer: {} }),
      identity: async () => ({}),
      profile: async () => ({}),
      last: async () => undefined,
      writeDelivery: async (d: Device, edit: (value: Device) => void) => edit(d)
    }
  } as unknown as Host)
  await bench.init()
  bench.state.workspace = 'sample'
  const published: unknown[] = []
  const product = new Product(
    bench.harness('sample', () => {}),
    'sample',
    bench,
    { attachChannel: () => () => {} } as unknown as NativeWindow,
    (channel, value) => {
      if (channel === 'ag:profile') published.push(value)
    },
    () => {},
    async () => false,
    { environment: { activated: () => true } } as ConstructorParameters<typeof Product>[7]
  )
  t.after(product.dispose)
  const choose = (decision: string) =>
    product.request('chooseRenewal', { ticket: bench.product().renewalChoice!.ticket, decision })
  const checking = choose('check')
  const old = bench.product().renewal?.attempt
  assert.ok(old && old !== bench.product().renewalChoice?.ticket)
  assert.ok('result' in (await checking))
  assert.ok(!bench.product().renewal && bench.product().renewalChoice?.ready)
  const continuing = choose('continue')
  await tick()
  const current = bench.product().renewal?.attempt
  assert.ok(current && current !== old)
  const cancel = (value: unknown) => product.request('cancelRenewal', value)
  for (const value of [undefined, {}, { attempt: 1 }, { attempt: old }, { attempt: [current] }]) {
    published.length = 0
    assert.ok('error' in (await cancel(value)))
    assert.ok(!held[0].aborted && cancels === 0)
    assert.ok(isDeepStrictEqual(published, [bench.product()]))
  }
  const stop = cancel({ attempt: current })
  assert.ok(held[0].aborted)
  assert.ok('result' in (await stop))
  await continuing
  assert.ok(!device.delivery && device.session === session && !bench.product().renewal)
  assert.ok('error' in (await cancel({ attempt: current })))

  let previous = current
  for (const i of [1, 2]) {
    const fresh = product.request('renewImages', undefined)
    const attempt = bench.product().renewal?.attempt
    await tick()
    assert.ok(attempt && attempt !== previous && attempt === bench.product().renewal?.attempt)
    assert.ok('error' in (await cancel({ attempt: previous })))
    assert.ok(!held[i].aborted)
    const stopping = cancel({ attempt })
    assert.ok(held[i].aborted)
    assert.ok('result' in (await stopping))
    assert.ok('error' in (await fresh))
    assert.ok(!bench.product().renewal)
    previous = attempt
  }
  assert.deepEqual([statuses, cancels, held.length, unexpected], [3, 1, 3, 0])
})

// Run the actual JSX callbacks and preload binding with a small element recorder.
// React uses the keys to replace a pressed button when the action or attempt changes.
test('Cancel keeps its rendered attempt across a later profile and has a distinct key', () => {
  function section(fileName: string, start: string, end: string) {
    const text = readFileSync(new URL('../src/' + fileName, import.meta.url), 'utf8')
    const from = text.indexOf(start)
    const to = text.indexOf(end, from)
    assert.ok(from >= 0 && to > from)
    return ts.transpileModule(text.slice(from, to), {
      fileName,
      compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' }
    }).outputText
  }
  const preload = section(
    'main/harness.ts',
    'let seen = 0',
    "contextBridge.exposeInMainWorld('__DSH_DIRECTORY_PICKER__'"
  )
  const calls: unknown[][] = []
  let api: unknown
  new Function('contextBridge', 'ipcRenderer', '__AG_EMPLOYEE__', 'addEventListener', preload)(
    { exposeInMainWorld: (_: string, value: unknown) => (api = value) },
    { once() {}, invoke: async (...args: unknown[]) => calls.push(args) },
    false,
    () => {}
  )
  const jsx = section('native/tools.jsx', 'function ImageAccess()', 'function VisualTools(')
  type Button = { key: string; onClick: () => void }
  let button: Button | undefined
  let renewal: { attempt: string; waiting?: boolean; saving?: boolean } | undefined
  const scope = {
    api,
    h: (tag: string, props: Button) => {
      if (tag === 'button') button = props
    },
    useProfile: () => ({ renewal }),
    useState: (value: unknown) => [value],
    useRef: (current: unknown) => ({ current }),
    useEffect() {},
    read: async (value: unknown) => value,
    tr: String
  }
  const render = new Function(...Object.keys(scope), jsx + '\nreturn ImageAccess')(...Object.values(scope))
  const control = (next?: typeof renewal): Button | undefined => {
    renewal = next
    button = undefined
    render()
    return button
  }
  const renew = control()!
  const old = control({ attempt: 'first' })!
  const current = control({ attempt: 'second' })!
  assert.ok(old.key !== current.key && old.key !== renew.key && current.key !== renew.key)
  assert.ok(current.key === control({ attempt: 'second', waiting: true })?.key)
  old.onClick()
  current.onClick()
  const expected = ['first', 'second'].map(attempt => ['ag:product', 'cancelRenewal', { attempt }])
  assert.ok(isDeepStrictEqual(calls, expected))
  assert.ok(!control({ attempt: 'second', saving: true }))
})
