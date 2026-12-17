// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { plainRefusals } from '../runtime/ag-ui/retry.mjs'
const provider = 'ag-1'
const stop = { type: 'finish', reason: { kind: 'stop' } }
const empty = { type: 'finish', reason: { kind: 'error', failure: { message: 'raw', code: 'EMPTY_RESPONSE' } } }
const answer = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'done' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } },
  stop
]

test('empty, reasoning, interruption and successful tool or image blocks remain distinct', async t => {
  const old = process.env.DSH_AG_UI_LANG
  t.after(() => {
    if (old === undefined) delete process.env.DSH_AG_UI_LANG
    else process.env.DSH_AG_UI_LANG = old
  })
  const reasoning = { type: 'reasoning-delta', text: 'analysis' }
  const tool = { type: 'block-end', block: { type: 'tool-call', name: 'image' } }
  const image = { type: 'block-end', block: { type: 'image' } }
  const interrupted = { type: 'finish', reason: { kind: 'error', failure: { code: 'STREAM_CLOSED', message: 'raw' } } }
  for (const lang of ['zh', 'en']) for (const employee of [false, true]) {
    process.env.DSH_AG_UI_LANG = lang
    const project = async (chunks: object[]) => {
      let calls = 0
      const output: any[] = []
      for await (const chunk of plainRefusals(undefined, employee)({ provider }, async function* () {
        calls++
        yield* chunks
      })) output.push(chunk)
      assert.equal(calls, 1)
      assert.deepEqual(output.slice(0, -1), chunks.slice(0, -1))
      return output.at(-1)
    }
    for (const prior of [[], [reasoning]]) {
      const failure = (await project([...prior, empty])).reason.failure
      assert.equal(failure.code, 'EMPTY_RESPONSE')
      assert.match(failure.message, lang === 'en' ? /No final answer/ : /没有返回最终答复/)
      assert.doesNotMatch(failure.message, /raw|interrupted|中断/)
    }
    for (const block of [reasoning, tool, image]) assert.deepEqual(await project([block, stop]), stop)
    for (const block of [answer[1], tool, image]) {
      const failure = (await project([block, interrupted])).reason.failure
      assert.equal(failure.code, 'STREAM_CLOSED')
      assert.match(failure.message, /interrupted|中断/)
    }
  }
})

test("pinned MCP search requires a choice, restores web_search and switches back to webSearch without fallback", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:146 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned loop selects search per profile, opens a source and follows up without routing private context to MCP", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:212 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned loop sends the new selection once, even across a renewal, a late ending and reopen", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:291 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned loop holds a changed first step and a changed explicit continuation without replay", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:313 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned running Haiku switch to Opus with queue", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:335 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned running Haiku switch to Opus with steer", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:335 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned loop does not admit a queue after a lapse or a delayed rate change", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:365 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("a raw agent/request override survives the step, so it cannot be used for a single-call allowance", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:385 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("a cap at step 20 keeps completed work and never replays a tool or executes a partial call", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:402 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned loop keeps an earlier cap across explicit same-turn input, next step complete", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:434 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("pinned loop keeps an earlier cap across explicit same-turn input, next step capped", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:434 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("stop at the turn boundary overrides truncation, with no extra model step", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:454 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})

test("a capped answer gives neither a new request nor consent to changed rates on explicit retry", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/catalog-turns.test.ts:467 | Private stock loader injection plus retired search-fixture; needs real public Host search/tool turn and exact-source plugin closure.")
})
