import test from 'node:test'
import assert from 'node:assert/strict'
import { admittedSince, handoffOnce, reconcileAdmissions, realmAdmissions } from '../src/native/admission.mjs'
import { admissionKey, admissionRows, admissionState } from '../src/native/admission-store.mjs'
import {
  ADDRESS, ID, OTHER, area, composer, deferred, hold, marker, message, page, realm, relaunch, sender, stage, wire
} from './admission-kit.ts'

test('persistence: restore keeps the original ID and requires review for a different prompt', async () => {
  const first = realm()
  const attempt = await hold(first.ledger)
  const again = relaunch(first.storage)
  assert.equal(again.ledger.snapshot('A').records[0].requestId, ID)
  assert.equal(again.ledger.plan('A', attempt.digest, true, 'queue').requestId, ID)
  assert.equal(again.ledger.plan('A', 'f'.repeat(64), true, 'queue').refuse, true)
  assert.equal(again.ledger.snapshot('A').records[0].released, false)
})

test('persistence: a real handoff writes its attempt before the transport and restores an unknown receipt', async () => {
  const first = realm()
  let calls = 0
  const spy = sender(async () => {
    calls++
    const rows = admissionRows(first.storage.getItem(admissionKey))
    assert.equal(rows[0][1][0].requestId, OTHER)
    assert.equal(first.ledger.pending('A', OTHER), true)
    return { ok: false, error: { code: 'gateway/carrier-lost' } }
  })
  const result = await handoffOnce(spy.session, 'Write X', first.ledger)
  assert.equal(result.error.code, 'gateway/carrier-lost')
  assert.equal(calls, 1)
  assert.equal(relaunch(first.storage).ledger.snapshot('A').records[0].requestId, OTHER)
})

test('persistence: an unavailable account acknowledgement sends zero prompts', async () => {
  const first = realm(area(), { admissionSaved: async () => ({ state: 'failed' }) })
  const spy = sender(async () => ({ ok: true }))
  const result = await handoffOnce(spy.session, 'Write X', first.ledger)
  assert.equal(result.error.code, 'ag/admission-unsaved')
  assert.equal(spy.calls.length, 0)
})

test('persistence: older-page evidence clears only the matching restored draft and removes its key', { timeout: 2000 }, async t => {
  const first = realm()
  await hold(first.ledger)
  const again = relaunch(first.storage)
  stage(t, { __agAdmissions: again.ledger, localStorage: again.storage, __AG_PRODUCT__: undefined })
  const input = composer()
  const notice = deferred<string>()
  const w = wire([
    { request: { address: ADDRESS, maxMessages: 2 }, reply: page(90, [marker(70)], true) },
    { request: { address: ADDRESS, throughSeq: 90, beforeSeq: 70, maxMessages: 2 }, reply: page(90, [message(11)]) }
  ], 'capture')
  let reads = 0
  let mountSignal: AbortSignal | undefined
  const off = reconcileAdmissions({
    ledger: again.ledger, id: 'A', input,
    inbox: undefined, conversation: undefined,
    eventSource: { getSnapshot: () => ({ sessionId: 'A', entries: [marker(90)] }), subscribe: () => () => {} },
    notify: (value: string) => notice.resolve(value),
    history: (wanted: Set<string>, floor: number, signal: AbortSignal) => {
      assert.equal(signal.aborted, false)
      mountSignal = signal
      reads++
      return admittedSince(w.remote, ADDRESS, floor, wanted, signal, 8, 2)
    }
  })
  t.after(off)
  assert.equal(await notice.promise, 'delivered')
  w.done()
  assert.equal(w.signals[0], mountSignal)
  assert.equal(reads, 1)
  assert.equal(input.state.getSnapshot().draft, '')
  assert.equal(again.ledger.snapshot('A').records.length, 0)
  assert.equal(again.storage.getItem(admissionKey), null)
})

test('persistence: realmAdmissions shares the production singleton and restores before use', async t => {
  const previous = realm()
  await hold(previous.ledger)
  const storage = area(Object.fromEntries(previous.storage.map))
  stage(t, { __agAdmissions: undefined, localStorage: storage, __AG_PRODUCT__: undefined })
  const first = realmAdmissions()
  assert.equal(realmAdmissions(), first)
  assert.equal(first.snapshot('A').records[0].requestId, ID)
  first.observe('A', new Set([ID]))
  assert.equal(storage.getItem(admissionKey), null)
})

test('persistence: stored grammar contains digests and IDs and refuses extra plaintext', async () => {
  const first = realm()
  await hold(first.ledger, 'synthetic private words')
  const raw = first.storage.getItem(admissionKey)!
  assert.ok(!raw.includes('synthetic private words'))
  assert.equal(admissionState(raw), raw)
  const doc = JSON.parse(raw)
  doc.sessions[0][1][0].text = 'synthetic private words'
  assert.equal(admissionState(JSON.stringify(doc)), undefined)
  const record = relaunch(first.storage).ledger.snapshot('A').records[0]
  assert.equal(record.draft.input, undefined)
  assert.match(record.draft.text, /^[a-f0-9]{64}$/)
})
