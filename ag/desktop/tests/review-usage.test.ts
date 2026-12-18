import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext, Script } from 'node:vm'
import { sessionRef } from '../src/activity.ts'

const load = (path: string) => import(path)
const { plainRefusals } = await load('../runtime/ag-ui/retry.mjs')
const { chatClient } = await load('../scripts/ui-copy.mjs')
const stock = readFileSync(
  process.env.AG_USAGE_CHAT ??
    new URL('../node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js', import.meta.url),
  'utf8'
)
assert.equal(
  createHash('sha256').update(stock).digest('hex'),
  'e5d7810390247698b94119560f46708b095d2c3901925c7118b583634f322e7a'
)
const staged: string = chatClient(stock)
new Script(staged)

function part(source: string, from: string, until: string) {
  const i = source.indexOf(from)
  const j = source.indexOf(until, i + from.length)
  assert.ok(i >= 0 && j > i, from)
  return source.slice(i, j)
}

// Evaluate only the staged stat functions, as plain records. No app, DOM,
// React renderer, transport or live model.
function client(employee = false) {
  const slice = (from: string, until: string) => part(staged, from, until)
  const jsx = (type: string, props: unknown) => ({ type, props })
  let receive: (event: unknown) => void = () => assert.fail('No usage subscription')
  let off = false
  let dispose: () => void = assert.fail
  const api = runInNewContext(
    [
      slice('const zh={', 'const ja={'),
      slice('function formatTokens(', 'function useStatDialog('),
      slice('function formatCompactCount(', 'function assistantText('),
      slice('function cacheHitPercent(', 'function useSessionStats('),
      slice('function usageNote(', 'const ActivityPill='),
      slice('function UsagePill(', ');const CHAT_SYNTHETIC_SEQ_OFFSETS='),
      slice('const agReviews=', 'const statPillInject='),
      '({zh,en,UsagePill,TurnUsagePanel,DialogPill,' + slice('inject:agSession=>', '},UsagePill)') + '})'
    ].join('\n'),
    {
      ctx: {
        effect: (run: () => () => void) => {
          dispose = run()
        }
      },
      __AG_PRODUCT__: employee
        ? { employee: true }
        : {
            onReviewUsage: (fn: typeof receive) => {
              receive = fn
              return () => {
                off = true
              }
            }
          },
      _deepseek_ai_dsh_client_store: {
        createSnapshotStore: (s: unknown) => ({
          getSnapshot: () => s,
          set: (v: unknown) => {
            s = v
          }
        })
      },
      performanceUsage: {},
      react_jsx_runtime: { jsx, jsxs: jsx },
      react_dom: { createPortal: (entry: unknown) => entry },
      document: { body: null },
      useStatDialog: () => ({ open: true }),
      PlainPill: 'plain',
      FULL_READING_TOOLTIP: {},
      _deepseek_ai_dsh_client_ui_primitives_client: {},
      TurnUsagePanel_module_css_default: {},
      StatsPills_module_css_default: {},
      stat_dialog_module_css_default: {}
    }
  )
  const translate = (language: string) => (key: string, args?: Record<string, string>) => {
    const template = api[language][key]
    assert.equal(typeof template, 'string', key)
    return template.replace(/\{(\w+)\}/g, (_: string, field: string) => args?.[field])
  }
  const main = Object.freeze({
    uncachedInputTokens: 22,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 6
  })
  function pill(id: string, lang = 'en', usage: unknown = main, mode = 'detailed') {
    const { agSession, hooks } = api.inject(id)
    return api.UsagePill({
      t: translate(lang),
      agSession,
      useAgReviews: (get: (rows: Map<string, unknown>) => unknown) => get(hooks.agReviews.getSnapshot()),
      usePerformanceUsage: (get: (mode: string) => string) => get(mode),
      useProjection: (key: string) => {
        assert.equal(key, 'tokenUsage')
        return usage
      }
    })?.props
  }
  return {
    pill,
    receive,
    detail: (props: unknown) => text(api.DialogPill(props)),
    turn: (language: string) =>
      text(api.TurnUsagePanel({ t: translate(language), usage: { ...main, totalTokens: 28 } })),
    dispose: () => {
      dispose()
      assert.equal(off, !employee)
    }
  }
}
function text(node: any): string {
  if (Array.isArray(node)) return node.map(text).join(' ')
  if (node?.props) return text(node.props.children)
  return typeof node === 'string' ? node : ''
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

test('employee preload without a review listener preserves main counts and explains the missing total', () => {
  const view = client(true)
  for (const lang of ['en', 'zh']) {
    const props = view.pill('one', lang)
    assert.equal(props.titleValue, '28 tok')
    assert.equal(props.review, undefined)
    for (const rendered of [view.detail(props), view.turn(lang)]) {
      assert.match(rendered, lang === 'en' ? /Auto review usage is unavailable/ : /无法查看自动审查用量/)
      assert.match(rendered, lang === 'en' ? /Device and quota/ : /设备与额度/)
      assert.doesNotMatch(rendered, /since page load|本次加载后|\b0 tok|AG_> Account|AG_> 账户/)
    }
    assert.equal(
      view.pill('one', lang, {
        uncachedInputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0
      }),
      undefined
    )
  }
  view.dispose()
})

test('28 main + 42 review, then two reviews. No review data in turn, compact, other session or restored view', async () => {
  const view = client()
  const report = (session: string, tokens: number | null) => view.receive({ session, tokens })
  await replay(report, [sample, finish], { ...options, purpose: undefined })
  await replay(report, [sample, finish], { ...options, purpose: 'title' })
  await replay(report, [sample, finish], { ...options, provider: 'other' })
  await replay(report, [sample, finish], { ...options, sessionId: '' })
  assert.equal(view.pill('one').review, undefined)
  await replay(report, [{ type: 'text-delta', text: 'fragment' }, sample, finish])
  for (const lang of ['en', 'zh']) {
    const props = view.pill('one', lang)
    assert.equal(props.titleValue, '28 tok')
    assert.match(props.text, /Main model · 28 tok|主模型 · 28 tok/)
    assert.match(view.detail(props), /42 tok/)
    assert.doesNotMatch(view.detail(props), /70 tok/)
    assert.match(view.detail(props), /exclude Auto review|不含自动审查/)
    assert.match(view.detail(props), /Context|上下文/)
    assert.match(view.detail(props), /accepted requests|已受理/)
    assert.match(view.turn(lang), /28 tok/)
    assert.match(view.turn(lang), /exclude Auto review|不含自动审查/)
    assert.doesNotMatch(view.turn(lang), /42 tok/)
    const compact = view.pill('one', lang, undefined, 'compact')
    assert.match(compact.text, /Main model · Cache hit|主模型 · 缓存命中/)
    assert.doesNotMatch(compact.text, /tok/)
  }
  await replay(report, [sample, finish])
  const again = view.pill('one')
  assert.equal(again.titleValue, '28 tok')
  assert.match(view.detail(again), /84 tok/)
  assert.doesNotMatch(view.detail(again), /112 tok/)
  assert.equal(view.pill('two').review, undefined)
  view.dispose()
  assert.equal(client().pill('one').review, undefined)
})

test('native cache buckets, reasoning and units. Last cumulative sample wins even after streaming', async () => {
  const view = client()
  const chunks = [
    sample,
    {
      type: 'usage',
      usage: {
        inputTokens: 1000,
        cacheReadTokens: 24,
        cacheWriteTokens: 6,
        outputTokens: 5,
        reasoningTokens: 3,
        totalTokens: 1035
      }
    },
    finish
  ]
  await replay((session, tokens) => view.receive({ session, tokens }), chunks)
  const props = view.pill('one', 'en', {
    uncachedInputTokens: 10,
    cacheReadTokens: 12,
    cacheWriteTokens: 2,
    outputTokens: 4
  })
  assert.match(props.text, /28 tok · Cache hit 50%/)
  assert.match(view.detail(props), /1,035 tok/)
  assert.equal(props.review.total, 1035)
  assert.equal(props.review.partial, false)
  assert.equal(
    view.pill('one', 'en', {
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0
    }).titleValue,
    '—'
  )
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
  assert.match(view.detail(view.pill('one')), /Usage unavailable/)
  assert.doesNotMatch(view.detail(view.pill('one')), /Auto review .*? 0 tok/)
  await replay(report, [sample, finish])
  await replay(report, [finish])
  assert.match(view.detail(view.pill('one')), /42 tok \(partial\)/)
  assert.match(view.detail(view.pill('one', 'zh')), /42 tok（部分）/)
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
    " else if (data.type === 'ag:context')"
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
