// In-process admission races. No account, Host, filesystem store or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { setImmediate as turn, setTimeout as pause } from 'node:timers/promises'
import { admissionKey, admissionRows, admissionText } from '../src/native/admission-store.mjs'

const ui = '../scripts/workbench-ui.mjs'
const native = '../src/native/admission.mjs'
const storage = '../src/native/admission-store.mjs'
const { admitOnce, continueOnce } = await import(ui)
const { admissionLedger, admittedSince, commandAdmission, handoffOnce, reconcileAdmissions } = await import(
  native
)
const { persistAdmissions } = await import(storage)
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const parts = (text: string) => [{ type: 'text', text }]
const wire = (text: string) => sha(JSON.stringify(['queue', parts(text)]))
const draftKey = 'dsh.conversation.A'
const lost = { ok: false, error: { code: 'gateway/cancelled' } }
function latch() {
  let open!: () => void
  const ready = new Promise<void>(resolve => (open = resolve))
  return { open, ready }
}

function fixture(raw = 'same', original = raw.trim(), extra = {}) {
  const requestId = randomUUID()
  const row = {
    requestId,
    digest: wire(original),
    mode: 'queue' as const,
    deduped: true,
    released: false,
    checked: false,
    at: 1,
    floor: 10,
    draft: sha(raw)
  }
  const saved = JSON.stringify({ draft: { text: raw, references: [], ...extra }, view: 'conversation' })
  const data = new Map([
    [draftKey, saved],
    [admissionKey, admissionText([['A', [row]]])!]
  ])
  const area = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key)
  }
  const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, area, {
    admissionSaved: async () => ({ state: 'saved', value: area.getItem(admissionKey) })
  })
  const current = () => admissionRows(data.get(admissionKey))?.[0]?.[1]?.[0]
  const listeners = new Set<() => void>()
  let snapshot = { phase: 'plain', draft: raw, draftRev: 1, attachmentIds: [] as string[] }
  const change = (update: Partial<typeof snapshot>) => {
    snapshot = { ...snapshot, ...update }
    for (const fn of [...listeners]) fn()
  }
  const input = {
    state: {
      getSnapshot: () => snapshot,
      subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn))
    },
    setDraft: (draft: string) => change({ draft, draftRev: snapshot.draftRev + 1 })
  }
  const calls: string[] = []
  const message = { source: { kind: 'user', rpcId: requestId }, content: parts(original), id: 'one' }
  const entry = { type: 'event', event: { type: 'user/message', seq: 11, data: message } }
  const session = {
    sessionId: 'A',
    getSnapshot: () => ({ subagent: null }),
    beginSubmission: () => ({ requestId: randomUUID(), abandon() {} }),
    prompt: async (_: unknown, _mode: string, _signal: AbortSignal, id: string) => {
      calls.push(id)
      return lost
    }
  }
  const send = (signal?: AbortSignal) =>
    admitOnce(
      session,
      parts(snapshot.draft.trim()),
      'queue',
      signal,
      session.beginSubmission(),
      {},
      () => input,
      ledger
    )
  const notices: string[] = []
  const mount = (entries: unknown[] = [entry], history?: unknown) =>
    reconcileAdmissions({
      ledger,
      id: 'A',
      input,
      eventSource: { getSnapshot: () => ({ entries }), subscribe: () => () => {} },
      notify: (notice: string) => notices.push(notice),
      history
    })
  return {
    requestId,
    ledger,
    area,
    saved,
    current,
    input,
    change,
    entry,
    calls,
    session,
    send,
    notices,
    mount
  }
}

async function waitFor(check: () => boolean) {
  for (let n = 0; n < 100 && !check(); n++) await pause(2)
  assert.ok(check())
}

for (const raw of ['   same \n', '  测试  ']) {
  test('the current plain draft survives a same-ID retry cut, including ' + JSON.stringify(raw), async () => {
    const f = fixture(raw.trim())
    f.ledger.release('A')
    f.input.setDraft(raw)
    const entered = latch()
    const answer = latch()
    const send = f.session.prompt
    f.session.prompt = async (...args) => {
      entered.open()
      await answer.ready
      return send(...args)
    }
    const sending = f.send()
    await entered.ready
    const cut = f.current()!
    answer.open()
    await sending
    assert.equal(cut.requestId, f.requestId)
    assert.equal(cut.digest, wire(raw.trim()))
    assert.equal(cut.draft, sha(raw))
    assert.equal(cut.released, false)
    assert.equal(cut.checked, false)
    assert.equal(f.current()?.released, false)
    assert.deepEqual(f.calls, [f.requestId])
    assert.equal(commandAdmission('A', '/ag more', [], f.ledger).kind, 'error')
    const again = fixture(raw)
    again.ledger.forget('A')
    again.ledger.restore([['A', [cut]]])
    again.entry.event.data.source.rpcId = cut.requestId
    const off = again.mount()
    await waitFor(() => !!again.notices.length)
    off()
    assert.equal(again.input.state.getSnapshot().draft, '')
    assert.equal(again.current(), undefined)
  })
}

test('a late receipt during paint and a failed retry keep one ID until the editor is idle', async () => {
  const f = fixture()
  f.change({ phase: 'sending' })
  const off = f.mount()
  await turn()
  assert.equal(f.current()?.requestId, f.requestId)
  const retry = await f.send()
  assert.equal(retry.ok, false)
  assert.deepEqual(f.calls, [f.requestId])
  assert.equal(f.current()?.requestId, f.requestId)
  f.change({ phase: 'plain' })
  await waitFor(() => !!f.notices.length)
  off()
  assert.deepEqual(f.notices, ['delivered'])
  assert.equal(f.current(), undefined)
  assert.equal(f.input.state.getSnapshot().draft, '')
})

test('a successful retry stays guarded through the draft writer, including editor cancellation', async () => {
  for (const cancelled of [false, true]) {
    const f = fixture()
    f.change({ phase: 'sending' })
    const sent = await admitOnce(
      { ...f.session, prompt: async () => ({ ok: true }) },
      parts('same'),
      'queue',
      undefined,
      f.session.beginSubmission(),
      {},
      () => f.input,
      f.ledger
    )
    assert.equal(sent.ok, true)
    assert.equal(f.current()?.requestId, f.requestId)
    f.change(cancelled ? { phase: 'plain' } : { phase: 'plain', draft: '', draftRev: 2 })
    // DSH persists immediately after publishing the new input state.
    assert.equal(f.current()?.requestId, f.requestId)
    await turn()
    assert.equal(f.current()?.requestId, cancelled ? f.requestId : undefined)
    assert.equal(f.ledger.pending('A'), false)
    if (cancelled) assert.equal(f.ledger.plan('A', wire('same'), true, 'queue').requestId, f.requestId)
  }
})

for (const path of ['history', 'handoff']) {
  test(path + ' keeps the ID throughout a suspended restored draft comparison', async t => {
    const f = fixture()
    const entered = latch()
    const resume = latch()
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    t.mock.method(crypto.subtle, 'digest', async (name: AlgorithmIdentifier, bytes: BufferSource) => {
      if (new TextDecoder().decode(bytes) === 'same') {
        entered.open()
        await resume.ready
      }
      return digest(name, bytes)
    })
    const target = {
      ...f.session,
      prompt: async (_: unknown, _mode: string, _signal: AbortSignal, id: string) => {
        f.calls.push(id)
        return { ok: true }
      }
    }
    const off = path === 'history' ? f.mount() : undefined
    const sent = off ? undefined : handoffOnce(target, 'same', f.ledger, false, { input: f.input })
    await entered.ready
    assert.equal(f.current()?.requestId, f.requestId)
    assert.equal(f.input.state.getSnapshot().draft, 'same')
    resume.open()
    await sent
    await waitFor(() => !f.current())
    off?.()
    assert.equal(f.input.state.getSnapshot().draft, '')
    assert.deepEqual(f.calls, path === 'history' ? [] : [f.requestId])
  })
}

test('a retry whose record settled during preparation cannot mint a replacement', async () => {
  for (const handoff of [false, true]) {
    const f = fixture()
    const retry = handoff ? handoffOnce(f.session, 'same', f.ledger) : f.send()
    f.ledger.observe('A', new Set([f.requestId]))
    assert.equal((await retry).error.code, 'ag/admission-cancelled')
    assert.deepEqual(f.calls, [])
  }
})

test('an abort consumes an explicit exception without dispatch or release', async () => {
  for (const kind of ['full', 'storage']) {
    const f = fixture()
    f.ledger.forget('A')
    if (kind === 'storage') f.ledger.durable = async () => 'failed'
    else
      for (let i = 0; i < 64; i++)
        f.ledger.settle('S' + i, { requestId: randomUUID(), mode: 'queue', deduped: false }, 'unknown')
    assert.equal((await f.send()).ok, false)
    assert.equal(f.ledger.snapshot('A').review.kind, kind)
    f.ledger.release('A')
    const controller = new AbortController()
    const attempt = f.send(controller.signal)
    controller.abort()
    assert.equal((await attempt).error.code, 'ag/admission-cancelled')
    assert.equal((await continueOnce(f.session, 'queue', controller.signal, f.ledger)).ok, false)
    assert.equal((await f.send()).ok, false)
    assert.deepEqual(f.calls, [])
  }
})

test('an explicit untracked prompt reserves its session without evicting other holds', async () => {
  const f = fixture()
  f.ledger.forget('A')
  for (let i = 0; i < 64; i++)
    f.ledger.settle('S' + i, { requestId: randomUUID(), mode: 'queue', deduped: false }, 'unknown')
  const before = f.area.getItem(admissionKey)
  assert.equal((await f.send()).ok, false)
  f.ledger.release('A')
  const entered = latch()
  const answer = latch()
  f.session.prompt = async () => {
    entered.open()
    await answer.ready
    return lost
  }
  const sending = f.send()
  await entered.ready
  assert.equal(f.ledger.pending('A'), true)
  assert.equal(commandAdmission('A', '/ag run', [], f.ledger).kind, 'error')
  assert.equal((await handoffOnce(f.session, 'other', f.ledger)).error.code, 'ag/admission-pending')
  answer.open()
  await sending
  assert.equal(f.ledger.pending('A'), false)
  assert.equal(f.area.getItem(admissionKey), before)
  assert.equal((await f.send()).ok, false)
  assert.equal(f.ledger.snapshot('A').review.kind, 'full')
})

test('a one-off page read error cannot replace the held key on the next write', async () => {
  const f = fixture()
  const before = f.area.getItem(admissionKey)
  const ledger = persistAdmissions(admissionLedger(), admissionRows, admissionText, {
    ...f.area,
    getItem: () => {
      throw Error('read unavailable')
    }
  })
  assert.equal(commandAdmission('A', '/ag new', [], ledger).kind, 'error')
  assert.equal((await handoffOnce(f.session, 'same', ledger)).ok, false)
  assert.equal((await continueOnce(f.session, 'queue', undefined, ledger)).ok, false)
  assert.equal(ledger.plan('A', wire('same'), true, 'queue').refuse, true)
  assert.equal(f.area.getItem(admissionKey), before)
  assert.deepEqual(f.calls, [])
  const reopened = persistAdmissions(admissionLedger(), admissionRows, admissionText, f.area)
  assert.equal(reopened.plan('A', wire('same'), true, 'queue').requestId, f.requestId)
})

test('a failed or cancelled separate handoff does not release the original', async () => {
  for (const cancel of [false, true]) {
    const f = fixture()
    let active = true
    f.ledger.durable = async () => {
      if (cancel) active = false
      return cancel ? 'saved' : 'failed'
    }
    const result = await handoffOnce(f.session, 'other', f.ledger, 'unconfirmed', {
      prior: f.ledger.snapshot('A').records,
      active: () => active
    })
    assert.equal(result.error.code, cancel ? 'ag/admission-cancelled' : 'ag/admission-unsaved')
    assert.equal(f.current()?.released, false)
    assert.deepEqual(f.calls, [])
  }
})

test('a stale, inherited, foreign, non-user or wrong-content receipt cannot clear a restored draft', async () => {
  for (const history of [false, true]) {
    for (const fault of ['floor', 'source', 'prefix', 'session', 'content']) {
      const f = fixture()
      const { event } = f.entry
      const entries: unknown[] = [f.entry]
      if (fault === 'floor') event.seq = 10
      if (fault === 'source') event.data.source.kind = 'agent-instructions'
      if (fault === 'prefix')
        entries.push({ event: { type: 'session/end-seed', seq: 12, data: { inherited: true } } })
      if (fault === 'session') Object.assign(event, { sessionId: 'B' })
      if (fault === 'content') event.data.content = parts('other')
      const remote = { page: async () => ({ ok: true, value: { records: entries, cursor: 12 } }) }
      const read = (wanted: Set<string>, floor: number) =>
        admittedSince(remote, { kind: 'session', sessionId: 'A' }, floor, wanted)
      const off = history ? f.mount([], read) : f.mount(entries)
      await turn()
      await crypto.subtle.digest('SHA-256', new Uint8Array())
      await turn()
      off()
      assert.equal(f.input.state.getSnapshot().draft, 'same', fault)
      assert.equal(f.current()?.requestId, f.requestId, fault)
      assert.deepEqual(f.notices, [], fault)
    }
  }
})

test('a valid wire receipt cannot clear unrelated text or a command awaiting claim restoration', async t => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'localStorage', before)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  for (const f of [
    fixture('other', 'same'),
    fixture('/ag next', '/ag next', { command: { token: '/ag' } }),
    fixture('same', 'same', { quotes: [{ text: 'same' }] })
  ]) {
    Object.defineProperty(globalThis, 'localStorage', { value: f.area, configurable: true })
    const original = f.input.state.getSnapshot().draft
    const off = f.mount()
    await waitFor(() => !!f.notices.length)
    off()
    assert.equal(f.input.state.getSnapshot().draft, original)
    assert.equal(f.area.getItem(draftKey), f.saved)
    assert.deepEqual(f.notices, ['late'])
  }
})

test('an exact queue withdrawal retires the ID without reporting delivery to the model', async () => {
  const f = fixture()
  const splice = (seq: number, inserted: unknown[], removedCount: number, outcome?: string) => ({
    event: {
      type: 'agent/inbox/spliced',
      seq,
      data: { target: 'next-turn', start: 0, inserted, removedCount, outcome }
    }
  })
  const message = f.entry.event.data
  const off = f.mount([
    splice(11, [message], 0),
    splice(12, [], 1),
    splice(13, [message], 0),
    splice(14, [], 1, 'canceled')
  ])
  await waitFor(() => !!f.notices.length)
  off()
  assert.deepEqual(f.notices, ['withdrawn'])
  assert.equal(f.current(), undefined)
  assert.equal(f.input.state.getSnapshot().draft, '')
  assert.deepEqual(f.calls, [])
})
