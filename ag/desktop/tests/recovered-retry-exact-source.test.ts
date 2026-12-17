// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { orchestra } from '../runtime/ag-ui/orchestra.mjs'
import { retryGuard, retryPolicy } from '../runtime/ag-ui/retry.mjs'
import { resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { apply as installExecutor } from '@deepseek-ai/dsh-llm-retry'
type Failure = { code: string; status?: number; providerRetryAfterMs?: number; message: string }
// appended session events.
async function waterfall(t: TestContext, budgeted = (_id?: string) => false) {
  const disposers: (() => Promise<void>)[] = []
  let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
  const ctx = {
    fiber: { uid: 1 },
    logger: { warn() {} },
    sessionProjections: {
      register: (def: { init: () => unknown; apply: (state: unknown, event: unknown) => unknown }) =>
        Promise.resolve({
          stateOf: (session: { events: unknown[] }) => session.events.reduce(def.apply, def.init())
        })
    },
    on(name: string, fn: typeof listener) {
      assert.equal(name, 'agent/request-error')
      listener = fn
      return () => (listener = undefined)
    },
    effect(factory: () => () => Promise<void>) {
      disposers.push(factory())
    }
  }
  await installExecutor(ctx, {}, { random: () => 0.5 })
  t.after(() => Promise.all(disposers.map(d => d())))
  const guard = retryGuard(budgeted)
  const policy = resolveRetryPolicy(retryPolicy(), 'ag-1')
  let downstream = 0
  const agent = (id: string) => {
    const events: { type: string; data: Record<string, unknown> }[] = []
    return {
      session: {
        id,
        events,
        append(type: string, data: Record<string, unknown>) {
          events.push({ type, data })
          return { seq: events.length }
        }
      }
    }
  }
  const fail = (
    owner: ReturnType<typeof agent>,
    failure: Failure,
    { provider = 'ag-1', signal = new AbortController().signal } = {}
  ) => {
    const payload = { agent: owner, turn: 1, step: 1, provider, failure, retryPolicy: policy, signal }
    return guard(payload, () =>
      listener!(payload, async () => {
        downstream++
        return undefined
      })
    )
  }
  return { agent, fail, downstream: () => downstream }
}
const flush = async (until: () => boolean) => {
  for (let i = 0; i < 100 && !until(); i++) await new Promise(r => setImmediate(r))
  assert.ok(until())
}

test('AG routes register the bounded policy and place the guard before native recovery', () => {
  const handlers = new Map<string, { fn: (...args: unknown[]) => unknown; options: unknown }[]>()
  const disposers: (() => void)[] = []
  const routes: [string, { retryPolicy: unknown }][] = []
  const noop = () => {}
  const deep: any = new Proxy(noop, { get: (_, k) => (k === 'then' ? undefined : deep), apply: () => deep })
  const ctx = new Proxy(
    {},
    {
      get(_, key) {
        if (key === 'effect') return (setup: () => () => void) => disposers.push(setup())
        if (key === 'on')
          return (name: string, fn: (...args: unknown[]) => unknown, options: unknown) => {
            handlers.set(name, [...(handlers.get(name) ?? []), { fn, options }])
            return noop
          }
        if (key === 'piAiProviders')
          return {
            register: (provider: string, profile: { retryPolicy: unknown }) => {
              routes.push([provider, profile])
              return Object.assign(() => {}, { replace: noop })
            }
          }
        if (key === 'emit' || key === 'get') return () => undefined
        return deep
      }
    }
  )
  const group = { provider: 'ag-3', name: 'G', models: [{ id: 'model-a', context: 32768 }] }
  const before = process.listenerCount('message')
  orchestra('http://127.0.0.1:9', [group], fileURLToPath(new URL('..', import.meta.url)), 'en').apply(ctx)
  try {
    assert.deepEqual(
      routes.map(([provider, profile]) => [provider, profile.retryPolicy]),
      [['ag-3', retryPolicy()]]
    )
    const resolved = resolveRetryPolicy(routes[0][1].retryPolicy, 'ag-3')
    assert.deepEqual(
      { ...resolved, retryableCodes: [...resolved.retryableCodes] },
      {
        mode: 'normal',
        maxRetries: 2,
        retryableCodes: ['RATE_LIMIT'],
        initialDelayMs: 1000,
        maxDelayMs: 10000,
        jitterRatio: 0.2
      }
    )
    assert.deepEqual(
      handlers.get('agent/request-error')?.map(h => h.options),
      [{ global: true, prepend: true }]
    )
  } finally {
    for (const dispose of disposers) dispose()
  }
  assert.equal(process.listenerCount('message'), before)
})

test('a marked 429 waits its advertised delay, twice at most, inside the official executor', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { agent, fail } = await waterfall(t)
  const marked = {
    code: 'RATE_LIMIT',
    status: 429,
    providerRetryAfterMs: 2000,
    message: '429 Too many requests'
  }
  const owner = agent('chat')
  for (const retry of [1, 2]) {
    let settled = false
    const pending = fail(owner, marked).then((result: unknown) => {
      settled = true
      return result
    })
    // The attempt is durable before the wait starts.
    await flush(() => owner.session.events.filter(e => e.type === 'llm/retry').length === retry)
    t.mock.timers.tick(1999)
    await flush(() => true)
    assert.equal(settled, false)
    t.mock.timers.tick(1)
    assert.deepEqual(await pending, { kind: 'retry' })
    const scheduled = owner.session.events.filter(e => e.type === 'llm/retry').at(-1)!.data
    assert.deepEqual(
      { retry: scheduled.retry, maxRetries: scheduled.maxRetries, delayMs: scheduled.delayMs },
      { retry, maxRetries: 2, delayMs: 2000 }
    )
  }
  assert.equal(await fail(owner, marked), undefined)
  assert.deepEqual(
    owner.session.events.map(e => e.type),
    ['llm/retry', 'llm/retry-started', 'llm/retry', 'llm/retry-started']
  )
  // A new step starts a new budget, as in stock DSH.
  owner.session.events.push({ type: 'step/start', data: {} })
  const next = fail(owner, marked)
  await flush(() => owner.session.events.filter(e => e.type === 'llm/retry').length === 3)
  t.mock.timers.tick(2000)
  assert.deepEqual(await next, { kind: 'retry' })
})

test('streamed, quota, long, cancelled and graph-budgeted refusals never run again', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { agent, fail, downstream } = await waterfall(t, id => id === 'graph-step')
  const marked = { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 2000, message: '429' }
  const stopped = new AbortController()
  stopped.abort()
  for (const [name, failure, options, id] of [
    ['after the stream started', { code: 'RATE_LIMIT', message: 'Rate limit reached' }, {}, 'chat'],
    ['quota', { code: 'RATE_LIMIT', status: 429, message: '429 quota' }, {}, 'chat'],
    ['long wait', { ...marked, providerRetryAfterMs: 45000 }, {}, 'chat'],
    ['cancelled', marked, { signal: stopped.signal }, 'chat'],
    ['graph step', marked, {}, 'graph-step']
  ] as [string, Failure, { signal?: AbortSignal }, string][]) {
    const owner = agent(id)
    assert.equal(await fail(owner, failure, options), undefined, name)
    assert.deepEqual(owner.session.events, [], name)
  }
  assert.equal(downstream(), 0)
})

test('ambiguous or billed failures keep native recovery and are never retried', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { agent, fail, downstream } = await waterfall(t)
  const codes = [
    'SERVER',
    'TIMEOUT',
    'TRANSPORT',
    'EMPTY_RESPONSE',
    'INVALID_TOOL_ARGUMENTS',
    'STREAM_CLOSED',
    'CONTEXT_WINDOW_EXCEEDED',
    'AUTH',
    'QUOTA'
  ]
  for (const code of codes) {
    const owner = agent(code)
    const failure = { code, status: 502, providerRetryAfterMs: 1000, message: code }
    assert.equal(await fail(owner, failure), undefined, code)
    assert.deepEqual(owner.session.events, [], code)
  }
  // Compaction and other native policies further down still see them.
  assert.equal(downstream(), codes.length)
})
