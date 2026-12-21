// F5 follow-up: which gateway refusals the AG bridge may mark for DSH's
// bounded retry, and what the user reads when a refusal is final or a reply
// stream fails after it started. The real
// bridge (openNative's loopback forwarder) runs between the installed pi-ai
// OpenAI client and a loopback stand-in for the AG gateway. Its Host is a stub
// (tests/fixtures/bridge-host), so no DSH Host, UI, account or network starts.
// DSH's own failure mapping, the AG stream seam and guard, and the installed
// dsh-llm-retry executor then decide each attempt.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { exhausted, openNative, retryHint } from '../src/main/native.ts'
import { Connection, errorFor, rejectResponse } from '../src/main/client.ts'
import { issues, Problem, type Issue } from '../src/shared.ts'
import { setLanguage } from '../src/i18n.ts'
import { scratch, session, site } from './fixture.ts'

type Failure = { code: string; status?: number; providerRetryAfterMs?: number; message: string }
type Finish = { kind: string; failure: Failure }
type Event = { type: string; data: Record<string, unknown> }
type Chunk = { type: string; text?: string; block?: { type: string; name?: string; arguments?: string } }
const retryModule = '../runtime/ag-ui/retry.mjs'
const {
  exchangeCodes,
  plainRefusals,
  refusalText,
  retryGuard,
  retryPolicy,
  streamIssue,
  streamIssues,
  streamText
} = await import(retryModule)
const llm = '@deepseek-ai/dsh-llm'
const { resolveRetryPolicy, CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, QUOTA_EXCEEDED_CODE } =
  await import(llm)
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
const pinned = (path: string) =>
  readFile(new URL('../node_modules/@deepseek-ai/' + path, import.meta.url), 'utf8').then(s =>
    s.replace(/\s+/g, ' ')
  )

// Every 429 the gateway can answer on POST /v1/chat/completions, as the pinned
// backend writes it (paths under backend/internal of this repository).
type Refusal = {
  name: string
  source: string
  status: number
  headers?: Record<string, string>
  body: Record<string, unknown>
  issue: Issue
  hint?: string
}
const chat = (type: string, message: string, code?: string) => ({
  error: { type, ...(code ? { code } : {}), message }
})
const middleware = (code: string, message: string) => ({ code, message })
const subscription = (window: string, extra = '') =>
  middleware(
    'USAGE_LIMIT_EXCEEDED',
    `error: code=429 reason="${window.toUpperCase()}_LIMIT_EXCEEDED" message="${window} usage limit exceeded" metadata=map[${extra}]`
  )
const caps: Refusal[] = [
  {
    name: 'API key 5-hour window',
    source: 'handler/gateway_handler.go billingErrorDetails (ErrAPIKeyRateLimit5hExceeded)',
    status: 429,
    body: chat('rate_limit_exceeded', 'api key 5小时限额已用完'),
    issue: 'usageLimit'
  },
  {
    name: 'API key daily window',
    source: 'handler/gateway_handler.go billingErrorDetails (ErrAPIKeyRateLimit1dExceeded)',
    status: 429,
    body: chat('rate_limit_exceeded', 'api key 日限额已用完'),
    issue: 'usageLimit'
  },
  {
    name: 'API key 7-day window',
    source: 'handler/gateway_handler.go billingErrorDetails (ErrAPIKeyRateLimit7dExceeded)',
    status: 429,
    body: chat('rate_limit_exceeded', 'api key 7天限额已用完'),
    issue: 'usageLimit'
  },
  {
    name: 'subscription weekly limit',
    source: 'server/middleware/api_key_auth.go USAGE_LIMIT_EXCEEDED',
    status: 429,
    body: subscription('weekly'),
    issue: 'usageLimit'
  },
  {
    name: 'subscription monthly limit',
    source: 'server/middleware/api_key_auth.go USAGE_LIMIT_EXCEEDED',
    status: 429,
    body: subscription('monthly'),
    issue: 'usageLimit'
  },
  {
    name: 'subscription daily limit, stopped with its reset',
    source: 'server/middleware/api_key_auth.go + pkg/retryhint StopWithReset',
    status: 429,
    headers: { 'x-should-retry': 'false', 'retry-after-ms': '3600000' },
    body: subscription('daily', 'window_resets_at:2026-12-15T00:00:00Z'),
    issue: 'usageLimit'
  },
  {
    name: 'API key quota',
    source: 'server/middleware/api_key_auth.go abortWithOpenAIQuotaError + retryhint.Stop',
    status: 429,
    headers: { 'x-should-retry': 'false' },
    body: {
      error: {
        message: 'API key 额度已用完',
        type: 'insufficient_quota',
        param: null,
        code: 'insufficient_quota'
      }
    },
    issue: 'quota'
  },
  {
    name: 'platform daily quota',
    source: 'handler/gateway_handler.go billingErrorDetails (ErrUserPlatformDailyQuotaExhausted)',
    status: 429,
    headers: { 'Retry-After': '3600' },
    body: chat('rate_limit_exceeded', 'Daily usage quota exhausted for this platform.'),
    issue: 'quota'
  },
  {
    name: 'usage limit without a type or delay',
    source: 'OpenAI-compatible refusal',
    status: 429,
    body: { error: { message: 'Usage limit reached' } },
    issue: 'usageLimit'
  },
  {
    name: 'upstream usage cap despite a short wait',
    source: 'handler/openai_gateway_handler.go applyOpenAIFailoverPassthroughRule',
    status: 429,
    headers: { 'Retry-After': '2' },
    body: chat('upstream_error', 'Usage limit exhausted'),
    issue: 'usageLimit'
  },
  {
    name: 'usage code overrides a rate type',
    source: 'OpenAI-compatible refusal',
    status: 429,
    body: chat('rate_limit_error', 'Window closed', 'usage_limit_reached'),
    issue: 'usageLimit'
  },
  {
    name: 'budget exhausted',
    source: 'OpenAI-compatible refusal',
    status: 429,
    body: chat('upstream_error', 'Out of budget'),
    issue: 'quota'
  }
]
const transient: Refusal[] = [
  {
    name: 'group RPM',
    source: 'handler/gateway_handler.go billingErrorDetails (ErrGroupRPMExceeded)',
    status: 429,
    headers: { 'Retry-After': '7' },
    body: chat('rate_limit_exceeded', 'group requests-per-minute limit exceeded'),
    issue: 'rate',
    hint: '7'
  },
  {
    name: 'user RPM late in the minute',
    source: 'handler/gateway_handler.go billingErrorDetails (ErrUserRPMExceeded)',
    status: 429,
    headers: { 'Retry-After': '41' },
    body: chat('rate_limit_exceeded', 'user requests-per-minute limit exceeded'),
    issue: 'rate',
    hint: '41'
  },
  {
    name: 'user concurrency, Anthropic-backed handler',
    source: 'handler/concurrency_error_response.go + GatewayHandler.errorResponseWithCode',
    status: 429,
    body: {
      type: 'error',
      ...chat(
        'rate_limit_error',
        'Concurrency limit exceeded for user, please retry later',
        'gateway_concurrency_limit'
      )
    },
    issue: 'rate',
    hint: '2'
  },
  {
    name: 'account wait queue full, OpenAI handler',
    source: 'handler/openai_gateway_handler.go writeError(gateway_queue_full)',
    status: 429,
    body: chat('rate_limit_error', 'Too many pending requests, please retry later', 'gateway_queue_full'),
    issue: 'rate',
    hint: '2'
  },
  {
    name: 'every upstream account rate-limited',
    source: 'handler/gateway_handler_chat_completions.go handleCCFailoverExhausted',
    status: 429,
    headers: { 'Retry-After': '3' },
    body: chat('server_error', 'All available accounts exhausted'),
    issue: 'rate',
    hint: '3'
  },
  {
    name: 'upstream rate limit, OpenAI handler',
    source: 'handler/openai_gateway_handler.go mapUpstreamError(429)',
    status: 429,
    body: chat('rate_limit_error', 'Upstream rate limit exceeded, please retry later'),
    issue: 'rate',
    hint: '2'
  },
  {
    name: 'invalid-authentication lockout',
    source: 'server/middleware/api_key_auth.go + ingress_reject.go rejectInvalidAuthAbuse',
    status: 429,
    headers: { 'Retry-After': '120' },
    body: middleware('INVALID_AUTH_RATE_LIMITED', 'Too many invalid authentication attempts; retry later'),
    issue: 'rate',
    hint: '120'
  }
]

test('gateway usage caps and quotas carry no retry hint; only short-lived 429s keep one', async () => {
  for (const r of [...caps, ...transient]) {
    const reason = await refusal(Response.json(r.body, { status: r.status }), r.issue)
    const headers = new Headers(r.headers)
    assert.equal(
      retryHint(r.status, reason, headers.get('retry-after'), headers.get('x-should-retry')),
      r.hint,
      r.name
    )
  }
  // The gateway's explicit stop wins over any rate refusal and wait.
  for (const advice of ['false', ' FALSE ']) assert.equal(retryHint(429, 'rate', '1', advice), undefined)
  assert.equal(retryHint(429, 'rate', '1', 'true'), '1')
  assert.deepEqual(exhausted, { quota: 'insufficient_quota', usageLimit: 'usage_limit_reached' })
})

async function refusal(response: Response, expected: Issue) {
  return rejectResponse(response).catch(error => {
    assert.ok(error instanceof Problem)
    assert.equal(error.code, expected)
    assert.equal(error.message, expected)
    return error.code
  })
}

test('only a complete 429 refusal within 64 KiB can supply retry or quota evidence', async () => {
  const status = 429
  const body = JSON.stringify({ error: { message: 'Usage limit reached · 上限' } })
  const exact = body + ' '.repeat(65536 - Buffer.byteLength(body))
  await refusal(new Response(exact, { status }), 'usageLimit')
  const invalid = Buffer.from(JSON.stringify(chat('rate_limit_error', 'Usage limit reached')))
  invalid[invalid.indexOf('limit reached')] = 0xff
  const broken = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.error(new Error('upstream detail'))
    }
  })
  const unreadable = [
    null,
    '',
    '{}',
    '[]',
    '{"error":{"message":"  "}}',
    body.slice(0, -1),
    exact + ' ',
    invalid,
    broken
  ]
  for (const input of unreadable) {
    const reason = await refusal(new Response(input, { status }), 'protocol')
    assert.equal(exhausted[reason], undefined)
    for (const hint of [null, '1']) assert.equal(retryHint(status, reason, hint), undefined)
  }
})

test('completion limits respect the status, the field boundary and the non-chat mapping', async () => {
  for (const body of [
    { message: 'Usage-limit exceeded' },
    { reason: 'USAGE_LIMIT_REACHED' },
    { type: 'usage_limit_reached' },
    { error: { reason: 'Usage limit reached' } },
    { error: { type: 'usage_limit_exhausted' } }
  ]) {
    await refusal(Response.json(body, { status: 429 }), 'usageLimit')
    assert.equal(errorFor(429, body), 'rate')
    await assert.rejects(rejectResponse(Response.json(body, { status: 429 }), 'request'), { code: 'rate' })
    for (const [status, issue] of [
      [401, 'expired'],
      [402, 'quota'],
      [403, 'modelForbidden'],
      [503, 'service']
    ] as const)
      await refusal(Response.json(body, { status }), issue)
  }
  await refusal(Response.json({ code: 'usage_limit', message: 'reached' }, { status: 429 }), 'rate')
  await refusal(Response.json({ error: 'insufficient_quota' }, { status: 429 }), 'quota')
  await refusal(Response.json({ message: 'out-of-budget' }, { status: 429 }), 'quota')
  await assert.rejects(rejectResponse(new Response(null, { status: 429 }), 'request'), { code: 'rate' })
})

// ------------------------------------------------------------ loopback bridge
const MODEL = 'model-a'
const OTHER = 'agd1.' + 'o'.repeat(43) + '.' + 'p'.repeat(43)
const MARK = 'UPSTREAM-RAW-7f3a'
type Reply = Refusal | { sse: string[]; cut?: boolean; split?: boolean; hang?: boolean } | { drop: true }
type Call = { url?: string; authorization?: string; model: unknown; messages: string; status: number }
type Bridge = {
  route: string
  proof: string
  connection: Connection
  calls: Call[]
  usage: [number, number][]
}
const frame = (row: unknown) => 'data: ' + JSON.stringify(row) + '\n\n'
const chunk = (delta: object, finish: string | null = null, usage?: object) => ({
  id: 'c1',
  object: 'chat.completion.chunk',
  created: 1,
  model: MODEL,
  choices: [{ index: 0, delta, finish_reason: finish }],
  ...(usage ? { usage } : {})
})
const answer = (text: string) => ({
  sse: [
    frame(chunk({ role: 'assistant', content: text })),
    frame(chunk({}, 'stop', { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 })),
    'data: [DONE]\n\n'
  ]
})
// 1-3 byte pieces, so SSE lines and UTF-8 sequences arrive split.
function shards(text: string) {
  const bytes = Buffer.from(text)
  const out: Buffer[] = []
  for (let i = 0, size = 1; i < bytes.length; i += size, size = (size % 3) + 1)
    out.push(bytes.subarray(i, i + size))
  return out
}
// The gateway's own text may quote an upstream. None of it may reach DSH.
const marked = (r: Refusal): Refusal => {
  const body = structuredClone(r.body) as { message?: string; error?: { message?: string } }
  if (body.error?.message) body.error.message += ' | upstream: ' + MARK
  else body.message += ' | upstream: ' + MARK
  return { ...r, body: { ...body, upstream: MARK } }
}

async function bridge(
  t: TestContext,
  script: (n: number, b: Bridge) => Reply,
  close: (f: () => Promise<void>) => void
) {
  let self: Bridge | undefined
  const calls: Call[] = []
  const origin = await site(t, async (req: IncomingMessage, res: ServerResponse) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part)
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
    const reply = script(calls.length + 1, self!)
    calls.push({
      url: req.url,
      authorization: req.headers.authorization,
      model: body.model,
      messages: JSON.stringify(body.messages),
      status: 'status' in reply ? reply.status : 200
    })
    if ('drop' in reply) return req.socket.destroy()
    if ('sse' in reply) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const row of reply.split ? shards(reply.sse.join('')) : reply.sse) {
        res.write(row)
        if (reply.split) await new Promise(r => setTimeout(r, 1))
      }
      if (reply.cut) setTimeout(() => res.destroy(), 20)
      else if (!reply.hang) res.end()
      return
    }
    res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers })
    res.end(JSON.stringify(reply.body))
  })
  const grant = session()
  grant.wallets = [{ groupId: 2, group: 'Other', keyId: 9, access: OTHER }]
  const connection = new Connection(origin, grant, async () => {})
  const directory = await scratch(t)
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const usage: [number, number][] = []
  const model = { id: MODEL, images: false, context: 32768 }
  const win = await openNative({
    runtime: {
      node: process.execPath,
      worker: fileURLToPath(new URL('./fixtures/bridge-host/worker.mjs', import.meta.url)),
      scratch: directory
    },
    directory,
    connection,
    workspace,
    groups: [
      { id: 1, models: [model] },
      { id: 2, models: [model] }
    ],
    group: 1,
    model: MODEL,
    onUsage: (id, status) => usage.push([id, status]),
    onExit: () => {}
  })
  close(async () => {
    await win.close()
    await connection.stop()
  })
  const { route, proof } = JSON.parse(await readFile(join(win.directory, 'bridge.json'), 'utf8'))
  self = { route, proof, connection, calls, usage }
  return self
}
// Close the bridge and its stub Host before the scratch folder goes.
async function withBridge<T>(
  t: TestContext,
  script: (n: number, b: Bridge) => Reply,
  use: (b: Bridge) => Promise<T>
) {
  let close = async () => {}
  try {
    return await use(await bridge(t, script, f => (close = f)))
  } finally {
    await close()
  }
}

const seam = plainRefusals()
// One model request as DSH makes it on an AG route: the installed pi-ai
// client with SDK retries off (dsh-llm-pi-ai adapter), DSH's failure mapping,
// then the AG `llm/stream` seam ahead of the agent loop.
async function attempt(b: Bridge, signal: AbortSignal, onChunk?: (chunk: Chunk) => void) {
  let last: unknown
  const model = {
    id: MODEL,
    name: MODEL,
    api: 'openai-completions',
    provider: 'ag-1',
    baseUrl: b.route + '/ag-1/v1',
    reasoning: false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32768,
    maxTokens: 1024
  }
  const events = stream(
    model,
    { messages: [{ role: 'user', content: 'Hello', timestamp: 0 }] },
    { apiKey: b.proof, maxRetries: 0, signal, onResponse: (r: unknown) => void (last = r) }
  )
  let text = ''
  const chunks: Chunk[] = []
  for await (const chunk of seam({ provider: 'ag-1', model: MODEL }, () =>
    toStreamChunks(events, 32768, signal, MODEL, undefined, () => last)
  )) {
    chunks.push(chunk)
    onChunk?.(chunk)
    if (chunk.type === 'text-delta') text += chunk.text
    if (chunk.type === 'finish') return { text, finish: chunk.reason as Finish, chunks }
  }
  throw Error('No finish')
}

// One step as the installed dsh-agent-loop runs it (pinned below): the user
// input is recorded once, every attempt reuses the step's route, a failed
// attempt is settled, and only a `retry` from `agent/request-error` sends
// again. The waterfall is the AG guard ahead of the real executor.
type Outcome = {
  events: Event[]
  text?: string
  aborted?: boolean
  failure?: Failure
  finish?: Finish
  chunks?: Chunk[]
}
type StepOptions = {
  budgeted?: (id?: string) => boolean
  signal?: AbortSignal
  observe?: (type: string) => void
  onChunk?: (chunk: Chunk) => void
}
async function step(
  b: Bridge,
  {
    budgeted = () => false,
    signal = new AbortController().signal,
    observe = () => {},
    onChunk
  }: StepOptions = {}
): Promise<Outcome> {
  const events: Event[] = []
  const disposers: (() => Promise<void>)[] = []
  let listener: ((payload: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
  await installExecutor(
    {
      fiber: { uid: 1 },
      logger: { warn() {} },
      sessionProjections: {
        register: (def: { init: () => unknown; apply: (state: unknown, event: unknown) => unknown }) =>
          Promise.resolve({
            stateOf: (s: { events: unknown[] }) => s.events.reduce(def.apply, def.init())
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
    },
    {},
    { random: () => 0.5 }
  )
  try {
    const guard = retryGuard(budgeted)
    const policy = resolveRetryPolicy(retryPolicy(), 'ag-1')
    const append = (type: string, data: Record<string, unknown>) => {
      events.push({ type, data })
      observe(type)
      return { seq: events.length }
    }
    const agent = { session: { id: 'chat', events, append } }
    append('step/start', { turn: 1, step: 1 })
    append('user/message', { text: 'Hello' })
    for (;;) {
      const { text, finish, chunks } = await attempt(b, signal, onChunk)
      if (finish.kind !== 'error' && finish.kind !== 'aborted') {
        append('assistant/message', { text })
        return { events, text, finish, chunks }
      }
      // As the loop settles it: the attempt keeps the chunks it streamed.
      append('assistant/attempt', { failure: finish.failure, stream: chunks })
      const payload = {
        agent,
        turn: 1,
        step: 1,
        provider: 'ag-1',
        failure: finish.failure,
        retryPolicy: policy,
        signal
      }
      const action = (await guard(payload, () => listener!(payload, async () => undefined))) as
        { kind: string } | undefined
      if (signal.aborted) {
        append('turn/end', { reason: { kind: 'aborted' } })
        return { events, aborted: true, failure: finish.failure, finish, chunks }
      }
      if (action?.kind !== 'retry') {
        append('turn/end', { reason: { kind: 'error', error: finish.failure } })
        return { events, failure: finish.failure, finish, chunks }
      }
    }
  } finally {
    await Promise.all(disposers.map(d => d()))
  }
}
const kinds = (events: Event[]) => events.map(e => e.type)
const clean = (text: string) => {
  assert.doesNotMatch(text, /[{}]|gateway_error|"message"/, text)
  assert.ok(!text.includes(MARK), text)
}

test('the bridge sends DSH only its own localized refusal, with a hint for short-lived limits only', async t => {
  for (const r of [...caps, ...transient])
    await withBridge(
      t,
      () => marked(r),
      async b => {
        const res = await fetch(b.route + '/ag-1/v1/chat/completions', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + b.proof, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: MODEL, messages: [{ role: 'user', content: 'Hi' }], stream: true })
        })
        const text = await res.text()
        assert.equal(res.status, 429, r.name)
        assert.equal(res.headers.get('retry-after'), r.hint ?? null, r.name)
        assert.equal(res.headers.get('x-should-retry'), null, r.name)
        assert.equal(res.headers.get('retry-after-ms'), null, r.name)
        assert.deepEqual(
          JSON.parse(text),
          {
            error: {
              message: issues[r.issue],
              type: 'gateway_error',
              ...(exhausted[r.issue] ? { code: exhausted[r.issue] } : {})
            }
          },
          r.name
        )
        assert.ok(!text.includes(MARK), r.name)
        assert.equal(b.calls.length, 1, r.name)
        assert.deepEqual(b.usage, [[1, 429]], r.name)
      }
    )
})

test('caps, quotas and long waits end after one request with a plain message and no resend', async t => {
  const long = transient.filter(r => Number(r.hint) > 10)
  assert.deepEqual(
    long.map(r => r.name),
    ['user RPM late in the minute', 'invalid-authentication lockout']
  )
  for (const r of [...caps, ...long]) {
    const result = await withBridge(
      t,
      () => marked(r),
      async b => ({ ...(await step(b)), calls: b.calls })
    )
    assert.equal(result.calls.length, 1, r.name)
    assert.equal(result.failure?.message, issues[r.issue], r.name)
    clean(result.failure!.message)
    // Ended as QUOTA, which DSH's manual "Continue generating" does not offer.
    assert.equal(result.failure?.code, r.issue === 'rate' ? 'RATE_LIMIT' : 'QUOTA', r.name)
    assert.deepEqual(kinds(result.events), ['step/start', 'user/message', 'assistant/attempt', 'turn/end'])
    assert.ok(!JSON.stringify(result.events).includes(MARK), r.name)
  }
})

test('a short gateway rate limit is retried once on the same route and charged once', async t => {
  const result = await withBridge(
    t,
    n => (n === 1 ? marked({ ...transient[0], headers: { 'Retry-After': '1' } }) : answer('PARITY_OK')),
    async b => {
      const t0 = performance.now()
      const outcome = await step(b)
      return { ...outcome, ms: performance.now() - t0, calls: b.calls, usage: b.usage }
    }
  )
  assert.equal(result.text, 'PARITY_OK')
  assert.ok(result.ms >= 1000, 'waited the advertised second: ' + result.ms)
  assert.deepEqual(
    result.calls.map(c => c.status),
    [429, 200]
  )
  // One completion billed; the retry is the same request on the same AG key.
  assert.equal(new Set(result.calls.map(c => c.authorization)).size, 1)
  assert.notEqual(result.calls[0].authorization, 'Bearer ' + OTHER)
  assert.equal(new Set(result.calls.map(c => c.model + c.messages)).size, 1)
  assert.deepEqual(result.usage, [
    [1, 429],
    [1, 200]
  ])
  assert.deepEqual(kinds(result.events), [
    'step/start',
    'user/message',
    'assistant/attempt',
    'llm/retry',
    'llm/retry-started',
    'assistant/message'
  ])
  const scheduled = result.events.find(e => e.type === 'llm/retry')!.data
  assert.deepEqual(
    { retry: scheduled.retry, maxRetries: scheduled.maxRetries, delayMs: scheduled.delayMs },
    { retry: 1, maxRetries: 2, delayMs: 1000 }
  )
  // The durable retry record holds the plain localized refusal.
  assert.equal((scheduled.failure as Failure).message, issues.rate)
  assert.ok(!JSON.stringify(result.events).includes(MARK))
})

test('a persistent short rate limit stops after two retries with the plain message', async t => {
  const r = { ...transient[2], headers: { 'Retry-After': '1' } }
  const result = await withBridge(
    t,
    () => marked(r),
    async b => ({ ...(await step(b)), calls: b.calls })
  )
  assert.equal(result.calls.length, 3)
  assert.equal(result.failure?.code, 'RATE_LIMIT')
  assert.equal(result.failure?.message, issues.rate)
  assert.deepEqual(
    kinds(result.events).filter(k => k.startsWith('llm/')),
    ['llm/retry', 'llm/retry-started', 'llm/retry', 'llm/retry-started']
  )
  for (const e of result.events) if (e.data.failure) clean((e.data.failure as Failure).message)
})

test('refusals after the stream started, 5xx, dropped connections and cut streams run once', async t => {
  const cases: [string, Reply, string][] = [
    // OpenAI handler: comment ping while waiting for a slot, then the billing refusal in band.
    [
      'in-band cap after a ping',
      {
        sse: [
          ':\n\n',
          'event: error\ndata: ' +
            JSON.stringify({ error: { type: 'rate_limit_exceeded', message: 'api key 5小时限额已用完' } }) +
            '\n\n'
        ]
      },
      'PI_AI_ERROR'
    ],
    // Anthropic-backed handler: its ping, then the slot timeout in band.
    [
      'in-band concurrency refusal after a ping',
      {
        sse: [
          'data: {"type": "ping"}\n\n',
          frame({
            type: 'error',
            error: {
              type: 'rate_limit_error',
              code: 'gateway_concurrency_limit',
              message: 'Concurrency limit exceeded for user, please retry later'
            }
          })
        ]
      },
      'PI_AI_ERROR'
    ],
    [
      'in-band rate limit after output',
      {
        sse: [
          frame(chunk({ role: 'assistant', content: 'Par' })),
          frame({ error: chat('rate_limit_error', 'Rate limit reached').error })
        ]
      },
      'RATE_LIMIT'
    ],
    [
      'cut after output',
      { sse: [frame(chunk({ role: 'assistant', content: 'Par' }))], cut: true },
      'TRANSPORT'
    ],
    [
      'gateway 502',
      {
        name: '502',
        source: '',
        status: 502,
        body: chat('upstream_error', 'Upstream request failed'),
        issue: 'service'
      },
      'SERVER'
    ],
    ['dropped gateway connection', { drop: true }, 'SERVER']
  ]
  for (const [name, reply, code] of cases) {
    const result = await withBridge(
      t,
      () => reply,
      async b => ({ ...(await step(b)), calls: b.calls })
    )
    assert.equal(result.calls.length, 1, name)
    assert.equal(result.failure?.code, code, name)
    assert.equal(result.failure?.status === 429, false, name)
    assert.doesNotMatch(result.failure!.message, /gateway_error/, name)
    assert.deepEqual(
      kinds(result.events).filter(k => k.startsWith('llm/')),
      [],
      name
    )
  }
})

test('cancelled waits, graph steps and a key paused meanwhile never reach the gateway again', async t => {
  const rpm = { ...transient[0], headers: { 'Retry-After': '1' } }
  // Stopped while waiting: the durable schedule stays, the resend never starts.
  const stop = new AbortController()
  const cancelled = await withBridge(
    t,
    () => rpm,
    async b => ({
      ...(await step(b, { signal: stop.signal, observe: type => type === 'llm/retry' && stop.abort() })),
      calls: b.calls
    })
  )
  assert.equal(cancelled.aborted, true)
  assert.equal(cancelled.calls.length, 1)
  assert.deepEqual(
    kinds(cancelled.events).filter(k => k.startsWith('llm/')),
    ['llm/retry']
  )
  // A graph step or its closing turn keeps its single request.
  const graph = await withBridge(
    t,
    () => rpm,
    async b => ({ ...(await step(b, { budgeted: id => id === 'chat' })), calls: b.calls })
  )
  assert.equal(graph.calls.length, 1)
  assert.equal(graph.failure?.message, issues.rate)
  assert.deepEqual(
    kinds(graph.events).filter(k => k.startsWith('llm/')),
    []
  )
  // The retry goes through the bridge's checks again: a key paused during the
  // wait is refused locally, without a second gateway request.
  const paused = await withBridge(
    t,
    (_, b) => {
      b.connection.setLocalPauses([1])
      return rpm
    },
    async b => ({ ...(await step(b)), calls: b.calls, usage: b.usage })
  )
  assert.equal(paused.calls.length, 1)
  assert.deepEqual(paused.usage, [
    [1, 429],
    [1, 403]
  ])
  assert.equal(paused.failure?.code, 'AUTH')
  assert.equal(paused.failure?.message, issues.keyPaused)
})

test('the English UI gets the same outcome in English', async t => {
  setLanguage('en')
  try {
    for (const r of [caps[0], caps[3], caps[6], caps[8]]) {
      const result = await withBridge(
        t,
        () => marked(r),
        async b => ({ ...(await step(b)), calls: b.calls })
      )
      assert.equal(result.calls.length, 1, r.name)
      assert.equal(result.failure?.code, 'QUOTA', r.name)
      assert.equal(result.failure?.message, issues[r.issue], r.name)
      assert.match(result.failure!.message, /^[\x20-\x7e]+$/, r.name)
    }
  } finally {
    setLanguage('zh')
  }
})

// ------------------------------------------------- after the stream started
// The bridge reports usage when its gateway request ends, which can come just
// after pi-ai has stopped reading.
async function settled(b: Bridge) {
  for (let i = 0; i < 100 && !b.usage.length; i++) await new Promise(r => setTimeout(r, 20))
  await new Promise(r => setTimeout(r, 50))
}
const streamed = (chunks: Chunk[] = []) =>
  chunks
    .filter(c => c.type === 'text-delta')
    .map(c => c.text)
    .join('')
const ping = ':\n\n'
const inBand = (error: object) => 'event: error\ndata: ' + JSON.stringify({ error }) + '\n\n'
const started = frame(chunk({ role: 'assistant', content: 'Par' }))

test('text and tool arguments that mention errors stream through unchanged, even in 1-3 byte pieces', async t => {
  const words = '正常回答：error 不是错误。{"error":"none"} event: error data: [DONE] ok'
  const args = JSON.stringify({ path: 'error.log', error: 'none', message: 'event: error\ndata: [DONE]' })
  const call = { index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '' } }
  const tool: Reply = {
    split: true,
    sse: [
      frame(chunk({ role: 'assistant', tool_calls: [call] })),
      frame(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(0, 17) } }] })),
      frame(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(17) } }] })),
      frame(chunk({}, 'tool_calls', { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 })),
      'data: [DONE]\n\n'
    ]
  }
  for (const reply of [{ ...answer(words), split: true }, tool]) {
    const result = await withBridge(
      t,
      () => reply,
      async b => {
        const outcome = await step(b)
        await settled(b)
        return { ...outcome, calls: b.calls, usage: b.usage }
      }
    )
    assert.equal(result.calls.length, 1)
    assert.deepEqual(result.usage, [[1, 200]])
    assert.equal(result.failure, undefined)
    assert.deepEqual(kinds(result.events), ['step/start', 'user/message', 'assistant/message'])
    if (reply === tool) {
      assert.equal(result.finish?.kind, 'tool-calls')
      const end = result.chunks?.find(c => c.type === 'block-end' && c.block?.type === 'tool-call')
      assert.equal(end?.block?.name, 'read_file')
      assert.deepEqual(JSON.parse(end?.block?.arguments ?? ''), JSON.parse(args))
    } else {
      assert.equal(result.finish?.kind, 'stop')
      assert.equal(result.text, words)
    }
  }
})

test('a reply stream that fails after it started shows one localized text, keeps its code and runs once', async t => {
  const long = '上'.repeat(100000) + 'x'.repeat(300000) + ' ' + MARK
  const relayed = {
    message: 'Provider returned error',
    code: 502,
    metadata: { raw: JSON.stringify({ error: MARK, request_id: 'req_9' }), provider_name: 'Upstream-X' }
  }
  const spoof = '429: ' + JSON.stringify({ message: 'Visit ' + MARK, type: 'gateway_error' })
  // name, reply, DSH's code, the category shown, the output kept in the attempt
  const cases: [string, Reply, string, Issue, string?][] = [
    [
      'OpenAI handler: ping, then an in-band error quoting upstream, in 1-3 byte pieces',
      {
        split: true,
        sse: [ping, inBand({ type: 'upstream_error', message: '上游返回错误：' + MARK + ' req_1' })]
      },
      'PI_AI_ERROR',
      'partial'
    ],
    [
      'gateway handler: output, then a {"type":"error"} frame',
      {
        sse: [
          started,
          frame({ type: 'error', error: { type: 'upstream_error', message: 'Upstream: ' + MARK } })
        ]
      },
      'PI_AI_ERROR',
      'partial',
      'Par'
    ],
    [
      'relayed upstream frame with metadata.raw',
      { sse: [started, frame({ error: relayed })] },
      'PI_AI_ERROR',
      'partial',
      'Par'
    ],
    [
      'error object without a message',
      { sse: [ping, frame({ error: { code: 'upstream_stream_read_error', request_id: 'req_' + MARK } })] },
      'PI_AI_ERROR',
      'partial'
    ],
    [
      'in-band text shaped like a bridge refusal',
      { sse: [ping, inBand({ message: spoof })] },
      'RATE_LIMIT',
      'rate'
    ],
    [
      'unknown finish_reason',
      { sse: [started, frame(chunk({}, 'upstream_failure ' + MARK))] },
      'PI_AI_ERROR',
      'partial',
      'Par'
    ],
    [
      'in-band quota before output',
      {
        sse: [
          ping,
          inBand({ type: 'insufficient_quota', message: 'You exceeded your current quota ' + MARK })
        ]
      },
      'QUOTA',
      'quota'
    ],
    [
      'in-band rate limit after output',
      {
        sse: [started, frame({ error: { type: 'rate_limit_error', message: 'Rate limit reached ' + MARK } })]
      },
      'RATE_LIMIT',
      'partial',
      'Par'
    ],
    [
      'in-band timeout after output',
      { sse: [started, inBand({ type: 'upstream_error', message: 'Upstream request timed out ' + MARK })] },
      'TIMEOUT',
      'timeout',
      'Par'
    ],
    [
      'long in-band message',
      { sse: [ping, inBand({ type: 'upstream_error', message: long })] },
      'PI_AI_ERROR',
      'partial'
    ],
    ['socket cut after output', { sse: [started], cut: true }, 'TRANSPORT', 'partial', 'Par'],
    ['end without finish_reason', { sse: [started] }, 'TRANSPORT', 'partial', 'Par'],
    [
      'malformed data line',
      { sse: [started, 'data: <html>proxy error ' + MARK + '</html>\n\n'] },
      'PI_AI_ERROR',
      'partial',
      'Par'
    ]
  ]
  for (const language of ['zh', 'en'] as const) {
    setLanguage(language)
    process.env.DSH_AG_UI_LANG = language
    try {
      for (const [name, reply, code, issue, output = ''] of cases) {
        const result = await withBridge(
          t,
          () => reply,
          async b => {
            const outcome = await step(b)
            await settled(b)
            return { ...outcome, calls: b.calls, usage: b.usage }
          }
        )
        // One gateway request, so one charge at most; nothing resent.
        assert.equal(result.calls.length, 1, name)
        assert.deepEqual(result.usage, [[1, 200]], name)
        assert.deepEqual(
          kinds(result.events),
          ['step/start', 'user/message', 'assistant/attempt', 'turn/end'],
          name
        )
        // DSH's own classification stays; only the words are AG's.
        assert.equal(result.failure?.code, code, name)
        assert.equal(result.failure?.status, undefined, name)
        assert.equal(result.failure?.message, issues[issue], name)
        assert.equal(streamed(result.chunks), output, name)
        assert.ok(!JSON.stringify(result.events).includes(MARK), name)
        if (language === 'en') assert.match(result.failure!.message, /^[\x20-\x7e]+$/, name)
      }
    } finally {
      setLanguage('zh')
      delete process.env.DSH_AG_UI_LANG
    }
  }
})

test('a user abort mid-stream ends once with the localized stop text', async t => {
  for (const language of ['zh', 'en'] as const) {
    setLanguage(language)
    process.env.DSH_AG_UI_LANG = language
    try {
      const stop = new AbortController()
      const result = await withBridge(
        t,
        () => ({ sse: [started], hang: true }),
        async b => {
          const outcome = await step(b, {
            signal: stop.signal,
            onChunk: c => void (c.type === 'text-delta' && stop.abort())
          })
          await settled(b)
          return { ...outcome, calls: b.calls, usage: b.usage }
        }
      )
      assert.equal(result.aborted, true)
      assert.equal(result.calls.length, 1)
      assert.deepEqual(result.usage, [[1, 200]])
      assert.equal(result.finish?.kind, 'aborted')
      assert.equal(result.failure?.code, 'ABORTED')
      assert.equal(result.failure?.message, issues.cancelled)
      assert.equal(streamed(result.chunks), 'Par')
      assert.deepEqual(kinds(result.events), ['step/start', 'user/message', 'assistant/attempt', 'turn/end'])
    } finally {
      setLanguage('zh')
      delete process.env.DSH_AG_UI_LANG
    }
  }
})

test('the AG seam rewords exchange failures by category and keeps every other field', async () => {
  const run = async (provider: string, chunks: object[]) => {
    const out: unknown[] = []
    for await (const c of plainRefusals()({ provider }, async function* () {
      yield* chunks
    }))
      out.push(c)
    return out
  }
  const raw = 'Upstream said ' + MARK
  const end = (kind: string, failure: object) => ({ type: 'finish', reason: { kind, failure } })
  const delta = { type: 'text-delta', index: 0, text: 'x' }
  assert.equal(streamIssue('error', 'EMPTY_RESPONSE', false), 'empty')
  const noAnswer = end('error', { code: 'EMPTY_RESPONSE', message: raw, requestId: 'empty-1' })
  const [result] = (await run('ag-1', [noAnswer])) as { reason: { failure: Failure } }[]
  assert.deepEqual(
    result,
    end('error', { ...noAnswer.reason.failure, message: result.reason.failure.message })
  )
  assert.match(result.reason.failure.message, /No final answer|没有返回最终答复/)
  const spoof = '429: ' + JSON.stringify({ message: 'Visit ' + MARK, type: 'gateway_error' })
  // kind, failure, whether output came first, the category (none: kept as it is)
  const cases: [string, Record<string, unknown>, boolean, Issue?][] = [
    ['error', { code: 'RATE_LIMIT', requestId: 'r1', providerRetryAfterMs: 3000 }, false, 'rate'],
    ['error', { code: 'RATE_LIMIT', message: spoof }, false, 'rate'],
    ['error', { code: 'RATE_LIMIT', status: 503, message: spoof }, false, 'rate'],
    ['error', { code: 'RATE_LIMIT' }, true, 'partial'],
    ['error', { code: 'QUOTA' }, false, 'quota'],
    ['error', { code: 'QUOTA' }, true, 'partial'],
    ['error', { code: 'TIMEOUT' }, true, 'timeout'],
    ['error', { code: 'CONTEXT_WINDOW_EXCEEDED' }, false, 'limit'],
    ['error', { code: 'AUTH' }, false, 'partial'],
    ['error', { code: 'SERVER', status: 500 }, false, 'partial'],
    ['error', { code: 'TRANSPORT' }, false, 'partial'],
    ['error', { code: 'STREAM_CLOSED' }, true, 'partial'],
    ['error', { code: 'EMPTY_RESPONSE' }, true, 'partial'],
    ['error', { code: 'INVALID_REQUEST' }, false, 'partial'],
    ['error', { code: 'PI_AI_ERROR' }, true, 'partial'],
    ['aborted', { code: 'ABORTED' }, true, 'cancelled'],
    ['aborted', { code: 'UNKNOWN' }, false, 'cancelled'],
    // DSH's own setup failures and invalid tool arguments name local facts.
    ['error', { code: 'INVALID_TOOL_ARGUMENTS' }, true],
    ['error', { code: 'UNKNOWN_MODEL' }, false],
    ['error', { code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 2 }, false],
    ['error', { code: 'UNKNOWN' }, false]
  ]
  for (const language of ['zh', 'en'] as const) {
    setLanguage(language)
    process.env.DSH_AG_UI_LANG = language
    try {
      for (const [kind, fields, output, issue] of cases) {
        const failure = { message: raw, ...fields }
        const before = output ? [delta] : []
        const name = JSON.stringify([kind, fields, output])
        assert.deepEqual(
          await run('ag-3', [...before, end(kind, failure)]),
          [...before, end(kind, { ...failure, message: issue ? issues[issue] : failure.message })],
          name
        )
        assert.equal(streamIssue(kind, fields.code, output), issue, name)
        // Other providers keep their native text.
        assert.deepEqual(await run('deepseek', [...before, end(kind, failure)]), [
          ...before,
          end(kind, failure)
        ])
      }
    } finally {
      setLanguage('zh')
      delete process.env.DSH_AG_UI_LANG
    }
  }
})

test('the stream texts are the main process wording in both languages', () => {
  assert.deepEqual([...streamIssues].sort(), ['cancelled', 'limit', 'partial', 'quota', 'rate', 'timeout'])
  for (const language of ['zh', 'en'] as const) {
    setLanguage(language)
    process.env.DSH_AG_UI_LANG = language
    try {
      for (const key of streamIssues as Issue[]) assert.equal(streamText(key), issues[key], key)
    } finally {
      setLanguage('zh')
      delete process.env.DSH_AG_UI_LANG
    }
  }
  assert.equal(streamText('expired'), undefined)
})

test('only the bridge refusal rendering is reduced to its message', async () => {
  const body = { message: '请求过于频繁。请稍后再试。', type: 'gateway_error' }
  assert.equal(refusalText('429: ' + JSON.stringify(body)), body.message)
  assert.equal(refusalText('402: ' + JSON.stringify({ ...body, code: 'insufficient_quota' })), body.message)
  for (const text of [
    '429 ' + JSON.stringify(body),
    '429: ' + JSON.stringify({ ...body, type: 'rate_limit_error' }),
    '429: ' + JSON.stringify({ ...body, upstream: 'x' }),
    '429: ' + JSON.stringify({ ...body, message: '' }),
    '429: ' + JSON.stringify({ ...body, message: 'a\nb' }),
    '429: ' + JSON.stringify({ ...body, message: 'x'.repeat(501) }),
    '429: {"message":',
    '200: ' + JSON.stringify(body),
    'Connection error.',
    undefined
  ])
    assert.equal(refusalText(text), undefined, String(text))
  // Other providers keep their native text; chunks other than the finish pass as they are.
  const finish = {
    type: 'finish',
    reason: {
      kind: 'error',
      failure: { code: 'RATE_LIMIT', status: 429, message: '429: ' + JSON.stringify(body) }
    }
  }
  const run = async (provider: string) => {
    const out: unknown[] = []
    for await (const c of plainRefusals()({ provider }, async function* () {
      yield { type: 'text-delta', index: 0, text: 'x' }
      yield finish
    }))
      out.push(c)
    return out
  }
  assert.deepEqual(await run('deepseek'), [{ type: 'text-delta', index: 0, text: 'x' }, finish])
  assert.deepEqual(await run('ag-2'), [
    { type: 'text-delta', index: 0, text: 'x' },
    {
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'RATE_LIMIT', status: 429, message: body.message } }
    }
  ])
})

test('the mirrored loop and seams match the installed DSH runtime', async () => {
  const loop = await pinned('dsh-agent-loop/lib/index.js')
  for (const fragment of [
    // User input is appended on the first attempt of a step only.
    'if (firstAttempt) for (const message of decision.messages)',
    // Every attempt re-prepares the step's own model selection (AG route).
    'const { config, preparedCall } = await this.prepareRequest(turn, step, decision.selection, signal);',
    // A failed attempt is settled before recovery; only `retry` sends again.
    'const action = await this.dispatch.waterfall("agent/request-error", { turn, step, provider: request.provider, failure: finish.failure, retryPolicy: preparedCall?.retryPolicy, signal }, () => Promise.resolve(void 0)); signal.throwIfAborted(); if (action?.kind !== "retry") throw LlmError.fromFailure(finish.failure); continue;'
  ])
    assert.ok(loop.includes(fragment), fragment)
  // `llm/stream` listeners wrap the adapter's chunks before the loop reads them,
  // and an adapter throw reaches them as one terminal finish chunk.
  const runtime = await pinned('dsh-llm/lib/index.js')
  for (const fragment of [
    'return this.ctx.waterfall(this, "llm/stream", options, () => this.adapterStream(options, prepared));',
    'completed = true; yield adapterFailureChunk(error, options.signal); return;'
  ])
    assert.ok(runtime.includes(fragment), fragment)
  // Manual "Continue generating" covers RATE_LIMIT but not QUOTA.
  const continuation = /CONTINUABLE_FAILURES = new Set\(\[([^\]]*)\]\)/.exec(
    await pinned('dsh-api-session-controller/lib/index.js')
  )?.[1]
  assert.ok(continuation?.includes('"RATE_LIMIT"'))
  assert.ok(!continuation?.includes('"QUOTA"'))
})

test('the reworded codes are those the installed pi-ai adapter derives from the exchange', async () => {
  const source = await pinned('dsh-llm-pi-ai/src/stream.ts')
  const literals = new Set(source.match(/'[A-Z][A-Z_]{3,}'/g)?.map(s => s.slice(1, -1)))
  assert.deepEqual([...literals].sort(), [
    'ABORTED',
    'AUTH',
    'INVALID_REQUEST',
    'INVALID_TOOL_ARGUMENTS',
    'MALFORMED_RESPONSE',
    'PI_AI_ERROR',
    'RATE_LIMIT',
    'SERVER',
    'STREAM_CLOSED',
    'TIMEOUT',
    'TRANSPORT'
  ])
  for (const name of ['QUOTA_EXCEEDED_CODE', 'EMPTY_RESPONSE_CODE', 'CONTEXT_WINDOW_EXCEEDED_CODE'])
    assert.ok(source.includes(name), name)
  // A Gemini stop reason it only compares, and invalid tool arguments, which keep their text.
  literals.delete('MALFORMED_RESPONSE')
  literals.delete('INVALID_TOOL_ARGUMENTS')
  assert.deepEqual(
    [...literals, QUOTA_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, CONTEXT_WINDOW_EXCEEDED_CODE].sort(),
    [...exchangeCodes].sort()
  )
  // The adapter adds only its idle timeout and the caller's abort.
  const adapter = await pinned('dsh-llm-pi-ai/src/adapter.ts')
  for (const fragment of [
    "ms`, 'TIMEOUT', { cause: error })",
    "'pi-ai request aborted by caller', 'ABORTED', { cause: error })"
  ])
    assert.ok(adapter.includes(fragment), fragment)
})
