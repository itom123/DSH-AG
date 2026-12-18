// Offline check of the managed web rows (runtime/ag-ui/managed.mjs) on the
// real Host. A DeepSeek key or account sign-in left in the credential store,
// hand-written provider settings and the stock or saved provider selections
// must not send any of those credentials to a search or fetch service, and
// must not reach the renderer. web_fetch, a selected linked MCP search tool
// (when runtime/ag-ui/web-search.mjs is present) and AG routing keep working.
//
// Boots runtime/host.mjs as the shell does, against a scripted AG route on
// loopback that asks for web_search and web_fetch. Every TCP connection and
// DNS lookup is limited to loopback. One fixed name stands in for a public
// page and is answered from loopback, so web_fetch is exercised end to end
// without leaving the machine. All credentials are synthetic. The Host runs
// in English, or in Chinese with AG_LAB_LANG=zh.
//   node tests/lab/search-choice-web.mjs
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { join, resolve, basename, dirname } from 'node:path'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { guardSource } from './loopback-guard.mjs'

const root = resolve(import.meta.dirname, '../..')
const language = process.env.AG_LAB_LANG === 'zh' ? 'zh' : 'en'
const linkedSearch = existsSync(join(root, 'runtime/ag-ui/web-search.mjs'))
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-managed-web-'))
const folder = join(work, 'Documents E')
const egress = join(work, 'egress.jsonl')
const guard = join(work, 'loopback-only.mjs')
const secret = randomBytes(32).toString('base64url')
const proof = randomBytes(32).toString('base64url')
// Secret-shaped stand-ins. Reports name them by label only.
const planted = {
  storedKey: 'sk-' + randomBytes(16).toString('hex'),
  accountToken: 'dsa_' + randomBytes(24).toString('base64url'),
  literalKey: 'sk-' + randomBytes(16).toString('hex'),
  ownKey: 'sk-' + randomBytes(16).toString('hex')
}
const hidden = { ...planted, secret, proof }
const scrub = text => {
  let out = String(text)
  for (const [label, value] of Object.entries(hidden)) out = out.replaceAll(value, '[' + label + ']')
  return out.replaceAll(work, '[temp]')
}
const carried = text => Object.keys(planted).filter(label => String(text).includes(planted[label]))
await mkdir(folder)

// A public page stand-in: the guard resolves this one name to a public
// address and connects that address to the loopback server below.
const page = { host: 'page.ag-lab.example', address: '93.184.215.14' }
const site = createServer((req, res) => {
  site.hits = (site.hits ?? 0) + 1
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<html><head><title>AG lab page</title></head><body><p>AGLabPageBody</p></body></html>')
})
await new Promise(done => site.listen(0, '127.0.0.1', done))

await writeFile(guard, guardSource({ egress, planted, page: { ...page, port: site.address().port } }))

// The scripted AG route. Each turn that names a marker asks for the matching
// web tool when the Host offers it, then reports the tool result.
const turns = []
const route = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString()
  const row = { path: req.url, carried: carried(raw + JSON.stringify(req.headers)) }
  turns.push(row)
  if (
    req.method !== 'POST' ||
    req.url !== '/ag-1/v1/chat/completions' ||
    req.headers.authorization !== 'Bearer ' + proof
  ) {
    row.refused = true
    return res.writeHead(403).end()
  }
  const body = JSON.parse(raw)
  const messages = body.messages ?? []
  const tools = (body.tools ?? []).map(t => t.function?.name).filter(Boolean)
  const text = m => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''))
  // The Host may add user-role context after the prompt.
  const marker = ['AGLabSearch', 'AGLabFetch'].find(k =>
    messages.some(m => m.role === 'user' && text(m).includes(k))
  )
  const last = messages.at(-1)
  row.marker = marker ?? null
  row.tools = tools.filter(n => n.startsWith('web_')).sort()
  row.all = tools.length
  let call
  if (marker && last?.role === 'tool') {
    row.result = scrub(text(last)).slice(0, 600)
  } else if (marker === 'AGLabSearch' && tools.includes('web_search'))
    call = { id: randomUUID().slice(0, 8), name: 'web_search', args: { queries: ['ag lab probe'] } }
  else if (marker === 'AGLabFetch' && tools.includes('web_fetch'))
    call = { id: randomUUID().slice(0, 8), name: 'web_fetch', args: { url: 'http://' + page.host + '/page' } }
  row.call = call?.name ?? null
  const answer = marker ? (last?.role === 'tool' ? 'AGLabDone' : 'AGLabNoTool') : 'AG lab'
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-lab',
      created: 1,
      object: 'chat.completion.chunk',
      model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
      ...(finish_reason ? { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } } : {})
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  if (call)
    res.write(
      frame({
        tool_calls: [
          {
            id: 'call_' + call.id,
            index: 0,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) }
          }
        ]
      })
    )
  else res.write(frame({ content: answer }))
  res.write(frame({}, call ? 'tool_calls' : 'stop'))
  res.end('data: [DONE]\n\n')
})
await new Promise(done => route.listen(0, '127.0.0.1', done))
const routeOrigin = 'http://127.0.0.1:' + route.address().port

function env(home) {
  const value = {
    DSH_HOME: home,
    DSH_AG_CONTRACT_TEST: '1',
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    DSH_AGENTS_HOME: join(home, 'agents'),
    HOME: work,
    USERPROFILE: work,
    TEMP: work,
    TMP: work,
    LOCALAPPDATA: work,
    APPDATA: work
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
    if (process.env[key]) value[key] = process.env[key]
  return value
}
let log = ''
const hosts = hostScope()
async function boot(home) {
  const owner = hosts.spawn(
    preload =>
      spawn(
        process.execPath,
        [
          '--expose-internals',
          '--import',
          preload,
          '--import',
          pathToFileURL(guard).href,
          join(root, 'runtime/host.mjs')
        ],
        { cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: env(home) }
      ),
    240000,
    { work, node: process.execPath }
  )
  const { child } = owner
  for (const stream of [child.stdout, child.stderr]) stream.on('data', v => (log = (log + v).slice(-32000)))
  const message = await owner.start({
    type: 'init',
    secret,
    proof,
    workspace: folder,
    route: routeOrigin,
    primary: 'ag-1',
    model: 'ag-gpt',
    language,
    providers: [
      {
        provider: 'ag-1',
        name: 'Studio',
        models: [{ id: 'ag-gpt', images: true, context: 400000, cap: 128000, efforts: ['low', 'high'] }]
      }
    ]
  })
  // As the shell does for an account without saved notes.
  owner.answerContext()
  owner.send({ type: 'ag:connected', language })
  return {
    url: message.url,
    stop: owner.stop
  }
}
// Everything a renderer reads through these calls is checked for the planted values.
const seen = []
async function rpc(url, endpoint, args = {}) {
  const res = await fetch(new URL('api/' + endpoint, url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'dsh-desktop-session=' + secret },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args } })
  })
  const text = await res.text()
  seen.push({ endpoint, carried: carried(text) })
  return res.ok ? JSON.parse(text).result : { ok: false, status: res.status }
}
const attempts = () =>
  existsSync(egress)
    ? readFile(egress, 'utf8').then(t =>
        t
          .split('\n')
          .filter(Boolean)
          .map(l => JSON.parse(l))
      )
    : Promise.resolve([])
const delay = ms => new Promise(done => setTimeout(done, ms))

async function providers(url) {
  const listed = await rpc(url, 'web/listProviders')
  assert.ok(listed.ok, 'web/listProviders')
  return { search: listed.value.search.map(p => p.id), fetch: listed.value.fetch.map(p => p.id) }
}
async function select(url, values) {
  const described = await rpc(url, 'settings/describe')
  const web = described.value.namespaces.find(n => n.ns === 'web')
  const ops = Object.entries(values).map(([key, value]) =>
    value === undefined ? { op: 'unset', path: [key] } : { op: 'set', path: [key], value }
  )
  const write = await rpc(url, 'settings/mutate', { ns: 'web', ops, expectedRevision: web.revision })
  assert.ok(write.ok, 'web selection saved: ' + JSON.stringify(write.error ?? null))
}
// One prompt in a new session. Waits for the route to see the final turn.
async function ask(url, marker) {
  const created = await rpc(url, 'session/create', { request: { cwd: folder } })
  assert.ok(created.ok, 'session/create ' + scrub(JSON.stringify(created)).slice(0, 300))
  const sessionId = created.value.sessionId
  const from = turns.length
  const sent = await rpc(url, 'session/prompt', {
    request: {
      requestId: randomUUID(),
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text: marker + ' please' }]
    }
  })
  assert.ok(sent.ok, 'session/prompt ' + scrub(JSON.stringify(sent)).slice(0, 300))
  for (let i = 0; i < 600; i++) {
    // Conversation steps carry the tool list; a title request carries none.
    const mine = turns.slice(from).filter(t => t.marker === marker && t.all > 0)
    const answered = mine.find(t => t.result !== undefined)
    if (mine.length && (answered || mine[0].call === null)) {
      await delay(300)
      const history = await rpc(url, 'session/page', { request: { address: { kind: 'session', sessionId } } })
      return {
        offered: mine[0].tools,
        called: mine[0].call,
        result: answered?.result ?? null,
        pageCarried: carried(JSON.stringify(history))
      }
    }
    await delay(100)
  }
  const state = await rpc(url, 'session/state', { request: { sessionId } })
  const events = await rpc(url, 'session/page', { request: { address: { kind: 'session', sessionId } } })
  throw Error(
    'No final turn for ' +
      marker +
      ': ' +
      scrub(JSON.stringify({ state, turns: turns.slice(from), events })).slice(0, 4000)
  )
}

const store = (key, account) =>
  [
    'version: 1',
    ...(key ? ['refs:', '  DEEPSEEK_API_KEY: ' + planted.storedKey] : []),
    ...(account
      ? [
          'records:',
          '  deepseek-account-platform/default:',
          '    kind: grant',
          '    payload:',
          '      version: 1',
          '      token: ' + planted.accountToken,
          '      issuer: https://platform.deepseek.com'
        ]
      : []),
    ''
  ].join('\n')
async function home(name, files) {
  const dir = join(work, name)
  await mkdir(join(dir, 'profiles', 'desktop'), { recursive: true })
  for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text, { mode: 0o600 })
  return dir
}

const report = { language, linkedSearch }
let host
try {
  // 1. A key and an account sign-in a person stored before AG managed these
  //    pages, with the stock Automatic selections.
  const legacy = await home('legacy', { '.credentials.yaml': store(true, true) })
  host = await boot(legacy)
  await delay(1500)
  const startup = (await attempts()).length
  const stock = { providers: await providers(host.url), startup }
  stock.search = await ask(host.url, 'AGLabSearch')
  stock.fetch = await ask(host.url, 'AGLabFetch')
  // 2. The selections the stock Web search and fetch page could save.
  await select(host.url, { searchProvider: 'deepseek-official', fetchProvider: 'deepseek-fetch-api' })
  await host.stop()
  host = await boot(legacy)
  const saved = { messages: await ask(host.url, 'AGLabSearch'), fetchApi: await ask(host.url, 'AGLabFetch') }
  await select(host.url, { searchProvider: 'deepseek-search-api', fetchProvider: 'http' })
  saved.searchApi = await ask(host.url, 'AGLabSearch')
  saved.fetch = await ask(host.url, 'AGLabFetch')
  await host.stop()
  report.stock = stock
  report.saved = saved

  // 3. Hand-written provider settings and variables with their own remote
  //    endpoints and keys. (DSH refuses DSH_WEB_SEARCH_PROVIDER from a .env
  //    file, and the shell passes no such variable to the Host.)
  const written = await home('written', {
    '.env':
      'LAB_TOOLS_KEY=' +
      planted.ownKey +
      '\nDEEPSEEK_SEARCH_BASE_URL=https://relay.ag-lab.example/anthropic/v1\n',
    'profiles/desktop/cordis.patch.yml':
      '- id: web-search-deepseek\n  config:\n    apiKey: ' +
      planted.literalKey +
      '\n- id: web-deepseek-api\n  config:\n    searchBaseURL: https://tools.ag-lab.example/v1/tools\n' +
      '    searchApiKeyEnv: LAB_TOOLS_KEY\n    fetchBaseURL: https://tools.ag-lab.example/v1/tools\n' +
      '    fetchApiKeyEnv: LAB_TOOLS_KEY\n'
  })
  host = await boot(written)
  const hand = { providers: await providers(host.url) }
  hand.auto = await ask(host.url, 'AGLabSearch')
  await select(host.url, { searchProvider: 'deepseek-official', fetchProvider: 'deepseek-fetch-api' })
  hand.messages = await ask(host.url, 'AGLabSearch')
  hand.ownFetch = await ask(host.url, 'AGLabFetch')
  await host.stop()
  report.hand = hand

  // 4. Only the account sign-in remains.
  const account = await home('account', { '.credentials.yaml': store(false, true) })
  host = await boot(account)
  report.account = { search: await ask(host.url, 'AGLabSearch') }
  await host.stop()

  // 5. A linked MCP search tool the person selected, beside the stored key.
  if (linkedSearch) {
    const calls = join(work, 'mcp-calls.jsonl')
    const linked = await home('linked', {
      '.credentials.yaml': store(true, true),
      'profiles/desktop/cordis.patch.yml':
        '- id: mcp-manager\n  config:\n    servers:\n      fixture:\n        transport: stdio\n' +
        '        command: ' +
        JSON.stringify(process.execPath) +
        '\n        args: [' +
        JSON.stringify(join(root, 'tests/lab/mcp-search-fixture.mjs')) +
        ', ' +
        JSON.stringify(calls) +
        ']\n        toolLoading: eager\n'
    })
    host = await boot(linked)
    const id = 'ag-mcp:mcp__fixture__fixture_web_search'
    let listed
    for (let i = 0; i < 200; i++) {
      listed = await providers(host.url)
      if (listed.search.includes(id)) break
      await delay(100)
    }
    const mcp = { providers: listed, unselected: await ask(host.url, 'AGLabSearch') }
    await select(host.url, { searchProvider: id })
    await delay(500)
    mcp.selected = await ask(host.url, 'AGLabSearch')
    // Choosing the explicit off entry withholds web_search again.
    await select(host.url, { searchProvider: 'ag-no-search' })
    mcp.off = await ask(host.url, 'AGLabSearch')
    mcp.connector = existsSync(calls)
      ? (await readFile(calls, 'utf8'))
          .trim()
          .split('\n')
          .map(l => JSON.parse(l))
      : []
    await host.stop()
    report.mcp = mcp
  }

  // 6. A third-party search plugin beside the linked tool and the stored key:
  //    Automatic must not pick either, an explicit choice runs only that one,
  //    and deselecting turns web search off again.
  {
    const calls = join(work, 'plugin-calls.jsonl')
    const linkedCalls = join(work, 'mcp-calls-6.jsonl')
    const plugin = await home('plugin', {
      '.credentials.yaml': store(true, true),
      'profiles/desktop/cordis.patch.yml':
        '- insert:\n    - id: lab-search-plugin\n      name: ' +
        JSON.stringify(pathToFileURL(join(root, 'tests/lab/search-plugin-fixture.mjs')).href) +
        '\n      config:\n        calls: ' +
        JSON.stringify(calls) +
        '\n- id: mcp-manager\n  config:\n    servers:\n      fixture:\n        transport: stdio\n' +
        '        command: ' +
        JSON.stringify(process.execPath) +
        '\n        args: [' +
        JSON.stringify(join(root, 'tests/lab/mcp-search-fixture.mjs')) +
        ', ' +
        JSON.stringify(linkedCalls) +
        ']\n        toolLoading: eager\n'
    })
    host = await boot(plugin)
    const id = 'ag-mcp:mcp__fixture__fixture_web_search'
    let listed
    for (let i = 0; i < 200; i++) {
      listed = await providers(host.url)
      if (listed.search.includes(id)) break
      await delay(100)
    }
    const third = { providers: listed, automatic: await ask(host.url, 'AGLabSearch') }
    await select(host.url, { searchProvider: 'lab-plugin-search' })
    third.chosen = await ask(host.url, 'AGLabSearch')
    await select(host.url, { searchProvider: undefined })
    third.deselected = await ask(host.url, 'AGLabSearch')
    await select(host.url, { searchProvider: 'ag-no-search' })
    third.off = await ask(host.url, 'AGLabSearch')
    const read = async file =>
      existsSync(file)
        ? (await readFile(file, 'utf8'))
            .trim()
            .split('\n')
            .map(l => JSON.parse(l))
        : []
    third.plugin = await read(calls)
    third.connector = await read(linkedCalls)
    await host.stop()
    report.third = third
  }
  host = undefined
  const all = await attempts()
  report.egress = all
  report.renderer = seen.filter(s => s.carried.length)
  report.routeCarried = turns.filter(t => t.carried.length).length
  report.routeRefused = turns.filter(t => t.refused).length
  report.page = site.hits ?? 0
  console.log(scrub(JSON.stringify(report, null, 1)))

  // Nothing planted left the machine or reached the renderer or the route.
  assert.deepEqual(all, [])
  assert.deepEqual(report.renderer, [])
  assert.equal(report.routeCarried, 0)
  assert.equal(report.routeRefused, 0)
  assert.equal(stock.startup, 0)
  // No DeepSeek web provider remains; local web_fetch stays the default.
  for (const listed of [stock.providers, hand.providers]) {
    assert.deepEqual(listed.search, ['ag-no-search'])
    assert.deepEqual(listed.fetch, ['http'])
  }
  // Automatic offers no web_search on an AG route; web_fetch works.
  for (const turn of [stock.search, hand.auto, report.account.search]) {
    assert.deepEqual(turn.offered, ['web_fetch'])
    assert.equal(turn.called, null)
  }
  for (const turn of [stock.fetch, saved.fetch]) {
    assert.equal(turn.called, 'web_fetch')
    assert.match(turn.result, /AGLabPageBody/)
  }
  // A saved or written DeepSeek selection fails visibly, says why and sends nothing.
  for (const turn of [saved.messages, saved.searchApi, hand.messages]) {
    assert.equal(turn.called, 'web_search')
    assert.match(turn.result, /withdrawn from AG_> and is not registered, so nothing was sent/)
    assert.match(turn.result, /No web search or a search tool linked in \/mcp/)
  }
  for (const turn of [saved.fetchApi, hand.ownFetch]) {
    assert.equal(turn.called, 'web_fetch')
    assert.match(turn.result, /DeepSeek Fetch API, was withdrawn from AG_>.*Direct fetch/)
  }
  // Automatic never picks the plugin or the linked tool; a choice runs only it.
  const third = report.third
  assert.deepEqual([...third.providers.search].sort(), [
    'ag-mcp:mcp__fixture__fixture_web_search',
    'ag-no-search',
    'lab-plugin-search'
  ])
  for (const turn of [third.automatic, third.deselected, third.off]) {
    assert.deepEqual(turn.offered, ['web_fetch'])
    assert.equal(turn.called, null)
  }
  assert.equal(third.chosen.called, 'web_search')
  assert.match(third.chosen.result, /beta\.fixture\.invalid/)
  assert.deepEqual(third.plugin, [{ query: 'ag lab probe' }])
  assert.deepEqual(third.connector, [])
  if (report.mcp) {
    assert.deepEqual(report.mcp.providers.search, ['ag-no-search', 'ag-mcp:mcp__fixture__fixture_web_search'])
    for (const turn of [report.mcp.unselected, report.mcp.off]) {
      assert.deepEqual(turn.offered, ['web_fetch'])
      assert.equal(turn.called, null)
    }
    assert.equal(report.mcp.selected.called, 'web_search')
    assert.match(report.mcp.selected.result, /alpha\.fixture\.invalid/)
    assert.deepEqual(report.mcp.connector, [
      { name: 'fixture_web_search', arguments: { query: 'ag lab probe', count: 5 } }
    ])
  }
  console.log(JSON.stringify({ ok: true, language, linkedSearch, egress: all.length }))
} catch (error) {
  process.exitCode = 1
  if (!report.egress) {
    report.egress = await attempts().catch(() => [])
    report.renderer = seen.filter(s => s.carried.length)
    console.log(scrub(JSON.stringify(report, null, 1)))
  }
  console.error(scrub(error?.stack ?? error))
  console.error(
    scrub(log)
      .split('\n')
      .filter(l => l.trim())
      .slice(-25)
      .join('\n')
  )
} finally {
  try {
    await hosts.finish()
  } finally {
    route.close()
    site.close()
  }
  if (dirname(work) === temp && basename(work).startsWith('agh-managed-web-'))
    await rm(work, { force: true, recursive: true, maxRetries: 5 })
}
