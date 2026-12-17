// Synthetic IPC and signed-view boundaries. No Electron process, listener or remote account.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import test, { type TestContext } from 'node:test'
import { language, setLanguage, tr } from '../src/i18n.ts'
import { employeeCatalog, nativeGroups, type HostConfig, type NativeWindow } from '../src/main/native.ts'
import type { EmployeeRoute } from '../src/main/managed/route.ts'
import { Product, confirmGraph, type GraphDialog } from '../src/main/product.ts'
import { issues, type Model } from '../src/shared.ts'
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
    get routeRevision() { return String(this.catalogVersion) },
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
    imageAccess: (id: number) => id === groupId ? ['picture'] : undefined,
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
  config.onExit = () => { exits++ }
  config.watchCatalog = listener => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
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
      groups: [{
        groupId, group: route.group, linked: true, stale: !route.rows.length, validUntil: route.deadline
      }],
      catalogs: { [groupId]: route.rows }
    }),
    nativeSettings: async () => ({
      graph: {
        ...(models.length > 1 ? { separate: true } : {}),
        nodes: models.map((m, i) => ({
          id: i ? 'a' + i : 'a', label: 'a', instruction: 'work', model: m.id, wallet: groupId, x: 0, y: 0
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
  const review = {
    accept: async (_review: Parameters<typeof confirmGraph>[0]) => false,
    onReport: () => {}
  }
  const product = new Product(
    config,
    '',
    bench as unknown as ConstructorParameters<typeof Product>[2],
    host as unknown as NativeWindow,
    (channel, value) => {
      if (channel === 'ag:profile') profiles.push(value)
      if (channel === 'ag:run') review.onReport()
    },
    () => assert.fail('personal archive'),
    request => review.accept(request),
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
    ...f, bench, profiles, product, listeners, sent, change, receive, review, acknowledge, exits: () => exits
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
  assert.ok('error' in await f.product.request('profile'))
})

test('a guessed receipt fails closed and retires the affected workspace', async t => {
  const f = bridge(t)
  f.acknowledge(f.change(), { receipt: 'invalid' })
  await turn()
  assert.equal(f.exits(), 1)
  assert.equal(f.catalog.current(), false)
  assert.deepEqual(f.profiles, [])
})

test('renewing the same terms updates the deadline without a Host change or extending a graph review', async t => {
  const f = bridge(t)
  f.review.accept = async () => {
    f.route.deadline = 200
    for (const listener of f.listeners) listener(groupId)
    f.route.now = 101
    return true
  }
  f.receive({ type: 'ag:execute', id: 'cmd', session: 's', text: 'fixture', preset: 'read-only' })
  await turn()
  assert.equal(f.profiles.length, 1)
  assert.equal((f.profiles[0] as { groups: Message[] }).groups[0].validUntil, 200)
  assert.equal(f.sent.some(m => m.type === 'ag:employee-catalog' || m.type === 'ag:stage'), false)
  assert.equal(f.sent.find(m => m.type === 'ag:done')?.error, issues.catalogChanged)
})

test('renderer cannot supply a scope, offline gate, credential or personal operation', async t => {
  const f = bridge(t)
  let reads = 0
  f.route.refreshCatalog = async () => { reads++ }
  f.route.syncCatalog = async () => { reads++ }
  for (const op of [
    'offline', 'connect', 'default', 'tuning', 'tools', 'localImport', 'localSources', 'environment',
    'renewImages', 'chooseRenewal', 'logout', 'archive', 'sidebarUsage', 'employee:input', 'ag:action'
  ])
    assert.ok('error' in await f.product.request(op, { group: groupId }), op)
  for (const value of [undefined, {}, groupId, { group: groupId }, { group: 32 }])
    assert.ok('error' in await f.product.request('refreshModels', value))
  assert.ok('error' in await f.product.request('profile', { group: groupId }))
  assert.ok('error' in await f.product.request('verifyModels', { group: groupId }))
  assert.ok('error' in await f.product.request('rememberModel', { group: groupId, keyId: 1 }))
  assert.equal(reads, 0)
  assert.ok('result' in await f.product.request('refreshModels'))
  assert.equal(reads, 1)
  assert.deepEqual(await f.product.request('unsent', { id: 'a' }), { result: '' })
})

test('replacing signed terms during graph approval never submits a stage', async t => {
  const f = bridge(t)
  let reviews = 0
  f.review.accept = async ({ summary, pages }) => {
    assert.match(summary, /fixture price/)
    assert.match(summary, /shared employee quota|员工共享额度/)
    assert.deepEqual(pages, [])
    reviews++
    f.acknowledge(f.change())
    return true
  }
  f.receive({ type: 'ag:execute', id: 'cmd', session: 's', text: 'fixture', preset: 'read-only' })
  await turn()
  assert.equal(reviews, 1)
  assert.equal(f.sent.some(m => m.type === 'ag:stage'), false)
  assert.equal(f.sent.find(m => m.type === 'ag:done')?.error, issues.catalogChanged)
})

function openPagedReview(t: TestContext) {
  const models: Model[] = Array.from({ length: 9 }, (_, i) => ({
    id: i ? model + '-' + i : model,
    images: false,
    priceText: [row.priceText, tr('费率已隐藏'), undefined, tr('费率随请求而变')][i]
  }))
  // A hidden disclosure must never be reconstructed from a private amount.
  models[1].pricing = {
    status: 'effective',
    currency: 'USD',
    rates: [{ kind: 'request', unit: 'request', amount: '123456789' }]
  }
  models[8].priceText = '0.000000000000000001 USD'
  const f = bridge(t, models)
  const dialogs: GraphDialog[] = []
  const actions = ['查看全部分配', '下一页', '返回摘要', '运行一次']
  f.review.accept = request => confirmGraph(request, async box => {
    dialogs.push(box)
    const action = actions.shift()
    return action ? box.buttons.indexOf(tr(action)) : 0
  })
  const start = () => f.receive({
    type: 'ag:execute', id: 'cmd', session: 's', text: 'fixture', preset: 'read-only', depth: 3, capacity: 2
  })
  const reply = () => {
    const query = f.sent.at(-1)!
    assert.equal(query.type, 'ag:policy')
    assert.deepEqual(Object.keys(query).sort(), ['id', 'session', 'type'])
    f.receive({ type: 'ag:result', id: query.id, policy: { preset: 'read-only', depth: 3, capacity: 2 } })
  }
  return { ...f, dialogs, start, reply }
}

for (const [locale, outcome] of [['zh', 'current'], ['en', 'expired'], ['en', 'replaced']] as const) {
  test('employee pages keep quota and public quotes in ' + locale + ' with ' + outcome + ' approval', async t => {
    const previous = language()
    setLanguage(locale)
    t.after(() => setLanguage(previous))
    const f = openPagedReview(t)
    let reads = 0
    f.route.refreshCatalog = async () => {
      reads++
      if (outcome === 'expired') {
        f.route.deadline = 200
        f.route.now = 101
      }
      if (outcome === 'replaced') f.config.connection = assignment().config.connection
    }
    f.start()
    for (let i = 1; i <= 4; i++) {
      await turn()
      assert.equal(f.dialogs.length, i)
      assert.equal(reads, 0)
      assert.ok(f.sent.every(m => m.type === 'ag:connected' || m.type === 'ag:policy'))
      f.reply()
    }
    await turn()
    const [summary, first, last, again] = f.dialogs
    assert.equal(summary.detail, again.detail)
    for (const box of f.dialogs) {
      assert.ok(box.detail.includes(locale === 'en' ? 'shared employee quota' : '员工共享额度'))
      assert.doesNotMatch(box.detail, /123456789|ag-31|pricing|catalogKey/)
      assert.ok(!box.detail.includes(f.initial.catalogKey))
      assert.equal(box.buttons.includes(tr('运行一次')), box.type === 'question')
      if (box.type === 'info') assert.ok(box.detail.length <= 820)
    }
    for (const rate of ['fixture price', tr('费率已隐藏'), tr('暂无费率'), tr('费率随请求而变')])
      assert.ok(first.detail.includes(rate))
    assert.ok(last.detail.includes('0.000000000000000001 USD'))
    assert.equal(reads, 1)
    assert.equal(f.sent.some(m => m.type === 'ag:stage'), outcome === 'current')
    if (outcome === 'current') {
      await f.product.request('stop', { id: 's', command: 'cmd' })
      await turn()
    } else if (outcome === 'expired') {
      assert.equal(f.sent.find(m => m.type === 'ag:done')?.error, issues.catalogChanged)
    } else {
      assert.equal(f.sent.some(m => m.type === 'ag:done'), false)
    }
    assert.equal(f.product.busy, false)
  })
}

for (const reason of ['stop', 'revocation', 'expiry', 'timeout', 'timeout then stop', 'stop then timeout']) {
  test('employee detail navigation cannot resume after ' + reason, async t => {
    const f = openPagedReview(t)
    const deadline = new AbortController()
    const stop = reason.includes('stop')
    const timedOut = reason.startsWith('timeout')
    if (timedOut || stop) {
      const timeout = AbortSignal.timeout.bind(AbortSignal)
      t.mock.method(AbortSignal, 'timeout', (ms: number) => (ms === 8000 ? deadline.signal : timeout(ms)))
    }
    let reads = 0
    f.route.refreshCatalog = async () => { reads++ }
    f.start()
    await turn()
    f.reply()
    await turn()
    assert.equal(f.dialogs[1].type, 'info')
    await f.product.request('stop', { id: 's', command: 'other' })
    assert.equal(f.dialogs[1].signal.aborted, false)
    // Deliver both causes before the pending policy continuation can run.
    if (timedOut) deadline.abort()
    const stopping = stop ? f.product.request('stop', { id: 's', command: 'cmd' }) : undefined
    if (reason === 'stop then timeout') deadline.abort()
    await stopping
    if (reason === 'revocation') f.gate.abort()
    if (reason === 'expiry') {
      f.route.now = f.route.deadline
      f.reply()
    }
    await turn()
    assert.equal(f.product.busy, false)
    assert.equal(f.dialogs.length, 2)
    assert.equal(reads, 0)
    assert.equal(f.sent.some(m => m.type === 'ag:stage'), false)
    const error = f.sent.find(m => m.type === 'ag:done')?.error
    if (reason === 'expiry') assert.equal(error, issues.catalogChanged)
    if (timedOut) assert.equal(error, issues.timeout)
    else if (stop) assert.equal(error, issues.cancelled)
    assert.equal(f.dialogs[1].signal.aborted, stop || reason === 'revocation')
  })
}

for (const [when, expectedReads] of Object.entries({
  'before preflight': 0,
  'during preflight': 1,
  'during stage lookup': 2,
  'between stages': 2
})) {
  test('employee approval loss blocks further model reads and dispatch ' + when, async t => {
    const f = bridge(t, [row, { ...row, id: 'second' }])
    const profile = t.mock.method(f.bench, 'product')
    const refreshes: unknown[][] = []
    const lookups: unknown[][] = []
    let atDispatch: number | undefined
    f.review.accept = async () => true
    f.route.refreshCatalog = async (...args: unknown[]) => { refreshes.push(args) }
    f.review.onReport = () => {
      atDispatch ??= profile.mock.callCount()
      if (when === 'before preflight') f.route.now = f.route.deadline
    }
    f.route.reviewedModels = (...args: unknown[]) => {
      lookups.push(args)
      if (when === 'during preflight') f.catalog.current = () => false
      if (when === 'during stage lookup' && lookups.length === 2) f.route.now = f.route.deadline
      return f.route.rows
    }
    f.receive({
      type: 'ag:execute', id: 'cmd', session: 's', text: 'fixture', preset: 'read-only', depth: 3, capacity: 2
    })
    await turn()
    if (when === 'between stages') {
      const stage = f.sent.find(m => m.type === 'ag:stage')
      assert.ok(stage)
      f.route.now = f.route.deadline
      f.receive({ type: 'ag:result', id: stage.id, answer: 'accepted' })
      await turn()
    }
    assert.deepEqual(refreshes, [[]])
    assert.equal(lookups.length, expectedReads)
    for (const args of lookups) assert.deepEqual(args.slice(1), [groupId])
    assert.equal(profile.mock.callCount(), atDispatch)
    const submitted = f.sent.filter(m => m.type === 'ag:stage').map(m => m.model)
    assert.deepEqual(submitted, when === 'between stages' ? [model] : [])
    assert.equal(f.sent.find(m => m.type === 'ag:done')?.error, issues.catalogChanged)
  })
}

test('a graph tool continuation checks the original deadline, stage and owning command', async t => {
  const f = bridge(t)
  f.review.accept = async () => true
  f.receive({ type: 'ag:execute', id: 'cmd', session: 's', text: 'fixture', preset: 'read-only' })
  await turn()
  const stage = f.sent.find(m => m.type === 'ag:stage')
  assert.ok(stage)
  const check = (command: string, key = stage.id) => {
    f.receive({ type: 'ag:stage-review', id: 'q', session: 's', command, stage: key })
    return f.sent.at(-1)?.valid
  }
  assert.equal(check('cmd'), true)
  assert.equal(check('other'), false)
  assert.equal(check('cmd', 'other'), false)
  f.route.deadline = 200
  f.route.now = 101
  assert.equal(check('cmd'), false)
  f.receive({ type: 'ag:result', id: stage.id, answer: 'Already delivered' })
  await turn()
  assert.equal(f.sent.find(m => m.type === 'ag:done' && m.id === 'cmd')?.answer, 'Already delivered')
})

test('one graph approval covers fresh debits only until its original deadline or retirement', async t => {
  const f = bridge(t)
  let prompts = 0
  f.review.accept = async () => {
    prompts++
    return true
  }
  f.receive({ type: 'ag:execute', id: 'cmd', session: 's', text: 'fixture', preset: 'read-only' })
  await turn()
  const stage = f.sent.find(m => m.type === 'ag:stage')!
  assert.ok(stage)
  const header = (n: number, id = stage.id, selected = model) => {
    const tag = createHmac('sha256', f.initial.catalogKey)
      .update(JSON.stringify(['dispatch', [groupId, f.initial.revision, n, id, selected]]))
      .digest('hex')
    return [n + '.' + id + '.' + tag]
  }
  const { claim } = f.catalog
  assert.equal(claim(undefined, model), undefined)
  assert.equal(claim([...header(1), ...header(1)], model), undefined)
  assert.equal(claim(header(1), 'other'), undefined)
  assert.equal(claim(header(1), model)?.(), true)
  assert.equal(claim(header(1), model), undefined)
  assert.equal(claim(header(2, stage.id, 'other'), 'other'), undefined)
  const next = claim(header(4), model)!
  const pending = claim(header(3), model)!
  assert.equal(next(), true)
  assert.equal(next(), false)
  f.route.deadline = 200
  f.route.now = 101
  assert.equal(pending(), false)
  assert.equal(claim(header(5), model), undefined)
  // A separate ordinary stream using the same model retains its own scope.
  assert.equal(claim(header(6, '-'), model)?.(), true)
  assert.equal(claim(header(300, '-'), model)?.(), true)
  assert.equal(claim(header(6, '-'), model), undefined)
  f.receive({ type: 'ag:result', id: stage.id, answer: 'accepted before expiry' })
  await turn()
  assert.equal(f.sent.find(m => m.type === 'ag:done' && m.id === 'cmd')?.answer, 'accepted before expiry')
  assert.equal(prompts, 1)
})

for (const reason of ['stop', 'retire', 'replace', 'disconnect']) {
  test('a pending graph debit is retired before dispatch on ' + reason, async t => {
    const f = bridge(t)
    f.review.accept = async () => true
    f.receive({ type: 'ag:execute', id: 'cmd', session: 's', text: 'fixture', preset: 'read-only' })
    await turn()
    const stage = f.sent.find(m => m.type === 'ag:stage')!
    const tag = createHmac('sha256', f.initial.catalogKey)
      .update(JSON.stringify(['dispatch', [groupId, f.initial.revision, 1, stage.id, model]]))
      .digest('hex')
    const fields = ['1.' + stage.id + '.' + tag]
    const pending = f.catalog.claim(fields, model)
    assert.ok(pending)
    if (reason === 'stop') await f.product.request('stop', { id: 's', command: 'cmd' })
    if (reason === 'retire') f.receive({ type: 'ag:result', id: stage.id, answer: 'finished' })
    if (reason === 'replace') f.acknowledge(f.change())
    if (reason === 'disconnect') f.gate.abort()
    assert.equal(pending(), false)
    assert.equal(f.catalog.claim(fields, model), undefined)
  })
}

test('lazy streams attribute concurrent calls only to their own local POST and cannot resend', async t => {
  const { employeeDispatch } = await import(new URL('../runtime/ag-ui/orchestra.mjs', import.meta.url).href)
  const f = assignment()
  const origin = 'http://127.0.0.1:9'
  const dispatch = employeeDispatch(origin, (kind: string, value: unknown) =>
    createHmac('sha256', f.initial.catalogKey).update(JSON.stringify([kind, value])).digest('hex')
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
  const stream = (stage: string) => dispatch.stream(
    { group: groupId, stage, version: f.initial.revision, model, current: () => true },
    async function* () {
      await turn()
      assert.equal(await call('/unrelated'), null)
      yield await call()
      await assert.rejects(call(), /MANAGED_MODEL_UNAVAILABLE/)
    }
  )
  const a = stream(id), b = stream('-')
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
  const { orchestra } = await import(new URL('../runtime/ag-ui/orchestra.mjs', import.meta.url).href)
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
    get: (_, key) => key === 'then' ? undefined : inert,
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
  orchestra('http://127.0.0.1:9', [f.initial], 'fixture', 'en').apply(ctx)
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
  const lazy = () => hooks.get('llm/stream')!(options, async function* () {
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
    provider, version, receipt: createHmac('sha256', f.initial.catalogKey)
      .update(JSON.stringify(['accepted', update.message.tag])).digest('hex')
  })
  assert.equal((await crossing.next()).value.status, 200)
  assert.equal(posts, 1)
  const obsolete = lazy()
  Object.defineProperty(f.route, 'routeRevision', { get: () => String(f.route.catalogVersion) })
  assert.equal(await hooks.get('agent/request-error')!({
    provider: 'ag-31', agent: { session }, failure: { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 5 }
  }, next), undefined)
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
