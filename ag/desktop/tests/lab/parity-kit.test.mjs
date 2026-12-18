// Offline tests for the parity tooling: what each probe treats as a pass or a
// failure, how the retry policy is read, and how a staged runtime is accepted.
// Every verdict is checked both ways: a good observation passes, and a
// deliberately broken one fails the requirement it should. No browser, runtime
// or model is involved.
//
//   node --test tests/lab/parity-kit.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  admission,
  baselineInvariants,
  classify,
  exitCodeOf,
  findingsOf,
  policySource,
  rate,
  rawGatewayError,
  requestIdOf,
  retryExpectation,
  schemaCompare,
  schemaInvariants,
  shapeCompare,
  waitSlack,
  write
} from './parity-verdicts.mjs'
import { browserFiles, digestSet, resolveOptIn, sha, stampFor } from './parity-runtime.mjs'
import { shipsFromInstall } from './parity-stage.mjs'
import { summarize } from './parity-summary.mjs'

const failures = comparison => comparison.invariants.filter(r => !r.ok).map(r => r.side + ': ' + r.name)
const folder = () => mkdtempSync(join(tmpdir(), 'parity-kit-'))
const clone = value => structuredClone(value)

// ------------------------------------------------------------------- rate
const stockPolicy = {
  resolved: {
    mode: 'normal',
    maxRetries: 5,
    retryableCodes: [
      'EMPTY_RESPONSE',
      'INVALID_TOOL_ARGUMENTS',
      'RATE_LIMIT',
      'SERVER',
      'TIMEOUT',
      'TRANSPORT'
    ],
    initialDelayMs: 500,
    maxDelayMs: 10000,
    jitterRatio: 0.1
  },
  hintMs: null,
  admitted: null
}
const fixedPolicy = {
  resolved: {
    mode: 'normal',
    maxRetries: 2,
    retryableCodes: ['RATE_LIMIT'],
    initialDelayMs: 1000,
    maxDelayMs: 10000,
    jitterRatio: 0.2
  },
  hintMs: 2000,
  admitted: true
}
// The pre-fix AG route: normal mode, no retry allowed.
const oldPolicy = {
  resolved: { ...stockPolicy.resolved, maxRetries: 0 },
  hintMs: 2000,
  admitted: null
}
const answered = (over = {}) => ({
  first: 'answer',
  firstMs: 900,
  userActions: [],
  seen: ['retryActive'],
  final: [],
  rawError: { beforeAnswer: false, afterAnswer: false },
  answerVisibleAtEnd: true,
  ...over
})
const rateSide = (over = {}) => ({
  requests: 2,
  statuses: [429, 200],
  retryGapMs: 520,
  copiesPerRequest: [1, 1],
  ui: answered(),
  usage: [],
  uiErrors: [],
  ...over
})
const agRate = (over = {}) => rateSide({ retryGapMs: 2090, ...over })
const needsUser = () =>
  agRate({
    retryGapMs: 980,
    ui: answered({
      first: 'continue-offered',
      userActions: ['continue-generating'],
      seen: ['turnFailed'],
      final: ['turnFailed'],
      rawError: { beforeAnswer: true, afterAnswer: true }
    })
  })
const rateRun = (stock, ag, policy) => rate.compare(stock, ag, { policy })

test('rate: a single 429 retried automatically on both sides passes every requirement', () => {
  const run = rateRun(rateSide(), agRate(), { stock: stockPolicy, ag: fixedPolicy })
  assert.deepEqual(failures(run), [])
  assert.ok(run.invariants.some(r => r.name === 'the retry waited the configured delay' && r.side === 'ag'))
})

test('rate: the pre-fix route fails because a user had to continue, though its policy matches what it did', () => {
  const run = rateRun(rateSide(), needsUser(), { stock: stockPolicy, ag: oldPolicy })
  assert.deepEqual(failures(run), [
    'ag: single 429 retried without a user action',
    'ag: no raw error after success',
    'both: AG recovers with the same user actions as stock'
  ])
})

test('rate: policy and observation are judged separately', () => {
  // The same needs-a-user run, but the policy says a retry should have happened.
  const run = rateRun(rateSide(), needsUser(), { stock: stockPolicy, ag: fixedPolicy })
  assert.ok(failures(run).includes('ag: observed automatic retries equal the configured policy'))
  assert.ok(failures(run).includes('ag: single 429 retried without a user action'))
  // An unreadable policy is a failure and never a guess.
  const blind = rateRun(rateSide(), agRate(), { stock: stockPolicy, ag: { resolved: null, problem: 'x' } })
  assert.deepEqual(failures(blind), [
    'ag: retry policy was read from the runtime',
    'ag: observed automatic retries equal the configured policy',
    'ag: automatic retries stay within the configured maximum'
  ])
})

test('rate: a guard that refuses the forwarder hint is reported, and it explains a missing retry', () => {
  const refused = { ...fixedPolicy, admitted: false }
  const run = rateRun(rateSide(), needsUser(), { stock: stockPolicy, ag: refused })
  assert.ok(failures(run).includes('ag: the retry guard admits the forwarder hint'))
  assert.ok(!failures(run).includes('ag: observed automatic retries equal the configured policy'))
})

test('rate: each broken observation fails its own requirement', () => {
  const policy = { stock: stockPolicy, ag: fixedPolicy }
  const one = (over, name) => assert.deepEqual(failures(rateRun(rateSide(), agRate(over), policy)), [name])
  one({ retryGapMs: 300 }, 'ag: the retry waited the configured delay')
  one({ retryGapMs: 2000 + waitSlack.late + 1 }, 'ag: the retry waited the configured delay')
  one({ copiesPerRequest: [1, 2] }, 'ag: the retry does not repeat the user message')
  one({ uiErrors: ['pageerror'] }, 'ag: no page errors')
  one({ ui: answered({ answerVisibleAtEnd: false }) }, 'ag: answer visible at the end')
  one(
    { ui: answered({ rawError: { beforeAnswer: false, afterAnswer: true } }) },
    'ag: no raw error after success'
  )
  one({ ui: answered({ final: ['turnFailed'] }) }, 'ag: no raw error after success')
  const twice = failures(rateRun(rateSide(), agRate({ requests: 3, statuses: [429, 429, 200] }), policy))
  assert.ok(twice.includes('ag: one 429, then one success'))
  assert.ok(twice.includes('ag: observed automatic retries equal the configured policy'))
})

test('rate: the advised delay is honoured exactly, jittered backoff otherwise', () => {
  const stock = retryExpectation(stockPolicy.resolved, stockPolicy)
  assert.equal(stock.automatic, 1)
  assert.deepEqual(stock.wait, { lowMs: 450, highMs: 550 })
  const fixed = retryExpectation(fixedPolicy.resolved, fixedPolicy)
  assert.equal(fixed.automatic, 1)
  assert.deepEqual(fixed.wait, { lowMs: 2000, highMs: 2000 })
  assert.equal(retryExpectation(oldPolicy.resolved, oldPolicy).automatic, 0)
  assert.equal(retryExpectation(fixedPolicy.resolved, { ...fixedPolicy, admitted: false }).automatic, 0)
  // A hint longer than the maximum stops a normal-mode retry.
  assert.equal(retryExpectation(fixedPolicy.resolved, { hintMs: 20000, admitted: null }).automatic, 0)
  // A code that is not retryable is never retried.
  const narrow = { ...fixedPolicy.resolved, retryableCodes: ['SERVER'] }
  assert.equal(retryExpectation(narrow, { hintMs: 2000 }).automatic, 0)
  assert.equal(
    retryExpectation({ mode: 'always', initialDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 }).automatic,
    1
  )
  assert.equal(retryExpectation(null), null)
})

test('rate: raw gateway errors are recognised and ordinary text is not', () => {
  for (const text of [
    '429: {"message":"请求过于频繁。请稍后再试。","type":"gateway_error"}',
    'Rate limit reached (parity fixture)',
    'rate_limit_error',
    'RATE_LIMIT'
  ])
    assert.ok(rawGatewayError.test(text), text)
  for (const text of [
    'PARITY_RATE_OK',
    'ParityRate: reply once the rate limit clears.',
    '正在重试模型请求',
    '已重试模型请求'
  ])
    assert.ok(!rawGatewayError.test(text), text)
})

test('rate: the receipt view is summarised from the model peer records', () => {
  const turn = (status, atMs, copies = 1, marker = 'ParityRate') => ({
    status,
    atMs,
    info: { marker, counts: { ParityRate: copies } }
  })
  const view = rate.summarize({
    turns: [turn(429, 100), turn(200, 2190), turn(200, 2300, 1, 'ParityWarm')],
    ui: answered(),
    usage: [429, 200],
    uiErrors: []
  })
  assert.deepEqual(view.statuses, [429, 200])
  assert.equal(view.requests, 2)
  assert.equal(view.retryGapMs, 2090)
  assert.deepEqual(view.copiesPerRequest, [1, 1])
})

// -------------------------------------------------------------- admission
const held = (over = {}) => ({
  holdMs: 20000,
  atCap: { overlay: false, cancelledText: null, draftHandedBack: false, sending: true, sendEnabled: false },
  failureShown: false,
  retry: { attempted: false },
  outcome: 'delivered',
  abortedAtMs: null,
  deliveredAtMs: 20031,
  deliveredStatus: 200,
  answeredBeforeCheck: true,
  draftAfter: false,
  promptPosts: 1,
  modelTurns: 1,
  historyCopies: 1,
  promptRequestIds: ['id-2'],
  ...over
})
const once = { ParityWarm: 1, ParityLate: 1, ParityDrop: 1 }
const warm = { modelTurns: 1, historyCopies: 1 }
const stockAdmission = () => ({
  ui: { warm, late: held(), drop: held({ promptRequestIds: ['id-3'] }), finalHistoryCopies: once },
  usage: [],
  uiErrors: []
})
const agFailure = {
  overlay: false,
  cancelledText: 'aborted',
  draftHandedBack: true,
  sending: false,
  sendEnabled: true
}
const agAdmission = () => ({
  ui: {
    warm,
    late: held({
      atCap: agFailure,
      failureShown: true,
      retry: { attempted: true, draftPresent: true, focusable: true, promptPosts: 1 },
      outcome: 'delivered-after-abort',
      abortedAtMs: 15003,
      promptPosts: 2,
      promptRequestIds: ['id-2', 'id-2']
    }),
    drop: held({
      atCap: agFailure,
      failureShown: true,
      retry: { attempted: true, draftPresent: true, focusable: true, promptPosts: 1 },
      outcome: 'dropped-after-abort',
      abortedAtMs: 15010,
      deliveredAtMs: null,
      deliveredStatus: null,
      promptRequestIds: ['id-3']
    }),
    finalHistoryCopies: once
  },
  usage: [200, 200, 200, 200, 200],
  uiErrors: []
})
const mutate = (value, edit) => {
  const copy = clone(value)
  edit(copy)
  return copy
}

test('admission: one turn per prompt, the resend carrying the original ID, passes', () => {
  assert.deepEqual(failures(admission.compare(stockAdmission(), agAdmission())), [])
})

test('admission: a late delivery that duplicates a model turn fails', () => {
  // The numbers the pre-fix runtime produced: the resend had a new request ID.
  const duplicated = mutate(agAdmission(), a => {
    a.ui.late.modelTurns = 2
    a.ui.late.historyCopies = 2
    a.ui.late.promptRequestIds = ['id-2', 'id-3']
    a.ui.finalHistoryCopies = { ...once, ParityLate: 2 }
  })
  assert.deepEqual(failures(admission.compare(stockAdmission(), duplicated)), [
    'ag: late: exactly one model turn',
    'ag: final history holds each prompt once',
    'ag: late: the unchanged resend reused the original request ID'
  ])
})

test('admission: a lost prompt fails', () => {
  const retyped = mutate(agAdmission(), a => {
    a.ui.late.resend = 'retyped'
    a.ui.late.answeredBeforeCheck = false
    a.ui.late.answeredAfterResend = true
  })
  assert.ok(
    failures(admission.compare(stockAdmission(), retyped)).includes('ag: late: the prompt was not lost')
  )
  const emptied = mutate(agAdmission(), a => {
    a.ui.drop.retry.draftPresent = false
  })
  assert.deepEqual(failures(admission.compare(stockAdmission(), emptied)), [
    'ag: drop: the prompt was not lost'
  ])
  const never = mutate(agAdmission(), a => {
    a.ui.drop.answeredBeforeCheck = false
  })
  assert.deepEqual(failures(admission.compare(stockAdmission(), never)), ['ag: drop: answer reached'])
})

test('admission: a pass cannot come from a case that never happened', () => {
  const nothing = mutate(agAdmission(), a => {
    a.ui.late.outcome = 'delivered'
    a.ui.late.promptRequestIds = ['id-2']
  })
  const names = failures(admission.compare(stockAdmission(), nothing))
  assert.ok(names.includes('ag: late: the held request outlived the client'))
  assert.ok(names.includes('ag: late: the unchanged resend reused the original request ID'))
  const unreadable = mutate(agAdmission(), a => {
    a.ui.late.promptRequestIds = [null, null]
  })
  assert.deepEqual(failures(admission.compare(stockAdmission(), unreadable)), [
    'ag: late: the unchanged resend reused the original request ID'
  ])
  const failed = mutate(stockAdmission(), s => {
    s.ui.drop.outcome = 'delivery-failed'
  })
  assert.deepEqual(failures(admission.compare(failed, agAdmission())), [
    'stock: drop: the held request was delivered'
  ])
})

test('admission: warm-up, forwarder and page errors are checked', () => {
  const noWarm = mutate(stockAdmission(), s => {
    s.ui.warm.modelTurns = 2
  })
  assert.deepEqual(failures(admission.compare(noWarm, agAdmission())), [
    'stock: warm: exactly one model turn'
  ])
  const refused = mutate(agAdmission(), a => {
    a.usage = [200, 502]
    a.uiErrors = ['HTTP 502']
  })
  assert.deepEqual(failures(admission.compare(stockAdmission(), refused)), [
    'ag: no page errors',
    'ag: the forwarder served every model request'
  ])
})

test('admission: mechanism and timing rows are evidence, not differences', () => {
  const run = admission.compare(stockAdmission(), agAdmission())
  const findings = findingsOf(run)
  assert.ok(!findings.some(f => /request IDs|abortedAtMs/.test(f)))
  assert.ok(findings.includes('DIFF late failureShown'))
})

// ------------------------------------------------------------------ write
const text = 'Error: the user rejected escalating this operation'
const writeView = () => ({
  results: {
    pw1: { class: 'ok', text: 'Wrote parity-write.txt' },
    pw2: { class: 'sandbox-denied', text: '[sandbox: file access denied under workspace-write mode]' },
    pw3: { class: 'ok', text: 'Wrote approved.txt' },
    pw4: { class: 'rejected', text }
  },
  asked: [
    { call: 'pw3', decision: 'allow' },
    { call: 'pw4', decision: 'reject' }
  ],
  doneMs: 2500,
  disk: {
    files: { pw1: 'PARITY_WRITE_OK_7\n', pw2: null, pw3: 'PARITY_APPROVED_7\n', pw4: null },
    found: ['Documents E/parity-write.txt', 'outside/approved.txt']
  },
  escalationEnum: ['workspace-write', 'danger-full-access'],
  uiErrors: []
})

test('write: sandbox, approved and rejected escalations with equal results pass', () => {
  const run = write.compare(writeView(), writeView())
  assert.deepEqual(failures(run), [])
  assert.equal(run.invariants.length, 4 + 2 * (4 * 2 + 5))
})

test('write: each regression of an access check fails the matching requirement', () => {
  const one = (edit, expected) =>
    assert.deepEqual(failures(write.compare(writeView(), mutate(writeView(), edit))), expected)
  one(
    v => {
      v.disk.files.pw2 = 'PARITY_DENIED_7\n'
      v.disk.found.push('outside/denied.txt')
    },
    ['ag: pw2 on disk', 'ag: only planned files exist']
  )
  one(
    v => {
      v.results.pw2.class = 'ok'
      v.results.pw2.text = 'Wrote denied.txt'
    },
    ['both: pw2: same result text on both sides', 'ag: pw2 tool result']
  )
  one(
    v => {
      v.asked[1].decision = 'allow'
    },
    ['ag: escalation approved once and rejected once']
  )
  one(
    v => {
      v.asked.pop()
    },
    ['ag: exactly the two escalations asked', 'ag: escalation approved once and rejected once']
  )
  one(
    v => {
      v.escalationEnum = ['workspace-write']
    },
    ['ag: escalation choices are workspace-write and danger-full-access']
  )
  one(
    v => {
      v.results.pw4.text = 'ok'
      v.results.pw4.class = 'ok'
      v.disk.files.pw4 = 'PARITY_REJECTED_7\n'
      v.disk.found.push('outside/rejected.txt')
    },
    [
      'both: pw4: same result text on both sides',
      'ag: pw4 on disk',
      'ag: pw4 tool result',
      'ag: only planned files exist'
    ]
  )
  one(
    v => {
      v.uiErrors = ['HTTP 500']
    },
    ['ag: no page errors']
  )
})

test('write: results are classified from the tool text', () => {
  assert.equal(
    classify('Error: [sandbox: file access denied under workspace-write mode] ...'),
    'sandbox-denied'
  )
  assert.equal(classify('Error: the user rejected escalating this operation'), 'rejected')
  assert.equal(classify('Error: invalid argument'), 'error')
  assert.equal(classify('Wrote 18 bytes'), 'ok')
})

test('write: the receipt view masks scratch paths and finds each call result', () => {
  const side = {
    turns: [
      {
        info: {
          results: ['pw1', 'pw2', 'pw3', 'pw4'].map(id => ({
            id: 'call_' + id,
            text:
              id === 'pw2' ? '[sandbox: file access denied under workspace-write mode] C:/secret/dir' : 'done'
          })),
          escalation: ['workspace-write', 'danger-full-access']
        }
      }
    ],
    ui: { asked: [], doneMs: 1 },
    disk: { files: {}, found: [] },
    uiErrors: []
  }
  const view = write.summarize(side, value => value.replaceAll('C:/secret/dir', '<scratch>'))
  assert.equal(view.results.pw2.class, 'sandbox-denied')
  assert.match(view.results.pw2.text, /<scratch>/)
  assert.doesNotMatch(view.results.pw2.text, /secret/)
  assert.deepEqual(view.escalationEnum, ['workspace-write', 'danger-full-access'])
})

// ---------------------------------------------------------------- schemas
const turn = schema => ({ info: { schema, shape: { stream: true, roles: 'sus' } } })
const hashes = (names, change = {}) => Object.fromEntries(names.map(n => [n, change[n] ?? 'h-' + n]))

test('schemas: identical tools and one reviewed AG tool pass', () => {
  const stock = [turn(hashes(['read', 'write'])), turn(hashes(['read', 'write']))]
  const ag = [turn(hashes(['read', 'write', 'load_workspace_dependencies']))]
  const schemas = schemaCompare(stock, ag)
  assert.deepEqual(schemas.added, ['load_workspace_dependencies'])
  assert.deepEqual(
    schemaInvariants(schemas).filter(r => !r.ok),
    []
  )
})

test('schemas: a missing, changed, drifting or unreviewed tool fails', () => {
  const stock = [turn(hashes(['read', 'write', 'bash']))]
  const bad = (ag, name) => {
    const found = schemaInvariants(schemaCompare(stock, ag)).filter(r => !r.ok)
    assert.deepEqual(
      found.map(r => r.name),
      [name]
    )
  }
  bad([turn(hashes(['read', 'write']))], 'tool schemas: no upstream tool is missing')
  bad([turn(hashes(['read', 'write', 'bash'], { write: 'other' }))], 'tool schemas: no upstream tool changed')
  bad(
    [turn(hashes(['read', 'write', 'bash'])), turn(hashes(['read', 'write', 'bash'], { read: 'other' }))],
    'tool schemas: stable within a side'
  )
  bad([turn(hashes(['read', 'write', 'bash', 'surprise']))], 'tool schemas: AG adds only reviewed tools')
  assert.equal(schemaInvariants(null)[0].ok, false)
})

test('schemas: request shape differences are listed per turn', () => {
  const a = [turn({}), turn({})]
  const b = [{ info: { schema: {}, shape: { stream: false, roles: 'sus' } } }]
  const shape = shapeCompare(a, b)
  assert.deepEqual(shape.turnRequests, { stock: 2, ag: 1 })
  assert.deepEqual(shape.differences[0].fields.stream, { stock: true, ag: false })
  assert.deepEqual(shape.differences[1], { index: 1, onlyIn: 'stock' })
})

// --------------------------------------------------------------- baseline
test('baseline: instructions, skill, read result and follow-up must reach the model', () => {
  const prompts = [
    { localInstructions: true, skillInvoked: true, read: false, remembered: false },
    { localInstructions: true, skillInvoked: true, read: true, remembered: false },
    { localInstructions: true, skillInvoked: true, read: true, remembered: true }
  ]
  const schemas = schemaCompare([turn(hashes(['read']))], [turn(hashes(['read']))])
  const good = baselineInvariants({ stock: { prompts }, ag: { prompts } }, schemas)
  assert.deepEqual(
    good.filter(r => !r.ok),
    []
  )
  const lost = clone(prompts)
  lost[0].skillInvoked = false
  lost[2].remembered = false
  const bad = baselineInvariants({ stock: { prompts }, ag: { prompts: lost } }, schemas).filter(r => !r.ok)
  assert.deepEqual(
    bad.map(r => r.side + ': ' + r.name),
    [
      'ag: workspace instructions and the skill reached the model',
      'ag: the follow-up remembers the earlier answer'
    ]
  )
})

// ---------------------------------------------------------------- findings
test('findings: differences and invariants are told apart and set the exit code', () => {
  const comparison = {
    checks: [
      { name: 'same', stock: 1, ag: 1 },
      { name: 'differs', stock: 1, ag: 2 },
      { name: 'time', stock: 1, ag: 2, kind: 'timing' },
      { name: 'ids', stock: ['a'], ag: ['b'], kind: 'evidence' }
    ],
    invariants: [
      { side: 'ag', name: 'holds', ok: true, detail: '' },
      { side: 'ag', name: 'broken', ok: false, detail: 'x' }
    ]
  }
  assert.deepEqual(findingsOf(comparison), ['DIFF differs', 'INVARIANT ag: broken (x)'])
  assert.deepEqual(findingsOf(null), [])
  assert.equal(exitCodeOf([], ['DIFF differs']), 0)
  assert.equal(exitCodeOf([], ['DIFF differs', 'INVARIANT ag: broken (x)']), 2)
  assert.equal(exitCodeOf(['ag'], ['INVARIANT ag: broken (x)']), 1)
})

// ----------------------------------------------------------- text readers
test('policy source: a module import, an inline literal and anything else', () => {
  const module =
    "import { retryGuard, retryPolicy } from './retry.mjs'\nconst profile = { retryPolicy: retryPolicy() }"
  assert.deepEqual(policySource(module, true), { kind: 'module' })
  // The module text without the file is not trusted.
  assert.equal(policySource(module, false).kind, 'unreadable')
  const inline =
    "const profile = {\n    retryPolicy: { mode: 'normal', maxRetries: 0 },\n    streamIdleTimeoutMs: 1 }"
  assert.deepEqual(policySource(inline, false), { kind: 'inline', config: { mode: 'normal', maxRetries: 0 } })
  // A policy call without its import cannot be read, and neither can other shapes.
  assert.equal(policySource('const x = { retryPolicy: retryPolicy() }', true).kind, 'unreadable')
  assert.equal(
    policySource("const x = { retryPolicy: { mode: 'normal', maxRetries: 2, backoff: {} } }", true).kind,
    'unreadable'
  )
  assert.equal(policySource('', false).kind, 'unreadable')
})

test('request IDs: found at any depth, never invented', () => {
  assert.equal(requestIdOf('{"requestId":"abc"}'), 'abc')
  assert.equal(requestIdOf({ args: [{ content: [], request_id: 'x1' }] }), 'x1')
  assert.equal(requestIdOf('{"args":[{"nested":{"requestId":"deep"}}]}'), 'deep')
  assert.equal(requestIdOf('{"text":"requestId"}'), null)
  assert.equal(requestIdOf('{"requestId":""}'), null)
  assert.equal(requestIdOf('not json'), null)
  assert.equal(requestIdOf(null), null)
  let deep = { requestId: 'too-deep' }
  for (let i = 0; i < 9; i++) deep = { a: deep }
  assert.equal(requestIdOf(deep), null)
})

// --------------------------------------------------------- runtime opt-in
function stagedRuntime(root) {
  mkdirSync(join(root, 'ag-ui'), { recursive: true })
  mkdirSync(join(root, 'node_modules/@deepseek-ai/dsh'), { recursive: true })
  for (const name of ['node.exe', 'node', 'worker.mjs', 'host.mjs']) writeFileSync(join(root, name), name)
  writeFileSync(join(root, 'engine-version'), 'a'.repeat(64))
  writeFileSync(join(root, 'ag-ui/orchestra.mjs'), 'x')
  writeFileSync(join(root, 'node_modules/@deepseek-ai/dsh/package.json'), '{}')
}

test('opt-in: only a complete, absolute, link-free staged runtime is accepted', () => {
  const root = folder()
  try {
    assert.throws(() => resolveOptIn('relative/path'), /absolute/)
    assert.throws(() => resolveOptIn(root, 'sideways'), /AG_PARITY_ROLE/)
    assert.throws(() => resolveOptIn(root), /not a staged runtime/)
    stagedRuntime(root)
    assert.equal(resolveOptIn(root).toLowerCase(), root.toLowerCase())
    assert.equal(resolveOptIn(root, 'before-control').toLowerCase(), root.toLowerCase())
    const link = join(folder(), 'link')
    symlinkSync(root, link, 'junction')
    try {
      assert.throws(() => resolveOptIn(link), /link/)
    } finally {
      rmSync(link, { force: true })
    }
    writeFileSync(join(root, 'engine-version'), 'not a stamp')
    assert.throws(() => resolveOptIn(root), /engine-version/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runtime identity: the browser-relevant files, hashed in a stable order', () => {
  const root = folder()
  try {
    const put = (rel, body = rel) => {
      mkdirSync(join(root, rel, '..'), { recursive: true })
      writeFileSync(join(root, rel), body)
    }
    const scope = 'node_modules/@deepseek-ai/'
    for (const rel of [
      'host.mjs',
      'worker.mjs',
      'engine-version',
      'ag-ui/orchestra.mjs',
      'ag-ui/sub/deep.mjs',
      scope + 'dsh-a/lib/client.js',
      scope + 'dsh-a/presets/p.patch.yml',
      scope + 'dsh-client-ui-conversation/lib/client.js',
      scope + 'dsh-cua-bundle/docs/DETAIL.md',
      scope + 'dsh-cua-bundle/docs/DETAIL.zh.md',
      scope + 'dsh-cua/lib/client.js',
      scope + 'dsh-experimental-api-speech-to-text/lib/typert.remote-client.js',
      scope + 'dsh-experimental-session-titles-bundle/docs/DETAIL.zh.md',
      scope + 'dsh-mcp-account/lib/index.js',
      scope + 'dsh-read-aloud-bundle/cordis.patch.yml',
      scope + 'dsh-schedule/lib/index.js',
      scope + 'dsh-session-auto-resume/lib/index.js',
      scope + 'dsh-session-auto-resume/locale/en.json',
      scope + 'dsh-speech-to-text-deepseek/locale/zh.json',
      scope + 'dsh-text-to-speech-deepseek/locale/en.json',
      scope + 'dsh-text-to-speech-deepseek/locale/ja.json',
      scope + 'dsh-a/lib/other.js',
      scope + 'dsh-a/presets/readme.md',
      scope + 'dsh-other/cordis.patch.yml',
      'primary-runtime/big.bin'
    ])
      put(rel)
    const files = browserFiles(root)
    assert.deepEqual(files, [
      'ag-ui/orchestra.mjs',
      'ag-ui/sub/deep.mjs',
      'engine-version',
      'host.mjs',
      scope + 'dsh-a/lib/client.js',
      scope + 'dsh-a/presets/p.patch.yml',
      scope + 'dsh-client-ui-conversation/lib/client.js',
      scope + 'dsh-cua-bundle/docs/DETAIL.md',
      scope + 'dsh-cua-bundle/docs/DETAIL.zh.md',
      scope + 'dsh-cua/lib/client.js',
      scope + 'dsh-experimental-api-speech-to-text/lib/typert.remote-client.js',
      scope + 'dsh-experimental-session-titles-bundle/docs/DETAIL.zh.md',
      scope + 'dsh-mcp-account/lib/index.js',
      scope + 'dsh-read-aloud-bundle/cordis.patch.yml',
      scope + 'dsh-schedule/lib/index.js',
      scope + 'dsh-session-auto-resume/lib/index.js',
      scope + 'dsh-session-auto-resume/locale/en.json',
      scope + 'dsh-speech-to-text-deepseek/locale/zh.json',
      scope + 'dsh-text-to-speech-deepseek/locale/en.json',
      'worker.mjs'
    ])
    const first = digestSet(root, files)
    assert.equal(first.count, files.length)
    assert.equal(digestSet(root, [...files].reverse()).aggregate, first.aggregate)
    put(scope + 'dsh-session-auto-resume/lib/index.js', 'changed')
    assert.notEqual(digestSet(root, files).aggregate, first.aggregate)
    put(scope + 'dsh-session-auto-resume/lib/index.js')
    put('ag-ui/orchestra.mjs', 'changed')
    assert.notEqual(digestSet(root, files).aggregate, first.aggregate)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('runtime identity: the engine stamp follows the pristine fingerprint and the build scripts', () => {
  const official = folder(),
    desktop = folder()
  try {
    writeFileSync(join(official, '.fingerprint'), 'fingerprint')
    mkdirSync(join(desktop, 'scripts'), { recursive: true })
    mkdirSync(join(desktop, 'assets'), { recursive: true })
    mkdirSync(join(desktop, 'runtime/ag-ui'), { recursive: true })
    mkdirSync(join(desktop, 'src/native'), { recursive: true })
    const scripts = Object.freeze([
      'runtime.mjs',
      'build-pnpm.mjs',
      'mac-resources.mjs',
      'cua-native.mjs',
      'cua-offline.mjs',
      'voice-assets.mjs',
      'preset-defaults.mjs',
      'ui-copy.mjs',
      'workbench-ui.mjs',
      'indicator-ui.mjs',
      '../src/turn-activity.ts',
      '../src/native/admission.mjs',
      '../src/native/admission-store.mjs',
      '../src/native/receipts.mjs',
      '../src/native/held-drafts.mjs',
      '../runtime/ag-ui/held-input.mjs',
      'plugin-state.mjs',
      'recovery.mjs',
      '../runtime/presets.mjs',
      'voice-copy.mjs',
      'media-choice.mjs',
      'plugin-guides.mjs',
      'approval-ui.mjs',
      '../src/approval.ts',
      '../assets/strike.ts',
      '../assets/strike-icons.json',
      '../src/i18n.ts',
      '../src/en.json',
      '../src/model-policy.ts',
      'market-display.mjs',
      'project-directory.mjs'
    ])
    assert.equal(scripts.length, 31)
    const body = name => {
      if (name === '../assets/strike-icons.json') return '[]'
      if (name === '../src/en.json') return '{}'
      return 'body of ' + name
    }
    for (const name of scripts) writeFileSync(join(desktop, 'scripts', name), body(name))
    const expected = sha(
      'fingerprint' + scripts.map(body).join('\n') + '\n' + process.platform + '-' + process.arch
    )
    assert.equal(stampFor(official, desktop), expected)
    for (const name of Object.freeze([
      'recovery.mjs',
      'media-choice.mjs',
      'build-pnpm.mjs',
      'cua-offline.mjs',
      '../src/turn-activity.ts',
      '../assets/strike.ts',
      '../assets/strike-icons.json',
      'market-display.mjs',
      'project-directory.mjs',
      '../src/native/receipts.mjs',
      '../src/native/held-drafts.mjs',
      '../runtime/ag-ui/held-input.mjs'
    ])) {
      // Even a whitespace-only edit to the JSON catalogue must change the stamp.
      writeFileSync(join(desktop, 'scripts', name), body(name) + '\n')
      assert.notEqual(stampFor(official, desktop), expected, name)
      writeFileSync(join(desktop, 'scripts', name), body(name))
      assert.equal(stampFor(official, desktop), expected, name)
    }
    writeFileSync(join(desktop, 'scripts/ui-copy.mjs'), 'edited')
    assert.notEqual(stampFor(official, desktop), expected)
    rmSync(join(desktop, 'scripts/recovery.mjs'))
    assert.throws(() => stampFor(official, desktop), /ENOENT/)
    writeFileSync(join(desktop, 'scripts/recovery.mjs'), 'body of recovery.mjs')
    rmSync(join(desktop, 'src/native/held-drafts.mjs'))
    assert.throws(() => stampFor(official, desktop), /ENOENT.*held-drafts\.mjs/)
  } finally {
    rmSync(official, { recursive: true, force: true })
    rmSync(desktop, { recursive: true, force: true })
  }
})

test('stage: files the release build leaves out stay out', () => {
  const file = name => ({ name, isDirectory: () => false })
  const dir = name => ({ name, isDirectory: () => true })
  assert.equal(shipsFromInstall('node_modules/node-win-x64/bin/node.exe', file('node.exe')), false)
  assert.equal(shipsFromInstall('node_modules/.pnpm/x', dir('x')), false)
  assert.equal(shipsFromInstall('node_modules/@deepseek-ai/dsh/src', dir('src')), false)
  assert.equal(shipsFromInstall('node_modules/a/__tests__', dir('__tests__')), false)
  assert.equal(shipsFromInstall('node_modules/a/index.js.map', file('index.js.map')), false)
  assert.equal(shipsFromInstall('node_modules/a/index.d.ts', file('index.d.ts')), false)
  assert.equal(shipsFromInstall('node_modules/a/.npmrc', file('.npmrc')), false)
  assert.equal(shipsFromInstall('node_modules/@deepseek-ai/dsh-llm/lib/index.js', file('index.js')), true)
  assert.equal(shipsFromInstall('node_modules/a/lib', dir('lib')), true)
})

// ---------------------------------------------------------------- summary
const identity = {
  role: 'after',
  engineVersion: 'engine',
  node: { sha256: 'node' },
  browserSet: { count: 3, aggregate: 'set' },
  fresh: { ok: true, problems: [] },
  stage: { builtFrom: 'abc1234', tree: { files: 9, bytes: 99, sha256: 'tree' } },
  source: { productChangesSinceBuild: [] }
}
const rateReceipt = (over = {}) => ({
  schema: 2,
  runtime: { version: '0.3.0-rc.1', identity },
  compare: { invariants: [{ side: 'ag', name: 'holds', ok: true, detail: '' }] },
  verdict: { sidesFailed: [] },
  stock: { view: rateSide() },
  ag: { view: agRate() },
  configured: { modelRetries: { stock: stockPolicy, ag: { ...fixedPolicy, source: 'module' } } },
  ...over
})

test('summary: receipts of one runtime fold into the browser-before shape with a verdict', () => {
  const summary = summarize({
    files: { rate: { receipt: rateReceipt(), sha256: 'file-hash' } },
    identity,
    runner: 'abc1234',
    runnerDirty: false,
    scope: 'scope'
  })
  assert.equal(summary.verdict, 'pass')
  assert.equal(summary.paid, false)
  assert.equal(summary.runtime.builtFrom, 'abc1234')
  assert.equal(summary.proof.rate.sourceSHA256, 'file-hash')
  assert.equal(summary.proof.rate.invariants, 1)
  assert.deepEqual(summary.proof.rate.failures, [])
  assert.deepEqual(summary.proof.rate.ag.userActions, [])
  assert.equal(summary.proof.rate.ag.automaticRetries, 1)
  assert.equal(summary.proof.rate.configured.ag.guardAdmitsHint, true)
})

test('summary: a failed invariant or a failed side makes the verdict fail', () => {
  const broken = rateReceipt({
    compare: {
      invariants: [{ side: 'ag', name: 'single 429 retried without a user action', ok: false, detail: '' }]
    }
  })
  const failed = summarize({ files: { rate: { receipt: broken, sha256: 'x' } }, identity })
  assert.equal(failed.verdict, 'fail')
  assert.deepEqual(failed.proof.rate.failures, ['ag single 429 retried without a user action'])
  const noSide = rateReceipt({ verdict: { sidesFailed: ['ag'] }, ag: { view: null } })
  const result = summarize({ files: { rate: { receipt: noSide, sha256: 'x' } }, identity })
  assert.equal(result.verdict, 'fail')
  assert.deepEqual(result.proof.rate.failures, ['side failed: ag'])
})

test('summary: receipts from another runtime or an older schema are refused', () => {
  const other = { ...identity, browserSet: { count: 3, aggregate: 'another' } }
  assert.throws(
    () => summarize({ files: { rate: { receipt: rateReceipt(), sha256: 'x' } }, identity: other }),
    /different runtime/
  )
  assert.throws(
    () => summarize({ files: { rate: { receipt: rateReceipt({ schema: 1 }), sha256: 'x' } }, identity }),
    /schema 2/
  )
})
