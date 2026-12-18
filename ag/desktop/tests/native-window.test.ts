// In-process only. The shelves, event history, token measurements and stream
// are synthetic. Use installed module exports without rewriting any of them.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { contextBudget } from '../src/capabilities.ts'
import { routeIpc } from './fixtures/route-ipc.ts'

const load = (name: string) => import(name)
const { Context } = await load('@deepseek-ai/cordis')
const { default: llm } = await load('@deepseek-ai/dsh-llm')
const adapter = await load('@deepseek-ai/dsh-llm-pi-ai')
const { BasicCompactionEngine } = await load('@deepseek-ai/dsh-compaction-basic')
const { buildBaseOptions } = await load('../node_modules/@earendil-works/pi-ai/dist/api/simple-options.js')
const { modelLimits, providerModels, compaction, summaryConfig, withSummaryDefaults } =
  await load('../runtime/presets.mjs')
const { gateway } = await load('../runtime/ag-ui/gateway.mjs')
const model = 'claude-haiku-5-5'
const target = { provider: 'ag-2', model }
const previous = { provider: 'ag-1', model }
const group = (provider: string, maxOutput: number, cap?: number) => ({
  provider,
  name: provider,
  revision: 'a'.repeat(64),
  models: [{ id: model, images: false, context: 1_000_000, maxOutput, cap }]
})
const policy = (maxTokens = 4096) => ({
  ...compaction(maxTokens).config,
  auto: true,
  modelPolicies: [],
  retainRatio: 0.16,
  summarizationProvider: '',
  summarizationModel: '',
  maxOverflowRetries: 1,
  compactionRetries: 1
})

test('the installed adapter fits each step without reserving an empty small window for output', async t => {
  const ctx = new Context()
  t.after(() => ctx.dispose?.())
  const rows = [
    { id: 'short', context: 131072, maxOutput: 512 },
    { id: 'unknown', context: 131072, maxOutput: undefined },
    { id: 'long', context: 1_000_000, maxOutput: 131072 },
    { id: 'half', context: 131072, maxOutput: 65536 },
    { id: 'local', context: 1_000_000, cap: 65536, maxOutput: 131072 },
    { id: 'tiny', context: 32768, maxOutput: 131072 }
  ]
  const profile = providerModels(rows)
  assert.equal(profile.defaultMaxTokens, undefined)
  assert.deepEqual(
    profile.models.map((m: any) => m.maxTokens),
    [512, undefined, 131072, 65536, undefined, undefined]
  )
  await ctx.plugin(llm)
  await ctx.plugin(adapter, {
    providers: {
      'ag-1': { ...profile, api: 'openai-completions', baseURL: 'http://127.0.0.1:9/ag-1/v1' }
    }
  })
  for (const row of rows) {
    const config = { provider: previous.provider, model: row.id }
    const entry = profile.models.find((m: any) => m.id === row.id)
    const ui = contextBudget({ ...row, images: false })
    const info = await ctx.llm.resolveModelInfo(config.provider, config.model)
    assert.equal(info.context.contextWindow, ui.window)
    assert.equal(info.defaultMaxTokens, entry.maxTokens)
    assert.equal(
      ui.compact,
      Math.floor(Math.min(ui.window * policy().thresholdRatio, ui.window - (entry.maxTokens ?? 0)))
    )
    for (const explicit of [undefined, 128, 1]) {
      for (const input of [100, 5000, 25000]) {
        const prepared = await ctx.llm.prepareCall({ ...config, maxTokens: explicit })
        assert.equal(prepared.config.maxTokens, explicit ?? entry.maxTokens)
        assert.equal(
          prepared.adapterDefaults.maxTokens,
          explicit === undefined && entry.maxTokens ? true : undefined
        )
        // No socket or API call. These are the two limits consumed by
        // the stock pi-ai simple path, not an observed upstream charge.
        const fitted = buildBaseOptions(
          { ...entry, maxTokens: entry.maxTokens ?? profile.defaultMaxTokens ?? 128000 },
          {
            messages: [{ role: 'user', content: 'a'.repeat(input * 3.5), timestamp: 0 }]
          },
          prepared.config,
          'fixture'
        ).maxTokens
        assert.equal(fitted, Math.min(explicit ?? ui.output, ui.window - input - 4096))
        assert.ok(fitted <= (row.maxOutput ?? 128000))
      }
    }
  }
  const stop = AbortSignal.abort()
  await assert.rejects(ctx.llm.prepareCall(previous, stop), { name: 'AbortError' })
})

test('native switch pressure counts the destination and preserves explicit limits with no safe summary range', async () => {
  const proto = BasicCompactionEngine.prototype
  const session = { seq: 0, surface: { nodes: [] } }
  const signal = new AbortController().signal
  // An empty selectable range must not mask either invalid budgets or
  // a pressure trigger caused solely by the fixed system prompt.
  const check = (
    contextWindow: number,
    reserve: number | undefined,
    tokens: number,
    headroomTokens: number,
    explicit?: number
  ) =>
    proto.compactPressure.call(
      {
        ctx: {
          get: () => undefined,
          tokenMeter: { measure: () => ({ nodes: [], totalTokens: tokens }) },
          llm: {
            resolveModelInfo: (provider: string, id: string) => {
              assert.deepEqual({ provider, model: id }, target)
              return { context: { contextWindow }, defaultMaxTokens: reserve }
            }
          }
        },
        config: { ...policy(), thresholdRatio: 0.8, headroomTokens }
      },
      { session },
      { config: { ...target, maxTokens: explicit } },
      signal,
      true
    )
  await assert.rejects(check(86211, 8192, 1, 65536), /retainTokens/)
  assert.equal(await check(86212, 8192, 1, 65536), null)
  await assert.rejects(check(131072, 65536, 1, 65536), /headroom/)
  assert.equal(await check(131072, 65536, 5000, 0), null)
  for (const [w, maxOutput] of [
    [32768, 131072],
    [65536, 131072],
    [65536, 61439],
    [65536, 61440],
    [136000, 131072]
  ]) {
    const row = group('ag-2', maxOutput, w).models[0]
    const entry = providerModels([row]).models[0]
    await assert.rejects(check(w, modelLimits(row).maxTokens, 5000, 0), /no safe compaction range/)
    assert.equal(await check(w, entry.maxTokens, 5000, 0), null)
    assert.equal(await check(w, 131072, 5000, 0, 128), null)
  }
  const minimal = group('ag-2', 4096, 8192).models[0]
  const entry = providerModels([minimal]).models[0]
  await assert.rejects(check(8192, entry.maxTokens, 5000, 0), /no safe compaction range/)
  assert.equal(
    buildBaseOptions(
      entry,
      { messages: [{ role: 'user', content: 'a'.repeat(17500), timestamp: 0 }] },
      {},
      'fixture'
    ).maxTokens,
    1
  )
})

test('conflicting provider defaults preserve independent ceilings and do not depend on catalog order', () => {
  const x = { id: 'x', context: 65536, maxOutput: 61440, images: false }
  const y = { id: 'y', context: 131072, maxOutput: 120000, images: false }
  const z = { id: 'z', context: 1000000, maxOutput: 131072, images: false }
  const other = { id: 'other', context: 1000000, maxOutput: undefined, images: false }
  const low = { id: 'low', context: 65536, maxOutput: 61439, images: false }
  const small = { id: 'limited', context: 131072, maxOutput: 128, images: false }
  for (const rows of [
    [x],
    [y],
    [z],
    [other],
    [x, y],
    [y, x],
    [x, y, z, other],
    [other, z, y, x],
    [low, small, other],
    [other, small, low]
  ]) {
    const profile = providerModels(rows)
    if (rows.includes(other)) assert.equal(profile.defaultMaxTokens, undefined)
    for (const [i, row] of rows.entries()) {
      const entry = profile.models[i]
      const ui = contextBudget(row, rows)
      assert.equal(entry.id, row.id)
      if (!row.maxOutput) assert.equal(Object.hasOwn(entry, 'maxTokens'), false)
      assert.equal(ui.output, Math.min(row.maxOutput ?? 128000, ui.window - 4096))
      assert.equal(ui.compact, Math.floor(Math.min(ui.window * 0.8, ui.window - (entry.maxTokens ?? 0))))
      for (const tokens of [5000, 40000]) {
        const input = { messages: [{ role: 'user', content: 'a'.repeat(tokens * 3.5), timestamp: 0 }] }
        const original = { contextWindow: row.context, maxTokens: row.maxOutput ?? 128000 }
        const current = { ...entry, maxTokens: entry.maxTokens ?? profile.defaultMaxTokens ?? 128000 }
        for (const options of [{}, { maxTokens: 1 }]) {
          const actual = buildBaseOptions(current, input, options, 'fixture').maxTokens
          assert.equal(actual, buildBaseOptions(original, input, options, 'fixture').maxTokens)
          assert.ok(actual <= (row.maxOutput ?? 128000))
        }
      }
    }
  }
})

test('startup uses five unmodified upstream declarations before user patches with exact summary ceilings', async () => {
  const { loadOverlayPatches, composeEntries } = await load('@deepseek-ai/dsh-app-boot')
  const { fileURLToPath } = await import('node:url')
  const names = ['chat', 'cordis', 'minimal', 'ptc', 'standard']
  const patches = names.flatMap(name =>
    loadOverlayPatches(
      'dsh',
      fileURLToPath(
        new URL('../node_modules/@deepseek-ai/dsh-web-app/presets/' + name + '.patch.yml', import.meta.url)
      )
    )
  )
  const profile = { layers: [{ packageName: '@deepseek-ai/dsh-web-app', patches }] }
  const original = structuredClone(profile)
  const basic = (row: any) =>
    row.config.plugins
      .find((p: any) => p.id === 'compaction')
      .config.find((p: any) => p.id === 'compaction-basic')
  for (const limit of [1, 128, 512, 2048, 4096, 32768]) {
    const groups = [group('ag-2', 32768), group('ag-1', limit)]
    const configured = withSummaryDefaults(profile, groups)
    const layers = configured.layers.map((l: any) => l.patches)
    const entries = composeEntries(layers)
    assert.equal(entries.length, 5)
    for (const entry of entries) {
      const config = basic(entry).config
      assert.deepEqual(config.modelPolicies, [
        { ...target, maxTokens: 32768 },
        ...(limit === 4096 ? [] : [{ ...previous, maxTokens: limit }])
      ])
      assert.equal(config.maxTokens, 4096)
      assert.equal(config.headroomTokens, 0)
      assert.equal(config.thresholdRatio, 0.8)
    }
    const selected = structuredClone(entries[0])
    basic(selected).config = { maxTokens: 128 }
    const saved = [{ id: selected.id, config: selected.config }]
    assert.deepEqual(basic(composeEntries([...layers, saved])[0]).config, { maxTokens: 128 })
    assert.deepEqual(profile, original)
  }
})

// Only the events being exercised are live. There is no Host, account,
// real session persistence, network or provider request in this fixture.
function hooks(t: TestContext, employee: boolean) {
  routeIpc(t)
  const ctx = new Context()
  const noop = () => {}
  const inert: any = new Proxy(noop, {
    get: (_, k) => (k === 'then' ? undefined : inert),
    apply: () => inert
  })
  const before = new Set(process.listeners('message'))
  const shell = new Proxy(
    {
      sessions: new Map(),
      agents: new Map(),
      emit: noop,
      get: noop,
      effect(setup: () => () => void) {
        t.after(setup())
      },
      on(name: string, listener: (...args: any[]) => any, flags: any) {
        return ['llm/stream', 'agent/request-error'].includes(name) ? ctx.on(name, listener, flags) : noop
      },
      piAiProviders: { register: () => Object.assign(noop, { replace: noop }) }
    },
    { get: (host, key) => Reflect.get(host, key) ?? inert }
  )
  const old = group(previous.provider, 512)
  const initial = employee
    ? [{ ...old, employee, version: 1, catalogKey: 'a'.repeat(43), retryPolicy: { maxRetries: 0 } }]
    : [old, group(target.provider, 32768)]
  gateway('http://127.0.0.1:9', initial, 'fixture', 'en').apply(shell)
  const receive = process.listeners('message').find(fn => !before.has(fn)) as (m: unknown) => void
  assert.ok(receive)
  receive({ type: 'ag:connected' })
  t.after(() => ctx.dispose?.())
  return { ctx, publish: (route: unknown) => receive({ type: 'ag:route', route }) }
}

for (const employee of [false, true])
  test(`installed recovery and AG refusals share one waterfall (employee=${employee})`, async t => {
    const { ctx } = hooks(t, employee)
    let calls = 0
    let advance = false
    let cancel = false
    let stop = new AbortController()
    const agent = {
      session: { id: 'case', requestHeader: () => ({ config: previous }), surface: { replaceGeneration: 0 } }
    }
    // Use the installed handler and actual Cordis ordering. Only the
    // replacement surface is simulated. This does not test file durability.
    BasicCompactionEngine.prototype._registerAutomaticCompaction.call({
      config: policy(),
      overflowAgents: new WeakMap(),
      overflowRetries: new WeakMap(),
      ctx: { on: ctx.on.bind(ctx), logger: { warn() {}, info() {} } },
      async compactIfNeeded(candidate: typeof agent, trigger: string) {
        assert.equal(candidate, agent)
        assert.equal(trigger, 'context-overflow')
        calls++
        if (advance) candidate.session.surface.replaceGeneration++
        if (cancel) stop.abort()
        return null
      }
    })
    const attempt = (code = 'CONTEXT_WINDOW_EXCEEDED', status = 400) =>
      ctx.waterfall(
        'agent/request-error',
        {
          agent,
          provider: previous.provider,
          signal: stop.signal,
          failure: { code, status }
        },
        async () => undefined
      )
    for (const [code, status] of [
      ['AUTH', 403],
      ['RATE_LIMIT', 429],
      ['INVALID_REQUEST', 413],
      ['PI_AI_ERROR', 500],
      ['TIMEOUT', 504]
    ] as const)
      assert.equal(await attempt(code, status), undefined)
    stop.abort()
    assert.equal(await attempt(), undefined)
    assert.equal(calls, 0)
    stop = new AbortController()
    assert.equal(await attempt(), undefined)
    assert.equal(calls, employee ? 0 : 1)
    advance = cancel = true
    assert.equal(await attempt(), undefined)
    stop = new AbortController()
    cancel = false
    assert.deepEqual(await attempt(), employee ? undefined : { kind: 'retry' })
    assert.equal(await attempt(), undefined)
    assert.equal(calls, employee ? 0 : 3)
  })

for (const employee of [false, true])
  test(`summary honors the last answering route, explicit limits and stop (employee=${employee})`, async t => {
    const { ctx, publish } = hooks(t, employee)
    let answered: typeof previous | undefined = previous
    const seen: unknown[] = []
    let finish = 'stop'
    let settings = { ...policy(), ...summaryConfig([group('ag-1', 512), group('ag-2', 32768)]) }
    const summarize = (maxTokens?: number, signal = new AbortController().signal) =>
      BasicCompactionEngine.prototype.summarize.call(
        {
          config: maxTokens === undefined ? settings : policy(maxTokens),
          answeredRoute: { stateOf: () => answered },
          ctx: {
            llm: {
              stream: (options: any) =>
                ctx.waterfall('llm/stream', Object.freeze(options), async function* () {
                  seen.push([options.provider, options.model, options.maxTokens])
                  yield { type: 'block-start', index: 0, blockType: 'text' }
                  yield { type: 'text-delta', index: 0, text: 'summary' }
                  yield { type: 'block-end', index: 0, block: { type: 'text', text: 'summary' } }
                  yield { type: 'finish', reason: { kind: finish } }
                })
            }
          }
        },
        { messages: [] },
        {
          session: {
            id: 'session',
            toolHistory: () => [],
            requestHeader: () => ({ config: employee ? previous : target })
          }
        },
        signal
      )
    const result = await summarize()
    assert.equal(result.maxTokens, 512) // DSH records policy, not the final wire amount.
    await summarize(128)
    assert.deepEqual(seen, [
      ['ag-1', model, 512],
      ['ag-1', model, 128]
    ])
    finish = 'max-tokens'
    await assert.rejects(summarize(), { code: 'MAX_TOKENS' })
    assert.equal(seen.length, 3)
    await assert.rejects(summarize(undefined, AbortSignal.abort()), { name: 'AbortError' })
    await assert.rejects(summarize(4096), /summary exceeds/)
    assert.equal(seen.length, 3)
    if (!employee) {
      finish = 'stop'
      publish(group('ag-1', 256))
      await assert.rejects(summarize(), /summary exceeds/)
      assert.equal(seen.length, 3)
      settings = { ...policy(), ...summaryConfig([group('ag-2', 32768), group('ag-1', 256)]) }
      await summarize()
      assert.deepEqual(seen.at(-1), ['ag-1', model, 256])
      publish({ ...group('ag-1', 256), models: [] })
      await assert.rejects(summarize())
      assert.equal(seen.length, 4)
      answered = undefined
      await summarize()
      assert.deepEqual(seen.at(-1), ['ag-2', model, 32768])
    }
  })
