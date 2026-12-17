import test from 'node:test'
import assert from 'node:assert/strict'
import {
  admittedSince, clearDelivered, handoffOnce, reconcileAdmissions
} from '../src/native/admission.mjs'
import {
  ADDRESS, ID, OTHER, composer, deferred, hold, message, page, realm, sender, stage, wire
} from './admission-kit.ts'

test('reconciliation: a stale inherited foreign or non-user history row supplies no receipt evidence', async () => {
  for (const fault of ['floor', 'source', 'prefix', 'session']) {
    const row = message(11)
    const rows: unknown[] = [row]
    if (fault === 'floor') row.event.seq = 10
    if (fault === 'source') row.event.data.source.kind = 'agent-instructions'
    if (fault === 'prefix') rows.push({
      type: 'event', event: { seq: 12, type: 'session/end-seed', data: { inherited: true } }
    })
    if (fault === 'session') row.event.sessionId = 'B'
    const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: page(20, rows) }])
    const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID]))
    w.done()
    assert.equal(result.found.size, 0, fault)
    assert.equal(result.evidence.size, 0, fault)
  }
  // Positive control uses the same public reader and request ID.
  const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: page(20, [message(11)]) }])
  const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID]))
  w.done()
  assert.deepEqual([...result.found], [ID])
})

test('reconciliation: wrong wire content and edited drafts survive an awaited clear', async () => {
  const { ledger } = realm()
  await hold(ledger)
  const record = ledger.snapshot('A').records[0]
  const wrongWire = composer()
  assert.equal(await clearDelivered(record, wrongWire, undefined, 7, undefined, 'other'), false)
  assert.equal(wrongWire.state.getSnapshot().draft, 'Write X')
  const edited = composer('Write Y')
  assert.equal(await clearDelivered(record, edited, undefined, 7, undefined, 'Write X'), false)
  assert.equal(edited.state.getSnapshot().draft, 'Write Y')
  const matching = composer()
  assert.equal(await clearDelivered(record, matching, undefined, 7, undefined, 'Write X'), true)
  assert.equal(matching.state.getSnapshot().draft, '')
  // clearDelivered changes the editor only; a reader/owner must still settle the record.
  assert.equal(ledger.snapshot('A').records[0].requestId, ID)
})

test('reconciliation: an edit during remote events lookup survives the late receipt', { timeout: 2000 }, async t => {
  const { ledger } = realm()
  await hold(ledger)
  stage(t, { __agAdmissions: ledger, localStorage: undefined, __AG_PRODUCT__: undefined })
  const input = composer()
  const entered = deferred<void>()
  const reply = deferred<unknown>()
  const notice = deferred<string>()
  let signal: AbortSignal | undefined
  const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: async () => {
    entered.resolve()
    return reply.promise
  } }], 'capture')
  const off = reconcileAdmissions({
    ledger, id: 'A', input,
    inbox: undefined, conversation: undefined,
    eventSource: { getSnapshot: () => ({ sessionId: 'A', entries: [] }), subscribe: () => () => {} },
    notify: (value: string) => notice.resolve(value),
    history: (wanted: Set<string>, floor: number, actual: AbortSignal) => {
      signal = actual
      return admittedSince(w.remote, ADDRESS, floor, wanted, actual)
    }
  })
  t.after(off)
  await entered.promise
  assert.ok(signal instanceof AbortSignal)
  assert.equal(w.signals[0], signal)
  input.setDraft('Write Y')
  reply.resolve(page(20, [message(11)]))
  assert.equal(await notice.promise, 'late')
  w.done()
  assert.equal(input.state.getSnapshot().draft, 'Write Y')
  assert.equal(ledger.snapshot('A').records.length, 0)
})

test('handoff: failed durable write and lost target preserve the original hold without sending', async () => {
  for (const fault of ['write', 'target']) {
    const { ledger } = realm()
    await hold(ledger)
    let active = true
    ledger.durable = async () => {
      if (fault === 'target') active = false
      return fault === 'write' ? 'failed' : 'saved'
    }
    const spy = sender(async () => ({ ok: true }))
    const result = await handoffOnce(spy.session, 'different', ledger, 'unconfirmed', {
      prior: ledger.snapshot('A').records, active: () => active
    })
    assert.equal(result.error.code, fault === 'write' ? 'ag/admission-unsaved' : 'ag/admission-cancelled')
    assert.equal(spy.calls.length, 0)
    assert.equal(ledger.snapshot('A').records[0].requestId, ID)
    assert.equal(ledger.snapshot('A').records[0].released, false)
  }
})

test('handoff: an identical retry emits the original ID and retires its unused new echo', async () => {
  const { ledger } = realm()
  await hold(ledger)
  const spy = sender(async () => ({ ok: true }))
  assert.deepEqual(await handoffOnce(spy.session, 'Write X', ledger), { ok: true })
  assert.deepEqual(spy.calls.map(call => [call.requestId, call.mode, call.content]), [
    [ID, 'queue', [{ type: 'text', text: 'Write X' }]]
  ])
  assert.deepEqual(spy.retired, [OTHER])
  assert.equal(ledger.snapshot('A').records.length, 0)
})

test('handoff: an in-flight retry holds the session until its explicit reply', { timeout: 2000 }, async () => {
  const { ledger } = realm()
  await hold(ledger)
  const reached = deferred<void>()
  const reply = deferred<{ ok: boolean }>()
  const spy = sender(async () => { reached.resolve(); return reply.promise })
  const first = handoffOnce(spy.session, 'Write X', ledger)
  await reached.promise
  assert.equal(ledger.pending('A', ID), true)
  const second = await handoffOnce(spy.session, 'different', ledger)
  assert.equal(second.error.code, 'ag/admission-pending')
  assert.equal(spy.calls.length, 1)
  reply.resolve({ ok: true })
  assert.deepEqual(await first, { ok: true })
  assert.equal(ledger.pending('A'), false)
})
