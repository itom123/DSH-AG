// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { exhausted, retryHint } from '../src/main/native.ts'
import { errorFor, rejectResponse } from '../src/main/client.ts'
import { issues, Problem, type Issue } from '../src/shared.ts'
import { setLanguage } from '../src/i18n.ts'
import { plainRefusals, refusalText, streamIssue, streamIssues, streamText } from '../runtime/ag-ui/retry.mjs'
type Failure = { code: string; status?: number; providerRetryAfterMs?: number; message: string }
const MARK = 'UPSTREAM-RAW-7f3a'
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
async function refusal(response: Response, expected: Issue) {
  return rejectResponse(response).catch(error => {
    assert.ok(error instanceof Problem)
    assert.equal(error.code, expected)
    assert.equal(error.message, expected)
    return error.code
  })
}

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
  const [result] = await run('ag-1', [noAnswer]) as { reason: { failure: Failure } }[]
  assert.deepEqual(result, end('error', { ...noAnswer.reason.failure, message: result.reason.failure.message }))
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

test("real bridge and pinned pi-ai preserve a model context refusal but not an attachment 413", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:607 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("the bridge sends DSH only its own localized refusal, with a hint for short-lived limits only", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:633 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("caps, quotas and long waits end after one request with a plain message and no resend", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:667 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("a short gateway rate limit is retried once on the same route and charged once", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:689 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("a persistent short rate limit stops after two retries with the plain message", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:731 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("refusals after the stream started, 5xx, dropped connections and cut streams run once", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:748 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("cancelled waits, graph steps and a key paused meanwhile never reach the gateway again", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:827 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("the English UI gets the same outcome in English", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:876 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("text and tool arguments that mention errors stream through unchanged, even in 1-3 byte pieces", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:911 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("a reply stream that fails after it started shows one localized text, keeps its code and runs once", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:951 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("a user abort mid-stream ends once with the localized stop text", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:1088 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("the mirrored loop and seams match the installed DSH runtime", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:1250 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})

test("the reworded codes are those the installed pi-ai adapter derives from the exchange", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/rate-refusal.test.ts:1277 | Bundles installed stream.ts into data URL; full cases require real openNative loopback, public adapter and retry executor with fixture Host. No literal mapper substitute is equivalent.")
})
