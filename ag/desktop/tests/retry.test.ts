// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { retryHint } from '../src/main/native.ts'
import { retryGuard, refusedBeforeAcceptance } from '../runtime/ag-ui/retry.mjs'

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

test('the legacy SDK worker stays single-attempt', async () => {
  // Its loopback answers 429 for its own exhausted step budget.
  const worker = await readFile(new URL('../runtime/worker.mjs', import.meta.url), 'utf8')
  assert.equal(worker.split("retryPolicy: { mode: 'normal', maxRetries: 0 }").length, 2)
})

test('the guard leaves other providers and failure codes to their own native policies', async () => {
  const guard = retryGuard(() => true)
  const next = async () => 'native'
  const marked = { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 2000 }
  const signal = new AbortController().signal
  const agent = { session: { id: 'graph-step' } }
  assert.equal(await guard({ provider: 'deepseek', failure: marked, agent, signal }, next), 'native')
  assert.equal(await guard({ provider: 'ag-01', failure: marked, agent, signal }, next), 'native')
  assert.equal(
    await guard({ provider: 'ag-2', failure: { code: 'CONTEXT_WINDOW_EXCEEDED' }, agent, signal }, next),
    'native'
  )
  assert.equal(await guard({ provider: 'ag-2', failure: marked, agent, signal }, next), undefined)
  for (const wait of [0, -1, 10001, Infinity, NaN, undefined])
    assert.equal(refusedBeforeAcceptance({ ...marked, providerRetryAfterMs: wait }), false, String(wait))
  assert.equal(refusedBeforeAcceptance({ ...marked, providerRetryAfterMs: 10000 }), true)
  assert.equal(refusedBeforeAcceptance({ ...marked, status: 503 }), false)
})

test("installed pi-ai reports a pre-acceptance refusal only for the marked bridge 429", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/retry.test.ts:112 | Private installed toStreamChunks via source compilation and loopback adapter. Needs complete public adapter stream; public guard/executor cases recovered separately.")
})
