// AG source coverage only. Adapter mapping and native compaction stay held.
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import test from 'node:test'
import { rejectResponse } from '../src/main/client.ts'
import { bridgeCode, reject } from '../src/main/native.ts'
import { setLanguage } from '../src/i18n.ts'
import { issues, Problem } from '../src/shared.ts'
import { plainRefusals, retryGuard } from '../runtime/ag-ui/retry.mjs'

const diagnostic = 'synthetic-private-diagnostic'

test('AG bridge labels only explicit model-window refusals before output', async () => {
  try {
    for (const locale of ['en', 'zh'] as const) {
      setLanguage(locale)
      for (const status of [400, 413, 422]) {
        await assert.rejects(rejectResponse(Response.json({ error: {
          code: 'context_length_exceeded', message: diagnostic
        } }, { status })), (error: unknown) => error instanceof Problem && error.code === 'contextOverflow')
        let body = ''
        const sink = {
          headersSent: false,
          writeHead(actual: number) { assert.equal(actual, status) },
          end(value: string) { body = value }
        }
        // The recording response is a transport fixture; reject owns the JSON.
        reject(sink as ServerResponse, status, issues.contextOverflow, undefined,
          bridgeCode('contextOverflow', false, null))
        assert.deepEqual(JSON.parse(body), { error: {
          message: issues.contextOverflow, type: 'gateway_error', code: 'context_length_exceeded'
        } })
        assert.ok(!body.includes(diagnostic))
        assert.equal(bridgeCode('contextOverflow', true, null), undefined)
        assert.equal(bridgeCode('contextOverflow', false, 'false'), undefined)
      }
    }
  } finally {
    setLanguage('zh')
  }
})

test('AG reader rejects duplicate, malformed, oversized and non-JSON refusal evidence', async () => {
  const encoded = JSON.stringify({ error: { code: 'context_length_exceeded', message: diagnostic } })
  const damaged = Buffer.from(encoded)
  damaged[damaged.indexOf(diagnostic)] = 255
  for (const body of [
    '{"error":{"code":"quota","code":"context_length_exceeded"}}',
    '{"error":{"code":"quota","co\\u0064e":"context_length_exceeded"}}',
    damaged, encoded + ' '.repeat(65536), encoded.slice(0, -1)
  ]) {
    await assert.rejects(rejectResponse(new Response(body, {
      status: 400, headers: { 'content-type': 'application/json' }
    })), { code: 'model' })
  }
  await assert.rejects(rejectResponse(new Response(encoded, { status: 400 })), { code: 'model' })
})

test('AG stream seam preserves qualified context evidence and suppresses it after output', async () => {
  // This is a literal public failure input, not a simulated adapter mapper.
  const failure = {
    code: 'CONTEXT_WINDOW_EXCEEDED', status: 400,
    message: '400: {"type":"gateway_error","message":"Window full","code":"context_length_exceeded"}'
  }
  const finish = { type: 'finish', reason: { kind: 'error', failure } }
  for (const partial of [false, true]) {
    const stream = plainRefusals()({ provider: 'ag-1' }, async function* () {
      if (partial) yield { type: 'text-delta', text: 'already delivered' }
      yield finish
    })
    const chunks = []
    for await (const chunk of stream) chunks.push(chunk)
    const last = chunks.at(-1)
    assert.equal(last.reason.failure.code, partial ? 'INVALID_REQUEST' : failure.code)
    if (partial) assert.deepEqual(chunks[0], { type: 'text-delta', text: 'already delivered' })
    else assert.equal(last.reason.failure.message, 'Window full')
  }
})

test('AG retry guard delegates context recovery and blocks unsafe AG rate retries', async () => {
  let calls = 0
  const next = async () => { calls++; return 'delegated' }
  const guard = retryGuard(() => false)
  assert.equal(await guard({ provider: 'ag-1', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' } }, next), 'delegated')
  assert.equal(calls, 1)
  assert.equal(await guard({ provider: 'ag-1', failure: { code: 'RATE_LIMIT', status: 429 } }, next), undefined)
  assert.equal(await guard({ provider: 'ag-1', signal: AbortSignal.abort(), failure: {
    code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 1000
  } }, next), undefined)
  assert.equal(calls, 1)
})
