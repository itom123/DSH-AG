// UNEXECUTED synthetic caller proposals. No Host, worker, socket, signer or provider is started.
// Future operator must bind this complete closure and use a separately authorized selection.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import test, { type TestContext } from 'node:test'
import { employeeCatalog, employeeChatHandler, nativeGroups } from '../src/main/native.ts'
import { EmployeeRoute } from '../src/main/managed/route.ts'
import { projectEmployeeCatalog, sameCatalogue } from '../src/main/managed/catalogue.ts'
import { Connection, type Session } from '../src/main/client.ts'
import { forwardSdkRequest, type Options } from '../src/main/engine.ts'
import { observe, remember, savedModels } from '../src/main/model-memory.ts'
import { modelOptions } from '../src/model-options.ts'
import { Sink, response, valid, chunk, done } from './managed-stream-fixture.ts'
import type { ManagedController } from '../src/main/managed/stream/index.ts'

function listing(mode: string, state: string, offset = 0) {
  const p = structuredClone(wire.positive[mode])
  p.ag_catalog.group_id += offset
  const row = p.data[0], route = row.ag_route_v1
  route.group_id += offset
  if (mode === 'personal') p.ag_catalog.key_id += offset
  if (state === 'no') { row.supports_tools = false; route.tools = 'no' }
  if (state === 'unknown') route.tools = 'unknown'
  if (state === 'missing') delete route.tools
  if (state === 'contradictory') row.supports_tools = false
  if (state === 'wrong group') route.group_id++
  return p
}
function renew(first: any) {
  const p = structuredClone(first)
  p.ag_catalog.observed_at = new Date(Date.now()).toISOString()
  p.ag_catalog.valid_until = new Date(Date.now() + 30_000).toISOString()
  p.ag_catalog.revision = '8'.repeat(64)
  p.data[0].ag_route_v1.revision = '9'.repeat(64)
  return p
}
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
function managed(t: TestContext, state = 'no', offset = 0, purpose: 'chat' | 'tools' | 'default' = 'chat') {
  const advance = clock(t)
  const first = listing('managed', state, offset), h = first.ag_catalog
  const binding = { employeeId: h.employee_id, deviceId: h.device_id, groupId: h.group_id, epoch: 1 }
  const flat = { binding, groupId: h.group_id, chatModels: [first.data[0].id], imageModels: [],
    maxReasoningEffort: '' as const, observedAt: wire.now, observedAtMs: at }
  const project = (p: any) => projectEmployeeCatalog(p, { ...flat, observedAtMs: Date.now() },
    performance.now(), performance.now())
  let saved: ReturnType<typeof project> | undefined = project(first)
  let next = renew(first), reads = 0, attempts = 0, posts = 0, starts = 0, finishes = 0
  let phase = 'active', identity: typeof binding | null = binding
  let wait: Promise<void> | undefined, failure = false, notify = true
  const entered = deferred()
  const owner = new AbortController()
  const sent: any[] = []
  let upstream = valid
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
      return { ok: true, response: response(upstream), signal: owner.signal,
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
  const initial = route.rows.length ? catalog.initial(first.data[0].id) : { catalogKey: 'unadmitted' }
  const sign = (kind: string, value: unknown) => createHmac('sha256', initial.catalogKey)
    .update(JSON.stringify([kind, value])).digest('hex')
  const proof = 'q'.repeat(43), port = 1234
  const handler = purpose === 'default' ? route.handler(port, proof, owner.signal, catalog.claim)
    : route.handler(port, proof, owner.signal, catalog.claim, purpose)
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
  return { route, catalog, owner, sent, packet, send, advance, first, binding,
    reply(value: string) { upstream = value }, entered: entered.promise,
    expired() { advance(at + 30_001); next = renew(first) },
    change(fn: (p: any) => void) { fn(next) },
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


async function personal(t: TestContext, state = 'no', offset = 0) {
  const advance = clock(t)
  const first = listing('personal', state, offset), h = first.ag_catalog
  const token = 'agd1.' + 'a'.repeat(43) + '.' + 'b'.repeat(43)
  const session: Session = {
    owner: String(h.user_id), deviceId: h.device_id, access: token, refresh: '', renewAt: at + 3_600_000,
    account: { name: 'Synthetic', keyId: h.key_id, group: h.group_name, groupId: h.group_id,
      platform: h.group_platform, expires: at + 3_600_000 }
  }
  const c = new Connection('https://synthetic.invalid', session, async () => {})
  t.after(() => c.stop())
  let supply = first, reads = 0
  const sent: any[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + token)
    if (init?.method === 'GET') {
      assert.equal(String(url), c.origin + '/v1/models'); reads++
      return Response.json(supply)
    }
    assert.equal(init?.method, 'POST')
    assert.equal(String(url), c.origin + '/v1/chat/completions')
    sent.push(JSON.parse(String(init?.body)))
    return response(valid)
  })
  const rows = await c.models(undefined, h.group_id)
  async function send(extra: any = {}, model = rows[0], wallet = h.group_id) {
    const req = new IncomingMessage(new Socket()) // Never connected or listened.
    const res = new ServerResponse(req)
    t.mock.method(res, 'write', () => true)
    t.mock.method(res, 'end', () => res)
    req.push(Buffer.from(JSON.stringify({ model: first.data[0].id, stream: true,
      max_tokens: 2048, messages: [{ role: 'user', content: 'Synthetic ordinary chat' }], ...extra })))
    req.push(null)
    const o: Options = { connection: c, wallet, model, signal: c.signal,
      runtime: { node: 'unused', worker: 'unused', scratch: 'unused' }, blocks: [], phase() {}, delta() {} }
    try { await forwardSdkRequest(req, res, o, 'synthetic-private-home', c.signal, 1) }
    finally { req.destroy() }
  }
  return { c, rows, first, h, sent, send, advance,
    renew(change?: (p: any) => void) { supply = renew(first); change?.(supply) },
    reads: () => reads }
}

function noToolBytes(body: any) {
  for (const key of ['tools', 'tool_choice', 'parallel_tool_calls']) assert.equal(Object.hasOwn(body, key), false)
  for (const message of body.messages) {
    assert.notEqual(message.role, 'tool')
    assert.equal(Object.hasOwn(message, 'tool_calls'), false)
    assert.equal(Object.hasOwn(message, 'tool_call_id'), false)
  }
}
const definitions = [{ type: 'function', function: { name: 'count', parameters: { type: 'object' } } }]
const payloads: [string, any][] = [
  ['definitions', { tools: definitions }],
  ['empty definitions', { tools: [] }],
  ['choice', { tool_choice: 'none' }],
  ['parallel', { parallel_tool_calls: false }],
  ['calls', { messages: [{ role: 'assistant', content: '', tool_calls: [
    { id: 'call_1', type: 'function', function: { name: 'count', arguments: '{}' } }] }] }],
  ['results', { messages: [{ role: 'tool', tool_call_id: 'call_1', content: '1' }] }]
]

for (const offset of [0, 1]) {
  test('route policy managed tools=no ordinary dispatch group ' + offset, async t => {
    const r = managed(t, 'no', offset)
    assert.equal(modelOptions(r.route.rows, 'chat').options.length, 1)
    assert.equal(modelOptions(r.route.rows, 'tools').options.length, 0)
    assert.equal(modelOptions(r.route.rows, 'graph').options.length, 0)
    assert.equal((await r.send()).status, 200)
    assert.equal(r.sent.length, 1); noToolBytes(r.sent[0]); r.balanced()
    assert.equal(r.sent[0].ag_route_revision, r.first.data[0].ag_route_v1.revision)
  })
  test('route policy personal tools=no ordinary SDK dispatch group ' + offset, async t => {
    const r = await personal(t, 'no', offset)
    assert.equal(r.c.canUse(r.h.group_id, r.rows[0].id, 'chat'), true)
    assert.equal(r.c.canUse(r.h.group_id, r.rows[0].id, 'tools'), false)
    assert.equal(modelOptions(r.rows, 'graph').options.length, 0)
    await r.send()
    assert.equal(r.sent.length, 1); noToolBytes(r.sent[0])
  })
  test('route policy managed tools=yes keeps explicit tool payload group ' + offset, async t => {
    const r = managed(t, 'yes', offset, 'tools')
    assert.equal(modelOptions(r.route.rows, 'tools').options.length, 1)
    assert.equal((await r.send(r.packet({ tools: definitions }))).status, 200)
    assert.deepEqual(r.sent[0].tools, definitions)
  })
  test('route policy personal tools=yes retains Graph eligibility group ' + offset, async t => {
    const r = await personal(t, 'yes', offset)
    assert.equal(r.c.canUse(r.h.group_id, r.rows[0].id, 'tools'), true)
    assert.equal(modelOptions(r.rows, 'graph').options.length, 1)
    await r.send(); assert.equal(r.sent.length, 1)
  })
  for (const state of ['unknown', 'missing', 'contradictory', 'wrong group']) {
    test('route policy managed rejects ' + state + ' group ' + offset, async t => {
      const r = managed(t, state, offset)
      assert.deepEqual(r.route.profile().catalogs[r.binding.groupId], [])
      assert.notEqual((await r.send()).status, 200)
      assert.equal(r.sent.length, 0)
    })
    test('route policy personal rejects ' + state + ' group ' + offset, async t => {
      const r = await personal(t, state, offset)
      assert.deepEqual(r.rows, [])
      assert.equal(r.c.canUse(r.h.group_id, r.first.data[0].id, 'chat'), false)
      // A remembered display row and default never replace missing live proof.
      const saved = savedModels({ models: [{ id: r.first.data[0].id }], preferences: [],
        images: [], defaultModel: r.first.data[0].id })!
      const live = observe(saved, r.rows, [])
      assert.equal(live.defaultModel, saved.defaultModel)
      assert.deepEqual(modelOptions(live.models, 'chat').options, [])
      assert.equal(r.sent.length, 0)
    })
  }
}
for (const [name, extra] of payloads) {
  test('route policy managed tools=no refuses ' + name + ' before transport', async t => {
    const r = managed(t)
    assert.notEqual((await r.send(r.packet(extra))).status, 200)
    assert.equal(r.counts().attempts, 0); assert.equal(r.sent.length, 0)
  })
  test('route policy personal tools=no refuses ' + name + ' before transport', async t => {
    const r = await personal(t)
    await assert.rejects(r.send(extra)); assert.equal(r.sent.length, 0)
  })
}
test('route policy managed chat-only renewal keeps exact terms and one-use claim', async t => {
  const r = managed(t), packet = r.packet()
  r.expired()
  assert.equal((await r.send(packet)).status, 200)
  assert.equal(r.sent[0].ag_route_revision, '9'.repeat(64)); noToolBytes(r.sent[0])
  assert.notEqual((await r.send(packet)).status, 200)
  assert.equal(r.sent.length, 1); assert.equal(r.counts().reads, 1)
})
test('route policy managed chat-only renewal cannot gain tools in an admitted turn', async t => {
  const r = managed(t)
  r.expired(); r.change(p => { p.data[0].supports_tools = true; p.data[0].ag_route_v1.tools = 'yes' })
  assert.notEqual((await r.send()).status, 200); assert.equal(r.sent.length, 0)
})
test('route policy managed chat-only revoked owner remains denied', async t => {
  const r = managed(t); r.revoke()
  assert.notEqual((await r.send()).status, 200); assert.equal(r.sent.length, 0)
})
test('route policy managed chat-only still requires authenticated dispatch proof', async t => {
  const r = managed(t)
  assert.notEqual((await r.send(r.packet({}, 'invalid'))).status, 200)
  assert.equal(r.sent.length, 0)
})
test('route policy managed catalogue visibility does not grant native tool selection', t => {
  const r = managed(t), id = r.first.data[0].id
  const providers = nativeGroups({ connection: r.route, group: r.binding.groupId,
    model: id, groups: [{ id: r.binding.groupId, models: r.route.rows }] } as any)
  assert.equal(providers.get('/v1/chat/completions')!.models[0].id, id)
  assert.equal(modelOptions(r.route.rows, 'chat', id).options.length, 1)
  assert.equal(modelOptions(r.route.rows, 'tools', id).retained?.id, id)
  assert.equal(modelOptions(r.route.rows, 'tools', id).options.length, 0)
})
test('route policy personal chat-only renewed request retains selected default and lower limit', async t => {
  const r = await personal(t), id = r.rows[0].id
  const saved = remember(observe(undefined, r.rows, []), r.rows, { model: id })
  r.advance(at + 30_001); r.renew()
  await r.send({}, { ...r.rows[0], cap: 8192 })
  const latest = await r.c.models(undefined, r.h.group_id)
  assert.equal(saved.selected, id)
  assert.equal(modelOptions(latest, 'chat', saved.selected).options[0].id, id)
  assert.equal(modelOptions(latest, 'tools', saved.selected).options.length, 0)
  assert.equal(r.sent.length, 1); assert.equal(r.sent[0].max_tokens, 2048)
  assert.equal(r.sent[0].ag_route_revision, '9'.repeat(64)); noToolBytes(r.sent[0])
})
test('route policy personal chat-only refresh retires changed terms before SDK spend', async t => {
  const r = await personal(t)
  r.advance(at + 30_001); r.renew(p => { p.data[0].pricing.rates[0].amount = '99' })
  await assert.rejects(r.send()); assert.equal(r.sent.length, 0)
})
test('route policy personal chat-only cannot dispatch selected model through another group', async t => {
  const r = await personal(t)
  await assert.rejects(r.send({}, r.rows[0], r.h.group_id + 1)); assert.equal(r.sent.length, 0)
})
for (const [name, answer] of [
  ['modern', chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'count', arguments: '{}' } }] }, 'tool_calls') + done],
  ['legacy', chunk({ function_call: { name: 'count', arguments: '{}' } }, 'function_call') + done],
  ['tool role', chunk({ role: 'tool', content: 'private tool result' }, 'stop') + done],
  ['function role', chunk({ role: 'function', content: 'private tool result' }, 'stop') + done],
  ['finish only', chunk({}, 'tool_calls') + done]
] as const) test('route policy managed tools=no rejects upstream ' + name + ' tool output', async t => {
  const r = managed(t); r.reply(answer)
  const sink = await r.send()
  assert.equal(r.sent.length, 1)
  assert.doesNotMatch(sink.text, /tool_calls|function_call|call_1|private tool result/)
  assert.match(sink.text, /error/)
})
test('route policy managed tools=yes retains declared tool output', async t => {
  const r = managed(t, 'yes', 0, 'tools')
  r.reply(chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function',
    function: { name: 'count', arguments: '{}' } }] }, 'tool_calls') + done)
  const sink = await r.send(r.packet({ tools: definitions }))
  assert.equal(sink.status, 200); assert.equal(r.sent.length, 1)
  assert.match(sink.text, /tool_calls/); assert.match(sink.text, /\[DONE\]/)
})
for (const purpose of ['default', 'tools'] as const)
  test('route policy existing managed ' + purpose + ' workspace context still refuses tools=no', async t => {
    const r = managed(t, 'no', 0, purpose)
    assert.notEqual((await r.send()).status, 200); assert.equal(r.sent.length, 0)
  })
for (const [name, extra] of payloads)
  test('route policy managed explicit chat refuses ' + name + ' on tools=yes route', async t => {
    const r = managed(t, 'yes')
    assert.notEqual((await r.send(r.packet(extra))).status, 200)
    assert.equal(r.counts().attempts, 0)
  })
for (const purpose of ['default', 'chat'] as const)
  test('route policy managed untrusted chat opt-in is rejected by ' + purpose + ' context', async t => {
    const r = managed(t, 'no', 0, purpose)
    assert.notEqual((await r.send(r.packet({ purpose: 'chat', tool_free: true }))).status, 200)
    assert.equal(r.sent.length, 0)
  })
test('route policy managed handler rejects invalid main context', t => {
  const r = managed(t)
  assert.throws(() => r.route.handler(1234, 'q'.repeat(43), r.owner.signal, r.catalog.claim, 'invalid' as any))
  assert.equal(r.sent.length, 0)
})
test('route policy managed explicit chat refuses tool output on tools=yes route', async t => {
  const r = managed(t, 'yes')
  r.reply(chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function',
    function: { name: 'count', arguments: '{}' } }] }, 'tool_calls') + done)
  const sink = await r.send()
  assert.equal(r.sent.length, 1); noToolBytes(r.sent[0])
  assert.doesNotMatch(sink.text, /tool_calls|call_1/); assert.match(sink.text, /error/)
})
