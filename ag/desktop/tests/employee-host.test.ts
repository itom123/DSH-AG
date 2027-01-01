// Synthetic IPC and signed-view boundaries. No Electron process, listener or remote account.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { employeeCatalog, nativeGroups, type HostConfig, type NativeWindow } from '../src/main/native.ts'
import type { EmployeeRoute } from '../src/main/managed/route.ts'
import { Product } from '../src/main/product.ts'
import { type Model } from '../src/shared.ts'
import { rejects } from './fixture.ts'

type Message = Record<string, unknown>
const groupId = 31
const model = 'synthetic-chat'
const row: Model = { id: model, images: false, priceText: 'fixture price' }
const turn = () => new Promise<void>(resolve => setImmediate(resolve))

function assignment(rows: Model[] = [row]) {
  const gate = new AbortController()
  const route = {
    employeeRoute: true,
    groupId,
    group: 'Group',
    catalogVersion: 1,
    get routeRevision() {
      return String(this.catalogVersion)
    },
    deadline: 100,
    now: 1,
    reviewGuard() {
      const { catalogVersion, deadline } = this
      return () => !gate.signal.aborted && this.catalogVersion === catalogVersion && this.now < deadline
    },
    rows,
    policy: { mode: 'normal', maxRetries: 0 },
    signal: gate.signal,
    check: () => gate.signal.throwIfAborted(),
    wallets: () => [{ groupId, group: 'Group' }],
    models: async () => assert.fail('refreshable graph lookup'),
    reviewedModels: (): Model[] => route.rows,
    imageAccess: (id: number) => (id === groupId ? ['picture'] : undefined),
    refreshCatalog: async () => {},
    syncCatalog: async () => {}
  }
  const connection = route as unknown as EmployeeRoute
  const config: HostConfig = {
    connection,
    group: groupId,
    groups: [{ id: groupId, models: [{ id: 'ignored', images: true }] }],
    model,
    runtime: { node: '', worker: '', scratch: '' },
    directory: '',
    workspace: '',
    onUsage() {},
    onExit() {}
  }
  const catalog = employeeCatalog(connection, gate.signal)
  const initial = catalog.initial(model)
  return { gate, route, config, catalog, initial }
}

test('only the exact assignment reaches the unprefixed chat route and no rate enters Host config', () => {
  const { config, route, initial } = assignment()
  const groups = nativeGroups(config)
  assert.deepEqual([...groups.keys()], ['/v1/chat/completions'])
  const entry = groups.get('/v1/chat/completions')!
  assert.equal(entry.provider, 'ag-31')
  assert.deepEqual(entry.models, [{ id: model, images: false }])
  assert.deepEqual(initial.models, entry.models)
  assert.throws(() => nativeGroups({ ...config, groups: [...config.groups, ...config.groups] }))
  assert.throws(() => nativeGroups({ ...config, group: 32 }))
  assert.throws(() => nativeGroups({ ...config, model: 'ignored' }))
  route.catalogVersion++
  assert.equal(entry.current(), false)
})

function bridge(t: TestContext, models: Model[] = [row]) {
  const f = assignment(models)
  const { config, route, catalog, initial } = f
  Object.defineProperty(route, 'session', { get: () => assert.fail('personal session read') })
  const profiles: unknown[] = []
  const sent: Message[] = []
  const listeners = new Set<(id: number) => void>()
  let exits = 0
  config.onExit = () => {
    exits++
  }
  config.watchCatalog = listener => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  const change = (rows = [row]) => {
    route.rows = rows
    route.catalogVersion++
    for (const listener of listeners) listener(groupId)
    return sent.at(-1)!
  }
  const bench = {
    employee: true,
    state: {},
    product: () => ({
      employee: true,
      catalogSequence: route.catalogVersion,
      groups: [
        {
          groupId,
          group: route.group,
          linked: true,
          stale: !route.rows.length,
          validUntil: route.deadline
        }
      ],
      catalogs: { [groupId]: route.rows }
    }),
    nativeSettings: async () => ({
      graph: {
        ...(models.length > 1 ? { separate: true } : {}),
        nodes: models.map((m, i) => ({
          id: i ? 'a' + i : 'a',
          label: 'a',
          instruction: 'work',
          model: m.id,
          wallet: groupId,
          x: 0,
          y: 0
        })),
        links: []
      }
    })
  }
  let receive!: (message: Message) => void
  const proc = {
    connected: true,
    send(message: Message, done: () => void) {
      sent.push(message)
      done()
    }
  }
  const host = {
    employeeCatalog: catalog,
    attachChannel(channel: { reviewGraph?: unknown; attach(p: typeof proc): typeof receive }) {
      assert.equal(channel.reviewGraph, undefined)
      receive = channel.attach(proc)
      return () => {}
    },
    updateGroup: () => assert.fail('personal publication')
  }
  const product = new Product(
    config,
    '',
    bench as unknown as ConstructorParameters<typeof Product>[2],
    host as unknown as NativeWindow,
    (channel, value) => {
      if (channel === 'ag:profile') profiles.push(value)
    },
    () => assert.fail('personal archive'),
    undefined,
    {} as ConstructorParameters<typeof Product>[7]
  )
  t.after(product.dispose)
  const acknowledge = (message: Message, extra: Message = {}) => {
    assert.equal(message.type, 'ag:employee-catalog')
    const { version, provider } = message.record as Message
    receive({
      type: 'ag:result',
      id: message.id,
      provider,
      version,
      receipt: createHmac('sha256', initial.catalogKey)
        .update(JSON.stringify(['accepted', message.tag]))
        .digest('hex'),
      ...extra
    })
  }
  return {
    ...f,
    bench,
    profiles,
    product,
    listeners,
    sent,
    change,
    receive,
    acknowledge,
    exits: () => exits
  }
}

test('only a live signed acknowledgement publishes and opens dispatch, including withdrawal', async t => {
  const f = bridge(t)
  assert.equal(f.listeners.size, 1)
  const old = f.change()
  assert.equal(f.catalog.current(), false)
  assert.ok(!JSON.stringify(old).includes(f.initial.catalogKey))
  const withdrawn = f.change([])
  assert.deepEqual((withdrawn.record as Message).models, [])
  assert.equal((withdrawn.record as Message).generation, undefined)
  f.acknowledge(old)
  await turn()
  assert.equal(f.exits(), 0)
  assert.deepEqual(f.profiles, [])
  assert.equal(f.catalog.current(), false)
  const pending = f.product.request('profile')
  f.acknowledge(withdrawn)
  assert.deepEqual(await pending, { result: f.profiles[0] })
  assert.equal(f.profiles.length, 1)
  const restored = f.change()
  f.acknowledge(restored)
  await turn()
  assert.equal(f.catalog.current(), true)
  assert.equal(f.profiles.length, 2)
  const late = f.change()
  f.acknowledge(late)
  f.gate.abort()
  await turn()
  assert.equal(f.catalog.current(), false)
  assert.equal(f.listeners.size, 0)
  assert.equal(f.profiles.length, 2)
  assert.ok('error' in (await f.product.request('profile')))
})

test('a guessed receipt fails closed and retires the affected workspace', async t => {
  const f = bridge(t)
  f.acknowledge(f.change(), { receipt: 'invalid' })
  await turn()
  assert.equal(f.exits(), 1)
  assert.equal(f.catalog.current(), false)
  assert.deepEqual(f.profiles, [])
})

test('renewed terms publish without enabling legacy execution', async t => {
  const f = bridge(t)
  f.route.deadline = 200
  for (const listener of f.listeners) listener(groupId)
  assert.equal(f.receive({ type: 'ag:execute', id: 'cmd', session: 's' }), false)
  await turn()
  assert.equal(f.profiles.length, 1)
  assert.equal((f.profiles[0] as { groups: Message[] }).groups[0].validUntil, 200)
  assert.equal(
    f.sent.some(m => m.type === 'ag:stage'),
    false
  )
})

test('renderer cannot supply a scope, offline gate, credential or personal operation', async t => {
  const f = bridge(t)
  let reads = 0
  f.route.refreshCatalog = async () => {
    reads++
  }
  f.route.syncCatalog = async () => {
    reads++
  }
  for (const op of [
    'offline',
    'connect',
    'default',
    'tuning',
    'tools',
    'localImport',
    'localSources',
    'environment',
    'renewImages',
    'chooseRenewal',
    'logout',
    'archive',
    'sidebarUsage',
    'employee:input',
    'ag:action'
  ])
    assert.ok('error' in (await f.product.request(op, { group: groupId })), op)
  for (const value of [undefined, {}, groupId, { group: groupId }, { group: 32 }])
    assert.ok('error' in (await f.product.request('refreshModels', value)))
  assert.ok('error' in (await f.product.request('profile', { group: groupId })))
  assert.ok('error' in (await f.product.request('verifyModels', { group: groupId })))
  assert.ok('error' in (await f.product.request('rememberModel', { group: groupId, keyId: 1 })))
  assert.equal(reads, 0)
  assert.ok('result' in (await f.product.request('refreshModels')))
  assert.equal(reads, 1)
  assert.deepEqual(await f.product.request('unsent', { id: 'a' }), { result: '' })
})

test('lazy streams attribute concurrent calls only to their own local POST and cannot resend', async t => {
  const { employeeDispatch } = await import(new URL('../runtime/ag-ui/gateway.mjs', import.meta.url).href)
  const f = assignment()
  const origin = 'http://127.0.0.1:9'
  const dispatch = employeeDispatch(origin, (kind: string, value: unknown) =>
    createHmac('sha256', f.initial.catalogKey)
      .update(JSON.stringify([kind, value]))
      .digest('hex')
  )
  const original = async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers)
    assert.equal(headers.has('x-ag-graph-stage'), false)
    return headers.get('x-ag-dispatch')
  }
  const local = { fetch: original }
  const dispose = dispatch.install(local)
  t.after(dispose)
  const id = '00000000-0000-4000-8000-000000000001'
  const unbind = f.catalog.bindStage(id, selected => selected === model)
  const call = (path = '/v1/chat/completions') => local.fetch(origin + path, { method: 'POST' })
  const stream = (stage: string) =>
    dispatch.stream(
      { group: groupId, stage, version: f.initial.revision, model, current: () => true },
      async function* () {
        await turn()
        assert.equal(await call('/unrelated'), null)
        yield await call()
        await assert.rejects(call(), /MANAGED_MODEL_UNAVAILABLE/)
      }
    )
  const a = stream(id),
    b = stream('-')
  const [graph, chat] = await Promise.all([a.next(), b.next()])
  const first = f.catalog.claim([graph.value], model)
  const other = f.catalog.claim([chat.value], model)
  assert.ok(first && other)
  assert.ok(!graph.value.includes(model) && !chat.value.includes(model))
  assert.equal(assignment().catalog.claim([chat.value], model), undefined)
  unbind()
  assert.equal(first(), false)
  assert.equal(other(), true)
  assert.equal((await a.next()).done, true)
  assert.equal((await b.next()).done, true)
  assert.equal(await call(), null)
  dispose()
  assert.equal(local.fetch, original)
})

test('acknowledgements cannot be replayed on another launch of the same group', () => {
  const a = assignment()
  const b = assignment()
  a.route.catalogVersion++
  b.route.catalogVersion++
  const update = a.catalog.prepare()
  const other = b.catalog.prepare()
  assert.notEqual(update.message.tag, other.message.tag)
  const { provider, version } = update.message.record
  const reply = {
    provider,
    version,
    receipt: createHmac('sha256', a.initial.catalogKey)
      .update(JSON.stringify(['accepted', update.message.tag]))
      .digest('hex')
  }
  assert.throws(() => other.accept(reply), rejects('catalogChanged'))
  update.accept(reply)
  assert.throws(() => update.accept(reply), rejects('catalogChanged'))
})

test('Host accepts only its signed replacements and withdrawals, with no automatic retry', async t => {
  const { gateway } = await import(new URL('../runtime/ag-ui/gateway.mjs', import.meta.url).href)
  const f = assignment()
  const profiles: Message[] = []
  const events: string[] = []
  const hooks = new Map<string, (...args: unknown[]) => unknown>()
  const sessionEvents: ((...args: unknown[]) => unknown)[] = []
  const cleanup: (() => void)[] = []
  const before = new Set(process.listeners('message'))
  const session = { id: 's' }
  const noop = () => {}
  const inert: any = new Proxy(noop, {
    get: (_, key) => (key === 'then' ? undefined : inert),
    apply: () => inert
  })
  const ctx = new Proxy(
    {
      get: noop,
      sessions: new Map([[session.id, session]]),
      emit: (name: string) => events.push(name),
      effect: (setup: () => () => void) => cleanup.push(setup()),
      on(name: string, callback: (...args: unknown[]) => unknown, flags?: { prepend?: boolean }) {
        if (name === 'session/event') sessionEvents.push(callback)
        if (flags?.prepend || !hooks.has(name)) hooks.set(name, callback)
        return noop
      },
      piAiProviders: {
        register(provider: string, profile: Message) {
          assert.equal(provider, 'ag-31')
          profiles.push(profile)
          return Object.assign(() => events.push('withdrawn'), {
            replace: (next: Message) => profiles.push(next)
          })
        }
      }
    },
    { get: (target, key) => Reflect.get(target, key) ?? inert }
  )
  const restore = globalThis.fetch
  let posts = 0
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:9/v1/chat/completions')
    const header = new Headers(init?.headers).get('x-ag-dispatch')!
    const permit = f.catalog.claim([header], model)
    assert.ok(permit?.())
    assert.equal(f.catalog.claim([header], model), undefined)
    posts++
    return new Response('ok')
  }
  t.after(() => {
    for (const close of cleanup) close()
    globalThis.fetch = restore
  })
  gateway('http://127.0.0.1:9', [f.initial], 'fixture', 'en').apply(ctx)
  assert.equal(hooks.has('llm-pi-ai/request-headers'), false)
  const receive = process.listeners('message').find(fn => !before.has(fn)) as (event: unknown) => void
  assert.ok(receive)
  receive({ type: 'ag:connected', language: 'en' })
  assert.equal(profiles[0].baseURL, 'http://127.0.0.1:9/v1')
  assert.deepEqual(profiles[0].retryPolicy, { mode: 'normal', maxRetries: 0 })
  assert.ok(!JSON.stringify(profiles).includes(f.initial.catalogKey))
  const options = { sessionId: 's', provider: 'ag-31', model }
  const next = () => 'sent'
  const stream = (args = options) => hooks.get('llm/stream')!(args, next)
  assert.equal(stream(), 'sent')
  assert.throws(() => stream({ ...options, provider: 'ag-32' }))
  const lazy = () =>
    hooks.get('llm/stream')!(options, async function* () {
      yield await fetch('http://127.0.0.1:9/v1/chat/completions', { method: 'POST' })
    }) as AsyncGenerator<Response>
  const crossing = lazy()
  const added = { ...row, id: 'extra-model' }
  f.route.catalogVersion++
  Object.defineProperty(f.route, 'routeRevision', { configurable: true, value: f.initial.revision })
  f.route.rows = [row, added]
  const update = f.catalog.prepare()
  receive(update.message)
  assert.equal(f.catalog.current(), false)
  assert.equal(f.catalog.admitted(), true)
  const { provider, version } = update.message.record
  update.accept({
    provider,
    version,
    receipt: createHmac('sha256', f.initial.catalogKey)
      .update(JSON.stringify(['accepted', update.message.tag]))
      .digest('hex')
  })
  assert.equal((await crossing.next()).value.status, 200)
  assert.equal(posts, 1)
  const obsolete = lazy()
  Object.defineProperty(f.route, 'routeRevision', { get: () => String(f.route.catalogVersion) })
  assert.equal(
    await hooks.get('agent/request-finish')!(
      {
        config: { provider: 'ag-31' },
        agent: { session },
        reason: { kind: 'error', failure: { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 5 } }
      },
      next
    ),
    undefined
  )
  f.route.catalogVersion++
  f.route.rows = [{ ...row, label: 'New' }]
  const message = f.catalog.prepare().message
  receive({ type: 'ag:route', route: message.record })
  receive({ ...message, record: { ...message.record, provider: 'ag-32' } })
  receive({ ...message, record: { ...message.record, models: [] } })
  receive({ ...message, tag: 'wrong' })
  assert.equal(profiles.length, 2)
  assert.equal(events.includes('withdrawn'), false)
  receive(message)
  assert.equal(profiles.length, 3)
  await assert.rejects(obsolete.next(), /MANAGED_MODEL_UNAVAILABLE/)
  assert.equal(posts, 1)
  assert.ok(events.includes('llm/models-updated'))
  assert.throws(() => stream())
  for (const notify of sessionEvents)
    notify(session, { type: 'user/message', data: { source: { kind: 'user' } } })
  assert.throws(() => stream())
  const input = { id: 'fresh', role: 'user', source: { kind: 'user', rpcId: 'reviewed' } }
  const agent = { session, model: { current: () => options } }
  const signal = new AbortController().signal
  hooks.get('agent/inbox/inserted')!({ agent, message: input })
  for (const notify of sessionEvents) notify(session, { type: 'turn/start', data: { turn: 2 } })
  hooks.get('agent/inbox/claimed')!({ agent, message: input, turn: 2 })
  for (const notify of sessionEvents) notify(session, { type: 'step/start', data: { turn: 2, step: 1 } })
  hooks.get('agent/request')!({ agent, turn: 2, step: 1, signal }, next)
  Object.assign(options, { signal, messages: [input] })
  assert.equal(stream(), 'sent')
  f.route.catalogVersion++
  f.route.rows = []
  receive(f.catalog.prepare().message)
  assert.ok(events.includes('withdrawn'))
  receive(message)
  assert.equal(profiles.length, 3)
  assert.throws(() => stream())
})

test('managed refusals strip diagnostics without losing the local auto-review token report', async () => {
  const { plainRefusals } = await import(new URL('../runtime/ag-ui/retry.mjs', import.meta.url).href)
  const seen: unknown[] = []
  const report = (id: string, count: number | null) => seen.push([id, count])
  const options = { sessionId: 's', purpose: 'auto-review', provider: 'ag-31' }
  const failure = { code: 'RATE_LIMIT', status: 429, message: 'private', providerRetryAfterMs: 10 }
  const chunks = [
    { type: 'usage', usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 } },
    { type: 'finish', reason: { kind: 'error', failure, raw: 'private' } }
  ]
  for await (const chunk of plainRefusals(report, true)(options, () => chunks)) {
    if (chunk.type !== 'finish') continue
    assert.deepEqual(Object.keys(chunk.reason.failure).sort(), ['code', 'message', 'status'])
    assert.doesNotMatch(JSON.stringify(chunk), /private|balance|余额/)
  }
  assert.deepEqual(seen, [['s', 8]])
})
