// In-memory product seams only. No listener, packaged app, Host, native UI or external calls.
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import fixture from './managed-control/fixtures/HARNESS-MANAGED-V1.fixture.json' with { type: 'json' }
import { device, world, PIN, settle, fetchLog } from './managed-control/sim/composed-rig.ts'
import { request, image, json, response, valid, sentinel, Sink } from './managed-stream-fixture.ts'
import { ManagedLifecycle } from '../src/main/managed/index.ts'
import { ManagedDesktop } from '../src/main/managed/desktop.ts'
import { EmployeeBench, employeeNamespace, employeeOperations } from '../src/main/managed/bench.ts'
import type { EmployeeRoute } from '../src/main/managed/route.ts'
import { Product } from '../src/main/product.ts'
import { employeeCatalog, nativeGroups, type HostConfig, type NativeConfig } from '../src/main/native.ts'
import { acceptsAction, acceptsInput, type DeviceAction, type EmployeeView } from '../src/managed-desktop.ts'
import { desktopIdentity } from '../src/branding.ts'
import { admissionLink, admissionKey, admissionText } from '../src/native/admission-store.mjs'
import { deviceView, type Entry } from '../src/ui/managed/view.ts'

const privateValues = Object.values(fixture.synthetic_private_source_only)
function privateFree(output: unknown) {
  const text = JSON.stringify(output)
  for (const value of [...privateValues, sentinel, PIN]) {
    assert.ok(!text.includes(value), 'private value in projection')
    const figure = /\d+\.\d+/.exec(value)
    if (figure) assert.ok(!text.includes(figure[0]), 'private amount in projection')
  }
  assert.ok(
    !/hg[a-z]1\.|device_token|access_token|refresh_token|owner_balance|poll_token|set-cookie|retry-after/i.test(
      text
    )
  )
}

async function setup(
  t: TestContext,
  w = world(),
  name = 'desktop',
  employee = w.server.addEmployee(),
  legacy = false
) {
  const d = device(w, name)
  d.controller.dispose()
  const views: EmployeeView[] = []
  const calls: string[] = []
  const routes: EmployeeRoute[] = []
  let saved: unknown
  let bench: EmployeeBench
  const ports: ConstructorParameters<typeof ManagedDesktop>[0] = {
    create: hooks => ({
      wire: d.wire,
      lifecycle: new ManagedLifecycle({ ...hooks, wire: d.wire, store: d.store, clock: w.clock })
    }),
    installation: {
      os: name === 'laptop' ? 'macos' : 'windows',
      hostname: '',
      alias: 'AG',
      appVersion: '0.8.0'
    },
    publish: v => views.push(v),
    choose: async () => '/synthetic',
    show: async (route, binding, folder, model, exit) => {
      calls.push('show')
      routes.push(route)
      type Store = ConstructorParameters<typeof EmployeeBench>[2]
      const store: Pick<Store, 'clientState' | 'saveClientState'> = {
        clientState: async () => saved,
        saveClientState: async (_key, record) => {
          saved = record
        }
      }
      bench = new EmployeeBench(
        route,
        binding,
        store as Store,
        { worker: '', node: '', scratch: '' },
        folder,
        model,
        exit,
        () => {}
      )
    },
    hide: () => {
      calls.push('hide')
    },
    close: async () => {
      calls.push('close')
    }
  }
  const app = new ManagedDesktop(ports)
  t.after(async () => {
    await app.dispose()
    privateFree(views)
    assert.ok(fetchLog.every(r => r.routed && !fixture.employee_forbidden_paths.includes(r.path)))
    assert.ok(!fetchLog.some(r => r.path.includes('/usage')))
  })
  const read = () => app.snapshot()
  const send = (op: Entry, value: string) => app.secret(read().generation, op, value)
  const act = (op: DeviceAction, model?: string) => app.action(read().generation, op, model)
  const open = async () => {
    await app.refreshViews()
    await act('choose')
    await act('workspace', request.model)
    assert.ok(read().workspace)
    return routes.at(-1)!
  }
  await app.start()
  const invitation = w.server.invite(employee)
  await send('signIn', PIN)
  assert.equal(read().status.phase, 'unpaired')
  const caps = w.server.capabilities as { features: Record<string, boolean> }
  caps.features.device_keys_v2 = true
  await send('startPairing', invitation)
  assert.equal(read().status.phase, 'pairing')
  await w.clock.advance(5000)
  const pair = w.server.requestByCode(read().status.request!.matchingCode)
  w.server.approve(pair.id)
  await w.clock.advance(5000)
  if (read().status.phase === 'pin_setup') await send('setInitialPin', PIN)
  // Exercise v1 reads on existing installations only. A server without
  // the new feature must never receive a fresh pairing request.
  if (legacy) delete caps.features.device_keys_v2
  await send('signIn', PIN)
  await settle()
  assert.equal(read().status.phase, 'active')
  await app.refreshViews()
  assert.deepEqual(read().models, [request.model])
  assert.ok(!JSON.stringify(views).includes(invitation))
  return {
    app,
    d,
    w,
    employee,
    views,
    read,
    send,
    act,
    open,
    calls,
    routes,
    bench: () => bench,
    saved: () => saved,
    ports
  }
}

function chat(
  route: EmployeeRoute,
  options?: {
    init(catalog: ReturnType<typeof employeeCatalog>): void
    queue(ack: () => void): void
  }
) {
  const proof = 'q'.repeat(43)
  const catalog = employeeCatalog(route, route.signal)
  const { catalogKey, provider } = catalog.initial(request.model)
  options?.init(catalog)
  const sign = (kind: string, value: unknown) =>
    createHmac('sha256', catalogKey)
      .update(JSON.stringify([kind, value]))
      .digest('hex')
  route.watchCatalog(version => {
    if (catalog.current()) return
    const update = catalog.prepare()
    const ack = () => update.accept({ provider, version, receipt: sign('accepted', update.message.tag) })
    if (options) options.queue(ack)
    else ack()
  })
  const handler = route.handler(1234, proof, new AbortController().signal, catalog.claim)
  let sequence = 0
  return async (extra = {}, stage = '-') => {
    const sink = new Sink()
    const payload = { ...request, ...extra }
    const body = json(payload)
    const tag = sign('dispatch', [route.groupId, route.routeRevision, ++sequence, stage, payload.model])
    const req = {
      method: 'POST',
      url: '/v1/chat/completions',
      socket: { remoteAddress: '127.0.0.1' },
      headersDistinct: {
        host: ['127.0.0.1:1234'],
        authorization: ['Bearer ' + proof],
        'content-type': ['application/json'],
        'x-ag-dispatch': [sequence + '.' + stage + '.' + tag]
      },
      headers: { 'content-length': String(body.length) },
      async *[Symbol.asyncIterator]() {
        yield body
      }
    }
    await handler(req as unknown as IncomingMessage, sink.response)
    privateFree([sink.headers, sink.text])
    return sink
  }
}

test('managed workspace uses signed catalogue, isolated F2, withheld F9 and no personal account operations', async t => {
  const r = await setup(t)
  const route = await r.open()
  const bench = r.bench()
  const profile = bench.product()
  assert.equal(profile.employee, true)
  assert.equal(profile.catalogSequence, route.catalogVersion)
  assert.equal(profile.groups.length, 1)
  assert.equal(profile.groups[0]?.groupId, route.groupId)
  assert.equal(profile.groups[0]?.linked, true)
  assert.equal(profile.groups[0]?.stale, false)
  assert.ok(employeeOperations.has('refreshModels'))
  assert.ok(!employeeOperations.has('offline'))
  assert.ok(!('account' in profile) && !('usage' in profile) && !('balance' in profile))
  privateFree(profile)
  for (const op of [
    'renewImages',
    'setRoutes',
    'logout',
    'device',
    'environment',
    'localImport',
    'registerDevice',
    'manage'
  ])
    assert.ok(!employeeOperations.has(op))
  const config = bench.harness('/private', () => {})
  const changes: number[] = []
  const detach = config.watchCatalog!(group => changes.push(group))
  await route.refreshCatalog()
  assert.deepEqual(changes, [route.groupId])
  assert.equal(route.catalogVersion, profile.catalogSequence)
  detach()
  type Host = ConstructorParameters<typeof Product>[3]
  const host: Pick<Host, 'attachChannel'> = { attachChannel: () => () => {} }
  const product = new Product(
    config,
    '',
    bench,
    host as Host,
    () => {},
    () => assert.fail('no personal archive'),
    async () => false,
    {} as ConstructorParameters<typeof Product>[7]
  )
  t.after(() => product.dispose())
  const reply = await product.request('profile', undefined)
  assert.deepEqual(reply, { result: bench.product() })
  privateFree(reply)
  const before = r.d.used.gateway
  for (const args of [
    null,
    {},
    route.groupId,
    { group: route.groupId },
    { group: route.groupId + 1 },
    { device: 'other' }
  ]) {
    const denied = await product.request('refreshModels', args)
    assert.ok('error' in denied && !('result' in denied))
  }
  await assert.rejects(Reflect.apply(route.refreshCatalog, route, [route.groupId]))
  assert.equal(r.d.used.gateway, before)
  for (const op of [
    'renewImages',
    'offline',
    'device',
    'logout',
    'connect',
    'environment',
    'localSources',
    'archive',
    'memory'
  ]) {
    const denied = await product.request(op, {})
    assert.ok('error' in denied && !('result' in denied))
  }
  assert.equal(nativeGroups(config).size, 1)
  assert.throws(() => nativeGroups({ ...config, group: 45 }))
  assert.throws(() => nativeGroups({ ...config, model: image.model }))
  assert.equal('access' in route, false)
  const binding = r.app.lifecycle.binding()!
  assert.notEqual(employeeNamespace(binding), employeeNamespace({ ...binding, deviceId: 'b'.repeat(32) }))
  const record = await bench.clientState()
  const draft = 'dsh.conversation.abc'
  const ledger = admissionText([
    [
      'abc',
      [
        {
          requestId: '11111111-1111-1111-1111-111111111111',
          mode: 'queue',
          digest: undefined,
          draft: undefined,
          deduped: false,
          released: false,
          checked: false,
          at: 2,
          floor: -1
        }
      ]
    ]
  ])
  record.apply({ [draft]: '{"draft":"synthetic"}', [admissionKey]: ledger })
  await record.flush()
  assert.equal(await record.save!(ledger), 'withheld')
  assert.ok(!JSON.stringify(r.saved()).includes(admissionKey))
  assert.deepEqual((await bench.clientState()).seed(), { [draft]: '{"draft":"synthetic"}' })
  const generation = r.read().generation
  await r.act('lock')
  assert.ok(route.signal.aborted)
  assert.throws(() => bench.product())
  assert.ok('error' in (await product.request('profile', undefined)))
  assert.equal(record.seed(), null)
  assert.equal(r.read().quota, null)
  assert.deepEqual(r.read().models, [])
  await r.app.action(generation, 'disconnect')
  assert.equal(r.read().status.phase, 'locked')
  assert.deepEqual(r.calls, ['show', 'hide', 'close'])
})

test('personal identity, group eligibility and admission link remain intact, managed entry rejects cross-mode inputs', () => {
  assert.deepEqual(desktopIdentity(false), {
    internal: 'AG Desktop',
    display: 'AG_>',
    id: 'org.getag.desktop'
  })
  assert.notEqual(desktopIdentity(false, true).id, desktopIdentity(false).id)
  assert.notEqual(desktopIdentity(false, true).internal, desktopIdentity(false).internal)
  assert.throws(() => desktopIdentity(true, true))
  const original = {
    seed: () => ({ [admissionKey]: 'opaque' }),
    apply() {},
    flush: async () => {},
    watch: () => () => {}
  }
  assert.equal(admissionLink({ owner: 'personal' }, original), original)
  assert.deepEqual(admissionLink({ managed: true }, original).seed(), {})
  const allowed = [
    { groupId: 1, group: 'a', keyId: 11 },
    { groupId: 2, group: 'b', keyId: 12 }
  ]
  let withdrawn = 0
  let unverified = 0
  const connection: Pick<
    NativeConfig['connection'],
    'wallets' | 'catalogGuard' | 'catalogStatus' | 'paused'
  > = {
    wallets: () => allowed,
    catalogGuard:
      (id, checkRevision = true) =>
      () =>
        id !== withdrawn && (!checkRevision || id !== unverified),
    catalogStatus: id => ({ needsVerification: id === unverified }),
    paused: () => false
  }
  const config = {
    connection,
    group: 1,
    model: 'm',
    groups: [1, 2, 3].map(id => ({ id, models: [{ id: 'm' }] }))
  } as unknown as HostConfig
  assert.equal(nativeGroups(config).size, 2)
  unverified = 2
  const waiting = nativeGroups(config)
  assert.equal(waiting.size, 2)
  assert.equal(waiting.get('/ag-2/v1/chat/completions')?.current(), false)
  unverified = 0
  withdrawn = 2
  assert.equal(nativeGroups(config).size, 1)
  withdrawn = 1
  assert.throws(() => nativeGroups(config))
  assert.ok(acceptsInput(1, 'signIn', PIN))
  assert.ok(!acceptsInput(1, 'signIn', '０１２３４５６７'))
  assert.ok(!acceptsInput(1, 'startPairing', PIN))
  assert.ok(!acceptsAction(NaN, 'disconnect', undefined))
  assert.ok(!acceptsAction(1, 'choose', '/path'))
  assert.ok(!acceptsAction(1, 'logout', undefined))
})

test('actual managed handler filters chat and one image, rejects substitutions and never retries', async t => {
  const r = await setup(t)
  const routed = globalThis.fetch
  t.after(() => {
    globalThis.fetch = routed
  })
  globalThis.fetch = async (input, init) => {
    const reply = await routed(input, init)
    if (reply.status !== 200) return reply
    const path = new URL(String(input)).pathname
    if (path === '/v1/models')
      return Response.json({
        object: 'list',
        data: [
          { id: request.model, context_window: 8192, reasoning_efforts: ['low', 'high'] },
          { id: 'extra' }
        ]
      })
    if (path === '/v1/chat/completions') return response(valid)
    if (path === '/v1/images/generations')
      return Response.json({
        data: [{ b64_json: 'AQID', revised_prompt: sentinel }],
        ...fixture.synthetic_private_source_only
      })
    return reply
  }
  r.w.server.mutateNext('models', v => ({ ...v, max_reasoning_effort: 'low' }))
  const route = await r.open()
  assert.deepEqual(
    route.rows.map(m => m.id),
    [request.model]
  )
  assert.deepEqual(route.rows[0]?.efforts, ['low'])
  const submit = chat(route)
  assert.equal(route.policy.maxRetries, 0)
  const used = r.d.used.gateway!
  for (const extra of [{ model: 'extra' }, { model: image.model }, { reasoning_effort: 'high' }])
    assert.notEqual((await submit(extra)).status, 200)
  const picture = { prompt: 'synthetic', model: image.model, size: '1024x1024' } as const
  await assert.rejects(
    route.image(
      { ...picture, model: request.model },
      new AbortController().signal,
      route.imageQuote(picture.model, picture.size)
    )
  )
  assert.equal(r.d.used.gateway, used)
  const result = await submit({ reasoning_effort: 'low' })
  assert.equal(result.status, 200)
  assert.match(result.text, /hey/)
  assert.equal(result.headers['x-should-retry'], 'false')
  const output = await route.image(
    picture,
    new AbortController().signal,
    route.imageQuote(picture.model, picture.size)
  )
  privateFree(output)
  assert.deepEqual(output.data, [{ b64_json: 'AQID' }])
  const quote = route.imageQuote(picture.model, picture.size)
  assert.throws(() => route.imageQuote(request.model, picture.size))
  await assert.rejects(route.image({ ...picture, size: '1536x1024' }, new AbortController().signal, quote))
  await assert.rejects(route.image(picture, new AbortController().signal, quote))
  const code = 'MANAGED_LIMIT_REACHED'
  r.w.server.forceNext('gateway', 429, { code, message: code })
  assert.equal((await submit()).status, 429)
  assert.equal(r.d.used.gateway, used + 3)
  await r.act('lock')
  assert.notEqual((await submit()).status, 200)
  assert.equal(r.d.used.gateway, used + 3)
})

test('a chat refusal never replays the POST and only confirmed retirement removes the pairing', async t => {
  const r = await setup(t)
  const route = await r.open()
  const submit = chat(route)
  const id = r.read().status.device!.id
  const start = fetchLog.length
  const posts = () => fetchLog.slice(start).filter(x => x.path === '/v1/chat/completions').length
  const probes = () => fetchLog.slice(start).filter(x => x.path.endsWith('/device/binding')).length
  const draft = { 'dsh.conversation.s1': '{"draft":"Preserve me"}' }
  const state = await r.bench().clientState()
  state.apply(draft)
  await state.flush()
  assert.deepEqual((await r.bench().clientState()).seed(), draft)
  const saved = structuredClone(r.saved())
  const limit = 'MANAGED_LIMIT_REACHED'
  r.w.server.forceNext('gateway', 429, { code: limit, message: limit })
  assert.equal((await submit()).status, 429)
  await settle()
  assert.equal(posts(), 1)
  r.w.net.drop('gateway', 'response', r.d.name)
  assert.notEqual((await submit()).status, 200)
  await settle()
  assert.equal(posts(), 2)
  assert.equal(probes(), 0)
  assert.equal(r.read().status.phase, 'active')
  assert.equal(route.signal.aborted, false)
  assert.deepEqual(r.saved(), saved)
  r.w.server.revokeDevice(id)
  assert.notEqual((await submit()).status, 200)
  await settle()
  assert.equal(posts(), 3)
  assert.equal(probes(), 1)
  assert.equal(r.read().status.phase, 'revoked')
  assert.equal(route.signal.aborted, true)
  assert.ok(!r.d.store.record?.enrolment)
  assert.notEqual((await submit()).status, 200)
  assert.equal(posts(), 3)
  assert.equal(r.w.server.gatewayCalls.filter(x => x.path === '/v1/chat/completions').length, 1)
  assert.deepEqual(r.saved(), saved)
})

test('manual discovery does not displace the parent or child proof and new IDs wait for acknowledgement', async t => {
  const r = await setup(t)
  const route = await r.open()
  const peer = globalThis.fetch
  t.after(() => {
    globalThis.fetch = peer
  })
  const sent: string[] = []
  globalThis.fetch = async (input, init) => {
    const result = await peer(input, init)
    if (new URL(String(input)).pathname !== '/v1/chat/completions') return result
    assert.ok(!new Headers(init?.headers).has('x-ag-dispatch'))
    sent.push(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)).model)
    return result.ok ? response(valid) : result
  }
  const draft = { 'dsh.conversation.s1': '{"draft":"Unsent"}' }
  const link = await r.bench().clientState()
  link.apply(draft)
  await link.flush()
  const stage = '00000000-0000-4000-8000-000000000001'
  const guard = route.reviewGuard('run')
  const acks: Array<() => void> = []
  let host!: ReturnType<typeof employeeCatalog>
  const send = chat(route, {
    init(catalog) {
      host = catalog
      catalog.bindStage(stage, id => id === request.model && guard())
    },
    queue: ack => acks.push(ack)
  })
  const gate = r.w.net.hold('challenge', 'response')
  const parent = send()
  await settle()
  const added = 'next-alias'
  r.w.server.mutateNext('models', value => ({ ...value, chat_models: [request.model, added] }))
  await Promise.all([route.syncCatalog(), route.syncCatalog()])
  assert.deepEqual(r.read().models, [request.model, added])
  assert.equal(acks.length, 1)
  assert.equal(host.current(), false)
  assert.equal(host.admitted(), true)
  assert.equal(guard(), true)
  assert.notEqual((await send({ model: added })).status, 200)
  assert.deepEqual(sent, [])
  const later = r.w.net.hold('challenge', 'response')
  const child = send({}, stage)
  await settle()
  gate.release()
  assert.equal((await parent).status, 200)
  assert.deepEqual(sent, [request.model])
  acks[0]()
  assert.equal(host.current(), true)
  later.release()
  assert.equal((await child).status, 200)
  assert.notEqual((await send({ model: added }, stage)).status, 200)
  assert.deepEqual(sent, [request.model, request.model])
  assert.equal(r.w.server.gatewayCalls.filter(c => c.path === '/v1/chat/completions').length, 2)
  assert.equal(r.read().selected, request.model)
  assert.deepEqual((await r.bench().clientState()).seed(), draft)
  assert.equal(r.read().workspace, true)
  assert.equal(guard(), true)
  await r.act('lock')
  assert.equal(host.admitted(), false)
  assert.throws(acks[0])
  assert.equal(sent.length, 2)
})

test('one Host listener gates an old proof but preserves a response already accepted', async t => {
  const r = await setup(t)
  const route = await r.open()
  const submit = chat(route)
  const peer = globalThis.fetch
  t.after(() => {
    globalThis.fetch = peer
  })
  globalThis.fetch = async (input, init) => {
    const result = await peer(input, init)
    return result.ok && new URL(String(input)).pathname === '/v1/chat/completions' ? response(valid) : result
  }
  const proof = r.w.net.hold('challenge', 'response')
  const waiting = submit()
  await settle()
  r.w.server.mutateNext('models', value => ({ ...value, max_reasoning_effort: 'low' }))
  await route.refreshCatalog()
  proof.release()
  assert.notEqual((await waiting).status, 200)
  assert.ok(r.w.server.gatewayCalls.every(c => c.path === '/v1/models'))

  const reply = r.w.net.hold('gateway', 'response')
  const sent = submit()
  await settle()
  assert.equal(r.w.server.gatewayCalls.at(-1)?.path, '/v1/chat/completions')
  await route.refreshCatalog()
  reply.release()
  assert.match((await sent).text, /hey/)
  assert.ok(!route.signal.aborted)
  assert.equal(r.w.server.gatewayCalls.filter(c => c.path === '/v1/chat/completions').length, 1)
})

test('two devices share quota, pause together, revoke independently and cannot bypass replacement with a PIN', async t => {
  const r = await setup(t, undefined, 'desktop', undefined, true)
  const b = await setup(t, r.w, 'laptop', r.employee, true)
  const first = await r.open(),
    second = await b.open()
  assert.equal(r.read().quota?.value.used, 3.5)
  assert.equal(b.read().quota?.value.used, 3.5)
  assert.notEqual(r.read().status.device!.id, b.read().status.device!.id)
  r.w.server.mutateNext('quota', v => ({ ...v, unlimited: true, limit: null, remaining: null }))
  await r.act('refreshQuota')
  const view = r.read()
  for (const locale of ['en', 'zh'] as const) {
    const data = deviceView(view.status, locale, view.now, view.quota)
    assert.match(JSON.stringify(data.quota), locale === 'en' ? /unlimited/i : /不限|无限/)
    privateFree(data)
  }
  r.w.server.pauseEmployee(r.employee)
  await r.w.clock.advance(60000)
  assert.ok(first.signal.aborted && second.signal.aborted)
  for (const x of [r, b]) {
    assert.equal(x.read().status.phase, 'paused')
    assert.ok(!x.read().quota && !x.read().workspace && !x.read().models.length)
  }
  r.w.server.pauseEmployee(r.employee, false)
  await r.w.clock.advance(60000)
  r.w.server.revokeDevice(b.read().status.device!.id)
  await r.w.clock.advance(60000)
  assert.equal(b.read().status.phase, 'revoked')
  assert.equal(r.read().status.phase, 'active')
  r.w.server.replaceKey(r.employee)
  await r.w.clock.advance(60000)
  await r.send('signIn', PIN)
  assert.equal(r.read().status.phase, 'reauthorize_required')
  assert.ok(!r.d.store.record?.enrolment)
})

test('power gate, offline cutoff, explicit sign-out, approved PIN reset and disconnect are independent', async t => {
  const r = await setup(t)
  const first = await r.open()
  const id = r.read().status.device!.id
  r.app.suspend()
  assert.ok(first.signal.aborted)
  assert.equal(r.read().status.phase, 'offline')
  r.app.resume()
  assert.ok(!r.read().workspace)
  await settle()
  const second = await r.open()
  r.w.net.offline.add(r.d.name)
  await r.w.clock.advance(180000)
  assert.equal(r.read().status.phase, 'offline')
  assert.ok(second.signal.aborted)
  r.w.net.offline.delete(r.d.name)
  await r.act('refresh')
  assert.equal(r.read().status.phase, 'active')
  await r.act('signOut')
  await r.w.clock.advance(1000)
  assert.equal(r.read().status.phase, 'signed_out')
  assert.equal(r.read().status.device!.id, id)
  await r.act('requestPinReset')
  const code = r.read().status.request!.matchingCode
  const replacement = '00000042'
  await r.send('setResetPin', replacement)
  assert.equal(r.read().status.phase, 'reset_pending')
  r.w.server.approve(r.w.server.requestByCode(code).id)
  await r.w.clock.advance(5000)
  await r.send('setResetPin', replacement)
  assert.equal(r.read().status.phase, 'signed_out')
  await r.send('signIn', replacement)
  await settle()
  assert.equal(r.read().status.phase, 'active')
  assert.ok(!JSON.stringify([r.views, r.d.store.writes]).includes(replacement))
  await r.act('disconnect')
  await settle()
  assert.equal(r.read().status.revocation, 'confirmed')
  assert.equal(r.read().status.device, null)
})

test('stale quota revocation cannot close another session or deliver earlier data', async t => {
  const r = await setup(t, undefined, 'desktop', undefined, true)
  const first = await r.open()
  const late = r.w.net.hold('quota', 'response', r.d.name)
  const code = 'MANAGED_DEVICE_REVOKED'
  r.w.server.forceNext('quota', 403, { code, message: code })
  const pending = r.app.afterUsage()
  await settle()
  await r.act('lock')
  await r.w.clock.advance(1000)
  await r.send('signIn', PIN)
  await settle()
  const next = await r.open()
  late.release()
  await pending
  assert.ok(first.signal.aborted && !next.signal.aborted)
  assert.equal(r.read().status.phase, 'active')
  assert.equal(r.read().quota?.value.used, 3.5)
})

test('policy and catalogue changes retire a route, malformed quota gates until fresh policy', async t => {
  const r = await setup(t, undefined, 'desktop', undefined, true)
  const first = await r.open()
  const quote = first.imageQuote(image.model, image.size)
  r.w.server.setImages(r.employee, false)
  await r.w.clock.advance(60000)
  assert.ok(first.signal.aborted)
  const next = await r.open()
  assert.equal(next.imageAccess(next.groupId), undefined)
  const picture = { model: image.model, prompt: image.prompt, size: '1024x1024' } as const
  const count = r.d.used.gateway
  assert.throws(() => next.imageQuote(picture.model, picture.size))
  await assert.rejects(next.image(picture, new AbortController().signal, quote))
  await assert.rejects(first.image(picture, new AbortController().signal, quote))
  assert.equal(r.d.used.gateway, count)
  r.w.server.mutateNext('models', m => ({ ...m, chat_models: ['new-alias'] }))
  await r.app.refreshViews()
  assert.deepEqual(r.read().models, [])
  r.w.server.mutateNext('models', m => ({ ...m, chat_models: ['new-alias'] }))
  await r.act('catalog')
  assert.deepEqual(r.read().models, ['new-alias'])
  assert.ok(next.signal.aborted)
  await r.act('workspace', request.model)
  assert.ok(!r.read().workspace)
  await r.act('workspace', 'new-alias')
  assert.ok(r.read().workspace)
  r.w.server.mutateNext('quota', m => ({ ...m, used: -1 }))
  await r.act('refreshQuota')
  assert.equal(r.read().status.phase, 'offline')
  assert.ok(!r.read().quota && !r.read().workspace)
  assert.ok(r.d.store.record?.enrolment)
  await r.act('refresh')
  assert.equal(r.read().status.phase, 'active')
})

test('protected registration restarts only after policy and capability negotiation', async t => {
  const r = await setup(t)
  const id = r.read().status.device!.id
  const first = await r.open()
  await r.app.dispose()
  assert.ok(first.signal.aborted)
  const resumed = new ManagedDesktop(r.ports)
  t.after(() => resumed.dispose())
  assert.ok(!resumed.snapshot().quota && !resumed.snapshot().workspace)
  await resumed.start()
  await settle()
  await resumed.refreshViews()
  assert.equal(resumed.snapshot().status.device!.id, id)
  assert.equal(resumed.snapshot().status.phase, 'active')
  assert.ok(!resumed.snapshot().workspace)
  assert.equal(r.d.used['pin-signin'], 1)
})

test('disabled capabilities preserve pairing, absent optional adapters are never queried', async t => {
  const r = await setup(t)
  const before = r.read().status.device!.id
  await r.app.dispose()
  const caps = r.w.server.capabilities as Record<string, unknown>
  const traffic = { ...r.d.used }
  r.w.server.capabilities = { ...caps, enabled: false }
  const resumed = new ManagedDesktop(r.ports)
  t.after(() => resumed.dispose())
  await resumed.start()
  assert.equal(resumed.snapshot().status.phase, 'unavailable')
  assert.equal(resumed.snapshot().status.device!.id, before)
  assert.ok(r.d.store.record?.enrolment && r.d.store.record.session)
  assert.ok(!resumed.snapshot().workspace && !resumed.snapshot().quota)
  r.w.server.capabilities = {
    ...caps,
    features: { images: false, employee_key_quota: false },
    gateway_paths: ['POST /v1/chat/completions', 'POST /v1/images/generations']
  }
  await resumed.action(resumed.snapshot().generation, 'refresh')
  await settle()
  await resumed.refreshViews()
  assert.equal(resumed.snapshot().status.phase, 'active')
  assert.deepEqual(resumed.snapshot().models, [request.model])
  assert.equal(resumed.snapshot().quota, null)
  assert.equal(r.d.used.quota, traffic.quota)
  assert.equal(r.d.used.gateway, traffic.gateway)
  assert.ok(!r.d.wire.advertised().includes('POST /v1/images/generations'))
})

test('an old catalogue keeps display and drafts without dispatch authority despite successful heartbeats', async t => {
  const r = await setup(t)
  const route = await r.open()
  const changes: number[] = []
  const config = r.bench().harness('/private', () => {})
  const unwatch = config.watchCatalog!(id => changes.push(id))
  const before = route.catalogVersion
  const quote = route.imageQuote(image.model, image.size)
  const send = chat(route)
  const count = r.d.used.gateway
  await r.w.clock.advance(180000)
  assert.equal(r.read().status.phase, 'active')
  assert.deepEqual(r.read().models, [request.model])
  assert.equal(r.read().routeActive, true)
  assert.equal(route.catalogVersion, before)
  const stale = r.bench().product()
  assert.equal(stale.catalogSequence, route.catalogVersion)
  assert.equal(stale.groups[0]?.stale, false)
  assert.equal(stale.groups[0]?.needsVerification, true)
  assert.ok(stale.groups[0].validUntil <= r.read().now)
  assert.deepEqual(stale.groups[0]?.generation, [image.model])
  assert.deepEqual(
    stale.catalogs[route.groupId].map(m => m.id),
    [request.model]
  )
  assert.ok(stale.catalogs[route.groupId].every(m => !m.priceText))
  const mirror = await r.bench().clientState()
  const draft = { 'dsh.conversation.s1': JSON.stringify({ draft: 'Retained' }) }
  mirror.apply(draft)
  await mirror.flush()
  assert.deepEqual((await r.bench().clientState()).seed(), draft)
  assert.equal(stale.presentation, null)
  assert.deepEqual(changes, [route.groupId])
  assert.throws(() => route.imageQuote(image.model, image.size))
  assert.notEqual((await send()).status, 200)
  assert.equal(r.d.used.gateway, count)
  await r.app.refreshViews()
  route.check()
  assert.deepEqual(changes, [route.groupId, route.groupId])
  unwatch()
  await assert.rejects(
    route.image(
      { prompt: image.prompt, model: image.model, size: '1024x1024' },
      new AbortController().signal,
      quote
    )
  )
  assert.equal(r.read().workspace, true)
})

test('OS lock retires the session and invalidates old UI commands even while already locked', async t => {
  const r = await setup(t)
  const route = await r.open()
  r.app.suspend(true)
  assert.ok(route.signal.aborted)
  assert.equal(r.read().status.phase, 'locked')
  await r.w.clock.advance(1000)
  r.app.resume()
  await settle()
  const gen = r.read().generation
  r.app.suspend(true)
  r.app.resume()
  await r.app.secret(gen, 'signIn', PIN)
  assert.equal(r.read().status.phase, 'locked')
  assert.equal(r.d.used['pin-signin'], 1)
  await r.send('signIn', PIN)
  assert.equal(r.read().status.phase, 'active')
})
test('employee DSH failures are bilingual, have no personal funding advice and carry no replay metadata', async () => {
  const source = new URL('../runtime/ag-ui/retry.mjs', import.meta.url).href
  const { plainRefusals } = await import(source)
  const initial = process.env.DSH_AG_UI_LANG
  try {
    for (const lang of ['en', 'zh']) {
      process.env.DSH_AG_UI_LANG = lang
      async function* stream() {
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: 'QUOTA',
              message: sentinel,
              status: 429,
              providerRetryAfterMs: 10,
              ...fixture.synthetic_private_source_only
            }
          }
        }
      }
      for await (const result of plainRefusals(true)({ provider: 'ag-31' }, stream)) {
        privateFree(result)
        const refusal = result.reason.failure
        assert.deepEqual(Object.keys(refusal).sort(), ['code', 'message', 'status'])
        assert.match(refusal.message, lang === 'en' ? /Device and quota/ : /设备与额度/)
        assert.doesNotMatch(refusal.message, /balance|subscription|余额|订阅/i)
      }
      for await (const result of plainRefusals()({ provider: 'ag-31' }, stream))
        assert.match(result.reason.failure.message, /balance|余额/i)
    }
  } finally {
    if (initial === undefined) delete process.env.DSH_AG_UI_LANG
    else process.env.DSH_AG_UI_LANG = initial
  }
})
