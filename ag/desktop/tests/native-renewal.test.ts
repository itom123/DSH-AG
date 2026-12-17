// Synthetic, socket-free source tests. Corrected candidate: fresh controlled run pending.
// The exported production caller is the exact function used by openNative;
// this does not start a Host, app, listener, device, signer or real transport.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import test, { type TestContext } from 'node:test'
import { employeeCatalog, employeeChatHandler } from '../src/main/native.ts'
import { EmployeeRoute } from '../src/main/managed/route.ts'
import { projectEmployeeCatalog, sameCatalogue } from '../src/main/managed/catalogue.ts'
import { Connection, type Session } from '../src/main/client.ts'
import { Sink, response, valid } from './managed-stream-fixture.ts'
import type { ManagedController } from '../src/main/managed/stream/index.ts'

class NativeSink extends Sink {
  setHeader(name: string, value: string) { this.headers[name] = value }
  get statusCode() { return this.status }
}

const wire = JSON.parse(readFileSync(new URL('./fixtures/route-wire.json', import.meta.url), 'utf8'))
const at = Date.parse(wire.now)
function clock(t: TestContext) {
  let now = at
  t.mock.method(Date, 'now', () => now)
  t.mock.method(performance, 'now', () => now - at)
  return (n: number) => { now = n }
}
function renewed(key = 'managed') {
  const p = structuredClone(wire.positive[key])
  p.ag_catalog.observed_at = new Date(Date.now()).toISOString()
  p.ag_catalog.valid_until = new Date(Date.now() + 30_000).toISOString()
  p.ag_catalog.revision = '8'.repeat(64)
  p.data[0].ag_route_v1.revision = '9'.repeat(64)
  return p
}
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(r => { resolve = r })
  return { promise, resolve }
}
// Local disclosed-price mode leaves the shared hidden-price fixture untouched.
// Synthetic public rates only; no provider, account or live pricing claim.
const effectivePrice = { status: 'effective', currency: 'USD', rates: [
  { kind: 'input', unit: 'million_tokens', amount: '1' },
  { kind: 'output', unit: 'million_tokens', amount: '2' }
] }
function managed(t: TestContext, disclosedPrice = false) {
  const advance = clock(t)
  const quote = (p: any) => {
    if (disclosedPrice) p.data[0].pricing = structuredClone(effectivePrice)
    return p
  }
  const first = quote(structuredClone(wire.positive.managed)), h = first.ag_catalog
  const binding = { employeeId: h.employee_id, deviceId: h.device_id, groupId: h.group_id, epoch: 1 }
  const flat = { binding, groupId: h.group_id, chatModels: [first.data[0].id], imageModels: [],
    maxReasoningEffort: '' as const, observedAt: wire.now, observedAtMs: at }
  const project = (p: any) => projectEmployeeCatalog(p, { ...flat, observedAtMs: Date.now() },
    performance.now(), performance.now())
  let saved: ReturnType<typeof project> | undefined = project(first)
  let next = quote(renewed()), reads = 0, attempts = 0, posts = 0, starts = 0, finishes = 0
  let phase = 'active', identity: typeof binding | null = binding
  let wait: Promise<void> | undefined, failure = false, notify = true
  const entered = deferred()
  const owner = new AbortController()
  const sent: any[] = []
  const controller: ManagedController = {
    status: () => ({ phase, images: false }), binding: () => identity,
    async gateway(op, request) {
      attempts++
      assert.equal(op, 'chat')
      // Synthetic final transport gate mirrors the controller contract;
      // proof/signing and HTTP are deliberately outside this test's claim.
      if (request.signal.aborted || !request.canDispatch?.())
        return { ok: false, code: 'MANAGED_MODEL_UNAVAILABLE', status: 403 }
      posts++
      sent.push(JSON.parse(Buffer.from(request.body!).toString()))
      return { ok: true, response: response(valid), signal: owner.signal,
        isCurrent: () => phase === 'active', release() {} }
    }
  }
  const read = () => saved && performance.now() < saved.deadline && Date.now() < saved.validUntil ? saved : undefined
  const route = new EmployeeRoute({ controller, signal: owner.signal, revalidate() {} }, binding, {
    read, retained: () => saved,
    fresh: c => performance.now() < c.deadline && Date.now() < c.validUntil,
    async refresh() {
      reads++
      entered.resolve()
      await wait
      if (failure) throw Error('Synthetic rejected renewal')
      const old = saved, fresh = project(next)
      saved = fresh
      if (notify) route.catalogChanged(!!old && sameCatalogue(old, fresh))
    }
  })
  const catalog = employeeCatalog(route, owner.signal)
  const initial = catalog.initial(first.data[0].id)
  const sign = (kind: string, value: unknown) => createHmac('sha256', initial.catalogKey)
    .update(JSON.stringify([kind, value])).digest('hex')
  const proof = 'q'.repeat(43), port = 1234
  const handler = route.handler(port, proof, owner.signal, catalog.claim)
  const forward = employeeChatHandler({ stopping: () => owner.signal.aborted,
    admitted: catalog.admitted, handler: () => handler,
    start: () => { starts++ }, finish: () => { finishes++ } })
  let sequence = 0
  function packet(extra: any = {}, dispatch?: string) {
    const model = first.data[0].id
    const ordinal = ++sequence
    const tag = sign('dispatch', [binding.groupId, route.routeRevision, ordinal, '-', model])
    const bytes = Buffer.from(JSON.stringify({ model, messages: [{ role: 'user', content: 'Synthetic' }],
      stream: true, max_tokens: 4096, ...extra }))
    const headers: Record<string, string[]> = { host: ['127.0.0.1:' + port],
      authorization: ['Bearer ' + proof], 'content-type': ['application/json'],
      'x-ag-dispatch': [dispatch ?? ordinal + '.-.' + tag] }
    const req = { method: 'POST', url: '/v1/chat/completions', socket: { remoteAddress: '127.0.0.1' },
      headersDistinct: headers, headers: { 'content-length': String(bytes.length) },
      async *[Symbol.asyncIterator]() { yield bytes } }
    return { req, dispatch: headers['x-ag-dispatch'][0] }
  }
  async function send(p = packet(), sink = new NativeSink()) {
    await forward(p.req as unknown as IncomingMessage, sink.response)
    return sink
  }
  return { route, catalog, owner, sent, packet, send, advance, entered: entered.promise,
    expired() { advance(at + 30_001); next = quote(renewed()) },
    change(fn: (p: any) => void) { fn(next) },
    assertPriceChange() {
      // Prove a valid projected price change, rather than malformed input denial.
      const id = first.data[0].id, changed = project(next)
      assert.deepEqual(saved!.chatPrices?.get(id), effectivePrice)
      assert.deepEqual(changed.chatPrices?.get(id), { ...effectivePrice,
        rates: effectivePrice.rates.map((rate, i) => i ? rate : { ...rate, amount: '99' }) })
      assert.equal(sameCatalogue(saved!, changed), false)
      // Renewal metadata alone remains equivalent; only the disclosed price differs.
      const restored = structuredClone(next)
      restored.data[0].pricing = structuredClone(effectivePrice)
      assert.equal(sameCatalogue(saved!, project(restored)), true)
    },
    noSnapshot() { saved = undefined },
    empty() { saved = { ...saved!, models: [], choices: { ...saved!.choices, chat: [] } } },
    wrongBinding() { saved = { ...saved!, choices: { ...saved!.choices,
      binding: { ...binding, epoch: 2 } } } },
    revoke() { phase = 'locked'; identity = null },
    block(p: Promise<void>) { wait = p }, fail() { failure = true }, silent() { notify = false },
    recover() { failure = false },
    balanced: () => assert.equal(starts, finishes),
    counts: () => ({ reads, attempts, posts }) }
}

test('native managed expired quote renews unchanged terms once and submits fresh revision', async t => {
  const r = managed(t)
  r.expired()
  assert.deepEqual(r.route.rows, []) // The original native gate refused here.
  assert.equal((await r.send()).status, 200)
  assert.deepEqual(r.counts(), { reads: 1, attempts: 1, posts: 1 })
  assert.equal(r.sent[0].ag_route_revision, '9'.repeat(64))
  assert.equal(r.sent[0].max_tokens, 4096)
})

test('native managed disclosed-price unchanged renewal submits once and rejects dispatch replay', async t => {
  const r = managed(t, true), packet = r.packet()
  r.expired()
  assert.deepEqual(r.route.rows, [])
  assert.equal((await r.send(packet)).status, 200)
  assert.deepEqual(r.counts(), { reads: 1, attempts: 1, posts: 1 })
  assert.equal(r.sent[0].ag_route_revision, '9'.repeat(64))
  assert.equal(r.sent[0].max_tokens, 4096)
  assert.notEqual((await r.send(packet)).status, 200)
  assert.deepEqual(r.counts(), { reads: 1, attempts: 1, posts: 1 })
  r.balanced()
})

const changes: [string, (p: any) => void][] = [
  ['price', p => { p.data[0].pricing.rates[0].amount = '99' }],
  ['scope', p => { p.ag_catalog.group_id++ }],
  ['evidence', p => { p.data[0].ag_route_v1.source_digest = '3'.repeat(64) }],
  ['hidden charge digest', p => { p.data[0].ag_route_v1.route_digest = '4'.repeat(64) }],
  ['capability', p => { p.data[0].ag_route_v1.tools = 'no'; p.data[0].supports_tools = false }],
  ['expired route proof', p => { p.data[0].ag_route_v1.valid_until = new Date(Date.now() - 1).toISOString() }],
  ['empty response', p => { p.data = [] }],
  ['invalid response', p => { p.ag_catalog.route_version = 0 }]
]
for (const [name, change] of changes) test('native managed renewal denies changed ' + name, async t => {
  const r = managed(t, name === 'price')
  r.expired(); r.change(change)
  if (name === 'price') r.assertPriceChange()
  assert.notEqual((await r.send()).status, 200)
  assert.equal(r.counts().posts, 0)
  if (name === 'price') {
    assert.deepEqual(r.counts(), { reads: 1, attempts: 0, posts: 0 })
    r.balanced()
  }
})

test('native managed renewal compares terms even without owner change notification', async t => {
  const r = managed(t, true)
  r.expired(); r.silent(); r.change(p => { p.data[0].pricing.rates[0].amount = '99' })
  r.assertPriceChange()
  assert.notEqual((await r.send()).status, 200)
  assert.equal(r.counts().posts, 0)
  assert.deepEqual(r.counts(), { reads: 1, attempts: 0, posts: 0 })
  r.balanced()
})

for (const state of ['missing', 'empty', 'wrong binding', 'revoked'] as const)
  test('native managed expiry denies ' + state + ' retained authority', async t => {
    const r = managed(t)
    r.expired()
    if (state === 'missing') r.noSnapshot()
    if (state === 'empty') r.empty()
    if (state === 'wrong binding') r.wrongBinding()
    if (state === 'revoked') r.revoke()
    assert.notEqual((await r.send()).status, 200)
    assert.deepEqual(r.counts(), { reads: 0, attempts: 0, posts: 0 })
  })

test('native managed invalid loopback proof cannot trigger renewal', async t => {
  const r = managed(t), p = r.packet()
  r.expired(); p.req.headersDistinct.authorization = ['Bearer invalid']
  assert.notEqual((await r.send(p)).status, 200)
  assert.deepEqual(r.counts(), { reads: 0, attempts: 0, posts: 0 })
})

test('native managed cancellation during renewal sends zero transports', async t => {
  const r = managed(t), hold = deferred()
  r.expired(); r.block(hold.promise)
  const task = r.send(); await r.entered
  r.owner.abort(); hold.resolve(); await task
  assert.equal(r.counts().posts, 0)
})

test('native managed peer disconnect during renewal sends zero transports', async t => {
  const r = managed(t), hold = deferred(), sink = new NativeSink()
  r.expired(); r.block(hold.promise)
  const task = r.send(r.packet(), sink)
  await r.entered; sink.destroy(); hold.resolve(); await task
  assert.equal(r.counts().posts, 0)
})

test('native managed concurrent admissions share renewal with no duplicate or replay', async t => {
  const r = managed(t), hold = deferred(), joined = deferred()
  const verify = r.route.verifyCatalog.bind(r.route)
  let verifications = 0
  t.mock.method(r.route, 'verifyCatalog', () => {
    const pending = verify()
    if (++verifications === 2) joined.resolve()
    return pending
  })
  r.expired(); r.block(hold.promise)
  const p = r.packet(), first = r.send(p), second = r.send()
  await joined.promise; hold.resolve()
  const results = await Promise.all([first, second])
  assert.deepEqual(results.map(s => s.status), [200, 200])
  assert.deepEqual(r.counts(), { reads: 1, attempts: 2, posts: 2 })
  r.balanced()
  assert.notEqual((await r.send(p)).status, 200)
  assert.equal(r.counts().posts, 2)
})

test('native managed failed verification retires old run guard after later equal refresh', async t => {
  const r = managed(t), guard = r.route.reviewGuard('run')
  r.expired(); r.fail()
  assert.notEqual((await r.send()).status, 200)
  r.recover(); await r.route.refreshCatalog()
  assert.equal(guard(), false)
  assert.equal(r.counts().posts, 0)
})

function personal(t: TestContext) {
  const advance = clock(t), p = structuredClone(wire.positive.personal), h = p.ag_catalog
  let listing = p, gets = 0, posts = 0
  let reply: (() => Promise<Response>) | undefined
  const session: Session = { owner: String(h.user_id), deviceId: h.device_id,
    account: { name: 'Synthetic', keyId: h.key_id, group: h.group_name, groupId: h.group_id,
      platform: h.group_platform, expires: at + 3_600_000 },
    access: 'agd1.' + 'a'.repeat(43) + '.' + 'b'.repeat(43), refresh: '', renewAt: at + 3_600_000 }
  const c = new Connection('https://synthetic.invalid', session, async () => {})
  t.after(() => c.stop())
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    if (init?.method !== 'GET') { posts++; throw Error('Unexpected POST') }
    gets++
    return reply ? reply() : Response.json(listing)
  })
  return { c, h, advance, counts: () => ({ gets, posts }),
    next() { listing = renewed('personal') },
    respond(fn?: () => Promise<Response>) { reply = fn } }
}

test('personal late renewal quote retires old run across later identical refresh and allows new run', async t => {
  const r = personal(t), { c, h } = r
  const [model] = await c.models()
  const old = c.catalogGuard(h.group_id, true, 'run')
  r.advance(at + 30_001)
  // A syntactically valid quote expires while its GET is in flight.
  r.respond(async () => { const p = renewed('personal'); r.advance(Date.now() + 30_001); return Response.json(p) })
  await assert.rejects(c.ensureCatalog(h.group_id))
  r.respond(); r.next()
  await c.models(undefined, h.group_id, 'refresh')
  assert.equal(old(), false)
  const fresh = c.catalogGuard(h.group_id, true, 'run')
  await c.ensureCatalog(h.group_id)
  assert.equal(fresh(), true)
  assert.equal(c.submission(h.group_id, 'chat', { model: model.id,
    stream: true, max_tokens: 4096, messages: [{ role: 'user', content: 'Synthetic' }] }, model)
    .ag_route_revision, '9'.repeat(64))
  assert.equal(r.counts().posts, 0)
})

test('personal ordinary unchanged renewal preserves old run and lower output choice', async t => {
  const r = personal(t), { c, h } = r
  const [model] = await c.models(), run = c.catalogGuard(h.group_id, true, 'run')
  r.advance(at + 30_001); r.next()
  await c.ensureCatalog(h.group_id)
  assert.equal(run(), true)
  const body = c.submission(h.group_id, 'chat', { model: model.id, stream: true,
    max_tokens: 2048, messages: [{ role: 'user', content: 'Synthetic' }] }, { ...model, cap: 8192 })
  assert.equal(body.max_tokens, 2048)
  assert.deepEqual(r.counts(), { gets: 2, posts: 0 })
})

test('personal superseded renewal failure preserves newer concurrent success', async t => {
  const r = personal(t), { c, h } = r, hold = deferred(), started = deferred()
  await c.models(); r.advance(at + 30_001)
  r.respond(async () => { started.resolve(); await hold.promise; throw Error('Synthetic late failure') })
  const failed = assert.rejects(c.ensureCatalog(h.group_id))
  await started.promise
  r.respond(); r.next()
  await c.models(undefined, h.group_id, 'refresh')
  const current = c.catalogGuard(h.group_id, true, 'run')
  hold.resolve(); await failed
  assert.equal(current(), true)
  assert.equal(c.catalogStatus(h.group_id).stale, undefined)
  assert.equal(r.counts().posts, 0)
})

test('personal point-of-use join retires failed sync without affecting another wallet', async t => {
  const r = personal(t), { c, h } = r
  const other = h.group_id + 1, token = 'agd1.' + 'a'.repeat(43) + '.' + 'c'.repeat(43)
  c.session.wallets = [{ groupId: other, group: 'Other synthetic wallet', platform: h.group_platform,
    keyId: h.key_id + 1, access: token }]
  await c.models()
  const old = c.catalogGuard(h.group_id, true, 'run')
  // A separate verified quote for the second wallet remains current throughout.
  r.respond(async () => {
    const p = renewed('personal')
    p.ag_catalog.group_id = other; p.ag_catalog.key_id = h.key_id + 1
    p.ag_catalog.valid_until = new Date(Date.now() + 60_000).toISOString()
    p.data[0].ag_route_v1.group_id = other
    return Response.json(p)
  })
  await c.models(undefined, other)
  const untouched = c.catalogGuard(other, true, 'run'), hold = deferred(), started = deferred()
  r.advance(at + 30_001)
  r.respond(async () => { started.resolve(); await hold.promise; throw Error('Synthetic failed Sync') })
  const sync = assert.rejects(c.models(undefined, h.group_id, 'sync'))
  await started.promise
  const use = assert.rejects(c.ensureCatalog(h.group_id))
  hold.resolve(); await Promise.all([sync, use])
  r.respond(); r.next()
  await c.models(undefined, h.group_id, 'refresh')
  assert.equal(old(), false)
  assert.equal(untouched(), true)
  assert.equal(c.catalogGuard(h.group_id, true, 'run')(), true)
  assert.equal(r.counts().posts, 0)
})
