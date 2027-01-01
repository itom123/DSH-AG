// No listeners, network, subprocesses, workspace or real account. The error
// response and surface write are synthetic. Use the installed SDK's formatter,
// BOTH installed overflow recognizers and the actual DSH recovery listener.
import assert from 'node:assert/strict'
import type { ServerResponse } from 'node:http'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { errorFor, rejectResponse } from '../src/main/client.ts'
import { bridgeCode, reject } from '../src/main/native.ts'
import { setLanguage } from '../src/i18n.ts'
import { issues, Problem } from '../src/shared.ts'

const load = (name: string) => import(name)
const adapter = import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai') + '?context-refusal'
const hook = registerHooks({
  load(url, context, next) {
    const result = next(url, context)
    return url === adapter
      ? { ...result, source: String(result.source) + '\nexport { mapStopReason }' }
      : result
  }
})
const { mapStopReason } = await load(adapter).finally(() => hook.deregister())
const { isContextWindowExceededError } = await load('@deepseek-ai/dsh-llm')
const { BasicCompactionEngine } = await load('@deepseek-ai/dsh-compaction-basic')
const utils = new URL('../node_modules/@earendil-works/pi-ai/dist/utils/', import.meta.url)
const { formatProviderError, normalizeProviderError } = await load(new URL('error-body.js', utils).href)
const { isContextOverflow } = await load(new URL('overflow.js', utils).href)
const { plainRefusals, retryGuard } = await load('../runtime/ag-ui/retry.mjs')
const marker = 'synthetic-private-diagnostic'
const overflow = 'CONTEXT_WINDOW_EXCEEDED'
const code = 'context_length_exceeded'
const usage = { input: 20, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 21 }
const msg = { model: 'example', content: [], usage, stopReason: 'error' }

async function cleaned(reason: any, partial = false) {
  const stream = plainRefusals()({ provider: 'ag-1' }, async function* () {
    if (partial) yield { type: 'text-delta', text: 'already delivered' }
    yield { type: 'finish', reason }
  })
  for await (const chunk of stream) if (chunk.type === 'finish') return chunk.reason
  assert.fail('missing finish')
}

async function exchange(status: number, data: object, graph = false, advice: string | null = null) {
  const issue = await rejectResponse(Response.json(data, { status })).catch(error => {
    assert.ok(error instanceof Problem)
    return error.code
  })
  let body = ''
  const sink = {
    writeHead(actual: number) {
      assert.equal(status, actual)
    },
    end(bytes: string) {
      body = bytes
    }
  }
  reject(
    sink as unknown as ServerResponse,
    status,
    issues[issue],
    undefined,
    bridgeCode(issue, graph, advice)
  )
  assert.ok(!body.includes(marker))
  const error = Object.assign(new Error('refused'), { status, error: JSON.parse(body).error })
  const message = { ...msg, errorMessage: formatProviderError(normalizeProviderError(error)) }
  const raw = mapStopReason(message, 32768, { status, headers: {} })
  const result = await cleaned(raw)
  assert.ok(!JSON.stringify(result).includes(marker))
  return {
    issue,
    raw,
    result,
    pi: isContextOverflow(message, 32768),
    dsh: isContextWindowExceededError(message.errorMessage)
  }
}

test('only explicit HTTP model-window evidence survives AG redaction in both languages', async () => {
  try {
    for (const language of ['zh', 'en'] as const) {
      setLanguage(language)
      for (const status of [400, 413, 422]) {
        for (const error of [
          { code },
          { code: overflow, type: 'invalid_request_error', param: 'messages' },
          { type: code },
          { type: 'context_window_exceeded' }
        ]) {
          const body = { error: { ...error, message: marker } }
          assert.notEqual(errorFor(status, body, 'request'), 'contextOverflow')
          const x = await exchange(status, body)
          assert.equal(x.issue, 'contextOverflow')
          assert.ok(x.pi && x.dsh)
          assert.equal(x.result.failure.code, overflow)
          assert.equal(x.result.failure.message, issues.contextOverflow)
          assert.equal(x.result.failure.status, status)
          assert.equal((await cleaned(x.raw, true)).failure.code, 'INVALID_REQUEST')
        }
        for (const [graph, advice] of [
          [true, null],
          [false, 'false']
        ] as const) {
          const denied = await exchange(status, { error: { code } }, graph, advice)
          assert.notEqual(denied.result.failure.code, overflow)
        }
        for (const body of [
          {},
          { error: { message: code } },
          { error: { code: 'request_too_large' } },
          { error: { message: 'The input is too long for this model.' } },
          { error: { code, type: 'file_too_large' } },
          { error: { code, param: 'max_tokens' } },
          { error: { code, message: 'insufficient quota' } },
          { error: { code: code + '_sample' } },
          { error: { code }, reason: 'attachment' },
          { error: { code, details: marker } }
        ]) {
          const x = await exchange(status, body)
          if (status === 413) assert.ok(x.pi && !x.dsh, 'pi-ai alone treats any 413 as overflow')
          assert.notEqual(x.issue, 'contextOverflow')
          assert.notEqual(x.result.failure.code, overflow)
        }
      }
    }
  } finally {
    setLanguage('zh')
  }
  for (const status of [401, 402, 403, 404, 429, 500, 503]) {
    assert.notEqual((await exchange(status, { error: { code } })).result.failure.code, overflow)
  }
})

test('mixed, malformed, oversized and non-JSON refusals cannot initiate compaction', async () => {
  const encoded = JSON.stringify({ error: { code, message: marker } })
  const damaged = Buffer.from(encoded)
  damaged[damaged.indexOf(marker)] = 255
  for (const body of [
    '{"error":{"code":"quota","code":"context_length_exceeded"}}',
    '{"error":{"code":"quota","co\\u0064e":"context_length_exceeded"}}',
    damaged,
    encoded + ' '.repeat(65536),
    encoded.slice(0, -1)
  ]) {
    const response = new Response(body, { status: 400, headers: { 'content-type': 'application/json' } })
    await assert.rejects(rejectResponse(response), { code: 'model' })
  }
  await assert.rejects(rejectResponse(new Response(encoded, { status: 400 })), { code: 'model' })
  const truncated = mapStopReason({ ...msg, stopReason: 'length' }, 32768)
  assert.equal((await cleaned(truncated)).kind, 'max-tokens')
  assert.equal((await cleaned(mapStopReason({ ...msg, stopReason: 'aborted' }, 32768))).kind, 'aborted')
})

test('a sanitized refusal reaches native recovery once only after real surface progress and before stop', async () => {
  const { result } = await exchange(400, { error: { code } })
  const handlers = new Map<string, (...args: any[]) => any>()
  const agent = {
    session: {
      id: 'one',
      requestHeader: () => ({ config: { provider: 'ag-1', model: msg.model } }),
      surface: { replaceGeneration: 4 }
    }
  }
  const controller = new AbortController()
  let writes = 0
  BasicCompactionEngine.prototype._registerAutomaticCompaction.call({
    ctx: { on: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn) },
    config: {
      auto: true,
      modelPolicies: [],
      maxOverflowRetries: 1,
      maxTokens: 4096,
      summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 }
    },
    overflowAgents: new WeakMap(),
    overflowRetries: new WeakMap(),
    async compactIfNeeded(owner: unknown, trigger: string) {
      assert.equal(owner, agent)
      assert.equal(trigger, 'context-overflow')
      if (++writes > 1) agent.session.surface.replaceGeneration++
      return null
    }
  })
  const check = (failure: unknown) => {
    const event = {
      agent,
      config: { provider: 'ag-1' },
      reason: { kind: 'error', failure },
      signal: controller.signal
    }
    return retryGuard(() => false)(event, () => handlers.get('agent/request-finish')!(event, () => undefined))
  }
  assert.equal(
    await check((await exchange(413, { error: { code: 'request_too_large' } })).result.failure),
    undefined
  )
  assert.equal(writes, 0)
  assert.equal(await check(result.failure), undefined)
  assert.deepEqual(await check(result.failure), { kind: 'retry' })
  assert.equal(await check(result.failure), undefined)
  controller.abort()
  assert.equal(await check(result.failure), undefined)
  assert.equal(writes, 2)
})
