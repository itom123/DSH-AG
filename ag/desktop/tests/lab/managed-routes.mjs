// Offline check of the managed-installation rows (runtime/ag-ui/managed.mjs) on the
// real Host. Boots runtime/host.mjs as the shell does, against a dead AG route,
// with every TCP connection limited to loopback, then calls the Remote
// endpoints the native Models and Remote connection pages use.
//   node tests/lab/managed-routes.mjs
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join, resolve, basename, dirname } from 'node:path'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../..')
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-managed-'))
const folder = join(work, 'Documents E')
const home = join(work, 'home')
const egress = join(work, 'egress.log')
const guard = join(work, 'loopback-only.mjs')
const secret = randomBytes(32).toString('base64url')
const proof = randomBytes(32).toString('base64url')
await mkdir(folder)
await writeFile(
  guard,
  [
    "import net from 'node:net'",
    "import { appendFileSync } from 'node:fs'",
    'const local = h => h == null || /^(localhost|::1|\\[::1\\]|127\\.\\d+\\.\\d+\\.\\d+)$/.test(String(h))',
    'const connect = net.Socket.prototype.connect',
    'net.Socket.prototype.connect = function (...args) {',
    '  let o = Array.isArray(args[0]) ? args[0][0] : args[0]',
    '  const host = o && typeof o === "object" ? (o.path ? undefined : (o.host ?? "localhost")) : typeof o === "number" || /^\\d+$/.test(String(o)) ? (typeof args[1] === "string" ? args[1] : "localhost") : undefined',
    '  if (local(host)) return connect.apply(this, args)',
    '  appendFileSync(' + JSON.stringify(egress) + ', String(host) + "\\n")',
    '  process.nextTick(() => this.destroy(Object.assign(Error("egress blocked"), { code: "ECONNREFUSED" })))',
    '  return this',
    '}',
    ''
  ].join('\n')
)
// A provider a person wrote into the profile patch by hand.
await mkdir(join(home, 'profiles', 'desktop'), { recursive: true })
await writeFile(
  join(home, 'profiles', 'desktop', 'cordis.patch.yml'),
  '- id: llm-pi-ai\n  config:\n    providers:\n      relay:\n        api: openai-completions\n' +
    '        baseURL: http://127.0.0.1:9/v1\n        apiKeyEnv: RELAY_API_KEY\n        models:\n          - id: relay-model\n'
)

function env() {
  const value = {
    DSH_HOME: home,
    DSH_AG_CONTRACT_TEST: '1',
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    DSH_AGENTS_HOME: join(work, 'agents'),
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
async function boot() {
  const owner = hosts.spawn(
    () =>
      spawn(
        process.execPath,
        ['--expose-internals', '--import', pathToFileURL(guard).href, join(root, 'runtime/host.mjs')],
        { cwd: work, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: env() }
      ),
    90000
  )
  const { child } = owner
  for (const stream of [child.stdout, child.stderr]) stream.on('data', v => (log = (log + v).slice(-32000)))
  const message = await owner.start({
    type: 'init',
    secret,
    proof,
    workspace: folder,
    route: 'http://127.0.0.1:6',
    primary: 'ag-1',
    model: 'ag-gpt',
    language: 'en',
    providers: [
      {
        provider: 'ag-1',
        name: 'Studio',
        models: [{ id: 'ag-gpt', images: true, context: 400000, cap: 128000, efforts: ['low', 'high'] }]
      }
    ]
  })
  return {
    url: message.url,
    stop: owner.stop
  }
}
async function rpc(url, endpoint, args = {}) {
  const res = await fetch(new URL('api/' + endpoint, url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'dsh-desktop-session=' + secret },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args } })
  })
  return res.ok ? (await res.json()).result : { ok: false, status: res.status }
}
async function routes(url) {
  const listed = await rpc(url, 'llm/listProviders')
  const catalog = await rpc(url, 'models/catalog')
  assert.ok(listed.ok && catalog.ok)
  return { listed: listed.value.map(p => p.id).sort(), routable: [...catalog.value.routableProviders].sort() }
}

const report = {}
let host
try {
  host = await boot()
  assert.deepEqual(await routes(host.url), { listed: ['ag-1'], routable: ['ag-1'] })
  const described = await rpc(host.url, 'settings/describe')
  const forms = Object.fromEntries(described.value.namespaces.map(n => [n.ns, n]))
  for (const gone of [
    'llm-deepseek',
    'llm-deepseek-account',
    'ui-settings-models',
    'web-search-deepseek',
    'web-deepseek-api'
  ])
    assert.equal(Object.hasOwn(forms, gone), false, gone)
  // The hand-written provider is visible in the person's own layer and loads nowhere.
  assert.deepEqual(Object.keys(forms['llm-pi-ai'].user.providers), ['relay'])
  assert.deepEqual(forms['llm-pi-ai'].value.providers, {})
  const write = await rpc(host.url, 'settings/mutate', {
    ns: 'llm-pi-ai',
    ops: [{ op: 'set', path: ['providers', 'openai'], value: { apiKeyEnv: 'OPENAI_API_KEY' } }],
    expectedRevision: forms['llm-pi-ai'].revision
  })
  assert.equal(write.ok, false)
  report.providerWrite = write.error.code
  // A stored personal DeepSeek key adds no route and makes no request.
  assert.equal(
    (await rpc(host.url, 'credentials/set', { ref: 'DEEPSEEK_API_KEY', value: 'sk-' + 'x'.repeat(32) })).ok,
    true
  )
  assert.deepEqual(await routes(host.url), { listed: ['ag-1'], routable: ['ag-1'] })
  const inventory = await rpc(host.url, 'pluginInventory/list')
  const entries = Array.isArray(inventory.value) ? inventory.value : inventory.value.entries
  const waiting = entries.filter(e => e.enabled && e.fiberPhase !== 'active').map(e => e.entryId)
  assert.deepEqual(waiting, [])
  // Remote browser sign-in is gone; the desktop session still opens the app.
  for (const endpoint of ['remoteConnection/status', 'remoteConnection/loginUrl', 'remoteConnection/create'])
    assert.equal((await rpc(host.url, endpoint)).ok, false, endpoint)
  const anonymous = await fetch(host.url)
  const page = await anonymous.text()
  assert.equal(anonymous.status, 401)
  assert.equal(page.includes('dsh-device-pairing'), false)
  const pairing = await fetch(new URL('pairing/request', host.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: randomUUID(), secret: randomBytes(32).toString('base64url') })
  })
  assert.notEqual(pairing.status, 200)
  const app = await fetch(host.url, { headers: { cookie: 'dsh-desktop-session=' + secret } })
  assert.equal(app.status, 200)
  report.anonymous = anonymous.status
  report.pairing = pairing.status
  await host.stop()
  // The stored key survives a restart and still adds no route.
  host = await boot()
  assert.deepEqual(await routes(host.url), { listed: ['ag-1'], routable: ['ag-1'] })
  await host.stop()
  host = undefined
  const attempts = existsSync(egress) ? (await readFile(egress, 'utf8')).split('\n').filter(Boolean) : []
  assert.deepEqual(attempts, [])
  report.egress = attempts.length
  console.log(JSON.stringify({ ok: true, ...report }))
} catch (error) {
  process.exitCode = 1
  console.error(
    String(error?.message ?? error)
      .replaceAll(secret, '[private]')
      .replaceAll(proof, '[private]')
  )
  console.error(
    log
      .replaceAll(secret, '[private]')
      .replaceAll(proof, '[private]')
      .replaceAll(work, '[temp]')
      .split('\n')
      .filter(l => l.trim())
      .slice(-20)
      .join('\n')
  )
} finally {
  await hosts.finish()
  if (dirname(work) === temp && basename(work).startsWith('agh-managed-'))
    await rm(work, { force: true, recursive: true, maxRetries: 5 })
}
