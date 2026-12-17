// Future supervised synthetic/static-source tests only. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { pendingTurnStopAvailability } from '../src/native/pending-turn-stop.mjs'

const source = file => readFile(new URL('../src/native/' + file, import.meta.url), 'utf8')
const pending = text => text.slice(text.indexOf('  function Pending('), text.indexOf('  function Monitor('))

test('pending-stop-r2: both languages explicitly disclose unavailable and no dispatch', () => {
  for (const locale of ['en', 'zh']) {
    const state = pendingTurnStopAvailability(locale)
    assert.equal(state.status, 'unavailable')
    assert.equal(state.code, 'AG_EXACT_TURN_STOP_UNAVAILABLE')
    assert.ok(state.label.length && state.detail.length)
  }
  assert.match(pendingTurnStopAvailability('en').detail, /No stop request was sent/)
})

test('pending-stop-r2: arbitrary consent and route claims never enable session cancel', () => {
  let effects = 0
  const session = { cancel: () => { effects++ } }
  for (const edition of ['personal', 'managed'])
    assert.equal(pendingTurnStopAvailability('en', { edition, session, approved: true }).status, 'unavailable')
  assert.equal(effects, 0)
})

test('pending-stop-r2: simultaneous stale Stop and current approval never invoke either callback', async () => {
  let effects = 0
  const hostile = { cancel: () => { effects++ }, answer: () => { effects++ } }
  const states = await Promise.all(Array.from({ length: 32 }, () =>
    Promise.resolve().then(() => pendingTurnStopAvailability('en', hostile))))
  assert.ok(states.every(state => state.status === 'unavailable'))
  assert.equal(effects, 0)
})

test('pending-stop-r2: same Session object and changed binding cannot authorize another turn', () => {
  const session = Object.freeze({})
  const first = { session, turn: 'old' }, second = { session, turn: 'new' }
  assert.notEqual(first, second)
  assert.equal(pendingTurnStopAvailability('en', first), pendingTurnStopAvailability('en', second))
  assert.equal(pendingTurnStopAvailability('en', second).status, 'unavailable')
})

test('pending-stop-r2: replaced account session turn and connection generation stay held', () => {
  for (const owner of [null, {}, { account: 'other' }, { session: 'other' }, { turn: 'next' }, { generation: 'reconnected' }])
    assert.equal(pendingTurnStopAvailability('en', owner).status, 'unavailable')
})

test('pending-stop-r2: restart-like empty or stale seeds cannot admit work', () => {
  for (const seed of [undefined, '', '{}', '{"pending":true}', '{"accepted":true}', '{"approved":true}'])
    assert.equal(pendingTurnStopAvailability('en', seed).status, 'unavailable')
})

test('pending-stop-r2: interrupted write fragments and storage errors cannot clear a hold', () => {
  for (const seed of ['{', '{"decision":', '{"decision":"resume"', new Error('disk full'), new Error('rename interrupted')])
    assert.equal(pendingTurnStopAvailability('en', seed).status, 'unavailable')
})

test('pending-stop-r2: availability never reads transport storage or pending getters', () => {
  const poison = new Proxy({}, { get() { throw Error('must not access state') } })
  assert.equal(pendingTurnStopAvailability(poison, poison).status, 'unavailable')
})

test('pending-stop-r2: immutable unavailable receipt cannot be converted into admission', () => {
  const state = pendingTurnStopAvailability('en')
  assert.ok(Object.isFrozen(state))
  assert.throws(() => { state.status = 'accepted' }, TypeError)
  assert.equal(pendingTurnStopAvailability('en').status, 'unavailable')
})

test('pending-stop-r2: actual pending control contains no legacy cancellation call or click dispatch', async () => {
  const text = await source('recovery.jsx'), part = pending(text)
  assert.ok(part.includes('pendingTurnStopAvailability(locale)'))
  assert.match(part, /<button type="button" disabled aria-label=\{stopState.label\}/)
  assert.match(part, /role="status" data-ag-pending-stop="unavailable"/)
  assert.doesNotMatch(part, /requestCancellation|\.cancel\(|onClick=\{stop\}|function stop\(/)
  assert.doesNotMatch(text, /from ['"].*cancellation-boundary/)
})

test('pending-stop-r2: actual pending control retains question focus and manual reconnect', async () => {
  const part = pending(await source('recovery.jsx'))
  assert.match(part, /onClick=\{\(\) => focus\(id\)\}/)
  assert.match(part, /onClick=\{\(\) => connection.reconnect\(\)\}/)
  assert.match(part, /if \(!current \|\| current.review \|\| \(!running && !graph\)\) return null/)
})

test('pending-stop-r2: command-specific Graph Stop and one-shot native approval callbacks remain', async () => {
  assert.match(await source('composer.jsx'), /await read\(api.stop\(id, command\)\)/)
  const approval = await source('approval.jsx')
  assert.match(approval, /onAllow: \(\) => approval.answer\('allowed-once'\)/)
  assert.match(approval, /onReject: \(\) => approval.answer\('rejected'\)/)
  assert.match(approval, /canAnswer: \(\) => approval.answerable/)
})

test('pending-stop-r2: availability has no journal replay or upstream mutation machinery', async () => {
  const text = await source('pending-turn-stop.mjs')
  assert.doesNotMatch(text, /\bimport\b|writeFile|localStorage|indexedDB|\.decide\(|\.cancel\(|\.answer\(|setTimeout|queueMicrotask/)
})

test('pending-stop-r2: independent recovery review and paid-send warnings remain in actual caller', async () => {
  const text = await source('recovery.jsx')
  assert.match(text, /input.submit\(retry.mode, 'click'\)/)
  assert.match(text, /const revoke = ledger.release\(id\)/)
  assert.match(text, /function cancel\(\) \{\s*ledger.dismiss\(id\)/)
  assert.match(text, /function verify\(/)
})
