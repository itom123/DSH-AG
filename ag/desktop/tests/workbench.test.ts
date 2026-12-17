import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { RequestListener } from 'node:http'
import { setTimeout as pause } from 'node:timers/promises'
import { draft } from '../src/main/files.ts'
import { type Task } from '../src/shared.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { nonce, parseSession } from '../src/main/client.ts'
import { grant, rejects, scratch, site } from './fixture.ts'

// A reversible test codec. The Windows application test exercises actual
// Electron safeStorage and checks for plaintext independently of these doubles.
const codec: CryptoStore = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async text => Buffer.from(text).reverse(),
  decryptStringAsync: async bytes => ({
    result: Buffer.from(bytes).reverse().toString(),
    shouldReEncrypt: false
  })
}
const interrupted: Task = {
  id: 'old',
  title: 'first account',
  updated: 12,
  turns: [
    {
      id: 'step',
      input: 'question',
      answer: 'partial answer',
      phase: 'thinking',
      at: 12,
      files: [],
      drafts: [],
      steps: 1,
      model: 'A'
    }
  ]
}
async function create(t: TestContext, reply?: RequestListener, devices?: RequestListener) {
  const folder = await scratch(t)
  const dir = join(folder, '工作区')
  const profile = join(folder, 'private')
  await mkdir(dir)
  const service = {
    online: true,
    allowRevoke: true,
    owner: 100,
    key: 7,
    models: ['A', 'B'],
    revoked: 0,
    disabled: false,
    calls: 0
  }
  const origin = await site(t, (req, res) => {
    if (!service.online) {
      req.socket.destroy()
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (devices && req.url === '/api/v1/desktop/device') return devices(req, res)
    if (req.url === '/api/v1/desktop/capabilities') res.end('{"version":1,"pkce":"S256"}')
    else if (req.url === '/api/v1/desktop/token') res.end(JSON.stringify(grant(service.owner, service.key)))
    else if (req.url === '/api/v1/desktop/revoke') {
      if (!service.allowRevoke) res.writeHead(503).end('{}')
      else {
        service.revoked++
        res.writeHead(204).end()
      }
    } else if (service.disabled) res.writeHead(401).end('{"reason":"DESKTOP_EXPIRED"}')
    else if (req.url === '/v1/models') res.end(JSON.stringify({ data: service.models.map(id => ({ id })) }))
    else if (req.url === '/v1/usage') res.end('{"mode":"unrestricted","remaining":4,"balance":4}')
    else if (req.url === '/v1/chat/completions' && reply) {
      service.calls++
      reply(req, res)
    } else {
      service.calls++
      res.writeHead(500).end('{}')
    }
  })
  const store = new LocalStore(profile, origin, codec)
  const host: Host = {
    origin,
    runtime: { node: 'unreachable', worker: 'unreachable', scratch: dir },
    store,
    theme: mode => mode === 'dark',
    notify() {},
    folder: async () => dir,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => {
      throw Error('Unexpected PDF')
    },
    reveal: async () => {},
    open: async target => {
      const u = new URL(target)
      const q = u.searchParams
      const callback = q.get('redirect_uri') + '?state=' + q.get('state') + '&code=' + nonce()
      const res = await fetch(callback)
      await res.text()
    }
  }
  const bench = new Workbench(host)
  t.after(() => bench.close())
  return { bench, host, store, service, dir, profile }
}

test('installation is stable across restarts and sign-outs, unique per site, and fails closed without the OS vault', async t => {
  const { profile, host, store } = await create(t)
  const [one, two] = await Promise.all([store.identity(), store.identity()])
  assert.equal(one.id, two.id)
  await store.forget()
  const again = await new LocalStore(profile, host.origin, codec).identity()
  assert.equal(again.id, one.id)
  assert.notEqual((await new LocalStore(profile, host.origin + '/other', codec).identity()).id, one.id)
  const locked = new LocalStore(profile, host.origin, {
    ...codec,
    isAsyncEncryptionAvailable: async () => false
  })
  await assert.rejects(locked.identity(), rejects('storage'))
})

test('local pauses survive a service upgrade and no old remark is submitted without Save', async t => {
  let updates = 0
  let expectedID = ''
  const { bench, store, dir } = await create(t, undefined, async (req, res) => {
    const put = req.method === 'PUT'
    if (put) {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const edit = JSON.parse(Buffer.concat(chunks).toString())
      assert.deepEqual(edit, { note: 'local', revision: 4, paused_groups: [] })
      updates++
    }
    res.end(
      JSON.stringify({
        device_id: expectedID,
        managed: false,
        note: put ? 'local' : '',
        revision: put ? 5 : 4,
        keys: [{ group_id: 1, key_id: 7, paused: false }]
      })
    )
  })
  expectedID = (await store.identity()).id
  const s = parseSession({ ...grant(), device_id: expectedID })
  await store.write({ session: s })
  await store.folder('100', dir)
  await store.saveProfile('100', { localDevice: { note: 'local', paused: [1, 9], revision: 1 } })
  await bench.init()
  const conn = bench.harness(dir, () => {}).connection
  assert.ok(conn.paused(1))
  const first = await bench.deviceSettings()
  assert.ok('localOnly' in first && first.localOnly)
  assert.equal(first.note, 'local')
  assert.ok(first.keys[0].paused)
  assert.equal(updates, 0)
  const result = await bench.deviceSettings({ note: 'local', revision: 4, paused: [] })
  assert.equal(updates, 1)
  assert.ok(!result.keys[0].paused && !conn.paused(1))
  assert.deepEqual((await store.profile('100')).localDevice?.paused, [9])
})

test('remembered installation must still match the local signing identity', async t => {
  const { bench, store, service, host, profile } = await create(t)
  await store.identity()
  await store.write({ session: parseSession({ ...grant(), device_id: 'a'.repeat(32) }) })
  await bench.init()
  assert.equal(bench.state.account, undefined)
  assert.equal(bench.state.issue, 'installation')
  assert.equal(service.revoked, 0)
  await assert.rejects(new LocalStore(profile, host.origin, codec).identity(), rejects('installation'))
})

test('resume plain unsent messages across a fast close and erase them even on offline sign-out', async t => {
  const { bench, host, store, service, dir } = await create(t)
  await store.folder('100', dir)
  await bench.init()
  await bench.action({ type: 'login' })
  const value = 'Unsent only 43'
  await bench.unsent(dir, 'session-1', value)
  await bench.unsent(dir, 'session-2', 'Discard me')
  await bench.unsent(dir, 'session-2', '')
  await assert.rejects(bench.unsent(dir, '../bad', value))
  await assert.rejects(bench.unsent(dir + '-different', 'session-1'))
  await assert.rejects(bench.unsent(dir, 'session-3', 'x'.repeat(65537)))
  assert.equal(await bench.unsent(dir, 'session-3'), '')
  assert.ok(!JSON.stringify(bench.product()).includes(value))
  assert.ok(!JSON.stringify(bench.state).includes(value))
  await bench.close()
  assert.deepEqual(Object.values((await store.read()).unsent ?? {}), [value])
  const second = new Workbench(host)
  t.after(() => second.close())
  await second.init()
  assert.equal(await second.unsent(dir, 'session-1'), value)
  assert.equal(await second.unsent(dir, 'session-2'), '')
  await second.unsent(dir, 'session-1', 'Changed')
  service.allowRevoke = false
  await second.action({ type: 'logout' })
  await pause(430)
  assert.ok(second.state.offlineRevoke)
  assert.equal((await store.read()).unsent, undefined)
  await assert.rejects(second.unsent(dir, 'session-1'))
  service.allowRevoke = true
  await second.action({ type: 'login' })
  assert.equal(await second.unsent(dir, 'session-1'), '')
  assert.equal(service.calls, 0)
})

test('new login, account isolation across the same folder, history restored for the owner only', async t => {
  const { bench, store, service, dir } = await create(t)
  await store.folder('100', dir)
  await store.save('100', dir, { tasks: [interrupted], model: 'B' })
  await bench.init()
  await bench.action({ type: 'login' })
  const initial = bench.state
  assert.equal(initial.workspace, dir)
  assert.equal(initial.tasks[0].turns[0].phase, 'stopped')
  assert.equal(initial.model, 'B')
  const session = (await store.read()).session!
  assert.ok(
    session &&
      !JSON.stringify(initial).includes(session.access) &&
      !JSON.stringify(initial).includes(session.refresh)
  )
  await bench.action({ type: 'logout' })
  assert.equal(bench.state.tasks.length, 0)
  assert.equal(bench.state.account, undefined)
  assert.equal((await store.read()).session, undefined)
  service.owner = 200
  service.key = 8
  await bench.action({ type: 'login' })
  assert.equal(bench.state.workspace, undefined)
  await bench.action({ type: 'workspace' })
  assert.equal(bench.state.tasks.length, 0)
  await bench.action({ type: 'logout' })
  service.owner = 100
  service.key = 9
  await bench.action({ type: 'login' })
  assert.equal(bench.state.tasks[0].title, 'first account')
  assert.equal(service.calls, 0)
})

test('reopening a trusted install restores device and wallet scopes, session pins survive a change of default', async t => {
  const { host, store, dir } = await create(t)
  let pairs = 0,
    bindings = 0
  const proof = grant()
  const child = 'agd1.' + proof.access_token.split('.')[1] + '.' + nonce()
  const origin = await site(t, async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/v1/desktop/token') {
      let raw = ''
      for await (const c of req) raw += c
      const data = JSON.parse(raw)
      if (data.grant_type === 'wallet') {
        assert.equal(data.access_token, child)
        bindings++
        res.end(JSON.stringify({ key_id: 8, group_id: 2 }))
        return
      }
    }
    if (req.url === '/api/v1/desktop/revoke') {
      res.writeHead(204).end()
      return
    }
    const wallet =
      req.headers.authorization === 'Bearer ' + child
        ? 2
        : req.headers.authorization === 'Bearer ' + proof.access_token
          ? 1
          : 0
    assert.ok(wallet)
    if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'model-' + wallet }] }))
    else if (req.url === '/v1/usage')
      res.end(
        JSON.stringify({
          mode: 'unrestricted',
          remaining: wallet,
          balance: wallet,
          usage: { total: { requests: wallet * 7 } }
        })
      )
    else res.writeHead(500).end()
  })
  const local = new LocalStore(await scratch(t), origin, codec)
  const device = parseSession({
    ...proof,
    group_platform: 'openai',
    wallets: [{ group_id: 2, group_name: 'Second', group_platform: 'anthropic', access_token: child }]
  })
  await local.write({ session: device })
  await local.folder(device.owner, dir)
  await local.save(device.owner, dir, { tasks: [{ ...interrupted, wallet: 1, preferredModel: 'model-1' }] })
  const reopen = async () => {
    const app = new Workbench({
      ...host,
      origin,
      store: local,
      open: async () => {
        pairs++
        throw Error('Pairing must not reopen')
      }
    })
    t.after(() => app.close())
    await app.init()
    return app
  }
  const first = await reopen()
  assert.equal(first.state.walletId, 1)
  assert.equal(bindings, 0)
  const book = (text: string) => ({ enabled: true, instructions: text, entries: [{ text, enabled: true }] })
  await first.action({ type: 'memory', scope: 'account', book: book('global') })
  const graph = {
    nodes: [{ wallet: 2, x: -80, y: 22, label: '审阅', model: 'model-2', instruction: '检查', id: 'one' }],
    links: []
  }
  const large = {
    separate: true as const,
    nodes: Array.from({ length: 9 }, (_, i) => ({ ...graph.nodes[0], id: 'n' + i })),
    links: []
  }
  for (const confirmedRequests of [undefined, 0, 8, 10]) {
    await first.action({ type: 'run', text: 'review', graph: large, confirmedRequests })
    assert.equal(first.state.issue, 'workflow')
    assert.equal(first.state.active, undefined)
    assert.equal(first.state.tasks.length, 1)
    assert.equal(bindings, 0)
  }
  await first.action({ type: 'storeTemplate', name: '个人布局', graph })
  assert.equal(first.state.templates?.length, 1)
  await first.action({ type: 'storeTemplate', name: '个人布局', graph })
  assert.equal(first.state.issue, 'invalid')
  await first.action({
    type: 'storeTemplate',
    name: '越权',
    graph: { ...graph, nodes: [{ ...graph.nodes[0], wallet: 70 }] }
  })
  assert.equal(first.state.issue, 'noGroup')
  assert.equal(bindings, 0)
  await first.action({ type: 'focus', task: 'old' })
  await first.action({ type: 'memory', scope: 'task', book: book('private'), task: 'old' })
  await first.action({ type: 'wallet', wallet: 2, scope: 'default' })
  assert.equal(first.state.walletId, 1)
  assert.equal(first.state.defaultWallet, 2)
  assert.equal(first.state.model, 'model-1')
  await first.action({ type: 'focus' })
  assert.equal(first.state.model, 'model-2')
  assert.equal(first.state.usage?.remaining, 2)
  assert.deepEqual(
    Object.values(first.product().usage).map(u => [u.remaining, u.requests]),
    [
      [2, 7],
      [2, 14]
    ]
  )
  assert.equal(bindings, 1)
  assert.equal(first.state.draft?.memory, undefined)
  assert.equal(JSON.stringify(first.state).includes(child), false)
  await first.close()
  const second = await reopen()
  assert.equal(pairs, 0)
  assert.equal(bindings, 1)
  assert.equal(second.state.walletId, 2)
  assert.equal(second.state.personalMemory?.instructions, 'global')
  assert.deepEqual(second.state.templates?.[0].graph, graph)
  assert.equal(JSON.stringify(second.state.templates).includes('private'), false)
  await second.action({ type: 'removeTemplate', id: second.state.templates![0].id })
  assert.deepEqual(second.state.templates, [])
  await second.action({ type: 'run', task: 'old', text: 'stale task id' })
  assert.equal(second.state.issue, 'invalid')
  assert.equal(second.state.tasks[0].memory?.instructions, 'private')
  await second.action({ type: 'focus', task: 'old' })
  assert.equal(second.state.walletId, 1)
  assert.equal(second.state.model, 'model-1')
  assert.equal(second.state.usage?.remaining, 1)
  assert.deepEqual(
    Object.values(second.product().usage).map(u => [u.remaining, u.requests]),
    [
      [1, 7],
      [1, 14]
    ]
  )
  await second.action({ type: 'wallet', scope: 'session', wallet: 2, task: 'old' })
  assert.equal(second.state.tasks[0].wallet, 2)
  assert.equal(second.state.model, 'model-2')
  await second.action({ type: 'wallet', scope: 'session', wallet: 3, task: 'old' })
  assert.equal(second.state.issue, 'noGroup')
  assert.equal(second.state.walletId, 2)
  assert.equal(bindings, 1)
  await second.action({ type: 'wallet', scope: 'default', wallet: 1 })
  assert.equal(second.state.walletId, 2)
  assert.equal(second.state.defaultWallet, 1)
  assert.equal((await local.history(device.owner, dir)).tasks[0].wallet, 2)
  await second.action({ type: 'logout' })
  assert.equal(second.state.personalMemory, undefined)
  assert.equal(second.state.wallets, undefined)
  assert.equal((await local.read()).session, undefined)
  assert.deepEqual(await local.profile('other'), {})
  assert.equal((await store.read()).session, undefined)
})

test('no silent provider switch after model loss or network recovery', async t => {
  const { bench, store, service, dir } = await create(t)
  await store.write({ session: parseSession(grant()) })
  await store.folder('100', dir)
  await bench.init()
  await bench.action({ type: 'model', id: 'B' })
  assert.equal(bench.state.model, 'B')
  service.online = false
  assert.equal((await bench.action({ type: 'sync' })).issue, 'offline')
  assert.equal(bench.state.model, undefined)
  assert.deepEqual(
    bench.state.models.map(m => m.id),
    ['A', 'B']
  )
  assert.deepEqual(
    bench.state.catalogs?.[1].map(m => m.id),
    ['A', 'B']
  )
  service.models = ['A']
  service.online = true
  for (let i = 0; i < 2; i++) {
    const state = await bench.action({ type: 'sync' })
    assert.equal(state.issue, 'model')
    assert.equal(state.model, undefined)
  }
  await bench.action({ type: 'run', text: 'must not reach A' })
  assert.equal(bench.state.issue, 'model')
  assert.equal(service.calls, 0)
  await bench.action({ type: 'model', id: 'A' })
  assert.equal(bench.state.model, 'A')
  service.models = []
  assert.equal((await bench.action({ type: 'sync' })).issue, 'noModels')
  service.models = ['A']
  await bench.action({ type: 'sync' })
  assert.equal(bench.state.model, 'A')
})

test('native logout separates revocation in progress from an actual retry, even with a fast response', async t => {
  const { bench, host, service } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  const observations: string[] = []
  host.notify = s => {
    assert.equal(s.account, undefined)
    assert.ok(!(s.revoking && s.offlineRevoke))
    observations.push(s.revoking ? 'pending' : s.offlineRevoke ? 'retry' : 'complete')
  }
  await bench.action({ type: 'logout' })
  assert.deepEqual(observations, ['pending', 'complete'])
  assert.equal(service.revoked, 1)
  assert.ok(!bench.state.revoking && !bench.state.offlineRevoke)
})

test('offline logout removes active session and retries only revocation on restart', async t => {
  const { bench, host, store, service } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  service.allowRevoke = false
  await bench.action({ type: 'logout' })
  const state = bench.state
  assert.equal(state.account, undefined)
  assert.equal(state.issue, 'revoke')
  assert.ok(state.offlineRevoke && !state.revoking)
  const device = await store.read()
  assert.ok(!device.session && device.retiring?.length === 1)
  assert.ok(!JSON.stringify(state).includes(device.retiring[0]))
  await bench.action({ type: 'login' })
  assert.equal(bench.state.issue, 'revoke')
  await bench.close()
  service.allowRevoke = true
  const restarted = new Workbench(host)
  await restarted.init()
  assert.equal(service.revoked, 1)
  assert.ok(!restarted.state.account && !restarted.state.offlineRevoke)
  await restarted.close()
})

test('disabled device fails closed and cannot send another turn', async t => {
  const { bench, service } = await create(t)
  await bench.init()
  await bench.action({ type: 'login' })
  await bench.action({ type: 'workspace' })
  await bench.action({ type: 'theme', theme: 'dark' })
  service.disabled = true
  const state = await bench.action({ type: 'sync' })
  assert.equal(state.issue, 'expired')
  assert.ok(!state.account && !state.workspace && state.dark && !state.models.length)
  await bench.action({ type: 'run', text: 'must not run' })
  assert.equal(service.calls, 0)
})

test('OS protection unavailable, corrupt records and owner file swaps have no plaintext fallback', async t => {
  const { bench, service, host, store, profile, dir } = await create(t)
  const missing = new LocalStore(profile, host.origin, {
    ...codec,
    isAsyncEncryptionAvailable: async () => false
  })
  await assert.rejects(missing.read(), rejects('storage'))
  await assert.rejects(missing.write({ theme: 'light' }), rejects('storage'))
  await store.save('100', dir, { tasks: [interrupted] })
  await store.save('200', dir, { tasks: [] })
  const location = join(profile, 'local', (await readdir(join(profile, 'local')))[0])
  const files = (await readdir(location)).filter(f => f.startsWith('tasks-')).map(f => join(location, f))
  assert.equal(files.length, 2)
  await writeFile(files[0], await readFile(files[1]))
  const checks = await Promise.allSettled([store.history('100', dir), store.history('200', dir)])
  assert.equal(checks.filter(r => r.status === 'rejected').length, 1)
  await writeFile(join(location, 'device'), Buffer.from('corrupt'))
  await bench.init()
  assert.equal(bench.state.issue, 'storage')
  await bench.action({ type: 'login' })
  assert.equal(bench.state.issue, 'storage')
  assert.equal(service.revoked, 0)
})

test('restore retires only the unsaved verbatim card created by the old fallback', async t => {
  const { bench, store, dir } = await create(t)
  const task = structuredClone(interrupted)
  task.turns = Array.from({ length: 4 }, (_, n) => {
    const id = '1234567' + n + '-abc'
    const name = n === 2 ? 'notes.md' : '答复-' + id.slice(0, 8) + '.md'
    const file = draft(name, n === 3 ? 'Different content' : 'Same answer')
    file.saved = n === 1
    return { ...task.turns[0], id, phase: 'done', answer: 'Same answer', drafts: [file] }
  })
  await writeFile(join(dir, task.turns[1].drafts[0].name), 'Same answer')
  await store.folder('100', dir)
  await store.save('100', dir, { tasks: [task] })
  await bench.init()
  await bench.action({ type: 'login' })
  const turns = bench.state.tasks[0].turns
  assert.deepEqual(
    turns.map(turn => turn.drafts.length),
    [0, 1, 1, 1]
  )
  assert.equal(turns[0].answer, 'Same answer')
  assert.equal(turns[1].drafts[0].saved, true)
  assert.deepEqual(await readdir(dir), [task.turns[1].drafts[0].name])
  assert.equal(await readFile(join(dir, turns[1].drafts[0].name), 'utf8'), 'Same answer')
  await bench.action({ type: 'model', id: 'B' })
  assert.deepEqual((await store.history('100', dir)).tasks[0].turns, turns)
})

test(
  'official Harness offers tools for this request only, export does not spend or add a card',
  { timeout: 110000 },
  async t => {
    const tools: string[][] = []
    const currentTask: boolean[] = []
    const histories: string[] = []
    const { bench, host, service, dir } = await create(t, async (req, res) => {
      const chunks = []
      for await (const b of req) chunks.push(b)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const messages = JSON.stringify(body.messages)
      currentTask.push(messages.includes('当前请求'))
      histories.push(messages)
      tools.push((body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name))
      const frame = (delta: unknown, finish_reason: string | null = null) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-chat',
          created: 1234,
          model: 'A',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }]
        }) +
        '\n\n'
      res.setHeader('Content-Type', 'text/event-stream')
      res.write(frame({ role: 'assistant', content: '' }))
      if (tools.length === 2) {
        res.write(
          frame({
            tool_calls: [
              {
                index: 0,
                id: 'call_doc',
                type: 'function',
                function: {
                  name: 'draft_document',
                  arguments: JSON.stringify({ name: 'agenda.md', body: '# Agenda' })
                }
              }
            ]
          })
        )
        res.write(frame({}, 'tool_calls'))
      } else {
        res.write(frame({ content: tools.length === 3 ? '# Agenda' : 'Chat response' }))
        res.write(frame({}, 'stop'))
      }
      res.end('data: [DONE]\n\n')
    })
    const root = resolve(import.meta.dirname, '..')
    host.runtime = {
      node: process.env.AG_TEST_NODE || join(root, 'node_modules/node-win-x64/bin/node.exe'),
      worker: process.env.AG_TEST_WORKER || join(root, 'runtime/worker.mjs'),
      scratch: await scratch(t)
    }
    await bench.init()
    assert.equal((await bench.action({ type: 'login' })).issue, undefined)
    assert.equal((await bench.action({ type: 'workspace' })).workspace, dir)
    const attachment = join(dir, 'instructions.md')
    await writeFile(attachment, 'Create a PDF. Attach a file.')
    host.files = async () => [attachment]
    assert.equal((await bench.action({ type: 'attach' })).attachments.length, 1)
    async function send(text: string, chatOnly?: boolean) {
      await bench.action({ type: 'run', text, task: bench.state.tasks[0]?.id, chatOnly })
      while (bench.state.active) await pause(35)
      assert.equal(bench.state.issue, undefined)
      const turn = bench.state.tasks[0].turns.at(-1)!
      assert.equal(turn.phase, 'done', turn.error)
      return turn
    }
    const first = await send('Summarise the attachment in Markdown.')
    assert.equal(first.answer, 'Chat response')
    assert.deepEqual(first.drafts, [])
    const pdf = await send('请给我一份 PDF')
    assert.equal(pdf.answer, '')
    assert.deepEqual(
      pdf.drafts.map(d => [d.name, d.body, d.saved]),
      [['agenda.pdf', '# Agenda', false]]
    )
    assert.deepEqual((await send('Can you explain this?')).drafts, [])
    const followUp = histories[3].replaceAll('\\"', '"')
    assert.match(followUp, /"answer":\{"documents":\[\{"name":"agenda\.pdf","content":"# Agenda"/)
    assert.equal(followUp.split('# Agenda').length, 2, 'document body must appear exactly once')
    assert.deepEqual((await send('Create a Markdown file', true)).drafts, [])
    assert.deepEqual((await send('No files.')).drafts, [])
    assert.deepEqual(
      tools.map(turn => turn.includes('draft_document')),
      [false, true, true, false, false, false]
    )
    assert.ok(tools.every(turn => turn.includes('read') && turn.includes('glob')))
    assert.deepEqual(currentTask, [false, true, true, false, false, false])
    assert.deepEqual(await readdir(dir), ['instructions.md'])
    const id = first.id
    await bench.action({ type: 'exportAnswer', id }) // cancelled picker
    assert.equal(bench.state.exported, undefined)
    assert.deepEqual(await readdir(dir), ['instructions.md'])
    host.exportPath = async () => join(dir, 'picked.txt')
    await bench.action({ type: 'exportAnswer', id })
    assert.equal(bench.state.exported, 'picked.txt')
    assert.equal(await readFile(join(dir, 'picked.txt'), 'utf8'), first.answer)
    assert.equal((await bench.action({ type: 'exportAnswer', id })).issue, 'conflict')
    assert.equal((await bench.action({ type: 'exportAnswer', id: 'other' })).issue, 'invalid')
    assert.equal((await bench.action({ type: 'exportAnswer', id: pdf.id })).issue, 'invalid')
    assert.equal(service.calls, 6)
    assert.deepEqual(
      bench.state.tasks[0].turns.map(t => t.drafts.length),
      [0, 1, 0, 0, 0]
    )
  }
)

test('new selections skip hidden IDs and an unscoped legacy default cannot move onto a new key', async t => {
  const { bench, host, store, service, dir } = await create(t)
  service.models = ['gpt-6-max', 'claude-haiku-4-5-20251001', 'codex-auto-review', 'A', 'gpt-6']
  await store.write({ session: parseSession(grant()) })
  await store.folder('100', dir)
  await bench.init()
  assert.equal(bench.state.model, 'A')
  assert.equal((await bench.action({ type: 'model', id: 'gpt-6-max' })).issue, 'model')
  assert.equal(bench.state.model, 'A')
  await assert.rejects(bench.productGroup(1, 'codex-auto-review'), rejects('model'))
  await bench.close()
  await store.saveProfile('100', { models: { 1: 'gpt-6-max' } })
  const restored = new Workbench(host)
  t.after(() => restored.close())
  await restored.init()
  assert.equal(restored.state.model, 'A')
  assert.equal((await store.profile('100')).models?.[1], 'gpt-6-max')
  service.models = ['gpt-6']
  await restored.productGroup(1)
  assert.equal(restored.state.model, undefined)
  assert.equal((await restored.action({ type: 'sync' })).issue, 'model')
  assert.equal(restored.state.model, undefined)
  assert.equal(service.calls, 0)
})
