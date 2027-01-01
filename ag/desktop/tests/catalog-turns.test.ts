// Run the pinned driver, inbox, selection projection, request builder and
// settlement in process. Only the adapter and its transports are synthetic.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { searchFixture, toolReply } from './search-fixture.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { routeIpc } from './fixtures/route-ipc.ts'

const load = (name: string) => import(name)
const url = import.meta.resolve('@deepseek-ai/dsh-agent-loop') + '?catalog-turns'
const store = import.meta.resolve('@deepseek-ai/dsh-session-store') + '?catalog-turns'
const hook = registerHooks({
  load(id, context, next) {
    const result = next(id, context)
    if (id === store)
      return {
        ...result,
        source:
          String(result.source) +
          '\nexport const states = [requestHeaderStateDefinition, requestContextStateDefinition, toolHistoryStateDefinition]'
      }
    return id !== url
      ? result
      : {
          ...result,
          source: String(result.source) + '\nexport { ReactLoopAgent, inboxProjectionDefinition }'
        }
  }
})
const [{ ReactLoopAgent, inboxProjectionDefinition: inbox }, { Session, states }] = await Promise.all([
  load(url),
  load(store)
]).finally(() => hook.deregister())
const { Context } = await load('@deepseek-ai/cordis')
const { ArraySessionData } = await load('@deepseek-ai/dsh-session-data')
const { modelSelectionProjectionDefinition: selections } = await load('@deepseek-ai/dsh-agent')
const { createUserMessage } = await load('@deepseek-ai/dsh-llm')
const { gateway } = await load('../runtime/ag-ui/gateway.mjs')
const { plainRefusals } = await load('../runtime/ag-ui/retry.mjs')
const provider = 'ag-1'
const haiku = 'claude-haiku-5-5'
const opus = 'claude-opus-5-5'
const group = {
  provider,
  name: 'Group',
  revision: 'a'.repeat(64),
  models: [
    { id: haiku, context: 200000 },
    { id: opus, context: 1000000 }
  ]
}
const stop = { type: 'finish', reason: { kind: 'stop' } }
const empty = {
  type: 'finish',
  reason: { kind: 'error', failure: { message: 'raw', code: 'EMPTY_RESPONSE' } }
}
const answer = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'done' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } },
  stop
]

function fixture(t: TestContext, nativeTools = false) {
  routeIpc(t)
  const ctx = new Context()
  const sessions = new Map()
  const agents = new Map()
  const calls: any[] = []
  const replies: any[][] = []
  const gates: (() => Promise<void>)[] = []
  ctx.provide('agents', {
    list: () => [...agents.values()],
    get: (id: string) => agents.get(id),
    withInitiator: (_: unknown, run: () => unknown) => run(),
    withoutInitiator: (run: () => unknown) => run()
  })
  if (nativeTools) ctx.provide('agentLoop', { config: { maxParallelToolCalls: { get: () => 2 } } })
  else ctx.provide('tools', { getAll: () => [] })
  let project = (_input: unknown) => ({ schemas: [] })
  ctx.provide('systemPrompt', {
    tools: (fn: typeof project) => {
      project = fn
      return () => {}
    },
    section: () => () => {},
    getSectionOrder: () => 0,
    assemble: async (input: any) => ({
      contexts: [],
      tools: project({ ...input, scope: input.toolStep.agent }).schemas,
      systemUpdates: () => []
    }),
    refreshContext: (value: unknown) => value
  })
  ctx.provide('llm', {
    prepareCall: async (config: any) => ({
      config,
      adapterDefaults: {},
      context: { contextWindow: group.models.find(m => m.id === config.model)?.context },
      stream(options: any) {
        return ctx.waterfall('llm/stream', options, async function* () {
          calls.push(options)
          await gates.shift()?.()
          yield* replies.shift() ?? answer
        })
      }
    })
  })
  const before = new Set(process.listeners('message'))
  const noop = () => {}
  const inert: any = new Proxy(noop, {
    get: (_, k) => (k === 'then' ? undefined : inert),
    apply: () => inert
  })
  const shell = new Proxy(
    {
      sessions,
      agents,
      get: noop,
      emit: noop,
      effect(setup: () => () => void) {
        t.after(setup())
      },
      on(name: string, callback: (...args: any[]) => any, flags: any) {
        if (
          [
            'session/event',
            'agent/inbox/inserted',
            'agent/inbox/discarded',
            'agent/inbox/claimed',
            'agent/request',
            'agent/request-finish',
            'llm/stream'
          ].includes(name)
        )
          return ctx.on(name, callback, flags)
        return noop
      },
      piAiProviders: { register: () => Object.assign(noop, { replace: noop }) }
    },
    { get: (target, key) => Reflect.get(target, key) ?? inert }
  )
  gateway('http://127.0.0.1:9', [group], 'fixture', 'en').apply(shell)
  const receive = process.listeners('message').find(fn => !before.has(fn)) as (event: unknown) => void
  receive({ type: 'ag:connected' })
  t.after(async () => {
    await ctx.fiber.dispose()
  })
  const publish = (route = group) => receive({ type: 'ag:route', route })
  let serial = 0
  function open(history: any[] = [], id = 'original') {
    const data = new ArraySessionData(
      { header: { id }, events: [...history], inheritedEventCount: 0 },
      {
        getState(view: any, key: string) {
          const state = states.find((s: any) => s.key === key)
          return { meta: {}, value: view.events.reduce(state.apply, state.init()) }
        }
      }
    )
    const session = Session.fromData(data, { mode: history.length ? 'restore' : 'create' })
    // A detached in-memory Session has no store publication entry.
    const append = session.append.bind(session)
    session.append = (...args: any[]) => {
      const event = append(...args)
      ctx.emit('session/event', session, event)
      return event
    }
    sessions.set(id, session)
    const events = (): any[] => session.snapshotEvents()
    const agent = new ReactLoopAgent(
      ctx,
      id,
      { provider, model: haiku },
      session,
      {
        inbox: () => events().reduce(inbox.apply, inbox.init()),
        modelSelection: () => events().reduce(selections.apply, selections.init())
      },
      history.filter(e => e.type === 'turn/start').length,
      new AbortController().signal
    )
    agents.set(id, agent)
    t.after(() => agent.scope.dispose())
    const send = async (kind = 'user', steer = false, text = 'same draft') => {
      const message = createUserMessage({
        source: { kind, rpcId: String(++serial) },
        content: kind === 'retry' ? [] : [{ type: 'text', text }]
      })
      if (steer) agent.steer(message)
      else agent.followup(message)
      await agent.whenIdle()
      return events()
        .filter(e => e.type === 'turn/end')
        .at(-1).data.reason
    }
    const select = (model: string) => agent.model.select({ provider, model })
    return { agent, session, events, send, select }
  }
  return { ctx, open, calls, replies, publish, gates }
}

test('pinned MCP search requires a choice, restores web_search and switches back to webSearch without fallback', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ag-mcp-shapes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const file = join(root, 'cordis.patch.yml')
  let sequence = 0
  const mount = async () => {
    const f = fixture(t, true)
    const a = f.open()
    const h = await searchFixture(t, f.ctx, file, ['qianfan', 'opensearch'])
    const run = async (query: string) => {
      const batch = await h.tools.execute({
        calls: [
          {
            type: 'tool-call',
            id: 'search-' + ++sequence,
            name: 'web_search',
            arguments: JSON.stringify({ queries: [query] })
          }
        ],
        agent: a.agent,
        signal: AbortSignal.timeout(3000)
      })
      return batch.results[0].result
    }
    return { ...h, run, agent: a.agent }
  }
  const first = await mount()
  assert.ok(!first.tools.get('web_search', first.agent))
  assert.equal(first.queries.length, 0)
  await first.choose('qianfan')
  await first.ready(first.agent)
  const basic = await first.run('公开问题')
  assert.equal(basic.isError, false)
  assert.equal(basic.value.content, 'Synthetic MCP answer')
  assert.equal((await first.run('refuse')).isError, true)
  await first.choose('opensearch')
  await first.ready(first.agent)
  const sources = [{ title: '公开示例', url: first.source('opensearch') }]
  const answer = await first.run('second')
  assert.equal(answer.isError, false)
  assert.deepEqual(answer.value.sources, sources)
  assert.doesNotMatch(JSON.stringify(answer.value), /discarded|file:|search_result/)
  assert.deepEqual(first.queries, [
    { server: 'qianfan', name: 'webSearch', args: { query: '公开问题', count: 3 } },
    { server: 'qianfan', name: 'webSearch', args: { query: 'refuse', count: 3 } },
    { server: 'opensearch', name: 'web_search', args: { query: 'second', top_k: 2 } }
  ])
  await first.close()
  const cold = await mount()
  await cold.ready(cold.agent)
  assert.equal(cold.queries.length, 0)
  assert.deepEqual((await cold.run('restored')).value.sources, sources)
  for (const query of ['refuse', 'protocol']) {
    const failure = await cold.run(query)
    assert.equal(failure.isError, true)
    assert.doesNotMatch(JSON.stringify(failure), /公开示例|search_result|source\.fixture|discarded/)
  }
  const empty = await cold.run('empty')
  assert.equal(empty.isError, false)
  assert.deepEqual(empty.value.sources, [])
  assert.equal(empty.value.content, undefined)
  await cold.choose('qianfan')
  await cold.ready(cold.agent)
  assert.equal((await cold.run('back')).isError, false)
  assert.deepEqual(cold.queries, [
    ...['restored', 'refuse', 'protocol', 'empty'].map(query => ({
      server: 'opensearch',
      name: 'web_search',
      args: { query, top_k: 2 }
    })),
    { server: 'qianfan', name: 'webSearch', args: { query: 'back', count: 3 } }
  ])
  assert.equal(first.pages.length + cold.pages.length, 0)
  await cold.close()
})

test('pinned loop selects search per profile, opens a source and follows up without routing private context to MCP', async t => {
  const root = await mkdtemp(join(tmpdir(), 'ag-web-fixture-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const path = join(root, 'cordis.patch.yml')
  const f = fixture(t, true)
  const a = f.open()
  const b = f.open([], 'other')
  const h = await searchFixture(t, f.ctx, path)
  await h.wait(() => !!h.tools.get('web_fetch', a.agent))
  assert.ok(!h.tools.get('web_search', a.agent))
  assert.ok(h.tools.get('web_fetch', a.agent))
  assert.deepEqual(await a.send('user', false, 'private history'), { kind: 'completed' })
  assert.equal(h.queries.length, 0)
  await h.choose('alpha')
  await h.ready(a.agent)
  f.replies.push(
    toolReply('web_search', { queries: ['fixture topic'] }),
    toolReply('web_fetch', { url: h.source('alpha') }),
    answer
  )
  assert.deepEqual(await a.send('user', false, 'Find the fixture topic and open its source'), {
    kind: 'completed'
  })
  assert.deepEqual(h.queries, [
    { server: 'alpha', name: 'web_search_exa', args: { query: 'fixture topic', numResults: 4 } }
  ])
  assert.deepEqual(h.pages, [h.source('alpha')])
  assert.ok(JSON.stringify(f.calls.at(-2).messages).includes(h.source('alpha')))
  assert.match(
    JSON.stringify(f.calls.at(-2).messages),
    /First highlight Second highlight.*Second excerpt Final sentence/
  )
  assert.ok(JSON.stringify(f.calls.at(-1).messages).includes('Synthetic source passage'))
  assert.deepEqual(await a.send('user', false, 'What did the passage say?'), { kind: 'completed' })
  assert.ok(JSON.stringify(f.calls.at(-1).messages).includes('Synthetic source passage'))
  assert.deepEqual(await b.send('user', false, 'Other session'), { kind: 'completed' })
  assert.doesNotMatch(JSON.stringify(f.calls.at(-1).messages), /Synthetic source passage|private history/)
  assert.equal(h.queries.length, 1)
  assert.equal(h.pages.length, 1)
  const history = a.events()
  await h.close()
  const next = fixture(t, true)
  const reopened = next.open(history)
  const cold = await searchFixture(t, next.ctx, path)
  await cold.ready(reopened.agent)
  assert.equal(cold.queries.length, 0)
  let ask = false,
    reviews = 0
  next.ctx.on('tools/pre-execute', async (exec: any, proceed: () => Promise<any>) => {
    const decision = await proceed()
    if (ask && exec.name === 'web_search') {
      reviews++
      return { kind: 'ask', reason: 'web_search' }
    }
    return decision
  })
  next.replies.push(toolReply('web_search', { queries: ['second'] }), answer)
  assert.deepEqual(await reopened.send(), { kind: 'completed' })
  assert.equal(cold.queries[0].server, 'alpha')
  next.replies.push(toolReply('web_search', { queries: ['empty'] }), answer)
  assert.deepEqual(await reopened.send(), { kind: 'completed' })
  assert.match(JSON.stringify(next.calls.at(-1).messages), /No results found/)
  await cold.choose('beta')
  await cold.ready(reopened.agent)
  next.replies.push(toolReply('web_search', { queries: ['third'] }), answer)
  assert.deepEqual(await reopened.send(), { kind: 'completed' })
  assert.ok(JSON.stringify(next.calls.at(-1).messages).includes('Fixture Beta'))
  next.replies.push(toolReply('web_search', { queries: ['refuse'] }), answer)
  assert.deepEqual(await reopened.send(), { kind: 'completed' })
  assert.doesNotMatch(JSON.stringify(next.calls.at(-1).messages), /untrusted error text/)
  assert.deepEqual(
    cold.queries.map(q => [q.server, q.args.query]),
    [
      ['alpha', 'second'],
      ['alpha', 'empty'],
      ['beta', 'third'],
      ['beta', 'refuse']
    ]
  )
  ask = true
  next.replies.push(toolReply('web_search', { queries: ['denied'] }), answer)
  assert.deepEqual(await reopened.send(), { kind: 'completed' })
  assert.equal(reviews, 1)
  assert.equal(cold.queries.length, 4)
  ask = false
  cold.links[1]()
  await cold.wait(() => !cold.listed().some((id: string) => id.includes('mcp__beta__')))
  next.replies.push(toolReply('web_search', { queries: ['disconnected'] }), answer)
  assert.deepEqual(await reopened.send(), { kind: 'completed' })
  assert.equal(cold.queries.length, 4)
  assert.equal(next.calls.at(-1).model, haiku)
  assert.ok(JSON.stringify(next.calls.at(-1).messages).includes('private history'))
  assert.equal(cold.pages.length, 0)
  await cold.close()
})

test('pinned loop sends the new selection once, even across a renewal, a late ending and reopen', async t => {
  const f = fixture(t)
  const a = f.open()
  assert.deepEqual(await a.send(), { kind: 'completed' })
  a.select(opus)
  const second = a.send()
  f.publish()
  f.ctx.emit('session/event', a.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
  assert.deepEqual(await second, { kind: 'completed' })
  assert.equal(a.session.requestContext().contextWindow, 1000000)
  a.select(haiku)
  assert.deepEqual(await a.send(), { kind: 'completed' })
  assert.equal(a.session.requestContext().contextWindow, 200000)
  const reopened = f.open(a.events())
  reopened.select(opus)
  assert.deepEqual(await reopened.send(), { kind: 'completed' })
  assert.deepEqual(
    f.calls.map(call => call.model),
    [haiku, opus, haiku, opus]
  )
  assert.equal(new Set(f.calls.map(call => call.signal)).size, 4)
  assert.deepEqual(
    f.calls.map(call => call.messages.filter((m: any) => m.source.kind === 'user').length),
    [1, 2, 3, 4]
  )
})

test('pinned loop holds a changed first step and a changed explicit continuation without replay', async t => {
  const f = fixture(t)
  const a = f.open()
  const pending = a.send()
  f.publish({ ...group, revision: 'b'.repeat(64) })
  const denied = await pending
  assert.equal(denied.error.code, 'UNKNOWN')
  assert.match(denied.error.message, /could not be verified/)
  assert.equal(f.calls.length, 0)
  a.select(opus)
  f.replies.push([empty])
  const failed = await a.send()
  assert.equal(failed.error.code, 'EMPTY_RESPONSE')
  assert.doesNotMatch(failed.error.message, /raw|interrupted|中断/)
  a.select(haiku)
  assert.equal((await a.send('retry')).error.code, 'UNKNOWN')
  assert.deepEqual(
    f.calls.map(call => call.model),
    [opus]
  )
  assert.deepEqual(await a.send(), { kind: 'completed' })
  assert.deepEqual(
    f.calls.map(call => call.model),
    [opus, haiku]
  )
})

for (const steer of [false, true]) {
  test('pinned running Haiku switch to Opus with ' + (steer ? 'steer' : 'queue'), async t => {
    const f = fixture(t)
    const a = f.open()
    let release!: () => void
    let notify!: () => void
    const open = new Promise<void>(resolve => {
      release = resolve
    })
    const entered = new Promise<void>(resolve => {
      notify = resolve
    })
    f.gates.push(() => {
      notify()
      return open
    })
    const first = a.send()
    await entered
    a.select(opus)
    const next = a.send('user', steer)
    release()
    await first
    const end = await next
    if (steer) {
      assert.equal(end.error.code, 'UNKNOWN')
      assert.deepEqual(
        f.calls.map(call => call.model),
        [haiku]
      )
    } else {
      assert.deepEqual(end, { kind: 'completed' })
      assert.deepEqual(
        f.calls.map(call => call.model),
        [haiku, opus]
      )
    }
    assert.equal(a.events().filter(e => e.type === 'user/message').length, 2)
    assert.equal(a.events().filter(e => e.type === 'assistant/message').length, f.calls.length)
  })
}

test('pinned loop does not admit a queue after a lapse or a delayed rate change', async t => {
  const f = fixture(t)
  const a = f.open()
  const first = a.send()
  f.publish({ ...group, models: [] })
  f.publish()
  assert.equal((await first).error.code, 'UNKNOWN')
  assert.equal(f.calls.length, 0)
  a.select(opus)
  const next = a.send()
  f.publish({ ...group, revision: 'c'.repeat(64) })
  assert.equal((await next).error.code, 'UNKNOWN')
  assert.equal(f.calls.length, 0)
  assert.deepEqual(await a.send(), { kind: 'completed' })
  assert.equal(f.calls.length, 1)
})

test('empty, reasoning, interruption and successful tool or image blocks remain distinct', async t => {
  const old = process.env.DSH_AG_UI_LANG
  t.after(() => {
    if (old === undefined) delete process.env.DSH_AG_UI_LANG
    else process.env.DSH_AG_UI_LANG = old
  })
  const reasoning = { type: 'reasoning-delta', text: 'analysis' }
  const tool = { type: 'block-end', block: { type: 'tool-call', name: 'image' } }
  const image = { type: 'block-end', block: { type: 'image' } }
  const interrupted = {
    type: 'finish',
    reason: { kind: 'error', failure: { code: 'STREAM_CLOSED', message: 'raw' } }
  }
  for (const lang of ['zh', 'en'])
    for (const employee of [false, true]) {
      process.env.DSH_AG_UI_LANG = lang
      const project = async (chunks: object[]) => {
        let calls = 0
        const output: any[] = []
        for await (const chunk of plainRefusals(undefined, employee)({ provider }, async function* () {
          calls++
          yield* chunks
        }))
          output.push(chunk)
        assert.equal(calls, 1)
        assert.deepEqual(output.slice(0, -1), chunks.slice(0, -1))
        return output.at(-1)
      }
      for (const prior of [[], [reasoning]]) {
        const failure = (await project([...prior, empty])).reason.failure
        assert.equal(failure.code, 'EMPTY_RESPONSE')
        assert.match(failure.message, lang === 'en' ? /No final answer/ : /没有返回最终答复/)
        assert.doesNotMatch(failure.message, /raw|interrupted|中断/)
      }
      for (const block of [reasoning, tool, image]) assert.deepEqual(await project([block, stop]), stop)
      for (const block of [answer[1], tool, image]) {
        const failure = (await project([block, interrupted])).reason.failure
        assert.equal(failure.code, 'STREAM_CLOSED')
        assert.match(failure.message, /interrupted|中断/)
      }
    }
})
