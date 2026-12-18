import test from 'node:test'
import assert from 'node:assert/strict'
import { graphClock } from '../src/main/commands.ts'
const source = '../src/native/recovery.mjs'
const { bounded, checkSession, diagnosticRing, interruptedText, references } = await import(source)

test('lost receipt keeps native feedback unless the same chat shows the recovery actions', async () => {
  const script = '../scripts/workbench-ui.mjs'
  const { cancellationToast } = await import(script)
  for (const state of ['visible', 'hidden', 'absent', 'unmounted']) {
    const messages: string[] = []
    let render: (() => void) | undefined
    const view = {
      CSS: { escape: (id: string) => id },
      document: {
        querySelector: (key: string) => {
          assert.equal(key, '[data-ag-admission="current"] [role="status"]')
          return state === 'absent' ? null : { getClientRects: () => (state === 'visible' ? [{}] : []) }
        }
      },
      requestAnimationFrame(f: () => void) {
        render = f
        return 12
      },
      cancelAnimationFrame(id: number) {
        assert.equal(id, 12)
        render = undefined
      }
    }
    const off = cancellationToast(
      'current',
      { code: 'gateway/cancelled', message: 'Interrupted' },
      (m: string) => messages.push(m),
      view
    )
    if (state === 'unmounted') off()
    render?.()
    assert.deepEqual(
      messages,
      state === 'absent' || state === 'hidden' ? ['Interrupted (gateway/cancelled)'] : []
    )
  }
})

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

test('no resubmission across generation loss, pending inputs and session replacement', async () => {
  const pending = new Map()
  const values = {
    inbox: { 'next-turn': [] as string[], 'next-step': [] as string[] },
    userQuestions: { active: [] as string[] }
  }
  const status = {
    running: false,
    openState: 'open',
    pendingSubmissions: [] as string[],
    awaitingFirstTurn: false
  }
  const generation = { id: 1 }
  let seq = -1
  let online = true,
    running = false,
    replaced = false,
    migrate = false,
    fail = false,
    changed = false
  const binding = {
    sessionId: 'A',
    session: { getSnapshot: () => status },
    eventSource: { getSnapshot: () => ({ entries: [] }) }
  }
  const connection = {
    state: { getSnapshot: () => (online ? 'connected' : 'disconnected') },
    generation: { getSnapshot: () => (changed ? {} : generation) }
  }
  const scope = {
    get: () => connection,
    uiSession: { pendingInteractions: { getSnapshot: () => pending } },
    sessions: { binding: () => (replaced ? undefined : binding) },
    remote: {
      session: {
        list: async () => ({ ok: !fail, value: { items: [{ sessionId: 'A', running }] } }),
        projections: async () => ({
          ok: true,
          value: { kind: migrate ? 'migration-required' : 'sequenced', values, asOfSeq: seq }
        })
      }
    }
  }
  const check = () => checkSession(scope, binding, new AbortController().signal)
  assert.equal(await check(), 'idle')
  seq = 1
  assert.equal(await check(), 'offline')
  seq = -1
  running = true
  assert.equal(await check(), 'running')
  pending.set('A', {})
  assert.equal(await check(), 'waiting')
  pending.clear()
  running = false
  values.userQuestions.active.push('question')
  assert.equal(await check(), 'waiting')
  values.userQuestions.active.pop()
  for (const queue of [status.pendingSubmissions, ...Object.values(values.inbox)]) {
    queue.push('pending')
    assert.equal(await check(), 'running')
    queue.pop()
  }
  status.awaitingFirstTurn = true
  assert.equal(await check(), 'running')
  status.awaitingFirstTurn = false
  status.openState = 'loading'
  assert.equal(await check(), 'offline')
  status.openState = 'open'
  replaced = true
  assert.equal(await check(), 'offline')
  replaced = false
  migrate = true
  assert.equal(await check(), 'offline')
  migrate = false
  fail = true
  assert.equal(await check(), 'offline')
  fail = false
  changed = true
  assert.equal(await check(), 'offline')
  changed = false
  online = false
  assert.equal(await check(), 'offline')
  online = true
  assert.equal(await check(), 'idle')
})

test('a blocked handoff appends once when the same DSH editor releases the command, never to another binding', async () => {
  const script = '../scripts/workbench-ui.mjs'
  const { keepAnswers } = await import(script)
  for (const replaced of [false, true]) {
    const listeners = new Set<() => void>()
    let phase = 'submitting'
    const buffer = ['untouched draft']
    const input = {
      for: () => ({
        state: {
          getSnapshot: () => ({ phase }),
          subscribe: (fn: () => void) => {
            listeners.add(fn)
            return () => listeners.delete(fn)
          }
        }
      }),
      requestDraftInitialization: (
        _binding: unknown,
        options: { prompt: string; whenDraftExists: string }
      ) => {
        assert.equal(options.whenDraftExists, 'append')
        if (phase !== 'plain') return 'blocked'
        buffer.push(options.prompt)
        return 'applied'
      }
    }
    const binding = {
      sessionId: 'A',
      ctx: { get: () => ({ input }) },
      session: { getSnapshot: () => ({ removed: false }) }
    }
    let current: unknown = binding
    keepAnswers({ sessions: { binding: () => current } }, binding, 'answer')
    assert.equal(listeners.size, 1)
    if (replaced) current = {}
    phase = 'plain'
    listeners.forEach(fn => fn())
    listeners.forEach(fn => fn())
    assert.equal(listeners.size, 0)
    assert.deepEqual(buffer, replaced ? ['untouched draft'] : ['untouched draft', 'answer'])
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
