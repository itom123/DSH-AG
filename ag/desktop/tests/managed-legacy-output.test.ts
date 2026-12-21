import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contextBudget } from '../src/capabilities.ts'
import { employeeCatalogue, sameCatalogue } from '../src/main/managed/catalogue.ts'
import { createManagedStream } from '../src/main/managed/stream/index.ts'
import { binding, fixture, json, request, response, Sink, valid } from './managed-stream-fixture.ts'

// Exercise both real v1 parsers. Only the transport and device clock are synthetic.
async function legacy(limit?: unknown, extended = false, metadata = true) {
  const now = Date.UTC(2026, 11, 16)
  const f = fixture(() =>
    Response.json({
      object: 'list',
      data: [
        { id: 'not-issued', max_output_tokens: 1 },
        {
          id: request.model,
          object: 'model',
          owned_by: 'managed',
          context_window: 131072,
          max_output_tokens: limit,
          reasoning_efforts: ['low', 'medium', 'high']
        }
      ]
    })
  )
  const client = {
    lifecycle: {
      ...f.controller,
      catalogueClock: () => ({ now, tick: 100, limit: 60_100 }),
      async readDevice(op: string) {
        assert.equal(op, 'models')
        return {
          ok: true,
          binding,
          json: {
            group_id: binding.groupId,
            source: 'authenticated_group_catalogue',
            chat_models: [request.model],
            image_models: [],
            max_reasoning_effort: 'medium',
            observed_at: new Date(now).toISOString(),
            availability: 'configured_not_live_verified'
          }
        }
      }
    },
    wire: { advertised: () => ['POST /v1/chat/completions', ...(metadata ? ['GET /v1/models'] : [])] }
  } as unknown as Parameters<typeof employeeCatalogue>[0]
  const result = await employeeCatalogue(client, f.scope, {
    groupName: 'Example',
    extended,
    onExtension() {
      assert.fail('legacy reply cannot negotiate extended mode')
    },
    onDevice(flat) {
      assert.deepEqual(flat.chatModels, [request.model])
    }
  })
  assert.deepEqual(
    f.calls.map(r => r.op),
    metadata ? ['models'] : []
  )
  assert.deepEqual(
    result.models.map(m => m.id),
    [request.model]
  )
  assert.deepEqual(
    result.choices.chat.map(m => m.id),
    [request.model]
  )
  assert.deepEqual(result.choices.binding, binding)
  if (metadata) {
    assert.equal(result.models[0].context, 131072)
    assert.deepEqual(result.choices.chat[0].efforts, ['low', 'medium'])
  }
  return result
}

test('legacy output ceiling reaches both Host and the pre-dispatch guard for both token fields', async () => {
  const { modelLimits } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  for (const limit of [1, 512, 2048, 8192, 64000, 100_000_000]) {
    const c = await legacy(limit)
    assert.equal(c.models[0].maxOutput, limit)
    assert.equal(c.choices.chat[0].maxOutput, limit)
    assert.equal(contextBudget(c.models[0]).output, Math.min(limit, 131072 - 4096))
    assert.equal(modelLimits(c.models[0]).maxTokens, Math.min(limit, 131072 - 4096))
    const f = fixture(() => response(valid))
    let claims = 0
    const route = createManagedStream(f.scope, c.choices, () => {
      claims++
      return () => true
    })
    const send = (fields: object) => route.chat(json({ ...request, ...fields }), new Sink().response)
    for (const fields of [
      { max_tokens: limit + 1 },
      { max_completion_tokens: limit + 1 },
      { max_tokens: limit, max_completion_tokens: limit + 1 },
      { model: 'not-issued', max_tokens: 1 },
      { reasoning_effort: 'high', max_tokens: 1 }
    ])
      assert.deepEqual(await send(fields), { ok: false, code: 'MANAGED_MODEL_UNAVAILABLE' })
    assert.equal(claims, 0)
    assert.equal(f.calls.length, 0)
    for (const field of ['max_tokens', 'max_completion_tokens'])
      assert.equal((await send({ [field]: limit })).ok, true)
    assert.equal(claims, 2)
    assert.equal(f.calls.length, 2)
  }
})

test('legacy output hints never invent a ceiling, confer authority or downgrade an extended catalogue', async () => {
  for (const limit of [
    undefined,
    null,
    false,
    0,
    -1,
    1.5,
    '2048',
    100_000_001,
    Number.MAX_SAFE_INTEGER + 1
  ]) {
    const c = await legacy(limit)
    assert.equal(Object.hasOwn(c.models[0], 'maxOutput'), false)
    assert.equal(Object.hasOwn(c.choices.chat[0], 'maxOutput'), false)
    assert.equal(contextBudget(c.models[0]).output, 131072 - 4096)
  }
  assert.equal((await legacy(512, false, false)).models[0].maxOutput, undefined)
  assert.ok(sameCatalogue(await legacy(2048), await legacy(2048)))
  assert.ok(!sameCatalogue(await legacy(2048), await legacy(512)))
  await assert.rejects(legacy(2048, true), { code: 'model' })
  await assert.rejects(legacy(2048, true, false), { code: 'protocol' })
})
