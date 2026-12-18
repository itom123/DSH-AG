import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
const runtime = '../runtime/ag-ui/'
const { pictureCommand, picturePrefix, requestedPicture } = await import(runtime + 'picture-intent.mjs')
const { imageTool } = await import(runtime + 'images.mjs')
const user = (text: string, kind = 'user') => ({ source: { kind }, content: [{ type: 'text', text }] })
test('explicit image parameters survive the native slash draft and never come from a tool result', () => {
  const opts = { model: 'studio/gpt-image-2', size: '1536x1024' }
  const line = picturePrefix(opts) + 'a poster\nwith a duck'
  const p = pictureCommand(line)
  assert.equal(line.slice(p.end), 'a poster\nwith a duck')
  assert.deepEqual(p, { end: picturePrefix(opts).length, ...opts, invalid: false })
  assert.equal(pictureCommand('/images'), undefined)
  assert.equal(pictureCommand('https://example.test/image'), undefined)
  assert.equal(pictureCommand('ordinary text /image --model=x'), undefined)
  assert.equal(pictureCommand('/image --model=../x --size=1024x1024').invalid, true)
  assert.equal(pictureCommand('/image --model=x --model=y').invalid, true)
  assert.equal(pictureCommand('/image --size=800x800 test').invalid, true)
  assert.equal(pictureCommand('/image --model=bad" --size=1024x1024 test').invalid, true)
  assert.throws(() => picturePrefix({ model: 'a --size=1' }))
  assert.throws(() => picturePrefix({ size: '10000x10000' }))
  assert.deepEqual(requestedPicture([user(line), user('/image --model=other', 'tool')]), p)
  assert.equal(requestedPicture([user(line, 'skill-invocation'), user(line, 'context')]), undefined)
})
type Tool = { execute: (args: Record<string, string>, exec: object) => Promise<unknown> }
type Source = { get: (name: string, agent: object) => Tool | undefined; getAll: (agent?: object) => Tool[] }
type Step = (msg: object, next: () => void) => void
function env() {
  let active: Source | undefined, preStep: Step | undefined
  let cancel = false
  const sent: Record<string, unknown>[] = []
  const group = { models: [{ id: 'chat' }], generation: ['gpt-image-2', 'art-1'] }
  const routes = new Map<string, object>([
    ['ag-31', group],
    ['ag-2', { models: group.models }]
  ])
  let current = { provider: 'ag-31', model: 'chat' }
  const actor = (id: string, parentSession?: string) => ({
    model: { current: () => current },
    session: {
      id,
      header: { origin: parentSession ? 'subagent' : 'user', parentSession },
      preset: 'workspace-write',
      policy: 'ask',
      mode: 'workspace-write'
    }
  })
  const agent = actor('s')
  const agents = new Map([
    ['s', agent],
    ['root', actor('root')]
  ])
  const events = new Map<string, (...args: any[]) => void>()
  const policy = { mode: 'workspace-write', workspaceRoot: resolve('/local/nested') }
  let duringReview: (() => void) | undefined
  const verdicts: unknown[] = []
  const children = new Map<string, object>()
  const signal = new AbortController().signal
  const ctx = {
    tools: {
      include: (source: Source) => {
        assert.equal(active, undefined)
        active = source
        return () => {
          active = undefined
        }
      }
    },
    on: (event: string, call: Step) => {
      events.set(event, call)
      if (event === 'agent/pre-step') preStep = call
    },
    agents,
    sessions: { get: (id: string) => agents.get(id)?.session },
    permissionPresets: { current: (session: typeof agent.session) => session.preset },
    approval: { overrideOf: (session: typeof agent.session) => session.policy },
    sandboxPolicy: {
      resolve: ({ session }: typeof agent) =>
        session === agent.session ? policy : { ...policy, mode: session.mode }
    },
    workingDirectory: { ensure: async () => resolve('/local/nested'), host: () => undefined },
    workspaceRegistry: { resolveByPath: async () => ({ path: resolve('/local') }) }
  }
  const handle = imageTool(ctx, {
    routes,
    children,
    exchange: async (msg: Record<string, unknown>) => {
      sent.push(msg)
      assert.equal(await handle.valid(msg.id), true)
      duringReview?.()
      // As product.ts: only true goes ahead; 'permission' names a preset change.
      const verdict = await handle.valid(msg.id)
      verdicts.push(verdict)
      if (verdict !== true) return { submitted: false, error: 'Scope changed' }
      if (cancel) return { submitted: false, error: 'Cancelled' }
      return { picture: { model: msg.model }, submitted: true }
    },
    progress: () => {}
  })
  handle.refresh()
  const source = () => {
    assert.ok(active)
    return active
  }
  const lookup = () => source().get('ag_generate_image', agent)
  const step = (turn: number, line = '') => {
    assert.ok(preStep)
    preStep({ agent, turn, messages: line ? [user(line)] : [] }, () => {})
  }
  return {
    source,
    lookup,
    agent,
    actor,
    agents,
    events,
    directory: ctx.workingDirectory,
    registry: ctx.workspaceRegistry,
    step,
    sent,
    verdicts,
    group,
    routes,
    children,
    handle,
    policy,
    during: (f: () => void) => {
      duringReview = f
    },
    has: () => !!active,
    call: (tool: Tool) =>
      tool.execute({ model: 'art-1', prompt: 'Poster', size: '1024x1024' }, { agent, signal }),
    move: (provider: string, model = 'chat') => {
      current = { provider, model }
    },
    cancel: (value: boolean) => {
      cancel = value
    }
  }
}

test('DSH captures exactly the current agent group on its first step, in both directions', async () => {
  const v = env()
  const declared = v.lookup()
  assert.ok(declared)
  assert.deepEqual(v.source().getAll(v.agent), [declared])
  assert.deepEqual(v.source().getAll({}), [])
  assert.equal(v.source().get('other', v.agent), undefined)
  v.move('ag-2')
  assert.deepEqual(v.source().getAll(v.agent), [])
  assert.equal(v.lookup(), undefined)
  await assert.rejects(v.call(declared), /permission/)
  v.move('ag-31', 'gone')
  assert.equal(v.lookup(), undefined)
  v.move('ag-31')
  assert.equal(v.lookup(), declared)
  assert.ok(JSON.stringify(declared).includes('gpt-image-2'))
  v.routes.clear()
  v.handle.refresh()
  assert.equal(v.has(), false)
  await assert.rejects(v.call(declared), /permission/)
  assert.deepEqual(v.sent, [])
})

test('a direct selection wins over model arguments and survives follow-up steps but not another turn', async () => {
  const v = env()
  const tool = v.lookup()
  assert.ok(tool)
  v.step(1, '/image --model=gpt-image-2 --size=1024x1536 birthday card')
  v.step(1)
  await v.call(tool)
  assert.equal(v.sent[0].model, 'gpt-image-2')
  assert.equal(v.sent[0].size, '1024x1536')
  v.step(2, '/image --model=not-entitled test')
  await assert.rejects(v.call(tool), /permission/)
  v.step(3, '/image --size=1024x1536 yes')
  v.routes.set('ag-7', v.group)
  v.move('ag-7')
  await assert.rejects(v.call(tool), /permission/)
  v.step(4, 'Please draw a square.')
  await v.call(tool)
  assert.equal(v.sent[1].model, 'art-1')
  assert.equal(v.sent[1].size, '1024x1024')
  assert.equal(v.sent[1].group, 7)
  assert.equal(v.sent.length, 2)
})

test('cancelled generation cannot prompt again during the same graph turn and never spends a stage step', async () => {
  const v = env()
  const controller = new AbortController()
  v.agent.session.header.parentSession = 'root'
  const stage = {
    active: true,
    signal: controller.signal,
    models: new Set(['chat']),
    provider: 'ag-31',
    session: 'root',
    command: 'c',
    stageId: 's',
    preset: 'workspace-write',
    parentPreset: 'workspace-write',
    steps: 1,
    limit: 3,
    inputOnly: true
  }
  v.children.set('s', stage)
  assert.equal(v.lookup(), undefined)
  stage.inputOnly = false
  const tool = v.lookup()
  assert.ok(tool)
  v.cancel(true)
  v.step(4, 'Please draw a poster')
  await assert.rejects(v.call(tool), /Cancelled/)
  assert.equal(stage.steps, 1)
  v.step(4)
  await assert.rejects(v.call(tool), /stopped/)
  assert.equal(v.sent.length, 1)
  v.step(5, 'I am ready now.')
  v.cancel(false)
  await v.call(tool)
  assert.equal(v.sent.length, 2)
  assert.equal(v.sent[1].graphSession, 'root')
  assert.equal(v.sent[1].requester, 'graph')
  assert.equal(stage.steps, 2)
  await assert.rejects(v.call(tool), /cannot cover/)
  controller.abort()
  assert.equal(v.lookup(), undefined)
})

// A read-only graph owner approved a writable step for this run. Its
// grandchild requests the image, while a sibling remains outside that path.
function delegated() {
  const v = env()
  const root = v.agents.get('root')!.session
  root.mode = root.preset = 'read-only'
  const step = v.actor('step', 'root')
  const parent = v.actor('parent', 'step')
  const sibling = v.actor('sibling', 'step')
  const stage = {
    active: true,
    signal: new AbortController().signal,
    models: new Set(['chat']),
    provider: 'ag-31',
    session: root.id,
    command: 'c',
    stageId: step.session.id,
    preset: 'workspace-write',
    parentPreset: root.preset,
    descendants: new Map([
      ['s', 'parent'],
      ['parent', 'step'],
      ['sibling', 'step']
    ]),
    steps: 1,
    limit: 4
  }
  v.agent.session.header.parentSession = parent.session.id
  for (const actor of [step, parent, sibling, v.agent]) {
    v.agents.set(actor.session.id, actor)
    v.children.set(actor.session.id, stage)
  }
  const tool = v.lookup()
  assert.ok(tool)
  v.step(1, 'Draw a card')
  return { ...v, stage, tool, parent: parent.session, node: step.session, sibling: sibling.session }
}

test('only the active delegation path owns image consent, and each image still needs review', async () => {
  const v = delegated()
  v.during(() => {
    v.sibling.mode = 'read-only'
    v.events.get('session/event')!(v.parent, { type: 'approval/policy', data: { policy: 'ask' } })
  })
  await v.call(v.tool)
  await v.call(v.tool)
  assert.deepEqual(v.verdicts, [true, true])
  assert.deepEqual(
    v.sent.map(msg => msg.requester),
    ['graph-child', 'graph-child']
  )
  assert.notEqual(v.sent[0].id, v.sent[1].id)
  assert.equal(v.stage.steps, 3)
})

test('a changed step cannot reach the paid dialog through DSH or workspace lookup', async () => {
  for (const gate of ['approval', 'directory', 'registry']) {
    const v = delegated()
    const call = { agent: v.agent, name: 'ag_generate_image', signal: new AbortController().signal }
    const prepare = () => v.events.get('tools/pre-execute')!(call, () => {})
    prepare()
    const change = () => {
      v.node.policy = 'never'
      v.events.get('session/event')!(v.node, { type: 'approval/policy', data: { policy: 'never' } })
      v.node.policy = 'ask'
    }
    if (gate === 'approval') {
      change()
      prepare()
    } else if (gate === 'directory') {
      v.directory.ensure = async () => {
        change()
        return v.policy.workspaceRoot
      }
    } else {
      v.registry.resolveByPath = async () => {
        change()
        return { path: resolve('/local') }
      }
    }
    await assert.rejects(
      v.tool.execute({ model: 'art-1', prompt: 'Poster' }, call),
      /permissions changed|权限已更改/
    )
    assert.equal(v.sent.length, 0)
    assert.equal(v.stage.steps, 1)
  }
})

test('a stale or broken delegation cannot spend the image reservation', async () => {
  for (const change of ['step', 'parent', 'missing', 'replace', 'reparent', 'resume', 'restore', 'cancel']) {
    const v = delegated()
    v.during(() => {
      if (change === 'step') v.node.preset = 'read-only'
      if (change === 'parent') v.parent.mode = 'read-only'
      if (change === 'missing') v.children.delete('step')
      if (change === 'replace') v.agents.set('parent', v.actor('parent', 'step'))
      if (change === 'reparent') {
        v.stage.descendants.set('s', 'sibling')
        v.agent.session.header.parentSession = 'sibling'
      }
      if (change === 'resume') {
        v.events.get('subagent/end')!({ id: 'parent' })
        v.events.get('subagent/start')!({ id: 'parent', parentSessionId: 'step', local: true })
      }
      if (change === 'restore') {
        for (const mode of ['read-only', 'workspace-write']) {
          v.node.mode = mode
          v.events.get('session/event')!(v.node, { type: 'sandbox/mode', data: { mode } })
        }
      }
      if (change === 'cancel') v.stage.active = false
    })
    await assert.rejects(v.call(v.tool), /Scope changed/, change)
    assert.deepEqual(v.verdicts, [change === 'cancel' ? false : 'permission'], change)
    assert.equal(v.stage.steps, 1, change)
  }
})

test('a detached or cyclic path cannot offer or execute a previously visible image tool', async () => {
  const v = delegated()
  v.stage.descendants.delete('parent')
  assert.equal(v.lookup(), undefined)
  v.stage.descendants.set('parent', 's')
  v.parent.header.parentSession = 's'
  assert.equal(v.lookup(), undefined)
  await assert.rejects(v.call(v.tool), /permission|权限已更改/)
  assert.equal(v.sent.length, 0)
})

test('image access follows the effective DSH sandbox, including a narrower session root and live changes', async () => {
  for (const mode of ['read-only', 'unavailable']) {
    const v = env()
    const tool = v.lookup()
    assert.ok(tool)
    v.policy.mode = mode
    assert.deepEqual(v.source().getAll(v.agent), [])
    await assert.rejects(v.call(tool), /permission/)
    assert.equal(v.sent.length, 0)
  }
  const v = env()
  const tool = v.lookup()
  assert.ok(tool)
  v.step(1)
  v.agent.session.header.origin = 'subagent'
  v.policy.mode = 'danger-full-access'
  await v.call(tool)
  assert.equal(v.sent[0].requester, 'subagent')
  assert.equal(v.sent[0].workspace, resolve('/local/nested'))
  assert.equal(await v.handle.valid(v.sent[0].id), false)
  v.policy.workspaceRoot = resolve('/local')
  await assert.rejects(v.call(tool), /local workspace/)
  assert.equal(v.sent.length, 1)
  for (const change of ['root', 'route', 'policy']) {
    const w = env()
    const active = w.lookup()
    assert.ok(active)
    w.step(3)
    w.during(() => {
      if (change === 'root') w.policy.workspaceRoot = resolve('/other')
      if (change === 'route') w.move('ag-2')
      if (change === 'policy') w.policy.mode = 'read-only'
    })
    await assert.rejects(w.call(active), /Scope changed/)
    assert.deepEqual(w.verdicts, [change === 'policy' ? 'permission' : false])
    assert.equal(await w.handle.valid(w.sent[0].id), false)
  }
})
