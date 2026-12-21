// F8 follow-up probe against the pinned DSH loader: a copy of linked global
// instructions that AG no longer approves, or cannot verify, and that AG cannot
// remove (another program holds it open, or deletion is refused), never
// reaches a model request. The step is held before DSH composes it, with a
// notice, and goes through once AG can remove the copy. Text a conversation
// was sent earlier stays in its history; the probe tells the two apart.
//
// Every start is a real DSH process from the official SDK (`sdk` profile, so
// dsh-agent-instructions through dsh-base). instructions-hold-plugin.mjs
// mounts AG's barrier with DSH and AG's tool manager at once or later. A
// loopback model records every request; each assertion is about text the
// loader actually sent. Synthetic homes, accounts and workspaces in one
// disposable folder; no real home, profile, network, credential or paid model.
//
//   node --test tests/lab/instructions-hold.mjs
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
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { denyDelete, released } from '../deny-delete.ts'

const tools = process.env.AG_LAB_TOOLS || join(import.meta.dirname, '../../runtime/ag-ui/tools.mjs')
const runtime = await import(pathToFileURL(join(dirname(tools), 'instructions.mjs')).href)
const { instructionManager } = runtime
const settleInstructions = runtime.settleInstructions ?? (async () => {})
const plugin = pathToFileURL(join(import.meta.dirname, 'instructions-hold-plugin.mjs')).href

const folder = await mkdtemp(join(await realpath(tmpdir()), 'ag-instructions-hold-'))
const proof = randomUUID()
const held = /^AG_> (已暂停此请求。|held this request\. )/

// The model peer: one short answer per request, or a subagent call when a
// scenario asks for one. Every request's messages are kept for the checks.
const requests = []
let reply
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (req.url !== '/ag-1/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + proof)
    return res.writeHead(403).end('{}')
  const body = JSON.parse(raw)
  const text = JSON.stringify(body.messages)
  requests.push(text)
  const call = await reply?.(text)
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
  if (call)
    return res.end(
      frame({
        role: 'assistant',
        tool_calls: [{ index: 0, id: 'call_' + randomUUID().slice(0, 8), type: 'function', function: call }]
      }) +
        frame({}, 'tool_calls') +
        'data: [DONE]\n\n'
    )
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

const marks = text => ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'].filter(m => text.includes(m))
const count = (text, mark) => text.split(mark).length - 1
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

// Locks are released after every check: a failing check must not leave a
// helper behind that holds a file in the disposable folder, and a release
// that fails as well never hides why the check failed.
const releases = []
function check(name, options, fn) {
  test(name, options, t => released(releases, () => fn(t), t))
}
// Another program holds the file open without delete sharing (Windows), or
// its folder is read-only (elsewhere), so AG cannot remove it; DSH can read it.
async function lock(file) {
  if (process.platform !== 'win32') {
    await chmod(dirname(file), 0o500)
    const release = () => chmod(dirname(file), 0o700)
    releases.push(release)
    return release
  }
  const release = await helpers.lock(spawn, file, folder)
  releases.push(release)
  return release
}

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
  const environment = (dir, english) => {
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
      DSH_AG_UI_LANG: english ? 'en' : 'zh',
      DSH_TELEMETRY_MODE: 'DISABLED'
    })
  }
  function account(name) {
    const dir = join(base, 'data', 'harness', name.repeat(64))
    let links = []
    let running
    const prefs = () => ({ links: [], roots: [], muted: [], instructions: links })
    const slot = s => join(dir, ...(s === 'dsh' ? [] : ['agents']), 'AGENTS.md')
    // Settings in an earlier run of the app, while DSH was closed.
    async function offline(op, file) {
      await mkdir(dir, { recursive: true })
      const env = environment(dir)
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
    async function start({ later = false, english = false, wait, stall, limit } = {}) {
      helpers.available()
      if (running) throw Error('Previous engine still active')
      await mkdir(dir, { recursive: true })
      const env = environment(dir, english)
      // host.mjs: the linked copies are checked before DSH starts.
      const preflight = await settleInstructions({ home, env, initial: links })
      const control = join(base, 'control-' + randomUUID() + '.json'),
        token = randomUUID()
      const patch = join(base, 'patch-' + randomUUID() + '.yml')
      const config = { toolLinks: prefs(), token, control, later, english, wait, stall, limit }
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
          { insert: [{ id: 'ag-instructions-hold-lab', name: plugin, config }] }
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
      running = { engine, preflight }
      running.releaseEngine = helpers.track(() => bounded(engine.close(), 30000, 'DSH close'))
      t.after(stop)
      await engine.start()
      let port
      for (let i = 0; !port && i < 200; i++) {
        port = await readFile(control, 'utf8').then(
          text => JSON.parse(text).port,
          () => undefined
        )
        if (!port) await pause(50)
      }
      assert.ok(port, 'AG plugin mounted')
      async function post(path, action = {}) {
        const res = await fetch('http://127.0.0.1:' + port + path, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token },
          body: JSON.stringify(action)
        })
        assert.equal(res.status, 200, path)
        return res.json()
      }
      running.mount = () => post('/mount')
      running.release = () => post('/release')
      running.settings = async () => (await post('/tools', { op: 'instructions', known: [] })).instructions
      // The main process' ag:tools path: plan, consent (granted here), save, commit.
      running.act = async (op, file) => {
        const row = (await running.settings()).rows.find(r => r.name === file)
        assert.ok(row, file)
        const { next } = await post('/tools', { op: 'plan', change: { op, id: row.id }, known: [] })
        assert.ok(next)
        links = next.instructions
        return (await post('/tools', { op: 'commit', prefs: next, scope: 'instructions', known: [] }))
          .instructions
      }
      return running
    }
    return {
      dir,
      slot,
      prefs,
      offline,
      start,
      stop,
      get running() {
        return running
      },
      copy: s => readFile(slot(s), 'utf8').catch(() => undefined)
    }
  }
  // Three linked files, approved in an earlier run.
  async function linked(
    name = 'a',
    files = ['~/.dsh/AGENTS.md', '~/.agents/AGENTS.md', '~/.codex/AGENTS.md']
  ) {
    await put('.dsh/AGENTS.md', 'MARK_DSH_1')
    await put('.agents/AGENTS.md', 'MARK_AGENTS_1')
    await put('.codex/AGENTS.md', 'MARK_CODEX_1')
    const a = account(name)
    for (const file of files) await a.offline('enableInstruction', file)
    return a
  }
  return { home, put, account, linked }
}

// One turn. `sent` is the model request of this turn's first step (undefined
// when no request was made); `stop` is how the turn ended, with DSH's message.
async function ask(session, label = 'TURN', mark = label + '_' + randomUUID().slice(0, 8)) {
  const before = requests.length
  const result = await bounded(session.run('Reply OK. ' + mark), 120000, 'turn')
  const reason = result.events.findLast(e => e.type === 'turn/end')?.data?.reason
  const sent = requests.slice(before).find(text => text.includes(mark))
  return { mark, result, reason, sent, after: requests.slice(before) }
}
function isHeld(turn, slot = '$DSH_HOME/AGENTS.md') {
  assert.equal(turn.sent, undefined, 'a model request was made for a held turn')
  assert.equal(turn.result.finishReason, 'error')
  const message = turn.reason?.error?.message ?? ''
  assert.match(message, held)
  assert.ok(message.includes(slot), message)
  return message
}

check(
  'a link disabled while AG was closed, whose copy is held open: no new conversation gets its text, and the next turn after the program closes goes through',
  {},
  async t => {
    const { home, linked } = await machine(t)
    const a = await linked()
    const release = await lock(a.slot('dsh'))
    await a.offline('disableInstruction', '~/.dsh/AGENTS.md')
    assert.equal(await a.copy('dsh'), 'MARK_DSH_1\n', 'the copy AG could not remove')
    await a.start()
    const session = a.running.engine.session()
    const first = await ask(session)
    // The pinned revision sends the disabled text with a new conversation.
    assert.ok(!first.after.some(text => text.includes('MARK_DSH_1')), 'disabled text sent to the model')
    const message = isHeld(first)
    for (const leak of [home, a.dir, 'MARK_']) assert.ok(!message.includes(leak), 'notice leaks ' + leak)
    assert.deepEqual((await a.running.settings()).slots, [
      { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'stale' }
    ])
    // A second new conversation: still held, still nothing sent.
    isHeld(await ask(a.running.engine.session()))
    await release()
    const next = await ask(a.running.engine.session())
    assert.equal(next.result.finishReason, 'completed')
    assert.deepEqual(marks(next.sent), ['MARK_AGENTS', 'MARK_CODEX'])
    assert.equal(await a.copy('dsh'), undefined)
    // A different prompt must neither wake nor include the held one.
    const resumed = await ask(session)
    assert.equal(resumed.result.finishReason, 'completed')
    assert.equal(resumed.after.length, 1)
    assert.ok(!resumed.sent.includes(first.mark), 'held input replayed')
    assert.ok(!resumed.sent.includes('MARK_DSH_1'))
  }
)

// History is not a stale send: this check passes on the pinned revision too.
check('an open conversation keeps text it was sent before, and is not sent it again', {}, async t => {
  const { linked } = await machine(t)
  const a = await linked()
  await a.start()
  const session = a.running.engine.session()
  const first = await ask(session)
  assert.deepEqual(marks(first.sent), ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'])
  const history = count(first.sent, 'MARK_DSH_1')
  assert.equal(history, 1)
  const release = await lock(a.slot('dsh'))
  await a.running.act('disableInstruction', '~/.dsh/AGENTS.md')
  // Held now (or, on the pinned revision, sent with the history unchanged).
  const second = await ask(session)
  for (const text of second.after) assert.ok(count(text, 'MARK_DSH_1') <= history, 'disabled text sent again')
  await release()
  const third = await ask(session)
  assert.equal(third.result.finishReason, 'completed')
  assert.equal(third.after.length, 1)
  assert.ok(!third.sent.includes(second.mark))
  assert.equal(count(third.sent, 'MARK_DSH_1'), history, 'history changed')
  assert.match(third.sent, /Instructions removed: \$DSH_HOME\/AGENTS\.md/)
})

check('an open conversation is never sent disabled text for the first time', {}, async t => {
  const { account, put } = await machine(t)
  await put('.dsh/AGENTS.md', 'MARK_DSH_1')
  const b = account('b')
  await b.start()
  const open = b.running.engine.session()
  assert.deepEqual(marks((await ask(open)).sent), [])
  // AG links the file, then cannot remove its copy once it is disabled.
  await b.running.act('enableInstruction', '~/.dsh/AGENTS.md')
  const unlock = await lock(b.slot('dsh'))
  await b.running.act('disableInstruction', '~/.dsh/AGENTS.md')
  const turn = await ask(open)
  // The pinned revision sends it as "Additional instructions".
  assert.ok(!turn.after.some(text => text.includes('MARK_DSH_1')), 'disabled text sent for the first time')
  isHeld(turn)
  await unlock()
  const after = await ask(open)
  assert.equal(after.result.finishReason, 'completed')
  assert.ok(!after.sent.includes('MARK_DSH_1'))
})

check('a source edited while its copy is held open: neither old nor new text is sent', {}, async t => {
  const { put, linked } = await machine(t)
  const a = await linked()
  await a.start({ english: true })
  const release = await lock(a.slot('agents'))
  await put('.codex/AGENTS.md', 'MARK_CODEX_2')
  const turn = await ask(a.running.engine.session())
  assert.ok(!turn.after.some(text => /MARK_CODEX_[12]/.test(text)), 'old or unreviewed text sent')
  const message = isHeld(turn, '$DSH_AGENTS_HOME/AGENTS.md')
  assert.match(message, /^AG_> held this request\./)
  await release()
  const next = await ask(a.running.engine.session())
  assert.equal(next.result.finishReason, 'completed')
  assert.deepEqual(marks(next.sent), ['MARK_DSH', 'MARK_AGENTS'])
  assert.ok(!/MARK_CODEX_[12]/.test(next.sent))
  assert.equal(
    (await a.running.settings()).rows.find(r => r.name === '~/.codex/AGENTS.md').problem,
    'changed'
  )
})

check(
  'Windows: a copy whose deletion is refused is held the same way',
  { skip: process.platform !== 'win32' },
  async t => {
    const { linked } = await machine(t)
    const a = await linked()
    await a.start()
    const allow = denyDelete(a.slot('dsh'), releases)
    await a.running.act('unlinkInstruction', '~/.dsh/AGENTS.md')
    assert.equal(await a.copy('dsh'), 'MARK_DSH_1\n')
    const turn = await ask(a.running.engine.session())
    assert.ok(!turn.after.some(text => text.includes('MARK_DSH_1')), 'unlinked text sent')
    isHeld(turn)
    allow()
    const next = await ask(a.running.engine.session())
    assert.deepEqual(marks(next.sent), ['MARK_AGENTS', 'MARK_CODEX'])
    assert.equal(await a.copy('dsh'), undefined)
  }
)

check('a check that cannot finish in time, with a copy that cannot be withdrawn, is held', {}, async t => {
  const { linked } = await machine(t)
  const a = await linked()
  // The drive holding ~/.agents/AGENTS.md stops answering; AG waits 400 ms.
  await a.start({ stall: '~/.agents/AGENTS.md', limit: 400 })
  const release = await lock(a.slot('agents'))
  const turn = await ask(a.running.engine.session())
  assert.ok(!turn.after.some(text => text.includes('MARK_AGENTS_1')), 'unverified text sent')
  isHeld(turn, '$DSH_AGENTS_HOME/AGENTS.md')
  await release()
  // AG can withdraw its copies now: the turn goes on without any of them.
  const next = await ask(a.running.engine.session())
  assert.equal(next.result.finishReason, 'completed')
  assert.deepEqual(marks(next.sent), [])
  // The drive answers again; a refresh in Settings puts verified copies back.
  await a.running.release()
  await a.running.settings()
  const back = await ask(a.running.engine.session())
  assert.deepEqual(marks(back.sent), ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'])
})

check("a turn DSH starts before AG's tool manager exists never gets a disabled copy", {}, async t => {
  const { linked } = await machine(t)
  const a = await linked()
  const release = await lock(a.slot('dsh'))
  await a.offline('disableInstruction', '~/.dsh/AGENTS.md')
  await a.start({ later: true })
  const pending = ask(a.running.engine.session())
  await pause(1500)
  await a.running.mount()
  const turn = await pending
  // The pinned revision has no barrier and sends the copy at once.
  assert.ok(!turn.after.some(text => text.includes('MARK_DSH_1')), 'disabled text sent')
  isHeld(turn)
  await release()
  assert.deepEqual(marks((await ask(a.running.engine.session())).sent), ['MARK_AGENTS', 'MARK_CODEX'])
})

check("a turn DSH starts before AG's tool manager exists waits for AG's check", {}, async t => {
  const { linked } = await machine(t)
  const a = await linked()
  await a.start({ later: true })
  const before = requests.length
  const waiting = ask(a.running.engine.session())
  await pause(1500)
  assert.equal(requests.length, before, 'a request was made before AG checked the copies')
  await a.running.mount()
  const turn = await waiting
  assert.equal(turn.result.finishReason, 'completed')
  assert.deepEqual(marks(turn.sent), ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'])
})

check('with no tool manager at all, the barrier holds a copy nothing has checked', {}, async t => {
  const { linked } = await machine(t)
  const a = await linked()
  await a.start({ later: true, wait: 300, english: true })
  const turn = await ask(a.running.engine.session())
  assert.ok(!turn.after.some(text => /MARK_(DSH|AGENTS|CODEX)_1/.test(text)), 'unchecked text sent')
  assert.match(isHeld(turn), /could not check/)
})

check('a subagent started after the copy could no longer be removed is held too', {}, async t => {
  const { linked } = await machine(t)
  const a = await linked()
  await a.start()
  const session = a.running.engine.session()
  const child = 'SUBAGENT_' + randomUUID().slice(0, 8)
  let spawned = false
  // While the parent's request is in flight, the link is disabled and its copy
  // held open; the parent then delegates.
  reply = async text => {
    if (spawned || !text.includes('DELEGATE')) return
    spawned = true
    await lock(a.slot('dsh'))
    await a.running.act('disableInstruction', '~/.dsh/AGENTS.md')
    return {
      name: 'subagent',
      arguments: JSON.stringify({ description: 'Lab check', prompt: 'Reply OK. ' + child })
    }
  }
  t.after(() => (reply = undefined))
  const before = requests.length
  const result = await bounded(session.run('Reply OK. DELEGATE'), 120000, 'turn')
  // Give a started subagent time to make its first request.
  await pause(3000)
  const later = requests.slice(before + 1)
  assert.ok(spawned, 'the parent did not delegate')
  // A `subagent` child starts with no history: any copy of the text is new.
  for (const text of later.filter(text => text.includes(child)))
    assert.ok(!text.includes('MARK_DSH_1'), 'disabled text sent to the subagent')
  for (const text of later) assert.ok(count(text, 'MARK_DSH_1') <= 1, 'disabled text sent again')
  assert.ok(!later.some(text => text.includes(child)), 'the subagent made a model request')
  assert.notEqual(result.finishReason, 'completed')
})

// AG's record tells its own copy from a file it did not write. A record a
// crash left empty, cut short or zeroed must never read as absent, or an old
// copy would read as a foreign file DSH sends. The pinned revision fails these.
check(
  'a record a crash left empty: no old copy goes out, and an explicit resend after repair runs once',
  {},
  async t => {
    const { home, put, linked } = await machine(t)
    const a = await linked()
    const record = join(a.dir, 'state', 'ag-instructions.json')
    const backup = await readFile(record)
    // While AG is closed a crash empties the record, then the user edits
    // ~/.dsh/AGENTS.md: the copy holds text that is no longer approved.
    await writeFile(record, '')
    await put('.dsh/AGENTS.md', 'MARK_DSH_2')
    await a.start()
    const session = a.running.engine.session()
    const first = await ask(session)
    assert.ok(!first.after.some(text => /MARK_DSH_[12]/.test(text)), 'old or unreviewed text sent')
    const message = isHeld(first)
    assert.ok(message.includes('$DSH_HOME/state/ag-instructions.json'), message)
    for (const leak of [home, a.dir, 'MARK_']) assert.ok(!message.includes(leak), 'notice leaks ' + leak)
    const holding = await a.running.settings()
    assert.deepEqual(holding.slots, [
      { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }
    ])
    // Every step is held, so Settings show no link in use.
    assert.deepEqual(
      holding.rows.map(r => r.status),
      ['failed', 'failed', 'failed']
    )
    // AG changed neither the copy nor the record.
    assert.equal(await a.copy('dsh'), 'MARK_DSH_1\n')
    assert.equal((await readFile(record)).length, 0)
    // The user restores the record from a backup: the next turn goes through
    // without the old text. Retrying the same text is a single fresh send.
    await writeFile(record, backup)
    const next = await ask(a.running.engine.session())
    assert.equal(next.result.finishReason, 'completed')
    assert.deepEqual(marks(next.sent), ['MARK_AGENTS', 'MARK_CODEX'])
    assert.equal(await a.copy('dsh'), undefined)
    const resumed = await ask(session, 'TURN', first.mark)
    assert.equal(resumed.result.finishReason, 'completed')
    assert.equal(resumed.after.length, 1)
    assert.equal(count(resumed.sent, first.mark), 1)
    assert.ok(!/MARK_DSH_[12]/.test(resumed.sent))
  }
)

check(
  'a record cut short while every copy is still approved: the copies still reach the model and AG writes nothing; with no record, an unverified handwritten file stays private',
  {},
  async t => {
    const { account, linked } = await machine(t)
    const a = await linked()
    const record = join(a.dir, 'state', 'ag-instructions.json')
    const damaged = (await readFile(record, 'utf8')).slice(0, 25)
    await writeFile(record, damaged)
    await a.start({ english: true })
    const turn = await ask(a.running.engine.session())
    assert.equal(turn.result.finishReason, 'completed')
    assert.deepEqual(marks(turn.sent), ['MARK_DSH', 'MARK_AGENTS', 'MARK_CODEX'])
    const listed = await a.running.settings()
    assert.deepEqual(listed.slots, [])
    assert.deepEqual(
      listed.rows.map(r => r.problem),
      ['damaged', 'damaged', 'damaged']
    )
    // DSH sent all three, so Settings show them in use, not "not in use".
    assert.deepEqual(
      listed.rows.map(r => r.status),
      ['kept', 'kept', 'kept']
    )
    // The pinned revision silently rewrites the record here.
    assert.equal(await readFile(record, 'utf8'), damaged, 'the damaged record was replaced')
    // A clean account whose slot holds a file the user wrote, and no record.
    const b = account('b')
    await mkdir(b.dir, { recursive: true })
    await writeFile(b.slot('dsh'), 'MARK_HAND_WRITTEN')
    await b.start()
    const own = await ask(b.running.engine.session())
    isHeld(own)
    assert.equal(own.after.length, 0)
    assert.equal(await b.copy('dsh'), 'MARK_HAND_WRITTEN')
    assert.deepEqual((await b.running.settings()).slots, [
      { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }
    ])
  }
)

check(
  "a turn DSH starts before AG's tool manager exists, with a zeroed record, is held; once the user deletes the copy the approved ones go through",
  {},
  async t => {
    const { linked } = await machine(t)
    const a = await linked()
    const record = join(a.dir, 'state', 'ag-instructions.json')
    // A crash zeroes the record, then the link is removed while DSH is closed:
    // AG cannot tell its copy from another file, so the copy stays.
    await writeFile(record, Buffer.alloc((await readFile(record)).length))
    await a.offline('unlinkInstruction', '~/.dsh/AGENTS.md')
    assert.equal(await a.copy('dsh'), 'MARK_DSH_1\n')
    await a.start({ later: true })
    const pending = ask(a.running.engine.session())
    await pause(1500)
    await a.running.mount()
    const turn = await pending
    assert.ok(!turn.after.some(text => text.includes('MARK_DSH_1')), 'unlinked text sent')
    isHeld(turn)
    // The user deletes the copy and keeps the damaged record: turns go on
    // with the approved copies, and AG still writes nothing.
    await rm(a.slot('dsh'))
    const next = await ask(a.running.engine.session())
    assert.equal(next.result.finishReason, 'completed')
    assert.deepEqual(marks(next.sent), ['MARK_AGENTS', 'MARK_CODEX'])
    assert.ok(
      (await readFile(record)).every(byte => byte === 0),
      'the damaged record was replaced'
    )
  }
)
