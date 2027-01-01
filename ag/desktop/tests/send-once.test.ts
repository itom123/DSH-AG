// Send once, pay once. The installed DSH driver, session log and prompt
// controller run for real. Only the model step is replaced and held open.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const load = (id: string) => import(id)
async function pinned(name: string, names: string) {
  const url = import.meta.resolve('@deepseek-ai/dsh-' + name) + '?test-send-once'
  const hook = registerHooks({
    load(id, context, next) {
      const result = next(id, context)
      if (id !== url) return result
      return { ...result, source: String(result.source) + '\nexport { ' + names + ' }' }
    }
  })
  try {
    return await load(url)
  } finally {
    hook.deregister()
  }
}
const { ReactLoopAgent, inboxProjectionDefinition: fold } = await pinned(
  'agent-loop',
  'ReactLoopAgent, inboxProjectionDefinition'
)
const { SessionCommandController } = await pinned('api-session-controller', 'SessionCommandController')
const { Context } = await load('@deepseek-ai/cordis')
const { Session } = await load('@deepseek-ai/dsh-session-store')
const { ArraySessionData } = await load('@deepseek-ai/dsh-session-data')
const { guardInstructions, instructionBarrier } = await load('../runtime/ag-ui/instructions.mjs')
const { heldDrafts } = await load('../src/native/held-drafts.mjs')

function host(t: TestContext) {
  const ctx = new Context()
  const agents = new Map()
  ctx.provide('agents', {
    withoutInitiator: (run: () => unknown) => run(),
    get: (id: string) => agents.get(id),
    withInitiator: (_: unknown, run: () => unknown) => run()
  })
  ctx.provide('tools', { getAll: () => [] })
  ctx.provide('systemPrompt', { assemble: async () => ({ contexts: [] }) })
  ctx.provide('attachments', { admitPromptContent: async (content: unknown) => content })
  ctx.provide('fileUploads', {
    bindPrompt: () => ({ commit() {}, [Symbol.dispose]() {} }),
    retirePrompt() {}
  })
  const controller = new SessionCommandController(ctx, {
    resolveAgent: async (id: string) => ({ agent: agents.get(id) })
  })
  instructionBarrier.apply(ctx, { wait: 0 })
  t.after(guardInstructions(ctx, { settle: async () => undefined }, () => true))
  function open(id: string, log: any[] = []) {
    const data = new ArraySessionData({ header: { id }, events: [...log], inheritedEventCount: 0 })
    const session = Session.fromData(data, { mode: log.length ? 'restore' : 'create' })
    const events = (): any[] => session.snapshotEvents()
    const inbox = () => events().reduce(fold.apply, fold.init())
    const agent = new ReactLoopAgent(
      ctx,
      id,
      { provider: 'local', model: 'stub' },
      session,
      { inbox, modelSelection: () => ({ pending: null, lastUsed: null }) },
      log.filter(e => e.type === 'turn/start').length,
      new AbortController().signal
    )
    agents.set(id, agent)
    t.after(() => agent.scope.dispose())
    const requests: string[] = []
    let finish: (() => void) | undefined
    agent.step = async ({ messages }: any) => {
      const { signal } = agent.phase.abort
      requests.push(...messages.map((m: any) => m.content[0]?.text))
      for (const m of messages) session.append('user/message', m, { surfaceOp: 'append' })
      await new Promise<void>(resolve => {
        finish = resolve
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      return { kind: 'completed' }
    }
    const prompt = (requestId: string, content: any[], mode = 'queue') =>
      controller.prompt({ sessionId: id, content, mode, requestId }, { kind: 'user', rpcId: requestId })
    const send = (requestId: string, text: string, mode?: string) =>
      prompt(requestId, [{ type: 'text', text }], mode)
    const until = async (count: number) => {
      for (let i = 0; i < 200 && requests.length < count; i++) await new Promise(r => setTimeout(r, 2))
      assert.equal(requests.length, count)
    }
    const answer = async () => {
      const done = finish
      finish = undefined
      done?.()
      await new Promise(r => setTimeout(r, 5))
    }
    const drafts = () =>
      heldDrafts(
        events().map(event => ({ type: 'event', event })),
        inbox().queues,
        id
      )
    return {
      agent,
      events,
      requests,
      prompt,
      send,
      until,
      answer,
      drafts,
      cancel: () => controller.cancel({ sessionId: id })
    }
  }
  return { open }
}

test('a second Send after a lost reply reaches the model once and comes back as a draft', async t => {
  const a = host(t).open('a')
  await a.send('first', 'write the report')
  await a.until(1)
  // The client never saw that reply. Its next Send carries a new request ID.
  assert.deepEqual(await a.send('second', 'write the report'), { accepted: true })
  await a.answer()
  await a.agent.whenIdle()
  assert.deepEqual(a.requests, ['write the report'])
  assert.deepEqual(
    a.drafts().map((d: any) => [d.text, d.requestId, d.reason]),
    [['write the report', 'second', 'repeat']]
  )
})

test('sending the same text once more is the confirmation', async t => {
  const a = host(t).open('a')
  await a.send('first', 'go on')
  await a.until(1)
  await a.send('second', 'go on')
  await a.send('third', 'go on')
  await a.answer()
  await a.until(2)
  await a.answer()
  await a.agent.whenIdle()
  assert.deepEqual(a.requests, ['go on', 'go on'])
  assert.deepEqual(
    a
      .events()
      .filter((e: any) => e.type === 'user/message')
      .map((e: any) => e.data.source.rpcId),
    ['first', 'third']
  )
})

test('a queued copy is found too, also when it steers', async t => {
  const a = host(t).open('a')
  await a.send('running', 'long task')
  await a.until(1)
  await a.send('queued', 'then this')
  await a.send('copy', 'then this')
  await a.send('steer', 'long task', 'steer')
  await a.answer()
  await a.until(2)
  await a.answer()
  await a.agent.whenIdle()
  assert.deepEqual(a.requests, ['long task', 'then this'])
  assert.deepEqual(
    a.drafts().map((d: any) => d.requestId),
    ['copy', 'steer']
  )
})

test('a repeat after the answer, a different message and other attachments are ordinary', async t => {
  const a = host(t).open('a')
  await a.send('one', 'continue')
  await a.until(1)
  await a.answer()
  await a.agent.whenIdle()
  await a.send('two', 'continue')
  await a.until(2)
  await a.send('three', 'continue, but shorter')
  const file = (path: string) => [
    { type: 'text', text: 'continue' },
    { type: 'text', text: path }
  ]
  await a.prompt('four', file('a.txt'))
  await a.prompt('five', file('b.txt'))
  for (let n = 2; n < 5; n++) {
    await a.answer()
    await a.until(Math.min(5, n + 1))
  }
  await a.answer()
  await a.agent.whenIdle()
  assert.deepEqual(a.drafts(), [])
  assert.equal(a.events().filter((e: any) => e.type === 'user/message').length, 5)
})

test('after Stop the same text may be sent again at once', async t => {
  const a = host(t).open('a')
  await a.send('one', 'try this')
  await a.until(1)
  await a.cancel()
  await a.agent.whenIdle()
  await a.send('two', 'try this')
  await a.until(2)
  await a.answer()
  await a.agent.whenIdle()
  assert.deepEqual(a.drafts(), [])
})

test('sessions do not share a memory, and a restart keeps the held draft readable', async t => {
  const h = host(t)
  const a = h.open('a')
  const b = h.open('b')
  await a.send('a1', 'same words')
  await b.send('b1', 'same words')
  await a.until(1)
  await b.until(1)
  await a.send('a2', 'same words')
  await a.answer()
  await b.answer()
  await a.agent.whenIdle()
  await b.agent.whenIdle()
  assert.equal(b.drafts().length, 0)
  const restored = h.open('a', a.events())
  assert.deepEqual(
    restored.drafts().map((d: any) => d.requestId),
    ['a2']
  )
  assert.deepEqual(restored.requests, [])
})
