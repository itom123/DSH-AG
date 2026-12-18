import assert from 'node:assert/strict'
import test from 'node:test'
import { budget, checkedGraph, commandPlan, exampleGraph } from '../src/commands.ts'
import {
  delegatedModels,
  graphModes,
  graphScope,
  isRequestCap,
  knownAccess,
  modeFor,
  requestCaps
} from '../src/graph-access.ts'
import type { CommandGraph, GraphAccess } from '../src/shared.ts'
import { fixture, routes } from './topologies.ts'

const names = Object.values(graphModes).map(entry => entry.preset)
const plan = () => exampleGraph(3, ['claude', 'gpt', 'kimi'], 'compare')

test('each diagram preference resolves against the current DSH account, without carrying a grant', () => {
  for (const [mode, entry] of Object.entries(graphModes)) {
    const graph = plan()
    const next = checkedGraph(
      {
        ...graph,
        access: mode as GraphAccess,
        approved: true,
        autoApprove: true,
        permissionToken: 'discard',
        nodes: graph.nodes.map(n => ({ ...n, access: 'full', approved: true }))
      } as CommandGraph,
      routes
    )
    assert.deepEqual(next, { ...graph, access: mode })
    assert.equal(modeFor(entry.preset), mode)
    const same = graphScope(next, entry.preset, names)
    assert.equal(same.changed, false)
    assert.equal(same.preset, entry.preset)
    const changed = graphScope(next, 'custom', names)
    assert.equal(changed.changed, true)
    assert.ok(changed.summary.includes(entry.name) && changed.summary.includes('仅此次执行'))
    assert.throws(() =>
      graphScope(
        next,
        'custom',
        names.filter(item => item !== entry.preset)
      )
    )
  }
  const cold = graphScope(plan(), 'custom', [])
  assert.equal(cold.preset, 'custom')
  assert.equal(cold.access, undefined)
  assert.equal(cold.changed, false)
})

test('malformed overrides, implicit truthy tool flags and arbitrary caps are rejected', () => {
  const graph = plan()
  for (const unsafe of [
    'constructor',
    'toString',
    '__proto__',
    'chat',
    'auto ',
    'super',
    1,
    null,
    {},
    ['auto']
  ]) {
    assert.equal(knownAccess(unsafe), false)
    assert.throws(() => checkedGraph({ ...graph, access: unsafe as GraphAccess }, routes))
    assert.throws(() => graphScope({ ...graph, access: unsafe as GraphAccess }, 'workspace-write', names))
  }
  for (const cap of [1, 0, -1, 32.1, 3, 64, Infinity, null, [], {}, '8']) {
    assert.equal(isRequestCap(cap), false)
    assert.throws(() => checkedGraph({ ...graph, stepLimit: cap } as CommandGraph, routes))
  }
  for (const flag of [false, 1, {}, 'true', null]) {
    assert.throws(() => checkedGraph({ ...graph, groupDelegation: flag } as CommandGraph, routes))
    assert.throws(() =>
      checkedGraph(
        { ...graph, nodes: graph.nodes.map(n => ({ ...n, inputOnly: flag })) } as CommandGraph,
        routes
      )
    )
  }
})

test('512 nodes and 4096 connectors share per-group budgets, never provider or tier substitutions', () => {
  const graph = fixture('weave')
  assert.equal(graph.links.length, 4096)
  graph.access = 'full'
  graph.nodes.forEach((n, i) => {
    n.model = 'group-' + n.wallet + '-model-' + (Math.floor(i / 8) % 4)
    if (i % 3 === 0) n.inputOnly = true
  })
  for (const cap of requestCaps) {
    graph.stepLimit = cap
    const flow = commandPlan(graph, routes)
    const ceiling = budget(flow, false, true)
    assert.equal(ceiling.total, 512 * cap)
    assert.equal(ceiling.rows.length, 8)
    assert.ok(ceiling.rows.every(r => r.requests === 64 * cap))
    assert.equal(flow.stages.filter(row => row.inputOnly).length, 171)
    assert.ok(graphScope(graph, 'workspace-write', names).summary.includes('171 个步骤已禁用工具'))
    const isolated = delegatedModels(graph, flow)
    const allowed = delegatedModels({ ...graph, groupDelegation: true }, flow)
    for (const step of flow.stages) {
      assert.deepEqual(isolated(step.wallet, step.model), [step.model])
      const scope = allowed(step.wallet, step.model)
      assert.equal(scope.length, 4)
      assert.ok(scope.includes(step.model))
      assert.ok(scope.every(m => m.startsWith('group-' + step.wallet + '-')))
      scope.push('unplanned')
      assert.equal(allowed(step.wallet, step.model).length, 4)
    }
    assert.deepEqual(allowed(99, 'local'), ['local'])
  }
})

// Exercise the installed review extension at the same two waterfalls as
// DSH. No renderer, approval token or filesystem permission is involved.
const path = '../runtime/ask.mjs'
const { apply, reviewStage } = await import(path)
type Session = { id: string; preset: string }
type Call = { name: string; agent: { session: Session }; arguments: Record<string, unknown> }
type Verdict = { kind: string; reason?: string }
type Hook = (value: unknown, next?: () => unknown) => Promise<Verdict>
async function hooks() {
  const hooks = new Map<string, Hook[]>()
  const parent = { id: 'conversation', preset: 'workspace-write' }
  const actor = { id: 'branch', preset: 'danger-full-access' }
  const sessions = new Map([parent, actor].map(s => [s.id, s]))
  const controller = new AbortController()
  const stage = {
    session: parent.id,
    parentPreset: parent.preset,
    preset: actor.preset,
    active: true,
    steps: 1,
    signal: controller.signal,
    provider: 'ag-3',
    models: new Set(['gpt', 'claude']),
    inputOnly: false,
    recipient: async (): Promise<string | null> => null,
    problem: undefined as string | undefined
  }
  const model = { provider: 'ag-3', model: 'gpt' }
  const dispose = reviewStage(actor.id, '核验', stage)
  const caller = (name = 'read', args: Record<string, unknown> = {}): Call => ({
    name,
    agent: { session: actor },
    arguments: args
  })
  await apply({
    sessionData: { register: () => ({ stateOf: () => ({ held: false, incident: -1 }) }) },
    tools: { guard() {} },
    on(event: string, fn: Hook) {
      hooks.set(event, [...(hooks.get(event) ?? []), fn])
    },
    sessions,
    get(key: string) {
      assert.equal(key, 'subagentModelSelection')
      return { defaultRoute: () => model }
    },
    permissionPresets: {
      current: (session: Session) => session.preset,
      setPreset({ sessionId, preset }: { sessionId: string; preset: string }) {
        sessions.get(sessionId)!.preset = preset
      }
    }
  })
  const first = (event: string) => hooks.get(event)![0]
  const pre = first('tools/pre-execute')
  const exec = first('tools/execute')
  const success = async () => ({ kind: 'allow' })
  return {
    session: actor,
    parent,
    stage,
    sessions,
    controller,
    dispose,
    caller,
    model,
    success,
    pre,
    exec,
    start: first('subagent/start'),
    end: first('subagent/end'),
    ask: hooks.get('tools/pre-execute')!.at(-1)!
  }
}

test('an exact child grant cannot cross groups during tool approval even when the model ID matches', async () => {
  const h = await hooks()
  try {
    const allowed = { provider: 'ag-4', model: h.model.model }
    Object.assign(h.stage, {
      delegated: (route: typeof allowed) =>
        route.provider === allowed.provider && route.model === allowed.model
    })
    const explicit = h.caller('subagent', allowed)
    assert.equal((await h.pre(explicit, h.success)).kind, 'allow')
    assert.equal((await h.exec(explicit, h.success)).kind, 'allow')
    const rejected = h.caller('subagent', { ...allowed, model: 'claude' })
    assert.equal((await h.pre(rejected, h.success)).kind, 'deny')
    const pending = h.caller('subagent')
    assert.equal((await h.pre(pending, h.success)).kind, 'allow')
    h.model.provider = allowed.provider
    await assert.rejects(h.exec(pending, h.success), /no longer/)
  } finally {
    h.dispose()
  }
})

test('preparing a tool does not entitle it to run after revocation, expiry or ID reuse', async () => {
  const events = ['preset', 'parent', 'closed', 'abort', 'dispose', 'reused', 'zero', 'lost', 'input-only']
  for (const event of events) {
    const h = await hooks()
    const call = h.caller()
    let release = () => {}
    try {
      assert.equal((await h.pre(call, h.success)).kind, 'allow')
      if (event === 'preset') h.session.preset = 'read-only'
      if (event === 'parent') h.parent.preset = 'always-ask'
      if (event === 'closed') h.stage.active = false
      if (event === 'abort') h.controller.abort()
      if (event === 'dispose') h.dispose()
      if (event === 'reused') {
        release = reviewStage(h.session.id, 'New', { ...h.stage })
        h.dispose()
        assert.equal((await h.pre(h.caller(), h.success)).kind, 'allow')
      }
      if (event === 'zero') h.stage.steps = 0
      if (event === 'lost') h.sessions.delete(h.parent.id)
      if (event === 'input-only') h.stage.inputOnly = true
      let ran = false
      await assert.rejects(
        h.exec(call, () => {
          ran = true
          return h.success()
        }),
        /permission changed/
      )
      assert.equal(ran, false, event)
      assert.equal(h.stage.problem, 'graphAccess')
    } finally {
      release()
      h.dispose()
    }
  }
})

test('cancellation while reviewing fails closed and does not modify the parent', async () => {
  const h = await hooks()
  try {
    const result = await h.pre(h.caller('write'), () => {
      h.controller.abort()
      return { kind: 'allow' }
    })
    assert.equal(result.kind, 'deny')
    assert.equal(h.parent.preset, 'workspace-write')
  } finally {
    h.dispose()
  }
})

test('a locked stage blocks tools, nested agents and shell even inside a full access activation', async () => {
  const h = await hooks()
  try {
    h.stage.inputOnly = true
    for (const name of ['subagent', 'read', 'write', 'bash', 'pwsh']) {
      const result = await h.pre(h.caller(name), () => assert.fail('must not ask for extra access'))
      assert.equal(result.kind, 'deny')
    }
    h.stage.inputOnly = false
    const normal = h.caller('read')
    assert.equal((await h.pre(normal, h.success)).kind, 'allow')
    assert.equal((await h.exec(normal, h.success)).kind, 'allow')
  } finally {
    h.dispose()
  }
})

test('native fallback, explicit route and mid-approval changes cannot leave the approved group', async () => {
  const h = await hooks()
  try {
    for (const args of [{ model: 'unknown' }, { provider: 'ag-4', model: 'claude' }, { provider: 'ag-4' }]) {
      assert.equal((await h.pre(h.caller('subagent', args), h.success)).kind, 'deny')
    }
    assert.equal(
      (await h.pre(h.caller('subagent', { provider: 'ag-3', model: 'claude' }), h.success)).kind,
      'allow'
    )
    const call = h.caller('subagent')
    assert.equal((await h.pre(call, h.success)).kind, 'allow')
    assert.equal((await h.pre(h.caller('subagent', { model: 'claude' }), h.success)).kind, 'deny')
    h.model.provider = 'ag-4'
    assert.equal((await h.pre(h.caller('subagent'), h.success)).kind, 'deny')
    await assert.rejects(
      h.exec(call, () => assert.fail('wrong group')),
      /model/
    )
    assert.equal(h.stage.problem, 'graphRoute')
  } finally {
    h.dispose()
  }
})

test('switching between two authorized models still invalidates an approval for the first one', async () => {
  const h = await hooks()
  try {
    h.stage.preset = h.session.preset = 'always-ask'
    const call = h.caller('subagent', { description: 'Translate', prompt: 'Translate the sentence.' })
    const review = await h.pre(call, () => h.ask(call, h.success))
    assert.match(review.reason!, /^subagent → gpt\n/)
    h.model.model = 'claude'
    await assert.rejects(
      h.exec(call, () => assert.fail('must not change the approved model')),
      /model/
    )
    assert.equal(h.stage.problem, 'graphRoute')
  } finally {
    h.dispose()
  }
})

test('descendants keep the selected native mode only while active, resumed full access cannot persist', async () => {
  const h = await hooks()
  const nested = { id: 'nested', preset: 'workspace-write' }
  h.sessions.set(nested.id, nested)
  const spawn = { id: nested.id, local: true, parentSessionId: h.session.id }
  const call = { ...h.caller('read'), agent: { session: nested } }
  try {
    await h.start(spawn)
    assert.equal(nested.preset, 'danger-full-access')
    assert.equal((await h.pre(call, h.success)).kind, 'allow')
    await h.end({ id: nested.id })
    await assert.rejects(h.exec(call, h.success), /permission changed/)
    h.dispose()
    for (const inherited of ['auto', 'danger-full-access']) {
      nested.preset = inherited
      await h.start({ ...spawn, parentSessionId: h.parent.id })
      assert.equal(nested.preset, 'always-ask')
      assert.equal((await h.ask(call, h.success)).kind, 'ask')
      await h.end({ id: nested.id })
    }
    assert.equal(h.parent.preset, 'workspace-write')
  } finally {
    h.dispose()
  }
})
test('messaging and interruption cannot escape the current step, even if the name changes after review', async () => {
  for (const name of ['send_message', 'interrupt_agent']) {
    const h = await hooks()
    try {
      assert.equal(
        (
          await h.pre(h.caller(name, { agent: 'previous' }), () =>
            assert.fail('must not prepare an outside agent')
          )
        ).kind,
        'deny'
      )
      h.stage.recipient = async () => 'current'
      const call = h.caller(name, { agent: 'editor' })
      assert.equal((await h.pre(call, h.success)).kind, 'allow')
      assert.equal((await h.exec(call, h.success)).kind, 'allow')
      h.stage.recipient = async () => 'another'
      await assert.rejects(
        h.exec(call, () => assert.fail('recipient changed during approval')),
        /no longer part/
      )
      assert.equal(h.stage.problem, 'graphAccess')
    } finally {
      h.dispose()
    }
  }
})
