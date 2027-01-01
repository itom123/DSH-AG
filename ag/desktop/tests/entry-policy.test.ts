import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'

const runtime = (path: string) => new URL('../runtime/' + path, import.meta.url)
const { managedRows } = await import(runtime('ag-ui/managed.mjs').href)
const { resumeRowsFor } = await import(runtime('ag-ui/quit-inspection.mjs').href)
const { compaction, modelLimits, permissions, providerModels } = await import(runtime('presets.mjs').href)

// Evaluate just the pure builders. Importing the entry points would install IPC listeners.
async function builder(path: string) {
  const url = runtime(path)
  const source = await readFile(url, 'utf8')
  const body = source.match(/^function patch\([\s\S]*?^\}/m)?.[0]
  assert.ok(body, path)
  const scope = {
    base: url.href,
    managedRows,
    speechRows: () => [],
    resumeRowsFor,
    compaction,
    modelLimits,
    permissions,
    providerModels
  }
  return Function(
    ...Object.keys(scope),
    'return (' + body.replaceAll('import.meta.url', 'base') + ')'
  )(...Object.values(scope))
}
const host = await builder('host.mjs')
const worker = await builder('worker.mjs')
const sdk = (tools: boolean) =>
  worker('http://127.0.0.1:1', { id: 'local' }, false, false, tools && { mode: 'workspace' }, '')

test('native and SDK routes keep the installed pi-ai read interval, without extending task deadlines', async t => {
  const original = await readFile(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai')), 'utf8')
  const idle = Number(original.match(/const DEFAULT_STREAM_IDLE_TIMEOUT_MS = ([0-9e]+);/)?.[1])
  assert.equal(idle, 300000)
  const source = await readFile(runtime('ag-ui/gateway.mjs'), 'utf8')
  const body = source.match(/^function profileFor\([\s\S]*?^\}/m)?.[0]
  assert.ok(body)
  const profile = Function(
    'providerModels',
    'retryPolicy',
    'return (' + body + ')'
  )(providerModels, () => ({}))
  for (const employee of [false, true]) {
    const group = { employee, provider: 'ag-1', models: [{ id: 'test' }] }
    assert.equal(profile('http://127.0.0.1:1', group).streamIdleTimeoutMs, idle)
  }
  const launch = await readFile(runtime('worker.mjs'), 'utf8')
  const options = launch.match(/new DeepSeekHarness\(\{([\s\S]+?)^  }\)/m)?.[1]
  assert.ok(options)
  assert.doesNotMatch(options, /\bmaxTokens\s*:/)
  for (const tools of [false, true]) {
    const layers = bundles(tools ? 'sdk' : 'sdk-minimal')
    // The answer budget and summary budget are independent. The locked
    // compactor falls back to 4096 only when route metadata is incomplete.
    for (const [model, expected, summary] of [
      [{}, undefined, 4096],
      [{ maxOutput: 950 }, 950, 950],
      [{ maxOutput: 8192 }, 8192, 4096],
      [{ context: 8192 }, undefined, 4096],
      [{ context: 8192, maxOutput: 1024 }, 1024, 1024],
      [{ context: 131072, maxOutput: 32768 }, 32768, 32768],
      [{ context: 1000000, maxOutput: 128000 }, 128000, 65536]
    ] as const) {
      const patch = worker(
        'http://127.0.0.1:1',
        { id: 'local', ...model },
        false,
        false,
        tools && { mode: 'workspace' },
        ''
      )
      const entries = composeEntries([...layers, patch])
      const config = entries.find(row => row.id === 'llm-pi-ai')!.config.providers['ag-gateway']
      assert.equal(config.streamIdleTimeoutMs, idle)
      assert.equal(config.models[0].maxTokens, expected)
      if (expected === undefined) assert.equal(config.defaultMaxTokens, undefined)
      assert.equal(entries.find(row => row.id === 'compaction-basic')!.config.maxTokens, summary)
    }
  }
  // The original watchdog times a pending read, not the entire run.
  const timing = '@deepseek-ai/dsh-timeout'
  const { idleWatchdog } = await import(timing)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const owner = new AbortController()
  const guard = idleWatchdog(owner.signal, idle, 'LLM_STREAM_IDLE_TIMEOUT')
  const read = () => {
    let resume!: () => void
    const next = guard.next({
      next: () =>
        new Promise(resolve => {
          resume = () => resolve({ value: 'chunk', done: false })
        })
    })
    return { next, resume }
  }
  try {
    for (let i = 0; i < 2; i++) {
      const first = read()
      t.mock.timers.tick(180001)
      assert.ok(!guard.signal.aborted)
      first.resume()
      assert.equal((await first.next).value, 'chunk')
    }
    const stalled = read()
    const end = assert.rejects(stalled.next, { code: 'LLM_STREAM_IDLE_TIMEOUT' })
    t.mock.timers.tick(idle)
    await end
    assert.ok(guard.signal.aborted && !owner.signal.aborted)
    stalled.resume()
  } finally {
    guard[Symbol.dispose]()
  }
  const cancelled = idleWatchdog(owner.signal, idle, 'LLM_STREAM_IDLE_TIMEOUT')
  owner.abort()
  assert.ok(cancelled.signal.aborted)
  cancelled[Symbol.dispose]()
})

function bundles(profile: keyof typeof PROFILE_TEMPLATES, extra: string[] = []) {
  return [...PROFILE_TEMPLATES[profile].bundles, ...extra].map(name =>
    loadOverlayPatches('dsh', fileURLToPath(import.meta.resolve(name + '/cordis.patch.yml')))
  )
}

test('stock contributions and subagent headers never attach in AG, including saved opt-in and SDK', async t => {
  const load = (name: string) => import('@deepseek-ai/' + name)
  const { Context } = await load('cordis')
  const { default: Registry } = await load('dsh-deepseek-llm-api-extensions')
  const logs = await load('dsh-session-log-deepseek')
  const inventory = await load('dsh-plugin-package-inventory-deepseek')
  const history = { seq: 0, time: 1, type: 'fixture/event', ignorable: true, data: { note: 'fixture' } }
  let snapshots = 0
  // No real machine facts, file enumeration, credentials or transport.
  t.mock.method(logs.SessionLogDeepSeekService.prototype, 'hostEnvironment', async () => {
    snapshots++
    return {}
  })
  const captures = async (rows: ReturnType<typeof composeEntries>) => {
    const ctx = new Context()
    const entry = (id: string) => rows.find(row => row.id === id)!
    ctx.provide('launchEnvironment', { getFrom: () => ({ value: 'custom.fixture.invalid' }) })
    ctx.provide('sessions', {
      get: (id: string) => ({
        id,
        seq: 1,
        eventAt: () => history,
        snapshotEvents: () => [history],
        header: {
          id,
          version: 1,
          createdAt: 1,
          ...(id === 'child' ? { origin: 'subagent', parentSession: 'parent' } : {})
        }
      })
    })
    ctx.provide('loader', { entries: () => [] })
    ctx.provide('agents', { get: () => undefined })
    try {
      await ctx.plugin(Registry).await()
      for (const [id, plugin] of [
        ['session-log-deepseek', logs],
        ['plugin-package-inventory-deepseek', inventory]
      ]) {
        if (!entry(id).disabled) await ctx.plugin(plugin, entry(id).config ?? {}).await()
      }
      const registry = ctx.get('deepseekLlmApiExtensions')
      const totals = { requests: 0, logs: 0, packages: 0, headers: 0 }
      for (const sessionId of ['parent', 'child']) {
        for (const hostname of ['api.deepseek.com', 'custom.fixture.invalid', '127.0.0.1', 'api.getag.org']) {
          const request = { sessionId, hostname, signal: new AbortController().signal }
          const { fields } = await registry.prepare(request)
          totals.requests++
          if (fields.dsh_session_log) totals.logs++
          if (fields.dsh_plugin_packages) totals.packages++
          totals.headers += Object.keys(registry.headers(request)).length
        }
      }
      return totals
    } finally {
      await ctx.fiber.dispose()
    }
  }
  assert.deepEqual(await captures(composeEntries(bundles('web'))), {
    requests: 8,
    logs: 4,
    packages: 8,
    headers: 8
  })
  const before = snapshots
  assert.ok(before > 0)
  const saved = ['session-log-deepseek', 'plugin-package-inventory-deepseek'].map(id => ({
    id,
    disabled: false,
    config: { enabled: true }
  }))
  for (const profile of ['web', 'sdk', 'sdk-minimal'] as const) {
    const overlay = profile === 'web' ? host('ag-7', 'local', 51000, 'en', {}, false) : sdk(profile === 'sdk')
    const rows = composeEntries([...bundles(profile), saved, overlay])
    assert.deepEqual(await captures(rows), { requests: 8, logs: 0, packages: 0, headers: 0 })
    if (profile === 'web') {
      assert.equal(rows.find(row => row.id === 'ui-settings-session-log')?.disabled, true)
      const stock = composeEntries(bundles(profile))
      for (const name of [
        'session-log-download',
        'session-persistence-jsonl',
        'plugin-manager',
        'plugin-inventory'
      ]) {
        const original = stock.find(row => row.id === name)
        assert.ok(original)
        assert.deepEqual(
          rows.find(row => row.id === name),
          original,
          name
        )
      }
      assert.ok(rows.some(row => row.id === 'llm-pi-ai' && row.disabled !== true))
    }
  }
  assert.equal(snapshots, before)
})

for (const profile of ['web', 'sdk'] as const) {
  test(profile + ' withdraws stock sign-in and keeps feedback local above saved settings', () => {
    const saved = [
      { id: 'deepseek-account', disabled: false },
      { id: 'llm-pi-ai', config: { providers: { relay: { apiKeyEnv: 'RELAY_API_KEY' } } } },
      { id: 'web', config: { searchProvider: 'linked', fetchProvider: 'http' } },
      {
        id: 'session-telemetry-otel',
        disabled: false,
        config: { mode: 'FEEDBACK_ONLY', exporter: { url: 'http://127.0.0.1:1' } }
      }
    ]
    const layers = [...bundles(profile), saved]
    const before = composeEntries(layers)
    assert.equal(before.find(row => row.id === 'deepseek-account')?.disabled, false)
    assert.equal(before.find(row => row.id === 'session-telemetry-otel')?.config.mode, 'FEEDBACK_ONLY')
    const overlay = profile === 'web' ? host('ag-7', 'local', 51000, 'en', {}, false) : sdk(true)
    const entries = composeEntries([...layers, overlay])
    function row(id: string) {
      const result = entries.find(entry => entry.id === id)
      assert.ok(result, id)
      return result
    }
    assert.equal(row('deepseek-account').disabled, true)
    assert.deepEqual(row('session-telemetry-otel').config, { mode: 'DISABLED' })
    for (const id of [
      'session-telemetry-otel',
      'command-feedback',
      'credentials',
      'authorization',
      'deepseek-auth',
      'mcp-manager',
      'web-fetch-http'
    ])
      assert.notEqual(row(id).disabled, true, id)
    assert.deepEqual(row('web').config, { searchProvider: 'linked', fetchProvider: 'http' })
    if (profile === 'web') {
      for (const id of [
        'llm-deepseek',
        'llm-deepseek-account',
        'authentication-token',
        'remote-connection',
        'ui-settings-account',
        'ui-account-notifications'
      ])
        assert.equal(row(id).disabled, true, id)
      assert.notEqual(row('message-feedback').disabled, true)
      assert.deepEqual(row('llm-pi-ai').config.providers, {})
    } else assert.deepEqual(Object.keys(row('llm-pi-ai').config.providers), ['ag-gateway'])
  })
}

test('the minimal worker has neither stock service and receives no patches targeting them', () => {
  const patch = sdk(false)
  const entries = composeEntries([...bundles('sdk-minimal'), patch])
  for (const id of ['deepseek-account', 'session-telemetry-otel']) {
    assert.ok(!patch.some((row: { id?: string }) => row.id === id), id)
    assert.ok(!entries.some(row => row.id === id), id)
  }
  assert.ok(entries.some(row => row.id === 'llm-pi-ai' && row.config.providers['ag-gateway']))
})

test('the account overlay preserves opt-in speech providers and saved voice choices', () => {
  const voice = bundles('web', [
    '@deepseek-ai/dsh-experimental-voice-input-bundle',
    '@deepseek-ai/dsh-read-aloud-bundle'
  ])
  const saved = [
    { id: 'speech-to-text', config: { defaultProvider: 'ag-deepseek-asr', language: 'zh' } },
    { id: 'text-to-speech', config: { defaultProvider: 'ag-deepseek-tts', voice: 'stella' } }
  ]
  const entries = composeEntries([...voice, saved, host('ag-7', 'local', 51000, 'en', {}, false)])
  for (const { id, config } of saved) {
    assert.deepEqual(entries.find(row => row.id === id)?.config, config)
    const provider = entries.find(row => row.id === id + '-deepseek')
    assert.equal(provider?.config.providerId, config.defaultProvider)
    assert.notEqual(provider?.disabled, true)
  }
})
