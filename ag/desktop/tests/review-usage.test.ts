import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { sessionRef } from '../src/activity.ts'

const load = (path: string) => import(path)
const { plainRefusals } = await load('../runtime/ag-ui/retry.mjs')
const { build } = await load('esbuild')
// The view's own accounting, without its component.
const [{ text: compiled }] = (
  await build({
    entryPoints: [fileURLToPath(new URL('../src/native/review-usage.jsx', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsxFactory: 'h'
  })
).outputFiles
const { addReview, reviewText } = await load(
  'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64')
)
type Row = { total?: number; partial: boolean }
function client() {
  let totals = new Map<string, Row>()
  return {
    receive: (event: unknown) => void (totals = addReview(totals, event)),
    row: (id: string) => totals.get(id),
    text: (id: string) => reviewText(totals.get(id))
  }
}
function part(source: string, from: string, until: string) {
  const i = source.indexOf(from)
  const j = source.indexOf(until, i + from.length)
  assert.ok(i >= 0 && j > i, from)
  return source.slice(i, j)
}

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

test('only auto review adds up, per session, from this launch', async () => {
  const view = client()
  const report = (session: string, tokens: number | null) => view.receive({ session, tokens })
  await replay(report, [sample, finish], { ...options, purpose: undefined })
  await replay(report, [sample, finish], { ...options, purpose: 'title' })
  await replay(report, [sample, finish], { ...options, provider: 'other' })
  await replay(report, [sample, finish], { ...options, sessionId: '' })
  assert.equal(view.row('one'), undefined)
  await replay(report, [{ type: 'text-delta', text: 'fragment' }, sample, finish])
  assert.equal(view.text('one'), '42 tokens')
  await replay(report, [sample, finish])
  assert.equal(view.text('one'), '84 tokens')
  assert.equal(view.row('two'), undefined)
  assert.equal(client().row('one'), undefined)
})

test('cache buckets and reasoning. The last cumulative sample wins even after streaming', async () => {
  const view = client()
  const usage = {
    inputTokens: 1000,
    cacheReadTokens: 24,
    cacheWriteTokens: 6,
    outputTokens: 5,
    reasoningTokens: 3,
    totalTokens: 1035
  }
  await replay(
    (session, tokens) => view.receive({ session, tokens }),
    [sample, { type: 'usage', usage }, finish]
  )
  assert.deepEqual(view.row('one'), { total: 1035, partial: false })
  assert.equal(view.text('one'), '1K tokens')
})

test('absent, truncated, placeholder or inconsistent samples stay unknown and never erase earlier usage', async () => {
  const view = client()
  const report = (session: string, tokens: number | null) => view.receive({ session, tokens })
  for (const chunks of [
    [finish],
    [sample],
    [sample, finish, sample],
    [sample, { type: 'usage' }, finish],
    ...[0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1].map(n => [
      { type: 'usage', usage: { inputTokens: n, outputTokens: 0, totalTokens: n } },
      finish
    ]),
    [{ type: 'usage', usage: { ...sample.usage, totalTokens: 41 } }, finish]
  ])
    await replay(report, chunks)
  assert.deepEqual(view.row('one'), { total: undefined, partial: true })
  assert.match(view.text('one'), /Usage unavailable|用量未知/)
  await replay(report, [sample, finish])
  await replay(report, [finish])
  assert.match(view.text('one'), /^42 tokens( \(partial\)|（部分）)$/)
})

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

test('the view receives only a session and count, and nothing after expiry', () => {
  const product = readFileSync(new URL('../src/main/product.ts', import.meta.url), 'utf8')
  const receive = part(
    product,
    "if (data.type === 'ag:review-usage')",
    " else if (data.type === 'ag:verify-route')"
  )
  const sent: unknown[] = []
  const signal = { aborted: false }
  const relay = runInNewContext(
    'new class { #life={signal}; #config={connection:{signal}}; #send=send; relay(data){' + receive + '} }',
    {
      signal,
      sessionRef,
      send: (channel: string, value: object) => sent.push([channel, structuredClone(value)])
    }
  )
  const event = { type: 'ag:review-usage', session: 'one', tokens: 42, cost: 14, owner: 'synthetic' }
  relay.relay(event)
  relay.relay({ ...event, tokens: null })
  for (const session of ['', 'not a session', 'x'.repeat(161)]) relay.relay({ ...event, session })
  for (const tokens of [0, -1, '9', Infinity, 0.5, { cost: 1 }]) relay.relay({ ...event, tokens })
  signal.aborted = true
  relay.relay(event)
  assert.deepEqual(sent, [
    ['ag:review-usage', { session: 'one', tokens: 42 }],
    ['ag:review-usage', { session: 'one', tokens: null }]
  ])
})
