import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { scratch, site } from './fixture.ts'

// A launch with plugins paused (parity audit F4) also holds linked skills and
// MCP servers. The pinned DSH tool, skill and MCP services run in process with
// a synthetic SKILL.md, the offline stdio MCP fixture and a loopback endpoint.
// A started server records its `initialize` request in its trace file, and the
// endpoint counts requests: the ground truth for a command that ran or a
// connection made. Discovery reads a scratch home, never the real one.
const root = resolve(import.meta.dirname, '..')
const load = (specifier: string) => import(specifier)
const { toolManager, revise } = await load('../runtime/ag-ui/tools.mjs')
const { discover } = await load('../runtime/ag-ui/links.mjs')
const { workflowSkills } = await load('../runtime/ag-ui/workflows.mjs')
const { instructionManager } = await load('../runtime/ag-ui/instructions.mjs')
const fixture = join(root, 'tests/lab/mcp-search-fixture.mjs')
const skill = 'ag-paused-probe'
const linked: [string, string][] = [
  ['mcp', 'fixture'],
  ['mcp', 'solo'],
  ['mcp', 'remote'],
  ['skill', skill]
]
type Prefs = { links: any[]; roots: any[]; muted: string[] }
const row = (state: any, kind: string, name: string) =>
  state.rows.find((r: any) => r.kind === kind && r.name === name)
const view = (r: any) => ({
  linked: r.linked,
  active: r.active,
  running: r.running,
  status: r.status,
  problem: r.problem
})

async function links(t: TestContext) {
  const work = await scratch(t)
  const home = join(work, 'home')
  await mkdir(home)
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = process.env.USERPROFILE = home
  t.after(() => {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
  })
  assert.equal(homedir(), home)
  const trace = (name: string) => join(work, name + '.trace.jsonl')
  const server = (name: string) => ({
    command: process.execPath,
    args: [fixture, join(work, name + '.jsonl'), trace(name)]
  })
  // A linked streamable-http server. Its endpoint only counts requests.
  let requests = 0
  const endpoint = await site(t, (_request, response) => {
    requests++
    response.writeHead(404)
    response.end()
  })
  const config = join(work, 'mcp.json')
  const source = JSON.stringify({
    mcpServers: { fixture: server('fixture'), solo: server('solo'), remote: { url: endpoint + '/mcp' } }
  })
  await writeFile(config, source)
  const skills = join(work, 'skills')
  await mkdir(join(skills, skill), { recursive: true })
  const body = `---\nname: ${skill}\ndescription: Synthetic linked skill for paused launches.\n---\nSay probe.\n`
  await writeFile(join(skills, skill, 'SKILL.md'), body)

  // One launch: the services AG's orchestra plugin injects, and the tool
  // manager applied inside a plugin as orchestra does, with the AGENTS.md
  // manager (`notes`) fourth and `paused` fifth. `configured` adds a
  // Settings-saved server under a linked name, as a normal launch composes it
  // from the profile patch. A paused launch skips that layer.
  async function launch(
    lt: TestContext,
    prefs: Prefs,
    {
      paused = false,
      configured = false,
      notes
    }: { paused?: boolean; configured?: boolean; notes?: unknown } = {}
  ) {
    const { Context } = await load('@deepseek-ai/cordis')
    const ctx = new Context()
    const fibers: { dispose(): unknown }[] = []
    let stopped = false
    const stop = async () => {
      if (stopped) return
      stopped = true
      for (const fiber of fibers.reverse()) await fiber.dispose()
    }
    lt.after(stop)
    const plug = async (module: any, config: unknown = {}) => {
      const fiber = ctx.plugin(module.default ?? module, config)
      fibers.push(fiber)
      await fiber.await()
    }
    ctx.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
    await plug(await load('@deepseek-ai/dsh-tools'))
    await plug(await load('@deepseek-ai/dsh-tool-registry-native'))
    await plug(await load('@deepseek-ai/dsh-skill'))
    const servers = configured
      ? { fixture: { transport: 'stdio', command: process.execPath, args: [fixture], enabled: false } }
      : {}
    await plug(await load('@deepseek-ai/dsh-mcp-manager'), { servers })
    let manager: any, c: any, fiber: { dispose(): unknown } | undefined
    // Apply the manager again, as cordis does when an injected service is replaced.
    const apply = async () => {
      await fiber?.dispose()
      fiber = ctx.plugin({
        name: 'ag-linked-tools',
        inject: ['skills', 'mcpManager', 'tools'],
        apply(scope: any) {
          c = scope
          manager = toolManager(scope, prefs, () => true, notes, paused)
          scope.on('dispose', () => manager.dispose())
        }
      })
      await (fiber as any).await()
    }
    await apply()
    fibers.push({ dispose: () => fiber?.dispose() })
    const request = (action: unknown) => manager.request(action)
    return {
      c,
      request,
      stop,
      reload: apply,
      // Queued after the initial reconcile, so registration has happened.
      state: async () => (await request({ op: 'poll' })).tools,
      // Entries other than the Settings-saved ones: what the links registered.
      registered: () =>
        c.mcpManager
          .list()
          .map((s: any) => s.name)
          .filter((name: string) => !Object.hasOwn(servers, name)),
      skills: async () => (await c.skills.list()).map((s: any) => s.name)
    }
  }

  // The links a person approves, with the stamps the Host computes: the same
  // discovery, the official reader class and the review function.
  const { Context } = await load('@deepseek-ai/cordis')
  const { FileSystemSkillProvider } = await load('@deepseek-ai/dsh-skill-filesystem')
  const reader = new FileSystemSkillProvider(
    new Context(),
    { signal: new AbortController().signal, invalidate() {} },
    { providerName: 'ag-linked', includeDefaultRoots: false, watch: false }
  )
  const roots = [
    { kind: 'mcp', path: config },
    { kind: 'skill', path: skills }
  ]
  const { found } = await discover({ links: [], roots, muted: [] }, reader, { home })
  const id = (kind: string, name: string) =>
    [...found.values()].find((r: any) => r.kind === kind && r.name === name).id
  let prefs: Prefs = { links: [], roots, muted: [] }
  for (const [kind, name] of linked)
    prefs = revise(prefs, { op: 'enable', id: id(kind, name) }, found, true).next
  assert.equal(prefs.links.length, 4)
  await reader.dispose()

  const starts = async (name: string) =>
    (await readFile(trace(name), 'utf8').catch(() => ''))
      .split('\n')
      .filter(line => line.includes('"initialize"')).length
  const until = async (check: () => Promise<boolean>, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (await check()) return
      await delay(25)
    }
    assert.fail('timed out waiting for ' + what)
  }
  const files = async () => [
    await readFile(config, 'utf8'),
    await readFile(join(skills, skill, 'SKILL.md'), 'utf8')
  ]
  assert.deepEqual(await files(), [source, body])
  return {
    work,
    home,
    prefs,
    id,
    launch,
    starts,
    until,
    files,
    config,
    unchanged: [source, body],
    requests: () => requests
  }
}

test('a paused launch starts no linked server, not even one a same-name Settings server blocks normally', async t => {
  const l = await links(t)
  const before = structuredClone(l.prefs)

  // Normal: the Settings-saved server takes the name, so that link is refused.
  const normal = await l.launch(t, l.prefs, { configured: true })
  let state = await normal.state()
  assert.equal(row(state, 'mcp', 'fixture').problem, 'conflict')
  assert.deepEqual(normal.registered(), ['solo', 'remote'])
  assert.equal(row(state, 'mcp', 'solo').running, true)
  assert.equal(row(state, 'skill', skill).running, true)
  assert.ok((await normal.skills()).includes(skill))
  await l.until(async () => (await l.starts('solo')) === 1 && l.requests() > 0, 'the linked servers')
  await normal.stop()
  await delay(250)
  const sent = l.requests()

  // Paused: that Settings server is paused with the profile patch layer, so
  // nothing blocks the name any more. No link may be registered or started.
  const paused = await l.launch(t, l.prefs, { paused: true })
  state = await paused.state()
  await delay(1500)
  assert.equal(await l.starts('fixture'), 0, 'a paused launch started the server a normal launch refuses')
  assert.equal(await l.starts('solo'), 1, 'a paused launch started a linked server')
  assert.equal(l.requests(), sent, 'a paused launch contacted a linked server')
  assert.deepEqual(paused.registered(), [], 'a paused launch registered a linked server')
  const listed = await paused.skills()
  assert.ok(!listed.includes(skill), 'a paused launch offers a linked skill')
  assert.equal(await paused.c.skills.get(skill), undefined)
  // AG's own shortcuts are built in and stay.
  for (const { name } of workflowSkills(true)) assert.ok(listed.includes(name), name)
  assert.equal(state.paused, true)
  for (const [kind, name] of linked)
    assert.deepEqual(
      view(row(state, kind, name)),
      { linked: true, active: true, running: false, status: 'held', problem: undefined },
      name
    )
  await paused.stop()

  // Normal again: the same links, reviews and name conflict apply.
  const again = await l.launch(t, l.prefs, { configured: true })
  state = await again.state()
  assert.equal(state.paused, undefined)
  assert.equal(row(state, 'mcp', 'fixture').problem, 'conflict')
  assert.deepEqual(again.registered(), ['solo', 'remote'])
  assert.ok((await again.skills()).includes(skill))
  await l.until(async () => (await l.starts('solo')) === 2 && l.requests() > sent, 'the linked servers again')
  assert.equal(await l.starts('fixture'), 0)
  assert.deepEqual(l.prefs, before)
  assert.deepEqual(await l.files(), l.unchanged)
})

test('in a paused launch no review, saved change, file event, restart or reload starts a linked tool', async t => {
  const l = await links(t)
  const paused = await l.launch(t, l.prefs, { paused: true })
  const solo = l.id('mcp', 'solo')
  const first = await paused.state()
  assert.deepEqual(paused.registered(), [])
  assert.equal(first.paused, true)
  await assert.rejects(paused.request({ op: 'restart', id: solo }))
  // The shell's review path: plan, approve, save, commit.
  const off = await paused.request({ op: 'plan', change: { op: 'disable', id: solo } })
  assert.equal(off.review, undefined)
  let state = (await paused.request({ op: 'commit', prefs: off.next })).tools
  assert.equal(row(state, 'mcp', 'solo').status, 'paused')
  const on = await paused.request({ op: 'plan', change: { op: 'enable', id: solo } })
  assert.equal(on.review.length, 1)
  state = (await paused.request({ op: 'commit', prefs: on.next })).tools
  assert.equal(row(state, 'mcp', 'solo').status, 'held')
  // Saved preferences cannot switch the pause off: it is fixed for the launch.
  state = (await paused.request({ op: 'commit', prefs: { ...on.next, paused: false } })).tools
  assert.equal(state.paused, true)
  assert.equal(row(state, 'mcp', 'solo').status, 'held')
  // A changed timestamp on a linked file reloads it.
  const later = new Date(Date.now() + 5000)
  await utimes(l.config, later, later)
  await delay(2600)
  state = (await paused.request({ op: 'list' })).tools
  assert.equal(state.paused, true)
  await paused.reload()
  state = await paused.state()
  assert.deepEqual(
    linked.map(([kind, name]) => row(state, kind, name).status),
    ['held', 'held', 'held', 'held']
  )
  assert.deepEqual(paused.registered(), [])
  assert.ok(!(await paused.skills()).includes(skill))
  await delay(500)
  assert.deepEqual([await l.starts('fixture'), await l.starts('solo'), l.requests()], [0, 0, 0])
  assert.deepEqual(await l.files(), l.unchanged)
})

// The AGENTS.md manager is the fourth argument and `paused` the fifth, as
// orchestra passes them. Global AGENTS.md links are not tools: in a paused
// launch they keep their review, their copy and the check before every model
// step (instructions.mjs), while every linked skill and MCP server stays held.
test('in a paused launch the AGENTS.md manager keeps its slot and its checks; linked tools stay held', async t => {
  const l = await links(t)
  const dshHome = join(l.work, 'data', 'harness', 'f'.repeat(64))
  const copy = join(dshHome, 'agents', 'AGENTS.md')
  const source = join(l.home, '.agents', 'AGENTS.md')
  await mkdir(dshHome, { recursive: true })
  await mkdir(join(l.home, '.agents'), { recursive: true })
  await writeFile(source, 'Paused launch rule')
  const env = { DSH_HOME: dshHome, DSH_AGENTS_HOME: join(dshHome, 'agents') }
  const notes = instructionManager({ home: l.home, env, watch: false })
  const paused = await l.launch(t, l.prefs, { paused: true, notes })
  const listed = (await paused.request({ op: 'instructions', known: [] })).instructions
  assert.equal(listed.ready, true)
  const entry = listed.rows.find((r: any) => r.name === '~/.agents/AGENTS.md')
  assert.equal(entry.status, 'available')
  const planned = await paused.request({
    op: 'plan',
    change: { op: 'enableInstruction', id: entry.id },
    known: []
  })
  assert.equal(planned.review[0].kind, 'instructions')
  assert.deepEqual(planned.next.links, l.prefs.links)
  const committed = await paused.request({
    op: 'commit',
    prefs: planned.next,
    scope: 'instructions',
    known: []
  })
  assert.equal(committed.instructions.rows.find((r: any) => r.id === entry.id).status, 'ready')
  assert.equal(await readFile(copy, 'utf8'), 'Paused launch rule\n')
  // The check before every model step still runs: an edit withdraws the copy
  // before DSH's loader could read it.
  await writeFile(source, 'Edited while paused')
  const decision = { kind: 'enter' }
  const seen = await paused.c.waterfall(
    'agent/pre-step',
    { signal: new AbortController().signal },
    async () => {
      await assert.rejects(readFile(copy))
      return decision
    }
  )
  assert.equal(seen, decision)
  // The same saved preferences hold every linked tool.
  const state = await paused.state()
  assert.equal(state.paused, true)
  assert.deepEqual(
    linked.map(([kind, name]) => row(state, kind, name).status),
    ['held', 'held', 'held', 'held']
  )
  assert.deepEqual(paused.registered(), [])
  assert.ok(!(await paused.skills()).includes(skill))
  await delay(500)
  assert.deepEqual([await l.starts('fixture'), await l.starts('solo'), l.requests()], [0, 0, 0])
  assert.deepEqual(await l.files(), l.unchanged)
})
