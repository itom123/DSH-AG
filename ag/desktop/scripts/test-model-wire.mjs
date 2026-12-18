// Exercise the shipped Harness adapter one level below the composer. Only a
// loopback peer, disposable input and an ephemeral in-process credential exist.
// This checks the AG request boundary, not a vendor's implementation or bill.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs'
import { once } from 'node:events'
import { output, sha, packageInfo } from './runtime.mjs'
import { capabilities, contextBudget } from '../src/capabilities.ts'
import index from '../src/model-index.json' with { type: 'json' }
const mac = process.platform === 'darwin'
assert.ok(mac ? process.arch === 'arm64' : process.platform === 'win32' && process.arch === 'x64')
const runtime = join(
  output,
  mac ? 'macOS/AG Desktop.app/Contents/Resources/runtime' : 'Windows/AG Desktop/resources/runtime'
)
assert.equal(realpathSync(runtime), runtime)
const plugin = join(runtime, 'node_modules/@deepseek-ai')
const moduleFrom = path => import(pathToFileURL(path).href)
const { Context } = await moduleFrom(join(plugin, 'cordis/lib/index.js'))
const { default: llm } = await moduleFrom(join(plugin, 'dsh-llm/lib/index.js'))
const adapter = join(plugin, 'dsh-llm-pi-ai/lib/index.js')
const sdk = await moduleFrom(adapter)
const { modelLimits } = await moduleFrom(join(runtime, 'presets.mjs'))
const declared = {
  'jev-alias': { context_window: 96000, supported_reasoning_levels: [{ effort: 'high' }, 'medium'] },
  'custom-no-effort': { context_window: 16000, supports_reasoning: false },
  'local-unknown': {},
  'custom-explicit-off': {
    supported_reasoning_efforts: ['none', 'low', 'high'],
    default_reasoning_effort: 'none'
  }
}
const profiles = [...Object.keys(index), ...Object.keys(declared)].map(id => ({
  id,
  ...capabilities(id, declared[id] ?? {})
}))
const calls = []
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/ag-1/v1/chat/completions') {
    res.writeHead(400).end()
    return
  }
  const chunks = []
  for await (const piece of req) chunks.push(piece)
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  calls.push({
    id: body.model,
    level: body.reasoning_effort ?? null,
    cap: body.max_tokens ?? body.max_completion_tokens ?? null
  })
  const part = (delta, end = null) =>
    'data: ' +
    JSON.stringify({
      id: 'offline',
      model: body.model,
      object: 'chat.completion.chunk',
      created: 100000,
      choices: [{ index: 0, finish_reason: end, delta }]
    }) +
    '\n\n'
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(part({ role: 'assistant', content: 'Verified' }) + part({}, 'stop') + 'data: [DONE]\n\n')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const endpoint = 'http://127.0.0.1:' + server.address().port + '/ag-1/v1'
const request = globalThis.fetch
globalThis.fetch = (input, ...rest) => {
  assert.equal(new URL(input.url ?? input).href, endpoint + '/chat/completions')
  return request(input, ...rest)
}
const ctx = new Context()
const proof = []
const provider = 'ag-1'
const envName = 'AG_SYNTHETIC_REQUEST_PROOF'
assert.ok(!process.env[envName])
process.env[envName] = randomBytes(32).toString('hex')
try {
  await ctx.plugin(llm)
  await ctx.plugin(sdk, {
    providers: {
      [provider]: {
        apiKeyEnv: envName,
        api: 'openai-completions',
        baseURL: endpoint,
        retryPolicy: { mode: 'normal', maxRetries: 0 },
        models: profiles.map(model => ({
          id: model.id,
          name: model.id,
          input: ['text'],
          ...modelLimits(model)
        }))
      }
    }
  })
  for (const m of profiles) {
    const levels = [undefined, ...(m.efforts ?? [])]
    const budget = contextBudget(m)
    for (const level of levels) {
      const before = calls.length
      let result = ''
      for await (const chunk of ctx.llm.stream({
        provider,
        model: m.id,
        messages: [],
        maxTokens: budget.output,
        ...(level ? { reasoningEffort: level } : {}),
        signal: AbortSignal.timeout(12000)
      })) {
        if (chunk.type === 'finish') result = chunk.reason.kind
      }
      const expected = level === 'off' || (!level && m.defaultEffort === 'off') ? 'none' : (level ?? null)
      assert.equal(calls.length, before + 1, m.id + ' / ' + level + ' / ' + result)
      const sent = calls[before]
      assert.equal(result, 'stop', m.id + ' / ' + level)
      assert.equal(sent.id, m.id)
      assert.equal(sent.level, expected, m.id + ' / ' + level)
      assert.equal(sent.cap, budget.output, m.id)
    }
    proof.push({
      id: m.id,
      source: Object.hasOwn(declared, m.id) ? 'fixture' : 'index',
      ...budget,
      levels: m.efforts ?? [],
      requests: levels.length
    })
  }
  const report = {
    version: packageInfo.version,
    platform: process.platform,
    scriptSHA256: sha(readFileSync(new URL(import.meta.url))),
    pluginSHA256: sha(readFileSync(join(runtime, 'ag-ui/client.js'))),
    adapterSHA256: sha(readFileSync(adapter)),
    presetsSHA256: sha(readFileSync(join(runtime, 'presets.mjs'))),
    endpoints: 'loopback',
    liveAccount: false,
    paidRequests: 0,
    received: calls.length,
    indexed: Object.keys(index).length,
    custom: Object.keys(declared).length,
    proof
  }
  const folder = join(output, 'evidence', mac ? 'mac' : '')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'model-wire.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(
    'Verified AG request parameters',
    report.indexed,
    'indexed models +',
    report.custom,
    'synthetic routes,',
    calls.length,
    'local requests'
  )
} finally {
  delete process.env[envName]
  globalThis.fetch = request
  server.closeAllConnections()
  server.close()
  await ctx.dispose?.()
}
