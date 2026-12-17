// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { plainRefusals } from '../runtime/ag-ui/retry.mjs'
const options = { provider: 'ag-1', sessionId: 'one', purpose: 'auto-review' }
const finish = { type: 'finish', reason: { kind: 'stop' } }
const sample = { type: 'usage', usage: { inputTokens: 37, outputTokens: 5, totalTokens: 42 } }
type Report = (session: string, tokens: number | null) => void
async function collect(stream: AsyncIterable<unknown>) {
  const seen = []
  for await (const chunk of stream) seen.push(chunk)
  return seen
}
async function replay(report: Report, chunks: unknown[], request: unknown = options) {
  let calls = 0
  const stream = plainRefusals(report)(request, () => {
    calls++
    return chunks
  })
  const seen = await collect(stream)
  assert.equal(calls, 1)
  assert.deepEqual(seen, chunks)
}

test('error and aborted finishes, iterator cancellation, transport throw and detached observer preserve control flow', async () => {
  const values: (number | null)[] = []
  const observe = plainRefusals((_id: string, tokens: number | null) => values.push(tokens))
  for (const kind of ['error', 'aborted']) {
    const end = { type: 'finish', reason: { kind, failure: { code: 'ABORTED', message: 'synthetic' } } }
    const expected = await collect(plainRefusals()(options, () => [sample, end]))
    const stream = observe(options, () => [sample, end])
    assert.deepEqual((await stream.next()).value, expected[0])
    assert.deepEqual((await stream.next()).value, expected[1])
    await stream.return()
  }
  const stopped = observe(options, () => [sample, finish])
  await stopped.next()
  await stopped.return()
  const error = Error('synthetic drop')
  const broken = observe(options, async function* () {
    yield sample
    throw error
  })
  await assert.rejects(collect(broken), e => e === error)
  assert.deepEqual(values, [42, 42, null, null])
  await replay(() => {
    throw Error('detached')
  }, [sample, finish])
})

test("employee preload without a review listener preserves main counts and explains the missing total", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/review-usage.test.ts:146 | Removed chatClient and extracted private usage/preload functions. Needs public review subscription and full usage renderer; observer-only cases are recovered separately.")
})

test("28 main + 42 review, then two reviews. No review data in turn, compact, other session or restored view", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/review-usage.test.ts:170 | Removed chatClient and extracted private usage/preload functions. Needs public review subscription and full usage renderer; observer-only cases are recovered separately.")
})

test("native cache buckets, reasoning and units. Last cumulative sample wins even after streaming", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/review-usage.test.ts:205 | Removed chatClient and extracted private usage/preload functions. Needs public review subscription and full usage renderer; observer-only cases are recovered separately.")
})

test("absent, truncated, placeholder or inconsistent samples stay unknown and never erase earlier usage", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/review-usage.test.ts:244 | Removed chatClient and extracted private usage/preload functions. Needs public review subscription and full usage renderer; observer-only cases are recovered separately.")
})

test("the view receives only a session and count, and nothing after expiry", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/review-usage.test.ts:293 | Removed chatClient and extracted private usage/preload functions. Needs public review subscription and full usage renderer; observer-only cases are recovered separately.")
})
