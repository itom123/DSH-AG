import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { reject, retryHint } from '../src/main/native.ts'

type Failure = { code: string; status?: number; providerRetryAfterMs?: number; message: string }
const retry = '../runtime/ag-ui/retry.mjs'
const { refusedBeforeAcceptance, retryGuard, retryPolicy } = await import(retry)
const orchestraModule = '../runtime/ag-ui/orchestra.mjs'
const { orchestra } = await import(orchestraModule)
const llm = '@deepseek-ai/dsh-llm'
const { resolveRetryPolicy } = await import(llm)
const executor = '@deepseek-ai/dsh-llm-retry'
const { apply: installExecutor } = await import(executor)
const completions = '@earendil-works/pi-ai/api/openai-completions'
const { stream } = await import(completions)

// Node skips TS erasure inside node_modules. Bundle only the pinned module
// and load every package it imports from the installed tree as usual.
async function installed(path: string) {
  const [entry] = (
    await build({
      entryPoints: [fileURLToPath(new URL('../node_modules/' + path, import.meta.url))],
      format: 'esm',
      platform: 'node',
      write: false,
      bundle: true,
      plugins: [
        {
          name: 'installed',
          setup(b) {
            b.onResolve({ filter: /^[^./]/ }, ({ path, kind }) =>
              kind === 'entry-point'
                ? undefined
                : { path: path.startsWith('node:') ? path : import.meta.resolve(path), external: true }
            )
          }
        }
      ]
    })
  ).outputFiles
  return import('data:text/javascript;base64,' + Buffer.from(entry.contents).toString('base64'))
}
const { toStreamChunks } = await installed('@deepseek-ai/dsh-llm-pi-ai/src/stream.ts')

// One request through the installed pi-ai OpenAI client and DSH's failure
// mapping, against a loopback stand-in for the AG bridge.
async function attempt(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Failure> {
  const server = createServer(handler).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  try {
    let last: unknown
    const model = {
      id: 'model-a',
      name: 'model-a',
      api: 'openai-completions',
      provider: 'ag-1',
      baseUrl: 'http://127.0.0.1:' + port + '/ag-1/v1',
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32768,
      maxTokens: 1024
    }
    const events = stream(
      model,
      { messages: [{ role: 'user', content: 'Hello', timestamp: 0 }] },
      { apiKey: 'test-only', maxRetries: 0, onResponse: (r: unknown) => void (last = r) }
    )
    for await (const chunk of toStreamChunks(events, 32768, undefined, 'model-a', undefined, () => last))
      if (chunk.type === 'finish') return chunk.reason.failure
    throw Error('No finish')
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
const sse = (res: ServerResponse, rows: unknown[], cut = false) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  for (const row of rows) res.write('data: ' + JSON.stringify(row) + '\n\n')
  if (cut) setTimeout(() => res.destroy(), 20)
  else res.end()
}
const delta = {
  id: 'c1',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'model-a',
  choices: [{ index: 0, delta: { role: 'assistant', content: 'Par' }, finish_reason: null }]
}

test('the bridge marks only a gateway rate limit for a bounded retry', () => {
  assert.equal(retryHint(429, 'rate', null), '2')
  assert.equal(retryHint(429, 'rate', ' 7 '), '7')
  assert.equal(retryHint(429, 'rate', '0'), '1')
  // Passed through unchanged. DSH's policy refuses to wait this long.
  assert.equal(retryHint(429, 'rate', '45'), '45')
  for (const header of ['Wed, 21 Oct 2026 07:28:00 GMT', '1.5', '-1', '123456789', 'soon'])
    assert.equal(retryHint(429, 'rate', header), undefined, header)
  for (const reason of ['quota', 'keyPaused', 'expired', 'noGroup', 'service', 'modelForbidden'] as const)
    assert.equal(retryHint(429, reason, '1'), undefined, reason)
  for (const status of [400, 401, 403, 404, 408, 500, 502, 503, 504])
    assert.equal(retryHint(status, 'rate', '1'), undefined, String(status))
})

test('installed pi-ai reports a pre-acceptance refusal only for the marked bridge 429', async () => {
  const rate = 'Too many requests. Try again shortly.'
  const marked = await attempt((_, res) => reject(res, 429, rate, retryHint(429, 'rate', null)))
  assert.deepEqual(
    { code: marked.code, status: marked.status, wait: marked.providerRetryAfterMs },
    { code: 'RATE_LIMIT', status: 429, wait: 2000 }
  )
  assert.equal(refusedBeforeAcceptance(marked), true)
  const cases: [string, (req: IncomingMessage, res: ServerResponse) => void, string, number?][] = [
    [
      'long gateway wait',
      (_, res) => reject(res, 429, rate, retryHint(429, 'rate', '45')),
      'RATE_LIMIT',
      429
    ],
    [
      'quota (zh)',
      (_, res) =>
        reject(res, 429, '余额或可用额度不足。请在 AG 检查余额和订阅。', retryHint(429, 'quota', null)),
      'RATE_LIMIT',
      429
    ],
    [
      'quota (en)',
      (_, res) =>
        reject(
          res,
          429,
          'Insufficient balance or quota. Check your balance and subscription on AG.',
          retryHint(429, 'quota', null)
        ),
      'QUOTA',
      429
    ],
    // Accepted and streaming, then refused: possibly billed, never replayed.
    [
      'rate limit after the stream started',
      (_, res) => sse(res, [delta, { error: { message: 'Rate limit reached', type: 'rate_limit_error' } }]),
      'RATE_LIMIT'
    ],
    ['stream cut after acceptance', (_, res) => sse(res, [delta], true), 'TRANSPORT'],
    ['bridge 502', (_, res) => reject(res, 502), 'SERVER', 502]
  ]
  for (const [name, handler, code, status] of cases) {
    const failure = await attempt(handler)
    assert.equal(failure.code, code, name)
    assert.equal(failure.status, status, name)
    assert.equal(refusedBeforeAcceptance(failure), false, name)
  }
})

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
      handlers.get('agent/request-finish')?.map(h => h.options),
      [{ global: true, prepend: true }]
    )
  } finally {
    for (const dispose of disposers) dispose()
  }
  assert.equal(process.listenerCount('message'), before)
})

test('the legacy SDK worker stays single-attempt', async () => {
  // Its loopback answers 429 for its own exhausted step budget.
  const worker = await readFile(new URL('../runtime/worker.mjs', import.meta.url), 'utf8')
  assert.equal(worker.split("retryPolicy: { mode: 'normal', maxRetries: 0 }").length, 2)
})

// The real DSH executor behind the AG guard, as the agent loop composes the
// `agent/request-finish` waterfall. Timers are mocked; projections replay the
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
      assert.equal(name, 'agent/request-finish')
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
    const payload = {
      agent: owner,
      turn: 1,
      step: 1,
      config: { provider },
      reason: { kind: 'error', failure },
      retryPolicy: policy,
      signal
    }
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

test('the guard leaves other providers and failure codes to their own native policies', async () => {
  const guard = retryGuard(() => true)
  const next = async () => 'native'
  const marked = { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 2000 }
  const signal = new AbortController().signal
  const agent = { session: { id: 'graph-step' } }
  const ended = (provider: string, failure: object) => ({
    config: { provider },
    reason: { kind: 'error', failure },
    agent,
    signal
  })
  assert.equal(await guard(ended('deepseek', marked), next), 'native')
  assert.equal(await guard(ended('ag-01', marked), next), 'native')
  assert.equal(await guard(ended('ag-2', { code: 'CONTEXT_WINDOW_EXCEEDED' }), next), 'native')
  assert.equal(await guard(ended('ag-2', marked), next), undefined)
  for (const wait of [0, -1, 10001, Infinity, NaN, undefined])
    assert.equal(refusedBeforeAcceptance({ ...marked, providerRetryAfterMs: wait }), false, String(wait))
  assert.equal(refusedBeforeAcceptance({ ...marked, providerRetryAfterMs: 10000 }), true)
  assert.equal(refusedBeforeAcceptance({ ...marked, status: 503 }), false)
})
