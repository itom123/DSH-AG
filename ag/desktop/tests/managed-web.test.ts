import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const load = (specifier: string) => import(specifier)
const managed = await load('../runtime/ag-ui/managed.mjs')

test('the managed search entry is never ready, sends nothing and names no service', async () => {
  const { noSearch, NO_SEARCH } = managed
  assert.equal(noSearch.id, NO_SEARCH)
  assert.ok(Object.isFrozen(noSearch) && Object.isFrozen(noSearch.description))
  assert.equal(noSearch.available(), true)
  assert.deepEqual(managed.managedEnv, { DSH_WEB_SEARCH_PROVIDER: NO_SEARCH })
  for (const route of ['ag-1', 'deepseek-official', 'deepseek-account', undefined])
    assert.equal(await noSearch.ready(route), false, String(route))
  await assert.rejects(noSearch.search({ query: 'x' }), {
    name: 'WebError',
    code: 'WEB_PROVIDER_UNAVAILABLE'
  })
  assert.deepEqual(Object.keys(noSearch.description).sort(), ['en', 'zh'])
  for (const text of Object.values(noSearch.description) as string[]) {
    assert.match(text, /\/mcp/)
    assert.match(text, /web_fetch/)
    assert.doesNotMatch(text, /DeepSeek/i)
  }
  const prior = process.env.DSH_AG_UI_LANG
  try {
    process.env.DSH_AG_UI_LANG = 'en'
    assert.equal(noSearch.title, 'No web search')
    process.env.DSH_AG_UI_LANG = 'zh'
    assert.equal(noSearch.title, '不使用网页搜索')
  } finally {
    if (prior === undefined) delete process.env.DSH_AG_UI_LANG
    else process.env.DSH_AG_UI_LANG = prior
  }
})

// The pinned web seam, local fetch and web tools run in-process with the
// managed entry in place of the withdrawn DeepSeek providers. Only the prompt
// assembler and the agent list are stand-ins.
test('pinned DSH offers web_search on an AG route only for a chosen provider', async (t: TestContext) => {
  const { Context } = await load('@deepseek-ai/cordis')
  const { createVolatile, updateVolatile } = await load('@deepseek-ai/cosmokit')
  const fibers: { dispose(): unknown }[] = []
  const ctx = new Context()
  const plug = async (module: any, config: unknown = {}) => {
    const fiber = ctx.plugin(module.default ?? module, config)
    fibers.push(fiber)
    await fiber.await()
  }
  const agent = {
    id: 'session-1',
    model: { current: () => ({ provider: 'ag-1', model: 'ag-gpt' }) },
    session: { requestContext: () => ({ provider: 'ag-1' }) }
  }
  ctx.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
  ctx.provide('agents', { list: () => [agent], get: (key: string) => (key === agent.id ? agent : undefined) })
  const prior = process.env.DSH_WEB_SEARCH_PROVIDER
  t.after(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose()
    if (prior === undefined) delete process.env.DSH_WEB_SEARCH_PROVIDER
    else process.env.DSH_WEB_SEARCH_PROVIDER = prior
  })
  // As host.mjs does before the profile composes.
  Object.assign(process.env, managed.managedEnv)
  await plug(await load('@deepseek-ai/dsh-tools'))
  await plug(await load('@deepseek-ai/dsh-tool-registry-native'))
  await plug(await load('@deepseek-ai/dsh-web'), { fetchProvider: 'http' })
  await plug(await load('@deepseek-ai/dsh-web-fetch-http'))
  const c: any = await new Promise(done =>
    fibers.push(ctx.plugin({ name: 'probe', inject: ['tools', 'web'], apply: done }))
  )
  await plug(managed.managedWeb)
  await plug(await load('@deepseek-ai/dsh-tool-web'))
  const choose = (id: string | undefined) => updateVolatile(c.web.config.searchProvider, createVolatile(id))
  const offered = () => c.tools.get('web_search', agent) !== undefined
  const settle = async (want: boolean) => {
    for (let i = 0; i < 100 && offered() !== want; i++) await delay(20)
    assert.equal(offered(), want)
  }

  // Automatic: nothing to search with, and no tool that could only fail.
  const listed = c.web.listProviders()
  assert.deepEqual(listed.search, [
    { id: 'ag-no-search', title: '不使用网页搜索', description: managed.noSearch.description }
  ])
  assert.deepEqual(
    listed.fetch.map((p: { id: string }) => p.id),
    ['http']
  )
  for (const route of ['ag-1', 'deepseek-official', 'deepseek-account', undefined])
    assert.equal(await c.web.searchReady(route), false, String(route))
  await settle(false)
  assert.ok(c.tools.get('web_fetch', agent))
  assert.equal(await c.web.fetchReady('ag-1'), true)

  // A provider the person chose runs, and only then.
  const queries: string[] = []
  const lab = {
    id: 'lab-search',
    title: 'Lab',
    available: () => true,
    ready: async () => true,
    search: async (request: { query: string }) => {
      queries.push(request.query)
      return { sources: [{ url: 'https://lab.invalid/a', title: 'A' }], truncated: false }
    }
  }
  choose('lab-search')
  let unregister = c.web.registerSearchProvider(lab)
  await settle(true)
  const search = c.tools.get('web_search', agent)
  const result = await search.execute(
    { queries: ['alpha'] },
    {
      callId: 'call-1',
      rootCallId: 'call-1',
      name: 'web_search',
      arguments: { queries: ['alpha'] },
      agent,
      signal: AbortSignal.timeout(20000)
    }
  )
  assert.deepEqual(result.sources, [{ url: 'https://lab.invalid/a', title: 'A' }])
  assert.deepEqual(queries, ['alpha'])

  // Choosing the managed entry turns web search off again.
  choose('ag-no-search')
  unregister()
  await settle(false)

  // Automatic never picks a provider on its own, not even among several usable
  // ones: web search stays off and none is called.
  choose(undefined)
  unregister = c.web.registerSearchProvider(lab)
  const other = {
    ...lab,
    id: 'lab-other',
    search: async () => {
      queries.push('other')
      return { sources: [], truncated: false }
    }
  }
  const unregisterOther = c.web.registerSearchProvider(other)
  await settle(false)
  await assert.rejects(c.web.search({ query: 'beta', llmProvider: 'ag-1' }), {
    code: 'WEB_PROVIDER_UNAVAILABLE'
  })
  // An explicit choice among them runs that one only.
  choose('lab-other')
  await c.web.search({ query: 'beta', llmProvider: 'ag-1' })
  assert.deepEqual(queries, ['alpha', 'other'])
  unregisterOther()

  // A chosen provider that goes away fails visibly and is not replaced.
  choose('lab-search')
  unregister()
  await assert.rejects(c.web.search({ query: 'gamma', llmProvider: 'ag-1' }), {
    code: 'WEB_PROVIDER_CONFIGURED_MISSING'
  })

  // A DeepSeek choice saved before these rows were withdrawn sends nothing and
  // says why. Its stand-in is listed only while it is the saved choice.
  const ids = (kind: 'search' | 'fetch') => c.web.listProviders()[kind].map((p: { id: string }) => p.id)
  const saved = async (kind: 'search' | 'fetch', want: string[]) => {
    c.emit('settings/document-updated', 'web', 1)
    for (let i = 0; i < 100 && ids(kind).join() !== want.join(); i++) await delay(20)
    assert.deepEqual(ids(kind), want)
  }
  for (const stale of ['deepseek-official', 'deepseek-search-api']) {
    choose(stale)
    await saved('search', ['ag-no-search', stale])
    await assert.rejects(c.web.search({ query: 'gamma', llmProvider: 'ag-1' }), {
      code: 'WEB_PROVIDER_CONFIGURED_MISSING',
      message: /withdrawn from AG_> .*nothing was sent.*No web search/
    })
  }
  choose(undefined)
  await saved('search', ['ag-no-search'])
  const chooseFetch = (id: string) => updateVolatile(c.web.config.fetchProvider, createVolatile(id))
  chooseFetch('deepseek-fetch-api')
  await saved('fetch', ['http', 'deepseek-fetch-api'])
  await assert.rejects(c.web.fetch({ url: 'https://lab.invalid/page' }), {
    code: 'WEB_PROVIDER_CONFIGURED_MISSING',
    message: /DeepSeek Fetch API, was withdrawn.*Direct fetch/
  })
  // Local direct fetch is kept for an explicit choice.
  chooseFetch('http')
  await saved('fetch', ['http'])
  assert.equal(await c.web.fetchReady('ag-1'), true)
  assert.deepEqual(queries, ['alpha', 'other'])
})

// The legacy SDK worker composes the official sdk profile, whose dsh-base rows
// include the same DeepSeek web providers (tests/lab/worker-web.mjs). Its tool
// turns withdraw them as the host does and load this module as AG's entry.
test('legacy SDK tool turns withdraw the DeepSeek web providers and add the managed entry', async () => {
  const web = managed.managedRows.filter((row: { id: string }) => row.id.startsWith('web-'))
  assert.deepEqual(
    web.map((row: { id: string }) => row.id),
    ['web-search-deepseek', 'web-deepseek-api']
  )
  const worker = await readFile(new URL('../runtime/worker.mjs', import.meta.url), 'utf8')
  const tools = worker.slice(
    worker.indexOf('  if (tools)\n'),
    worker.indexOf('// Only rows the pinned dsh-sdk-minimal')
  )
  for (const { id } of web) assert.ok(tools.includes(`{ id: '${id}', disabled: true },`), id)
  assert.ok(
    tools.includes(
      "{ insert: [{ id: 'ag-managed-web', name: new URL('./ag-ui/managed.mjs', import.meta.url).href }] },"
    )
  )
  assert.ok(worker.includes('...(tools ? managedEnv : { DSH_SYSTEM_PROMPT: instructions })'))
  // The module is that plugin, so its entry and withdrawn-choice notes match the host's.
  assert.equal(managed.name, managed.managedWeb.name)
  assert.equal(managed.apply, managed.managedWeb.apply)
  assert.deepEqual(managed.inject, managed.managedWeb.inject)
  // Both rows exist in the pinned sdk profile, so neither disable is dead.
  const { PROFILE_TEMPLATES } = await load('@deepseek-ai/dsh-official-bundles')
  assert.ok(PROFILE_TEMPLATES.sdk.bundles.includes('@deepseek-ai/dsh-base'))
  const base = await readFile(
    new URL('../node_modules/@deepseek-ai/dsh-base/cordis.patch.yml', import.meta.url),
    'utf8'
  )
  const declared = new Set([...base.matchAll(/^ {4}- id: ([a-z0-9-]+)\r?$/gm)].map(m => m[1]))
  for (const { id } of web) assert.ok(declared.has(id), id)
})
