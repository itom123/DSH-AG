import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import type { IncomingMessage } from 'node:http'
import { createManagedStream, managedRetryPolicy } from '../src/main/managed/stream/index.ts'
import { managedChatHandler } from '../src/main/managed/stream/http.ts'
import {
  errorBody,
  MANAGED_ERROR_CODES,
  REVALIDATE,
  recommendedStatus
} from '../src/main/managed/stream/errors.ts'
import {
  Sink,
  binding,
  choices,
  request,
  image,
  json,
  data,
  chunk,
  done,
  valid,
  sentinel,
  response,
  fixture
} from './managed-stream-fixture.ts'

const generic = 'MANAGED_ACCESS_UNAVAILABLE'
const revoke = 'MANAGED_DEVICE_REVOKED'
function split(value: string, width = 1) {
  const bytes = Buffer.from(value)
  let at = 0
  return new ReadableStream<Uint8Array>(
    {
      pull(c) {
        if (at >= bytes.length) return c.close()
        c.enqueue(bytes.subarray(at, at + width))
        at += width
      }
    },
    { highWaterMark: 0 }
  )
}
const frames = (sink: Sink) =>
  sink.text
    .split('\n\n')
    .filter(x => x && !x.endsWith('[DONE]'))
    .map(x => JSON.parse(x.slice(6)))

test('one byte fragments, ping, CR/LF, genuine model prose, tool fragments and separate token counters', async () => {
  const content = '👩‍💻 余额 $9 MANAGED_DEVICE_REVOKED\n\nevent: error\ndata: [DONE]'
  const wire =
    '\uFEFF: hello\r\n\r\ndata: {"type": "ping"}\r\r' +
    'retry: 2\nid: ' +
    sentinel +
    '\nevent: message\n' +
    data({
      model: sentinel,
      id: sentinel,
      created: 404,
      system_fingerprint: sentinel,
      choices: [
        {
          delta: { role: 'assistant', reasoning_content: '看', content, owner: sentinel },
          logprobs: sentinel
        }
      ]
    }) +
    chunk({
      tool_calls: [
        {
          index: 0,
          id: 'call1',
          type: 'function',
          function: { name: 'lookup', arguments: '{"x":', cost: sentinel }
        }
      ]
    }) +
    chunk({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, 'tool_calls') +
    data({
      choices: [],
      usage: {
        prompt_tokens: 21,
        completion_tokens: 34,
        total_tokens: 55,
        cost: sentinel,
        prompt_tokens_details: { cached_tokens: 3, balance: sentinel },
        completion_tokens_details: { reasoning_tokens: 5 },
        owner: sentinel
      }
    }) +
    done +
    data({ error: { code: revoke } })
  for (const width of [1, 7, 65536]) {
    const f = fixture(() => response(split(wire, width)))
    const bytes = Buffer.from('  ' + JSON.stringify(request, null, 2) + '\n')
    const original = Buffer.from(bytes)
    const result = f.chat(bytes)
    bytes.fill(0)
    assert.ok((await result).ok)
    assert.equal(f.calls.length, 1)
    assert.deepEqual(Buffer.from(f.calls[0]!.request.body!), original)
    assert.equal(f.calls[0]!.request.accept, 'text/event-stream')
    assert.equal(f.s.released, 1)
    assert.deepEqual(f.hints, [])
    assert.equal(f.sink.status, 200)
    assert.deepEqual(Object.keys(f.sink.headers).sort(), [
      'cache-control',
      'content-type',
      'x-content-type-options',
      'x-should-retry'
    ])
    assert.equal(f.sink.headers['x-should-retry'], 'false')
    assert.equal(f.sink.headers['cache-control'], 'private, no-store')
    assert.ok(!JSON.stringify([f.sink.headers, f.sink.text]).includes(sentinel))
    assert.ok(f.sink.text.endsWith(done))
    const out = frames(f.sink)
    assert.equal(out.length, 4)
    assert.equal(out[0].model, request.model)
    assert.equal(out[0].id, out[3].id)
    assert.equal(out[0].choices[0].delta.content, content)
    assert.equal(out[0].choices[0].delta.reasoning_content, '看')
    assert.equal(out[1].choices[0].delta.tool_calls[0].function.arguments, '{"x":')
    assert.equal(out[2].choices[0].delta.tool_calls[0].function.arguments, '1}')
    assert.deepEqual(out[3].usage, {
      prompt_tokens: 21,
      completion_tokens: 34,
      total_tokens: 55,
      prompt_tokens_details: { cached_tokens: 3 },
      completion_tokens_details: { reasoning_tokens: 5 }
    })
  }
})

test('legacy function_call is carried as one split pi-ai tool without rewriting arguments', async () => {
  const f = fixture(() =>
    response(
      chunk({ function_call: { name: 'f', arguments: '{"a"' } }) +
        chunk({ function_call: { arguments: ':4}' } }, 'function_call')
    )
  )
  assert.ok((await f.chat()).ok)
  const [a, b] = frames(f.sink).map(x => x.choices[0].delta.tool_calls[0])
  assert.equal(a.id, b.id)
  assert.equal(a.function.arguments + b.function.arguments, '{"a":4}')
  assert.ok(f.sink.text.endsWith(done))
})

for (const code of MANAGED_ERROR_CODES)
  test('exact machine code ' + code + ' is a hint only', async () => {
    for (const stream of [false, true]) {
      const f = fixture(() =>
        stream
          ? response(
              'event: error\n' +
                data({ error: { code, type: 'permission_error', message: sentinel } }) +
                valid
            )
          : response(JSON.stringify({ code, message: code }), recommendedStatus(code), 'application/json')
      )
      assert.deepEqual(await f.chat(), { ok: false, code })
      assert.equal(f.sink.status, stream ? 200 : recommendedStatus(code))
      assert.equal(f.sink.text, stream ? 'data: ' + errorBody(code) + '\n\n' : errorBody(code))
      assert.deepEqual(
        f.hints,
        REVALIDATE.has(code) ? [{ code, source: stream ? 'stream' : 'response' }] : []
      )
      assert.equal(f.calls.length, 1)
      assert.equal(f.s.released, 1)
      assert.deepEqual(f.s.binding, binding)
    }
  })

test('invalid envelopes, escaped duplicates and ambiguous codes never signal an authority change', async () => {
  const invalid = [
    JSON.stringify({ message: revoke }),
    JSON.stringify({ error: { message: revoke } }),
    JSON.stringify({ error: { code: [revoke] } }),
    JSON.stringify([{ code: revoke }]),
    JSON.stringify({ code: revoke, error: { code: 'MANAGED_PAIRING_DENIED' } }),
    JSON.stringify({ error: { code: revoke, reason: 'MANAGED_PIN_LOCKED' } }),
    JSON.stringify({ code: revoke + ' ' }),
    JSON.stringify({ body: { error: { code: revoke } } }),
    JSON.stringify(revoke),
    revoke,
    '{"code":"unknown","code":"MANAGED_DEVICE_REVOKED"}',
    '{"code":"unknown","co\\u0064e":"MANAGED_DEVICE_REVOKED"}',
    '{"error":{"code":"unknown","co\\u0064e":"MANAGED_DEVICE_REVOKED"}}'
  ]
  for (const raw of invalid)
    for (const sse of [false, true]) {
      const f = fixture(() =>
        sse
          ? response(split('event: error\ndata: ' + raw + '\n\n' + valid))
          : response(split(raw), 403, 'application/json')
      )
      assert.deepEqual(await f.chat(), { ok: false, code: generic })
      assert.deepEqual(f.hints, [])
      assert.ok(!f.sink.text.includes(revoke))
      assert.equal(f.calls.length, 1)
    }
})

test('shared errors, preauthentication PIN lock and masked downstream failures have distinct statuses', async () => {
  const cases = [
    [429, '{"code":429,"reason":"RATE_LIMITED"}', generic, 503],
    [402, JSON.stringify({ message: sentinel }), generic, 503],
    [503, errorBody(generic), generic, 503],
    [429, JSON.stringify({ code: 'MANAGED_PIN_LOCKED' }), 'MANAGED_PIN_LOCKED', 429],
    [
      403,
      JSON.stringify({ code: 403, reason: 'MANAGED_PAIRING_DENIED', message: sentinel }),
      'MANAGED_PAIRING_DENIED',
      403
    ],
    [401, '{}', 'MANAGED_SESSION_EXPIRED', 401],
    [404, '<html>', 'MANAGED_NOT_AVAILABLE', 503]
  ] as const
  for (const [status, raw, code, out] of cases) {
    const f = fixture(() => response(raw, status, 'application/json'))
    assert.deepEqual(await f.chat(), { ok: false, code })
    assert.equal(f.sink.status, out)
    assert.equal(f.sink.text, errorBody(code))
  }
})

test('midstream error, bad UTF-8, truncated, oversized, extended ping and wrong event fail exactly once', async () => {
  for (const raw of [
    data({ type: 'ping', balance: sentinel }),
    'data: {"type":"ping","type":"ping"}\n\n',
    'data: {"choices":[{"delta":{"content":"' + sentinel + '"}}]}',
    'event: error\nevent: message\n' + valid,
    'event: response.failed\n' + valid,
    data({ choices: [{ error: { message: sentinel }, delta: { content: sentinel } }] }),
    data({ choices: [{ delta: { error: { message: sentinel }, content: sentinel } }] }),
    data({ choices: [{ finish_reason: 'error', delta: { content: sentinel } }] }),
    'data: ' + sentinel.repeat(40000) + '\n\n',
    'data: {',
    '',
    done,
    Buffer.from([100, 97, 116, 97, 58, 32, 255, 10, 10])
  ]) {
    const f = fixture(() =>
      response(Buffer.concat([Buffer.from(chunk({ content: 'ok' })), Buffer.from(raw)]))
    )
    assert.deepEqual(await f.chat(), { ok: false, code: generic })
    assert.equal(f.sink.status, 200)
    assert.equal(frames(f.sink).length, 2)
    assert.ok(f.sink.text.endsWith('data: ' + errorBody(generic) + '\n\n'))
    assert.ok(!f.sink.text.includes(sentinel))
    assert.equal(f.s.released, 1)
  }
})

test('case, catalogue, alternate intent, duplicate request keys, malformed and over-limit requests are local refusals', async () => {
  const f = fixture(() => response(valid))
  for (const extra of [
    { model: image.model },
    { model: request.model.toUpperCase() },
    { model: 'invented' },
    { stream: false },
    { messages: [] },
    { n: 2 },
    { tools: [{ type: 'image_generation' }] },
    { tool_choice: { type: 'image_generation' } },
    { modalities: ['image'] },
    { user: 'not-accepted' },
    { model: 'unknown' },
    { reasoning_effort: 'high' },
    { reasoning_effort: 'LOW' },
    { thinking: 'high' },
    { reasoning: { effort: 'high' } },
    { owner: sentinel }
  ]) {
    const result = await f.route.chat(json({ ...request, ...extra }), new Sink().response)
    assert.equal(result.ok, false)
  }
  for (const bytes of [
    Buffer.from('{"mo\\u0064el":"wrong",' + JSON.stringify(request).slice(1)),
    Buffer.from([255, 42]),
    new Uint8Array((16 << 20) + 1)
  ]) {
    assert.equal((await f.route.chat(bytes, new Sink().response)).ok, false)
  }
  assert.equal(f.calls.length, 0)
  assert.ok((await f.chat(json({ ...request, reasoning_effort: 'medium' }))).ok)
  assert.equal(f.calls.length, 1)
})

test('image permission, one still, group, explicit tool and exact bytes only', async () => {
  const f = fixture(() =>
    response(
      JSON.stringify({
        data: [{ b64_json: 'YWJj', url: sentinel, revised_prompt: sentinel }],
        usage: { input_tokens: 3, cost: sentinel }
      }),
      200,
      'application/json'
    )
  )
  f.s.images = false
  assert.deepEqual(await f.route.image(json(image)), { ok: false, code: 'MANAGED_OWNER_DENIED' })
  f.s.images = true
  for (const extra of [
    { model: request.model },
    { n: 2 },
    { size: 'other' },
    { quality: 'none' },
    { prompt: '' },
    { prompt: '😎'.repeat(4001) },
    { stream: false },
    { extra: 1 }
  ])
    assert.equal((await f.route.image(json({ ...image, ...extra }))).ok, false)
  assert.equal(f.calls.length, 0)
  const body = json({ ...image, quality: 'high' })
  assert.deepEqual(await f.route.image(body), {
    ok: true,
    value: { data: [{ b64_json: 'YWJj' }], usage: { input_tokens: 3 } }
  })
  assert.equal(f.calls[0]!.op, 'images')
  assert.deepEqual(Buffer.from(f.calls[0]!.request.body!), body)
  assert.equal(f.s.released, 1)
  for (const item of [
    { url: sentinel },
    { b64_json: '!?' },
    { error: { message: sentinel }, b64_json: 'YWJj' }
  ]) {
    const bad = fixture(() => response(JSON.stringify({ data: [item] }), 200, 'application/json'))
    assert.deepEqual(await bad.route.image(body), { ok: false, code: generic })
  }
})

test('metadata cannot add an alias or an image model to chat', async () => {
  const f = fixture(() =>
    response(
      JSON.stringify({
        object: 'list',
        data: [
          { id: sentinel },
          { id: image.model },
          {
            id: request.model,
            owned_by: sentinel,
            reasoning_efforts: ['medium', sentinel],
            context_window: 8192,
            pricing: sentinel
          }
        ]
      }),
      200,
      'application/json'
    )
  )
  const r = await f.route.metadata()
  assert.ok(r.ok)
  assert.deepEqual(Object.keys(r.value), [request.model])
  assert.deepEqual(r.value[request.model], { efforts: ['medium'], contextWindow: 8192 })
  assert.equal(f.calls[0]!.op, 'models')
  assert.ok(!Object.hasOwn(f.calls[0]!.request, 'body'))
  assert.equal(f.s.released, 1)
})

test('consumer backpressure stops pulling, including a second frame in the same read', async () => {
  let pulls = 0
  const f = fixture(() =>
    response(
      new ReadableStream(
        {
          pull(c) {
            pulls++
            c.enqueue(
              Buffer.from(pulls === 1 ? chunk({ content: 'one' }) + chunk({ content: 'two' }) : valid)
            )
          }
        },
        { highWaterMark: 0 }
      )
    )
  )
  f.sink.writableNeedDrain = true
  const written = once(f.sink, 'write')
  const waiting = f.chat()
  await written
  assert.equal(pulls, 1)
  assert.equal(frames(f.sink).length, 1)
  f.sink.writableNeedDrain = false
  f.sink.emit('drain')
  assert.ok((await waiting).ok)
  assert.equal(pulls, 2)
  assert.equal(f.sink.listenerCount('drain'), 0)
})

for (const cause of ['epoch', 'lock', 'revoke', 'consumer', 'isCurrent', 'caller'])
  test('no buffered frame after ' + cause + ' during drain', async () => {
    let cancelled = 0
    const f = fixture(() =>
      response(
        new ReadableStream({
          start(c) {
            c.enqueue(Buffer.from(chunk({ content: 'ok' }) + valid))
          },
          cancel() {
            cancelled++
          }
        })
      )
    )
    const caller = new AbortController()
    f.sink.writableNeedDrain = true
    const written = once(f.sink, 'write')
    const waiting = f.chat(json(request), caller.signal)
    await written
    if (cause === 'epoch') f.s.binding.epoch++
    if (cause === 'lock') f.owner.abort()
    if (cause === 'revoke') f.grant.abort()
    if (cause === 'consumer') f.sink.destroy()
    if (cause === 'isCurrent') f.s.live = false
    if (cause === 'caller') caller.abort()
    f.sink.writableNeedDrain = false
    f.sink.emit('drain')
    assert.deepEqual(await waiting, { ok: false, code: 'CANCELLED' })
    assert.equal(frames(f.sink).length, 1)
    assert.ok(f.sink.destroyed && !f.sink.writableEnded)
    assert.equal(cancelled, 1)
    assert.equal(f.s.released, 1)
    assert.equal(f.sink.listenerCount('drain'), 0)
  })

test('late grant after caller cancellation is discarded and released once', async () => {
  let settle!: (value: Response) => void
  const deferred = new Promise<Response>(resolve => {
    settle = resolve
  })
  const f = fixture(() => deferred)
  const pending = f.chat()
  f.owner.abort()
  assert.deepEqual(await pending, { ok: false, code: 'CANCELLED' })
  let cancelled = false
  settle(
    response(
      new ReadableStream({
        cancel() {
          cancelled = true
        }
      })
    )
  )
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(cancelled)
  assert.equal(f.s.released, 1)
  assert.equal(f.sink.text, '')
})

test('stale bindings, pre-cancel and offline status never reach the signer', async () => {
  for (const change of [
    { groupId: 32 },
    { deviceId: 'f'.repeat(32) },
    { employeeId: binding.employeeId.replace('0010', '0011') },
    { epoch: 2 }
  ]) {
    const f = fixture(() => response(valid))
    Object.assign(f.s.binding, change)
    assert.equal((await f.chat()).ok, false)
    assert.equal(f.calls.length, 0)
  }
  const f = fixture(() => response(valid))
  f.s.phase = 'offline'
  assert.equal((await f.chat()).ok, false)
  f.s.phase = 'active'
  assert.equal((await f.route.image(json(image), AbortSignal.abort())).ok, false)
  assert.equal(f.calls.length, 0)
  assert.throws(() => createManagedStream(f.scope, { ...choices, images: ['*'] }))
})

test('managed chat waits for the adapter, metadata keeps its own shorter deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const chat of [true, false]) {
    const f = fixture(() => new Promise<Response>(() => {}))
    const { controller, signal, revalidate } = f.scope
    const route = createManagedStream({ controller, signal, revalidate }, choices)
    const pending = chat ? route.chat(json(request), f.sink.response) : route.metadata()
    assert.equal(f.calls.length, 1)
    const upstream = f.calls[0]!.request.signal
    t.mock.timers.tick((chat ? 310000 : 130000) - 1)
    assert.equal(upstream.aborted, false)
    t.mock.timers.tick(1)
    assert.equal(upstream.aborted, true)
    assert.equal((await pending).ok, false)
    assert.equal(f.calls.length, 1)
  }
})

test('idle timeout, stalled reader and arbitrary transport faults fail closed without retry', async () => {
  const f = fixture(
    () =>
      response(
        new ReadableStream({
          start(c) {
            c.enqueue(Buffer.from(': ping\n\n'))
          }
        })
      ),
    25
  )
  assert.deepEqual(await f.chat(), { ok: false, code: generic })
  assert.equal(f.s.released, 1)
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0]!.request.signal.aborted, true)
  const lost = fixture(() => {
    throw Error(sentinel)
  })
  assert.deepEqual(await lost.chat(), { ok: false, code: generic })
  assert.equal(lost.calls.length, 1)
  assert.equal(lost.sink.text, errorBody(generic))
  assert.deepEqual(managedRetryPolicy, { mode: 'normal', maxRetries: 0 })
})

test('loopback listener refuses old proof, foreign host, origin, alternate paths and duplicate credentials', async () => {
  const f = fixture(() => response(valid))
  const proof = 'x'.repeat(43)
  const handler = managedChatHandler(f.scope, choices, 1234, proof)
  const body = json(request)
  const headers = {
    authorization: ['Bearer ' + proof],
    host: ['127.0.0.1:1234'],
    'content-type': ['application/json']
  }
  const req = {
    method: 'POST',
    url: '/v1/chat/completions',
    socket: { remoteAddress: '127.0.0.1' },
    headersDistinct: headers,
    headers: { 'content-length': String(body.length) },
    async *[Symbol.asyncIterator]() {
      yield body
    }
  }
  for (const extra of [
    { authorization: ['Bearer other'] },
    { authorization: [...headers.authorization, ...headers.authorization] },
    { host: ['localhost:1234'] },
    { origin: [''] },
    { 'content-encoding': ['gzip'] }
  ]) {
    await handler(
      { ...req, headersDistinct: { ...headers, ...extra } } as unknown as IncomingMessage,
      new Sink().response
    )
  }
  for (const url of ['/v1/usage', '/v1/responses', '/v1/images/generations', '/v1/chat/completions?x=1'])
    await handler({ ...req, url } as unknown as IncomingMessage, new Sink().response)
  assert.equal(f.calls.length, 0)
  await handler(req as unknown as IncomingMessage, f.sink.response)
  assert.equal(f.calls.length, 1)
  assert.ok(f.sink.text.endsWith(done))
})
