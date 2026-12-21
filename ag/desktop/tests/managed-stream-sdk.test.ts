// Explicit offline integration fixture. Run alone with --permission (no network),
// --test-isolation=none and AG_MANAGED_TEST_RUNTIME pointing to desktop/.tmp-runtime.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { managedRetryPolicy } from '../src/main/managed/stream/index.ts'
import { chunk, data, done, fixture, request, response, sentinel } from './managed-stream-fixture.ts'

const runtime = process.env.AG_MANAGED_TEST_RUNTIME
test(
  'pinned PiAiAdapter, pi-ai and OpenAI decoder with an in-memory HTTP bridge',
  { skip: !runtime },
  async t => {
    assert.ok(process.permission && !process.permission.has('net'))
    const modules = join(runtime!, 'node_modules')
    const hashes = {
      '@deepseek-ai/dsh-llm-pi-ai/lib/index.js':
        'ed9e91ce1ee502cf9838a6ccd9dc718fe9ec46b49d99eeb3134135e14b19e83d',
      '@earendil-works/pi-ai/dist/api/openai-completions.js':
        '528d9347477e0362545abf35a84a59bb8f5e74d3627011564f77b67f28c12a1c',
      'openai/core/streaming.mjs': 'd67e6405767b3b460294891cb854a532f2f4a6bccc19e93b1ace7f2819929f00'
    }
    for (const [name, pin] of Object.entries(hashes))
      assert.equal(
        createHash('sha256')
          .update(readFileSync(join(modules, name)))
          .digest('hex'),
        pin
      )
    const bundle = pathToFileURL(realpathSync(join(modules, '@deepseek-ai/dsh-llm-pi-ai/lib/index.js'))).href
    // Same in-process resolver seam as stream-chain. No change to the installed bundle.
    const hook = registerHooks({
      load(url, context, next) {
        const loaded = next(url, context)
        if (url !== bundle) return loaded
        const source =
          typeof loaded.source === 'string'
            ? loaded.source
            : Buffer.from(loaded.source as Uint8Array).toString('utf8')
        return { ...loaded, source: source + '\nexport {resolveProfiles as fixtureProfiles};\n' }
      }
    })
    t.after(() => hook.deregister())
    const endpoint = 'http://127.0.0.1:1/v1'
    const token = 'synthetic-only'
    const answer =
      ': ping\r\n\r\n' +
      data({ type: 'ping' }) +
      chunk({ reasoning_content: '分析', content: '回答🙂' }) +
      chunk({
        tool_calls: [
          { index: 0, type: 'function', id: 'call_a', function: { name: 'lookup', arguments: '{"x":' } }
        ]
      }) +
      chunk({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, 'tool_calls') +
      data({
        choices: [],
        usage: {
          prompt_tokens: 21,
          completion_tokens: 34,
          total_tokens: 55,
          prompt_tokens_details: { cached_tokens: 3 },
          cost: sentinel
        }
      }) +
      done
    const legacy =
      chunk({ function_call: { name: 'lookup', arguments: '{"x":' } }) +
      chunk({ function_call: { arguments: '1}' } }, 'function_call') +
      done
    const failures = [
      () => response(JSON.stringify({ code: 'MANAGED_PIN_LOCKED' }), 429, 'application/json'),
      () =>
        response(
          JSON.stringify({ error: { code: 'MANAGED_ACCESS_UNAVAILABLE', message: sentinel } }),
          503,
          'application/json'
        ),
      () => response(chunk({ content: 'prefix' }) + 'event: error\n' + data({ error: { message: sentinel } }))
    ]
    let f = fixture(() => response(answer))
    let attempts = 0
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      attempts++
      const req = new Request(input, init)
      if (
        req.url !== endpoint + '/chat/completions' ||
        req.headers.get('authorization') !== 'Bearer ' + token ||
        attempts > 1
      )
        throw Error('unexpected SDK request')
      await f.chat(new Uint8Array(await req.arrayBuffer()), req.signal)
      return new Response(f.sink.text, { status: f.sink.status, headers: f.sink.headers })
    })
    const { PiAiAdapter, fixtureProfiles } = await import(bundle)
    const profiles = fixtureProfiles(
      {
        'ag-gateway': {
          apiKeyEnv: 'DSH_AG_ROUTE_TOKEN',
          api: 'openai-completions',
          baseURL: endpoint,
          retryPolicy: { ...managedRetryPolicy },
          streamIdleTimeoutMs: 90000,
          models: [{ id: request.model, input: ['text'], contextWindow: 32768, maxTokens: 4096 }]
        }
      },
      'deferred'
    )
    const adapter = new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: async () => token,
      auth: {
        credentials: { read: async () => undefined, list: async () => [] },
        authContext: { env: async () => undefined, fileExists: async () => false }
      },
      prepareHeaders: (_: unknown, h: unknown) => h
    })
    assert.equal(adapter.providerRetryPolicy('ag-gateway').maxRetries, 0)
    for (const make of [() => response(answer), () => response(legacy), ...failures]) {
      f = fixture(make)
      attempts = 0
      const events = []
      let threw = false
      try {
        for await (const event of adapter.stream({
          provider: 'ag-gateway',
          model: request.model,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
        }))
          events.push(event)
      } catch (error) {
        threw = true
        assert.ok(!String(error).includes(sentinel))
      }
      assert.equal(attempts, 1)
      assert.equal(f.calls.length, 1)
      assert.equal(f.s.released, 1)
      assert.ok(!JSON.stringify(events).includes(sentinel))
      const finish = events.find(e => e.type === 'finish')?.reason
      if (failures.includes(make)) {
        assert.ok(threw || finish?.failure)
        continue
      }
      assert.equal(finish?.kind, 'tool-calls')
      const tool = events.find(e => e.type === 'block-end' && e.block?.type === 'tool-call')?.block
      assert.equal(tool?.name, 'lookup')
      assert.deepEqual(JSON.parse(tool.arguments), { x: 1 })
      if (f.sink.text.includes('回答')) {
        assert.equal(
          events
            .filter(e => e.type === 'text-delta')
            .map(e => e.text)
            .join(''),
          '回答🙂'
        )
        assert.equal(
          events
            .filter(e => e.type === 'reasoning-delta')
            .map(e => e.text)
            .join(''),
          '分析'
        )
        const usage = events.find(e => e.type === 'usage')?.usage
        assert.deepEqual(
          [usage.inputTokens, usage.outputTokens, usage.totalTokens, usage.cacheReadTokens],
          [18, 34, 55, 3]
        )
      }
    }
  }
)
