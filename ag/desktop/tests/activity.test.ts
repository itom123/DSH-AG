import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { recordActivity } from '../src/activity.ts'
import type { WorkflowTrace } from '../src/shared.ts'

// Exercise the actual hooks without starting the host, installing IPC or importing plugins.
const source = readFileSync(new URL('../runtime/ag-ui/orchestra.mjs', import.meta.url), 'utf8').replaceAll(
  '\r\n',
  '\n'
)
function part(start: string, end: string) {
  const i = source.indexOf(start)
  const j = source.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, start)
  return source.slice(i, j)
}
const hooks = [
  part('function valid(', 'function nativePolicy('),
  part('const detail =', '// Observe the original request'),
  part('// Use the committed decision', '// DSH closes local activations'),
  part("ctx.on(\n        'llm/stream',\n        function admit(", "ctx.on(\n        'system-prompt/assemble'")
].join('\n')
const provider = 'ag-1'
const models = ['first', 'second']
const usage = { inputTokens: 900, cacheReadTokens: 200, cacheWriteTokens: 134, outputTokens: 76 }
type Pair = { provider: string; model: string }

function graph(permitted = models, employee = false) {
  const row: WorkflowTrace['stages'][number] = { label: 'Test', model: 'first', steps: 0, state: 'active' }
  const record = {
    active: true,
    signal: new AbortController().signal,
    id: 'flight',
    stageId: 'stage',
    session: 'root',
    provider,
    approvedRoute: Symbol(),
    model: row.model,
    models: new Set(permitted),
    delegated: undefined as ((choice: Pair) => boolean) | undefined,
    usedModels: new Set(),
    limit: 16,
    actors: new Map(),
    owners: new Map(),
    descendants: new Map(),
    steps: 0,
    modelRequests: 0,
    delegates: 0,
    preset: 'ask',
    parentPreset: 'ask',
    note() {},
    notify() {}
  }
  const sessions = new Map(['stage', 'child', 'other', 'root'].map(id => [id, { id, seq: 0 }]))
  let native: Pair[] | undefined
  let approved: Pair[] = []
  const listeners: Record<string, (...args: any[]) => any> = {}
  let pressure: { pressureTokens: number; projectedTokens: number } | undefined = {
    pressureTokens: 1234,
    projectedTokens: 9000
  }
  let choice = { provider, model: 'first' }
  const ctx = {
    sessions,
    permissionPresets: { current: () => 'ask' },
    agents: { get: (id: string) => ({ session: sessions.get(id), model: { current: () => choice } }) },
    on: (name: string, fn: () => void) => (listeners[name] = fn),
    get: () => ({ contextPressure: () => pressure, allowedRoutes: () => native })
  }
  const catalogue = models.map(id => ({ id, context: id === 'first' ? 32000 : 32768 }))
  const reviews: string[] = []
  const dispatched: { stage: string; current: () => boolean }[] = []
  const dispatch = {
    stream(call: (typeof dispatched)[number], next: () => unknown) {
      dispatched.push(call)
      return next()
    }
  }
  const routes = new Map(
    [provider, 'ag-2', 'ag-3'].map(p => [
      p,
      {
        models: catalogue,
        stamp: p === provider ? record.approvedRoute : Symbol(),
        revision: 'a'.repeat(64)
      }
    ])
  )
  const scope = runInNewContext(hooks + '\ndelegateScope', {
    ctx,
    isAgentLoopRequest: () => false,
    employee,
    dispatch: employee ? dispatch : undefined,
    admission: employee ? undefined : new AsyncLocalStorage(),
    assignment: provider,
    connected: true,
    version: 1,
    AbortSignal,
    randomUUID: () => 'review',
    async exchange(message: { type: string; stage: string }) {
      assert.equal(message.type, 'ag:stage-review')
      reviews.push(message.stage)
      return { valid: true }
    },
    resume: undefined,
    route: 'http://127.0.0.1:1',
    children: new Map([['stage', record]]),
    closingTurns: new Map(),
    initialized: new WeakSet(),
    forks: { observe() {} },
    routes,
    modelLimits: (info: { context: number }) => ({ contextWindow: info.context }),
    send(data: unknown) {
      const snapshot = JSON.parse(JSON.stringify(data))
      recordActivity(row, provider, permitted, snapshot.stageId, snapshot.actors, approved)
    }
  })
  function authorize(list: Pair[]) {
    approved = list
    native = list
    record.delegated = scope(list)
  }
  function activate(model = 'first', group = provider, id = 'child', parentSessionId = 'stage') {
    choice = { provider: group, model }
    listeners['subagent/start']({ id, local: true, parentSessionId })
  }
  function start(sessionId: string, model = 'first', purpose?: string) {
    const next = {}
    assert.equal(
      listeners['llm/stream']({ sessionId, provider, model, purpose }, () => next),
      next
    )
  }
  function emit(id: string, data: object, type = 'assistant/message') {
    const session = sessions.get(id)!
    const event = { type, data, seq: session.seq++ }
    listeners['session/event'](session, event)
    return event
  }
  function removePressure() {
    pressure = undefined
  }
  function request(
    sessionId: string,
    {
      model = 'first',
      purpose,
      provider: group = provider,
      baseURL = 'http://127.0.0.1:1/' + group + '/v1',
      sentModel = model,
      signal,
      close
    }: {
      model?: string
      provider?: string
      purpose?: string
      baseURL?: string
      sentModel?: string
      signal?: AbortSignal
      close?: (stage: string | null) => void
    } = {}
  ) {
    const options = { sessionId, provider: group, model, purpose, signal }
    const headers = () => {
      const local = new Headers()
      const request = { provider: group, model: sentModel, sessionId, baseURL, purpose }
      let calls = 0
      const result = listeners['llm-pi-ai/request-headers'](request, local, () => {
        calls++
        return local
      })
      assert.equal(calls, 1)
      assert.equal(result, local)
      return local.get('x-ag-graph-stage')
    }
    let release!: () => void
    let started!: () => void
    const waited = new Promise<void>(resolve => (started = resolve))
    const gate = new Promise<void>(resolve => (release = resolve))
    async function* adapter() {
      started()
      await gate
      try {
        yield headers()
      } finally {
        close?.(headers())
      }
    }
    const stream: AsyncIterable<string | null> = listeners['llm/stream'](options, adapter)
    const iterator = stream[Symbol.asyncIterator]()
    const result = iterator.next().then(item => item.value)
    return { waited, release, result, iterator }
  }
  return {
    row,
    record,
    start,
    emit,
    listeners,
    sessions,
    activate,
    removePressure,
    request,
    reviews,
    dispatched,
    routes,
    scope,
    authorize,
    setNative: (list?: Pair[]) => {
      native = list
    }
  }
}

const blue = { provider, model: 'first' }
const red = { provider: 'ag-2', model: 'second' }
const third = { provider: 'ag-3', model: 'second' }

test('a nested native delegate intersects exact pairs, rechecking its own provider before POST', async () => {
  for (const change of ['allowed', 'off', 'changed', 'stamp', 'nonmatching URL', 'aborted']) {
    const f = graph(['first'])
    f.authorize([blue, red])
    const stop = new AbortController()
    f.activate(red.model, red.provider)
    f.activate(red.model, red.provider, 'other', 'child')
    const handle = f.request('other', {
      ...red,
      signal: stop.signal,
      ...(change === 'nonmatching URL' && { baseURL: 'http://127.0.0.1:1/ag-1/v1' })
    })
    await handle.waited
    if (change === 'off') f.setNative()
    if (change === 'changed') f.setNative([blue, third])
    if (change === 'stamp') f.routes.get(red.provider)!.stamp = Symbol()
    if (change === 'aborted') stop.abort()
    handle.release()
    if (change !== 'allowed') await assert.rejects(handle.result, /graph route/)
    else {
      assert.equal(await handle.result, f.record.id)
      assert.equal(f.row.agents?.find(a => a.id === 'other')?.provider, red.provider)
      assert.equal(f.record.usedModels.size, 0)
    }
  }
  for (const pair of [{ ...blue, model: red.model }, { ...red, model: blue.model }, third]) {
    const f = graph(['first'])
    f.authorize([blue, red])
    f.setNative([blue, red, pair])
    f.activate(pair.model, pair.provider)
    assert.throws(() => f.request('child', pair), /outside/)
    assert.equal(f.record.modelRequests, 0)
  }
  const restricted = graph(['first'], true)
  restricted.authorize([red])
  assert.equal(restricted.record.delegated, undefined)
})

test('parallel children share the final reservation even while the first adapter is suspended', async () => {
  const f = graph(['first'])
  f.authorize([red, third])
  f.record.limit = 4
  f.record.steps = 3
  f.activate(red.model, red.provider)
  f.activate(third.model, third.provider, 'other')
  const first = f.request('child', red)
  await first.waited
  assert.throws(() => f.request('other', third), /limit/)
  first.release()
  assert.equal(await first.result, f.record.id)
  assert.equal(f.record.steps, 4)
  assert.equal(f.record.modelRequests, 1)
})

test('the pinned DSH subagent tool passes only the chosen native route into a Graph activation', async () => {
  const name = '@deepseek-ai/dsh-tool-subagent'
  const { apply } = await import(name)
  const f = graph(['first'])
  f.authorize([red, third])
  const parent = { options: {}, model: { current: () => blue } }
  const plugin = { name: 'spawn', continuable: true, capabilities: { agentOptions: true, depthLimit: true } }
  const sent: Pair[] = []
  let allowed: Pair[] | undefined = [red, third]
  let tool!: {
    execute: (args: Pair & { prompt: string; description: string }, exec: unknown) => Promise<unknown>
  }
  apply(
    {
      get: () => ({ allowedRoutes: () => allowed, defaultRoute: () => undefined }),
      on() {},
      effect: (fn: () => void) => fn(),
      systemPrompt: { context() {}, getContextOrder() {} },
      tools: {
        register(value: typeof tool) {
          tool = value
        }
      },
      subagents: {
        resolveMaxDepth: () => 3,
        getProvider: () => plugin,
        async startActivation({ agentOptions }: { agentOptions: Pair }) {
          const { provider, model } = agentOptions
          f.activate(model, provider)
          const pending = f.request('child', { model, provider })
          pending.release()
          assert.equal(await pending.result, f.record.id)
          sent.push({ model, provider })
          f.listeners['subagent/end']({ id: 'child', stopReason: 'completed' })
          return { name: 'worker' }
        }
      }
    },
    { provider: 'spawn', maxDepth: 3, modelSelection: true }
  )
  const choose = (pair: Pair) =>
    tool.execute(
      { ...pair, description: 'Review step', prompt: 'Review' },
      { agent: parent, signal: new AbortController().signal }
    )
  await choose(red)
  await choose(third)
  allowed = undefined
  await assert.rejects(choose(red), /not allowed/)
  assert.deepEqual(sent, [red, third])
  assert.deepEqual(parent.model.current(), blue)
})

test('only graph requests to the exact private endpoint carry their live stage ID', async () => {
  const { activate, request, record, listeners } = graph()
  function headers(...args: Parameters<typeof request>) {
    const pending = request(...args)
    pending.release()
    return pending.result
  }
  assert.equal(await headers('stage'), record.id)
  assert.equal(await headers('root'), null)
  assert.equal(await headers('stage', { purpose: 'auto-review' }), record.id)
  activate('second')
  assert.equal(await headers('child', { model: 'second' }), record.id)
  await assert.rejects(headers('stage', { baseURL: 'https://other.invalid/v1' }), /graph route/)
  await assert.rejects(headers('stage', { sentModel: 'unknown' }), /graph route/)
  const stale = request('stage')
  await stale.waited
  const approved = record.approvedRoute
  record.approvedRoute = Symbol()
  stale.release()
  await assert.rejects(stale.result, /graph route/)
  record.approvedRoute = approved
  const pending = request('child')
  await pending.waited
  record.active = false
  pending.release()
  await assert.rejects(pending.result, /graph route/)
  assert.equal(await headers('root'), null)
  const local = new Headers()
  assert.throws(() =>
    listeners['llm-pi-ai/request-headers']({ provider, sessionId: 'stage' }, local, () => local)
  )
})

test('synchronous dispatch scopes the header waterfall and propagates its error once', () => {
  const { listeners, record } = graph()
  const options = { sessionId: 'stage', provider, model: 'first' }
  const request = { ...options, baseURL: 'http://127.0.0.1:1/ag-1/v1' }
  const local = new Headers()
  const headers = (next: () => Headers) => listeners['llm-pi-ai/request-headers'](request, local, next)
  assert.equal(
    listeners['llm/stream'](options, () => headers(() => local)),
    local
  )
  assert.equal(local.get('x-ag-graph-stage'), record.id)
  let calls = 0
  const fail = () => {
    calls++
    throw Error('header failure')
  }
  assert.throws(() => listeners['llm/stream'](options, () => headers(fail)), /header failure/)
  assert.equal(calls, 1)
  assert.throws(() => headers(() => new Headers()), /graph route/)
})

test('a suspended adapter cannot outlive its original delegate activation or session', async () => {
  for (const change of ['end', 'resume', 'replace', 'abort']) {
    const { request, activate, listeners, sessions } = graph()
    activate()
    const controller = new AbortController()
    const pending = request('child', { signal: controller.signal })
    await pending.waited
    if (change === 'abort') controller.abort()
    else if (change === 'replace') sessions.set('child', { id: 'child', seq: 0 })
    else {
      listeners['subagent/end']({ id: 'child', stopReason: 'completed' })
      if (change === 'resume') activate()
    }
    pending.release()
    await assert.rejects(pending.result, /graph route/, change)
  }
})

test('employee review and signed dispatch stay bound to the original activation', async () => {
  for (const when of ['review', 'dispatch']) {
    const { listeners, activate, record, reviews, dispatched } = graph(models, true)
    assert.equal(listeners['llm-pi-ai/request-headers'], undefined)
    activate()
    const stream = listeners['llm/stream'](
      { sessionId: 'child', provider, model: 'first' },
      async function* () {
        yield 'ready'
      }
    )
    const pending = stream.next()
    if (when === 'dispatch') {
      assert.equal((await pending).value, 'ready')
      assert.equal(dispatched.length, 1)
      assert.equal(dispatched[0].stage, record.id)
      assert.ok(dispatched[0].current())
    }
    listeners['subagent/end']({ id: 'child', stopReason: 'completed' })
    activate()
    if (when === 'review') {
      await assert.rejects(pending, /catalogue changed/)
      assert.equal(dispatched.length, 0)
    } else {
      assert.equal(dispatched[0].current(), false)
      await stream.return()
    }
    assert.deepEqual(reviews, [record.id])
  }
})

test('overlapping ordinary, graph and review streams keep their own admission through lazy close', async () => {
  const { request, activate, record } = graph()
  const ordinary = request('child')
  await ordinary.waited
  activate()
  let closed: string | null | undefined
  const child = request('child', { close: stage => (closed = stage) })
  const review = request('child', { purpose: 'auto-review' })
  await Promise.all([child.waited, review.waited])
  review.release()
  ordinary.release()
  child.release()
  const stages = await Promise.all([child.result, ordinary.result, review.result])
  assert.deepEqual(stages, [record.id, null, record.id])
  await child.iterator.return?.()
  assert.equal(closed, record.id)
})

test('only measured input belongs to the latest actor request, including zero and cache buckets', () => {
  const { row, start, emit, record, activate, removePressure } = graph()
  start('stage')
  emit('stage', { usage })
  activate()
  start('child')
  emit('child', {})
  assert.equal(row.tokens, 1234)
  assert.equal(row.agents?.[0].tokens, undefined)
  start('child')
  emit('child', { usage: { inputTokens: 0 } }, 'assistant/attempt')
  emit('child', {})
  start('stage', 'first', 'auto-review')
  assert.equal(row.tokens, 1234)
  assert.equal(row.agents?.[0].tokens, 0)
  removePressure()
  start('stage')
  assert.equal(row.tokens, undefined)
  start('child', 'second')
  emit('stage', {})
  emit('child', {})
  assert.equal(row.tokens, undefined)
  assert.equal(row.agents?.[0].model, 'second')
  assert.equal(row.agents?.[0].tokens, undefined)
  assert.equal(row.agents?.[0].steps, 3)
  assert.deepEqual([record.steps, record.modelRequests, row.steps], [6, 6, 0])
})

test('ignore replay, wrong session or model, invalid buckets and tool output', () => {
  const { row, start, emit, listeners, sessions } = graph()
  start('stage')
  const old = emit('stage', { usage })
  start('stage')
  const session = sessions.get('stage')!
  listeners['session/event'](session, old)
  listeners['session/event']({ ...session }, { ...old, seq: session.seq })
  emit('stage', { usage, message: { source: { kind: 'model', provider, model: 'second' } } })
  emit('stage', { usage }, 'tool/result')
  emit('stage', { usage: { inputTokens: 10, cacheReadTokens: -1 } })
  assert.equal(row.tokens, undefined)
  start('stage')
  emit('stage', { usage, message: { source: { kind: 'model', provider, model: 'first' } } })
  recordActivity(row, provider, models, 'other', [{ id: 'other', provider, model: 'first', tokens: 6 }])
  assert.equal(row.tokens, 1234)
  assert.equal(row.sessionId, 'stage')
})

test('resuming on another model clears input before its stream and keeps actor steps', () => {
  const { row, start, emit, listeners, activate, removePressure } = graph()
  removePressure()
  activate()
  emit('child', { usage })
  assert.equal(row.agents?.[0].tokens, undefined)
  start('child')
  const stream = [
    { type: 'usage', usage: { inputTokens: 7 } },
    { type: 'usage', usage },
    { type: 'tool-call', usage: { inputTokens: 19 } }
  ]
  emit('child', { stream }, 'assistant/attempt')
  listeners['subagent/end']({ id: 'child', stopReason: 'aborted' })
  assert.equal(row.agents?.[0].tokens, 1234)
  activate('second')
  assert.equal(row.agents?.[0].tokens, undefined)
  assert.equal(row.agents?.[0].steps, 1)
  assert.equal(row.agents?.[0].model, 'second')
  start('child', 'second')
  emit('child', { usage: { inputTokens: 0, cacheReadTokens: 4 } })
  assert.equal(row.agents?.[0].tokens, 4)
  assert.equal(row.agents?.[0].steps, 2)
})

test('a host snapshot may narrow the dispatch window only on the same route', () => {
  const { row, start, emit, activate } = graph()
  row.context = 16000
  row.wallet = 1
  start('stage')
  assert.equal(row.context, 16000)
  emit('stage', { usage })
  activate()
  assert.equal(row.agents?.[0].context, 16000)
  start('child', 'second')
  assert.equal(row.agents?.[0].context, 32768)
  const stage = { id: 'stage', provider, model: 'first' }
  recordActivity(row, provider, models, 'stage', [{ ...stage, context: 12000 }])
  for (const context of [undefined, 0, -1, NaN, 1.5, 32000, 100000001])
    recordActivity(row, provider, models, 'stage', [{ ...stage, context }])
  recordActivity(row, 'ag-2', models, 'stage', [{ ...stage, provider: 'ag-2', context: 9000 }])
  recordActivity(row, provider, models, 'stage', [{ ...stage, model: 'second', context: 9000 }])
  assert.deepEqual([row.context, row.tokens], [12000, 1234])
  const other = graph().row
  recordActivity(other, provider, models, 'stage', [{ ...stage, context: 0 }])
  assert.equal(other.context, undefined)
  recordActivity(other, provider, models, 'stage', [{ ...stage, context: 64000 }])
  assert.equal(other.context, 64000)
})

test('an excluded resume supersedes only the same child and still fails before forwarding', () => {
  const { row, start, emit, activate, listeners, record } = graph(['first'])
  start('stage')
  emit('stage', { usage })
  activate()
  start('child')
  emit('child', { usage })
  listeners['subagent/end']({ id: 'child', stopReason: 'completed' })
  assert.equal(row.agents?.[0].state, 'done')
  activate('second')
  assert.deepEqual(row.agents, [])
  assert.throws(() => start('child', 'second'), /outside the selected model/)
  assert.deepEqual([row.tokens, record.steps, record.modelRequests], [1234, 2, 2])
})

test('unconfirmed or partial updates cannot discard completed navigation', () => {
  const { row } = graph()
  const owner = { id: 'stage', provider, model: 'first', steps: 1, tokens: 6 }
  const done = { ...owner, id: 'child', parent: 'stage', state: 'done' }
  const resumed = { ...done, state: 'active', model: 'second', tokens: undefined }
  const update = (actors: unknown) => recordActivity(row, provider, ['first'], 'stage', actors)
  update([owner, done])
  const saved = structuredClone(row)
  for (const actors of [
    undefined,
    [],
    [owner],
    [resumed],
    [owner, resumed, resumed],
    [{ ...owner, steps: undefined }, resumed],
    [{ ...owner, provider: 'ag-2' }, resumed],
    [{ ...owner, model: 'second' }, resumed],
    [owner, { ...resumed, provider: 'ag-2' }],
    [owner, { ...resumed, parent: 'foreign' }],
    [owner, { ...resumed, model: '' }],
    [owner, { ...resumed, steps: -1 }],
    [owner, { ...resumed, state: 'done' }]
  ]) {
    update(actors)
    assert.deepEqual(row, saved)
  }
  update([owner, { ...done, id: 'sibling' }])
  assert.deepEqual(
    row.agents?.map(a => a.id),
    ['child', 'sibling']
  )
  update([owner, resumed, { ...done, id: 'sibling' }])
  assert.deepEqual(
    row.agents?.map(a => a.id),
    ['sibling']
  )
})

test('distinguish reported zero from an all-zero placeholder or an empty final usage chunk', () => {
  const { row, start, emit } = graph()
  function input(data: object) {
    start('stage')
    emit('stage', data, 'assistant/attempt')
    return row.tokens
  }
  const sample = { type: 'usage', usage }
  const empty = { inputTokens: 0, outputTokens: 0, totalTokens: 0 }
  assert.equal(input({ usage: { inputTokens: 0 }, stream: [sample] }), 0)
  assert.equal(input({ usage: { inputTokens: 0, outputTokens: 2, totalTokens: 2 } }), 0)
  assert.equal(input({ usage: empty, stream: [sample] }), undefined)
  assert.equal(input({ stream: [sample, { type: 'usage', usage: empty }] }), undefined)
  assert.equal(input({ stream: [sample, { type: 'usage' }] }), undefined)
  const cached = { type: 'usage', usage: { inputTokens: 0, cacheReadTokens: 4 } }
  assert.equal(input({ stream: [sample, cached] }), 4)
})
