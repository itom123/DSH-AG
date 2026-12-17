import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import test from 'node:test'
import { language, setLanguage } from '../src/i18n.ts'
import { issues, Problem } from '../src/shared.ts'
import { rejectResponse } from '../src/main/client.ts'
import { rejectCompletion } from '../src/main/native.ts'
import { updateSelectionAfterFailure } from '../src/main/workbench.ts'
import { group, open } from './stock-loop-fixture.ts'

const origin = 'https://api.getag.org'
const url = origin + '/v1/chat/completions'
type Wire = { id: string; status: number; headers: [string, string][]; body: string; expectConflict: boolean }
const raw = await readFile(new URL('./fixtures/ag-desktop-reasoning-conflict.json', import.meta.url))
assert.equal(createHash('sha256').update(raw).digest('hex'),
  'e321bf9adb066919a8b18b32e505f8568d7fef3332089a0357586aa880c448fe')
const samples: Wire[] = JSON.parse(raw.toString('utf8')).cases
const bind = () => ({ origin, signal: new AbortController().signal })
// No fetch. Only the transport's read-only response metadata is simulated.
function response(w: Wire, endpoint = url, redirected = false) {
  const res = new Response(w.body, { status: w.status, headers: w.headers })
  return Object.defineProperties(res, { url: { value: endpoint }, redirected: { value: redirected } })
}
async function reason(res: Response, source: 'request' | 'completion' = 'completion', direct = bind()) {
  return rejectResponse(res, source, direct).catch(e => {
    assert.ok(e instanceof Problem)
    return e.code
  })
}

test('personal refusal matches the two reserved AG shapes and preserves all nineteen controls', async () => {
  assert.equal(samples.length, 21)
  const accepted = []
  for (const w of samples) {
    const result = await reason(response(w))
    const original = await rejectResponse(response(w)).catch((e: Problem) => e.code)
    if (result === 'reasoningLimitConflict') accepted.push(w.id)
    assert.equal(result, w.expectConflict ? 'reasoningLimitConflict' : original, w.id)
    const models = [{ id: 'first', images: false }, { id: 'second', images: true }]
    const state = { model: 'second', models }
    updateSelectionAfterFailure(state, result)
    if (w.expectConflict) {
      assert.equal(state.model, 'second')
      assert.equal(state.models, models)
      assert.equal(original, 'model')
    } else if (result === 'expired' || result === 'model' || result === 'noGroup') {
      assert.equal(state.model, undefined)
      assert.deepEqual(state.models, [])
    }
  }
  assert.deepEqual(accepted, ['manual-minimum', 'selected-effort'])
})

test('reasoning refusal requires the direct personal binding and never masks an access or credit failure', async () => {
  const w = samples[1]
  const synthetic = { ...w, body: JSON.stringify({
    error: { ...JSON.parse(w.body).error, message: 'synthetic non-English diagnostic' }
  }) }
  assert.equal(await reason(response(synthetic)), 'reasoningLimitConflict')
  const incorrect = [
    reason(response(w), 'request'), reason(response(w, url, true)),
    reason(response(w, url + '?x=1')), reason(response(w, url.replace('api.getag.org', 'other.invalid'))),
    reason(response(w), 'completion', { ...bind(), origin: 'https://other.invalid' }),
    reason(response(w), 'completion', { origin, signal: AbortSignal.abort() }),
    ...[['Retry-After', '1'], ['X-Should-Retry', 'false'], ['Content-Type', 'application/json; charset=utf-8']]
      .map(([k,v]) => reason(response({ ...w, headers: [...w.headers, [k,v]] })))
  ]
  for (const result of await Promise.all(incorrect)) assert.notEqual(result, 'reasoningLimitConflict')
  for (const [message, expected] of [['DESKTOP_EXPIRED', 'expired'], ['insufficient balance', 'quota'],
    ['DESKTOP_GROUP_DENIED', 'noGroup']]) {
    assert.equal(await reason(response({ ...w, body: JSON.stringify({
      error: { ...JSON.parse(w.body).error, message }
    }) })), expected)
  }
})

const load = (name: string) => import(name)
const utils = new URL('../node_modules/@earendil-works/pi-ai/dist/utils/', import.meta.url)
async function bridge(w: Wire, stage: boolean) {
  let body = '', status = 0
  const headers = new Headers()
  const sink = {
    setHeader(k: string, v: string) { headers.set(k, v) },
    writeHead(n: number, added: Record<string,string>) {
      status = n
      for (const [k,v] of Object.entries(added)) headers.set(k,v)
    },
    end(data: string) { body = data }
  }
  await rejectCompletion(sink as unknown as ServerResponse, response(w), origin, bind().signal, stage)
  assert.equal(status, 400)
  assert.equal(headers.get('x-should-retry'), 'false')
  assert.equal(headers.get('retry-after'), null)
  assert.equal(headers.get('ag-desktop-error'), null)
  assert.deepEqual(JSON.parse(body), { error: { message: issues.reasoningLimitConflict, type: 'gateway_error' } })
  const { normalizeProviderError, formatProviderError } = await load(new URL('error-body.js', utils).href)
  const { isContextOverflow } = await load(new URL('overflow.js', utils).href)
  const { isContextWindowExceededError } = await load('@deepseek-ai/dsh-llm')
  const error = Object.assign(new Error('private transport failure'), { status, error: JSON.parse(body).error })
  const message = formatProviderError(normalizeProviderError(error))
  assert.ok(message.includes(issues.reasoningLimitConflict))
  assert.ok(!message.includes(JSON.parse(w.body).error.message))
  assert.ok(!isContextOverflow({ stopReason: 'error', errorMessage: message, usage: { input: 1, output: 0 } }, 32768))
  assert.ok(!isContextWindowExceededError(message))
  // Model the adapter's terminal HTTP 400. No private export or rewrite of
  // pi-ai. The real AG waterfall and public loop consume this failure.
  return { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_REQUEST', status, message } } }
}

for (const locale of ['zh', 'en'] as const) test('reasoning rejection stays terminal and local in ' + locale, async t => {
  const old = language()
  t.after(() => setLanguage(old))
  setLanguage(locale)
  assert.match(issues.reasoningLimitConflict, locale === 'en' ? /lower effort/ : /调低推理强度/)
  const a = await open(t, true, [group])
  const step = await bridge(samples[0], true)
  const normal = await bridge(samples[1], false)
  assert.deepEqual(step, normal)
  const { plainRefusals } = await load('../runtime/ag-ui/retry.mjs')
  for await (const chunk of plainRefusals(true)({ provider: group.provider }, async function* () { yield normal })) {
    assert.notEqual(chunk.reason.failure.message, issues.reasoningLimitConflict)
  }
  a.replies.push([normal])
  const end = await a.send()
  assert.equal(end.kind, 'error')
  assert.equal(end.error.code, 'INVALID_REQUEST')
  assert.equal(end.error.message, issues.reasoningLimitConflict)
  assert.equal(a.events('compaction/start').length, 0)
  assert.equal(a.summaries.length, 0)
  assert.equal(a.calls.length, 1)
  assert.deepEqual(a.effects, [])
})
