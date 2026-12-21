// F8 lifecycle probe against the pinned DSH loader (follow-up to P7).
//
// Every start is a real DSH process from the official SDK. Its `sdk` profile
// mounts @deepseek-ai/dsh-agent-instructions through dsh-base, the loader the
// native host uses. AG's tool manager runs inside that process the way the
// orchestra plugin mounts it (instructions-plugin.mjs), after the same
// startup check host.mjs makes. A loopback model records the messages of
// every request, so each assertion is about text the loader actually sent.
// Each scenario has its own synthetic home, account and workspace inside one
// disposable folder; no real home, profile, network, credential or paid
// model is used.
//
//   node --test tests/lab/instructions-lifecycle.mjs
//
// AG_LAB_TOOLS=<tools.mjs> runs another revision of the runtime for comparison.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { bounded } from './owned-process.mjs'
import { lockScope } from './owned-process-lock.mjs'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'

const tools = process.env.AG_LAB_TOOLS || join(import.meta.dirname, '../../runtime/ag-ui/tools.mjs')
const runtime = await import(pathToFileURL(join(dirname(tools), 'instructions.mjs')).href)
const { instructionManager } = runtime
// A revision without the startup check behaves as if none ran.
const settleInstructions = runtime.settleInstructions ?? (async () => {})
const plugin = pathToFileURL(join(import.meta.dirname, 'instructions-plugin.mjs')).href

const folder = await mkdtemp(join(await realpath(tmpdir()), 'ag-instructions-life-'))
const proof = randomUUID()

// The model peer: one short answer per request, messages kept for checks.
const requests = []
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (req.url !== '/ag-1/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + proof)
    return res.writeHead(403).end('{}')
  const body = JSON.parse(raw)
  requests.push(JSON.stringify(body.messages))
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-lab',
      created: 1,
      model: body.model,
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason }]
    }) +
    '\n\n'
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  res.end(frame({ role: 'assistant', content: 'OK' }) + frame({}, 'stop') + 'data: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const route = 'http://127.0.0.1:' + server.address().port
const helpers = lockScope()
test.after(async () => {
  server.closeAllConnections()
  server.close()
  await helpers.finish()
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
})

const marks = text => ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX', 'MARK_FOREIGN'].filter(m => text.includes(m))

// One machine: a synthetic home with its global AGENTS.md files, a project
// with its own AGENTS.md, and AG accounts that each have a DSH home.
async function machine(t) {
  helpers.available()
  const base = join(folder, randomUUID().slice(0, 8))
  const home = join(base, 'home'),
    workspace = join(base, 'workspace'),
    temp = join(base, 'temp')
  for (const dir of [home, join(workspace, '.git'), temp]) await mkdir(dir, { recursive: true })
  await writeFile(join(workspace, 'AGENTS.md'), 'MARK_PROJECT')
  const put = async (file, text) => {
    const path = join(home, ...file.split('/'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
    return path
  }
  const environment = dir => {
    const env = {}
    for (const key of ['SystemRoot', 'WINDIR', 'SYSTEMDRIVE', 'PATH', 'PATHEXT', 'COMSPEC', 'LANG'])
      if (process.env[key]) env[key] = process.env[key]
    if (process.env.AG_LAB_TOOLS) env.AG_LAB_TOOLS = process.env.AG_LAB_TOOLS
    return Object.assign(env, {
      AG_DESKTOP_HOST_ENV: '',
      HOME: home,
      USERPROFILE: home,
      APPDATA: temp,
      LOCALAPPDATA: temp,
      TEMP: temp,
      TMP: temp,
      TMPDIR: temp,
      DSH_HOME: dir,
      DSH_AGENTS_HOME: join(dir, 'agents'),
      DSH_AG_ROUTE_TOKEN: proof,
      DSH_TELEMETRY_MODE: 'DISABLED'
    })
  }
  function account(name) {
    const dir = join(base, 'data', 'harness', name.repeat(64))
    const env = environment(dir)
    let links = []
    let running
    const prefs = () => ({ links: [], roots: [], muted: [], instructions: links })
    // Settings in an earlier run of the app, while DSH was closed.
    async function offline(op, file) {
      await mkdir(dir, { recursive: true })
      const m = instructionManager({ home, env, initial: links, watch: false })
      try {
        const { rows } = await m.list()
        const row = rows.find(r => r.name === file)
        assert.ok(row, file)
        const { next } = await m.plan(prefs(), { op, id: row.id })
        links = next.instructions
        await m.commit(links)
      } finally {
        m.dispose()
      }
    }
    async function stop() {
      if (!running) return
      await running.releaseEngine()
      running = undefined
    }
    async function start({ agent = true } = {}) {
      helpers.available()
      if (running) throw Error('Previous engine still active')
      await mkdir(dir, { recursive: true })
      // host.mjs: the linked copies are checked before DSH starts.
      if (agent) await settleInstructions({ home, env, initial: links })
      const control = join(base, 'control-' + randomUUID() + '.json'),
        token = randomUUID()
      const patch = join(base, 'patch-' + randomUUID() + '.yml')
      const row = { id: 'ag-instructions-lab', name: plugin, config: { toolLinks: prefs(), token, control } }
      await writeFile(
        patch,
        JSON.stringify([
          {
            id: 'llm-pi-ai',
            config: {
              providers: {
                'ag-1': {
                  apiKeyEnv: 'DSH_AG_ROUTE_TOKEN',
                  api: 'openai-completions',
                  baseURL: route + '/ag-1/v1',
                  retryPolicy: { mode: 'normal', maxRetries: 0 },
                  models: [{ id: 'model-x', input: ['text'], contextWindow: 32768, maxTokens: 1024 }]
                }
              }
            }
          },
          { id: 'agent-default-model', config: { provider: 'ag-1', model: 'model-x' } },
          ...(agent ? [{ insert: [row] }] : [])
        ]),
        { flag: 'wx' }
      )
      const engine = new DeepSeekHarness({
        dshHome: dir,
        cwd: workspace,
        processCwd: dir,
        profile: 'sdk',
        patches: [patch],
        env,
        provider: 'ag-1',
        model: 'model-x',
        maxTokens: 1024,
        initializeTimeoutMs: 60000,
        requestTimeoutMs: 120000
      })
      running = { engine }
      running.releaseEngine = helpers.track(() => bounded(engine.close(), 30000, 'DSH close'))
      t.after(stop)
      await engine.start()
      let port
      for (let i = 0; agent && !port && i < 200; i++) {
        port = await readFile(control, 'utf8').then(
          text => JSON.parse(text).port,
          () => undefined
        )
        if (!port) await new Promise(resolve => setTimeout(resolve, 50))
      }
      if (agent) assert.ok(port, 'AG plugin mounted')
      // The main process' ag:tools path: plan, consent (granted here), save, commit.
      async function request(action) {
        const res = await fetch('http://127.0.0.1:' + port + '/tools', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token },
          body: JSON.stringify(action)
        })
        assert.equal(res.status, 200)
        return res.json()
      }
      running.settings = async () => (await request({ op: 'instructions', known: [] })).instructions
      running.act = async (op, file) => {
        const row = (await running.settings()).rows.find(r => r.name === file)
        assert.ok(row, file)
        const { next } = await request({ op: 'plan', change: { op, id: row.id }, known: [] })
        assert.ok(next)
        links = next.instructions
        return (await request({ op: 'commit', prefs: next, scope: 'instructions', known: [] })).instructions
      }
      return running
    }
    // The first model request of one turn, as the loader composed it.
    async function turn(session) {
      const mark = 'TURN_' + randomUUID().slice(0, 8)
      const before = requests.length
      const result = await session.run('Reply OK. ' + mark)
      assert.equal(result.finishReason, 'completed')
      const sent = requests.slice(before).find(text => text.includes(mark))
      assert.ok(sent, 'model request for ' + mark)
      return sent
    }
    return {
      dir,
      prefs,
      set: next => (links = next),
      offline,
      start,
      stop,
      turn,
      get running() {
        return running
      },
      first: () => turn(running.engine.session()),
      copy: slot =>
        readFile(join(dir, ...(slot === 'dsh' ? [] : ['agents']), 'AGENTS.md'), 'utf8').catch(() => undefined)
    }
  }
  // Three linked files, approved in an earlier run.
  async function linked(name = 'a') {
    await put('.dsh/AGENTS.md', 'MARK_DSH_1')
    await put('.agents/AGENTS.md', 'MARK_AGENTS_1')
    await put('.codex/AGENTS.md', 'MARK_CODEX_1')
    const a = account(name)
    for (const file of ['~/.dsh/AGENTS.md', '~/.agents/AGENTS.md', '~/.codex/AGENTS.md'])
      await a.offline('enableInstruction', file)
    return a
  }
  return { home, put, account, linked }
}

test('control: before AG acts, the loader sends whatever an account slot holds', async t => {
  const { put, linked } = await machine(t)
  const a = await linked()
  // The source changes while AG is closed. DSH alone still reads the old
  // approved copy: this is what AG must settle before any turn can start.
  await put('.agents/AGENTS.md', 'MARK_AGENTS_2')
  await a.start({ agent: false })
  const sent = await a.first()
  assert.deepEqual(marks(sent), ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'])
  assert.ok(sent.includes('MARK_AGENTS_1') && !sent.includes('MARK_AGENTS_2'))
})

test('startup: a source changed while AG was closed is not sent; the rest keep stock order', async t => {
  const { put, linked } = await machine(t)
  const a = await linked()
  await put('.agents/AGENTS.md', 'MARK_AGENTS_2')
  await a.start()
  const sent = await a.first()
  assert.ok(!sent.includes('MARK_AGENTS_1') && !sent.includes('MARK_AGENTS_2'))
  assert.deepEqual(marks(sent), ['MARK_DSH', 'MARK_CODEX'])
  const at = name => sent.indexOf(name)
  assert.ok(at('MARK_DSH_1') < at('MARK_CODEX_1') && at('MARK_CODEX_1') < at('MARK_PROJECT'))
  assert.match(sent, /Instructions from: \$DSH_HOME\/AGENTS\.md/)
  assert.match(sent, /Instructions linked from: ~\/\.codex\/AGENTS\.md/)
  const listed = await a.running.settings()
  assert.equal(listed.rows.find(r => r.name === '~/.agents/AGENTS.md').problem, 'changed')
  assert.deepEqual(listed.slots, [])
})

test('startup: links unlinked or paused in saved settings while closed are not sent', async t => {
  const { linked } = await machine(t)
  const a = await linked()
  // Saved settings changed, but the copies were left behind (for example a
  // crash between saving and updating the copies).
  a.set(
    a
      .prefs()
      .instructions.filter(x => !x.name.startsWith('~/.dsh/'))
      .map(x => (x.name.startsWith('~/.codex/') ? { ...x, active: false } : x))
  )
  assert.equal(await a.copy('dsh'), 'MARK_DSH_1\n')
  await a.start()
  const sent = await a.first()
  assert.deepEqual(marks(sent), ['MARK_AGENTS'])
  assert.ok(sent.includes('MARK_PROJECT'))
  assert.equal(await a.copy('dsh'), undefined)
  assert.equal(await a.copy('agents'), 'MARK_AGENTS_1\n')
})

test('startup: a swapped or moved source is not sent', async t => {
  const { home, put, linked } = await machine(t)
  const a = await linked()
  // Atomic replacement with other text, and a moved folder.
  await put('.codex/AGENTS.md.next', 'MARK_CODEX_2')
  await rename(join(home, '.codex', 'AGENTS.md.next'), join(home, '.codex', 'AGENTS.md'))
  await rename(join(home, '.dsh'), join(home, '.dsh-moved'))
  await a.start()
  const sent = await a.first()
  assert.deepEqual(marks(sent), ['MARK_AGENTS'])
  const rows = (await a.running.settings()).rows
  assert.equal(rows.find(r => r.name === '~/.codex/AGENTS.md').problem, 'changed')
  assert.equal(rows.find(r => r.name === '~/.dsh/AGENTS.md').problem, 'missing')
})

test('unregistered text stays private and untouched until moved aside', async t => {
  const { account } = await machine(t)
  const a = account('a')
  await mkdir(a.dir, { recursive: true })
  await writeFile(join(a.dir, 'AGENTS.md'), 'MARK_FOREIGN by hand')
  await a.start()
  const before = requests.length
  const held = await a.running.engine.session().run('Reply OK. HELD')
  assert.equal(held.finishReason, 'error')
  assert.equal(requests.length, before)
  const listed = await a.running.settings()
  assert.deepEqual(listed.slots, [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }])
  await a.stop()
  assert.equal(await a.copy('dsh'), 'MARK_FOREIGN by hand')
})

test('another account never receives these links', async t => {
  const { account, linked } = await machine(t)
  const a = await linked()
  const b = account('b')
  await b.start()
  const sent = await b.first()
  assert.deepEqual(marks(sent), [])
  assert.ok(sent.includes('MARK_PROJECT'))
  assert.deepEqual(
    (await b.running.settings()).rows.map(r => [r.name, r.status]),
    [
      ['~/.dsh/AGENTS.md', 'available'],
      ['~/.agents/AGENTS.md', 'available'],
      ['~/.codex/AGENTS.md', 'available']
    ]
  )
  await b.stop()
  assert.equal(await b.copy('dsh'), undefined)
  assert.equal(await a.copy('dsh'), 'MARK_DSH_1\n')
})

test('while running: pause and unlink reach open conversations at their next step and new ones at once', async t => {
  const { linked } = await machine(t)
  const a = await linked()
  await a.start()
  const session = a.running.engine.session()
  const first = await a.turn(session)
  assert.deepEqual(marks(first), ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'])
  // Pause one of two files that share $DSH_AGENTS_HOME/AGENTS.md.
  const paused = await a.running.act('disableInstruction', '~/.codex/AGENTS.md')
  assert.equal(paused.rows.find(r => r.name === '~/.codex/AGENTS.md').status, 'paused')
  assert.deepEqual(marks(await a.first()), ['MARK_DSH', 'MARK_AGENTS'])
  const next = await a.turn(session)
  const update = next.slice(next.lastIndexOf('Updated instructions from: $DSH_AGENTS_HOME/AGENTS.md'))
  assert.ok(update.startsWith('Updated instructions from'), 'live update notice')
  assert.ok(update.includes('MARK_AGENTS_1') && !update.includes('MARK_CODEX_1'))
  // Unlinking empties the slots; the open conversation is told at its next step.
  await a.running.act('unlinkInstruction', '~/.agents/AGENTS.md')
  await a.running.act('unlinkInstruction', '~/.dsh/AGENTS.md')
  assert.deepEqual(marks(await a.first()), [])
  const last = await a.turn(session)
  assert.match(last, /Instructions removed: \$DSH_AGENTS_HOME\/AGENTS\.md/)
  assert.match(last, /Instructions removed: \$DSH_HOME\/AGENTS\.md/)
  // Text already sent stays in that conversation's history.
  assert.ok(last.includes('MARK_CODEX_1'))
})

test('while running: an edited source is withdrawn before the next new turn, before any watcher fires', async t => {
  const { put, linked } = await machine(t)
  const a = await linked()
  await a.start()
  assert.deepEqual(marks(await a.first()), ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'])
  await put('.dsh/AGENTS.md', 'MARK_DSH_3')
  // No pause: the watcher polls every 1.25 s, the step check does not wait for it.
  const sent = await a.first()
  assert.ok(!sent.includes('MARK_DSH_1'), 'stale approved text')
  assert.ok(!sent.includes('MARK_DSH_3'), 'unreviewed text')
  assert.deepEqual(marks(sent), ['MARK_AGENTS', 'MARK_CODEX'])
  assert.equal((await a.running.settings()).rows.find(r => r.name === '~/.dsh/AGENTS.md').problem, 'changed')
})

// Windows: another program holds the copy open without delete sharing, so
// AG cannot remove it while DSH can still read it.
async function lock(t, file) {
  const release = await helpers.lock(spawn, file, folder)
  t.after(release)
  return release
}

test(
  'a copy AG cannot remove holds new turns instead of being read, then is removed on retry',
  { skip: process.platform !== 'win32' },
  async t => {
    const { linked } = await machine(t)
    const a = await linked()
    await a.start()
    const release = await lock(t, join(a.dir, 'AGENTS.md'))
    const paused = await a.running.act('disableInstruction', '~/.dsh/AGENTS.md')
    assert.equal(paused.rows.find(r => r.name === '~/.dsh/AGENTS.md').status, 'paused')
    assert.deepEqual(paused.slots, [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'stale' }])
    // DSH would still read the paused text, so the turn is held before any
    // request (instructions-hold.mjs covers the other ways this happens).
    const before = requests.length
    const held = await a.running.engine.session().run('Reply OK. HELD')
    assert.equal(held.finishReason, 'error')
    assert.equal(requests.length, before)
    await release()
    // Refresh in Settings retries; so does the check before each step.
    assert.deepEqual((await a.running.settings()).slots, [])
    assert.deepEqual(marks(await a.first()), ['MARK_AGENTS', 'MARK_CODEX'])
    await a.stop()
    assert.equal(await a.copy('dsh'), undefined)
  }
)
