// Only the synthetic device/proof peer. No sockets or personal account fixtures.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { commandPlan } from '../../src/commands.ts'
import { runGraph } from '../../src/main/commands.ts'
import { Problem } from '../../src/shared.ts'
import { ManagedLifecycle } from '../../src/main/managed/controller.ts'
import { ManagedDesktop } from '../../src/main/managed/desktop.ts'
import type { SavedModels } from '../../src/main/model-memory.ts'
import { EmployeeRoute } from '../../src/main/managed/route.ts'
import { imagePriceText, type ModelPricing } from '../../src/main/catalog.ts'
import { prepare } from '../../src/main/managed/stream/models.ts'
import { createManagedStream } from '../../src/main/managed/stream/index.ts'
import { choices, json, request, response, Sink, valid } from '../managed-stream-fixture.ts'
import { projectEmployeeCatalog } from '../../src/main/managed/catalogue.ts'
import { acceptsAction } from '../../src/managed-desktop.ts'
import { device, enrolAndSignIn, settle, world } from './sim/composed-rig.ts'

const model = 'claude-sonnet-5-5' // on the Desktop shortlist (src/model-options.ts)
const picture = { model: 'fixture-image-alias', size: '1024x1024', prompt: 'synthetic' } as const
const hidden = { status: 'hidden', currency: 'USD', rates: [] }
const chat = {
  id: model,
  object: 'model',
  owned_by: 'managed',
  display_name: 'Work',
  supported_endpoints: ['/v1/chat/completions'],
  supports_streaming: true,
  supports_tools: true,
  supports_vision: false,
  supports_reasoning: true,
  reasoning_efforts: ['low', 'medium'],
  max_output_tokens: 2048,
  pricing: {
    status: 'effective',
    currency: 'USD',
    rates: [
      { kind: 'input', unit: 'million_tokens', amount: '1.25' },
      { kind: 'output', unit: 'million_tokens', amount: '2.5' }
    ]
  }
}
const media = {
  id: picture.model,
  object: 'model',
  owned_by: 'managed',
  supported_endpoints: ['/v1/images/generations'],
  supports_image_generation: true,
  output_modalities: ['image'],
  pricing: hidden
}

async function setup(
  t: TestContext,
  crossing = false,
  store?: ConstructorParameters<typeof ManagedDesktop>[0]['store']
) {
  const w = world()
  w.server.chatModels = [model]
  w.clock.wall = Date.now() - 10_000 // Pairing advances the simulated wall by ten seconds.
  const d = device(w, 'desktop')
  d.controller.dispose()
  let route!: EmployeeRoute
  let language: 'en' | 'zh' = 'en'
  const app = new ManagedDesktop({
    store,
    create: hooks => ({
      wire: d.wire,
      lifecycle: new ManagedLifecycle({ ...hooks, wire: d.wire, store: d.store, clock: w.clock })
    }),
    language: () => language,
    installation: { os: 'windows', hostname: '', alias: 'Work', appVersion: '0.8.0' },
    publish() {},
    choose: async () => '/synthetic',
    hide() {},
    close: async () => {},
    show: async connection => {
      route = connection
    }
  })
  t.after(() => app.dispose())
  if (crossing) {
    w.clock.wall = Date.UTC(2026, 11, 16, 1, 10, 49, 999)
    t.mock.method(Date, 'now', () => w.clock.now())
    t.mock.method(performance, 'now', () => w.clock.monotonic())
    w.server.mutateNext('gateway', () => {
      const b = app.lifecycle.binding()!
      const now = w.clock.now()
      w.clock.mono += 8
      w.clock.wall += 8
      return {
        object: 'list',
        ag_catalog: {
          mode: 'managed',
          version: 1,
          group_name: 'Team',
          group_platform: 'composite',
          employee_id: b.employeeId,
          device_id: b.deviceId,
          group_id: b.groupId,
          revision: 'a'.repeat(64),
          availability: 'configured_not_live_verified',
          observed_at: new Date(now).toISOString(),
          valid_until: new Date(now + 1).toISOString(),
          max_reasoning_effort: 'medium'
        },
        data: [chat, media]
      }
    })
  }
  await enrolAndSignIn(
    w,
    {
      ...d,
      controller: app.lifecycle,
      phase: () => app.snapshot().status.phase
    },
    w.server.addEmployee()
  )
  const binding = app.lifecycle.binding()!
  const reply = (header = {}, data: unknown[] = [chat, media]) => ({
    object: 'list',
    ag_catalog: {
      mode: 'managed',
      version: 1,
      group_name: 'Team',
      group_platform: 'composite',
      employee_id: binding.employeeId,
      device_id: binding.deviceId,
      group_id: binding.groupId,
      revision: 'a'.repeat(64),
      availability: 'configured_not_live_verified',
      observed_at: new Date(w.clock.now()).toISOString(),
      valid_until: new Date(w.clock.now() + 60_000).toISOString(),
      max_reasoning_effort: 'medium',
      ...header
    },
    data
  })
  const next = (header = {}, data?: unknown[]) => w.server.mutateNext('gateway', () => reply(header, data))
  const open = async () => {
    next()
    await app.refreshCatalog()
    await app.action(app.snapshot().generation, 'choose')
    await app.action(app.snapshot().generation, 'workspace', model)
    assert.ok(app.snapshot().workspace)
    return route
  }
  return {
    w,
    app,
    binding,
    next,
    open,
    reply,
    chinese: () => {
      language = 'zh'
    }
  }
}

test('first managed GET crossing UTC minute retains only display, no idle polling and explicit discovery', async t => {
  const { w, app, next, chinese } = await setup(t, true)
  const reads = () => w.server.gatewayCalls.filter(c => c.path === '/v1/models').length
  assert.deepEqual(app.snapshot().models, [model])
  assert.equal(app.snapshot().catalog?.models[0]?.priceText, undefined)
  assert.equal(reads(), 1)
  chinese()
  await w.clock.advance(660_000)
  assert.equal(reads(), 1)
  assert.equal(w.net.ops('desktop').filter(op => op === 'models').length, 1)
  assert.deepEqual(app.snapshot().models, [model])
  assert.equal(app.snapshot().status.phase, 'active')
  const extra = { ...chat, id: 'another' }
  const offer = () => {
    w.server.mutateNext('models', v => ({ ...v, chat_models: [model, extra.id] }))
    next({ group_name: '本组', revision: 'b'.repeat(64) }, [media, extra, chat])
  }
  offer()
  await app.action(app.snapshot().generation, 'refresh')
  assert.deepEqual(app.snapshot().models, [model])
  assert.match(app.snapshot().catalog?.models[0]?.priceText ?? '', /1\.25 USD/)
  assert.equal(reads(), 2)
  offer()
  const sync = () => app.action(app.snapshot().generation, 'catalog')
  await Promise.all([sync(), sync()])
  assert.deepEqual(app.snapshot().models, [extra.id, model])
  assert.equal(reads(), 3)
  assert.equal(w.server.gatewayCalls.length, reads())
})

test('failed and delayed Sync keep a running selection through language changes and reconnect', async t => {
  const { w, app, next, open, chinese } = await setup(t)
  t.mock.method(Date, 'now', () => w.clock.now())
  t.mock.method(performance, 'now', () => w.clock.monotonic())
  const route = await open()
  const original = route.reviewGuard('run')
  const before = w.server.gatewayCalls.length
  const choice = { group: route.groupId, model, sequence: route.catalogVersion }
  w.net.drop('models', 'response')
  await assert.rejects(route.syncCatalog())
  assert.ok(original())
  assert.equal(w.server.gatewayCalls.length, before)
  const pending = w.net.hold('gateway', 'response')
  next({ revision: 'b'.repeat(64) })
  const sync = route.syncCatalog()
  await settle()
  chinese()
  assert.ok(original())
  await route.rememberModel({ ...choice, effort: 'medium' })
  pending.release()
  await sync
  assert.ok(original())
  assert.equal(w.server.gatewayCalls.length, before + 1)
  const sleeping = route.reviewGuard('run')
  await w.clock.advance(61_000)
  w.net.drop('models', 'response')
  await assert.rejects(route.verifyCatalog())
  assert.equal(original(), false)
  assert.deepEqual(app.snapshot().models, [model])
  assert.equal(route.profile().groups[0].needsVerification, true)
  assert.equal(route.profile().catalogs[route.groupId][0].priceText, undefined)
  assert.deepEqual(route.rows, [])
  next()
  await route.verifyCatalog()
  assert.equal(original(), false)
  assert.equal(sleeping(), false)
  assert.equal(route.reviewGuard('run')(), true)
  const view = route.profile().modelMemory[route.groupId]
  assert.equal(view?.selected, model)
  assert.equal(view?.preferences[0]?.effort, 'medium')
  assert.ok(app.snapshot().routeActive && app.snapshot().workspace)
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))
})

test('employee preferences survive a failed write, late Sync and overlapping edits without false success', async t => {
  let disk: SavedModels | undefined
  let writes = 0
  let fail = false
  let wait: Promise<void> | undefined
  const { w, app, open, next } = await setup(t, false, {
    employeeHistory: async () => 'synthetic',
    last: async () => undefined,
    folder: async () => {},
    modelMemory: async () => disk,
    saveModelMemory: async (_key, value, valid) => {
      ++writes
      await wait
      if (!valid() || fail) throw new Problem('storage')
      disk = structuredClone(value)
    }
  })
  const route = await open()
  const choice = { group: route.groupId, model, sequence: route.catalogVersion }
  const star = { ...choice, favourite: true }
  const before = writes
  const traffic = w.net.log.length
  fail = true
  await assert.rejects(route.rememberModel(star))
  await assert.rejects(route.rememberModel(star))
  assert.deepEqual(route.profile().modelMemory[route.groupId]?.favourites, [])
  fail = false
  await route.rememberModel(star)
  await route.rememberModel(star)
  assert.deepEqual(disk?.favourites, [model])
  assert.equal(writes, before + 3)
  assert.equal(w.net.log.length, traffic)
  let release!: () => void
  wait = new Promise<void>(resolve => {
    release = resolve
  })
  const set = route.rememberModel({ ...choice, effort: 'low' })
  const adjust = route.rememberModel({ ...choice, effort: 'medium' })
  await settle()
  next({ revision: 'b'.repeat(64) }, [{ ...chat, display_name: 'Updated' }, media])
  await route.syncCatalog()
  release()
  await Promise.all([set, adjust])
  await settle()
  assert.deepEqual(disk?.preferences, [{ id: model, effort: 'medium' }])
  assert.deepEqual(disk?.favourites, [model])
  assert.equal(disk?.models[0]?.label, 'Updated')
  wait = new Promise<void>(resolve => {
    release = resolve
  })
  const stale = assert.rejects(route.rememberModel({ ...choice, favourite: false }))
  await settle()
  await app.action(app.snapshot().generation, 'lock')
  release()
  await stale
  assert.deepEqual(disk?.favourites, [model])
  assert.ok(w.server.gatewayCalls.every(entry => entry.path === '/v1/models'))
})

test('three approved employee stages verify only when needed across two time windows without replays', async t => {
  const { w, next, open } = await setup(t)
  t.mock.method(Date, 'now', () => w.clock.now())
  t.mock.method(performance, 'now', () => w.clock.monotonic())
  const route = await open()
  const approved = route.reviewGuard('run')
  const pending = route.reviewGuard()
  const checked = () => {
    if (!approved()) throw new Problem('catalogChanged')
  }
  const flow = commandPlan(
    {
      nodes: ['a', 'b', 'c'].map(id => ({
        id,
        label: id,
        instruction: 'work',
        model,
        wallet: route.groupId,
        x: 0,
        y: 0
      })),
      links: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'c' }
      ]
    },
    route.wallets()
  )
  const since = w.server.gatewayCalls.length
  const stages: string[] = []
  const result = await runGraph(
    {
      connection: route,
      signal: route.signal,
      model: route.rows[0]!,
      blocks: [],
      runtime: { node: '', worker: '', scratch: '' },
      delta() {},
      phase() {}
    },
    flow,
    [],
    async () => {},
    async stage => {
      assert.equal(stage.model.id, model)
      stages.push(stage.stageLabel!)
      if (stages.length < 3) await w.clock.advance(75_000)
      return { answer: 'step ' + stages.length, drafts: [] }
    },
    {
      images: false,
      reviewed: checked,
      prepare: async () => {
        if (route.needsVerification) {
          next({ revision: (stages.length === 1 ? 'b' : 'c').repeat(64), group_name: 'Renamed' }, [
            media,
            chat
          ])
          await Promise.all([route.verifyCatalog(), route.verifyCatalog()])
        }
        checked()
      }
    }
  )
  assert.equal(result.answer, 'step 3')
  assert.deepEqual(stages, ['a', 'b', 'c'])
  assert.equal(pending(), false)
  assert.equal(approved(), true)
  assert.deepEqual(
    w.server.gatewayCalls.slice(since).map(c => c.path),
    ['/v1/models', '/v1/models']
  )
})

test('intersects signed rows with exact flat IDs, endpoint, ceiling and negative caps', async t => {
  const { w, reply, binding } = await setup(t)
  const flat = {
    binding,
    groupId: binding.groupId,
    chatModels: [model],
    imageModels: [picture.model],
    observedAt: new Date(w.clock.now()).toISOString(),
    observedAtMs: w.clock.now(),
    maxReasoningEffort: 'low' as const
  }
  const c = projectEmployeeCatalog(
    reply({}, [chat, media, { ...chat, id: 'other' }]),
    flat,
    performance.now(),
    0
  )
  assert.deepEqual(
    c.models.map(m => m.id),
    [model]
  )
  assert.deepEqual(c.choices.chat[0]?.efforts, ['low'])
  assert.deepEqual(c.choices.images, [picture.model])
  assert.match(c.presentation.models[0]?.priceText ?? '', /1\.25 USD/)
  for (const caps of [{ supports_tools: false }, { supports_streaming: false }]) {
    const disabled = projectEmployeeCatalog(reply({}, [{ ...chat, ...caps }]), flat, performance.now(), 0)
    assert.deepEqual(disabled.models, [])
  }
  assert.ok(!JSON.stringify(c.models).includes('pricing'))
  const submit = (extra = {}) =>
    prepare(
      'chat',
      new TextEncoder().encode(
        JSON.stringify({
          model,
          stream: true,
          messages: [{ role: 'user', content: 'hello' }],
          ...extra
        })
      ),
      c.choices
    )
  assert.equal(submit({ reasoning_effort: 'low' }).model, model)
  for (const extra of [
    { model: picture.model },
    { model: 'other' },
    { reasoning_effort: 'medium' },
    { max_completion_tokens: 2049 },
    { messages: [{ role: 'user', content: [{ type: 'image_url' }] }] }
  ])
    assert.throws(() => submit(extra))
  assert.equal(acceptsAction(1, 'catalog', String(binding.groupId)), false)
})

test('picker requests coalesce, send only a signed bodyless GET and retain the selection on rename', async t => {
  const { w, app, next, open, chinese } = await setup(t)
  const route = await open()
  const versions: number[] = []
  const unwatch = route.watchCatalog(v => versions.push(v))
  const count = w.server.gatewayCalls.length
  next({ group_name: 'New name', revision: 'b'.repeat(64) })
  await Promise.all([route.refreshCatalog(), app.refreshCatalog(), route.refreshCatalog()])
  assert.equal(w.server.gatewayCalls.length, count + 1)
  assert.equal(route.group, 'New name')
  const profile = route.profile()
  assert.equal(profile.catalogSequence, route.catalogVersion)
  assert.equal(profile.groups.length, 1)
  assert.equal(profile.groups[0]?.revision, 'b'.repeat(64))
  assert.ok(profile.groups[0]!.validUntil > w.clock.now())
  assert.deepEqual(profile.groups[0]?.generation, [picture.model])
  assert.equal(profile.catalogs[route.groupId][0]?.id, model)
  assert.match(profile.catalogs[route.groupId][0]?.priceText ?? '', /1\.25 USD/)
  assert.equal(route.rows[0]?.priceText, undefined)
  assert.equal(route.rows[0]?.pricing, undefined)
  assert.ok(!JSON.stringify(profile).includes('"pricing"'))
  assert.equal(app.snapshot().selected, model)
  assert.deepEqual(versions, [route.catalogVersion])
  assert.ok(!route.signal.aborted)
  unwatch()
  chinese()
  next({ group_name: '工作组', revision: 'c'.repeat(64) })
  await app.refreshCatalog()
  const calls = w.net.log.filter(r => r.op === 'gateway')
  assert.ok(calls.every(r => r.path === '/v1/models' && r.method === 'GET' && !r.body))
  assert.equal(new Headers(calls.at(-1)!.headers).get('accept-language'), 'zh')
  assert.equal(route.group, '工作组')
  assert.equal(versions.length, 1)
  const view = JSON.stringify(app.snapshot().catalog)
  for (const field of ['employee_id', 'device_id', 'revision', 'images', 'rates'])
    assert.ok(!view.includes(field))
})

test('a same-authority employee rename revalidates without replacing the workspace', async t => {
  const { w, app, next, open } = await setup(t)
  const route = await open()
  w.server.mutateNext('heartbeat', policy => ({
    ...policy,
    employee_name: 'Updated',
    policy_version: Number(policy.policy_version) + 1
  }))
  next({ group_name: 'Updated group', revision: 'b'.repeat(64) })
  await app.lifecycle.revalidate()
  await settle()
  assert.ok(!route.signal.aborted && app.snapshot().workspace)
  assert.equal(route.group, 'Updated group')
  assert.equal(app.snapshot().status.employee?.name, 'Updated')
})

test('scope mismatch, malformed disclosures, empty list and downgrade all withdraw prior routes', async t => {
  const { app, next, open } = await setup(t)
  const route = await open()
  for (const header of [
    { employee_id: 'other' },
    { device_id: '0'.repeat(32) },
    { group_id: -1 },
    { group_platform: 'other' },
    { mode: 'personal' },
    { key_id: 1 }
  ]) {
    next(header)
    await assert.rejects(route.refreshCatalog())
    assert.equal(route.presentation, null)
    assert.deepEqual(route.rows, [])
    assert.equal(route.imageAccess(route.groupId), undefined)
    next()
    await route.refreshCatalog()
  }
  next({}, [{ ...chat, pricing: { ...hidden, rates: chat.pricing.rates } }])
  await assert.rejects(route.refreshCatalog())
  await assert.rejects(route.refreshCatalog()) // peer's original, unextended list
  next({}, [])
  await route.refreshCatalog()
  assert.deepEqual(route.rows, [])
  assert.ok(!route.signal.aborted && app.snapshot().workspace)
  assert.equal(app.snapshot().selected, model)
})

test('a malformed first extension cannot re-enable legacy authority', async t => {
  const { app, next } = await setup(t)
  next({ mode: 'personal' })
  await app.refreshCatalog()
  assert.equal(app.snapshot().catalog, undefined)
  await app.refreshCatalog()
  assert.deepEqual(app.snapshot().models, [])
  next()
  await app.refreshCatalog()
  assert.deepEqual(app.snapshot().models, [model])
})

test('a narrower device list gates the old route before the metadata GET returns', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  const held = w.net.hold('gateway', 'response')
  w.server.mutateNext('models', value => ({ ...value, chat_models: [], image_models: [] }))
  next()
  const refreshing = route.refreshCatalog()
  await settle()
  assert.equal(route.presentation, null)
  assert.deepEqual(route.rows, [])
  assert.equal(route.imageAccess(route.groupId), undefined)
  held.release()
  await refreshing
  assert.deepEqual(route.rows, [])
  assert.equal(route.imageAccess(route.groupId), undefined)
})

function tiered(one = '1.75', two = '4.5', four = '7.25'): ModelPricing {
  return {
    status: 'effective',
    currency: 'USD',
    rates: [
      { kind: 'image', unit: 'image', size: '1K', amount: one },
      { kind: 'image', unit: 'image', size: '2K', amount: two },
      { kind: 'image', unit: 'image', size: '4K', amount: four }
    ]
  }
}

test('a signed chat rate change invalidates the pending and running approval even under a reused revision', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  const pending = route.reviewGuard()
  const running = route.reviewGuard('run')
  const revision = route.routeRevision
  const change = { revision: 'b'.repeat(64) }
  next(change, [media, { ...chat, pricing: { ...chat.pricing, rates: [...chat.pricing.rates].reverse() } }])
  await route.syncCatalog()
  assert.equal(route.routeRevision, revision)
  assert.ok(pending() && running())
  next(change, [
    media,
    {
      ...chat,
      pricing: {
        ...chat.pricing,
        rates: chat.pricing.rates.map(rate => (rate.kind === 'input' ? { ...rate, amount: '1.75' } : rate))
      }
    }
  ])
  await route.syncCatalog()
  assert.notEqual(route.routeRevision, revision)
  assert.equal(pending(), false)
  assert.equal(running(), false)
  assert.ok(!JSON.stringify(route.rows).includes('1.75'))
  assert.match(route.profile().catalogs[route.groupId][0]?.priceText ?? '', /1\.75 USD/)
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))
})

test('review shows all public tiers, and a change to any tier invalidates the quote', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  const header = { revision: 'b'.repeat(64) }
  next(header, [chat, { ...media, pricing: tiered() }])
  await route.refreshCatalog()
  const quote = route.imageQuote(picture.model, picture.size)
  assert.ok(Object.isFrozen(quote))
  assert.equal(quote.priceText, imagePriceText(tiered(), '1K'))
  for (const amount of ['1.75', '4.5', '7.25']) assert.ok(quote.priceText?.includes(amount))
  assert.throws(() => route.imageQuote(picture.model, '4096x4096'))
  const signal = new AbortController().signal
  const quality = route.imageQuote(picture.model, picture.size)
  await assert.rejects(route.image({ ...picture, quality: 'auto' }, signal, quality))
  // Reusing a revision cannot disguise a change to an unrequested tier.
  next(header, [chat, { ...media, pricing: tiered('1.75', '4.5', '8.25') }])
  await route.refreshCatalog()
  await assert.rejects(route.image(picture, signal, quote))
  const updated = route.imageQuote(picture.model, picture.size)
  next({ revision: 'c'.repeat(64) }, [chat, { ...media, pricing: tiered('2.75', '4.5', '8.25') }])
  await route.refreshCatalog()
  await assert.rejects(route.image(picture, signal, updated))
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))
})

test('an unlisted requested tier keeps the disclosure and sends the requested size exactly once', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  const pricing: ModelPricing = {
    status: 'effective',
    currency: 'USD',
    rates: [{ kind: 'image', unit: 'image', size: '1K', amount: '1.75' }]
  }
  next({ revision: 'b'.repeat(64) }, [chat, { ...media, pricing }])
  await route.refreshCatalog()
  const before = w.server.gatewayCalls.length
  const request = { ...picture, size: '1024x1536' } as const
  const quote = route.imageQuote(request.model, request.size)
  assert.equal(quote.priceText, imagePriceText(pricing, '2K'))
  assert.notEqual(quote.priceText, imagePriceText(pricing, '1K'))
  assert.ok(quote.priceText?.includes('1.75'))
  w.server.mutateNext('gateway', () => ({ data: [{ b64_json: 'AQID' }] }))
  await route.image(request, new AbortController().signal, quote)
  assert.equal(w.server.gatewayCalls.length, before + 1)
  const sent = w.net.log.filter(entry => entry.path === '/v1/images/generations')
  assert.equal(sent.length, 1)
  assert.deepEqual(JSON.parse(sent[0]!.body), { ...request, n: 1, response_format: 'b64_json' })
})

test('a changed rate in the same in-memory snapshot closes the final proof gate', async t => {
  const { w, app, reply, binding } = await setup(t)
  const catalog = projectEmployeeCatalog(
    reply({}, [chat, { ...media, pricing: tiered() }]),
    {
      binding,
      groupId: binding.groupId,
      chatModels: [model],
      imageModels: [picture.model],
      observedAt: new Date(w.clock.now()).toISOString(),
      observedAtMs: w.clock.now(),
      maxReasoningEffort: ''
    },
    performance.now(),
    0
  )
  const signal = new AbortController().signal
  const route = new EmployeeRoute({ controller: app.lifecycle, signal, revalidate() {} }, binding, {
    read: () => catalog,
    fresh: () => true,
    refresh: async () => assert.fail('unexpected refresh')
  })
  const quote = route.imageQuote(picture.model, picture.size)
  const graphReview = route.reviewGuard()
  const gate = w.net.hold('challenge', 'response')
  const denied = assert.rejects(route.image(picture, signal, quote))
  await settle()
  assert.equal(w.net.log.at(-1)?.op, 'challenge')
  const price = catalog.imagePrices!.get(picture.model)!
  assert.equal(price.status, 'effective')
  price.rates[1]!.amount = '4.75'
  assert.equal(graphReview(), false)
  gate.release()
  await denied
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))

  const second = route.imageQuote(picture.model, picture.size)
  catalog.imagePrices!.clear()
  const before = w.net.log.length
  await assert.rejects(route.image(picture, signal, second))
  assert.equal(w.net.log.length, before)
})

for (const boundary of ['preflight', 'dispatch']) {
  test('expiry after graph review cannot refresh the managed route at ' + boundary, async t => {
    const { w, next, open } = await setup(t)
    const route = await open()
    const wallet = route.groupId
    next({ valid_until: new Date(w.clock.now() + 5000).toISOString() })
    await route.refreshCatalog()
    const approved = route.reviewGuard()
    const flow = commandPlan(
      {
        nodes: [{ id: 'a', label: 'a', instruction: 'work', model, wallet, x: 0, y: 0 }],
        links: []
      },
      route.wallets()
    )
    const profile = t.mock.method(route, 'profile')
    const lookups = t.mock.method(route, 'reviewedModels')
    const before = w.net.log.length
    let dispatch = false
    let crossed = false
    let submissions = 0
    await assert.rejects(
      runGraph(
        {
          connection: route,
          signal: route.signal,
          model: route.rows[0]!,
          blocks: [],
          runtime: { node: '', worker: '', scratch: '' },
          delta() {},
          phase(phase) {
            if (phase === 'starting') dispatch = true
          }
        },
        flow,
        [],
        async () => {},
        async () => {
          submissions++
          return { answer: 'unexpected', drafts: [] }
        },
        {
          images: false,
          reviewed() {
            if (!approved()) throw new Problem('catalogChanged')
            if (!crossed && (boundary === 'preflight' || dispatch)) {
              // Pass the last guard, then cross the deadline synchronously.
              // The expiry timer has not yet had a turn to withdraw the rows.
              crossed = true
              w.clock.mono += 5001
              w.clock.wall += 5001
            }
          }
        }
      ),
      { code: 'catalogChanged' }
    )
    assert.equal(crossed, true)
    assert.equal(dispatch, boundary === 'dispatch')
    assert.equal(lookups.mock.callCount(), dispatch ? 2 : 1)
    assert.equal(submissions, 0)
    assert.equal(profile.mock.callCount(), 0)
    assert.throws(() => route.reviewedModels(route.signal, wallet + 1), { code: 'model' })
    assert.equal(w.net.log.length, before)

    // The ordinary lookup may still renew. It cannot revive this approval.
    const calls = w.server.gatewayCalls.length
    next()
    const rows = await route.models(route.signal, wallet)
    assert.equal(w.server.gatewayCalls.length, calls + 1)
    assert.equal(rows[0]?.id, model)
    assert.equal(rows[0]?.priceText, undefined)
    assert.equal(rows[0]?.pricing, undefined)
    assert.equal(approved(), false)
    assert.ok(route.reviewGuard()())
  })
}

test('a confirmed employee run survives uninterrupted signed leases but never a gap or changed terms', async t => {
  const { w, next, open, reply } = await setup(t)
  t.mock.method(Date, 'now', () => w.clock.now())
  t.mock.method(performance, 'now', () => w.clock.monotonic())
  const route = await open()
  next({ valid_until: new Date(w.clock.now() + 5000).toISOString() })
  await route.refreshCatalog()
  const version = route.catalogVersion
  const approved = route.reviewGuard('run')
  const pending = route.reviewGuard()
  const since = w.server.gatewayCalls.length
  for (const [delay, ttl] of [
    [3500, 8000],
    [5600, 3000],
    [2100, 9000]
  ]) {
    w.server.mutateNext('gateway', () => reply({ valid_until: new Date(w.clock.now() + ttl).toISOString() }))
    await w.clock.advance(delay)
    assert.equal(w.server.gatewayCalls.length - since, [3500, 5600, 2100].indexOf(delay))
    await route.refreshCatalog()
    assert.equal(route.catalogVersion, version)
    assert.ok(approved())
    assert.equal(route.reviewedModels(route.signal, route.groupId)[0]?.id, model)
  }
  assert.equal(pending(), false)
  assert.equal(w.server.gatewayCalls.length - since, 3)
  const gate = w.net.hold('gateway', 'response')
  next()
  await w.clock.advance(9001)
  const verification = route.verifyCatalog()
  assert.equal(approved(), false)
  assert.throws(() => route.reviewedModels(route.signal, route.groupId), { code: 'catalogChanged' })
  gate.release()
  await verification
  assert.ok(!approved() && route.reviewGuard('run')())
  const current = route.reviewGuard('run')
  next({ revision: 'b'.repeat(64) })
  await route.refreshCatalog()
  assert.equal(current(), true)
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))
})

test('renewing identical terms never extends an earlier review deadline', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  next({ valid_until: new Date(w.clock.now() + 5000).toISOString() })
  await route.refreshCatalog()
  const version = route.catalogVersion
  const first = route.reviewGuard()
  const quote = route.imageQuote(picture.model, picture.size)
  assert.ok(first())
  await w.clock.advance(1000)
  next()
  await route.refreshCatalog()
  const renewed = route.reviewGuard()
  assert.equal(route.catalogVersion, version)
  assert.ok(first() && renewed())
  await w.clock.advance(4001)
  assert.equal(first(), false)
  assert.ok(renewed())
  await assert.rejects(route.image(picture, new AbortController().signal, quote))
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))

  next({ group_name: 'Renamed', revision: 'b'.repeat(64) })
  await route.refreshCatalog()
  assert.equal(renewed(), true)
  assert.doesNotThrow(() => route.check('images'))
})

for (const phase of ['challenge', 'response'] as const) {
  test(
    'graph chat checks its pre-renewal deadline at signed dispatch, never during delivery: ' + phase,
    async t => {
      const { w, app, next, open, binding } = await setup(t)
      const route = await open()
      next({ valid_until: new Date(w.clock.now() + 5000).toISOString() })
      await route.refreshCatalog()
      const reviewed = route.reviewGuard()
      const version = route.catalogVersion
      await w.clock.advance(1000)
      next()
      await route.refreshCatalog()
      assert.equal(route.catalogVersion, version)
      const peer = globalThis.fetch
      t.after(() => {
        globalThis.fetch = peer
      })
      let sent = 0
      globalThis.fetch = async (input, init) => {
        const chatPost = new URL(String(input)).pathname === '/v1/chat/completions'
        if (chatPost) {
          sent++
          assert.ok(!new Headers(init?.headers).has('x-ag-dispatch'))
        }
        const reply = await peer(input, init)
        return chatPost && reply.ok ? response(valid) : reply
      }
      const stream = createManagedStream(
        { controller: app.lifecycle, signal: route.signal, revalidate() {} },
        { ...choices, chat: [{ ...choices.chat[0]!, id: model }], binding },
        selected => (selected === model && reviewed() ? reviewed : undefined)
      )
      const gate = w.net.hold(phase === 'challenge' ? 'challenge' : 'gateway', 'response')
      const sink = new Sink()
      const pending = stream.chat(json({ ...request, model }), sink.response)
      await settle()
      assert.equal(w.net.log.at(-1)?.op, phase === 'challenge' ? 'challenge' : 'gateway')
      assert.equal(sent, phase === 'challenge' ? 0 : 1)
      await w.clock.advance(4001)
      assert.ok(route.reviewGuard()())
      gate.release()
      assert.equal((await pending).ok, phase === 'response')
      if (phase === 'response') assert.match(sink.text, /hey/)
      assert.equal((await stream.chat(json({ ...request, model }), new Sink().response)).ok, false)
      assert.equal(sent, phase === 'challenge' ? 0 : 1)
    }
  )
}

test('a newer image quote cannot extend graph review while proof is pending', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  next({ valid_until: new Date(w.clock.now() + 5000).toISOString() })
  await route.refreshCatalog()
  const review = route.reviewGuard()
  await w.clock.advance(1000)
  next()
  await route.refreshCatalog()
  const quote = route.imageQuote(picture.model, picture.size)
  const held = w.net.hold('challenge', 'response')
  let posts = 0
  const blocked = assert.rejects(
    route.image(picture, route.signal, quote, {
      review,
      submitted: () => {
        posts++
      }
    })
  )
  await settle()
  assert.equal(w.net.log.at(-1)?.op, 'challenge')
  await w.clock.advance(4001)
  assert.ok(route.reviewGuard()())
  held.release()
  await blocked
  assert.equal(posts, 0)
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))
})

test('idle expiry allows an already submitted image to finish without admitting another', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  next({ valid_until: new Date(w.clock.now() + 5000).toISOString() })
  await route.refreshCatalog()
  const review = route.reviewGuard()
  const quote = route.imageQuote(picture.model, picture.size)
  const pending = route.imageQuote(picture.model, picture.size)
  const signal = new AbortController().signal
  const held = w.net.hold('gateway', 'response')
  w.server.mutateNext('gateway', () => ({ data: [{ b64_json: 'AQID' }] }))
  const sent = route.image(picture, signal, quote)
  await settle()
  assert.equal(w.server.gatewayCalls.at(-1)?.path, '/v1/images/generations')
  await w.clock.advance(5001)
  assert.equal(review(), false)
  const missing = route.reviewGuard()
  assert.equal(missing(), false)
  assert.doesNotThrow(() => route.check('images'))
  assert.throws(() => route.imageQuote(picture.model, picture.size))
  await assert.rejects(route.image(picture, signal, pending))
  held.release()
  assert.deepEqual((await sent).data, [{ b64_json: 'AQID' }])
  assert.equal(w.server.gatewayCalls.filter(c => c.path === '/v1/images/generations').length, 1)
  next()
  await route.refreshCatalog()
  assert.equal(missing(), false)
  assert.ok(route.reviewGuard()())
})

test('an image permission withdrawal blocks delivery even while the device remains signed in', async t => {
  const { w, app, binding, open } = await setup(t)
  const route = await open()
  const review = route.reviewGuard()
  assert.doesNotThrow(() => route.check('images'))
  w.server.setImages(binding.employeeId, false)
  await app.lifecycle.revalidate()
  await settle()
  assert.equal(app.snapshot().status.phase, 'active')
  assert.equal(review(), false)
  assert.throws(() => route.check('images'))
  const current = await open()
  assert.doesNotThrow(() => current.check())
  assert.throws(() => current.check('images'))
})

test('expiry during proof refuses a new operation, and only a fresh review can dispatch', async t => {
  const { w, next, open } = await setup(t)
  const route = await open()
  next({ valid_until: new Date(w.clock.now() + 5000).toISOString() })
  await route.refreshCatalog()
  const quote = route.imageQuote(picture.model, picture.size)
  const signal = new AbortController().signal
  await assert.rejects(route.image(picture, signal, { ...quote }))
  const gate = w.net.hold('challenge', 'response')
  const denied = assert.rejects(route.image(picture, signal, quote))
  await w.clock.advance(5001)
  assert.equal(route.presentation, null)
  assert.throws(() => route.imageQuote(picture.model, picture.size))
  gate.release()
  await denied
  next()
  await route.refreshCatalog()
  await assert.rejects(route.image(picture, signal, quote))
  assert.ok(w.server.gatewayCalls.every(c => c.path === '/v1/models'))
})

test('accepted output survives catalogue withdrawal, but late metadata cannot publish after lock', async t => {
  const { w, app, next, open } = await setup(t)
  const route = await open()
  const quote = route.imageQuote(picture.model, picture.size)
  const pending = route.imageQuote(picture.model, picture.size)
  const signal = new AbortController().signal
  const held = w.net.hold('gateway', 'response')
  w.server.mutateNext('gateway', () => ({ data: [{ b64_json: 'AQID' }] }))
  const accepted = route.image(picture, signal, quote)
  await settle()
  assert.equal(w.server.gatewayCalls.at(-1)?.path, '/v1/images/generations')
  next({ revision: 'd'.repeat(64) }, [])
  await route.refreshCatalog()
  assert.equal(route.imageAccess(route.groupId), undefined)
  await assert.rejects(route.image(picture, signal, pending))
  held.release()
  assert.deepEqual((await accepted).data, [{ b64_json: 'AQID' }])
  const late = w.net.hold('gateway', 'response')
  next()
  const refresh = app.refreshCatalog()
  await settle()
  await app.action(app.snapshot().generation, 'lock')
  late.release()
  await refresh
  assert.ok(route.signal.aborted)
  assert.throws(() => route.check('images'))
  assert.equal(app.snapshot().catalog, undefined)
})
