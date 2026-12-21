// The shipped DSH services, with an in-memory profile, credential provider,
// browser return and MCP transport. No server, plugin installation or browser.
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mcpFixture } from './mcp-fixture.ts'

const load = (name: string) => import('@deepseek-ai/' + name)
const [{ Context }, { default: Manager }, row, { Connectors }, { AuthorizationService }] = await Promise.all(
  [
    'cordis',
    'dsh-mcp-manager',
    'dsh-mcp-manager/server',
    'dsh-client-ui-connectors',
    'dsh-authorization'
  ].map(load)
)

const draft = (name: string) => ({
  name,
  transport: 'streamable-http',
  url: 'https://' + name + '.fixture.invalid/mcp',
  auth: 'oauth',
  clientId: '',
  scope: '',
  headers: [],
  env: [],
  args: [],
  token: '',
  command: '',
  cwd: ''
})
const entry = (name: string) => ({
  transport: 'streamable-http',
  url: draft(name).url,
  oauth: { credentialKey: 'mcp-client/' + name }
})
async function until(ready: () => boolean) {
  for (let i = 0; i < 2000; i++) {
    if (ready()) return
    await new Promise<void>(done => setImmediate(done))
  }
  assert.fail('The in-memory Host did not reach the expected state')
}
function storage() {
  return { records: new Map<string, unknown>(), profile: new Map<string, any>() }
}
async function host(
  t: TestContext,
  disk = storage(),
  servers = {},
  mountCredentials?: (ctx: any) => Promise<{ stop(): void }>
) {
  const ctx = new Context()
  const tools = new Map<string, any>()
  const requests: string[] = []
  let rejected = false,
    offline = false
  const resources: boolean[] = []
  const attempt = t.mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(input)
    if (!['notion.fixture.invalid', 'plaud.fixture.invalid'].includes(url.hostname)) {
      requests.push('unexpected')
      throw Error('Offline only')
    }
    const root = url.origin
    const headers = new Headers(init.headers)
    const rpc = url.pathname === '/mcp' && init.method === 'POST' ? JSON.parse(String(init.body)) : undefined
    requests.push(rpc?.method ?? url.pathname)
    if (offline) throw Error('Fixture service offline')
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json({ resource: root + '/mcp', authorization_servers: [root] })
    if (url.pathname === '/.well-known/oauth-authorization-server')
      return Response.json({
        issuer: root,
        authorization_endpoint: root + '/authorize',
        token_endpoint: root + '/token',
        registration_endpoint: root + '/register',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none']
      })
    if (url.pathname === '/register')
      return Response.json({ ...JSON.parse(String(init.body)), client_id: 'fixture' }, { status: 201 })
    if (url.pathname === '/token') {
      const params = new URLSearchParams(String(init.body))
      const targets = params.getAll('resource')
      resources.push(targets.length === 1 && targets[0] === root + '/mcp')
      if (!params.get('code_verifier') || params.get('code') !== 'mock-code')
        throw Error('Invalid fixture exchange')
      return Response.json({ access_token: 'synthetic-only', token_type: 'Bearer', expires_in: 3600 })
    }
    if (url.pathname !== '/mcp') throw Error('Unexpected fixture request')
    if (!headers.has('authorization') || rejected)
      return new Response(null, {
        status: 401,
        headers: {
          'www-authenticate':
            'Bearer resource_metadata="' + root + '/.well-known/oauth-protected-resource/mcp"'
        }
      })
    if (headers.get('authorization') !== 'Bearer synthetic-only') throw Error('Unexpected authorization')
    if (!rpc) return new Response(null, { status: 405 })
    if (rpc.id === undefined) return new Response(null, { status: 202 })
    if (rpc.method === 'server/discover')
      return Response.json({
        jsonrpc: '2.0',
        id: rpc.id,
        error: { code: -32601, message: 'Method not found' }
      })
    const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: rpc.id, result })
    if (rpc.method === 'initialize')
      return reply({
        protocolVersion: rpc.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1' }
      })
    if (rpc.method === 'tools/list')
      return reply({
        tools: [
          {
            name: 'read_note',
            description: 'Read the fixture note',
            inputSchema: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id']
            }
          }
        ]
      })
    if (rpc.method === 'tools/call' && rpc.params.name === 'read_note' && rpc.params.arguments.id === 'known')
      return reply({ content: [{ type: 'text', text: 'The synthetic note' }] })
    throw Error('Unexpected fixture call')
  })
  ctx.provide('tools', {
    register(tool: { name: string }) {
      tools.set(tool.name, tool)
      return () => {
        tools.delete(tool.name)
      }
    }
  })
  const channel = await mountCredentials?.(ctx)
  if (!channel)
    ctx.provide('credentials', {
      describeRecord: async (key: string) => ({ configured: disk.records.has(key) }),
      readRecord: async (key: string) => disk.records.get(key),
      modifyRecord: async (key: string, update: (record: unknown) => Promise<unknown>) => {
        const record = await update(disk.records.get(key))
        disk.records.set(key, record)
        ctx.emit('credentials/record-updated', key)
        return record
      },
      deleteRecord: async (key: string) => {
        disk.records.delete(key)
        ctx.emit('credentials/record-updated', key)
      }
    })
  ctx.provide('webServer', { getOrigin: () => 'http://127.0.0.1:17001' })
  ctx.provide('pluginManager', {})
  const fibers = new Map<string, any>()
  async function mount(options: any) {
    const fiber = ctx.plugin(row, options.config)
    await fiber.await()
    fibers.set(options.id, fiber)
  }
  ctx.provide('configEditor', {
    configuration: () =>
      [...disk.profile.values()].map(options => ({
        inserted: true,
        entry: { options, fiber: fibers.get(options.id) }
      })),
    async insert(options: any) {
      await mount(options)
      disk.profile.set(options.id, options)
    }
  })
  await ctx.plugin(AuthorizationService).await()
  await ctx.plugin(Manager, { servers }).await()
  await ctx.plugin(Connectors).await()
  for (const options of disk.profile.values()) await mount(options)
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await ctx.fiber.dispose()
    channel?.stop()
    attempt.mock.restore()
  }
  t.after(close)
  const manager = ctx.get('mcpManager')
  const connectors = ctx.get('connectors')
  const status = (name: string) => manager.list().find((r: { name: string }) => r.name === name)
  async function callback(url: URL) {
    let status = 404
    const res = {
      writeHead(code: number) {
        status = code
        return { end() {} }
      }
    }
    await ctx.waterfall(
      'webserver/request',
      {
        url: url.pathname + url.search,
        headers: { host: url.host },
        method: 'GET'
      },
      res,
      async () => {}
    )
    return status
  }
  return {
    ctx,
    manager,
    connectors,
    tools,
    requests,
    status,
    disk,
    close,
    callback,
    resources,
    offline: (value = true) => {
      offline = value
    },
    reject: (value = true) => {
      rejected = value
    }
  }
}

test('a configured disabled MCP still owns its exact name with no transport', async t => {
  const f = await host(t, storage(), { notion: { ...entry('notion'), enabled: false } })
  assert.equal(f.status('notion').status.state, 'disabled')
  assert.throws(() => f.manager.register('notion', entry('notion')), /already configured or registered/)
  assert.equal(f.requests.length, 0)
})

test('native custom MCP saves are revision bound and do not auto-authorize', async t => {
  const f = await host(t)
  const { revision } = await f.connectors.list()
  const save = () => f.connectors.saveServer(draft('notion'), revision)
  const replies = await Promise.allSettled([save(), save()])
  assert.equal(replies[0].status, 'fulfilled')
  assert.equal(replies[1].status, 'rejected')
  await until(() => f.status('notion')?.status.state === 'waiting-authorization')
  assert.throws(() => f.manager.register('notion', entry('notion')), /already configured or registered/)
  assert.equal(f.disk.profile.size, 1)
  const now = await f.connectors.list()
  assert.equal(now.servers[0].state, 'on')
  await assert.rejects(f.connectors.saveServer({ ...draft('notion'), url: draft('plaud').url }, now.revision))
  assert.deepEqual(await f.connectors.list(), now)
  assert.equal(f.requests.length, 0)
  assert.equal(f.disk.records.size, 0)
})

type Fixture = Awaited<ReturnType<typeof host>>
async function authorize(f: Fixture, name: string) {
  const attempt = await f.manager.startAuthorization(name)
  const duplicate = await f.manager.startAuthorization(name)
  assert.equal(attempt.id, duplicate.id)
  await until(() => f.status(name)?.authorization?.phase !== 'starting')
  assert.equal(f.status(name)?.authorization?.phase, 'waiting-browser', f.requests.join(','))
  const consent = new URL(f.status(name).authorization.authorizationUrl)
  assert.deepEqual(consent.searchParams.getAll('resource'), [draft(name).url])
  assert.equal(consent.searchParams.get('code_challenge_method'), 'S256')
  const url = new URL(consent.searchParams.get('redirect_uri')!)
  assert.equal(url.origin, 'http://127.0.0.1:17001')
  url.searchParams.set('state', 'wrong')
  url.searchParams.set('code', 'mock-code')
  assert.equal(await f.callback(url), 400)
  url.searchParams.set('state', consent.searchParams.get('state')!)
  return { url, attempt }
}

for (const mode of ['legacy', 'unavailable', 'stale']) {
  test('protected MCP ' + mode + ' gives only safe reasons to the two connector error surfaces', async t => {
    const p = await mcpFixture(t)
    const reason =
      mode === 'legacy'
        ? 'AG_MCP_LEGACY_CONFLICT'
        : mode === 'stale'
          ? 'AG_MCP_STALE'
          : 'AG_MCP_PROTECTION_UNAVAILABLE'
    if (mode === 'legacy')
      await writeFile(
        join(p.root, '.credentials.yaml'),
        JSON.stringify({
          version: 1,
          records: { 'mcp-client/notion': { kind: 'grant', payload: { value: 'fixture-private' } } }
        }),
        { mode: 0o600 }
      )
    p.crypto.available = mode !== 'unavailable'
    const f = await host(t, storage(), {}, ctx =>
      p.mount(
        ctx,
        p.store().mcpScope('personal', '1', () => mode !== 'stale')
      )
    )
    await f.connectors.saveServer(draft('notion'), (await f.connectors.list()).revision)
    await until(() => !!f.status('notion')?.status.lastError)
    const safe = (message: string) => {
      assert.ok(
        !/fixture-private|synthetic-only|access_token|client_id|mcp-client\/|\/mcp\?|fixture.invalid/i.test(
          message
        )
      )
      assert.ok(message.includes(reason), 'safe marker missing')
    }
    safe(f.status('notion').status.lastError)
    assert.equal(f.requests.length, 0)
    await f.manager.startAuthorization('notion')
    await until(() => f.status('notion').authorization?.phase === 'failed')
    safe(f.status('notion').authorization.lastError)
    assert.ok(f.ctx.logger.buffer.length > 0)
    assert.ok(
      !/fixture-private|synthetic-only|access_token|client_id|mcp-client\/|fixture.invalid/.test(
        JSON.stringify(f.ctx.logger.buffer)
      )
    )
    assert.ok(!f.requests.includes('/token') && !f.requests.includes('/register'))
    assert.equal(f.tools.size, 0)
    await f.close()
    assert.ok(!/fixture-private|synthetic-only|notion|fixture.invalid/.test(JSON.stringify(p.wire)))
  })
}

test('protected MCP reopens an encrypted disk profile and retains a real sign-out across contexts', async t => {
  const p = await mcpFixture(t)
  const f = await host(t, storage(), {}, p.mount)
  await f.connectors.saveServer(draft('notion'), (await f.connectors.list()).revision)
  await until(() => f.status('notion')?.status.state === 'waiting-authorization')
  const profile = join(p.root, 'profile.json')
  await writeFile(profile, JSON.stringify([...f.disk.profile]))
  const { url } = await authorize(f, 'notion')
  assert.equal(await f.callback(url), 200)
  await until(() => ['authorized', 'failed'].includes(f.status('notion')?.authorization?.phase))
  assert.equal(f.status('notion').authorization.phase, 'authorized')
  await until(() => f.status('notion')?.status.state === 'connected')
  await f.close()
  const files = await p.files()
  assert.equal(files.length, 1)
  const hidden = (v: string) => !/synthetic-only|mcp-client|notion|client_id|access_token/.test(v)
  assert.ok(hidden((await readFile(files[0])).toString()))
  assert.ok(p.wire.length > 4 && p.wire.every(hidden))
  const reopen = async () => {
    const d = storage()
    d.profile = new Map(JSON.parse(await readFile(profile, 'utf8')))
    return host(t, d, {}, p.mount)
  }
  const next = await reopen()
  await until(() => next.status('notion')?.status.state === 'connected')
  assert.equal(next.tools.size, 1)
  assert.ok(!next.requests.some(r => r === '/token' || r === '/register' || r === 'tools/call'))
  assert.ok(hidden(JSON.stringify(next.ctx.logger.buffer)))
  await next.manager.signOut('notion')
  await until(() => next.status('notion')?.status.state === 'waiting-authorization')
  await next.close()
  const cleared = await reopen()
  await until(() => cleared.status('notion')?.status.state === 'waiting-authorization')
  assert.equal(cleared.tools.size, 0)
  assert.equal(cleared.requests.length, 0)
  await cleared.close()
  assert.ok(p.wire.every(hidden))
})

for (const name of ['notion', 'plaud']) {
  test(
    name + ' remote OAuth accepts one browser return and restores only its own synthetic tool',
    async t => {
      const f = await host(t)
      await f.connectors.saveServer(draft(name), (await f.connectors.list()).revision)
      await until(() => f.status(name)?.status.state === 'waiting-authorization')
      assert.equal(f.requests.length, 0)
      const { url } = await authorize(f, name)
      assert.equal(await f.callback(url), 200)
      assert.ok([404, 410].includes(await f.callback(url)))
      await until(() => ['authorized', 'failed'].includes(f.status(name)?.authorization?.phase))
      assert.equal(f.status(name).authorization.phase, 'authorized', f.requests.join(','))
      assert.deepEqual(f.resources, [true])
      assert.equal(f.requests.filter(r => r === '/token').length, 1)
      await until(() =>
        ['connected', 'failed', 'disconnected', 'reconnecting'].includes(f.status(name)?.status.state)
      )
      assert.equal(f.status(name).status.state, 'connected', f.requests.join(','))
      for (const other of [entry(name), { ...entry(name), url: 'https://elsewhere.fixture.invalid/mcp' }])
        assert.throws(() => f.manager.register(name, other), /already configured or registered/)
      const tool = 'mcp__' + name + '__read_note'
      assert.deepEqual([...f.tools.keys()], [tool])
      const result = await f.tools
        .get(tool)
        .execute({ id: 'known' }, { signal: new AbortController().signal })
      assert.match(JSON.stringify(result), /The synthetic note/)
      assert.equal(f.requests.filter(r => r === 'tools/call').length, 1)
      await f.close()
      const next = await host(t, f.disk)
      await until(() => next.status(name)?.status.state === 'connected')
      assert.deepEqual([...next.tools.keys()], [tool])
      assert.ok(!next.requests.some(r => r === '/token' || r === '/register' || r === 'tools/call'))
      await next.manager.signOut(name)
      await until(() => next.status(name)?.status.state === 'waiting-authorization')
      assert.equal(next.tools.size, 0)
      assert.equal(next.disk.profile.size, 1)
      const retry = await authorize(next, name)
      await next.manager.cancelAuthorization(name, retry.attempt.id)
      assert.equal(await next.callback(retry.url), 404)
      assert.equal(next.requests.filter(r => r === '/token').length, 0)
    }
  )
}

test('MCP discovery outage and browser timeout never redirect a grant or retry without a gesture', async t => {
  const f = await host(t)
  f.manager.register('plaud', {
    ...entry('plaud'),
    oauth: {
      ...entry('plaud').oauth,
      authorizationTimeoutMs: 120
    }
  })
  await until(() => f.status('plaud')?.status.state === 'waiting-authorization')
  f.offline()
  await f.manager.startAuthorization('plaud')
  await until(() => f.status('plaud')?.authorization?.phase === 'failed')
  assert.equal(f.tools.size, 0)
  assert.equal(f.resources.length, 0)
  f.offline(false)
  const cancelled = await authorize(f, 'plaud')
  await f.manager.cancelAuthorization('plaud', cancelled.attempt.id)
  assert.equal(await f.callback(cancelled.url), 404)
  assert.equal(f.resources.length, 0)
  const first = await authorize(f, 'plaud')
  await new Promise<void>(resolve => setTimeout(resolve, 160))
  await until(() => f.status('plaud')?.authorization?.phase === 'failed')
  assert.equal(await f.callback(first.url), 404)
  assert.equal(f.resources.length, 0)
  const again = await authorize(f, 'plaud')
  assert.equal(await f.callback(again.url), 200)
  await until(() => f.status('plaud')?.status.state === 'connected')
  assert.deepEqual(f.resources, [true])
  assert.equal(f.requests.filter(r => r === 'tools/call').length, 0)
})

test('a failed duplicate does not own the server or its disposer, and closing drains before remount', async t => {
  const f = await host(t)
  const first = f.manager.register('notion', entry('notion'))
  await until(() => f.status('notion')?.status.state === 'waiting-authorization')
  const previous = await authorize(f, 'notion')
  for (let n = 0; n < 2; n++) {
    assert.throws(() => f.manager.register('notion', entry('notion')), /already configured or registered/)
    assert.equal(f.status('notion').authorization.id, previous.attempt.id)
  }
  first()
  await until(() => !f.status('notion'))
  assert.equal(await f.callback(previous.url), 404)
  const next = f.manager.register('notion', entry('notion'))
  await until(() => f.status('notion')?.status.state === 'waiting-authorization')
  first()
  assert.equal(f.status('notion').configured, true)
  next()
  assert.equal(f.requests.filter(r => r === '/token').length, 0)
})

test('same name with a different endpoint cannot read a protected OAuth grant', async t => {
  const p = await mcpFixture(t)
  const f = await host(t, storage(), {}, p.mount)
  const off = f.manager.register('notion', entry('notion'))
  await until(() => f.status('notion')?.status.state === 'waiting-authorization')
  assert.equal(await f.callback((await authorize(f, 'notion')).url), 200)
  await until(() => f.status('notion')?.status.state === 'connected')
  off()
  await until(() => !f.status('notion'))
  const before = f.requests.length
  f.manager.register('notion', { ...entry('notion'), url: draft('plaud').url })
  await until(() => f.status('notion')?.status.state === 'waiting-authorization')
  assert.equal(f.status('notion').status.reason, 'binding')
  assert.equal(f.tools.size, 0)
  assert.equal(f.requests.length, before)
})

test('a denied remote call needs reauthorization and never replays the call', async t => {
  const p = await mcpFixture(t)
  const f = await host(t, storage(), {}, p.mount)
  f.manager.register('plaud', entry('plaud'))
  await until(() => f.status('plaud')?.status.state === 'waiting-authorization')
  assert.equal(await f.callback((await authorize(f, 'plaud')).url), 200)
  await until(() => f.status('plaud')?.status.state === 'connected')
  f.reject()
  await assert.rejects(
    f.tools.get('mcp__plaud__read_note').execute({ id: 'known' }, { signal: new AbortController().signal })
  )
  await until(() => f.status('plaud')?.status.state === 'waiting-authorization')
  assert.equal(f.requests.filter(r => r === 'tools/call').length, 1)
  assert.equal(f.requests.filter(r => r === '/token').length, 1)
  assert.equal(f.tools.size, 0)
  assert.throws(() => f.manager.register('plaud', entry('plaud')), /already configured or registered/)
  f.reject(false)
  const again = await authorize(f, 'plaud')
  assert.equal(await f.callback(again.url), 200)
  await until(() => f.status('plaud')?.status.state === 'connected')
  assert.equal(f.requests.filter(r => r === 'tools/call').length, 1)
  assert.equal(f.requests.filter(r => r === '/token').length, 2)
  assert.deepEqual([...f.tools.keys()], ['mcp__plaud__read_note'])
})

test('an existing grant survives a declined change without authorizing another server', async t => {
  const f = await host(t)
  await f.connectors.saveServer(draft('notion'), (await f.connectors.list()).revision)
  await until(() => f.status('notion')?.status.state === 'waiting-authorization')
  assert.equal(await f.callback((await authorize(f, 'notion')).url), 200)
  await until(() => f.status('notion')?.status.state === 'connected')
  const { url } = await authorize(f, 'notion')
  url.searchParams.delete('code')
  url.searchParams.set('error', 'access_denied')
  assert.equal(await f.callback(url), 200)
  await until(() => f.status('notion').authorization?.phase === 'cancelled')
  assert.equal(f.status('notion').status.state, 'connected')
  assert.equal(f.requests.filter(r => r === '/token').length, 1)
  assert.deepEqual([...f.tools.keys()], ['mcp__notion__read_note'])
  assert.throws(() => f.manager.register('other', entry('notion')), /credentialKey is already assigned/)
  assert.equal(f.status('other'), undefined)
})
