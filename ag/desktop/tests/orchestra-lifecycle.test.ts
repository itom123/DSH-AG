import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test, { type TestContext } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'

// Real plugin, Cordis fibers, command registry and approval waterfall. Only
// the owning test's new listener receives messages. No Host or activation.
const { Context } = (await import('@deepseek-ai/cordis')) as any
const { orchestra } = await import(new URL('../runtime/ag-ui/orchestra.mjs', import.meta.url).href)
const route = { provider: 'ag-1', model: 'chat' }
const group = { provider: route.provider, name: 'Test', models: [{ id: route.model }], generation: ['image'] }
const preset = 'always-ask'

function gate<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(open => (resolve = open))
  return { promise, resolve }
}

async function harness(t: TestContext) {
  const ctx = new Context()
  const previous = new Set(process.listeners('message'))
  const listeners = () => process.listeners('message').filter(fn => !previous.has(fn))
  const sent: any[] = []
  const messages = (type: string) => sent.filter(m => m.type === 'ag:' + type)
  const receive = (type: string, data = {}) => {
    const current = listeners()
    assert.equal(current.length, 1)
    current[0]({ type: 'ag:' + type, ...data }, undefined)
  }
  assert.equal(process.send, undefined)
  assert.equal(process.connected, undefined)
  const home = process.env.DSH_HOME
  const language = process.env.DSH_AG_UI_LANG
  delete process.env.DSH_HOME
  Object.assign(process, { connected: true, send: (m: object) => sent.push(structuredClone(m)) })
  t.after(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      for (const fn of listeners()) process.off('message', fn)
      for (const key of ['connected', 'send']) Reflect.deleteProperty(process, key)
      if (home !== undefined) process.env.DSH_HOME = home
      if (language === undefined) delete process.env.DSH_AG_UI_LANG
      else process.env.DSH_AG_UI_LANG = language
    }
  })

  const actors = new Map<string, any>()
  const log: any[] = []
  const actor = (id: string, parentSession?: string) => {
    const session = {
      id,
      header: { parentSession },
      append: (type: string, data: object) => log.push({ id, type, data })
    }
    const agent = { session, id, inbox: { nextStep: [], nextTurn: [] }, model: { current: () => route } }
    actors.set(id, agent)
    return agent
  }
  const root = actor('root')
  const cwd = import.meta.dirname
  const release = gate<{ stopReason: string; output?: { type: string; text: string }[] }>()
  const interrupts: string[] = []
  const approval = new AbortController()
  const registrations: string[] = []
  const tool = { source: undefined as any, disposed: 0, workflows: new Set<string>() }
  let child: ReturnType<typeof actor>
  let disposals = 0
  const peers: Record<string, unknown> = {
    skills: {
      registerProvider: () => () => tool.disposed++,
      register({ name }: { name: string }) {
        tool.workflows.add(name)
        return () => tool.workflows.delete(name)
      }
    },
    piAiProviders: {
      register(provider: string) {
        registrations.push(provider)
        return () => {}
      }
    },
    sessionProjections: { register: () => ({ stateOf: () => ({ turnOpen: true }) }) },
    systemPrompt: { context() {}, getContextOrder: () => 0 },
    sessionTitle: { get: () => 'Test' },
    tools: { include: (source: any) => (tool.source = source) },
    agents: actors,
    sessions: { get: (id: string) => actors.get(id)?.session },
    permissionPresets: { current: () => preset, names: [preset] },
    workingDirectory: { ensure: async () => cwd, host: () => undefined },
    sandboxPolicy: { resolve: () => ({ workspaceRoot: cwd, mode: 'workspace-write' }) },
    workspaceRegistry: { resolveByPath: async () => ({ path: cwd }) },
    subagents: {
      capacityOf: () => ({ limit: 4, running: 0 }),
      resolveMaxDepth: () => 3,
      async startActivation({ childId }: { childId: string }) {
        child = actor(childId, root.id)
        return {
          result: release.promise,
          async dispose() {
            disposals++
            release.resolve({ stopReason: 'aborted' })
          }
        }
      },
      interrupt(id: string) {
        interrupts.push(id)
        if (id === 'delegate') approval.abort()
      }
    }
  }
  const plugin = orchestra('http://127.0.0.1:1', [group], cwd, 'en')
  for (const name of [...plugin.inject, 'sessionProjections']) {
    if (name !== 'commands' && name !== 'approval') ctx.provide(name, peers[name] ?? {})
  }
  for (const name of ['commands', 'user-approval']) {
    const mod = await import('@deepseek-ai/dsh-' + name)
    await ctx.plugin(mod.default, {}).await()
  }
  const fiber = await ctx.plugin(plugin).await()
  const run = async (signal = new AbortController().signal) =>
    (await ctx.commands.execute(root, '/ag test', [], signal)).result
  const stage = async () => {
    const command = messages('execute').at(-1).id
    receive('stage', {
      ...route,
      id: 'stage',
      session: root.id,
      command,
      limit: 4,
      blocks: [],
      preset,
      parentPreset: preset,
      permittedModels: [route.model]
    })
    await tick()
    assert.ok(child)
    const delegate = actor('delegate', child.id)
    ctx.emit('subagent/start', { id: delegate.id, local: true, parentSessionId: child.id })
    for (const agent of [child, delegate])
      ctx.waterfall('llm/stream', { sessionId: agent.id, ...route }, () => [])
    return { child, delegate, command }
  }
  return {
    ctx,
    fiber,
    plugin,
    run,
    stage,
    root,
    messages,
    receive,
    listeners,
    log,
    tool,
    interrupts,
    approval,
    registrations,
    release,
    disposals: () => disposals
  }
}

test('Cordis unload retires IPC, commands, tools and open exchanges once, including on restart', async t => {
  const { ctx, fiber, plugin, run, root, messages, receive, listeners, tool } = await harness(t)
  assert.equal((await run()).kind, 'error')
  receive('connected')
  const old = ctx.commands.find(root, 'ag')
  const first = run()
  const id = messages('execute')[0].id
  const prompt = ctx.waterfall('system-prompt/assemble', {}, { agent: root }, () => ({ contexts: [] }))
  const rejected = assert.rejects(prompt, /Request closed/)
  await tick()
  assert.equal(messages('context').length, 1)
  await fiber.restart()
  assert.equal(listeners().length, 1)
  assert.equal(tool.disposed, 1)
  assert.equal((await first).kind, 'error')
  await rejected
  assert.deepEqual(
    messages('interrupt').map(m => m.id),
    [id]
  )
  assert.equal((await old.handler({ rawInput: 'stale' })).kind, 'error')
  receive('done', { id })
  const second = run()
  assert.equal(messages('execute').length, 2)
  receive('done', { id: messages('execute')[1].id })
  assert.equal((await second).kind, 'success')
  await fiber.dispose()
  await fiber.dispose()
  assert.equal(listeners().length, 0)
  assert.equal(tool.disposed, 2)
  assert.equal(ctx.commands.find(root, 'ag'), undefined)
  assert.equal(ctx.commands.find(root, 'ag-auto'), undefined)
  assert.equal(messages('interrupt').length, 1)
  await ctx.plugin(plugin).await()
  assert.equal((await run()).kind, 'error')
  receive('connected')
  const third = run()
  assert.equal(messages('execute').length, 3)
  receive('done', { id: messages('execute')[2].id })
  assert.equal((await third).kind, 'success')
  await ctx.fiber.dispose()
  assert.equal(listeners().length, 0)
  assert.equal(tool.disposed, 3)
})

test('a synthetic dispose event cannot retire a mounted plugin', async t => {
  const { ctx, listeners, tool } = await harness(t)
  ctx.emit('dispose')
  assert.equal(listeners().length, 1)
  assert.equal(tool.disposed, 0)
})

test('a restart keeps the current language, withdrawn route and muted workflow', async t => {
  const { ctx, receive, fiber, root, registrations, tool, messages } = await harness(t)
  receive('connected', { language: 'zh' })
  receive('route', { id: 'withdraw', route: { ...group, models: [] } })
  const [name] = tool.workflows
  assert.ok(name)
  // Commit an empty synthetic link list without invoking discovery.
  const prefs = { muted: [name], roots: [], links: [] }
  receive('tools', { id: 'mute', action: { op: 'commit', scope: 'instructions', prefs } })
  await tick()
  assert.equal(messages('result').find(m => m.id === 'mute').instructions.ready, false)
  const description = ctx.commands.find(root, 'ag').description
  assert.match(description, /指挥画布/)
  await fiber.restart()
  assert.equal(ctx.commands.find(root, 'ag').description, description)
  assert.deepEqual(registrations, [route.provider])
  assert.ok(!tool.workflows.has(name))
})

test('an independently cancelled DSH approval releases its wait before a late answer', async t => {
  const { ctx, run, receive, stage, approval, messages } = await harness(t)
  receive('connected')
  const result = run()
  const { delegate } = await stage()
  const answer = gate<string>()
  ctx.on('approval/request', () => answer.promise)
  const decision = ctx.approval.request({ agent: delegate, signal: approval.signal, toolName: 'test' })
  await tick()
  approval.abort()
  assert.equal(await decision, 'cancelled')
  assert.deepEqual(
    messages('waiting').map(m => m.pending),
    [true, false]
  )
  answer.resolve('allowed-once')
  await ctx.fiber.dispose()
  assert.equal((await result).kind, 'error')
  assert.deepEqual(
    messages('waiting').map(m => m.pending),
    [true, false]
  )
})

test('a foreground question releases its wait once and leaves the answer to DSH', async t => {
  const { ctx, run, receive, messages, root, fiber } = await harness(t)
  const idle = gate<void>()
  const answer = gate<string>()
  const cancels: unknown[] = []
  Object.assign(root, {
    status: 'idle',
    followup() {},
    whenIdle: () => idle.promise,
    cancel(...args: unknown[]) {
      cancels.push(args)
      idle.resolve()
    }
  })
  receive('connected')
  const result = run()
  const command = messages('execute')[0].id
  receive('stage', {
    ...route,
    command,
    id: 'final',
    session: root.id,
    final: true,
    limit: 2,
    blocks: [],
    preset,
    parentPreset: preset,
    permittedModels: [route.model]
  })
  const question = ctx.waterfall('user-questions/request', { agent: root }, () => answer.promise)
  assert.deepEqual(
    messages('waiting').map(m => m.pending),
    [true]
  )
  await fiber.dispose()
  assert.deepEqual(cancels, [[{ kind: 'user' }, { keepInbox: true }]])
  assert.equal((await result).kind, 'error')
  assert.deepEqual(
    messages('waiting').map(m => m.pending),
    [true, false]
  )
  answer.resolve('late')
  assert.equal(await question, 'late')
  assert.equal(messages('waiting').length, 2)
  assert.deepEqual(messages('result'), [{ type: 'ag:result', id: 'final', error: 'cancelled' }])
})

test('an already completed request is never interrupted or counted as another model on unload', async t => {
  const { ctx, run, stage, receive, messages, tool, release, interrupts, disposals } = await harness(t)
  receive('connected')
  const result = run()
  const { delegate, command } = await stage()
  ctx.on('approval/request', () => 'allowed-once')
  assert.equal(await ctx.approval.request({ agent: delegate, toolName: 'test' }), 'allowed-once')
  const image = tool.source.get('ag_generate_image', delegate)
  const picture = image.execute(
    { model: 'image', prompt: 'test' },
    { agent: delegate, signal: new AbortController().signal }
  )
  await tick()
  const id = messages('generate')[0].id
  receive('done', { id, submitted: true, picture: { model: 'image' } })
  assert.deepEqual(await picture, { model: 'image' })
  ctx.emit('subagent/end', { id: delegate.id, stopReason: 'completed' })
  release.resolve({ stopReason: 'completed', output: [{ type: 'text', text: 'ok' }] })
  await tick()
  assert.deepEqual(messages('result'), [{ type: 'ag:result', id: 'stage', answer: 'ok' }])
  receive('done', { id: command })
  assert.equal((await result).kind, 'success')
  await ctx.fiber.dispose()
  assert.equal(disposals(), 1)
  assert.deepEqual(interrupts, [])
  assert.deepEqual(messages('interrupt'), [])
  assert.deepEqual(
    messages('waiting').map(m => m.pending),
    [true, false]
  )
  assert.equal(messages('generate').length, 1)
  assert.equal(messages('progress').at(-1).n, 2)
})

test('a delegate published after Stop is interrupted once alongside the original delegate', async t => {
  const { ctx, run, stage, receive, interrupts, disposals, listeners } = await harness(t)
  receive('connected')
  const result = run()
  const { child, delegate } = await stage()
  receive('cancel', { id: 'stage' })
  ctx.emit('subagent/start', { id: 'late', parentSessionId: child.id })
  await tick()
  await ctx.fiber.dispose()
  assert.deepEqual(interrupts, [delegate.id, 'late'])
  assert.equal(disposals(), 1)
  assert.equal(listeners().length, 0)
  assert.equal((await result).kind, 'error')
})

for (const stop of ['unload', 'cancel', 'command abort']) {
  test(`${stop} releases pending approval, join, delegate and graph image once`, async t => {
    const h = await harness(t)
    const { ctx, receive, messages } = h
    receive('connected')
    const request = new AbortController()
    const result = h.run(request.signal)
    const { child, delegate, command } = await h.stage()
    const answer = gate<string>()
    ctx.on('approval/request', () => answer.promise)
    const decision = ctx.approval.request({ agent: delegate, signal: h.approval.signal, toolName: 'test' })
    const signal = new AbortController().signal
    const joined = ctx.parallel('agent/turn-stopping', { agent: child, signal })
    const image = h.tool.source.get('ag_generate_image', delegate)
    const closed = assert.rejects(
      image.execute(
        { model: 'image', prompt: 'test' },
        { agent: delegate, signal: new AbortController().signal }
      ),
      /Request closed/
    )
    await tick()
    assert.equal(getEventListeners(signal, 'abort').length, 1)
    const [generate] = messages('generate')
    assert.equal(generate.graphCommand, command)
    assert.equal(generate.graphStage, 'stage')
    assert.equal(generate.graphSession, h.root.id)
    assert.equal(generate.requester, 'graph-child')
    const waiting = messages('waiting')
    assert.equal(waiting.length, 1)
    assert.equal(waiting[0].pending, true)
    if (stop === 'cancel') {
      receive('cancel', { id: 'stage' })
      receive('cancel', { id: 'stage' })
    }
    const stopped =
      stop === 'command abort'
        ? assert.rejects(result, { name: 'AbortError' })
        : result.then(value => assert.equal(value.kind, 'error'))
    if (stop === 'command abort') request.abort()
    await ctx.fiber.dispose()
    assert.equal(h.listeners().length, 0)
    assert.equal(h.tool.disposed, 1)
    assert.deepEqual(h.interrupts, [delegate.id])
    assert.equal(h.disposals(), 1)
    await Promise.all([joined, closed, stopped])
    assert.equal(getEventListeners(signal, 'abort').length, 0)
    assert.ok(h.approval.signal.aborted)
    assert.equal(await decision, 'cancelled')
    answer.resolve('allowed-once')
    await tick()
    const decisions = h.log.filter(row => row.id === delegate.id)
    assert.deepEqual(
      decisions.map(row => row.type),
      ['approval/asked', 'approval/decided']
    )
    assert.equal(decisions[0].data.id, decisions[1].data.id)
    assert.equal(decisions[1].data.outcome, 'cancelled')
    const commands = h.log.filter(row => row.id === h.root.id)
    assert.deepEqual(
      commands.map(row => row.type),
      ['command/run', 'command/done']
    )
    assert.equal(commands[0].data.commandId, commands[1].data.commandId)
    assert.equal(commands[1].data.kind, 'error')
    assert.deepEqual(messages('waiting'), [waiting[0], { ...waiting[0], pending: false }])
    assert.deepEqual(
      messages('interrupt')
        .map(m => m.id)
        .sort(),
      [command, generate.id].sort()
    )
    assert.deepEqual(messages('result'), [{ type: 'ag:result', id: 'stage', error: 'cancelled' }])
    assert.equal(messages('generate').length, 1)
    assert.equal(messages('progress').at(-1).n, 2)
    assert.equal(messages('progress').at(-1).delegates, 1)
  })
}
