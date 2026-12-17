// Pinned DSH sessions, projections, approval, presets and native tool dispatch.
// Stand-ins: agent, workspace registry, Host IPC and OS dialog. The real image
// operation talks only to the synthetic loopback broker.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { Connection, parseSession } from '../src/main/client.ts'
import { generatePicture, type ImageReview } from '../src/main/images.ts'
import type { NativeConfig } from '../src/main/native.ts'
import { issue, issues } from '../src/shared.ts'
import { language, setLanguage } from '../src/i18n.ts'
import { grant, scratch, site } from './fixture.ts'

const load = (path: string) => import(path)
const { imageTool } = await load('../runtime/ag-ui/images.mjs')
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const model = 'gpt-image-2'
const choice = { provider: 'ag-1', model: 'chat' }

async function pinned(t: TestContext, folder: string) {
  const { Context } = await load('@deepseek-ai/cordis')
  const ctx = new Context()
  const agents = new Map<string, object>()
  const fibers: { dispose(): unknown }[] = []
  t.after(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose()
  })
  ctx.provide('agents', { get: (id: string) => agents.get(id), list: () => [...agents.values()] })
  ctx.provide('shell', { sandboxMode: 'read-only' })
  ctx.provide('systemPrompt', {
    context: () => () => {},
    getContextOrder: () => 0,
    tools: () => () => {},
    section: () => () => {},
    getSectionOrder: () => 0
  })
  ctx.provide('workingDirectory', { get: () => folder, ensure: async () => folder, host: () => undefined })
  ctx.provide('workspaceRegistry', { resolveByPath: async () => ({ path: folder }) })
  // Leave both writable approval combinations unmatched so that DSH really
  // derives "custom" on both sides of a policy switch.
  for (const [name, config] of Object.entries({
    'session-data-persisted': {},
    'session-store': {},
    'session-projection': {},
    'user-approval': {},
    'permission-presets': { presets: { 'read-only': { sandbox: 'read-only', approval: 'ask' } } },
    'sandbox-policy': {},
    tools: {},
    'tool-registry-native': {},
    'mcp-manager': {}
  })) {
    const module = await load('@deepseek-ai/dsh-' + name)
    const fiber = ctx.plugin(module.default ?? module, config)
    fibers.push(fiber)
    await fiber.await()
  }
  const c: any = await new Promise(done =>
    fibers.push(
      ctx.plugin({
        name: 'image-test',
        inject: [
          'sessions',
          'sessionData',
          'agents',
          'tools',
          'mcpManager',
          'sandboxPolicy',
          'permissionPresets',
          'approval',
          'workingDirectory',
          'workspaceRegistry'
        ],
        apply: done
      })
    )
  )
  async function create(id: string, parentSession?: string) {
    const meta = parentSession ? { origin: 'subagent', parentSession } : {}
    const data = await c.sessionData.create(id, { cwd: folder, ...meta })
    const session = c.sessions.prepare(data, { mode: 'create' })
    fibers.push({ dispose: c.sessions.enter(session) })
    c.sessions.announce(session)
    session.append('sandbox/mode', { mode: 'workspace-write' })
    if (parentSession) session.append('approval/policy', { policy: 'never', source: 'delegation' })
    const agent = { id, session, inject: () => {}, model: { current: () => choice } }
    agents.set(id, agent)
    return agent
  }
  return { c, create }
}

type Caller = ImageReview['requester']
type Change = 'caller' | 'parent' | 'step' | 'restore' | 'response' | 'unchanged' | 'dsh' | 'dsh-unchanged'
async function run(t: TestContext, caller: Caller, change: Change) {
  const folder = await scratch(t)
  const { c, create } = await pinned(t, folder)
  const root = await create('root')
  const parent = caller === 'graph-child' ? await create('node', root.id) : root
  const agent = caller === 'chat' ? root : await create('actor', parent.id)
  const subject = change === 'parent' ? root : change === 'step' ? parent : agent
  const policy = () => c.approval.overrideOf(subject.session) ?? c.approval.config.policy
  const before = policy()
  const flip = () => c.approval.setPolicy(subject, before === 'ask' ? 'never' : 'ask')
  const scope = () => [
    c.permissionPresets.current(subject.session),
    c.sandboxPolicy.resolve({ session: subject.session }).mode
  ]
  assert.deepEqual(scope(), ['custom', 'workspace-write'])
  const requests: string[] = []
  const origin = await site(t, (req, res) => {
    requests.push(req.url!)
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'chat' }, { id: model }] }))
    if (change === 'response') flip()
    res.end(JSON.stringify({ data: [{ b64_json: pixel }] }))
  })
  const connection = new Connection(
    origin,
    parseSession({ ...grant(), image_group_ids: [1] }),
    async () => {}
  )
  t.after(() => connection.stop())
  await connection.models()
  const config = { connection, workspace: folder, onUsage: () => {} } as unknown as NativeConfig
  const stage = {
    active: true,
    signal: AbortSignal.timeout(8000),
    provider: choice.provider,
    models: new Set([choice.model]),
    session: root.id,
    command: 'diagram',
    stageId: caller === 'graph' ? agent.id : parent.id,
    descendants: new Map(caller === 'graph-child' ? [[agent.id, parent.id]] : []),
    preset: 'custom',
    parentPreset: 'custom',
    steps: 1,
    limit: 3
  }
  const graph = caller.startsWith('graph')
  const reviews: Caller[] = []
  const dsh = change === 'dsh' || change === 'dsh-unchanged'
  let asked = 0
  if (dsh) {
    agent.session.append('turn/start', { turn: 1 })
    c.on('tools/pre-execute', () => ({ kind: 'ask', reason: 'Test' }))
    c.on('approval/request', () => {
      asked++
      if (change === 'dsh') flip()
      return 'allowed-once'
    })
  }
  let submitted = 0
  const images = imageTool(c, {
    routes: new Map([
      [choice.provider, { models: [{ id: choice.model }], generation: connection.imageAccess(1) }]
    ]),
    children: graph
      ? new Map([
          [stage.stageId, stage],
          [agent.id, stage]
        ])
      : new Map(),
    progress: () => {},
    exchange: async (message: Record<string, unknown>, signal: AbortSignal) => {
      try {
        const picture = await generatePicture(
          config,
          {
            normalize: bytes => bytes,
            approve: async review => {
              reviews.push(review.requester)
              if (change === 'unchanged') {
                // Recording the same effective policy, or changing an unrelated
                // session, must not revoke this approval.
                subject.session.append('approval/policy', { policy: before })
                c.approval.setPolicy(await create('unrelated'), 'never')
              } else if (change !== 'response' && !dsh) {
                flip()
                if (change === 'restore') c.approval.setPolicy(subject, before)
              }
              return true
            }
          },
          message,
          signal,
          {
            valid: () => images.valid(message.id),
            submitted: () => submitted++
          }
        )
        return { picture, submitted: true }
      } catch (error) {
        return { error: issues[issue(error)], submitted: !!submitted }
      }
    }
  })
  images.refresh()
  const batch = await c.tools.execute({
    agent,
    signal: stage.signal,
    calls: [
      {
        type: 'tool-call',
        id: 'picture',
        name: 'ag_generate_image',
        arguments: JSON.stringify({ model, prompt: 'Test' })
      }
    ]
  })
  const result = batch.results[0].result
  const success = change === 'unchanged' || change === 'dsh-unchanged'
  const sent = success || change === 'response' ? 1 : 0
  const files = (await readdir(folder)).length
  t.diagnostic(JSON.stringify({ caller, change, asked, reviews, submitted, requests, files }))
  assert.deepEqual(scope(), ['custom', 'workspace-write'])
  if (success || change === 'restore') assert.equal(policy(), before)
  else assert.notEqual(policy(), before)
  assert.equal(asked, dsh ? 1 : 0)
  assert.deepEqual(reviews, change === 'dsh' ? [] : [caller])
  assert.deepEqual(requests, ['/v1/models', ...Array(sent).fill('/v1/images/generations')])
  assert.equal(submitted, sent)
  assert.equal(stage.steps, graph ? 1 + sent : 1)
  assert.equal(files, success ? 1 : 0)
  if (success) assert.equal(result.isError, false)
  else
    assert.ok(
      result.error.message.includes(change === 'response' ? issues.imageNotSaved : issues.imageSession)
    )
}

for (const caller of ['chat', 'subagent', 'graph', 'graph-child'] as const) {
  test(`${caller}: changing only the custom approval policy stops submission`, t => run(t, caller, 'caller'))
  test(`${caller}: unchanged custom approval sends and saves exactly once`, t => run(t, caller, 'unchanged'))
}
for (const caller of ['graph', 'graph-child'] as const)
  test(`${caller}: changing only the custom graph parent policy stops submission`, t =>
    run(t, caller, 'parent'))
test('a custom policy change on the delegating step stops its child image', t =>
  run(t, 'graph-child', 'step'))
test('switching back cannot revive a pending approval', t => run(t, 'chat', 'restore'))
test('custom policy changed during the response prevents saving', t => run(t, 'chat', 'response'))
for (const locale of ['zh', 'en'] as const)
  test(`(${locale}) a stale DSH approval cannot reach the paid image dialog`, async t => {
    const previous = language()
    const saved = process.env.DSH_AG_UI_LANG
    t.after(() => {
      setLanguage(previous)
      if (saved === undefined) delete process.env.DSH_AG_UI_LANG
      else process.env.DSH_AG_UI_LANG = saved
    })
    process.env.DSH_AG_UI_LANG = locale
    setLanguage(locale)
    await run(t, 'chat', 'dsh')
  })
test('a current DSH approval still needs one paid image confirmation', t => run(t, 'chat', 'dsh-unchanged'))
