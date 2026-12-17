// Synthetic source tests. Run only in a new approved 04-TEST-CONTROL slot.
// No sockets, installs, runtime loading, provider calls or real credentials.
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test, { type TestContext } from 'node:test'
import { catalogRows } from '../src/main/catalog.ts'
import { Connection, type Session } from '../src/main/client.ts'
import {
  acceptsImage, activeRoute, bindSubmission, catalogClaims, contradicts, parseSubmission,
  projectChat, readRoute, routeTerms
} from '../src/main/route-contract.ts'
import { proofMessage } from '../src/main/managed/proof/index.ts'
import { prepare, type ModelChoices } from '../src/main/managed/stream/models.ts'
import { projectEmployeeCatalog, sameCatalogue } from '../src/main/managed/catalogue.ts'
import { modelOptions } from '../src/model-options.ts'

const bytes = await readFile(new URL('./fixtures/route-wire.json', import.meta.url))
assert.equal(createHash('sha256').update(bytes).digest('hex'),
  'c3323b071247ab14362852eeb1718cf7acf6b06d946fe219e07565a9d1b64ca8')
const wire = JSON.parse(bytes.toString())
const at = Date.parse(wire.now)
const copy = (key = 'personal') => structuredClone(wire.positive[key])
const scope = (p: any) => ({ mode: p.ag_catalog.mode, group: p.ag_catalog.group_id })
const route = (p: any) => readRoute(p.data[0], scope(p), at, 0)!
const body = (id: string, output = 1024) => ({
  model: id, messages: [{ role: 'user', content: 'Synthetic request' }],
  stream: true, stream_options: { include_usage: true }, max_tokens: output
})
function clock(t: TestContext) {
  let now = at
  t.mock.method(Date, 'now', () => now)
  t.mock.method(performance, 'now', () => now - at)
  return (next: number) => { now = next }
}

test('route wire raw positives retain independent limits and exact image pairs', t => {
  clock(t)
  for (const key of Object.keys(wire.positive)) {
    const p = copy(key), r = route(p)
    assert.ok(r, key)
    assert.equal(r.id, p.data[0].id)
    assert.equal(r.mode, p.ag_catalog.mode)
    assert.equal(activeRoute(r), true)
    if (r.kind === 'chat') assert.deepEqual([r.context, r.input, r.output, r.shared],
      Object.values(p.data[0].ag_route_v1.limits))
  }
  const p = copy('image'), r = route(p)
  assert.ok(r.kind === 'image')
  for (const pair of r.options) assert.equal(acceptsImage(r, pair.size, pair.quality), true)
  assert.equal(acceptsImage(r, wire.requestControls.invalidImagePair.size,
    wire.requestControls.invalidImagePair.quality), false)
  assert.equal(acceptsImage(r, r.options[0].size), r.options.some(p => p.size === r.options[0].size && p.quality === 'auto'))
})

test('route wire all negative variants deny their affected selection', t => {
  clock(t)
  for (const variant of wire.negative) {
    const p = copy(variant.base)
    const path = variant.path.split('.')
    const key = path.pop()!
    const parent = path.reduce((obj: any, name: string) => obj[name], p)
    if (variant.remove) delete parent[key]
    else parent[key] = variant.value
    let count = 0
    try {
      const parsed = catalogRows(p, 0)
      count = parsed.chat.length + parsed.images.length
    } catch { /* A malformed outer scope denies the envelope. */ }
    assert.equal(count, 0, variant.id)
  }
})

test('route independent declaration can be valid yet incompatible with pinned reserve', t => {
  clock(t)
  const p = copy('independent'), r = route(p)
  assert.ok(r)
  assert.equal(projectChat(r), undefined)
  assert.throws(() => bindSubmission(r, scope(p), 'chat', body(r.id)))
})

test('route invalid sibling cannot remove an independent verified route', t => {
  clock(t)
  const p = copy(), broken = structuredClone(p.data[0])
  broken.id = 'gpt-6-luna'
  broken.ag_route_v1.model_id = broken.id
  broken.ag_route_v1.files = 'unknown'
  p.data.push(broken)
  const result = catalogRows(p, 0)
  assert.deepEqual(result.chat.map(m => m.id), [p.data[0].id])
  assert.equal(result.routes.size, 1)
})

test('route image dispatch materializes auto only for a certified exact pair', t => {
  clock(t)
  const p = copy('image'), r = route(p)
  assert.ok(r.kind === 'image')
  const b = { model: r.id, size: r.options[0].size, quality: r.options[0].quality,
    n: 1, response_format: 'b64_json', prompt: 'Synthetic' }
  assert.equal(bindSubmission(r, scope(p), 'image', b).quality, b.quality)
  const { quality, ...implicit } = b
  assert.throws(() => bindSubmission(r, scope(p), 'image', implicit))
  p.data[0].ag_route_v1.image.options = [{ size: b.size, quality: 'auto' }]
  const certified = route(p)
  assert.equal(bindSubmission(certified, scope(p), 'image', implicit).quality, 'auto')
})

test('route chat-only is selectable; tools and raw native files remain denied', t => {
  clock(t)
  const p = copy()
  p.data[0].supports_tools = false
  p.data[0].ag_route_v1.tools = 'no'
  const r = route(p), m = projectChat(r)!
  assert.ok(m)
  assert.equal(modelOptions([m], 'chat').options.length, 1)
  assert.equal(modelOptions([m], 'tools').options.length, 0)
  const b: any = body(r.id)
  // Extracted file contents use an ordinary text block. The original file
  // capability is irrelevant to text; no native file part is implemented.
  b.messages[0].content = [{ type: 'text', text: '{"name":"notes.txt","content":"data"}' }]
  assert.equal(bindSubmission(r, scope(p), 'chat', b).ag_route_revision, r.revision)
  assert.throws(() => bindSubmission(r, scope(p), 'chat', { ...b, tools: [] }))
  b.messages[0].content = [{ type: 'file', file: { file_id: 'synthetic' } }]
  assert.throws(() => bindSubmission(r, scope(p), 'chat', b))
})

test('route output and lower user cap are enforced at final desktop serialization', t => {
  clock(t)
  const p = copy(), r = route(p)
  assert.ok(r.kind === 'chat')
  assert.doesNotThrow(() => bindSubmission(r, scope(p), 'chat', body(r.id, r.output)))
  assert.throws(() => bindSubmission(r, scope(p), 'chat', body(r.id, r.output + 1)))
  assert.doesNotThrow(() => bindSubmission(r, scope(p), 'chat', body(r.id, 4096),
    { cap: 8192, efforts: ['low', 'medium', 'high'] }))
  assert.throws(() => bindSubmission(r, scope(p), 'chat', body(r.id, 4097),
    { cap: 8192, efforts: ['low', 'medium', 'high'] }))
  assert.throws(() => bindSubmission(r, scope(p), 'chat', body(r.id), { cap: r.context + 1 }))
  assert.throws(() => bindSubmission(r, scope(p), 'chat', { ...body(r.id), max_completion_tokens: 1 }))
  assert.throws(() => bindSubmission(r, scope(p), 'chat', { ...body(r.id), ag_route_revision: r.revision }))
  assert.throws(() => bindSubmission(r, { ...scope(p), group: 999 }, 'chat', body(r.id)))
})

test('route serialized tools/results and inline media keep separate capability gates', t => {
  clock(t)
  const p = copy(), r = route(p)
  const b: any = body(r.id)
  b.tools = [{ type: 'function', function: { name: 'count', parameters: { type: 'object' } } }]
  b.messages.push({ role: 'assistant', content: null,
    tool_calls: [{ id: 'call', type: 'function', function: { name: 'count', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call', content: '1' })
  assert.doesNotThrow(() => bindSubmission(r, scope(p), 'chat', b))
  b.messages[0].content = [{ type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } }]
  assert.doesNotThrow(() => bindSubmission(r, scope(p), 'chat', b))
  b.messages[0].content[0].image_url.url = 'https://remote.invalid/image.png'
  assert.throws(() => bindSubmission(r, scope(p), 'chat', b))
  b.messages[0].content = [{ type: 'text', text: 'x', file: { file_id: 'hidden' } }]
  assert.throws(() => bindSubmission(r, scope(p), 'chat', b))
})

test('route strict byte parser refuses duplicate keys and malformed UTF-8', () => {
  for (const b of [Buffer.from('{"model":"a","model":"b"}'), Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])])
    assert.throws(() => parseSubmission(b))
})

test('route managed prepared bytes bind the same revision in Ed25519 proof and dispatch', t => {
  clock(t)
  const p = copy('managed'), r = route(p)
  const choices: ModelChoices = {
    binding: { employeeId: p.ag_catalog.employee_id, deviceId: p.ag_catalog.device_id, groupId: p.ag_catalog.group_id, epoch: 1 },
    ceiling: '', chat: [{ id: r.id, efforts: ['low', 'medium', 'high'],
      effortSource: 'authenticated', limitedByGroupCeiling: false }], images: [], routes: new Map([[r.id, r]])
  }
  const input = Buffer.from(JSON.stringify(body(r.id)))
  const prepared = prepare('chat', input, choices)
  input.fill(0)
  assert.equal(JSON.parse(Buffer.from(prepared.body).toString()).ag_route_revision, r.revision)
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const nonce = Buffer.alloc(32, 1).toString('base64url')
  const message = proofMessage('POST', '/v1/chat/completions', nonce, prepared.body)
  const signature = sign(null, message, privateKey)
  assert.equal(verify(null, message, publicKey, signature), true)
  const altered = JSON.parse(Buffer.from(prepared.body).toString())
  altered.ag_route_revision = '0'.repeat(64)
  assert.equal(verify(null, proofMessage('POST', '/v1/chat/completions', nonce,
    Buffer.from(JSON.stringify(altered))), publicKey, signature), false)
  assert.equal(prepared.fresh(), true)
})

test('route unchanged minute renewal retains facts but conflicting evidence retires claims', t => {
  clock(t)
  const p = copy(), next = copy()
  next.ag_catalog.revision = '1'.repeat(64)
  next.data[0].ag_route_v1.revision = '2'.repeat(64)
  const a = route(p), b = route(next)
  assert.deepEqual(routeTerms(new Map([[a.id, a]])), routeTerms(new Map([[b.id, b]])))
  assert.equal(contradicts(catalogClaims(p), catalogClaims(next)), false)
  next.data[0].ag_route_v1.source_digest = '3'.repeat(64)
  assert.notEqual(route(next).facts, a.facts)
  next.data[0].ag_route_v1.revision = a.revision
  assert.equal(contradicts(catalogClaims(p), catalogClaims(next)), true)
})

test('route personal per-POST renewal crosses a minute without replay or lower-setting loss', async t => {
  const advance = clock(t)
  const first = copy()
  let listing = first, gets = 0
  const h = first.ag_catalog
  const session: Session = { owner: String(h.user_id), deviceId: h.device_id,
    account: { name: 'Synthetic', keyId: h.key_id, group: h.group_name, groupId: h.group_id,
      platform: h.group_platform, expires: at + 3_600_000 },
    access: 'agd1.' + 'a'.repeat(43) + '.' + 'b'.repeat(43), refresh: '', renewAt: at + 3_600_000 }
  const c = new Connection('https://synthetic.invalid', session, async () => {})
  t.after(() => c.stop())
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(url), 'https://synthetic.invalid/v1/models')
    assert.equal(init?.method, 'GET')
    gets++
    return Response.json(listing)
  })
  const [m] = await c.models()
  assert.ok(m)
  const run = c.catalogGuard(h.group_id, true, 'run')
  advance(at + 60_001)
  listing = copy()
  listing.ag_catalog.observed_at = new Date(Date.now()).toISOString()
  listing.ag_catalog.valid_until = new Date(Date.now() + 60_000).toISOString()
  listing.ag_catalog.revision = '8'.repeat(64)
  listing.data[0].ag_route_v1.revision = '9'.repeat(64)
  await c.ensureCatalog(h.group_id)
  assert.equal(run(), true)
  const bound = c.submission(h.group_id, 'chat', body(m.id, 4096), { ...m, cap: 8192 })
  assert.equal(bound.ag_route_revision, '9'.repeat(64))
  assert.equal(gets, 2) // Metadata renewal only. No chat POST has been sent.
  listing.data[0].pricing.rates[0].amount = '99'
  listing.ag_catalog.revision = '4'.repeat(64)
  listing.data[0].ag_route_v1.revision = '5'.repeat(64)
  await c.models(undefined, h.group_id, 'refresh')
  assert.equal(run(), false)
})

test('route failed renewal never revives an earlier run after a later successful refresh', async t => {
  const advance = clock(t)
  let listing = copy(), failed = false, posts = 0
  const h = listing.ag_catalog
  const c = new Connection('https://synthetic.invalid', {
    owner: String(h.user_id), deviceId: h.device_id,
    account: { name: 'Synthetic', keyId: h.key_id, group: h.group_name, groupId: h.group_id,
      platform: h.group_platform, expires: at + 3_600_000 },
    access: 'agd1.' + 'a'.repeat(43) + '.' + 'b'.repeat(43), refresh: '', renewAt: at + 3_600_000
  }, async () => {})
  t.after(() => c.stop())
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
    if (init?.method !== 'GET') posts++
    if (failed) throw Error('Synthetic offline')
    return Response.json(listing)
  })
  await c.models()
  const run = c.catalogGuard(h.group_id, true, 'run')
  advance(at + 60_001)
  failed = true
  await assert.rejects(c.ensureCatalog(h.group_id))
  failed = false
  listing = copy()
  listing.ag_catalog.observed_at = new Date(Date.now()).toISOString()
  listing.ag_catalog.valid_until = new Date(Date.now() + 60_000).toISOString()
  listing.ag_catalog.revision = '8'.repeat(64)
  listing.data[0].ag_route_v1.revision = '9'.repeat(64)
  await c.models(undefined, h.group_id, 'refresh')
  assert.equal(run(), false)
  assert.equal(posts, 0)
})

test('route concurrent personal admissions share one unchanged catalogue renewal', async t => {
  const advance = clock(t)
  let listing = copy(), reads = 0
  const h = listing.ag_catalog
  const c = new Connection('https://synthetic.invalid', {
    owner: String(h.user_id), deviceId: h.device_id,
    account: { name: 'Synthetic', keyId: h.key_id, group: h.group_name, groupId: h.group_id,
      platform: h.group_platform, expires: at + 3_600_000 },
    access: 'agd1.' + 'a'.repeat(43) + '.' + 'b'.repeat(43), refresh: '', renewAt: at + 3_600_000
  }, async () => {})
  t.after(() => c.stop())
  let release!: (reply: Response) => void
  let started!: () => void
  const waiting = new Promise<void>(resolve => { started = resolve })
  t.mock.method(globalThis, 'fetch', async () => {
    if (++reads === 1) return Response.json(listing)
    started()
    return new Promise<Response>(resolve => { release = resolve })
  })
  await c.models()
  advance(at + 60_001)
  listing = copy()
  listing.ag_catalog.observed_at = new Date(Date.now()).toISOString()
  listing.ag_catalog.valid_until = new Date(Date.now() + 60_000).toISOString()
  listing.ag_catalog.revision = '8'.repeat(64)
  listing.data[0].ag_route_v1.revision = '9'.repeat(64)
  const first = c.ensureCatalog(h.group_id)
  await waiting
  const second = c.ensureCatalog(h.group_id)
  release(Response.json(listing))
  await Promise.all([first, second])
  assert.equal(reads, 2)
})

test('route managed catalogue projection requires permissions and preserves renewal equality', t => {
  clock(t)
  const p = copy('managed'), h = p.ag_catalog
  const binding = { employeeId: h.employee_id, deviceId: h.device_id, groupId: h.group_id, epoch: 1 }
  const flat = { binding, groupId: h.group_id, chatModels: [p.data[0].id], imageModels: [],
    maxReasoningEffort: '' as const, observedAt: wire.now, observedAtMs: at }
  const a = projectEmployeeCatalog(p, flat, 0, 0)
  assert.equal(a.models.length, 1)
  p.ag_catalog.revision = '7'.repeat(64)
  p.data[0].ag_route_v1.revision = '6'.repeat(64)
  const b = projectEmployeeCatalog(p, flat, 0, 0)
  assert.equal(sameCatalogue(a, b), true)
  assert.equal(projectEmployeeCatalog(p, { ...flat, chatModels: [] }, 0, 0).models.length, 0)
  // Effective hidden charging terms are Web-private. Their public route
  // digest changes even when the displayed hidden price card stays identical.
  p.data[0].pricing = { status: 'hidden', currency: 'USD', rates: [] }
  const hidden = projectEmployeeCatalog(p, flat, 0, 0)
  p.data[0].ag_route_v1.route_digest = '4'.repeat(64)
  p.data[0].ag_route_v1.revision = '5'.repeat(64)
  const repriced = projectEmployeeCatalog(p, flat, 0, 0)
  assert.deepEqual(hidden.chatPrices, repriced.chatPrices)
  assert.equal(sameCatalogue(hidden, repriced), false)
})
