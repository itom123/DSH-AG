import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { tuneModels } from '../src/capabilities.ts'
import type { Model } from '../src/shared.ts'

const runtime = (name: string) => new URL('../runtime/' + name, import.meta.url)
const summary = new URL('../src/native/model-summary.mjs', import.meta.url).href
const { groupModels, unloadedProviders } = await import(summary)

test('a managed installation withdraws personal model routes, the stock Models page, remote sign-in and DeepSeek web providers, and renames DeepSeek speech only', async () => {
  const { managedRows } = await import(runtime('ag-ui/managed.mjs').href)
  assert.deepEqual(
    managedRows.map((row: { id: string; disabled?: boolean; config?: object }) => [
      row.id,
      row.disabled ?? row.config
    ]),
    [
      ['llm-deepseek', true],
      ['llm-deepseek-account', true],
      ['ui-settings-models', true],
      ['remote-connection', true],
      ['web-search-deepseek', true],
      ['web-deepseek-api', true],
      ['speech-to-text-deepseek', { providerId: 'ag-deepseek-asr' }],
      ['text-to-speech-deepseek', { providerId: 'ag-deepseek-tts' }]
    ]
  )
  for (const row of managedRows) {
    assert.deepEqual(Object.keys(row).sort(), 'config' in row ? ['config', 'id'] : ['disabled', 'id'])
    assert.ok(Object.isFrozen(row))
  }
  // AG's own routes, the credential store MCP servers use, desktop
  // authentication, local web fetch and the web tools must stay mounted.
  const ids = new Set(managedRows.map((row: { id: string }) => row.id))
  for (const kept of [
    'llm-pi-ai',
    'llm',
    'credentials',
    'deepseek-auth',
    'connection',
    'web',
    'web-fetch-http',
    'tool-web',
    'ui-settings-web-search',
    'mcp-manager'
  ])
    assert.equal(ids.has(kept), false, kept)
  // The overlay keeps token sign-in off and still restates the pi-ai row, so
  // a profile entry can neither hijack nor add a route beside AG's groups.
  const host = await readFile(runtime('host.mjs'), 'utf8')
  const overlay = host.slice(host.indexOf('function patch('), host.indexOf('async function launch('))
  assert.match(overlay, /\{ id: 'authentication-token', disabled: true \}/)
  assert.match(overlay, /\.\.\.managedRows,/)
  assert.match(overlay, /\{ id: 'llm-pi-ai', config: \{ providers: \{\} \} \}/)
  // The managed search entry is in place before AG registers any route.
  const launch = host.slice(host.indexOf('async function launch('))
  const entry = launch.indexOf('await ctx.plugin(managedWeb).await()')
  assert.ok(entry > 0 && entry < launch.indexOf('await ctx.plugin(orchestra('))
})

test('Models lists the limits and thinking levels the Host registers for each connected group', async () => {
  const { modelLimits } = await import(runtime('presets.mjs').href)
  const catalog: Model[] = [
    {
      id: 'ag-gpt',
      images: true,
      context: 400000,
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium'
    },
    { id: 'ag-claude', images: false, context: 200000, cap: 64000 },
    { id: 'ag-mini', images: false, context: 16384, efforts: ['off', 'high'], defaultEffort: 'off' },
    {
      id: 'ag-ref',
      images: false,
      context: 131072,
      contextSource: 'reference',
      effortSource: 'reference',
      efforts: ['high']
    },
    { id: 'ag-unsized', images: false },
    // Hidden by the shared model policy, like in the native picker.
    { id: 'codex-auto-review', images: false, context: 32768 },
    { id: 'gpt-6-sol-high', images: false, context: 400000 }
  ]
  // A personal context cap from the context card narrows the same row.
  const tuned = tuneModels(3, catalog, { '3/ag-gpt': { cap: 128000 } })
  const profile = {
    groups: [
      { groupId: 3, group: 'Studio', linked: true, paused: false },
      { groupId: 9, group: 'Night', linked: true, paused: true },
      { groupId: 11, group: 'Later', linked: false }
    ],
    catalogs: { 3: tuned, 9: [] },
    defaultGroup: 3,
    selected: 3,
    model: 'ag-claude',
    preferred: { 3: 'ag-mini' }
  }
  const [studio, night, later] = groupModels(profile)
  const rows: (Record<string, unknown> & { id: string; isDefault: boolean })[] = studio.models
  assert.deepEqual(
    rows.map(m => m.id),
    ['ag-gpt', 'ag-claude', 'ag-mini', 'ag-ref', 'ag-unsized']
  )
  for (const row of studio.models) {
    const registered = modelLimits(tuned.find(m => m.id === row.id))
    assert.equal(row.window, registered.contextWindow, row.id)
    assert.equal(row.output, registered.maxTokens, row.id)
    const source = tuned.find(m => m.id === row.id)!
    assert.deepEqual(
      row.efforts,
      Object.keys(registered.reasoningEfforts ?? {}),
      row.id + ' offers exactly the registered thinking levels'
    )
    assert.equal(row.defaultEffort, source.defaultEffort)
  }
  const byId = Object.fromEntries(rows.map(m => [m.id, m]))
  assert.equal(byId['ag-gpt'].window, 128000)
  assert.equal(byId['ag-gpt'].capped, true)
  assert.equal(byId['ag-gpt'].capacity, 400000)
  assert.equal(byId['ag-gpt'].images, true)
  assert.equal(byId['ag-claude'].window, 64000)
  assert.equal(byId['ag-claude'].capped, true)
  assert.equal(byId['ag-mini'].output, 4096)
  assert.equal(byId['ag-ref'].capacityReference, true)
  assert.equal(byId['ag-ref'].effortReference, true)
  assert.equal(byId['ag-unsized'].capacity, undefined)
  assert.equal(byId['ag-unsized'].window, 32768)
  assert.equal(byId['ag-unsized'].capped, false)
  // The new-session default follows the account's preferred model.
  assert.deepEqual(
    rows.filter(m => m.isDefault).map(m => m.id),
    ['ag-mini']
  )
  assert.equal(studio.isDefault, true)
  assert.deepEqual([night.loaded, night.paused, night.models.length, night.isDefault], [true, true, 0, false])
  assert.deepEqual([later.loaded, later.linked, later.models.length], [false, false, 0])
  assert.deepEqual(groupModels(undefined), [])
  assert.deepEqual(groupModels({ groups: [], catalogs: {} }), [])
})

test('provider entries written into the restated pi-ai row are named instead of silently dropped', () => {
  assert.deepEqual(
    unloadedProviders({
      value: { providers: {} },
      user: { providers: { relay: { api: 'openai-completions' }, 'ag-3': { models: [] }, openai: {} } }
    }),
    ['ag-3', 'openai', 'relay']
  )
  assert.deepEqual(
    unloadedProviders({ value: { providers: { relay: {} } }, user: { providers: { relay: {} } } }),
    []
  )
  for (const form of [undefined, {}, { user: {} }, { user: { providers: [] } }, { user: { providers: 'x' } }])
    assert.deepEqual(unloadedProviders(form), [])
})
