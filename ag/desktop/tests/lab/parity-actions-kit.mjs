// Shared, offline pieces of the stock-vs-AG parity probes. Both sides run the
// same pinned 0.3.0-rc.1 runtime, workspace seed, loopback model peer and
// browser actions. No real profile, key, account, paid call or remote peer.
//
// The AG side runs the packaged release output unless AG_PARITY_RUNTIME names
// an isolated staged runtime (tests/lab/parity-stage.mjs). Evidence goes to the
// default folders unless AG_PARITY_LAB / AG_PARITY_OUT name new ones. See
// parity-runtime.mjs for what each setting means and what is refused.
import { labEnvironment } from './owned-process.mjs'
import { hostScope } from './owned-process-host.mjs'
import { root } from './harness-page.mjs'
import { reply } from './studio-media.mjs'
import { availableWebPort, listenLocal } from '../../src/main/loopback.ts'
import { checkFresh, describeRuntime, resolveOptIn } from './parity-runtime.mjs'
import { policySource, requestIdOf } from './parity-verdicts.mjs'
import { randomBytes, createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

export const model = 'ag-claude'
export const hash = b => createHash('sha256').update(b).digest('hex')
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const base = join(root, '../output/AG-Desktop-' + pkg.version)
const released =
  process.platform === 'darwin'
    ? join(base, 'macOS/AG Desktop.app/Contents/Resources/runtime')
    : join(base, 'Windows/AG Desktop/resources/runtime')
export const official = join(root, '.tmp-runtime')

// The AG runtime under test. By default the packaged release output, exactly
// as before. AG_PARITY_RUNTIME opts in to a staged one, read-only. AG_PARITY_ROLE
// is "after" (default: must have been built from this checkout) or
// "before-control" (a deliberately older runtime, any age, labelled as such).
const optIn = process.env.AG_PARITY_RUNTIME || ''
if (process.env.AG_PARITY_ROLE && !optIn) throw Error('AG_PARITY_ROLE needs AG_PARITY_RUNTIME')
export const role = optIn ? process.env.AG_PARITY_ROLE || 'after' : 'release-output'
export const shipped = optIn ? resolveOptIn(optIn, role) : released

// A new folder, never one that already holds a finished evidence set.
function evidenceFolder(name, fallback) {
  const value = process.env[name]
  if (!value) return fallback
  if (!isAbsolute(value)) throw Error(name + ' must be an absolute path')
  const path = resolve(value)
  for (const done of ['SUMMARY.json', 'RESULT.md'])
    if (existsSync(join(path, done))) throw Error(name + ' already holds a finished evidence set: ' + done)
  return path
}
export const out = evidenceFolder('AG_PARITY_OUT', join(root, '.tmp-native', 'parity'))
export const lab = evidenceFolder('AG_PARITY_LAB', join(root, '..', '.tmp-ag-lab', 'parity-actions14'))
// Overwriting is the old default. An evidence folder chosen by name is never overwritten.
export const keepEvidence = !!process.env.AG_PARITY_LAB
await mkdir(out, { recursive: true })

const runtimePackage = async path =>
  JSON.parse(await readFile(join(path, 'node_modules/@deepseek-ai/dsh/package.json'), 'utf8'))
export const version = (await runtimePackage(official)).version
assert.equal((await runtimePackage(shipped)).version, version)
export const checked = {}
for (const name of [
  'dsh-base/cordis.patch.yml',
  'dsh-web-app/cordis.patch.yml',
  'dsh-agent/lib/index.js',
  'dsh-llm-pi-ai/lib/index.js',
  'dsh-tools/lib/index.js',
  // The retry policy resolver and its executor decide how a rate limit is
  // retried on both sides, so they must be the same files.
  'dsh-llm/lib/index.js',
  'dsh-llm-retry/lib/index.js'
]) {
  const read = dir => readFile(join(dir, 'node_modules/@deepseek-ai', name))
  const sha = hash(await read(official))
  assert.equal(hash(await read(shipped)), sha, name)
  checked[name] = sha
}

// Which runtime was launched, and whether it was built from this checkout. The
// "after" side is refused unless it was; the release output is only described.
const freshness = await checkFresh(shipped, { official }).catch(error => ({
  ok: null,
  problems: [
    'not checked: ' +
      String(error?.message ?? error)
        .split('\n')[0]
        .slice(0, 160)
  ],
  checks: {}
}))
if (role === 'after' && freshness.ok !== true)
  throw Error(
    'AG_PARITY_RUNTIME is not built from this checkout. Stage it again with tests/lab/parity-stage.mjs.\n  ' +
      freshness.problems.join('\n  ')
  )
const manifestFile = join(shipped, '..', 'stage-manifest.json')
export const identity = describeRuntime(shipped, {
  role,
  official,
  fresh: { ok: freshness.ok, problems: freshness.problems },
  stage: optIn && existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : null
})
// The receipts carry the aggregate; the per-file digests go in one file per folder.
const { files: identityFiles, ...identityBrief } = identity
export const runtimeBrief = identityBrief

export async function recordIdentity() {
  await mkdir(lab, { recursive: true })
  const file = join(lab, 'runtime-identity.json')
  if (keepEvidence && existsSync(file)) {
    const earlier = JSON.parse(await readFile(file, 'utf8'))
    const same =
      earlier.engineVersion === identity.engineVersion &&
      earlier.node?.sha256 === identity.node.sha256 &&
      earlier.browserSet?.aggregate === identity.browserSet.aggregate
    if (!same) throw Error('This evidence folder was produced with a different runtime')
    return
  }
  await writeFile(file, JSON.stringify({ schema: 1, ...identity }, null, 2) + '\n')
}

const hosts = hostScope()
export async function stock(config) {
  const { directory, workspace, connection, runtime } = config
  const credential = randomBytes(32).toString('base64url')
  const port = await availableWebPort()
  const env = {
    ...labEnvironment(directory),
    TEMP: join(runtime.scratch, 'host-temp'),
    TMP: join(runtime.scratch, 'host-temp'),
    TMPDIR: join(runtime.scratch, 'host-temp'),
    DSH_HOME: directory,
    DSH_AGENTS_HOME: join(directory, 'agents'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    AG_LAB_STUB: 'loopback-fixture',
    DSH_CLIENT_VERSION: version
  }
  await mkdir(env.TEMP, { recursive: true })
  const owner = hosts.spawn(
    () =>
      spawn(runtime.node, ['--expose-internals', join(import.meta.dirname, 'parity-host.mjs')], {
        cwd: workspace,
        windowsHide: true,
        env,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc']
      }),
    300000
  )
  try {
    const result = await owner.start(
      {
        type: 'init',
        directory,
        workspace,
        model,
        port,
        secret: credential,
        server: connection.origin
      },
      'ready',
      28000
    )
    assert.equal(result.version, version)
    return { origin: result.origin, credential, close: owner.stop }
  } catch (e) {
    await hosts.finish()
    throw e
  }
}

export async function seed(config, open) {
  const skill = join(config.workspace, '.agents', 'skills', 'parity-proof')
  await mkdir(skill, { recursive: true })
  await writeFile(
    join(skill, 'SKILL.md'),
    '---\nname: parity-proof\ndescription: Offline sample recognition skill\n---\nLocal marker PAIRED_SKILL_704. No network requests.\n'
  )
  await writeFile(join(config.workspace, 'AGENTS.md'), 'Respect workspace marker PAIRED_LOCAL_704.\n')
  return open({ ...config, environment: [] })
}

// Give each Host a private temp folder inside the disposable scratch. DSH's
// workspace-write fence also admits os.tmpdir(), and the scratch itself lives
// in the runner's temp folder, so without this a target outside the
// workspace but inside the scratch would be writable by design. The parent's
// variables are restored as soon as the Host has been spawned.
export async function isolated(config, open) {
  const temp = join(config.runtime.scratch, 'host-temp')
  await mkdir(temp, { recursive: true })
  await mkdir(join(config.runtime.scratch, 'outside'), { recursive: true })
  const keys = ['TEMP', 'TMP', 'TMPDIR']
  const prior = keys.map(k => process.env[k])
  try {
    for (const key of keys) process.env[key] = temp
    return await open(config)
  } finally {
    keys.forEach((k, i) => {
      if (prior[i] === undefined) delete process.env[k]
      else process.env[k] = prior[i]
    })
  }
}

export const markers = ['ParityWrite', 'ParityRate', 'ParityWarm', 'ParityLate', 'ParityDrop']
export const textOf = m => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content ?? ''))
export function inspectBody(body) {
  const tools = Array.isArray(body.tools) ? body.tools : []
  const names = tools.map(t => t.function.name).sort()
  const schema = Object.fromEntries(
    tools.map(t => [t.function.name, hash(JSON.stringify(t.function.parameters))])
  )
  const messages = Array.isArray(body.messages) ? body.messages : []
  let index = -1,
    marker = null
  messages.forEach((m, i) => {
    if (m.role !== 'user') return
    const found = markers.findLast(k => textOf(m).includes(k))
    if (found) {
      index = i
      marker = found
    }
  })
  const counts = Object.fromEntries(
    markers.map(k => [k, messages.filter(m => m.role === 'user' && textOf(m).includes(k)).length])
  )
  const occurrences = marker ? counts[marker] : 0
  const results =
    index < 0
      ? []
      : messages
          .slice(index + 1)
          .filter(m => m.role === 'tool')
          .map(m => ({ id: m.tool_call_id, text: textOf(m) }))
  const write = tools.find(t => t.function.name === 'write')?.function.parameters?.properties
  return {
    tools: names.length > 0,
    title: !names.length && /title/i.test(JSON.stringify(messages)),
    names,
    schema,
    marker,
    occurrences,
    counts,
    results,
    escalation: write?.sandbox_permissions?.enum ?? null,
    shape: {
      keys: Object.keys(body).sort(),
      stream: body.stream ?? null,
      streamOptions: body.stream_options ?? null,
      maxTokens: body.max_tokens ?? body.max_completion_tokens ?? null,
      toolChoice: body.tool_choice ?? null,
      parallelToolCalls: body.parallel_tool_calls ?? null,
      temperature: body.temperature ?? null,
      reasoning: body.reasoning_effort ?? null,
      roles: messages.map(m => String(m.role ?? '?')[0]).join('')
    }
  }
}

// The scripted model peer. Stock reaches it directly with the synthetic
// loopback key; AG reaches it through the main-process forwarder with the
// fixture device grant. Anything else is refused and recorded.
export async function peer(kind, device, decide) {
  const token = kind === 'stock' ? 'loopback-fixture' : device.access
  const started = performance.now()
  const records = [],
    problems = [],
    state = {}
  const server = createServer(async (req, res) => {
    const record = {
      seq: records.length + 1,
      atMs: Math.round(performance.now() - started),
      route: req.method + ' ' + String(req.url).split('?')[0]
    }
    records.push(record)
    if (
      req.method !== 'POST' ||
      req.url !== '/v1/chat/completions' ||
      req.headers.authorization !== 'Bearer ' + token
    ) {
      record.status = 403
      problems.push('unexpected request')
      return res.writeHead(403).end()
    }
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = JSON.parse(Buffer.concat(chunks).toString())
      assert.equal(body.model, model)
      const info = inspectBody(body)
      record.kind = info.tools ? 'turn' : info.title ? 'title' : 'aux'
      record.info = info
      const action = (info.tools ? decide(info, state) : null) ?? { text: 'Parity actions' }
      if (action.status) {
        record.status = action.status
        res.writeHead(action.status, { 'Content-Type': 'application/json' })
        return res.end(JSON.stringify(action.body ?? { error: { message: 'Injected', type: 'injected' } }))
      }
      record.status = 200
      if (action.call) record.call = { id: action.call.id, name: action.call.name }
      return reply(res, body, action.text ?? '', action.call)
    } catch (e) {
      record.status = 400
      problems.push(e.name)
      if (!res.headersSent) res.writeHead(400)
      res.end()
    }
  })
  const port = await listenLocal(server)
  return {
    origin: 'http://127.0.0.1:' + port,
    records,
    problems,
    state,
    turns: () => records.filter(r => r.kind === 'turn'),
    close: async () => {
      server.closeAllConnections()
      await new Promise(r => server.close(r))
    }
  }
}

export function routeCounts(records) {
  const routes = {}
  for (const r of records) {
    const row = (routes[r.route] ??= { total: 0, kinds: {}, statuses: {} })
    row.total++
    if (r.kind) row.kinds[r.kind] = (row.kinds[r.kind] ?? 0) + 1
    row.statuses[r.status ?? 'open'] = (row.statuses[r.status ?? 'open'] ?? 0) + 1
  }
  return routes
}

// Count the page's Host API calls by method and path. Unary Remote calls are
// HTTP POSTs to /api/<endpoint>; the event stream is the Mux WebSocket. Each
// session/prompt POST is also given a label for its request ID: id-1 for the
// first ID seen, id-2 for the next, and so on. Two POSTs with the same label
// carried the same ID. null means the body held no ID.
export function watchHost(tab, origin) {
  const rpc = {}
  const labels = new Map(),
    prompts = []
  let sockets = 0
  const label = id => {
    if (id === null) return null
    if (!labels.has(id)) labels.set(id, 'id-' + (labels.size + 1))
    return labels.get(id)
  }
  const onRequest = r => {
    const url = new URL(r.url())
    if (url.origin !== origin || !url.pathname.startsWith('/api/')) return
    const key = r.method() + ' ' + url.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}|[\w-]{32,}/gi, ':id')
    rpc[key] = (rpc[key] ?? 0) + 1
    if (r.method() === 'POST' && url.pathname === '/api/session/prompt')
      prompts.push(label(requestIdOf(r.postData())))
  }
  const onSocket = () => sockets++
  tab.on('request', onRequest)
  tab.on('websocket', onSocket)
  return {
    counts: () => ({ rpc: { ...rpc }, sockets }),
    count: endpoint => rpc['POST /api/' + endpoint] ?? 0,
    promptIds: () => [...prompts],
    stop: () => {
      tab.off('request', onRequest)
      tab.off('websocket', onSocket)
    }
  }
}

export const sleep = ms => new Promise(r => setTimeout(r, ms))
export async function until(f, timeout = 20000, label = 'condition') {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await f()) return true
    await sleep(120)
  }
  throw Error('Timed out waiting for ' + label)
}

// A state is settled when nothing is generating or being sent (unless idle is
// false, e.g. an open approval card) and the visible text has not changed for
// `quiet` ms. Screenshots stop CSS animations, so spinners are not compared.
const busy =
  'button[aria-label="停止生成"],button[aria-label="Stop generating"],button[aria-label="正在发送消息"],button[aria-label="Sending message"]'
export async function settle(tab, { idle = true, timeout = 20000, quiet = 600 } = {}) {
  const end = Date.now() + timeout
  let last = null,
    since = Date.now()
  while (Date.now() < end) {
    const now = await tab.evaluate(
      q => ({
        busy: !!document.querySelector(q) || document.body.innerText.includes('深度求索中'),
        text: document.body.innerText
      }),
      busy
    )
    if (now.text !== last || (idle && now.busy)) {
      last = now.text
      since = Date.now()
    } else if (Date.now() - since >= quiet) return true
    await tab.waitForTimeout(120)
  }
  return false
}

export function camera(tab, kind, probe, shots) {
  return async (step, options) => {
    const settled = await settle(tab, options)
    const name = kind + '-' + probe + '-' + step + '.png'
    const png = await tab.screenshot({ path: join(out, name), animations: 'disabled' })
    shots[name] = { sha256: hash(png), settled }
    return settled
  }
}

// Replace every private path form and secret with a placeholder, then refuse
// to publish if any of them survives. Windows paths compare case-insensitively.
const literal = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function scrubber(paths, secrets) {
  const rules = []
  for (const [path, label] of paths) {
    if (!path || path.length < 4) continue
    const forms = new Set([
      path,
      path.replaceAll('\\', '/'),
      path.replaceAll('/', '\\'),
      path.replaceAll('\\', '\\\\'),
      path.replaceAll('/', '\\\\'),
      path.replaceAll('\\', '\\\\\\\\')
    ])
    for (const form of forms) rules.push([form, label])
  }
  for (const secret of secrets) if (secret && secret.length >= 8) rules.push([secret, '<secret>'])
  rules.sort((a, b) => b[0].length - a[0].length)
  const flags = process.platform === 'win32' ? 'gi' : 'g'
  const compiled = rules.map(([form, label]) => [new RegExp(literal(form), flags), label])
  const text = s => compiled.reduce((t, [re, label]) => t.replace(re, () => label), s)
  const deep = v =>
    typeof v === 'string'
      ? text(v)
      : Array.isArray(v)
        ? v.map(deep)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), deep(x)]))
          : v
  const check = json => {
    for (const [re, label] of compiled) {
      re.lastIndex = 0
      if (re.test(json)) throw Error('A receipt still contains a value for ' + label)
    }
  }
  return { text, deep, check }
}

// ----------------------------------------------------------- configuration
// What each side is configured to do, read from the runtimes themselves. This
// is policy. It is kept apart from what a run observes: the verdict compares
// the two, and a policy that cannot be read is reported as unreadable, never
// assumed. Nothing below runs a model request.

// The pinned resolver, executed as shipped. Both sides resolve their retry
// policy through it, so omitted fields get the same defaults the Host applies.
async function officialResolver() {
  const require = createRequire(join(official, 'package.json'))
  const { resolveRetryPolicy } = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-llm')).href)
  if (typeof resolveRetryPolicy !== 'function') throw Error('The pinned dsh-llm has no resolveRetryPolicy')
  return resolveRetryPolicy
}

const guardCases = [
  ['429 with the forwarder default hint', { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 2000 }],
  ['429 without a hint', { code: 'RATE_LIMIT', status: 429 }],
  ['429 with a hint beyond the maximum', { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 20000 }],
  ['503 with a hint', { code: 'RATE_LIMIT', status: 503, providerRetryAfterMs: 2000 }],
  ['server error with a hint', { code: 'SERVER', status: 500, providerRetryAfterMs: 2000 }]
]

export async function configuredTimeouts() {
  const read = path => readFile(path, 'utf8').catch(() => '')
  const conversation = 'node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js'
  const count = (text, needle) => text.split(needle).length - 1
  const [stockClient, agClient, orchestra, piAi, forwarder] = await Promise.all([
    read(join(official, conversation)),
    read(join(shipped, conversation)),
    read(join(shipped, 'ag-ui/orchestra.mjs')),
    read(join(official, 'node_modules/@deepseek-ai/dsh-llm-pi-ai/src/config.ts')),
    read(join(root, 'src/main/native.ts'))
  ])
  const cap = 'AbortSignal.timeout(15000)'
  const admitOnce = agClient.match(/function admitOnce\([\s\S]{0,500}?\bms\s*=\s*(\d+)\s*\)/)
  const number = (text, re) => {
    const m = text.match(re)
    return m ? Number(m[1].replaceAll('_', '')) : null
  }

  // The forwarder's advised retry delay on a bare gateway 429, from its own code.
  const { retryHint } = await import('../../src/main/native.ts')
  const hint = typeof retryHint === 'function' ? retryHint : null
  const advised = hint ? Number(hint(429, 'rate', null)) * 1000 : NaN
  const hintMs = Number.isFinite(advised) ? advised : null
  const forwarderHints = hint
    ? {
        'rate 429, no Retry-After': hint(429, 'rate', null) ?? null,
        'rate 429, Retry-After 7': hint(429, 'rate', '7') ?? null,
        'rate 429, Retry-After as a date': hint(429, 'rate', 'Wed, 21 Oct 2026 07:28:00 GMT') ?? null,
        'quota 429': hint(429, 'quota', null) ?? null,
        'rate 503': hint(503, 'rate', null) ?? null
      }
    : null

  const resolvePolicy = await officialResolver()
  const stockPolicy = { resolved: resolvePolicy(undefined, 'parity: stock'), hintMs: null, admitted: null }
  stockPolicy.source = 'pinned default: the profile omits retryPolicy'

  const hasModule = existsSync(join(shipped, 'ag-ui/retry.mjs'))
  const from = policySource(orchestra, hasModule)
  const agPolicy = { resolved: null, hintMs, admitted: null, source: from.kind }
  let config = from.config
  let guard = null
  try {
    if (from.kind === 'module') {
      const module = await import(pathToFileURL(join(shipped, 'ag-ui/retry.mjs')).href)
      config = module.retryPolicy()
      guard = {
        table: guardCases.map(([name, failure]) => ({
          name,
          admitted: module.refusedBeforeAcceptance(failure)
        })),
        registeredAheadOfExecutor:
          /ctx\.on\(\s*'agent\/request-error',\s*retryGuard\([\s\S]*?\{\s*global:\s*true,\s*prepend:\s*true\s*\}/.test(
            orchestra
          )
      }
      if (hintMs !== null)
        agPolicy.admitted = module.refusedBeforeAcceptance({
          code: 'RATE_LIMIT',
          status: 429,
          providerRetryAfterMs: hintMs
        })
    }
    if (config) agPolicy.resolved = resolvePolicy(config, 'parity: ag')
    else agPolicy.problem = 'orchestra.mjs wires no retry policy this lab can read'
  } catch (error) {
    agPolicy.problem = String(error?.message ?? error)
      .split('\n')[0]
      .slice(0, 200)
  }
  agPolicy.guard = guard

  return {
    source:
      'read from the runtimes: the pinned resolveRetryPolicy, ag-ui/retry.mjs when present, the client modules and src/main/native.ts',
    // The receipt cap is a literal at each call site in the release build, and
    // the default of admitOnce's ms parameter once the resend is deduplicated.
    promptAdmissionCap: {
      stock: count(stockClient, cap) ? 15000 : null,
      ag: admitOnce ? Number(admitOnce[1]) : count(agClient, cap) ? 15000 : null,
      agLiteralCallSites: count(agClient, cap),
      agAdmitOnce: !!admitOnce,
      agResendReusesRequestId:
        agClient.includes('__agUnconfirmedPrompts') ||
        (agClient.includes('const requestId = plan.requestId ?? submission.requestId') &&
          agClient.includes('await session.prompt(content, mode, limit, requestId)'))
    },
    streamIdleTimeoutMs: {
      stock: number(piAi, /DEFAULT_STREAM_IDLE_TIMEOUT_MS\s*=\s*([\d_]+)/),
      ag: number(orchestra, /streamIdleTimeoutMs:\s*(\d+)/)
    },
    modelRetries: { stock: stockPolicy, ag: agPolicy },
    agForwarder: {
      upstreamIdleMs: number(forwarder, /setTimeout\(\(\) => peer\.abort\(\),\s*(\d+)\)/),
      headersTimeoutMs: number(forwarder, /headersTimeout:\s*(\d+)/),
      requestTimeoutMs: number(forwarder, /requestTimeout:\s*(\d+)/),
      retryAfterAdvice: forwarderHints
    }
  }
}
