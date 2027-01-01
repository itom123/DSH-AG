// DSH's own loop, retry executor and compaction behind the AG gateway. Nothing
// here imitates DSH's events: if a release renames the one AG's guard listens
// to, these tests see the second request.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { group, model, open } from './stock-loop-fixture.ts'

const load = (name: string) => import(name)
const route = {
  ...group,
  models: [{ id: model, context: 32768, maxOutput: 4096 }]
}
const failed = (failure: object) => [{ type: 'finish', reason: { kind: 'error', failure } }]
const text = (words: string) => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: words },
  { type: 'block-end', index: 0, block: { type: 'text', text: words } }
]
const answer = [...text('Done'), { type: 'finish', reason: { kind: 'stop' } }]
const cut = [...text('Half an ans'), { type: 'finish', reason: { kind: 'max-tokens', maxTokens: 900 } }]

async function host(t: TestContext, guarded: boolean) {
  const loop = await open(t, guarded, [route])
  await loop.ctx.plugin(await load('@deepseek-ai/dsh-llm-retry'), {}).await()
  return loop
}

test('a reply DSH would cut and send again is billed once', async t => {
  const stock = await host(t, false)
  stock.replies.push(answer, cut, answer)
  await stock.send()
  await stock.send()
  assert.equal(stock.calls.length, 3, 'DSH alone sends the cut reply again')

  const ag = await host(t, true)
  ag.replies.push(answer, cut, answer)
  await ag.send()
  await ag.send()
  assert.equal(ag.calls.length, 2)
  assert.equal(ag.events('assistant/message').length, 2)
  assert.match(JSON.stringify(ag.events('assistant/message').at(-1)), /Half an ans/)
})

test('a refused rate limit runs again, an accepted or unmarked one does not', async t => {
  const limited = (extra: object) => failed({ code: 'RATE_LIMIT', status: 429, message: 'busy', ...extra })
  const stock = await host(t, false)
  stock.replies.push(limited({ status: 503, providerRetryAfterMs: 5 }), answer)
  await stock.send()
  assert.equal(stock.calls.length, 2, 'DSH alone retries whatever the status')

  const refused = await host(t, true)
  refused.replies.push(limited({ providerRetryAfterMs: 5 }), answer)
  await refused.send()
  assert.equal(refused.calls.length, 2)
  assert.equal(refused.events('llm/retry').length, 1)

  for (const reply of [limited({}), [...text('Par'), ...limited({ status: undefined })]]) {
    const once = await host(t, true)
    once.replies.push(reply, answer)
    await once.send()
    assert.equal(once.calls.length, 1)
    assert.equal(once.events('llm/retry').length, 0)
  }
})
