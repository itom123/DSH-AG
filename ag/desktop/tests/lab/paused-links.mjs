// Paused linked tools probe (parity audit F4 follow-up). Boots the Desktop Host
// (runtime/host.mjs) over IPC on a temporary account home, as the shell does.
// Offline: a dead model route and proxy, loopback servers only. AG links three
// MCP servers from a local file, "fixture", "solo" and "remote", and one skill,
// with the shell's plan and commit requests. The workspace Settings then save an
// MCP server also named "fixture". The stdio servers are the offline fixture with
// their own traces, the ground truth for a started command; "remote" is a
// loopback endpoint that only counts requests, the ground truth for a connection.
// Expected: a normal launch runs the Settings server, "solo" and "remote" and
// refuses the linked "fixture" (name conflict). A launch with plugins paused
// starts or contacts none of them, also after list, poll, restart, review and
// save requests, also when saved preferences claim `paused: false`, and marks the
// ag-ui row paused. The next normal launch matches the first. No profile, link
// or skill file changes. A linked user-global AGENTS.md (F8) is not a tool: in
// every launch its AGENTS.md manager answers in its own slot (tools.mjs takes
// it fourth and `paused` fifth), shows the link ready and keeps the copy the
// official loader reads. Both modes keep the overlay's auto-resume row at ask
// and answer the shell's quit inspection.
// Usage: node tests/lab/paused-links.mjs [runtime directory]
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '../..')
const runtime = resolve(process.argv[2] ?? join(root, 'runtime'))
const fixture = join(root, 'tests/lab/mcp-search-fixture.mjs')
const skill = 'ag-paused-probe'
const deadProxy = 'http://127.0.0.1:9'
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-links-'))
const folder = join(work, 'Workspace')
// An account home below a "harness" folder, as AG lays it out, so the
// AGENTS.md manager is active (instructions.mjs accountHomes).
const home = join(work, 'harness', 'account')
const rule = join(work, '.agents', 'AGENTS.md')
const copy = join(home, 'agents', 'AGENTS.md')
const ruleText = 'Synthetic rule for the paused-links probe.'
const profile = join(home, 'profiles', 'desktop')
const config = join(work, 'links', 'mcp.json')
const skills = join(work, 'links', 'skills')
const results = []
let last = '',
  requests = 0
// Answers nothing useful: any request at all is a connection the Host made.
const endpoint = createServer((_request, response) => {
  requests++
  response.writeHead(404)
  response.end()
})
await new Promise(done => endpoint.listen(0, '127.0.0.1', done))
const remote = { url: 'http://127.0.0.1:' + endpoint.address().port + '/mcp' }

const trace = name => join(work, name + '.trace.jsonl')
const server = name => ({
  command: process.execPath,
  args: [fixture, join(work, name + '.jsonl'), trace(name)]
})
const starts = async name =>
  (await readFile(trace(name), 'utf8').catch(() => ''))
    .split('\n')
    .filter(line => line.includes('"initialize"')).length
const counts = async () => ({
  settings: await starts('settings'),
  fixture: await starts('fixture'),
  solo: await starts('solo'),
  remote: requests
})
const files = async dir => {
  const out = {}
  for (const name of (await readdir(dir)).sort())
    if (/^(?:package\.json|cordis\.patch\.yml.*|pnpm-workspace\.yaml)$/.test(name))
      out[name] = createHash('sha256')
        .update(await readFile(join(dir, name)))
        .digest('hex')
  return out
}
const sources = async () => [
  await readFile(config, 'utf8'),
  await readFile(join(skills, skill, 'SKILL.md'), 'utf8'),
  await readFile(rule, 'utf8')
]
// The linked AGENTS.md as the Host lists it, and the copy DSH would read.
const instructions = async host => {
  const reply = await host.tools({ op: 'instructions', known: [] })
  assert.ok(reply?.instructions, 'no AGENTS.md manager answer: ' + JSON.stringify(reply?.error ?? null))
  const entry = reply.instructions.rows.find(r => r.name === '~/.agents/AGENTS.md')
  return {
    ready: reply.instructions.ready,
    status: entry?.status ?? null,
    copy: await readFile(copy, 'utf8').catch(() => null)
  }
}
const linkedRule = { ready: true, status: 'ready', copy: ruleText + '\n' }
const row = (state, kind, name) => state.rows.find(r => r.kind === kind && r.name === name)
const view = r => r && { active: r.active, running: r.running, status: r.status, problem: r.problem ?? null }

const hosts = hostScope()
async function boot(toolLinks, recovery) {
  const env = {
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(home, 'agents'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    HOME: work,
    USERPROFILE: work,
    TEMP: work,
    TMP: work,
    LOCALAPPDATA: work,
    APPDATA: work,
    HTTP_PROXY: deadProxy,
    HTTPS_PROXY: deadProxy,
    http_proxy: deadProxy,
    https_proxy: deadProxy,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost'
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
    if (process.env[key]) env[key] = process.env[key]
  const secret = randomBytes(32).toString('base64url')
  await mkdir(home, { recursive: true })
  const owner = hosts.spawn(
    preload =>
      spawn(process.execPath, ['--expose-internals', '--import', preload, join(runtime, 'host.mjs')], {
        cwd: home,
        env,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
      }),
    180000,
    { work, node: process.execPath }
  )
  const { child } = owner
  let stderr = ''
  child.stderr.on('data', value => {
    stderr = (stderr + value).slice(-16000)
  })
  const { closed } = owner
  const waiting = new Map()
  owner.listen(message => {
    if (message?.type === 'ag:result') waiting.get(message.id)?.(message)
    else if (message?.type === 'quit-inspection') waiting.get('quit-' + message.requestId)?.(message)
  })
  const ask = async (id, request) => {
    const reply = Promise.withResolvers()
    waiting.set(id, reply.resolve)
    try {
      owner.send(request)
      return await Promise.race([
        reply.promise,
        closed.then(() => {
          throw Error('Host reply missing')
        })
      ])
    } finally {
      waiting.delete(id)
    }
  }
  const message = await owner.start({
    type: 'init',
    language: 'en',
    secret,
    proof: randomBytes(32).toString('base64url'),
    route: 'http://127.0.0.1:6',
    primary: 'ag-1',
    model: 'ag-model',
    workspace: folder,
    providers: [{ provider: 'ag-1', name: 'Probe', models: [{ id: 'ag-model', images: false }] }],
    toolLinks,
    ...(recovery ? { recovery } : {})
  })
  last = stderr
  // The composition overlay the Host wrote for this launch; removed at shutdown.
  const overlays = (await readdir(join(home, 'ag-runtime'))).filter(name => name.endsWith('.yml'))
  assert.equal(overlays.length, 1)
  const rows = JSON.parse(await readFile(join(home, 'ag-runtime', overlays[0]), 'utf8'))
  const entry = rows.flatMap(r => r.insert ?? []).find(r => r.id === 'ag-ui')
  const tools = async action => {
    const id = randomUUID()
    return ask(id, { type: 'ag:tools', id, action })
  }
  const stop = async () => {
    await owner.stop()
    last = stderr
  }
  // What quitting now would interrupt, as the shell asks (quit-inspection.mjs).
  let asked = 0
  const quit = async () => {
    const requestId = ++asked
    const result = await ask('quit-' + requestId, { type: 'quit-inspection', requestId })
    return result && { ...result, error: result.error ?? null }
  }
  // The auto-resume row the overlay restates with both policies at ask.
  const resume = rows.find(r => r.id === 'session-auto-resume') ?? null
  return { ready: message, agUi: entry?.config, resume, tools, quit, stop }
}
// A fresh Host with nothing running, and the overlay's auto-resume row when the
// optional bundle is not part of the profile.
const idle = requestId => ({
  type: 'quit-inspection',
  requestId,
  activeTasks: false,
  scheduledTasks: false,
  terminals: false,
  error: null
})
const askResume = { id: 'session-auto-resume', config: { policy: 'ask', unsettledPolicy: 'ask' } }

const state = async host => {
  const result = await host.tools({ op: 'list' })
  assert.ok(result?.tools, 'no tools state: ' + JSON.stringify(result?.error ?? null))
  return result.tools
}
// The shell's review path (product.ts): plan, approve, save, commit.
const change = async (host, step) => {
  const plan = await host.tools({ op: 'plan', change: step })
  assert.ok(plan?.next, 'plan refused: ' + JSON.stringify(plan?.error ?? null))
  const committed = await host.tools({ op: 'commit', prefs: plan.next })
  return { prefs: plan.next, review: plan.review, state: committed.tools }
}
const until = async (check, what) => {
  for (let i = 0; i < 600; i++) {
    if (await check()) return
    await delay(50)
  }
  assert.fail('timed out waiting for ' + what)
}

async function normal(name, prefs, before) {
  const host = await boot(prefs)
  try {
    assert.equal(host.ready.safe, undefined)
    assert.equal(host.agUi?.paused, undefined, name + ': a normal launch marked ag-ui paused')
    assert.deepEqual(host.resume, askResume, name + ': the auto-resume row')
    assert.deepEqual(await host.quit(), idle(1), name + ': quit inspection')
    const now = await state(host)
    const summary = {
      paused: now.paused ?? null,
      instructions: await instructions(host),
      fixture: view(row(now, 'mcp', 'fixture')),
      solo: view(row(now, 'mcp', 'solo')),
      remote: view(row(now, 'mcp', 'remote')),
      skill: view(row(now, 'skill', skill)),
      managed: now.managed.map(s => s.name)
    }
    await until(async () => {
      const c = await counts()
      return c.settings > before.settings && c.solo > before.solo && c.remote > before.remote
    }, name + ': the Settings server and the linked server')
    await delay(1000)
    summary.starts = await counts()
    results.push({ name, ...summary })
    assert.deepEqual(summary.fixture, { active: true, running: false, status: 'paused', problem: 'conflict' })
    assert.equal(summary.solo.running, true)
    assert.equal(summary.remote.running, true)
    assert.deepEqual(summary.skill, { active: true, running: true, status: 'ready', problem: null })
    assert.deepEqual(summary.managed, ['fixture'])
    assert.deepEqual(summary.instructions, linkedRule, name + ': the AGENTS.md link')
    assert.equal(summary.starts.fixture, before.fixture, name + ': the refused link started')
    return summary.starts
  } finally {
    await host.stop()
  }
}

try {
  await mkdir(folder, { recursive: true })
  await mkdir(join(skills, skill), { recursive: true })
  await mkdir(dirname(rule), { recursive: true })
  await writeFile(rule, ruleText + '\n')
  await writeFile(
    config,
    JSON.stringify({ mcpServers: { fixture: server('fixture'), solo: server('solo'), remote } })
  )
  await writeFile(
    join(skills, skill, 'SKILL.md'),
    `---\nname: ${skill}\ndescription: Synthetic linked skill for paused launches.\n---\nSay probe.\n`
  )
  const linkFiles = await sources()

  // Link both servers and the skill in a normal launch, as a person does in /mcp.
  let prefs = {
    links: [],
    roots: [
      { kind: 'mcp', path: config },
      { kind: 'skill', path: skills }
    ],
    muted: []
  }
  const setup = await boot(prefs)
  try {
    const listed = await state(setup)
    for (const [kind, name] of [
      ['mcp', 'fixture'],
      ['mcp', 'solo'],
      ['mcp', 'remote'],
      ['skill', skill]
    ]) {
      const result = await change(setup, { op: 'enable', id: row(listed, kind, name).id })
      assert.equal(result.review.length, 1)
      prefs = result.prefs
    }
    // Link the user-global AGENTS.md through its own review (F8).
    const notes = await setup.tools({ op: 'instructions', known: [] })
    const id = notes.instructions.rows.find(r => r.name === '~/.agents/AGENTS.md').id
    const plan = await setup.tools({ op: 'plan', change: { op: 'enableInstruction', id }, known: [] })
    assert.equal(
      plan?.review?.[0]?.kind,
      'instructions',
      'AGENTS.md plan: ' + JSON.stringify(plan?.error ?? null)
    )
    await setup.tools({ op: 'commit', prefs: plan.next, scope: 'instructions', known: [] })
    prefs = plan.next
    assert.deepEqual(await instructions(setup), linkedRule)
    await until(async () => {
      const c = await counts()
      return c.fixture === 1 && c.solo === 1 && c.remote > 0
    }, 'the linked servers')
    results.push({ name: 'link', starts: await counts() })
  } finally {
    await setup.stop()
  }
  const saved = structuredClone(prefs)

  // Workspace Settings now save a server under the linked name.
  await writeFile(
    join(profile, 'cordis.patch.yml'),
    JSON.stringify([
      {
        id: 'mcp-manager',
        config: {
          servers: {
            fixture: { transport: 'stdio', command: process.execPath, args: server('settings').args }
          }
        }
      }
    ]) + '\n'
  )
  const profileFiles = await files(profile)

  let before = await normal('normal', prefs, await counts())

  // Plugins paused for one launch.
  const host = await boot(prefs, 'safe')
  try {
    assert.equal(host.ready.safe, true)
    assert.deepEqual(host.resume, askResume, 'paused: the auto-resume row')
    assert.deepEqual(await host.quit(), idle(1), 'paused: quit inspection')
    const summary = { name: 'paused', agUi: host.agUi ?? null }
    let now = await state(host)
    await delay(2000)
    summary.first = { starts: await counts() }
    const solo = row(now, 'mcp', 'solo').id
    // List, poll, restart, turn off and on with review, and save.
    summary.restart = (await host.tools({ op: 'restart', id: solo }))?.error ?? 'accepted'
    await host.tools({ op: 'poll' })
    const off = await change(host, { op: 'disable', id: solo })
    const on = await change(host, { op: 'enable', id: solo })
    prefs = on.prefs
    // Saved preferences cannot switch the pause off for this launch.
    summary.unpause = view(
      row((await host.tools({ op: 'commit', prefs: { ...prefs, paused: false } })).tools, 'mcp', 'solo')
    )
    now = await state(host)
    await delay(2000)
    Object.assign(summary, {
      paused: now.paused ?? null,
      instructions: await instructions(host),
      fixture: view(row(now, 'mcp', 'fixture')),
      solo: view(row(now, 'mcp', 'solo')),
      remote: view(row(now, 'mcp', 'remote')),
      skill: view(row(now, 'skill', skill)),
      managed: now.managed.map(s => s.name),
      off: view(row(off.state, 'mcp', 'solo')),
      review: on.review.length,
      starts: await counts()
    })
    results.push(summary)
    assert.deepEqual(summary.first.starts, before, 'paused: a Settings or linked server started')
    assert.deepEqual(summary.starts, before, 'paused: a change request started a server')
    assert.equal(summary.agUi?.paused, true, 'paused: the ag-ui row is not marked paused')
    assert.equal(summary.paused, true)
    for (const [kind, name] of [
      ['fixture', 'fixture'],
      ['solo', 'solo'],
      ['remote', 'remote'],
      ['skill', skill]
    ])
      assert.deepEqual(summary[kind], { active: true, running: false, status: 'held', problem: null }, name)
    assert.deepEqual(summary.off, { active: false, running: false, status: 'paused', problem: null })
    assert.deepEqual(summary.unpause, { active: true, running: false, status: 'held', problem: null })
    assert.deepEqual(summary.instructions, linkedRule, 'paused: the AGENTS.md manager left its slot')
    assert.equal(summary.restart, 'engine')
    assert.deepEqual(summary.managed, [])
  } finally {
    await host.stop()
  }
  // The saved links are the same set; the round trip only reordered them.
  const sorted = value => JSON.stringify([...value.links].sort((a, b) => a.id.localeCompare(b.id)))
  assert.equal(sorted(prefs), sorted(saved))
  assert.deepEqual(await files(profile), profileFiles, 'paused: the profile changed')

  before = await normal('normal again', prefs, before)
  assert.deepEqual(await files(profile), profileFiles)
  assert.deepEqual(await sources(), linkFiles, 'a link or skill source changed')
  console.log(JSON.stringify({ passed: true, results }))
} catch (error) {
  const redact = text =>
    String(text)
      .replaceAll(work, '[temp]')
      .replaceAll(temp, '[tmp]')
      .replace(/[\w-]{42,}/g, '[id]')
  console.log(JSON.stringify({ passed: false, results }))
  console.error(redact(error?.message ?? error).slice(0, 1200))
  console.error(redact(last).slice(-3000))
  process.exitCode = 1
} finally {
  endpoint.close()
  endpoint.closeAllConnections()
  await hosts.finish()
  const path = await realpath(work)
  if (dirname(path) !== temp || !/^agh-links-[A-Za-z0-9]+$/.test(basename(path)))
    throw Error('Invalid probe path')
  await rm(path, { recursive: true, force: true, maxRetries: 5 })
}
