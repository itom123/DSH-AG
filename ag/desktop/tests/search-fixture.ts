import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { registerHooks } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const load = (name: string) => import(name)
let serial = 0
export function toolReply(name: string, args: object) {
  const block = { type: 'tool-call', name, id: 'tool-' + ++serial, arguments: JSON.stringify(args) }
  return [
    { type: 'block-start', index: 0, blockType: block.type },
    { type: 'tool-call-delta', index: 0, id: block.id, name, argumentsDelta: block.arguments },
    { type: 'block-end', index: 0, block },
    { type: 'finish', reason: { kind: 'tool-calls' } }
  ]
}

// Bounds here exercise clamping. They are fixture limits, not service quotas.
const shapes: Record<string, { name: string; count: string; max: number }> = {
  alpha: { name: 'web_search_exa', count: 'numResults', max: 4 },
  beta: { name: 'find_search', count: 'numResults', max: 4 },
  qianfan: { name: 'webSearch', count: 'count', max: 3 },
  opensearch: { name: 'web_search', count: 'top_k', max: 2 }
}
const tool = (server: string) => shapes[server].name
const choice = (server: string) => 'ag-mcp:mcp__' + server + '__' + tool(server)
const source = (server: string) => 'https://source.fixture.invalid/' + server
export async function searchFixture(t: TestContext, ctx: any, file: string, servers = ['alpha', 'beta']) {
  // Intercept the pinned HTTP fetcher's lazy transport too. The fixture
  // has no socket, stdio subprocess, real endpoint, credentials or browser.
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === 'undici' && context.parentURL?.includes('/dsh-web-fetch-http/'))
        return {
          url: 'data:text/javascript,export const fetch=(...args)=>globalThis.fetch(...args)',
          shortCircuit: true
        }
      return next(name, context)
    }
  })
  const queries: { server: string; name: string; args: any }[] = []
  const pages: string[] = []
  let unexpected = 0
  const mock = t.mock.method(globalThis, 'fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(input)
    const headers = new Headers(init.headers)
    if (headers.has('authorization') || headers.has('cookie') || url.search || url.hash) unexpected++
    if (servers.some(id => url.href === source(id)) && init.method === 'GET') {
      pages.push(url.href)
      return new Response('Synthetic source passage ' + url.pathname, {
        headers: { 'Content-Type': 'text/plain' }
      })
    }
    const server = servers.find(id => url.href === 'https://' + id + '.fixture.invalid/mcp')
    if (!server) {
      unexpected++
      throw Error('Unknown offline target')
    }
    if (init.method !== 'POST') return new Response(null, { status: 405 })
    const { method, id, params } = JSON.parse(String(init.body))
    if (id === undefined) return new Response(null, { status: 202 })
    const reply = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'server/discover')
      return Response.json({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: 'Method not found' }
      })
    if (method === 'initialize')
      return reply({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: server, version: '1' }
      })
    const shape = shapes[server]
    if (method === 'tools/list')
      return reply({
        tools: [
          {
            name: tool(server),
            description: 'Search the fixture',
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string' },
                [shape.count]: {
                  type: server === 'alpha' || server === 'beta' ? 'number' : 'integer',
                  minimum: 1,
                  maximum: shape.max
                },
                type: { type: 'string' }
              },
              required: ['query']
            }
          },
          {
            name: 'web_fetch_exa',
            description: 'Fetch the fixture',
            inputSchema: {
              type: 'object',
              properties: { url: { type: 'string' } },
              required: ['url']
            }
          }
        ]
      })
    if (method === 'tools/call') {
      queries.push({ server, name: params.name, args: params.arguments })
      const query = params.arguments.query
      if (server === 'opensearch') {
        // MCP text containing JSON, not the provider's separate HTTP API.
        const rows = [
          { title: '公开示例', link: source(server) },
          { title: 'discarded', link: 'file:///not-a-web-source' }
        ]
        const text = JSON.stringify({ search_result: query === 'empty' ? [] : rows })
        if (query === 'protocol') return reply({ isError: 'false', content: [{ type: 'text', text }] })
        return reply({ isError: query === 'refuse', content: [{ type: 'text', text }] })
      }
      if (params.arguments.query === 'refuse')
        return reply({ isError: true, content: [{ type: 'text', text: 'untrusted error text' }] })
      // Exercise only the documented input contract, no invented REST shape.
      if (server === 'qianfan') return reply({ content: [{ type: 'text', text: 'Synthetic MCP answer' }] })
      const text =
        params.arguments.query === 'empty'
          ? 'No results found. Please try a different query.'
          : server === 'alpha'
            ? [
                'Title: Fixture Alpha',
                'URL: ' + source(server),
                'Published: 2026-01-01',
                'Author: Fixture',
                'Highlights:',
                'First highlight',
                'Second highlight',
                '',
                '---',
                '',
                'Title: Another Alpha',
                'URL: ' + source(server) + '-two',
                'Published: 2026-01-02',
                'Author: Example',
                'Text: Second excerpt',
                'Final sentence'
              ].join('\n')
            : JSON.stringify({
                results: [{ title: 'Fixture Beta', url: source(server), text: 'Sample excerpt' }]
              })
      return reply({ content: [{ type: 'text', text }] })
    }
    unexpected++
    throw Error('Unknown offline method')
  })
  const { createVolatile, updateVolatile } = await load('@deepseek-ai/cosmokit')
  const { composeEntries, loadOverlayPatches } = await load('@deepseek-ai/dsh-app-boot')
  const managed = await load('../runtime/ag-ui/managed.mjs')
  const prior = process.env.DSH_WEB_SEARCH_PROVIDER
  Object.assign(process.env, managed.managedEnv)
  let closed = false
  async function close() {
    if (closed) return
    closed = true
    await ctx.fiber.dispose()
    hooks.deregister()
    mock.mock.restore()
    if (prior === undefined) delete process.env.DSH_WEB_SEARCH_PROVIDER
    else process.env.DSH_WEB_SEARCH_PROVIDER = prior
    assert.equal(unexpected, 0)
  }
  t.after(close)
  const plug = (mod: any, config = {}) => ctx.plugin(mod.default ?? mod, config).await()
  const wait = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); i++) await delay(5)
    assert.ok(condition())
  }
  const profile = await readFile(file, 'utf8').catch(() => '')
  const entries = composeEntries([
    [{ insert: [{ id: 'web', name: '@deepseek-ai/dsh-web' }] }],
    profile ? loadOverlayPatches('dsh', file) : []
  ])
  ctx.provide('approval', { request: async () => 'denied' })
  for (const name of ['dsh-tools', 'dsh-tool-registry-native']) await plug(await load('@deepseek-ai/' + name))
  await plug(await load('@deepseek-ai/dsh-web'), { fetchProvider: 'http', ...entries[0].config })
  for (const name of ['dsh-web-fetch-http', 'dsh-mcp-manager']) await plug(await load('@deepseek-ai/' + name))
  await plug(managed.managedWeb)
  await plug(await load('@deepseek-ai/dsh-tool-web'))
  await plug(await load('../runtime/ag-ui/web-search.mjs'))
  const web = ctx.get('web')
  const manager = ctx.get('mcpManager')
  const tools = ctx.get('tools')
  const links = servers.map(name =>
    manager.register(name, {
      transport: 'streamable-http',
      url: 'https://' + name + '.fixture.invalid/mcp'
    })
  )
  const listed = () => web.listProviders().search.map((p: any) => p.id)
  await wait(() => servers.every(id => listed().includes(choice(id))))
  assert.ok(!listed().some((id: string) => id.includes('web_fetch_exa')))
  let revision = 0
  const ready = (agent: any) => wait(() => !!tools.get('web_search', agent))
  async function choose(id: string) {
    const searchProvider = choice(id)
    // Mirror a saved web settings patch. The real GUI and Loader writer
    // belong to the separate application check, not this tool test.
    await writeFile(file, JSON.stringify([{ id: 'web', config: { searchProvider } }]))
    updateVolatile(web.config.searchProvider, createVolatile(searchProvider))
    ctx.emit('settings/document-updated', 'web', ++revision)
  }
  return { close, ready, choose, queries, pages, source, links, tools, wait, listed }
}
