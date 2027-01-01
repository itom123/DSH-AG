import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'

// Pinned Cordis, in-memory DSH sessions, commands, permissions, reviewer,
// approvals and native tool pipeline. No host, model adapter or shell.
const { Context } = (await import('@deepseek-ai/cordis')) as any
const { defineTool } = (await import('@deepseek-ai/dsh-tools')) as any
const { setSandboxMode } = (await import('@deepseek-ai/dsh-sandbox-policy')) as any
const { appendPluginRecord } = await import('@deepseek-ai/dsh-session-store')
const { installInput } = await import(new URL('../runtime/ag-ui/held-input.mjs', import.meta.url).href)
const reviewer = await import('@deepseek-ai/dsh-experimental-auto-review')
const guard = await import(new URL('../runtime/ask.mjs', import.meta.url).href)
const { permissions } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
const full = 'danger-full-access'
const code = 'AG_AUTO_REVIEW_PAUSED'
const notice =
  process.env.DSH_AG_UI_LANG === 'en'
    ? /Auto review stopped.*Choose a permission/
    : /自动审查已中断.*重新选择权限/
const allow = '{"risk":"low","decision":"allow"}'
const deny = '{"risk":"medium","decision":"deny"}'

async function harness(t: TestContext, guarded = true) {
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
  })
  const counts = { reviews: 0, asks: 0, bodies: 0, steps: 0 }
  const plan = {
    review: async () => allow,
    answer: async () => 'allowed-once'
  }
  ctx.provide('shell', { sandboxMode: 'workspace-write' })
  ctx.provide('workingDirectory', { ensure: async () => '/fixture' })
  ctx.provide('agents', { list: () => [] })
  ctx.provide('llm', {
    async prepareCall(config: any) {
      return {
        config,
        async *stream(request: any) {
          counts.reviews++
          assert.equal(request.purpose, 'auto-review')
          yield { type: 'text-delta', index: 0, text: await plan.review() }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
    }
  })
  for (const name of [
    'session-data-persisted',
    'session-store',
    'session-projection',
    'system-prompt',
    'commands',
    'tools',
    'tool-registry-native',
    'user-approval',
    'permission-presets'
  ]) {
    const module = await import('@deepseek-ai/dsh-' + name)
    const config = name === 'permission-presets' ? permissions('workspace', 'en')[0].config : {}
    await ctx.plugin(module.default ?? module, config)
  }
  let plugin = await ctx.plugin(reviewer)
  let installed = guarded && (await ctx.plugin(guard))
  ctx.on('approval/request', async () => {
    counts.asks++
    return plan.answer()
  })
  const schema = { name: 'fixture_mark', description: 'Count in memory.', parameters: {} }
  ctx.tools.register(
    defineTool({
      ...schema,
      output: { schema: { type: 'string' }, render: (_: unknown, text: string) => [{ type: 'text', text }] },
      async execute() {
        counts.bodies++
        return 'ok'
      }
    })
  )
  let n = 0
  async function conversation(mode: string, seed?: unknown[]) {
    const id = 'synthetic-' + ++n
    const data = await ctx.sessionData.create(id, { cwd: '/fixture' }, { seed })
    const session = ctx.sessions.prepare(data, { mode: seed ? 'restore' : 'create' })
    const leave = ctx.sessions.enter(session)
    ctx.sessions.announce(session)
    const removed: string[] = []
    const agent = {
      id,
      session,
      ctx,
      inject() {},
      inbox: { nextTurn: [], nextStep: [], remove: (id: string) => removed.push(id) }
    }
    ctx.emit('agent/created', { agent })
    if (!seed) ctx.permissionPresets.setPreset({ sessionId: id, preset: mode })
    const signal = new AbortController().signal
    return {
      agent,
      removed,
      session,
      leave,
      current: () => ctx.permissionPresets.current(session),
      command: async (value: string, abort = signal) =>
        (await ctx.commands.execute(agent, '/permission ' + value, [], abort)).result.kind,
      step: () =>
        ctx.waterfall('agent/pre-step', { agent, messages: [], signal }, async () => ++counts.steps),
      async tool() {
        const turn = ++n
        const position = { turn, step: 1 }
        const call = { type: 'tool-call', id: 'call-' + turn, name: schema.name, arguments: '{}' }
        const config = { provider: 'fixture', model: 'synthetic' }
        session.append('turn/start', { turn })
        session.append('step/start', position)
        session.append('request/header', { reason: 'initial', header: { config, tools: [schema] } })
        const message = {
          id: 'message-' + turn,
          role: 'assistant',
          source: { kind: 'model', ...config },
          content: [call]
        }
        session.append('assistant/message', { ...position, message, stream: [] }, { surfaceOp: 'append' })
        const { results } = await ctx.tools.execute({ calls: [call], agent, signal, log: position })
        session.append('step/end', position)
        session.append('turn/end', { turn, reason: { kind: 'completed' } })
        return results[0].result
      }
    }
  }
  return {
    ctx,
    counts,
    plan,
    conversation,
    async remount() {
      await installed.dispose()
      installed = await ctx.plugin(guard)
    },
    unload: () => plugin.dispose(),
    async reload() {
      plugin = await ctx.plugin(reviewer)
    }
  }
}

test('native control reproduces unreviewed Full on live removal, even before the first tool', async t => {
  const h = await harness(t, false)
  const s = await h.conversation('auto')
  assert.equal(s.current(), 'auto')
  await h.unload()
  assert.equal(s.current(), full)
  assert.equal(h.ctx.approval.overrideOf(s.session), 'never')
  await s.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 1, steps: 0 })
})

test('active loss pauses each Auto session before its next step or tool, including later Full writes', async t => {
  const h = await harness(t)
  const a = await h.conversation('auto')
  const b = await h.conversation('auto')
  b.session.append('approval/policy', { policy: 'never' })
  const intentional = await h.conversation(full)
  const ask = await h.conversation('always-ask')
  await h.unload()
  for (const s of [a, b]) {
    assert.equal(s.current(), 'custom')
    assert.equal(h.ctx.approval.overrideOf(s.session), 'never')
    h.ctx.permissionPresets.set(s.session, full)
    assert.equal(s.current(), full)
    await assert.rejects(s.step(), notice)
    assert.equal(s.current(), 'custom')
    h.ctx.permissionPresets.set(s.session, full)
    const { error } = await s.tool()
    assert.equal(error.info.code, code)
    assert.match(error.message, notice)
    assert.equal(s.current(), 'custom')
  }
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 0, steps: 0 })
  await intentional.tool()
  await ask.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 1, bodies: 2, steps: 0 })
  assert.equal(await a.command('always-ask'), 'success')
  await a.tool()
  assert.equal((await b.tool()).error.info.code, code)
  assert.deepEqual(h.counts, { reviews: 0, asks: 2, bodies: 3, steps: 0 })
})

test('an outdated Ask approval cancels only that action without reporting Auto loss', async t => {
  const h = await harness(t)
  const s = await h.conversation('always-ask')
  h.plan.answer = async () => {
    h.ctx.permissionPresets.setPreset({ sessionId: s.session.id, preset: full })
    return 'allowed-once'
  }
  const { error } = await s.tool()
  assert.equal(error.info.code, 'AG_PERMISSION_CHANGED')
  assert.equal(
    error.message,
    process.env.DSH_AG_UI_LANG === 'en'
      ? 'Session permissions changed. This action was cancelled.'
      : '会话权限已更改，本次操作已取消。'
  )
  assert.deepEqual(h.counts, { reviews: 0, asks: 1, bodies: 0, steps: 0 })
  assert.equal(s.current(), full)
  assert.equal((await s.tool()).error, undefined)
  assert.deepEqual(h.counts, { reviews: 0, asks: 1, bodies: 1, steps: 0 })
})

test('normal Auto allows, asks once, honours never and rejects malformed reviews without retry', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  await s.step()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 0, steps: 1 })
  assert.equal((await s.tool()).error, undefined)
  h.plan.review = async () => deny
  h.plan.answer = async () => 'rejected'
  assert.equal((await s.tool()).isError, true)
  h.plan.answer = async () => 'allowed-once'
  assert.equal((await s.tool()).error, undefined)
  s.session.append('approval/policy', { policy: 'never' })
  assert.equal((await s.tool()).error.info.code, 'AUTO_REVIEW_DENIED')
  h.plan.review = async () => 'bad decision'
  assert.equal((await s.tool()).error.info.code, 'AUTO_REVIEW_FAILED')
  assert.deepEqual(h.counts, { reviews: 5, asks: 2, bodies: 2, steps: 1 })
})

test('unavailable, failed, empty or automatic picks and a reviewer reload cannot release a hold', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  await h.unload()
  assert.equal(await s.command('auto'), 'error')
  assert.equal(await s.command(''), 'success')
  assert.equal(await s.command('bad'), 'error')
  h.ctx.permissionPresets.setPreset({ sessionId: s.session.id, preset: 'workspace-write' })
  await h.reload()
  assert.equal((await s.tool()).error.info.code, code)
  h.ctx.permissionPresets.setPreset({ sessionId: s.session.id, preset: 'auto' })
  assert.equal((await s.tool()).error.info.code, code)
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 0, steps: 0 })
  assert.equal(await s.command('auto'), 'success')
  await s.tool()
  assert.deepEqual(h.counts, { reviews: 1, asks: 0, bodies: 1, steps: 0 })
  assert.equal(await s.command(full), 'success')
  await h.unload()
  assert.equal(s.current(), full)
  await s.tool()
  assert.deepEqual(h.counts, { reviews: 1, asks: 0, bodies: 2, steps: 0 })
})

test('replaying the log retains the hold and a successful, explicit Full selection', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  await h.unload()
  s.leave()
  const paused = await h.conversation('', await s.session.readEvents())
  assert.equal(paused.current(), 'custom')
  await assert.rejects(paused.step(), notice)
  h.ctx.permissionPresets.set(paused.session, full)
  paused.leave()
  const restored = await h.conversation('', await paused.session.readEvents())
  assert.equal(restored.current(), full)
  assert.equal((await restored.tool()).error.info.code, code)
  assert.equal(await restored.command(full), 'success')
  restored.leave()
  const confirmed = await h.conversation('', await restored.session.readEvents())
  await confirmed.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 1, steps: 0 })
})

test('an allow-once reply from before loss cannot authorize a call even after reselection', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  h.plan.review = async () => deny
  h.plan.answer = async () => {
    await h.unload()
    assert.equal(await s.command(full), 'success')
    return 'allowed-once'
  }
  assert.equal((await s.tool()).error.info.code, code)
  assert.deepEqual(h.counts, { reviews: 1, asks: 1, bodies: 0, steps: 0 })
  await s.tool()
  assert.equal(h.counts.bodies, 1)
})

test('a policy short circuit and a loss between approval and dispatch cannot run the body', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  const remove = h.ctx.on(
    'tools/execute',
    async (_call: unknown, next: () => unknown) => {
      await h.unload()
      return next()
    },
    { prepend: true }
  )
  assert.match((await s.tool()).error.message, notice)
  await remove()
  h.ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }), { prepend: true })
  assert.equal((await s.tool()).error.info.code, code)
  assert.deepEqual(h.counts, { reviews: 1, asks: 0, bodies: 0, steps: 0 })
})

test('a reentrant unload lets DSH write Full but the catalog fallback still confines that session', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  let pending: Promise<void> | undefined
  h.ctx.on('session/event', (_session: unknown, event: any) => {
    if (event.type === 'approval/policy' && !pending) pending = h.unload()
  })
  // The session rejects a new batch during publication of this event.
  s.session.append('approval/policy', { policy: 'never' })
  assert.ok(pending)
  await pending
  const log = await s.session.readEvents()
  const fallback = log.findIndex((e: any) => e.type === 'permission/preset' && e.data.preset === full)
  const marker = log.findIndex((e: any) => e.data.preset === 'ag-auto-paused')
  assert.ok(fallback >= 0 && marker > fallback)
  assert.equal(s.current(), 'custom')
  assert.equal((await s.tool()).error.info.code, code)
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 0, steps: 0 })
  // Interrupt after DSH has written Full but before the correction, then
  // after each individual member of the correction. Keep the original log.
  for (let end = marker; end <= marker + 3; end++) {
    const cold = await h.conversation('', log.slice(0, end))
    if (end === marker) assert.equal(cold.current(), full)
    await confined(h, cold)
  }
})

type Lab = Awaited<ReturnType<typeof harness>>
type Conversation = Awaited<ReturnType<Lab['conversation']>>

async function confined(h: Lab, s: Conversation) {
  const before = { ...h.counts }
  const reason = await s.step().then(
    () => '',
    (e: Error) => e.message
  )
  const result = await s.tool()
  assert.deepEqual(h.counts, before)
  assert.match(reason, notice)
  assert.equal(result.error?.info?.code, code)
  assert.match(result.error.message, notice)
  assert.equal(s.current(), 'custom')
}

function interceptMarker(s: Conversation, write: (batch: unknown[]) => unknown) {
  const append = s.session.append.bind(s.session)
  s.session.append = (type: any, ...args: unknown[]) =>
    Array.isArray(type) && type[0][1].preset === 'ag-auto-paused' ? write(type) : append(type, ...args)
  return append
}

for (const recovery of ['remount', 'replay']) {
  test('missing pause batch cannot restore automatic Full on ' + recovery, async t => {
    const h = await harness(t)
    const s = await h.conversation('auto')
    const sibling = await h.conversation(full)
    let failures = 0
    const append = interceptMarker(s, () => {
      failures++
      throw Error('synthetic batch refusal')
    })
    await h.unload()
    await assert.rejects(s.step(), notice)
    assert.equal((await s.tool()).error.info.code, code)
    assert.ok(failures > 0 && failures <= 4)
    const log = await s.session.readEvents()
    assert.ok(!log.some((e: any) => e.data.preset === 'ag-auto-paused'))
    assert.equal(s.current(), full)
    s.session.append = append
    if (recovery === 'remount') await h.remount()
    else s.leave()
    const restored = recovery === 'remount' ? s : await h.conversation('', log)
    assert.equal(restored.current(), full)
    await confined(h, restored)
    await sibling.tool()
    assert.equal(await restored.command(full), 'success')
    await restored.tool()
    assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 2, steps: 0 })
  })
}

test('read-only receipt cannot authorize independent Full knobs, live or replayed', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  await h.unload()
  const pending = s.command('read-only')
  assert.equal(s.current(), 'read-only')
  setSandboxMode(s.session, full)
  h.ctx.approval.setPolicy(s.agent, 'never')
  assert.equal(await pending, 'success')
  const log = await s.session.readEvents()
  assert.equal(log.at(-1).data.text, 'preset read-only')
  assert.equal(s.current(), full)
  await confined(h, s)
  const cold = await h.conversation('', log)
  await confined(h, cold)
  assert.equal(await cold.command('read-only'), 'success')
  assert.equal(cold.current(), 'read-only')
  await cold.step()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 0, steps: 1 })
})

test('knob changes invalidate pending and completed choices even if reverted before the next gate', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  await h.unload()
  for (const when of ['during', 'after']) {
    const pending = s.command('read-only')
    if (when === 'after') await pending
    setSandboxMode(s.session, full)
    setSandboxMode(s.session, 'read-only')
    assert.equal(await pending, 'success')
    assert.equal(s.current(), 'read-only')
    const cold = await h.conversation('', await s.session.readEvents())
    await h.remount()
    await confined(h, s)
    await confined(h, cold)
  }
})

test('a delayed batch and stale completion never grant Full across decisions or sessions', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  const sibling = await h.conversation('auto')
  let delayed: unknown[] | undefined
  const append = interceptMarker(s, batch => {
    delayed ??= batch
  })
  await h.unload()
  assert.ok(delayed)
  assert.equal(s.current(), full)
  await h.remount()
  await assert.rejects(s.step(), notice)
  s.session.append = append
  const pending = s.command(full)
  append(delayed)
  assert.equal(await pending, 'success')
  const id = (await s.session.readEvents()).findLast((e: any) => e.type === 'command/run').data.commandId
  h.ctx.permissionPresets.set(s.session, full)
  h.ctx.permissionPresets.set(sibling.session, full)
  sibling.session.append('command/done', { commandId: id, kind: 'success', text: 'preset ' + full })
  await confined(h, s)
  await confined(h, sibling)
})

test('one outstanding marker cannot queue retries or undo a fresh explicit Full choice', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  let fail!: (reason: Error) => void
  const pending = new Promise((_, reject) => {
    fail = reject
  })
  let writes = 0
  const append = interceptMarker(s, () => {
    writes++
    return pending
  })
  await h.unload()
  await h.remount()
  await assert.rejects(s.step(), notice)
  assert.equal((await s.tool()).error.info.code, code)
  assert.equal(writes, 1)
  assert.equal(s.current(), full)
  assert.equal(await s.command(full), 'success')
  fail(Error('late refusal'))
  s.session.append = append
  await s.step()
  const cold = await h.conversation('', await s.session.readEvents())
  await cold.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 1, steps: 1 })
})

test('an earlier marker and successful Full receipt cannot cover a second unrecorded loss', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  await h.unload()
  assert.equal(await s.command(full), 'success')
  const old = (await s.session.readEvents()).at(-1)
  await h.reload()
  assert.equal(await s.command('auto'), 'success')
  const append = interceptMarker(s, () => undefined)
  await h.unload()
  s.session.append = append
  s.session.append(old.type, old.data)
  const log = await s.session.readEvents()
  assert.equal(log.filter((e: any) => e.data.preset === 'ag-auto-paused').length, 1)
  assert.equal(s.current(), full)
  const cold = await h.conversation('', log)
  await confined(h, cold)
  assert.equal(await cold.command('always-ask'), 'success')
  await cold.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 1, bodies: 1, steps: 0 })
})

test('a live interruption survives guard and reviewer remount even if no writes publish', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  const append = s.session.append
  const seq = s.session.seq
  s.session.append = () => undefined
  await h.unload()
  s.session.append = append
  assert.equal(s.session.seq, seq)
  await h.remount()
  await h.reload()
  assert.equal(s.current(), 'auto')
  await confined(h, s)
  assert.equal(await s.command('auto'), 'success')
  s.session.append('approval/policy', { policy: 'never', source: 'delegation' })
  const restored = await h.conversation('', await s.session.readEvents())
  h.plan.review = async () => deny
  assert.equal((await restored.tool()).error.info.code, 'AUTO_REVIEW_DENIED')
  assert.deepEqual(h.counts, { reviews: 1, asks: 0, bodies: 0, steps: 0 })
})

test('only a completed user switch from Auto can restore Full, including old logs', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  assert.equal(await s.command(full), 'success')
  const log = await s.session.readEvents()
  const done = log.at(-1)
  assert.equal(done.type, 'command/done')
  const interrupted = await h.conversation('', log.slice(0, -1))
  interrupted.session.append(done.type, done.data)
  await confined(h, interrupted)
  const ordinary = await h.conversation('', log)
  const legacy = await h.conversation(full)
  const old = await h.conversation('', await legacy.session.readEvents())
  const normalAuto = await h.conversation('auto')
  const auto = await h.conversation('', await normalAuto.session.readEvents())
  await auto.tool()
  await h.unload()
  for (const current of [s, ordinary, old]) {
    assert.equal(current.current(), full)
    await current.tool()
  }
  assert.deepEqual(h.counts, { reviews: 1, asks: 0, bodies: 4, steps: 0 })
})

test('cancelled or superseded registry choices cannot borrow a later completion', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  const cancel = new AbortController()
  const pending = s.command(full, cancel.signal)
  cancel.abort(Error('synthetic stop'))
  await assert.rejects(pending, /synthetic stop/)
  await confined(h, s)
  const first = s.command(full)
  const second = s.command('workspace-write')
  assert.equal(await first, 'success')
  assert.equal(await second, 'success')
  await h.remount()
  assert.equal(s.current(), 'workspace-write')
  await s.step()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 0, steps: 1 })
})

test('an admission belongs to one live session and one permission decision through dispatch', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  const sibling = await h.conversation('auto')
  await h.unload()
  for (const target of [s, sibling]) assert.equal(await target.command('always-ask'), 'success')
  const agent = { ...s.agent }
  await assert.rejects(
    h.ctx.waterfall('agent/pre-step', { agent, messages: [] }, async () => {
      agent.session = sibling.session
    }),
    notice
  )
  await assert.rejects(
    h.ctx.waterfall('agent/pre-step', { agent, messages: [] }, async () => sibling.leave()),
    notice
  )
  h.plan.answer = async () => {
    await s.command(full)
    await s.command('always-ask')
    return 'allowed-once'
  }
  assert.equal((await s.tool()).error?.info?.code, code)
  assert.equal(await s.command('read-only'), 'success')
  h.ctx.on('tools/execute', async (_call: unknown, next: () => unknown) => {
    setSandboxMode(s.session, full)
    h.ctx.approval.setPolicy(s.agent, 'never')
    return next()
  })
  assert.equal((await s.tool()).isError, true)
  await confined(h, s)
  assert.deepEqual(h.counts, { reviews: 0, asks: 1, bodies: 0, steps: 0 })
})

test('an orphaned Auto catalog entry alone cannot authorize a tool', async t => {
  const h = await harness(t)
  await h.unload()
  const unregister = h.ctx.permissionPresets.registerAuto(() => {})
  const s = await h.conversation('auto')
  const idle = await h.conversation('auto')
  assert.equal(s.current(), 'auto')
  assert.equal((await s.tool()).error.info.code, code)
  await unregister()
  assert.equal(idle.current(), 'custom')
  await assert.rejects(idle.step(), notice)
  assert.equal(await idle.command('read-only'), 'success')
  assert.equal(idle.current(), 'read-only')
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 0, steps: 0 })
})

test('skipping Auto preparation fails closed without changing a deliberate Full session', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  const intentional = await h.conversation(full)
  h.ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }), { prepend: true })
  assert.equal((await s.tool()).error.info.code, code)
  assert.equal(s.current(), 'custom')
  await intentional.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 1, steps: 0 })
})

test('loss while a downstream checkpoint awaits cannot reach the registered body', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  h.ctx.on('tools/execute', async (_call: unknown, next: () => unknown) => {
    await h.unload()
    return next()
  })
  assert.equal((await s.tool()).isError, true)
  assert.deepEqual(h.counts, { reviews: 1, asks: 0, bodies: 0, steps: 0 })
})

test('reviewer disappearance mid-review cancels the pending call and pauses the next one', async t => {
  const h = await harness(t)
  const s = await h.conversation('auto')
  let pending: Promise<void> | undefined
  h.plan.review = async () => {
    // Disposal drains active reviews, so release this review before awaiting it.
    pending = h.unload()
    return allow
  }
  assert.equal((await s.tool()).isError, true)
  assert.ok(pending)
  await pending
  assert.equal((await s.tool()).error.info.code, code)
  assert.deepEqual(h.counts, { reviews: 1, asks: 0, bodies: 0, steps: 0 })
})

test('a held prompt is retired on return and a failed or mismatched command never releases it', async t => {
  const h = await harness(t)
  installInput(h.ctx, appendPluginRecord)
  const s = await h.conversation('auto')
  await h.unload()
  const message = { id: 'held', source: { kind: 'user' } }
  const { agent, removed } = s
  await assert.rejects(
    h.ctx.waterfall(
      'agent/pre-step',
      { agent, turn: 1, messages: [message], signal: new AbortController().signal },
      () => assert.fail('held input must not reach a model step')
    ),
    notice
  )
  h.ctx.emit('agent/inbox/inserted', { agent, message })
  assert.deepEqual(removed, ['held'])
  const run = { commandId: 'a', name: 'permission', args: full, source: { kind: 'user' } }
  s.session.append('command/run', run)
  h.ctx.permissionPresets.set(s.session, full)
  s.session.append('command/done', { commandId: 'b', kind: 'success', text: 'preset ' + full })
  assert.equal((await s.tool()).error.info.code, code)
  s.session.append('command/done', { commandId: 'a', kind: 'error', text: 'preset ' + full })
  assert.equal((await s.tool()).error.info.code, code)
  assert.equal(await s.command('workspace-write'), 'success')
  assert.equal(s.current(), 'workspace-write')
  await s.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 0, bodies: 1, steps: 0 })
})

test('normal shutdown retains Auto and ordinary non-Auto controls remain unchanged on live loss', async t => {
  const h = await harness(t)
  const read = await h.conversation('read-only')
  const work = await h.conversation('workspace-write')
  const ask = await h.conversation('always-ask')
  const switched = await h.conversation('auto')
  assert.equal(await switched.command(full), 'success')
  await h.unload()
  assert.equal(read.current(), 'read-only')
  assert.equal(work.current(), 'workspace-write')
  assert.equal(switched.current(), full)
  h.plan.answer = async () => 'rejected'
  assert.equal((await ask.tool()).isError, true)
  await work.step()
  await switched.tool()
  assert.deepEqual(h.counts, { reviews: 0, asks: 1, bodies: 1, steps: 1 })
  await h.reload()
  const open = await h.conversation('auto')
  const seq = open.session.seq
  await h.ctx.fiber.dispose()
  assert.equal(open.session.seq, seq)
})
