// Run the packaged DSH adapter through an unmodified, pinned AG gateway on
// loopback. No remote account or model. The two local HTTP peers record only
// routing metadata; the independent site ledger must reconcile before success.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { withStack } from './stack.mjs'
import { connect } from './flow.mjs'
import { request, revoke } from '../../src/main/client.ts'
import { output, sha, packageInfo } from '../../scripts/runtime.mjs'
import index from '../../src/model-index.json' with { type: 'json' }
import { contextBudget } from '../../src/capabilities.ts'
assert.equal(process.platform, 'win32')
const lab = resolve(import.meta.dirname, '../../../.tmp-ag-lab')
const runtime = join(output, 'Windows/AG Desktop/resources/runtime')
const folder = resolve(
  output,
  '../AG-Desktop-site-check/group-language/desktop-' + packageInfo.version.replaceAll('.', '')
)
const source = JSON.parse(readFileSync(join(folder, 'source-check.json'), 'utf8'))
assert.equal(realpathSync(runtime), runtime)
assert.equal(realpathSync(folder), folder)
assert.equal(source.commit, '51422b15382e3c765141049abe0dab567e7a5b10')
assert.equal(source.serverWindowsDigest, sha(readFileSync(join(lab, 'co06/ag-server.exe'))))
const plugin = join(runtime, 'node_modules/@deepseek-ai')
const moduleFrom = path => import(pathToFileURL(path).href)
const { Context } = await moduleFrom(join(plugin, 'cordis/lib/index.js'))
const { default: llm } = await moduleFrom(join(plugin, 'dsh-llm/lib/index.js'))
const adapter = join(plugin, 'dsh-llm-pi-ai/lib/index.js')
const sdk = await moduleFrom(adapter)
const { modelLimits } = await moduleFrom(join(runtime, 'presets.mjs'))
const envName = 'AG_DISPOSABLE_GATEWAY_PROBE'
assert.ok(!process.env[envName])
const tested = []
const report = {
  version: packageInfo.version,
  source: source.commit,
  serverSHA256: source.serverWindowsDigest,
  adapterSHA256: sha(readFileSync(adapter)),
  seedSHA256: sha(readFileSync(join(lab, 'co06/seed-efforts.exe'))),
  scriptSHA256: sha(readFileSync(new URL(import.meta.url))),
  remoteRequests: 0,
  mode: 'isolated',
  runs: tested
}
const original = globalThis.fetch
const probes = []
globalThis.fetch = async (input, options) => {
  const u = new URL(input.url ?? input)
  assert.equal(u.protocol, 'http:')
  assert.equal(u.hostname, '127.0.0.1')
  if (u.pathname !== '/v1/chat/completions') return original(input, options)
  const params = JSON.parse(options?.body ?? (await input.clone().text()))
  const response = await original(input, { ...options, redirect: 'error' })
  probes.push({ id: params.model, requested: params.reasoning_effort ?? null, status: response.status })
  return response
}
const ids = [...Object.keys(index), 'jev-alias']
const allowed = {
  openai: ids.filter(id => !id.startsWith('claude-')),
  anthropic: ids.filter(id => id.startsWith('claude-'))
}
const limited = ['gpt-6.3-astra', 'claude-haiku-5-5']
// These defaults belong to the pinned Chat → Responses → Messages bridge.
// The Desktop must omit effort when no explicit preference was selected.
function gatewayDefault(id) {
  if (['claude-haiku-5-5', 'claude-opus-5-5'].includes(id)) return 'medium'
  if (['claude-sonnet-5-5', 'claude-fable-5-2', 'claude-mythos-5-2'].includes(id)) return 'high'
  return null
}
async function ledger(host, c, rows, before) {
  let usage, entries
  for (let i = 0; i < 24; i++) {
    usage = await c.usage()
    if (usage.requests !== rows.length) {
      await delay(400)
      continue
    }
    entries = []
    for (let page = 1; page <= 100; page++) {
      const batch = (
        await host.call(
          '/usage?api_key_id=' + c.session.account.keyId + '&page_size=100&page=' + page,
          undefined,
          host.userToken
        )
      ).items
      entries.push(...batch)
      if (!batch.length || entries.length >= rows.length) break
    }
    if (entries.length === rows.length && usage.requests === rows.length) break
    await delay(400)
  }
  assert.equal(usage.requests, rows.length)
  assert.deepEqual(
    entries.map(r => [r.model, r.input_tokens, r.output_tokens]).sort(),
    rows.map(r => [r.model, r.input, r.output]).sort()
  )
  const tokens = entries.reduce(
    (n, r) =>
      n + r.input_tokens + r.output_tokens + (r.cache_read_tokens ?? 0) + (r.cache_creation_tokens ?? 0),
    0
  )
  const cost = entries.reduce((n, r) => n + r.actual_cost, 0)
  assert.ok(tokens > 0 && cost > 0)
  assert.equal(tokens, usage.tokens)
  assert.ok(Math.abs(usage.cost - cost) < 1e-8 && Math.abs(before - usage.remaining - cost) < 1e-8)
  return { matched: true, requests: rows.length, tokens }
}
async function exercise(host, effortCase) {
  assert.equal(host.userMail, 'workflow@example.test')
  assert.match(host.site, /^http:\/\/127\.0\.0\.1:\d{4,5}$/)
  const policy = effortCase === 'policy'
  for (const platform of ['openai', 'anthropic', 'composite']) {
    const group = host.groups.find(g => g.platform === platform)
    assert.ok(group?.is_exclusive)
    const c = await connect({ ...host, group })
    const ctx = new Context()
    const run = { effortCase, platform, checks: [] }
    const start = host.peers.requests.length
    try {
      const models = await c.models()
      const expected = (
        platform === 'composite' ? [...allowed.openai, ...allowed.anthropic] : [...allowed[platform]]
      ).filter(id => !policy || limited.includes(id))
      console.log('Catalog', platform, models.length)
      assert.deepEqual(models.map(m => m.id).sort(), expected.sort())
      const before = await c.usage()
      assert.equal(before.requests, 0)
      const provider = 'ag-' + group.id
      process.env[envName] = c.session.access
      await ctx.plugin(llm)
      await ctx.plugin(sdk, {
        providers: {
          [provider]: {
            apiKeyEnv: envName,
            api: 'openai-completions',
            baseURL: host.site + '/v1',
            retryPolicy: { mode: 'normal', maxRetries: 0 },
            models: models.map(m => ({ id: m.id, name: m.id, input: ['text'], ...modelLimits(m) }))
          }
        }
      })
      for (const m of models) {
        if (m.id === 'jev-alias') assert.equal(m.efforts, undefined)
        else assert.deepEqual(m.efforts ?? [], index[m.id].slice(1))
        const levels = policy ? ['low', 'medium', 'high', 'max'] : [undefined, ...(m.efforts ?? [])]
        for (const level of levels) {
          const old = host.peers.requests.length
          const sent = probes.length
          let finish = 'unknown'
          try {
            for await (const chunk of ctx.llm.stream({
              provider,
              model: m.id,
              messages: [{ role: 'user', content: [{ type: 'text', text: 'Count once. Test ' + sent }] }],
              maxTokens: contextBudget(m).output,
              ...(level ? { reasoningEffort: level } : {}),
              signal: AbortSignal.timeout(16000)
            })) {
              if (chunk.type === 'finish') finish = chunk.reason.kind
            }
          } catch {
            finish = 'error'
          }
          const actual = host.peers.requests[old]
          const wire = probes[sent]
          console.log(
            'Trace',
            effortCase,
            platform,
            m.id,
            level ?? 'unset',
            wire?.status,
            finish,
            actual?.effort,
            actual?.thinking,
            actual?.budget,
            actual?.maxTokens
          )
          assert.equal(probes.length, sent + 1)
          assert.equal(wire.id, m.id)
          assert.equal(wire.requested, level ?? null)
          const over = policy && (level === 'high' || level === 'max')
          const denied = over && platform === 'composite'
          if (denied) {
            assert.equal(wire.status, 403)
            assert.notEqual(finish, 'stop')
            assert.equal(host.peers.requests.length, old)
          } else {
            assert.equal(wire.status, 200)
            assert.equal(finish, 'stop')
            assert.equal(host.peers.requests.length, old + 1)
            assert.equal(actual.provider, m.id.startsWith('claude-') ? 'anthropic' : 'openai')
            assert.equal(actual.model, m.id)
          }
          run.checks.push({
            ...wire,
            target: actual?.provider ?? null,
            upstream: actual?.effort ?? null,
            thinking: actual?.thinking ?? null,
            budget: actual?.budget ?? null,
            output: actual?.maxTokens ?? null,
            expected: denied ? null : over ? 'medium' : (level ?? gatewayDefault(m.id)),
            denied
          })
        }
      }
      run.ledger = await ledger(host, c, host.peers.requests.slice(start), before.remaining)
    } finally {
      delete process.env[envName]
      await ctx.dispose?.()
      await c.stop()
      await revoke(host.site, c.session.refresh)
      await assert.rejects(
        request(host.site, '/v1/models', new AbortController().signal, undefined, c.session.access),
        err => err.code === 'expired'
      )
      run.revoked = true
    }
    tested.push(run)
    assert.equal(host.peers.errors.length, 0)
  }
}
try {
  for (const effortCase of ['normal', 'policy'])
    await withStack(lab, host => exercise(host, effortCase), {
      effortCase,
      effortModels: effortCase === 'normal' ? ids : limited,
      workflow: true,
      withoutModel: true,
      releaseGroups: true,
      scripted: true
    })
  const all = tested.flatMap(r => r.checks)
  const different = all.filter(r => r.expected !== r.upstream)
  console.log(
    'Gateway observations',
    all.length,
    'denied',
    all.filter(x => x.denied).length,
    'different',
    different.length
  )
  for (const r of different.slice(0, 12)) console.log('Difference', r.id, r.expected, r.upstream)
  assert.equal(different.length, 0)
  assert.equal(tested.length, 6)
  assert.equal(all.length, Object.values(index).reduce((n, m) => n + m.length, 0) * 2 + 2 + 16)
  assert.equal(all.filter(x => x.denied).length, 4)
  const dest = join(folder, 'transport')
  mkdirSync(dest, { recursive: true })
  assert.equal(realpathSync(dest), dest)
  writeFileSync(join(dest, 'gateway-effort.json'), JSON.stringify(report, null, 2) + '\n')
} catch (e) {
  const trace = Array.from(
    String(e.stack).matchAll(/(?:stack|flow|protocol-peers|gateway-effort|client|pair)\.(?:mjs|ts):\d+/g),
    m => m[0]
  )
  console.error(
    'Gateway effort check failed',
    trace.slice(0, 4),
    e.name,
    e.code === 'ERR_ASSERTION' ? 'assertion' : 'operation'
  )
  process.exitCode = 1
} finally {
  delete process.env[envName]
  globalThis.fetch = original
}
