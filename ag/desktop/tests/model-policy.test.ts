// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { models } from '../src/main/client.ts'
import { modelPolicy, offered } from '../src/model-policy.ts'
import { sessionRoute, suggested } from '../src/native/session-route.ts'
import { diagramRoutes } from '../src/graph-models.ts'
import { newCommand } from '../src/commands.ts'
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

test('filter authenticated text/tool routes once without inventing a base or rejecting arbitrary suffixes', () => {
  const pool = models({
    data: [
      ...[...hidden, ...visible].map(id => ({ id })),
      { id: 'private', supports_tools: false },
      { id: 'non-stream', supports_streaming: false },
      { id: 'gpt-image-2' }
    ]
  })
  assert.deepEqual(
    offered(pool).map(m => m.id),
    visible
  )
  assert.deepEqual(
    pool.map(m => m.id),
    [...hidden, ...visible]
  )
  assert.ok(!pool.some(m => m.id === 'gpt-6'))
  for (const id of aliases) {
    const alias = modelPolicy(id).alias!
    assert.equal(alias.base + '-' + alias.level, id)
    const [base] = models({ data: [{ id: alias.base }] })
    assert.equal(allowedEffort(base, alias.level), alias.level !== 'ultra')
  }
  assert.equal(modelPolicy('tenant/gpt-6.1-sol-xhigh').hidden, true)
  const [limited] = models({ data: [{ id: 'gpt-6.1-sol', supported_reasoning_levels: ['low'] }] })
  assert.equal(allowedEffort(limited, 'xhigh'), false)
})

test('historical preferences resolve separately, and an absent group or alias requires consent', () => {
  const pool = models({ data: [...hidden, ...visible].map(id => ({ id })) })
  const groups = [{ group: 'Synthetic', groupId: 12, linked: true, platform: 'composite' }]
  const p = {
    catalogs: { 12: pool },
    groups,
    defaultGroup: 12,
    selected: 12,
    model: 'gpt-6-max',
    preferred: { 12: 'gpt-6-xhigh' }
  }
  for (const model of hidden) {
    const current = { model, provider: 'ag-12' }
    assert.equal(sessionRoute(p, current)?.model, model)
    assert.equal(sessionRoute(p, current)?.issue, undefined)
    assert.equal(suggested(p, 12, model), visible[0])
    assert.equal(sessionRoute({ ...p, catalogs: { 12: offered(pool) } }, current)?.issue, 'model')
    assert.equal(sessionRoute(p, { ...current, provider: 'ag-11' })?.issue, 'group')
  }
  assert.equal(suggested({ ...p, catalogs: { 12: pool.filter(m => modelPolicy(m.id).hidden) } }, 12), '')
  const nodes = pool.map((m, i) => newCommand(12, m.id, i))
  assert.deepEqual(
    diagramRoutes({ nodes, links: [] }, groups, p.catalogs).map(m => m.model),
    ['claude-haiku-5-5', 'gpt-6.3-astra', 'deepseek-flash']
  )
})

test("native sections preserve opaque route pairs, unknown choices, groups and keyboard order", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-policy.test.ts:110 | Removed modelSections, bundled installed config source, detached compaction recovery, or private pi-ai helper. Needs public full picker/adapter/compaction exports.")
})

test("native pressure copy follows installed DSH per-step thresholds and message retention", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-policy.test.ts:138 | Removed modelSections, bundled installed config source, detached compaction recovery, or private pi-ai helper. Needs public full picker/adapter/compaction exports.")
})

test("the pinned automatic overflow handler needs a durable replacement and an active request", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-policy.test.ts:173 | Removed modelSections, bundled installed config source, detached compaction recovery, or private pi-ai helper. Needs public full picker/adapter/compaction exports.")
})

test("the model default follows its declared output, and pi-ai tightens every call to the available room", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-policy.test.ts:214 | Removed modelSections, bundled installed config source, detached compaction recovery, or private pi-ai helper. Needs public full picker/adapter/compaction exports.")
})
