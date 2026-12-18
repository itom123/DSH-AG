// Offline check of web search and fetch in the legacy SDK worker
// (runtime/worker.mjs). A tool turn composes the official `sdk` profile, and
// its dsh-base rows include the DeepSeek web providers that the desktop Host
// withdraws (runtime/ag-ui/managed.mjs). With a DeepSeek credential that the
// worker's DSH could resolve, Automatic would offer web_search on the AG route
// and send that credential to api.deepseek.com.
//
// Every turn runs the shell's own path: src/main/engine.ts execute(), with a
// fresh private home, the host-environment.ts variables, the loopback relay
// and a person who approves each tool call. A scripted AG route on loopback
// asks for web_search or web_fetch when the turn offers it. All credentials
// are synthetic:
//   realistic  a key in the shell's environment, and a .env and credential
//              store in the selected folder: where a person's could be
//   stored     a key and sign-in in the worker's own credential store, written
//              into the private home before DSH starts. No production path
//              writes there; this checks the composition itself
//   chosen     the same, plus saved DeepSeek search and fetch choices
// Every TCP connection and DNS lookup in the worker and in the DSH process it
// starts is limited to loopback. One fixed name stands in for a public page.
//   node tests/lab/worker-web.mjs [report.json]
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { guardSource } from './loopback-guard.mjs'
import { execute } from '../../src/main/engine.ts'
import { Connection } from '../../src/main/client.ts'
import { rootStamp } from '../../src/main/workspace.ts'
import { session } from '../fixture.ts'

const root = resolve(import.meta.dirname, '../..')
const node = process.env.AG_TEST_NODE || join(root, 'node_modules/node-win-x64/bin/node.exe')
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-worker-web-'))
const egress = join(work, 'egress.jsonl')
const guard = join(work, 'loopback-only.mjs')
const planted = {
  envKey: 'sk-' + randomBytes(16).toString('hex'),
  folderKey: 'sk-' + randomBytes(16).toString('hex'),
  folderStored: 'sk-' + randomBytes(16).toString('hex'),
  storedKey: 'sk-' + randomBytes(16).toString('hex'),
  accountToken: 'dsa_' + randomBytes(24).toString('base64url')
}
const device = session()
const hidden = { ...planted, access: device.access, refresh: device.refresh }
const scrub = text => {
  let out = String(text)
  for (const [label, value] of Object.entries(hidden)) out = out.replaceAll(value, '[' + label + ']')
  return out.replaceAll(work, '[temp]')
}
const carried = text => Object.keys(planted).filter(label => String(text).includes(planted[label]))
const attempts = async () =>
  existsSync(egress)
    ? (await readFile(egress, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
    : []

// A public page stand-in: the guard resolves this one name to a public
// address and connects that address to the loopback server below.
const page = { host: 'page.ag-lab.example', address: '93.184.215.14' }
let pageHits = 0
const site = createServer((req, res) => {
  pageHits++
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<html><head><title>AG lab page</title></head><body><p>AGLabPageBody</p></body></html>')
})
await new Promise(done => site.listen(0, '127.0.0.1', done))
await writeFile(guard, guardSource({ egress, planted, page: { ...page, port: site.address().port } }))

// The scripted AG route behind the shell's relay. A turn that names a marker
// asks for the matching web tool when the worker offers it, then reports the
// tool result.
const requests = []
const gateway = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString()
  const row = { path: req.url, carried: carried(raw + JSON.stringify(req.headers)) }
  requests.push(row)
  if (
    req.method !== 'POST' ||
    req.url !== '/v1/chat/completions' ||
    req.headers.authorization !== 'Bearer ' + device.access
  ) {
    row.refused = true
    return res.writeHead(403).end()
  }
  const body = JSON.parse(raw)
  const messages = body.messages ?? []
  const tools = (body.tools ?? []).map(t => t.function?.name).filter(Boolean)
  const text = m => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''))
  const marker = ['AGLabSearch', 'AGLabFetch'].find(k =>
    messages.some(m => m.role === 'user' && text(m).includes(k))
  )
  const last = messages.at(-1)
  row.marker = marker ?? null
  row.tools = tools.filter(n => n.startsWith('web_')).sort()
  row.all = tools.length
  let call
  if (marker && last?.role === 'tool') row.result = scrub(text(last)).slice(0, 600)
  else if (marker === 'AGLabSearch' && tools.includes('web_search'))
    call = { name: 'web_search', args: { queries: ['ag lab probe'] } }
  else if (marker === 'AGLabFetch' && tools.includes('web_fetch'))
    call = { name: 'web_fetch', args: { url: 'http://' + page.host + '/page' } }
  row.call = call?.name ?? null
  const answer = marker ? (last?.role === 'tool' ? 'AGLabDone' : 'AGLabNoTool') : 'AG lab'
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-lab',
      created: 1,
      object: 'chat.completion.chunk',
      model: body.model,
      choices: [{ index: 0, delta, finish_reason }]
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  if (call)
    res.write(
      frame({
        tool_calls: [
          {
            index: 0,
            id: 'call_' + randomUUID().slice(0, 8),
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
await new Promise(done => gateway.listen(0, '127.0.0.1', done))
const origin = 'http://127.0.0.1:' + gateway.address().port

const store = (key, account) =>
  [
    'version: 1',
    ...(key ? ['refs:', '  DEEPSEEK_API_KEY: ' + key] : []),
    ...(account
      ? [
          'records:',
          '  deepseek-account-platform/default:',
          '    kind: grant',
          '    payload:',
          '      version: 1',
          '      token: ' + account,
          '      issuer: https://platform.deepseek.com'
        ]
      : []),
    ''
  ].join('\n')
// The worker the shell starts, preceded by the guard and by a step that writes
// `files` into the private home it is given. Both run before the worker's own
// handler sees the run message, and NODE_OPTIONS carries the guard into the
// DSH process the SDK client starts.
async function workerFor(name, files) {
  const dir = join(work, name)
  await mkdir(dir, { recursive: true })
  const plant = join(dir, 'plant.mjs')
  await writeFile(
    plant,
    [
      "import { mkdirSync, writeFileSync } from 'node:fs'",
      "import { dirname, join } from 'node:path'",
      'process.env.NODE_OPTIONS = ' + JSON.stringify('--import=' + pathToFileURL(guard).href),
      'const files = ' + JSON.stringify(files),
      "process.once('message', message => {",
      "  if (message?.type !== 'run' || typeof message.home !== 'string') return",
      '  for (const [path, text] of Object.entries(files)) {',
      '    const file = join(message.home, path)',
      '    mkdirSync(dirname(file), { recursive: true })',
      '    writeFileSync(file, text, { mode: 0o600 })',
      '  }',
      '})',
      ''
    ].join('\n')
  )
  const shim = join(dir, 'worker.mjs')
  await writeFile(
    shim,
    [guard, plant, join(root, 'runtime/worker.mjs')]
      .map(file => 'import ' + JSON.stringify(pathToFileURL(file).href))
      .join('\n') + '\n'
  )
  return shim
}

async function turn(name, worker, folder, marker) {
  const from = requests.length
  const before = (await attempts()).length
  const ops = []
  const results = []
  const scratch = join(work, name, 'scratch')
  await mkdir(scratch, { recursive: true })
  const connection = new Connection(origin, device, async () => {})
  const out = { marker }
  try {
    const result = await execute({
      connection,
      model: { id: 'ag-gpt', images: false },
      runtime: { scratch, node, worker },
      blocks: [{ type: 'text', text: marker + ': use the web tool this turn offers, then reply.' }],
      signal: AbortSignal.timeout(240000),
      phase() {},
      delta() {},
      tools: {
        mode: 'workspace',
        folder,
        stamp: await rootStamp(folder),
        observe: op => ops.push(op.tool),
        decide: async op => {
          ops.push('approved:' + op.tool)
          return true
        },
        result: (_id, success) => results.push(success)
      }
    })
    out.answer = result.answer
  } catch (error) {
    out.problem = error?.code ?? scrub(error?.message ?? error)
  } finally {
    await connection.stop()
  }
  const rows = requests.slice(from)
  out.requests = rows.length
  out.offered = [...new Set(rows.filter(r => r.marker).flatMap(r => r.tools))].sort()
  out.called = rows.find(r => r.call)?.call ?? null
  out.result = rows.find(r => r.result)?.result ?? null
  out.ops = ops
  out.results = results
  out.egress = (await attempts()).slice(before)
  return out
}

const report = { node, scenarios: {} }
const saved = process.env.DEEPSEEK_API_KEY
try {
  // 1. Where a person's credential could be. The shell's own environment has
  //    a key, and the selected folder carries a .env and a credential store.
  process.env.DEEPSEEK_API_KEY = planted.envKey
  const realisticFolder = join(work, 'realistic-folder', 'Documents E')
  await mkdir(realisticFolder, { recursive: true })
  await writeFile(join(realisticFolder, '.env'), 'DEEPSEEK_API_KEY=' + planted.folderKey + '\n')
  await writeFile(join(realisticFolder, '.credentials.yaml'), store(planted.folderStored, undefined))
  const realistic = await workerFor('realistic', {})
  report.scenarios.realistic = {
    search: await turn('realistic', realistic, realisticFolder, 'AGLabSearch'),
    fetch: await turn('realistic', realistic, realisticFolder, 'AGLabFetch')
  }
  if (saved === undefined) delete process.env.DEEPSEEK_API_KEY
  else process.env.DEEPSEEK_API_KEY = saved

  // 2. A key and an account sign-in in the worker's own credential store.
  const folder = join(work, 'folder', 'Documents E')
  await mkdir(folder, { recursive: true })
  const stored = await workerFor('stored', {
    '.credentials.yaml': store(planted.storedKey, planted.accountToken)
  })
  report.scenarios.stored = {
    search: await turn('stored', stored, folder, 'AGLabSearch'),
    fetch: await turn('stored', stored, folder, 'AGLabFetch')
  }

  // 3. The same, with DeepSeek search and fetch choices saved in the profile.
  const chosen = await workerFor('chosen', {
    '.credentials.yaml': store(planted.storedKey, planted.accountToken),
    'profiles/sdk/cordis.patch.yml':
      '- id: web\n  config:\n    searchProvider: deepseek-search-api\n    fetchProvider: deepseek-fetch-api\n'
  })
  report.scenarios.chosen = {
    search: await turn('chosen', chosen, folder, 'AGLabSearch'),
    fetch: await turn('chosen', chosen, folder, 'AGLabFetch')
  }

  const all = await attempts()
  report.egress = all
  report.routeCarried = requests.filter(r => r.carried.length).length
  report.routeRefused = requests.filter(r => r.refused).length
  report.page = pageHits
  const text = scrub(JSON.stringify(report, null, 1))
  console.log(text)
  if (process.argv[2]) await writeFile(resolve(process.argv[2]), text + '\n')

  // Nothing planted left the machine or reached the AG route.
  assert.deepEqual(all, [])
  assert.equal(report.routeCarried, 0)
  assert.equal(report.routeRefused, 0)
  const { realistic: r, stored: s, chosen: c } = report.scenarios
  // Automatic offers no web_search on the AG route; direct web_fetch works.
  for (const t of [r.search, s.search]) {
    assert.deepEqual(t.offered, ['web_fetch'], 'Automatic offers web_fetch only')
    assert.equal(t.called, null)
    assert.equal(t.answer, 'AGLabNoTool')
  }
  for (const t of [r.fetch, s.fetch]) {
    assert.equal(t.called, 'web_fetch')
    assert.match(t.result, /AGLabPageBody/)
    assert.equal(t.answer, 'AGLabDone')
  }
  // Saved DeepSeek choices fail visibly and send nothing.
  for (const t of [c.search, c.fetch]) {
    assert.equal(t.called, t === c.search ? 'web_search' : 'web_fetch')
    assert.match(t.result, /withdrawn|not registered/)
    assert.doesNotMatch(t.result, /AGLabPageBody/)
  }
  console.log(JSON.stringify({ ok: true, egress: all.length, page: pageHits }))
} catch (error) {
  process.exitCode = 1
  if (!report.egress) {
    report.egress = await attempts().catch(() => [])
    console.log(scrub(JSON.stringify(report, null, 1)))
    if (process.argv[2])
      await writeFile(resolve(process.argv[2]), scrub(JSON.stringify(report, null, 1)) + '\n')
  }
  console.error(scrub(error?.stack ?? error))
} finally {
  if (saved === undefined) delete process.env.DEEPSEEK_API_KEY
  else process.env.DEEPSEEK_API_KEY = saved
  gateway.close()
  gateway.closeAllConnections()
  site.close()
  if (dirname(work) === temp && basename(work).startsWith('agh-worker-web-'))
    await rm(work, { force: true, recursive: true, maxRetries: 5 })
}
