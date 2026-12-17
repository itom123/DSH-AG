// Synthetic source only; execute solely in a newly authorized bounded slot.
import assert from 'node:assert/strict'
import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { bindSubmission, readRoute } from '../src/main/route-contract.ts'
import { prepare, type ModelChoices } from '../src/main/managed/stream/models.ts'
import { proofMessage } from '../src/main/managed/proof/index.ts'

const wire = JSON.parse(await readFile(new URL('./fixtures/route-wire.json', import.meta.url), 'utf8'))

test('wire omitted effort resolves the certified default before personal or managed signing', t => {
  const now = Date.parse(wire.now)
  t.mock.method(Date, 'now', () => now)
  t.mock.method(performance, 'now', () => 0)
  for (const mode of ['personal', 'managed'] as const) {
    for (const fallback of ['low', 'none']) {
      const p = structuredClone(wire.positive[mode])
      const row = p.data[0], r = row.ag_route_v1
      r.reasoning = { mode: 'effort', efforts: ['none', 'low', 'high'], default: fallback }
      row.supports_reasoning = true
      row.reasoning_efforts = r.reasoning.efforts
      row.default_reasoning_effort = fallback
      const scope = { mode, group: p.ag_catalog.group_id }
      const route = readRoute(row, scope, now, 0)!
      assert.ok(route)
      const original = { model: route.id, messages: [{ role: 'user', content: 'Synthetic title or step' }],
        stream: true, max_tokens: 16 }
      const bound = bindSubmission(route, scope, 'chat', original)
      assert.equal(Reflect.get(bound, 'reasoning_effort'), fallback)
      assert.equal(Object.hasOwn(original, 'reasoning_effort'), false)
      assert.equal(bound.ag_route_revision, route.revision)
      assert.equal(Reflect.get(bindSubmission(route, scope, 'chat', { ...original, reasoning_effort: 'none' }), 'reasoning_effort'), 'none')
      assert.throws(() => bindSubmission(route, scope, 'chat', { ...original, reasoning_effort: 'max' }))
      assert.throws(() => bindSubmission(route, scope, 'chat', original, { efforts: ['high'] }))
      if (mode === 'managed') {
        const choices: ModelChoices = { binding: { employeeId: p.ag_catalog.employee_id,
          deviceId: p.ag_catalog.device_id, groupId: scope.group, epoch: 1 }, ceiling: '',
          routes: new Map([[route.id, route]]), images: [], chat: [{ id: route.id,
            efforts: ['off', 'low', 'high'], effortSource: 'authenticated', limitedByGroupCeiling: false }] }
        const signed = prepare('chat', new TextEncoder().encode(JSON.stringify(original)), choices)
        const payload = JSON.parse(new TextDecoder().decode(signed.body))
        assert.equal(payload.reasoning_effort, fallback)
        assert.equal(payload.ag_route_revision, route.revision)
        const { privateKey, publicKey } = generateKeyPairSync('ed25519')
        const nonce = Buffer.alloc(32, 1).toString('base64url')
        const message = proofMessage('POST', '/v1/chat/completions', nonce, signed.body)
        const signature = sign(null, message, privateKey)
        assert.equal(verify(null, message, publicKey, signature), true)
        delete payload.reasoning_effort
        assert.equal(verify(null, proofMessage('POST', '/v1/chat/completions', nonce,
          new TextEncoder().encode(JSON.stringify(payload))), publicKey, signature), false)
        assert.throws(() => prepare('chat', new TextEncoder().encode(JSON.stringify(original)),
          { ...choices, chat: [{ ...choices.chat[0], efforts: ['high'] }] }))
      }
    }
  }
})
