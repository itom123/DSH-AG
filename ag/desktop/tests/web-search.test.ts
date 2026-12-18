import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { scratch, site } from './fixture.ts'

const root = resolve(import.meta.dirname, '..')
const load = (specifier: string) => import(specifier)
const linked = await load('../runtime/ag-ui/web-search.mjs')
const id = 'ag-mcp:mcp__brave__brave_web_search'
const schema = (properties: Record<string, unknown>, required = ['query']) => ({
  type: 'object',
  properties: { query: { type: 'string' }, ...properties },
  required
})
type Execute = (args: any, exec: any) => Promise<unknown>
const tool = (
  name: string,
  parameters: unknown = schema({}),
  execute: Execute = async () => ({ content: [] })
) => ({
  name,
  parameters,
  execute
})
const text = (value: string) => ({ content: [{ type: 'text', text: value }] })
const withheld = "The connector's own message is withheld; check the server in /mcp."

test('only an MCP manager tool shaped like a query-only search qualifies', () => {
  const servers = new Set(['brave', 'brave_x'])
  const shape = linked.searchTool(
    tool('mcp__brave__brave_web_search', schema({ count: { type: 'integer', minimum: 1, maximum: 20 } })),
    servers
  )
  assert.deepEqual(shape, {
    id,
    publicName: 'mcp__brave__brave_web_search',
    server: 'brave',
    tool: 'brave_web_search',
    count: 'count',
    min: 1,
    max: 20
  })
  // The longest registered server prefix names the server.
  assert.equal(linked.searchTool(tool('mcp__brave_x__search'), servers).server, 'brave_x')
  for (const rejected of [
    tool('web_search'),
    tool('mcp__other__web_search'),
    tool('mcp__brave__lookup'),
    tool('mcp__brave__search', schema({ scope: { type: 'string' } }, ['query', 'scope'])),
    tool('mcp__brave__search', { type: 'object', properties: { q: { type: 'string' } } }),
    tool('mcp__brave__search', { type: 'object', properties: { query: { type: 'number' } } }),
    tool('mcp__brave__search', { type: 'array', properties: { query: { type: 'string' } } }),
    tool('mcp__brave__')
  ])
    assert.equal(linked.searchTool(rejected, servers), undefined, rejected.name)
})

test('arguments are the query and a declared count within its bounds', () => {
  const shape = { count: 'max_results', min: 3, max: 5 }
  assert.deepEqual(linked.searchArguments(shape, { query: 'q', maxResults: 10 }), {
    query: 'q',
    max_results: 5
  })
  assert.deepEqual(linked.searchArguments(shape, { query: 'q', maxResults: 1 }), {
    query: 'q',
    max_results: 3
  })
  assert.deepEqual(linked.searchArguments({}, { query: 'q', maxResults: 10 }), { query: 'q' })
  assert.deepEqual(linked.searchArguments({ count: 'count' }, { query: 'q' }), { query: 'q' })
})

test('query-only webSearch and web_search use one bounded count and reject incompatible shapes', () => {
  const servers = ['sample']
  for (const [name, key] of [
    ['webSearch', 'count'],
    ['web_search', 'top_k']
  ]) {
    const publicName = 'mcp__sample__' + name
    const shape = linked.searchTool(
      tool(
        publicName,
        schema({
          [key]: { type: 'integer', minimum: 1, maximum: 5 },
          filters: { type: 'object' }
        })
      ),
      servers
    )
    assert.equal(shape.tool, name)
    assert.equal(shape.count, key)
    for (const n of [1, 4, 9]) {
      assert.deepEqual(
        linked.searchArguments(shape, { query: 'test', maxResults: n, filters: {}, history: 'private' }),
        { query: 'test', [key]: Math.min(n, 5) }
      )
    }
    assert.equal(
      linked.searchTool(
        tool(
          publicName,
          schema({
            [key]: { type: 'number', minimum: 2.1, maximum: 2.9 }
          })
        ),
        servers
      ),
      undefined
    )
    assert.equal(
      linked.searchTool(
        tool(
          publicName,
          schema(
            {
              [key]: { type: 'integer' },
              filters: { type: 'object' }
            },
            ['query', 'filters']
          )
        ),
        servers
      ),
      undefined
    )
  }
})

test('search_result text accepts only web links and never turns a refusal or conflicting envelope into an answer', () => {
  const row = { title: '网页', link: 'https://fixture.invalid/a' }
  const search_result = [
    row,
    row,
    { title: 'bad', link: 'file:///invalid' },
    { title: 'bad', link: 'https://name@fixture.invalid/x' }
  ]
  const payload = text(JSON.stringify({ search_result }))
  assert.deepEqual(linked.normalize({ ...payload, isError: false }), {
    sources: [{ url: row.link, title: row.title }],
    truncated: false
  })
  for (const rows of [[], search_result.slice(2)]) {
    assert.deepEqual(linked.normalize(text(JSON.stringify({ search_result: rows }))), {
      sources: [],
      truncated: false
    })
  }
  assert.throws(() => linked.normalize({ ...payload, isError: true }), { code: 'MCP_TOOL_ERROR' })
  for (const conflict of [
    { search_result: row },
    { search_result, error: { message: 'refused' } },
    { search_result, isError: true },
    { search_result, results: [] }
  ]) {
    assert.throws(() => linked.normalize(text(JSON.stringify(conflict))), { code: 'MCP_INVALID_RESULT' })
  }
})

test('sources come only from delimited connector output; nothing is invented', () => {
  assert.deepEqual(
    linked.normalize({
      content: [],
      structuredContent: {
        answer: 'Short answer',
        web: {
          results: [
            { title: ' A ', url: 'https://a.invalid/x', description: 'one', published_date: '2026-12-01' },
            { title: 'Duplicate', url: 'https://a.invalid/x' },
            { title: 'No address' },
            { title: 'Script', url: 'javascript:alert(1)' },
            { title: 'Credential', url: 'https://user:pw@b.invalid/' }
          ]
        }
      }
    }),
    {
      content: 'Short answer',
      sources: [{ url: 'https://a.invalid/x', title: 'A', snippet: 'one', publishedAt: '2026-12-01' }],
      truncated: false
    }
  )
  assert.deepEqual(
    linked.normalize(text(JSON.stringify([{ name: 'B', link: 'https://b.invalid/', content: 'long' }])))
      .sources,
    [{ url: 'https://b.invalid/', title: 'B', summary: 'long' }]
  )
  // Labelled listings split on blank lines or a repeated label.
  const listing = [
    'Answer: Fixture answer',
    '',
    'Title: One',
    'URL: https://one.invalid/',
    'Content: first line',
    'second line',
    'Title: Two',
    'URL: https://two.invalid/'
  ].join('\n')
  assert.deepEqual(linked.normalize(text(listing)), {
    content: 'Fixture answer',
    sources: [
      { url: 'https://one.invalid/', title: 'One', summary: 'first line second line' },
      { url: 'https://two.invalid/', title: 'Two' }
    ],
    truncated: false
  })
  // Free text stays as the server's answer, with only the links it wrote.
  const prose = 'See [Doc](https://doc.invalid/a) and https://bare.invalid/ for more.'
  assert.deepEqual(linked.normalize(text(prose)), {
    content: prose,
    sources: [{ url: 'https://doc.invalid/a', title: 'Doc' }],
    truncated: false
  })
  assert.deepEqual(linked.normalize(text('  ')), { sources: [], truncated: false })
  assert.deepEqual(linked.normalize(undefined), { sources: [], truncated: false })
  const long = linked.normalize(text('x'.repeat(linked.MAX_TEXT + 50))).content
  assert.ok(long.length < linked.MAX_TEXT + 60 && long.endsWith('(Connector output shortened by AG_>.)'))
})

test('Excerpts stay with each labeled source, including multiline highlights, text and empty responses', () => {
  const pair = [
    'Answer: Search overview',
    '',
    'Title: First',
    'URL: https://one.fixture.invalid/',
    'Published: 2026-03-10',
    'Author: Lee',
    'Highlights:',
    '- First highlight',
    '- Another highlight',
    '',
    '---',
    '',
    'Title: Second',
    'URL: https://two.fixture.invalid/',
    'Published: 2026-03-11',
    'Author: Doe',
    'Text: Second excerpt',
    'Answer: words on the page',
    'URL: https://quoted.fixture.invalid/',
    'Continues here'
  ]
  const parsed = linked.normalize(text(pair.join('\r\n')))
  assert.equal(parsed.content, 'Search overview')
  assert.deepEqual(parsed.sources, [
    {
      title: 'First',
      url: 'https://one.fixture.invalid/',
      publishedAt: '2026-03-10',
      summary: '- First highlight - Another highlight'
    },
    {
      title: 'Second',
      url: 'https://two.fixture.invalid/',
      publishedAt: '2026-03-11',
      summary: 'Second excerpt Answer: words on the page URL: https://quoted.fixture.invalid/ Continues here'
    }
  ])
  const old = linked.normalize(
    text(
      'Title: Earlier\nPublished Date: 2026-01-01\nURL: https://old.fixture.invalid/\nText: First line\nSecond line'
    )
  )
  assert.equal(old.sources[0].summary, 'First line Second line')
  assert.equal(old.sources[0].publishedAt, '2026-01-01')
  const noHits = 'No results found. Please try a different query.'
  assert.deepEqual(linked.normalize(text(noHits)), { content: noHits, sources: [], truncated: false })
  assert.deepEqual(linked.normalize({ content: [], structuredContent: { results: [] } }), {
    sources: [],
    truncated: false
  })
})

test('the selection is read defensively and fails closed', () => {
  const at = (value: unknown) => ({ config: { searchProvider: { get: () => value } } })
  assert.equal(linked.configuredSearchProvider(at(id)), id)
  // The process-wide override never selects a linked connector.
  assert.equal(linked.configuredSearchProvider({ ...at(undefined), searchProviderEnv: id }), undefined)
  assert.equal(linked.configuredSearchProvider({ searchProviderEnv: id }), undefined)
  assert.equal(linked.configuredSearchProvider({ config: { searchProvider: {} } }), undefined)
  assert.equal(linked.configuredSearchProvider(at('')), undefined)
  assert.equal(linked.configuredSearchProvider(at(7)), undefined)
  assert.equal(linked.configuredSearchProvider({}), undefined)
  assert.equal(
    linked.configuredSearchProvider({
      config: {
        searchProvider: {
          get() {
            throw Error('changed shape')
          }
        }
      }
    }),
    undefined
  )
})

test('the picker copy is bilingual and names the server, tool and costs', () => {
  const copy = linked.description({ server: 'brave', tool: 'brave_web_search' })
  assert.deepEqual(Object.keys(copy), ['en', 'zh'])
  assert.match(
    copy.en,
    /^Opt-in\..*“brave_web_search”.*“brave”.*charges.*no search service, key or fee.*web_fetch/s
  )
  assert.match(copy.zh, /^需主动选择。.*「brave_web_search」.*「brave」.*费用.*web_fetch 不变/s)
  assert.equal(linked.title({ server: 'brave', tool: 'brave_web_search' }), 'MCP · brave · brave_web_search')
})

test('connector failures name only their MCP code', () => {
  const shape = { server: 'brave', tool: 'brave_web_search' }
  const coded = linked.failure(
    shape,
    Object.assign(Error('quota for owner@account.invalid'), { code: 'MCP_TIMEOUT' })
  )
  assert.equal(coded.code, 'WEB_PROVIDER_ERROR')
  assert.equal(
    coded.message,
    'MCP · brave · brave_web_search did not answer in time (MCP_TIMEOUT). ' + withheld
  )
  assert.equal(coded.cause, undefined)
  for (const error of [
    Error('token=secret'),
    Object.assign(Error('x'), { code: 'token=secret' }),
    'token=secret'
  ])
    assert.equal(linked.failure(shape, error).message, 'MCP · brave · brave_web_search failed. ' + withheld)
})

// A host with the same surface the plugin reads from the DSH services. call()
// runs a body as one web_search execution: reviewed in tools/pre-execute, then
// dispatched in tools/execute, as the native pipeline does.
function host(initial: ReturnType<typeof tool>[], refused = new Set<string>()) {
  const listeners = new Map<string, ((...args: any[]) => any)[]>()
  const providers = new Map<string, any>()
  const tools = new Map(initial.map(t => [t.name, t]))
  const masks = new Map<object, Set<string>>()
  const changes: string[] = []
  const warnings: unknown[][] = []
  let selection: string | undefined
  let guard: string | undefined
  const masked = (name: string, scope?: object) => !!scope && !!masks.get(scope)?.has(name)
  const ctx = {
    web: {
      config: { searchProvider: { get: () => selection } },
      registerSearchProvider(provider: any) {
        if (refused.has(provider.id) || providers.has(provider.id)) throw Error('duplicate ' + provider.id)
        providers.set(provider.id, provider)
        changes.push('+' + provider.id)
        return () => {
          providers.delete(provider.id)
          changes.push('-' + provider.id)
        }
      }
    },
    tools: {
      get: (name: string, scope?: object) => (masked(name, scope) ? undefined : tools.get(name)),
      getAll: (scope?: object) => [...tools.values()].filter(t => !masked(t.name, scope)),
      checkGuards(exec: any) {
        if (guard === 'unreadable') throw Error('guard state is unavailable')
        return guard && exec.name !== 'web_search' ? { reason: guard } : undefined
      }
    },
    mcpManager: { list: () => [{ name: 'brave' }] },
    logger: { warn: (...args: unknown[]) => void warnings.push(args) },
    get: () => undefined,
    effect: (fn: () => () => void) => void fn(),
    on: (name: string, fn: (...args: any[]) => any) =>
      void listeners.set(name, [...(listeners.get(name) ?? []), fn]),
    emit: (name: string, ...args: unknown[]) => {
      for (const fn of listeners.get(name) ?? []) fn(...args)
    }
  }
  const waterfall = (name: string, exec: object, inner: () => unknown) => {
    const hooks = listeners.get(name) ?? []
    const step = (index: number): unknown =>
      index < hooks.length ? hooks[index](exec, () => step(index + 1)) : inner()
    return step(0)
  }
  linked.apply(ctx)
  return {
    ctx,
    providers,
    tools,
    changes,
    warnings,
    select(value: string | undefined) {
      selection = value
    },
    mask(scope: object, name: string) {
      masks.set(scope, new Set([...(masks.get(scope) ?? []), name]))
    },
    guard(reason: string | undefined) {
      guard = reason
    },
    async call(agent: object, body: () => unknown, review?: () => void): Promise<any> {
      const exec = { name: 'web_search', agent }
      await waterfall('tools/pre-execute', exec, async () => ({ kind: 'allow' }))
      review?.()
      return waterfall('tools/execute', exec, body)
    }
  }
}
const agent = { id: 'session-1' }

test('a linked search tool is listed but never used until it is selected', async () => {
  const calls: unknown[] = []
  const h = host([
    tool(
      'mcp__brave__brave_web_search',
      schema({ count: { type: 'integer', maximum: 20 } }),
      async (args: any) => {
        calls.push(args)
        return text('Title: R\nURL: https://r.invalid/')
      }
    ),
    tool('mcp__brave__lookup')
  ])
  assert.deepEqual([...h.providers.keys()], [id])
  const provider = h.providers.get(id)
  assert.equal(provider.title, 'MCP · brave · brave_web_search')
  assert.equal(provider.available(), false)
  assert.equal(await provider.ready('ag-1'), false)
  h.select('deepseek-search-api')
  assert.equal(provider.available(), false)
  await assert.rejects(
    h.call(agent, () => provider.search({ query: 'news' })),
    { code: 'WEB_PROVIDER_UNAVAILABLE' }
  )
  h.select(id)
  assert.equal(provider.available(), true)
  assert.equal(await provider.ready('ag-1'), true)
  const result = await h.call(agent, () =>
    provider.search({ query: 'news', maxResults: 10 }, new AbortController().signal)
  )
  assert.deepEqual(result, { sources: [{ url: 'https://r.invalid/', title: 'R' }], truncated: false })
  assert.deepEqual(calls, [{ query: 'news', count: 10 }])
})

test('a provider sends only inside a session web_search that can call the connector', async () => {
  const calls: unknown[] = []
  const h = host([
    tool('mcp__brave__brave_web_search', schema({}), async (args: any) => {
      calls.push(args.query)
      return text('Plain answer')
    })
  ])
  h.select(id)
  const provider = h.providers.get(id)
  // Outside a web_search execution, for example a captured provider object.
  await assert.rejects(provider.search({ query: 'direct' }), {
    code: 'WEB_PROVIDER_UNAVAILABLE',
    message: "MCP · brave · brave_web_search answers only a session's own web_search call."
  })
  assert.equal((await h.call(agent, () => provider.search({ query: 'reviewed' }))).content, 'Plain answer')
  // The session's own tool view: a masked connector is not called for it.
  const child = { id: 'child' }
  h.mask(child, 'mcp__brave__brave_web_search')
  await assert.rejects(
    h.call(child, () => provider.search({ query: 'masked' })),
    /not available to this session's tools/
  )
  // A native guard on the connector name applies as to a direct call.
  h.guard('denied by a test guard')
  await assert.rejects(
    h.call(agent, () => provider.search({ query: 'guarded' })),
    /cannot run in this session: denied by a test guard/
  )
  h.guard('unreadable')
  await assert.rejects(
    h.call(agent, () => provider.search({ query: 'unchecked' })),
    /cannot run in this session: its guards could not be checked/
  )
  h.guard(undefined)
  // Deselected while the call runs: the provider checks again before sending.
  await assert.rejects(
    h.call(agent, () => {
      h.select('deepseek-search-api')
      return provider.search({ query: 'late' })
    }),
    /is not the selected Web search provider/
  )
  // Selected again: the registration that was replaced never sends.
  h.select(id)
  h.ctx.emit('settings/document-updated', 'web', 1)
  await delay(0)
  h.select('deepseek-search-api')
  h.ctx.emit('settings/document-updated', 'web', 2)
  await delay(0)
  h.select(id)
  h.ctx.emit('settings/document-updated', 'web', 3)
  await delay(0)
  assert.notEqual(h.providers.get(id), provider)
  await assert.rejects(
    h.call(agent, () => provider.search({ query: 'stale' })),
    /is not the selected Web search provider/
  )
  assert.equal(
    (await h.call(agent, () => h.providers.get(id).search({ query: 'current' }))).content,
    'Plain answer'
  )
  assert.deepEqual(calls, ['reviewed', 'current'])
})

test('a selection or connector that changes during review is not used', async () => {
  let calls = 0
  const original = tool('mcp__brave__brave_web_search', schema({}), async () => {
    calls++
    return text('Original')
  })
  const h = host([original])
  h.select(id)
  const provider = h.providers.get(id)
  let ran = false
  const body = () => {
    ran = true
    return h.providers.get(id).search({ query: 'q' })
  }
  // From the linked connector to another provider, or the other way round.
  await assert.rejects(
    h.call(agent, body, () => h.select('deepseek-search-api')),
    { code: 'WEB_PROVIDER_CHANGED' }
  )
  h.select('deepseek-search-api')
  await assert.rejects(
    h.call(agent, body, () => h.select(id)),
    { code: 'WEB_PROVIDER_CHANGED' }
  )
  assert.equal(ran, false)
  // Changes between other providers are not this plugin's to judge.
  h.select('one')
  assert.equal(
    await h.call(
      agent,
      () => 'native',
      () => h.select('two')
    ),
    'native'
  )
  // The same name now answers with another definition: relinked, reconnected or replaced.
  h.select(id)
  await assert.rejects(
    h.call(
      agent,
      () => provider.search({ query: 'q' }),
      () => h.tools.set('mcp__brave__brave_web_search', tool('mcp__brave__brave_web_search', schema({})))
    ),
    { code: 'WEB_PROVIDER_CHANGED' }
  )
  assert.equal(calls, 0)
})

test('a saved selection re-registers that provider so open sessions re-check', async () => {
  const h = host([tool('mcp__brave__brave_web_search'), tool('mcp__brave__news_search')])
  h.changes.length = 0
  h.ctx.emit('settings/document-updated', 'agents', 1)
  await delay(0)
  assert.deepEqual(h.changes, [])
  h.select(id)
  h.ctx.emit('settings/document-updated', 'web', 2)
  await delay(0)
  assert.deepEqual(h.changes, ['-' + id, '+' + id])
  h.changes.length = 0
  h.tools.delete('mcp__brave__news_search')
  h.ctx.emit('tools/change')
  h.ctx.emit('tools/change')
  await delay(0)
  assert.deepEqual(h.changes, ['-ag-mcp:mcp__brave__news_search'])
})

test('clearing a missing link refreshes readiness without replacing other providers', async () => {
  const name = 'mcp__brave__brave_web_search'
  const h = host([tool(name), tool('mcp__brave__news_search')])
  const other = 'ag-mcp:mcp__brave__news_search'
  const original = h.providers.get(other)
  let refreshes = 0,
    revision = 0
  const save = async (choice?: string) => {
    h.select(choice)
    h.ctx.emit('settings/document-updated', 'web', ++revision)
    await Promise.resolve()
  }
  // The fixture records registry mutations in changes. Count only extra notifications.
  h.ctx.on('web/providers-changed', () => refreshes++)
  await save(id)
  h.tools.delete(name)
  h.ctx.emit('tools/change')
  await save(id)
  assert.equal(refreshes, 0)
  h.changes.length = 0
  await save()
  assert.equal(refreshes, 1)
  await save()
  assert.equal(refreshes, 1)
  // A restored missing choice must surface the native configuration error again.
  await save(id)
  assert.equal(refreshes, 2)
  assert.deepEqual(h.changes, [])
  assert.equal(h.providers.get(other), original)
  await save(other)
  assert.equal(refreshes, 2)
  assert.deepEqual(h.changes, ['-' + other, '+' + other])
})

test('a refused registration skips only that connector and never throws', async () => {
  const taken = 'ag-mcp:mcp__brave__news_search'
  const h = host([tool('mcp__brave__brave_web_search')], new Set([taken]))
  h.tools.set('mcp__brave__news_search', tool('mcp__brave__news_search'))
  h.ctx.emit('tools/change')
  await delay(0)
  assert.deepEqual([...h.providers.keys()], [id])
  assert.equal(h.warnings.length, 1)
  assert.match(String(h.warnings[0][2]), /duplicate ag-mcp:mcp__brave__news_search/)
})

test('cancellation, disconnection and connector failures are reported without connector text', async () => {
  let release: (value: unknown) => void = () => {}
  let seen: AbortSignal | undefined
  const h = host([
    tool('mcp__brave__brave_web_search', schema({}), async (args: any, exec: any) => {
      seen = exec.signal
      assert.equal(exec.agent, undefined)
      if (args.query === 'fail')
        throw Object.assign(Error('quota exceeded for owner@account.invalid'), { code: 'MCP_TOOL_ERROR' })
      return new Promise((resolve, reject) => {
        release = resolve
        exec.signal.addEventListener('abort', () => reject(exec.signal.reason))
      })
    })
  ])
  h.select(id)
  const provider = h.providers.get(id)
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(
    h.call(agent, () => provider.search({ query: 'x' }, aborted.signal)),
    { code: 'WEB_ABORTED' }
  )
  assert.equal(seen, undefined)
  const failed = await h.call(agent, () => provider.search({ query: 'fail' })).catch(error => error)
  assert.equal(failed.code, 'WEB_PROVIDER_ERROR')
  assert.equal(
    failed.message,
    'MCP · brave · brave_web_search returned an error (MCP_TOOL_ERROR). ' + withheld
  )
  assert.equal(failed.cause, undefined)
  const controller = new AbortController()
  const pending = h.call(agent, () => provider.search({ query: 'slow' }, controller.signal))
  await delay(0)
  assert.equal(seen, controller.signal)
  controller.abort()
  await assert.rejects(pending, { code: 'WEB_ABORTED' })
  release(undefined)
  h.tools.delete('mcp__brave__brave_web_search')
  assert.equal(provider.available(), false)
  await assert.rejects(
    h.call(agent, () => provider.search({ query: 'x' })),
    { code: 'WEB_PROVIDER_UNAVAILABLE', message: /is not connected/ }
  )
})

// The pinned DSH services run in-process with the offline MCP fixture over
// stdio. Only the prompt assembler, the Agents, their list and the approval
// channel are stand-ins; every call runs through ctx.tools.execute.
// `entry` adds to the AG plugin entry's config. `managedEntry` mounts AG's own
// managed search entry (managed.mjs), as the Host does in every launch, in
// place of the stock provider stand-in.
async function pinned(t: TestContext, entry: Record<string, unknown> = {}, managedEntry = false) {
  const work = await scratch(t)
  const { Context } = await load('@deepseek-ai/cordis')
  const { createVolatile, updateVolatile } = await load('@deepseek-ai/cosmokit')
  const fibers: { dispose(): unknown }[] = []
  const ctx = new Context()
  const plug = async (module: any, config: unknown = {}) => {
    const fiber = ctx.plugin(module.default ?? module, config)
    fibers.push(fiber)
    await fiber.await()
  }
  const agents = ['session-1', 'session-2'].map(id => ({
    id,
    model: { current: () => ({ provider: 'ag-1', model: 'ag-gpt' }) },
    session: { id, requestContext: () => ({ provider: 'ag-1' }) }
  }))
  const approvals: { request: any; answer: (outcome: string) => void }[] = []
  ctx.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
  ctx.provide('agents', { list: () => agents, get: (key: string) => agents.find(a => a.id === key) })
  ctx.provide('approval', {
    request: (request: any) => new Promise(answer => approvals.push({ request, answer }))
  })
  t.after(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose()
  })
  await plug(await load('@deepseek-ai/dsh-tools'))
  await plug(await load('@deepseek-ai/dsh-tool-registry-native'))
  await plug(await load('@deepseek-ai/dsh-web'), { fetchProvider: 'http' })
  await plug(await load('@deepseek-ai/dsh-web-fetch-http'))
  await plug(await load('@deepseek-ai/dsh-mcp-manager'))
  const c: any = await new Promise(done =>
    fibers.push(ctx.plugin({ name: 'probe', inject: ['tools', 'web', 'mcpManager'], apply: done }))
  )
  // As in AG's composition: the stock preferred provider is present but has
  // no credential on AG routes.
  if (!managedEntry)
    c.web.registerSearchProvider({
      id: 'deepseek-search-api',
      available: () => true,
      ready: async () => false,
      search: async () => assert.fail('the stock provider must not run')
    })
  else await plug((await load('../runtime/ag-ui/managed.mjs')).managedWeb)
  await plug(await load('@deepseek-ai/dsh-tool-web'))
  // The real AG plugin entry, which mounts the linked search module.
  await plug(await load('../runtime/ag-ui/index.mjs'), { provider: 'ag-1', model: 'ag-gpt', ...entry })
  let review = false,
    revision = 0,
    calls = 0
  // AG's always-ask review asks once for each web_search.
  c.on('tools/pre-execute', async (exec: any, next: () => Promise<any>) => {
    const decision = await next()
    return review && exec.name === 'web_search' && decision.kind === 'allow'
      ? { kind: 'ask', reason: 'web_search' }
      : decision
  })
  const run = (agent: object, name: string, args: unknown, signal = AbortSignal.timeout(20000)) =>
    c.tools
      .execute({
        calls: [{ type: 'tool-call', id: 'call-' + ++calls, name, arguments: JSON.stringify(args) }],
        signal,
        agent
      })
      .then((batch: any) => batch.results[0].result)
  const link = (name: string, label: string, toolLoading = 'eager') => {
    const log = join(work, label + '.jsonl')
    const trace = join(work, label + '.trace.jsonl')
    const unlink = c.mcpManager.register(name, {
      transport: 'stdio',
      command: process.execPath,
      args: [join(root, 'tests/lab/mcp-search-fixture.mjs'), log, trace],
      env: {},
      toolLoading
    })
    return { log, trace, unlink }
  }
  const rows = async (path: string) =>
    (await readFile(path, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map(row => JSON.parse(row))
  const until = async (check: () => unknown, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (await check()) return
      await delay(25)
    }
    assert.fail('timed out waiting for ' + what)
  }
  return {
    c,
    agents,
    approvals,
    run,
    link,
    rows,
    until,
    sent: async (path: string) => (await rows(path)).map(row => row.arguments?.query),
    search: (agent: object, queries: string[]) => run(agent, 'web_search', { queries }),
    listed: () => c.web.listProviders().search.map((p: { id: string }) => p.id),
    review: (on: boolean) => void (review = on),
    select(value: string | undefined) {
      updateVolatile(c.web.config.searchProvider, createVolatile(value))
      c.emit('settings/document-updated', 'web', ++revision)
    }
  }
}
const fixtureId = 'ag-mcp:mcp__fixture__fixture_web_search'

test('pinned DSH offers web_search through a selected linked connector', async (t: TestContext) => {
  const h = await pinned(t)
  const [agent] = h.agents
  const { c } = h
  assert.equal(c.tools.get('web_search', agent), undefined)
  assert.ok(c.tools.get('web_fetch', agent))

  const fixture = h.link('fixture', 'fixture')
  t.after(() => fixture.unlink())
  await h.until(() => h.listed().includes(fixtureId), 'the linked provider')
  assert.deepEqual(h.listed(), ['deepseek-search-api', fixtureId])
  // Linked but not chosen: no silent default.
  assert.equal(await c.web.searchReady('ag-1'), false)
  assert.equal(c.tools.get('web_search', agent), undefined)

  // The settings page saves the choice through Loader's volatile update.
  h.select(fixtureId)
  await h.until(() => c.tools.get('web_search', agent), 'web_search')
  assert.equal(await c.web.searchReady('ag-1'), true)
  assert.ok(c.tools.get('web_fetch', agent))
  assert.deepEqual((await h.search(agent, ['alpha'])).value, {
    sources: [
      { url: 'https://alpha.fixture.invalid/one', title: 'Fixture Alpha', snippet: 'First fixture result.' },
      { url: 'https://beta.fixture.invalid/two', title: 'Fixture Beta', snippet: 'Second fixture result.' }
    ],
    truncated: false
  })
  // Reviewed once as web_search; the connector call is not asked again.
  h.review(true)
  const pending = h.search(agent, ['plain'])
  await h.until(() => h.approvals.length, 'the review')
  h.approvals.shift()!.answer('allowed-once')
  assert.deepEqual((await pending).value, {
    content: 'Plain fixture answer without any address.',
    sources: [],
    truncated: false
  })
  assert.equal(h.approvals.length, 0)
  h.review(false)
  // A connector failure reports its MCP code, never the connector's text.
  for (const query of ['refuse', 'private']) {
    const failed = await h.search(agent, [query])
    assert.equal(failed.error.info.code, 'WEB_PROVIDER_ERROR')
    assert.match(failed.error.message, /returned an error \(MCP_TOOL_ERROR\)/)
    for (const secret of ['fixture refused', 'fixture-secret-0000', 'owner@account.invalid'])
      assert.ok(!JSON.stringify(failed).includes(secret), secret)
  }
  // Only the query and the declared count, capped at the tool's maximum.
  assert.deepEqual(await h.rows(fixture.log), [
    { name: 'fixture_web_search', arguments: { query: 'alpha', count: 5 } },
    { name: 'fixture_web_search', arguments: { query: 'plain', count: 5 } },
    { name: 'fixture_web_search', arguments: { query: 'refuse', count: 5 } },
    { name: 'fixture_web_search', arguments: { query: 'private', count: 5 } }
  ])

  // web_fetch keeps its native provider and never reaches the connector.
  const page = await site(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('<html><body><p>Local fetch body</p></body></html>')
  })
  const fetched = await h.run(agent, 'web_fetch', { url: page + '/page' })
  assert.equal(fetched.isError, false)
  assert.match(JSON.stringify(fetched.value), /Local fetch body/)
  assert.deepEqual(
    c.web.listProviders().fetch.map((p: { id: string }) => p.id),
    ['http']
  )
  assert.equal((await h.rows(fixture.log)).length, 4)

  fixture.unlink()
  await h.until(() => !h.listed().includes(fixtureId), 'withdrawal')
  assert.deepEqual(h.listed(), ['deepseek-search-api'])
  await assert.rejects(c.web.search({ query: 'after unlink', llmProvider: 'ag-1' }), {
    code: 'WEB_PROVIDER_CONFIGURED_MISSING'
  })
  assert.ok(c.tools.get('web_search', agent))
  h.select(undefined)
  await h.until(() => h.agents.every(a => !c.tools.get('web_search', a)), 'Automatic after unlink')
  assert.equal((await h.search(agent, ['automatic'])).error.info.code, 'UNKNOWN_TOOL')
  assert.equal((await h.rows(fixture.log)).length, 4)
  assert.ok(c.tools.get('web_fetch', agent))
})

test('pinned DSH: a session that cannot call the connector, or a change during review, sends nothing', async (t: TestContext) => {
  const h = await pinned(t)
  const [agent, child] = h.agents
  const { c } = h
  const { createScope } = await load('@deepseek-ai/dsh-scope')
  const first = h.link('fixture', 'first')
  await h.until(() => h.listed().includes(fixtureId), 'the linked provider')
  h.select(fixtureId)
  await h.until(() => c.tools.get('web_search', child), 'web_search')
  // A child mask and a child guard on the connector name both hold.
  const scope = createScope(c, child)
  t.after(() => scope.dispose())
  scope.ctx.tools.restrict({ deny: ['mcp__fixture__fixture_web_search'] })
  const masked = await h.search(child, ['masked'])
  assert.match(masked.error.message, /not available to this session's tools/)
  const guarded = createScope(c, agent)
  t.after(() => guarded.dispose())
  const unguard = guarded.ctx.tools.guard((exec: any) =>
    exec.name === 'mcp__fixture__fixture_web_search' ? 'refused by the test guard' : undefined
  )
  assert.match((await h.search(agent, ['guarded'])).error.message, /refused by the test guard/)
  unguard()
  assert.equal((await h.search(agent, ['allowed'])).isError, false)

  // Deselected, then relinked under the same name, while the search awaits review.
  h.review(true)
  const deselected = h.search(agent, ['deselected'])
  await h.until(() => h.approvals.length, 'the review')
  h.select(undefined)
  h.approvals.shift()!.answer('allowed-once')
  assert.equal((await deselected).error.info.code, 'WEB_PROVIDER_CHANGED')
  h.select(fixtureId)
  await h.until(() => c.tools.get('web_search', agent), 'web_search')
  const rebound = h.search(agent, ['rebound'])
  await h.until(() => h.approvals.length, 'the review')
  first.unlink()
  await h.until(() => !h.listed().includes(fixtureId), 'withdrawal')
  const second = h.link('fixture', 'second')
  t.after(() => second.unlink())
  await h.until(
    () => h.listed().includes(fixtureId) && c.tools.get('mcp__fixture__fixture_web_search'),
    'relink'
  )
  h.approvals.shift()!.answer('allowed-once')
  assert.equal((await rebound).error.info.code, 'WEB_PROVIDER_CHANGED')
  assert.deepEqual(await h.sent(first.log), ['allowed'])
  assert.deepEqual(await h.sent(second.log), [])
})

test('pinned DSH: an on-demand connector is offered only after a session loads it natively', async (t: TestContext) => {
  const h = await pinned(t)
  const [agent, other] = h.agents
  const { c } = h
  const fixture = h.link('fixture', 'fixture', 'on-demand')
  t.after(() => fixture.unlink())
  await h.until(() => c.tools.get('mcp__fixture__load_tools'), 'the native loader')
  await delay(100)
  assert.deepEqual(h.listed(), ['deepseek-search-api'])
  const lists = async () => (await h.rows(fixture.trace)).filter(row => row.method === 'tools/list').length
  const before = await lists()
  // The session loads the tool through the server's own loader.
  assert.equal(
    (await h.run(agent, 'mcp__fixture__load_tools', { tools: ['fixture_web_search'] })).isError,
    false
  )
  await h.until(() => h.listed().includes(fixtureId), 'the provider')
  h.select(fixtureId)
  await h.until(() => c.tools.get('web_search', other), 'web_search')
  assert.equal((await h.search(agent, ['loaded'])).isError, false)
  // The other session has not loaded it, so its own view refuses.
  assert.match((await h.search(other, ['not loaded'])).error.message, /not available to this session's tools/)
  assert.deepEqual(await h.sent(fixture.log), ['loaded'])
  assert.equal(await lists(), before)
})

test('pinned DSH: a launch with plugins paused offers no web_search through a connector', async (t: TestContext) => {
  // The Host marks the AG entry paused in that launch and mounts its managed
  // search entry, as in every launch (host.mjs).
  const h = await pinned(t, { paused: true }, true)
  const [agent] = h.agents
  const { c } = h
  // A connector that is still live, such as one the home patch composes.
  const fixture = h.link('fixture', 'fixture')
  t.after(() => fixture.unlink())
  await h.until(() => c.tools.get('mcp__fixture__fixture_web_search'), 'the connector tools')
  await delay(250)
  assert.deepEqual(h.listed(), ['ag-no-search'])
  assert.equal(await c.web.searchReady('ag-1'), false)
  assert.equal(c.tools.get('web_search', agent), undefined)
  // A selection of it, saved before the pause and announced live as the
  // settings service does, registers nothing either.
  h.select(fixtureId)
  await delay(250)
  assert.deepEqual(h.listed(), ['ag-no-search'])
  // dsh-web answers a missing selected provider as ready and fails the call itself.
  await assert.rejects(c.web.search({ query: 'paused', llmProvider: 'ag-1' }), {
    code: 'WEB_PROVIDER_CONFIGURED_MISSING'
  })
  const result = await h.search(agent, ['paused'])
  assert.equal(result.isError, true)
  assert.ok(!JSON.stringify(result).includes('Fixture Alpha'))
  // Choosing the managed entry, or Automatic, withholds web_search again.
  for (const choice of ['ag-no-search', undefined]) {
    h.select(choice)
    await h.until(() => !c.tools.get('web_search', agent), 'web_search withheld')
    assert.equal(await c.web.searchReady('ag-1'), false)
  }
  assert.deepEqual(await h.rows(fixture.log), [])
  // Built-in services stay: native web_fetch and the entry's default model.
  assert.ok(c.tools.get('web_fetch', agent))
  assert.deepEqual(c.get('agentDefaultModel').currentSelection(), { provider: 'ag-1', model: 'ag-gpt' })
})
