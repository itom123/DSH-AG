import test from 'node:test'
import assert from 'node:assert/strict'
import { graphClock } from '../src/main/commands.ts'
const source = '../src/native/recovery.mjs'
const { bounded, diagnosticRing, interruptedText, references } = await import(source)

test('graph budget pauses across overlapping waits and releases once', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let time = 0
  const advance = (ms: number) => {
    time += ms
    t.mock.timers.tick(ms)
  }
  const clock = graphClock(300000, () => time)
  advance(500)
  clock.wait('question', true)
  clock.wait('question', true)
  advance(7200000)
  clock.wait('approval', true)
  clock.wait('question', false)
  clock.wait('unknown', false)
  advance(600000)
  assert.equal(clock.signal.aborted, false)
  clock.wait('approval', false)
  advance(299499)
  assert.equal(clock.signal.aborted, false)
  advance(1)
  assert.equal(clock.signal.aborted, true)
  clock.close()
  const stopped = graphClock(100, () => time)
  stopped.wait('last', true)
  stopped.close()
  stopped.wait('last', false)
  advance(300000)
  assert.equal(stopped.signal.aborted, false)
})

test('an unresponsive unary RPC can time out or be abandoned on unmount', async () => {
  const hold = setTimeout(() => {}, 2000)
  try {
    await assert.rejects(
      bounded(() => new Promise(() => {}), undefined, 8),
      { name: 'TimeoutError' }
    )
    const controller = new AbortController()
    const promise = bounded(() => new Promise(() => {}), controller.signal)
    controller.abort()
    await assert.rejects(promise, { name: 'AbortError' })
    assert.equal(await bounded(() => 5), 5)
  } finally {
    clearTimeout(hold)
  }
})

test('partial output contains only current visible text, never reasoning or tools', () => {
  const row = (type: string, data = {}) => ({ event: { type, data } })
  const attempt = row('assistant/attempt', {
    stream: [
      { type: 'reasoning-chunks', texts: ['hidden'] },
      { type: 'text-chunks', texts: ['first', ' second'] },
      { type: 'tool-call-chunks', texts: ['payload'] }
    ]
  })
  assert.equal(interruptedText([attempt, row('turn/end', { reason: { kind: 'error' } })]), 'first second')
  for (const next of [
    row('assistant/message'),
    row('turn/start'),
    row('turn/end', { reason: { kind: 'completed' } })
  ])
    assert.equal(interruptedText([attempt, next]), '')
})

test('diagnostics only retain bounded categories and local numeric references', () => {
  const ref = references(),
    ring = diagnosticRing()
  assert.equal(ref('private'), ref('private'))
  for (let n = 0; n < 90; n++)
    ring.append({
      session: ref('session-' + n),
      request: ref('private'),
      submissions: Array(11).fill(n),
      text: 'private',
      phase: 'private',
      id: 'secret',
      revision: -9,
      raw: 'private',
      running: true,
      state: 'waiting'
    })
  ring.append({
    seq: 'private',
    submissions: ['private', {}, 2],
    phase: 'plain',
    pending: 'question',
    questions: 4
  })
  ring.append('unresponsive')
  const result = ring.read()
  assert.doesNotMatch(result, /private|secret|revision|session-|text/)
  const { records } = JSON.parse(result)
  assert.equal(records.length, 48)
  assert.equal(records[0].submissions.length, 8)
  assert.equal(records.at(-1).renderer, 'unresponsive')
  assert.deepEqual(records.at(-2).submissions, [2])
  assert.equal(records.at(-2).questions, 4)
})
