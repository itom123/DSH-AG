import assert from 'node:assert/strict'
import test from 'node:test'
import { observeRenewals } from './studio-renewal.mjs'

const code = 'A1_-BC'
const prior = 'previous-selector'
const live = 'current-selector'
const pending = { attempt: live, code, waiting: false, saving: false }
const waiting = { ...pending, code: undefined, waiting: true }

// Only the lab observer runs. Notifications and reads can disagree, and a
// broken bridge can interrupt the current attempt even while reporting invalid.
function fixture(reply = { error: 'invalid' }, interrupt = false) {
  let notify, renewal
  const calls = []
  const push = value => {
    renewal = value
    notify({ renewal })
  }
  const page = {
    __AG_PRODUCT__: {
      onProfile(callback) {
        notify = callback
        return () => (notify = undefined)
      },
      profile: async () => ({ result: { renewal } }),
      async cancelRenewal(attempt) {
        calls.push(attempt)
        if (interrupt) push(undefined)
        if (reply instanceof Error) throw reply
        return reply
      }
    }
  }
  observeRenewals(page)
  return {
    probe: page.__agRenewals,
    calls,
    push,
    readAs: value => (renewal = value),
    detached: () => !notify && !page.__agRenewals
  }
}

test('held consent rejects only the previous selector and keeps the current pairing', async () => {
  const { probe, calls, push, detached } = fixture()
  push({ ...pending, attempt: prior, code: undefined })
  push(undefined)
  push(undefined)
  push(pending)
  assert.equal(await probe.pairing(code), true)
  assert.equal(await probe.rejectStale('invalid'), true)
  assert.ok(calls.length === 1 && calls[0] === prior)
  assert.equal(await probe.pairing(code), true)
  push(undefined)
  assert.equal(await probe.pairing(code), false)
  assert.deepEqual(probe.finish(), { valid: true, attempts: 2, phases: [] })
  assert.ok(detached())
})

test('the pending read requires exactly the four fields, the displayed code and two false flags', async () => {
  const { probe, push, readAs } = fixture()
  push(pending)
  for (const key of Object.keys(pending)) {
    const copy = { ...pending }
    delete copy[key]
    readAs(copy)
    assert.equal(await probe.pairing(code), false)
  }
  for (const value of [
    null,
    { code, waiting: false },
    { ...pending, extra: true },
    { ...pending, code: 'ABCDEF' },
    { ...pending, waiting: true },
    { ...pending, saving: true },
    { ...pending, waiting: 0 },
    { ...pending, saving: null },
    { ...pending, attempt: prior }
  ]) {
    readAs(value)
    assert.equal(await probe.pairing(code), false)
  }
  assert.equal(probe.finish().valid, true)
})

test('malformed, changing and reused selectors fail closed without returning their contents', async () => {
  for (const sequence of [
    ...['', '  ', null, 1, [live]].map(attempt => [{ ...pending, attempt }]),
    [pending, { ...pending, attempt: prior }],
    [pending, undefined, pending],
    [pending, { ...waiting, attempt: prior }],
    [waiting, { ...waiting, saving: true, code }],
    [waiting, undefined, { ...waiting, saving: true, attempt: prior }]
  ]) {
    const { probe, push, calls } = fixture()
    for (const value of sequence) push(value)
    assert.equal(await probe.pairing(code), false)
    assert.equal(await probe.rejectStale('invalid'), false)
    assert.equal(calls.length, 0)
    const summary = probe.finish()
    assert.equal(summary.valid, false)
    assert.ok(![live, prior].some(value => JSON.stringify(summary).includes(value)))
  }
})

test('success, unrelated errors and a stale stop disguised as invalid all fail the rejection check', async () => {
  for (const [reply, interrupt] of [
    [{ result: undefined }],
    [{ error: 'expired' }],
    [{ error: 'invalid', result: undefined }],
    [Error(prior)],
    [{ error: 'invalid' }, true]
  ]) {
    const { probe, calls, push } = fixture(reply, interrupt)
    push({ ...pending, attempt: prior })
    push(undefined)
    push(pending)
    assert.equal(await probe.rejectStale('invalid'), false)
    assert.ok(calls.length === 1 && calls[0] === prior)
    probe.finish()
  }
})

test('one selector spans checking, pairing, waiting and saving until the grant is adopted', async () => {
  const { probe, push, calls } = fixture()
  push({ ...pending, code: undefined })
  push(pending)
  assert.equal(await probe.rejectStale('invalid'), false)
  assert.equal(calls.length, 0)
  push(waiting)
  push(waiting)
  push({ ...waiting, saving: true })
  push(undefined)
  assert.deepEqual(probe.finish(), { valid: true, attempts: 1, phases: ['waiting', 'saving'] })
})
