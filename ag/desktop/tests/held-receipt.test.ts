// The recorder sees inbox insertions before a step, sometimes on another
// render or history page. No timers drive the session and no model is used.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'

const native = '../src/native/admission.mjs'
const workbench = '../scripts/workbench-ui.mjs'
const { admitOnce, cancellationToast } = await import(workbench)
const { admissionLedger, admittedSince, reconcileAdmissions, textDigest, withdrawn } = await import(native)
const drafts = '../src/native/held-drafts.mjs'
const { heldDrafts, heldDraftControls } = await import(drafts)
const sessionId = 'A'
const content = [{ type: 'text', text: 'same' }]
const snap = (value: unknown) => ({ getSnapshot: () => value, subscribe: () => () => {} })

function batch(requestId = randomUUID(), action = 'hold') {
  const message = { id: randomUUID(), source: { kind: 'user', rpcId: requestId }, content }
  const event = (seq: number, type: string, data: any, ignorable = false) => ({
    type: 'event',
    event: { seq, type, data, ignorable }
  })
  const splice = (seq: number, inserted: unknown[], removedCount = 0, outcome?: string) =>
    event(seq, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted, removedCount, outcome })
  const turn = 1
  const log = [
    splice(0, [message]),
    event(1, 'turn/start', { turn }),
    splice(2, [], 1),
    event(3, 'plugin:ag/held-input-v1', { sessionId, turn, action, ids: [message.id], queued: [] }, true),
    splice(4, [message]),
    splice(5, [], 1, 'canceled'),
    event(6, 'turn/end', { turn, reason: { kind: action === 'stop' ? 'aborted' : 'error' } })
  ]
  return { log, message, requestId, event, splice }
}

async function fixture() {
  const events = batch()
  const ledger = admissionLedger()
  const attempt = {
    requestId: events.requestId,
    digest: await textDigest(JSON.stringify(['queue', content])),
    mode: 'queue',
    deduped: true,
    floor: -1,
    draft: { text: await textDigest('same'), attachments: [] }
  }
  ledger.settle(sessionId, attempt, 'unknown')
  let state = { draft: 'same', draftRev: 4, phase: 'plain', attachmentIds: [] }
  const input = {
    state: { ...snap(null), getSnapshot: () => state },
    setDraft(draft: string) {
      state = { ...state, draft, draftRev: state.draftRev + 1 }
    }
  }
  const notices: string[] = []
  const mount = (entries = events.log, options = {}) =>
    reconcileAdmissions({
      ledger,
      id: sessionId,
      input,
      eventSource: snap({ entries, sessionId }),
      notify: (notice: string) => notices.push(notice),
      ...options
    })
  const wait = async () => {
    for (let i = 0; i < 100 && !notices.length; i++) await pause(2)
    assert.equal(notices.length, 1)
  }
  return { ...events, ledger, input, notices, mount, wait }
}

test('every prefix settles only the session receipt, never delivery on the way to refusal', async () => {
  const statuses: string[] = []
  for (let length = 1; length <= 7; length++) {
    const f = await fixture()
    const off = f.mount(f.log.slice(0, length))
    await f.wait()
    off()
    assert.equal(f.input.state.getSnapshot().draft, '')
    assert.deepEqual(f.ledger.snapshot(sessionId).records, [])
    statuses.push(...f.notices)
  }
  assert.deepEqual(statuses, [...Array(5).fill('received'), 'withdrawn', 'withdrawn'])
})

test('separate history pages preserve the exact cancellation across a return and a user edit', async () => {
  const f = await fixture()
  const pages = [f.log.slice(5), f.log.slice(0, 5)]
  const remote = {
    async page() {
      const records = pages.shift()
      return { ok: true, value: { cursor: 6, records, hasMore: !!pages.length, sessionId } }
    }
  }
  const off = f.mount([], {
    history: (wanted: Set<string>, floor: number) => admittedSince(remote, { sessionId }, floor, wanted)
  })
  f.input.setDraft('new')
  f.input.setDraft('same')
  await f.wait()
  off()
  assert.equal(f.input.state.getSnapshot().draft, 'same')
  assert.deepEqual(f.notices, ['withdrawn'])
})

test('foreign and unrelated cancellations do not upgrade a queue receipt', async () => {
  for (const fault of ['session', 'request', 'message', 'outcome']) {
    const f = await fixture()
    if (fault === 'session') Object.assign(f.log[5], { sessionId: 'B' })
    if (fault === 'request')
      f.log[4].event.data.inserted = [{ ...f.message, source: { kind: 'user', rpcId: randomUUID() } }]
    if (fault === 'message') f.log[4].event.data.inserted = [{ ...f.message, id: randomUUID() }]
    if (fault === 'outcome') f.log[5].event.data.outcome = 'other'
    const off = f.mount()
    await f.wait()
    off()
    assert.deepEqual(f.notices, ['received'], fault)
    assert.equal(withdrawn(f.log, f.requestId, sessionId), false, fault)
    assert.deepEqual(heldDrafts(f.log, {}, sessionId), [], fault)
  }
})

test('a turn with Stop or a mismatched refusal has no editable copy', async () => {
  for (const mismatch of [{ action: 'stop' }, { turn: 2 }, { sessionId: 'B' }, { ids: ['wrong'] }]) {
    const f = await fixture()
    Object.assign(f.log[3].event.data, mismatch)
    const off = f.mount()
    await f.wait()
    off()
    assert.deepEqual(f.notices, ['withdrawn'])
    assert.equal(withdrawn(f.log, f.requestId, sessionId), true)
    assert.deepEqual(heldDrafts(f.log, {}, sessionId), [])
  }
})

test('an unrelated logged message never turns a held request into a delivered one', async () => {
  const f = await fixture()
  const off = f.mount([...f.log, f.event(7, 'user/message', batch().message)])
  await f.wait()
  off()
  assert.deepEqual(f.notices, ['withdrawn'])
  const normal = await fixture()
  const stop = normal.mount([normal.log[0], normal.event(1, 'user/message', normal.message)])
  await normal.wait()
  stop()
  assert.deepEqual(normal.notices, ['delivered'])
})

test('a binding replaced during digest comparison cannot clear or notify the new owner', async t => {
  const f = await fixture()
  let current = true
  const digest = crypto.subtle.digest.bind(crypto.subtle)
  let finish!: () => void
  const done = new Promise<void>(resolve => {
    finish = resolve
  })
  t.mock.method(crypto.subtle, 'digest', async (name: AlgorithmIdentifier, data: BufferSource) => {
    const result = await digest(name, data)
    if (new TextDecoder().decode(data) === 'same') {
      current = false
      finish()
    }
    return result
  })
  const off = f.mount(f.log, { current: () => current })
  await done
  await pause(0)
  off()
  assert.equal(f.input.state.getSnapshot().draft, 'same')
  assert.deepEqual(f.notices, [])
  assert.equal(f.ledger.snapshot(sessionId).records.length, 1)
})

test('same text at a reused position cannot transfer a stale Edit or Remove action', t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const saved = new Map<string, string>()
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (k: string, v: string) => saved.set(k, v)
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  const editor = { draft: '', phase: 'plain' }
  const input = {
    state: snap(editor),
    setDraft: (value: string) => {
      editor.draft = value
    },
    canInsertReferences: () => true,
    focus() {}
  }
  const view = { entries: batch().log }
  const binding = {
    sessionId,
    eventSource: snap(view),
    session: { ...snap({ openState: 'open' }), projections: { faceOf: () => snap({}) } }
  }
  const react = {
    useCallback: (fn: any) => fn,
    useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
    useState: (init: () => unknown) => [init(), () => {}],
    createElement: (type: any, props: any, ...children: any[]) =>
      typeof type === 'function' ? type(props) : { type, props, children }
  }
  const dock = heldDraftControls(react, { sessions: { binding: () => binding } }, () => input)
  const buttons = () => dock({ agSession: sessionId })[0].children.filter((v: any) => v.type === 'button')
  const stale = buttons()
  view.entries = batch().log
  stale[0].props.onClick()
  stale[1].props.onClick()
  assert.equal(editor.draft, '')
  assert.equal(saved.size, 0)
  const [edit] = buttons()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { ...storage } })
  edit.props.onClick()
  assert.equal(editor.draft, '')
  assert.equal(saved.size, 0)
})

test('a failed write keeps the edit and only a fresh user retry sends it', async () => {
  const f = await fixture()
  const off = f.mount()
  await f.wait()
  off()
  f.input.setDraft('edited')
  const sent: string[] = []
  const session = {
    sessionId,
    getSnapshot: () => ({}),
    eventSource: snap({ entries: f.log }),
    prompt: async (_: unknown, _mode: string, _signal: AbortSignal, id: string) => {
      sent.push(id)
      return { ok: true }
    }
  }
  const retry = (requestId: string) =>
    admitOnce(
      session,
      [{ type: 'text', text: 'edited' }],
      'queue',
      undefined,
      { requestId, abandon() {} },
      {},
      () => f.input,
      f.ledger
    )
  f.ledger.durable = async () => 'failed'
  assert.equal((await retry(randomUUID())).error.code, 'ag/admission-unsaved')
  assert.equal(f.input.state.getSnapshot().draft, 'edited')
  f.ledger.durable = async () => 'saved'
  f.ledger.dismiss(sessionId)
  assert.deepEqual(sent, [])
  const fresh = randomUUID()
  assert.notEqual(fresh, f.requestId)
  assert.ok((await retry(fresh)).ok)
  assert.deepEqual(sent, [fresh])
})

test('only the exact failed receipt after an accepted echo loses its fallback toast', async () => {
  const ledger = admissionLedger()
  const requestId = randomUUID()
  const error = { code: 'gateway/cancelled', message: 'synthetic' }
  const session = { sessionId, getSnapshot: () => ({}), prompt: async () => ({ ok: false, error }) }
  await admitOnce(
    session,
    content,
    'queue',
    undefined,
    { requestId, abandon() {} },
    { accepted: true },
    undefined,
    ledger
  )
  const view = {
    __agAdmissions: ledger,
    CSS: { escape: (s: string) => s },
    document: { querySelector: () => null },
    requestAnimationFrame: (fn: () => void) => fn()
  }
  const notices: string[] = []
  const toast = (id: string, result: unknown) => cancellationToast(id, result, () => notices.push(id), view)
  toast(sessionId, error)
  toast('B', error)
  toast(sessionId, { ...error })
  assert.deepEqual(notices, ['B', sessionId])
})
