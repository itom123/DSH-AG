// Synthetic boundary regressions. Authenticated callers remain responsible for
// outer grants; these parser fixtures do not establish real account authority.
// NOT RUN. Requires a separate supervised assignment, no app or network.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { models, catalogRows } from '../src/main/catalog.ts'
import { bindSubmission, readRoute } from '../src/main/route-contract.ts'
import { offered, modelPolicy } from '../src/model-policy.ts'
import { modelOptions } from '../src/model-options.ts'
import { allowedEffort } from '../src/capabilities.ts'

const aliases = [
  'gpt-5.6-sol-xhigh',
  'gpt-5.6-terra-xhigh',
  'gpt-5.6-xhigh',
  'gpt-6-astra-max',
  'gpt-6-astra-ultra',
  'gpt-6-astra-xhigh',
  'gpt-6-max',
  'gpt-6-sol-xhigh',
  'gpt-6-ultra',
  'gpt-6-xhigh',
  'gpt-6.1-sol-xhigh'
]
const hidden = [
  'claude-haiku-4-5',
  'claude-haiku-4-5-20251001',
  'claude-haiku-4.5',
  'mythos',
  'claude-mythos-preview',
  'anthropic/claude-mythos-5-2',
  'codex-auto-review',
  'gpt-reserve',
  ...aliases
]
const visible = [
  'claude-haiku-5-5',
  'claude-opus-4-5',
  'claude-sonnet-4-5-20250929',
  'gpt-6.1-sol',
  'gpt-6.3-astra',
  'kimi-k3.1-pro-highspeed',
  'deepseek-flash',
  'custom-max',
  'custom-ultra',
  'gpt-6-luna-ultra',
  'gpt-6.3-astra-ultra',
  'gpt-6-other-max',
  'auto',
  'gpt-6-astra-healthcare',
  'mythoslab-research-other'
]

const fixtureBytes = await readFile(new URL('./fixtures/route-wire.json', import.meta.url))
assert.equal(createHash('sha256').update(fixtureBytes).digest('hex'),
  'c3323b071247ab14362852eeb1718cf7acf6b06d946fe219e07565a9d1b64ca8')
const wire = JSON.parse(fixtureBytes.toString('utf8'))
const at = Date.parse(wire.now)
function clock(t: TestContext) {
  t.mock.method(Date, 'now', () => at)
  t.mock.method(performance, 'now', () => 0)
}
const copy = () => structuredClone(wire.positive.personal)
const scope = (p: any) => ({ mode: p.ag_catalog.mode, group: p.ag_catalog.group_id })
const body = (id: string) => ({ model: id, messages: [{ role: 'user', content: 'Synthetic' }],
  stream: true, max_tokens: 1024 })

// Separate registrations deliberately expose every assertion hidden behind the
// recovered fixture's first deepEqual, even if the original still fails.
test('route filter recovered raw pool assertion runs independently', () => {
  const pool = models({ data: [
    ...[...hidden, ...visible].map(id => ({ id })),
    { id: 'private', supports_tools: false },
    { id: 'non-stream', supports_streaming: false }, { id: 'gpt-image-2' }
  ] })
  assert.deepEqual(pool.map(m => m.id), [...hidden, ...visible])
})

test('route filter recovered absent base assertion runs independently', () => {
  const pool = models({ data: [...hidden, ...visible].map(id => ({ id })) })
  assert.ok(!pool.some(m => m.id === 'gpt-6'))
})

test('route filter recovered alias effort assertions run independently', () => {
  for (const id of aliases) {
    const alias = modelPolicy(id).alias!
    assert.equal(alias.base + '-' + alias.level, id)
    const [base] = models({ data: [{ id: alias.base }] })
    assert.equal(allowedEffort(base, alias.level), alias.level !== 'ultra')
  }
})

test('route filter recovered namespaced alias assertion runs independently', () => {
  assert.equal(modelPolicy('tenant/gpt-6.1-sol-xhigh').hidden, true)
})

test('route filter recovered limited effort assertion runs independently', () => {
  const [limited] = models({ data: [{ id: 'gpt-6.1-sol', supported_reasoning_levels: ['low'] }] })
  assert.equal(allowedEffort(limited, 'xhigh'), false)
})

test('route filter legacy denial applies to arbitrary and supported IDs without granting route proof', () => {
  for (const id of ['private', 'custom-max', 'gpt-6.3-astra', 'gpt-6.1-sol']) {
    assert.deepEqual(offered(models({ data: [{ id, supports_tools: false }] })), [])
    const [legacy] = models({ data: [{ id }] })
    assert.equal(legacy.id, id)
    assert.equal(legacy.route, undefined)
  }
})

test('route filter verified tools=no permits chat and denies tool and Graph use', t => {
  clock(t)
  const p = copy(), row = p.data[0]
  row.supports_tools = false
  row.ag_route_v1.tools = 'no'
  const result = catalogRows(p, 0)
  assert.deepEqual(result.chat.map(m => m.id), [row.id])
  assert.equal(result.chat[0].route?.tools, false)
  assert.deepEqual(modelOptions(result.chat, 'chat').options.map(m => m.id), [row.id])
  for (const purpose of ['tools', 'graph'] as const)
    assert.deepEqual(modelOptions(result.chat, purpose).options, [])
  const route = result.routes.get(row.id)!
  assert.equal(bindSubmission(route, scope(p), 'chat', body(row.id)).ag_route_revision, route.revision)
  for (const extra of [
    { tools: [] }, { tool_choice: 'none' }, { parallel_tool_calls: false },
    { messages: [{ role: 'tool', tool_call_id: 'x', content: 'Synthetic' }] },
    { messages: [{ role: 'assistant', content: null,
      tool_calls: [{ id: 'x', type: 'function', function: { name: 'count', arguments: '{}' } }] }] }
  ]) assert.throws(() => bindSubmission(route, scope(p), 'chat', { ...body(row.id), ...extra }))
})

test('route filter unknown missing contradictory and wrong-scope evidence cannot become chat-only', t => {
  clock(t)
  const changes: ((row: any) => void)[] = [
    r => { r.ag_route_v1.tools = 'unknown' },
    r => { delete r.ag_route_v1.tools },
    r => { delete r.ag_route_v1 },
    r => { r.ag_route_v1.tools = 'no' },
    r => { r.ag_route_v1.group_id++ },
    r => { r.ag_route_v1.mode = 'managed' },
    r => { r.ag_route_v1.model_id = 'different' },
    r => { r.ag_route_v1.valid_until = wire.now },
    r => { r.ag_route_v1.streaming = 'no'; r.supports_streaming = false },
    r => { r.ag_route_v1.files = 'unknown' }
  ]
  for (const change of changes) {
    const p = copy(), row = p.data[0]
    change(row)
    const parsed = catalogRows(p, 0)
    assert.deepEqual(parsed.chat, [])
    assert.equal(parsed.routes.size, 0)
    assert.throws(() => bindSubmission(parsed.routes.get(row.id), scope(p), 'chat', body(row.id)))
  }
  const p = copy(), r = readRoute(p.data[0], scope(p), at, 0)!
  assert.ok(r)
  assert.throws(() => bindSubmission(r, { ...scope(p), group: 999 }, 'chat', body(r.id)))
  assert.throws(() => bindSubmission(r, { ...scope(p), mode: 'managed' }, 'chat', body(r.id)))
  assert.throws(() => bindSubmission(r, scope(p), 'chat', body('different')))
})
