// Supplied for the verification operator; not executed by the patch author.
// The two named stock SDK cases require a separate worker-enabled operation.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { join, resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Connection, allowedWallets, type Session } from '../src/main/client.ts'
import { runWorkflow } from '../src/main/workflow.ts'
import { runGraph } from '../src/main/commands.ts'
import { execute, forwardSdkRequest, type Options } from '../src/main/engine.ts'
import { savedModels, type SavedModels } from '../src/main/model-memory.ts'
import { sdkModel, sdkTuning } from '../src/main/sdk-model.ts'
import { routeModel } from '../src/main/catalog.ts'
import { Problem, type WorkflowTrace } from '../src/shared.ts'
import { scratch } from './fixture.ts'

const { compaction, modelLimits, providerModels } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)

const wire = JSON.parse(await readFile(new URL('./fixtures/route-wire.json', import.meta.url), 'utf8'))
const at = Date.parse(wire.now)
const primary = wire.positive.personal.ag_catalog.group_id as number
const secondary = primary + 1
const id = wire.positive.personal.data[0].id as string
const siblingId = 'gpt-6.1-sol'
// An additional synthetic affirmative case, never a replacement for siblingId.
const capableSiblingId = wire.positive.managed.data[0].id as string
const declaredOutput = wire.positive.personal.data[0].ag_route_v1.limits.output as number
type Mode = 'workflow' | 'graph'
type Variant = 'lower' | 'absent' | 'refresh' | 'changed' | 'oversize' | 'missing-output' | 'groups' | 'sibling' | 'secondary-oversize' | 'stock' | 'sibling-capable' | 'sibling-denied'

async function exercise(t: TestContext, mode: Mode, variant: Variant) {
  let now = at
  const mixed = variant === 'sibling' || variant === 'sibling-capable' || variant === 'sibling-denied'
  const otherId = variant === 'sibling-capable' ? capableSiblingId : siblingId
  t.mock.method(Date, 'now', () => now)
  t.mock.method(performance, 'now', () => now - at)
  const catalog = (group: number) => {
    const p = structuredClone(wire.positive.personal)
    p.ag_catalog.group_id = group
    p.ag_catalog.key_id += group - primary
    p.data[0].ag_route_v1.group_id = group
    if (mixed) {
      const sibling = structuredClone(p.data[0])
      sibling.id = otherId
      sibling.ag_route_v1.model_id = otherId
      if (variant === 'sibling-denied') {
        // Explicit route denial is distinct from the current adapter table.
        sibling.supports_tools = false
        sibling.ag_route_v1.tools = 'no'
      }
      p.data.push(sibling)
    }
    return p
  }
  const listings = new Map([[primary, catalog(primary)], [secondary, catalog(secondary)]])
  const h = listings.get(primary)!.ag_catalog
  const a = 'agd1.' + 'a'.repeat(43) + '.' + 'b'.repeat(43)
  const b = 'agd1.' + 'a'.repeat(43) + '.' + 'c'.repeat(43)
  const session: Session = {
    owner: String(h.user_id), deviceId: h.device_id,
    account: { name: 'Synthetic', keyId: h.key_id, group: h.group_name, groupId: primary,
      platform: h.group_platform, expires: at + 3_600_000 },
    access: a, refresh: '', renewAt: at + 3_600_000,
    wallets: [{ groupId: secondary, group: h.group_name, platform: h.group_platform,
      keyId: h.key_id + 1, access: b }]
  }
  const c = new Connection('https://synthetic.invalid', session, async () => {})
  t.after(() => c.stop())
  const posts: { group: number; payload: Record<string, any>; bytes: string }[] = []
  const traffic: { kind: 'GET' | 'POST'; group: number }[] = []
  let checked = 0
  const get = (group: number) => ({ kind: 'GET' as const, group })
  const post = (group: number) => ({ kind: 'POST' as const, group })
  function boundary(expected: typeof traffic, reason: string) {
    assert.deepEqual(traffic.slice(checked), expected, reason)
    checked = traffic.length
  }
  t.mock.method(globalThis, 'fetch', async (url: string | URL | Request, init?: RequestInit) => {
    const token = new Headers(init?.headers).get('Authorization')
    const group = token === 'Bearer ' + a ? primary : token === 'Bearer ' + b ? secondary : 0
    assert.ok(group, 'authenticated group retained')
    if (init?.method === 'GET') {
      assert.equal(String(url), c.origin + '/v1/models')
      traffic.push(get(group))
      return Response.json(listings.get(group))
    }
    assert.equal(String(url), c.origin + '/v1/chat/completions')
    assert.equal(init?.method, 'POST')
    const bytes = String(init?.body)
    traffic.push(post(group))
    posts.push({ group, payload: JSON.parse(bytes), bytes })
    const frame = (delta: object, finish_reason: string | null) =>
      'data: ' + JSON.stringify({ id: 'chatcmpl-saved', created: 100000, model: JSON.parse(bytes).model,
        object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'
    return new Response(frame({ role: 'assistant', content: 'Synthetic answer' }, null) + frame({}, 'stop') +
      'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
  })

  // The persisted-format parser and snapshot function are exactly those used
  // by Workbench. Stale display/capability fields must not reach the new row.
  const stored = new Map<number, SavedModels>()
  for (const group of [primary, secondary]) {
    const cap = group === primary ? 8192 : 16384
    stored.set(group, savedModels(JSON.parse(JSON.stringify({
      models: [{ id, context: 1, maxOutput: 1, route: { tools: false } }], images: [],
      preferences: variant === 'absent' ? [] : [{ id, cap, childEffort: 'low',
        route: { tools: false }, maxOutput: 1 }]
    })))!)
  }
  const tuning = sdkTuning(allowedWallets(session).map(w => w.groupId), group => stored.get(group))
  assert.ok(Object.values(tuning).every(p => Object.keys(p).every(k => ['cap', 'childEffort'].includes(k))))
  const verified = await c.models(undefined, primary)
  boundary([get(primary)], 'initial authenticated quote')
  const original = verified.find(row => row.id === id)!
  assert.ok(original)
  const sibling = mixed ? verified.find(row => row.id === otherId) : undefined
  if (mixed) {
    assert.ok(sibling?.route, 'the exact sibling has a verified synthetic chat route')
    if (variant === 'sibling-capable') assert.equal(sibling.route.tools, true, 'affirmative Graph fixture')
    if (variant === 'sibling-denied') assert.equal(sibling.route.tools, false, 'explicit route denial')
  }
  const options: Options = {
    connection: c, wallet: primary, model: original, tuning,
    runtime: { node: 'unused', worker: 'unused', scratch: 'unused' },
    blocks: [{ type: 'text', text: 'Synthetic task' }],
    signal: new AbortController().signal, phase: () => {}, delta: () => {}
  }
  if (variant === 'stock') {
    const root = resolve(import.meta.dirname, '..')
    options.runtime = {
      scratch: await scratch(t),
      node: process.env.AG_TEST_NODE || join(root, 'node_modules', 'node-win-x64', 'bin', 'node.exe'),
      worker: process.env.AG_TEST_WORKER || join(root, 'runtime', 'worker.mjs')
    }
  }
  if (mode === 'workflow') options.currentCatalog = c.catalogGuard(primary, true, 'run')
  const flow: WorkflowTrace = {
    profile: mode === 'graph' ? 'graph' : 'review',
    stages: [primary, variant === 'groups' ? secondary : primary].map((group, i) => ({
      id: 'N' + i, from: i ? ['N0'] : [], label: 'Stage ' + i, instruction: 'Synthetic step',
      wallet: group, model: mixed && i ? otherId : id, state: 'waiting', steps: 0
    }))
  }
  const launches: number[] = []
  async function send(o: Options, max: number | undefined, summary = false) {
    const request = new IncomingMessage(new Socket()) // never connected or listened
    const response = new ServerResponse(request)
    t.mock.method(response, 'write', () => true)
    t.mock.method(response, 'end', () => response)
    request.push(Buffer.from(JSON.stringify({
      model: o.model.id, stream: true,
      messages: [{ role: 'user', content: (summary ? 'Synthetic compaction summary' : 'Synthetic request') +
        ' synthetic-private-home ' + JSON.stringify('synthetic-private-home') }],
      ...(max === undefined ? {} : { max_tokens: max })
    })))
    request.push(null)
    try {
      // Even a lost/stale Options.model is not trusted for final capabilities
      // or tuning after renewal. The pinned ID and saved snapshot are enough.
      const stale = { ...o, model: { ...o.model, cap: undefined, context: 1, maxOutput: 1, route: undefined } }
      await forwardSdkRequest(request, response, stale, 'synthetic-private-home', o.signal, summary ? 2 : 1)
    } finally {
      request.destroy()
    }
  }
  const runner = async (o: Options) => {
    // Actual AG worker provider and compaction configuration functions; the
    // stock SDK itself is deliberately not started by this source test.
    const first = launches.length === 0
    boundary(mode === 'graph' && first
      ? [...(variant === 'groups' ? [get(primary), get(secondary)] : [get(primary)]), get(o.wallet!)]
      : [get(o.wallet!)], 'fresh preflight and stage-boundary reads in authenticated scopes')
    const raw = listings.get(o.wallet!)!.data.find((row: any) => row.id === o.model.id)!
    assert.ok(raw, 'stage retains its exact model ID in this synthetic scoped fixture')
    const r = raw.ag_route_v1
    // Independent explicit fixture declarations. In particular tools=yes on
    // the original Sol sibling is an affirmative integration expectation;
    // the retained source's inherited suppression remains a regression until aligned.
    const expectedRow = { context: r.limits.context, maxOutput: r.limits.output,
      route: { input: r.limits.input, shared: r.limits.shared, tools: r.tools === 'yes',
        files: r.files === 'yes', reasoning: r.reasoning.mode, until: Date.parse(r.valid_until) } }
    const model = routeModel(o.model)
    const budget = modelLimits(model)
    const provider = providerModels([model])
    assert.equal(provider.models[0].contextWindow, variant === 'absent' || (mixed && o.model.id === otherId) ? expectedRow.context :
      o.wallet === secondary ? 16384 : 8192)
    assert.equal(o.model.context, expectedRow.context, 'configured service context is retained')
    assert.equal(o.model.maxOutput, expectedRow.maxOutput)
    assert.deepEqual(o.model.route, expectedRow.route, 'saved route data is ignored; compare the exact ID')
    launches.push(budget.maxTokens)
    if (variant === 'refresh' || variant === 'changed') {
      now += 60_001
      const next = catalog(o.wallet!)
      next.ag_catalog.observed_at = new Date(now).toISOString()
      next.ag_catalog.valid_until = new Date(now + 60_000).toISOString()
      next.ag_catalog.revision = '8'.repeat(64)
      next.data[0].ag_route_v1.revision = '9'.repeat(64)
      if (variant === 'changed') {
        next.data[0].pricing.rates[0].amount = '99'
        next.data[0].ag_route_v1.route_digest = '7'.repeat(64)
      }
      listings.set(o.wallet!, next)
    }
    const max = variant === 'missing-output' ? undefined : budget.maxTokens + Number(variant === 'oversize')
    await send(o, max)
    boundary([...(variant === 'refresh' ? [get(o.wallet!)] : []), get(o.wallet!), post(o.wallet!)],
      'ordinary POST follows expiry renewal when needed and its own final quote read')
    // Summaries/secondary requests use the same selected provider and final
    // gate. They cannot lose the lower setting by choosing a different path.
    await send(o, compaction(budget.maxTokens, model).config.maxTokens + Number(variant === 'secondary-oversize'), true)
    boundary([get(o.wallet!), post(o.wallet!)], 'summary has its own final quote read and one POST')
    o.phase('responding', 2)
    return { answer: 'Synthetic answer', drafts: [] }
  }
  const run = () => mode === 'workflow'
    ? runWorkflow(options, flow, options.blocks, async () => {}, variant === 'stock' ? undefined : runner)
    : runGraph(options, flow, options.blocks, async () => {}, variant === 'stock' ? undefined : stage => {
        if ('employeeRoute' in stage.connection) throw Error('unexpected managed native route')
        return runner({ ...stage, connection: stage.connection })
      })
  if (mode === 'workflow' && variant === 'sibling-denied') {
    // Exercise the actual default stage gate. Invalid scratch prevents a worker
    // launch even if a future regression passes that gate unexpectedly.
    await assert.rejects(execute({ ...options, model: sibling!,
      stage: { brief: 'Synthetic denied stage', final: true, limit: 1 } }),
      e => e instanceof Problem && e.code === 'modelUnavailable')
    boundary([get(primary)], 'default execute rechecks the explicit denial before any worker')
    assert.equal(posts.length, 0)
  }
  // An independently declared tools=no must be denied. The original
  // tools=yes Sol case still expects full success and remains an integration
  // regression against the retained source until the separate route-policy fix lands.
  if (mode === 'graph' && variant === 'sibling-denied') {
    await assert.rejects(run(), e => e instanceof Problem && e.code === 'model')
    boundary([get(primary)], 'Graph rejects an ineligible later sibling in preflight')
    assert.equal(launches.length, 0)
    assert.equal(posts.length, 0, 'no partial spend, fallback, model substitution or replay')
    assert.equal(flow.stages[0].state, 'waiting')
    return
  }
  if (['changed', 'oversize', 'missing-output', 'secondary-oversize'].includes(variant)) {
    await assert.rejects(run(), e => e instanceof Problem &&
      e.code === (variant === 'changed' ? 'catalogChanged' : 'modelUnavailable'))
    boundary([get(primary)], 'rejected request checks its quote but sends no new POST')
    assert.equal(posts.length, variant === 'secondary-oversize' ? 1 : 0, 'rejected request is never forwarded or replayed')
    return
  }
  await run()
  if (variant === 'stock') {
    assert.equal(posts.length, 2, 'actual stock SDK makes one request per stage')
    assert.ok(posts.every(p => p.payload.max_tokens === 4096 && p.group === primary &&
      p.payload.model === id && p.payload.ag_route_revision === 'a'.repeat(64)))
    assert.ok(flow.stages.every(row => row.state === 'done'))
    boundary([
      ...(mode === 'graph' ? [get(primary)] : []),
      get(primary), get(primary), get(primary), post(primary),
      get(primary), get(primary), get(primary), post(primary)
    ], 'stock stage, execute and final forward reads; one POST per stage')
    return
  }
  assert.equal(posts.length, 4, 'one ordinary plus one summary per stage, no replay')
  assert.equal(flow.stages.every(row => row.state === 'done'), true)
  for (const [i, p] of posts.entries()) {
    const expected = variant === 'absent' || (mixed && p.payload.model === otherId) ? declaredOutput : p.group === secondary ? 12288 : 4096
    assert.equal(p.payload.max_tokens, i % 2 ? Math.min(65536, expected) : expected)
    assert.equal(p.payload.ag_route_revision, variant === 'refresh' ? '9'.repeat(64) : 'a'.repeat(64))
    assert.equal(p.payload.model, mixed && i >= 2 ? otherId : id)
    assert.ok(!p.bytes.includes('synthetic-private-home'))
    assert.ok(p.bytes.includes('[local session]'), 'masking exercised by actual ordinary and summary text')
    assert.ok(!p.bytes.includes(a) && !p.bytes.includes(b), 'bearers never enter model payloads')
    assert.equal(p.payload.pricing, undefined)
    assert.equal(p.payload.route, undefined)
    assert.equal(p.payload.priceText, undefined)
  }
  assert.deepEqual(launches, variant === 'absent' ? [65536, 65536] :
    variant === 'groups' ? [4096, 12288] : mixed ? [4096, declaredOutput] : [4096, 4096])
  assert.equal(checked, traffic.length, 'every read and POST belongs to a checked causal boundary')
}

test('SDK workflow saved lower limit reaches ordinary and summary payloads', t => exercise(t, 'workflow', 'lower'))
test('SDK Graph saved lower limit reaches ordinary and summary payloads', t => exercise(t, 'graph', 'lower'))
test('SDK workflow same-route renewal retains saved limit and captures current revision', t => exercise(t, 'workflow', 'refresh'))
test('SDK Graph same-route renewal retains saved limit and captures current revision', t => exercise(t, 'graph', 'refresh'))
test('SDK workflow absent saved limit retains full route allowance', t => exercise(t, 'workflow', 'absent'))
test('SDK Graph absent saved limit retains full route allowance', t => exercise(t, 'graph', 'absent'))
test('SDK workflow changed terms retire the run before dispatch', t => exercise(t, 'workflow', 'changed'))
test('SDK Graph changed terms retire the run before dispatch', t => exercise(t, 'graph', 'changed'))
test('SDK workflow rejects a payload above the saved allowance', t => exercise(t, 'workflow', 'oversize'))
test('SDK Graph rejects a payload above the saved allowance', t => exercise(t, 'graph', 'oversize'))
test('SDK workflow rejects an absent wire output limit', t => exercise(t, 'workflow', 'missing-output'))
test('SDK Graph rejects an absent wire output limit', t => exercise(t, 'graph', 'missing-output'))
test('SDK workflow rejects an oversized secondary payload without replaying the first request', t => exercise(t, 'workflow', 'secondary-oversize'))
test('SDK Graph rejects an oversized secondary payload without replaying the first request', t => exercise(t, 'graph', 'secondary-oversize'))
test('SDK Graph same-ID groups retain distinct saved limits and authenticated scopes', t => exercise(t, 'graph', 'groups'))
test('SDK workflow mixed models retain the untuned sibling allowance', t => exercise(t, 'workflow', 'sibling'))
test('SDK Graph mixed models retain the untuned sibling allowance', t => exercise(t, 'graph', 'sibling'))
test('stock SDK workflow carries saved settings through execute and worker to captured payload', t => exercise(t, 'workflow', 'stock'))
test('stock SDK Graph carries saved settings through execute and worker to captured payload', t => exercise(t, 'graph', 'stock'))

test('SDK workflow additional capable sibling retains untuned allowance', t => exercise(t, 'workflow', 'sibling-capable'))
test('SDK Graph additional capable sibling retains untuned allowance', t => exercise(t, 'graph', 'sibling-capable'))
test('SDK workflow exact sibling tools=no denies default stage and bounds tool-free serialization', t => exercise(t, 'workflow', 'sibling-denied'))
test('SDK Graph exact sibling with explicit tools=no denies before all spend', t => exercise(t, 'graph', 'sibling-denied'))

test('SDK tuning narrows only its exact group and model and snapshots scalar preferences', () => {
  const saved = savedModels({ models: [], images: [], preferences: [{ id, cap: 8192, childEffort: 'low' }] })!
  const tuning = sdkTuning([primary], () => saved)
  saved.preferences[0].cap = 16384
  const rows = [{ id, images: false, context: 262144, maxOutput: 65536 },
    { id: 'sibling', images: false, context: 262144, maxOutput: 65536 }]
  assert.equal(sdkModel(rows, primary, id, tuning).cap, 8192)
  assert.equal(sdkModel(rows, secondary, id, tuning).cap, undefined)
  assert.equal(sdkModel(rows, primary, 'sibling', tuning).cap, undefined)
  assert.equal(rows[0].context, 262144)
  assert.equal(Object.hasOwn(rows[0], 'cap'), false)
})
