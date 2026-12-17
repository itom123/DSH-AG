import test from 'node:test'
import assert from 'node:assert/strict'
import { admittedSince, deliveredIds } from '../src/native/admission.mjs'
import { ADDRESS, ID, OTHER, marker, message, page, wire } from './admission-kit.ts'

test('events: backward reads pin the first cut and preserve address and cancellation', async () => {
  const controller = new AbortController()
  const w = wire([
    { request: { address: ADDRESS, maxMessages: 2 }, reply: page(90, [marker(70), marker(90)], true) },
    { request: { address: ADDRESS, maxMessages: 2, throughSeq: 90, beforeSeq: 70 },
      reply: page(90, [message(11), marker(69)], true) }
  ], controller.signal)
  const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID]), controller.signal, 8, 2)
  w.done()
  assert.deepEqual([...result.found], [ID])
  assert.equal(result.complete, true)
  assert.deepEqual(result.evidence.get(ID), {
    seq: 11, live: false, text: 'Write X', requestId: ID,
    messageId: 'message-1', source: 'user', sessionId: 'A', state: 'recorded'
  })
})

test('events: floor exhaustion and a page budget have different completeness', async () => {
  const first = { request: { address: ADDRESS, maxMessages: 2 }, reply: page(90, [marker(70)], true) }
  const short = wire([first])
  const limited = await admittedSince(short.remote, ADDRESS, 10, new Set([ID]), undefined, 1, 2)
  short.done()
  assert.deepEqual([[...limited.found], limited.complete], [[], false])
  const all = wire([first, {
    request: { address: ADDRESS, maxMessages: 2, throughSeq: 90, beforeSeq: 70 },
    reply: page(90, [marker(11), marker(69)], true)
  }])
  const exhausted = await admittedSince(all.remote, ADDRESS, 10, new Set([ID]), undefined, 8, 2)
  all.done()
  assert.deepEqual([[...exhausted.found], exhausted.complete], [[], true])
})

test('events: unknown floor reads to history exhaustion without replay', async () => {
  const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: page(20, [marker(0)], false) }])
  const result = await admittedSince(w.remote, ADDRESS, -1, new Set([ID]))
  w.done()
  assert.deepEqual([[...result.found], result.complete], [[], true])
})

test('events: inherited prefix is not a child receipt and stops backward walking', async () => {
  const seed = { type: 'event', event: { seq: 12, type: 'session/end-seed', data: { inherited: true } } }
  const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: page(20, [message(11), seed], true) }])
  const result = await admittedSince(w.remote, ADDRESS, -1, new Set([ID]))
  w.done()
  assert.deepEqual([[...result.found], result.complete], [[], true])
})

test('events: foreign session and non-user rows never supply an owned receipt', async () => {
  const foreign = message(12)
  foreign.event.sessionId = 'B'
  const nonUser = message(13, 'Write X', OTHER)
  nonUser.event.data.source.kind = 'agent-instructions'
  const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: page(20, [foreign, nonUser]) }])
  const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID, OTHER]))
  w.done()
  assert.equal(result.found.size, 0)
  assert.equal(result.evidence.size, 0)
})

test('events: failure malformed reply and foreign page metadata prove no completion', async () => {
  for (const reply of [
    { ok: false, error: { code: 'gateway/carrier-lost' } },
    { ok: true, value: { cursor: 20, records: null, hasMore: false } },
    { ok: true, value: { cursor: 20, records: [message(11)], sessionId: 'B', hasMore: false } }
  ]) {
    const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply }])
    const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID]))
    w.done()
    assert.deepEqual([[...result.found], result.complete], [[], false])
  }
})

test('events: cancellation before a read sends zero calls and in-flight cancellation is forwarded', async () => {
  const before = new AbortController()
  before.abort(new Error('cancel before read'))
  const empty = wire([], before.signal)
  await assert.rejects(admittedSince(empty.remote, ADDRESS, 10, new Set([ID]), before.signal), /cancel before read/)
  empty.done()
  const during = new AbortController()
  const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: async signal => {
    assert.equal(signal, during.signal)
    during.abort(new Error('cancel during read'))
    signal!.throwIfAborted()
  } }], during.signal)
  await assert.rejects(admittedSince(w.remote, ADDRESS, 10, new Set([ID]), during.signal), /cancel during read/)
  w.done()
})

test('events: non-progressing and empty backward pages terminate incomplete', async () => {
  for (const records of [[], [marker(70)]]) {
    const w = wire([
      { request: { address: ADDRESS, maxMessages: 2 }, reply: page(90, [marker(70)], true) },
      { request: { address: ADDRESS, maxMessages: 2, throughSeq: 90, beforeSeq: 70 }, reply: page(90, records, true) }
    ])
    const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID]), undefined, 8, 2)
    w.done()
    assert.deepEqual([[...result.found], result.complete], [[], false])
  }
})

test('events: a continuable child keeps its durable parent address', async () => {
  const address = Object.freeze({ kind: 'subagent', parentSessionId: 'P', childSessionId: 'A', mode: 'continuable' })
  const w = wire([{ request: { address, maxMessages: 100 }, reply: page(20, [message(11)]) }])
  const result = await admittedSince(w.remote, address, 10, new Set([ID]))
  w.done()
  assert.deepEqual([...result.found], [ID])
})

test('events: loaded window absence is resolved by passive older-page evidence', async () => {
  const window = [marker(90)]
  assert.equal(deliveredIds(window).has(ID), false)
  const w = wire([{ request: { address: ADDRESS, maxMessages: 100 }, reply: page(90, [message(11), ...window]) }])
  const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID]))
  w.done()
  assert.deepEqual([...result.found], [ID])
})

test('events: a newer queue withdrawal remains attached to an older insertion', async () => {
  const data = message(11).event.data
  const insertion = { type: 'event', event: { seq: 11, type: 'agent/inbox/spliced', data: {
    target: 'next-turn', start: 0, inserted: [data], removedCount: 0
  } } }
  const removal = { type: 'event', event: { seq: 20, type: 'agent/inbox/spliced', data: {
    target: 'next-turn', start: 0, inserted: [], removedCount: 1, outcome: 'canceled'
  } } }
  const w = wire([
    { request: { address: ADDRESS, maxMessages: 2 }, reply: page(30, [removal], true) },
    { request: { address: ADDRESS, maxMessages: 2, throughSeq: 30, beforeSeq: 20 }, reply: page(30, [insertion]) }
  ])
  const result = await admittedSince(w.remote, ADDRESS, 10, new Set([ID]), undefined, 8, 2)
  w.done()
  assert.deepEqual([...result.found], [ID])
  assert.equal(result.evidence.get(ID).state, 'withdrawn')
})
