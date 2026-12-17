import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { contextBudget } from '../src/capabilities.ts'
import { commandPlan } from '../src/commands.ts'
import { language, setLanguage, tr } from '../src/i18n.ts'
import { Connection, nonce, parseSession } from '../src/main/client.ts'
import { catalogRows, imagePriceText, priceText, routeModel } from '../src/main/catalog.ts'
import { runGraph } from '../src/main/commands.ts'
import { generatePicture } from '../src/main/images.ts'
import { nativeGroups, type NativeConfig, type NativeWindow } from '../src/main/native.ts'
import { confirmGraph, Product } from '../src/main/product.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { LocalStore } from '../src/main/storage.ts'
import { savedModels, personalScope, type ModelMemory } from '../src/main/model-memory.ts'
import { grant, rejects, scratch } from './fixture.ts'

const origin = 'https://catalog.invalid'
const personal = () => parseSession({ ...grant(), image_group_ids: [1], group_platform: 'openai' })
const listing = (revision = 'a', model = 'chat', ttl = 60000) => {
  const now = Date.now()
  return {
    object: 'list',
    ag_catalog: {
      version: 1,
      mode: 'personal',
      user_id: 100,
      key_id: 7,
      group_id: 1,
      group_name: 'Group ' + revision,
      group_platform: 'openai',
      max_reasoning_effort: 'medium',
      availability: 'configured_not_live_verified',
      revision: revision.repeat(64),
      observed_at: new Date(now).toISOString(),
      valid_until: new Date(now + ttl).toISOString()
    },
    data: [
      {
        object: 'model',
        id: model,
        display_name: 'New name',
        vendor_id: 'example',
        vendor_name: 'Example',
        supported_endpoints: ['/v1/chat/completions'],
        context_window: 16000,
        max_output_tokens: 950,
        supports_vision: false,
        reasoning_efforts: ['medium', 'high'],
        pricing: {
          status: 'effective',
          currency: 'USD',
          rates: [
            { kind: 'input', unit: 'million_tokens', amount: '0.00000123' },
            { kind: 'output', unit: 'million_tokens', amount: '10.50' }
          ]
        }
      },
      {
        object: 'model',
        id: 'image',
        supported_endpoints: ['/v1/images/generations'],
        supports_image_generation: true,
        output_modalities: ['image'],
        pricing: {
          status: 'effective',
          currency: 'USD',
          rates: [{ kind: 'image', unit: 'image', size: '1K', amount: '0.01' }]
        }
      }
    ]
  }
}

function fixture(t: TestContext) {
  const session = personal()
  const c = new Connection(origin, session, async () => {})
  const calls: string[] = []
  let respond = async () => Response.json(listing())
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    assert.equal(url, origin + '/v1/models')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.method, 'GET')
    assert.equal(init.body, undefined)
    const headers = new Headers(init.headers)
    assert.equal(headers.get('Accept-Language'), language())
    assert.equal(headers.get('Authorization'), 'Bearer ' + c.session.access)
    return respond()
  })
  t.after(() => c.stop())
  return {
    c,
    calls,
    reply: (value: unknown) => (respond = async () => Response.json(value)),
    hold() {
      let release!: (result: Response) => void
      const pending = new Promise<Response>(resolve => (release = resolve))
      respond = () => pending
      return release
    }
  }
}

test('scoped labels and exact rates never become a route identity, a total or a worker price', async t => {
  const { c, calls } = fixture(t)
  const [row] = await c.models()
  assert.equal(row.id, 'chat')
  assert.equal(row.label, 'New name')
  assert.equal(row.vendor, 'Example')
  assert.deepEqual(row.efforts, ['medium'])
  assert.equal(row.images, false)
  assert.equal(c.wallets()[0].group, 'Group a')
  assert.equal(c.session.account.group, 'Projects')
  assert.equal(c.imagePrice(1, 'image')?.rates[0]?.amount, '0.01')
  assert.equal(c.imagePrice(1, 'image')?.rates.length, 1)
  assert.match(priceText(row.pricing!), /0\.00000123 USD.*10\.50 USD/)
  assert.ok(!('pricing' in routeModel(row)))
  const { modelLimits } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  assert.equal(contextBudget(row).output, 950)
  assert.equal(modelLimits(row).maxTokens, 950)
  assert.equal(modelLimits(row, 128).maxTokens, 128)
  assert.equal(modelLimits({ ...row, maxOutput: 1000000 }).maxTokens, 16000 - 4096)
  assert.equal(modelLimits({ ...row, maxOutput: 128000, context: 1000000 }).maxTokens, 128000)
  assert.equal(calls.length, 1)
})

test('the scoped projection keeps explicit denials even for a known vision and reasoning model', () => {
  const project = (caps: Record<string, unknown>) => {
    const data = listing('a', 'gpt-5.4')
    Object.assign(data.data[0], caps)
    return catalogRows(data, performance.now()).chat[0]
  }
  assert.equal(project({ input_modalities: ['image'] }), undefined)
  const denied = project({ supports_reasoning: false, supports_vision: false, input_modalities: ['text', 'image'] })
  assert.equal(denied.images, false)
  assert.equal(denied.efforts, undefined)
  const restricted = project({
    supports_vision: true,
    input_modalities: ['text'],
    reasoning_efforts: [],
    supported_reasoning_levels: ['high']
  })
  assert.equal(restricted.images, false)
  assert.equal(restricted.efforts, undefined)
  assert.equal(project({ supports_tools: false }), undefined)
  assert.equal(project({ supports_streaming: false }), undefined)
})

test('cache write is a base rate, with no invented interval', () => {
  const data = listing()
  const chat = data.data[0]
  const write = { kind: 'cache_write', unit: 'million_tokens', amount: '0.700' }
  const pricing = { ...chat.pricing, rates: [...chat.pricing.rates, write] }
  const row = catalogRows({ ...data, data: [{ ...chat, pricing }] }, performance.now()).chat[0]
  const text = priceText(row.pricing!)
  assert.ok(text.includes(tr('缓存写入（基础费率）')))
  assert.match(text, /0\.700 USD/)
  assert.doesNotMatch(text, /分钟|min\b/)
})

function tiered(revision: string, amount: string) {
  const data = listing(revision)
  const [chat, image] = data.data
  const second = { kind: 'image', unit: 'image', size: '2K', amount }
  const pricing = { ...image.pricing, rates: [...image.pricing.rates, second] }
  return { ...data, data: [chat, { ...image, pricing }] }
}

test('the image review discloses all known tiers, gaps, and the actual returned-size rule', t => {
  const initial = language()
  t.after(() => setLanguage(initial))
  const price = catalogRows(tiered('a', '0.02500'), performance.now()).imagePrices.get('image')!
  const largest = { kind: 'image' as const, unit: 'image' as const, size: '4K', amount: '0.075' }
  for (const locale of ['zh', 'en']) {
    setLanguage(locale)
    const text = imagePriceText(price, '1K')
    assert.match(text, /1K.*0\.01 USD.*2K.*0\.02500 USD/)
    assert.ok(text.includes(tr('按尺寸计费时，费用取决于实际返回的图片尺寸。')))
    assert.ok(text.includes(tr('未列出的尺寸档位费率未知。')))
    assert.ok(!text.includes(tr('所请求尺寸的费率未知。')))
    const omitted = imagePriceText({ status: 'effective', currency: 'USD', rates: [largest] }, '2K')
    assert.ok(omitted.includes(tr('所请求尺寸的费率未知。')))
    assert.match(omitted, /4K.*0\.075 USD/)
    assert.doesNotMatch(omitted, /2K.*USD/)
    const complete = imagePriceText(
      { status: 'effective', currency: 'USD', rates: [...price.rates, largest] },
      '1K'
    )
    assert.match(complete, /1K.*0\.01 USD.*2K.*0\.02500 USD.*4K.*0\.075 USD/)
    assert.ok(!complete.includes(tr('未列出的尺寸档位费率未知。')))
    for (const status of ['hidden', 'variable', 'unavailable'] as const) {
      const other = { status, currency: 'USD' as const, rates: [] as [] }
      const detail = imagePriceText(other, '2K')
      assert.ok(detail.includes(priceText(other)))
      assert.doesNotMatch(detail, /USD|1K|2K|4K/)
    }
  }
})

test('a change only to the 2K return rate invalidates a 1K approval before submission', async t => {
  const { c, reply, calls } = fixture(t)
  reply(tiered('a', '0.02'))
  await c.models()
  const workspace = await scratch(t)
  const config = {
    connection: c,
    workspace,
    onUsage: () => assert.fail('no generation')
  } as unknown as NativeConfig
  let reviews = 0
  const attempt = generatePicture(
    config,
    {
      approve: async review => {
        reviews++
        assert.equal(review.tier, '1K')
        assert.match(review.priceText!, /1K.*0\.01 USD.*2K.*0\.02 USD/)
        reply(tiered('b', '0.03'))
        return true
      },
      normalize: () => assert.fail('no image response')
    },
    { requester: 'chat', group: 1, model: 'image', size: '1024x1024', prompt: 'example', workspace },
    new AbortController().signal,
    { valid: async () => true, submitted: () => assert.fail('stale terms') }
  )
  await assert.rejects(attempt, rejects('catalogChanged'))
  assert.equal(reviews, 1)
  assert.deepEqual(calls, [origin + '/v1/models', origin + '/v1/models'])
  assert.match(imagePriceText(c.imagePrice(1, 'image'), '1K'), /2K.*0\.03 USD/)
})

test('reject cross-scope, invalid TTL, duplicate IDs, generation without approval and downgrade', async t => {
  const { c, reply } = fixture(t)
  await c.models()
  for (const h of [
    { mode: 'managed' },
    { user_id: 101 },
    { device_id: '1'.repeat(32) },
    { key_id: 8 },
    { group_id: 2 },
    { group_platform: 'anthropic' },
    { revision: 'b' },
    { group_name: 'wrong\u202e' },
    { valid_until: new Date(Date.now() + 90000).toISOString() }
  ]) {
    const data = listing()
    reply({ ...data, ag_catalog: { ...data.ag_catalog, ...h } })
    await assert.rejects(c.models(), rejects('protocol'))
    assert.deepEqual(c.imageAccess(1), [])
    assert.ok(c.catalogStatus(1).stale)
  }
  const data = listing()
  reply({ ...data, data: [...data.data, data.data[0]] })
  await assert.rejects(c.models(), rejects('protocol'))
  data.data[1].supports_image_generation = false
  reply(data)
  await assert.rejects(c.models(), rejects('protocol'))
  reply({ data: [{ id: 'anonymous-fallback' }] })
  await assert.rejects(c.models(), rejects('protocol'))
  const supervisor = { ...personal(), deviceId: 'a'.repeat(32), managed: true }
  const signed = new Connection(origin, supervisor, async () => {})
  t.after(() => signed.stop())
  c.session = supervisor
  reply(listing())
  await assert.rejects(signed.models(), rejects('protocol'))
  const signedData = listing()
  reply({ ...signedData, ag_catalog: { ...signedData.ag_catalog, device_id: supervisor.deviceId } })
  assert.equal((await signed.models())[0].id, 'chat')
})

test('an older success, a late 401 and a superseded image listing cannot win after replacement', async t => {
  const { c, hold, reply } = fixture(t)
  const delivered: string[][] = []
  c.onCatalog = (_, rows) => delivered.push((rows ?? []).map(row => row.id))
  const finish = hold()
  const first = c.models()
  await turn()
  const newer = listing('b', 'new')
  reply({ ...newer, data: newer.data.slice(0, 1) })
  await c.models(undefined, 1, 'refresh')
  finish(Response.json(listing()))
  await assert.rejects(first, rejects('catalogChanged'))
  assert.deepEqual(c.imageAccess(1), [])
  const refuse = hold()
  const delayed = c.models()
  await turn()
  await c.adopt(personal(), async () => {})
  reply(listing('c'))
  await c.models()
  refuse(Response.json({}, { status: 401 }))
  await assert.rejects(delayed, rejects('catalogChanged'))
  assert.deepEqual(delivered, [['new'], ['chat']])
  assert.deepEqual(c.imageAccess(1), ['image'])
  const restore = hold()
  const racing = c.models()
  await turn()
  assert.ok(c.withdrawImages(1, c.session.access, c.imageListing(1)))
  restore(Response.json(listing('d')))
  await assert.rejects(racing, rejects('catalogChanged'))
  assert.deepEqual(c.imageAccess(1), [])
})

test('invalid and undisclosed rates never become zero, mixed units or a fallback charge', () => {
  const projection = (data: ReturnType<typeof listing>) => catalogRows(data, performance.now()).chat[0]
  for (const amount of ['', null, 0, '-1', '1e3', '01', '1'.repeat(49)]) {
    const data = listing()
    Object.assign(data.data[0].pricing.rates[0], { amount })
    assert.deepEqual(projection(data).pricing, { status: 'unavailable', currency: 'USD', rates: [] })
  }
  for (const status of ['variable', 'hidden', 'unavailable']) {
    const data = listing()
    data.data[0].pricing.status = status
    assert.deepEqual(projection(data).pricing, { status, currency: 'USD', rates: [] })
  }
  const data = listing()
  data.data[0].pricing.rates[1].unit = 'request'
  assert.equal(projection(data).pricing?.status, 'unavailable')
})

test('an authenticated output limit stays scoped to its route and never buys a second attempt', async t => {
  const { c, reply, calls } = fixture(t)
  const data = listing('a', 'claude-opus-5-5')
  data.data[0].context_window = 1000000
  data.data[0].max_output_tokens = 128000
  reply(data)
  const [m] = await c.models()
  const { modelLimits } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  const before = c.catalogGuard(1, true, 'run')
  for (let step = 1; step <= 20; ++step) {
    assert.equal(modelLimits(routeModel(m)).maxTokens, 128000)
    assert.equal(contextBudget(m).output, 128000)
    assert.ok(before())
  }
  assert.equal(calls.length, 1)
  assert.equal(modelLimits(m, 128).maxTokens, 128)
  assert.equal(modelLimits({ ...m, cap: 32768 }).maxTokens, 32768 - 4096)
  const update = structuredClone(data)
  update.ag_catalog.revision = 'b'.repeat(64)
  update.data[0].max_output_tokens = 512
  reply(update)
  const [smaller] = await c.models(undefined, 1, 'refresh')
  assert.equal(modelLimits(routeModel(smaller)).maxTokens, 512)
  assert.equal(before(), false)
  const current = c.catalogGuard(1, true, 'run')
  c.setLocalPauses([1])
  c.setLocalPauses([])
  assert.equal(current(), false)
  assert.deepEqual(calls, [origin + '/v1/models', origin + '/v1/models'])
})

test('a stale quote cannot authorize a new step after a price change, withdrawal or rollback', async t => {
  const { c, reply, calls } = fixture(t)
  await c.models()
  const approved = c.catalogGuard(1)
  await Promise.all([c.models(), c.models()])
  assert.equal(calls.length, 2)
  assert.ok(approved())
  const changed = listing('b')
  changed.data[1].pricing.rates[0].amount = '0.02'
  reply(changed)
  await c.models(undefined, 1, 'refresh')
  assert.ok(!approved())
  assert.equal(c.imagePrice(1, 'image')?.rates[0]?.amount, '0.02')
  reply(listing())
  await c.models()
  assert.ok(!approved())
  const current = c.catalogGuard(1)
  const inconsistent = listing()
  inconsistent.data[0].pricing.rates[0].amount = '1'
  reply(inconsistent)
  await assert.rejects(c.models(), rejects('protocol'))
  assert.ok(!current())
  assert.deepEqual(c.imageAccess(1), [])
})

test('a contradictory manual quote stops new dispatch, retains the choice and never replaces a newer receipt', async t => {
  const { c, reply, calls, hold } = fixture(t)
  const rows = await c.models()
  const config = {
    group: 1, model: 'chat', groups: [{ id: 1, models: rows }], connection: c
  } as NativeConfig
  const path = '/ag-1/v1/chat/completions'
  const route = nativeGroups(config).get(path)!
  const old = (['request', 'review', 'run'] as const).map(kind => c.catalogGuard(1, true, kind))
  const delivery = c.imageDeliveryGuard(1, 'image')
  const sync = () => c.models(undefined, 1, 'sync')
  const release = hold()
  const network = sync()
  await turn()
  release(new Response(null, { status: 503 }))
  await assert.rejects(network)
  assert.ok(route.current() && old.every(check => check()))
  const added = listing('b')
  added.data.push({ ...added.data[0], id: 'another' })
  reply(added)
  await sync()
  assert.ok(route.current() && old.every(check => check()))
  const changed = structuredClone(added)
  changed.data[0].pricing.rates[0].amount = '1'
  const events: unknown[] = []
  c.onCatalog = (...args) => events.push(args)
  reply(changed)
  await assert.rejects(sync(), rejects('protocol'))
  assert.deepEqual(events, [[1, undefined, undefined, true]])
  assert.equal(delivery(), 'expired')
  assert.ok(c.catalogStatus(1).needsVerification)
  assert.equal(c.imagePrice(1, 'image'), undefined)
  assert.ok(!route.current() && !c.catalogGuard(1)() && old.every(check => !check()))
  assert.equal(calls.length, 4)
  const restored = listing('c')
  restored.data = changed.data
  reply(restored)
  const fresh = await sync()
  assert.equal(fresh[0].pricing?.rates[0]?.amount, '1')
  const approved = c.catalogGuard(1, true, 'review')
  assert.ok(approved() && !route.current() && old.every(check => !check()))
  const delayed = hold()
  const pending = sync()
  await turn()
  reply(restored)
  await c.models(undefined, 1, 'refresh')
  const stale = structuredClone(restored)
  stale.data[0].pricing.rates[0].amount = '2'
  delayed(Response.json(stale))
  await assert.rejects(pending, rejects('catalogChanged'))
  assert.ok(approved() && !c.catalogStatus(1).needsVerification)
  assert.equal(calls.length, 7)
})

test('a disputed rate leaves the selected model, local draft and delivered result in place until review', async t => {
  const store = new LocalStore(await scratch(t), origin, {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => Buffer.from(text).reverse(),
    decryptStringAsync: async bytes => ({ result: Buffer.from(bytes).reverse().toString(), shouldReEncrypt: false })
  })
  await store.write({ session: personal() })
  const selected = 'claude-haiku-5-5'
  let data = listing('a', selected)
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.method, 'GET')
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 1 })
    assert.equal(url, origin + '/v1/models')
    reads++
    return Response.json(data)
  })
  const app = new Workbench({
    origin, runtime: {}, processEnv: {}, theme: () => false, notify() {}, store
  } as unknown as Host)
  await app.init()
  t.after(async () => { await app.close() })
  app.state.workspace = 'fixture'
  const { connection } = app.harness('fixture', () => {})
  if ('employeeRoute' in connection) throw Error('expected personal grant')
  const previous = connection.catalogGuard(1, true, 'run')
  const draft = { 'dsh.conversation.saved': '{"draft":"unsent"}' }
  const mirror = await app.clientState(connection)
  mirror.apply(draft)
  await mirror.flush()
  const answer = await app.nativeTrace('saved', {
    id: 'done', model: selected, input: 'first', files: [], answer: 'delivered', phase: 'done',
    drafts: [], steps: 1, at: Date.now()
  }, connection)
  const sync = () => app.refreshModels(1, connection, new AbortController().signal, true)
  data.data[0].pricing.rates[0].amount = '1'
  await assert.rejects(sync(), rejects('protocol'))
  const stale = app.product()
  assert.equal(stale.model, selected)
  assert.equal(stale.catalogs[1][0].id, selected)
  assert.equal(stale.catalogs[1][0].priceText, undefined)
  assert.equal(stale.catalogs[1][0].pricing, undefined)
  assert.equal(stale.groups[0].needsVerification, true)
  assert.equal(stale.groups[0].quoteIssue, true)
  assert.equal(stale.groups[0].validUntil, undefined)
  const pending = connection.catalogGuard(1, true, 'review')
  for (const mode of ['read', 'refresh'] as const) {
    await assert.rejects(connection.models(undefined, 1, mode), rejects('protocol'))
    const held = app.product()
    assert.equal(held.model, selected)
    assert.equal(held.groups[0].quoteIssue, true)
    assert.ok(!held.groups[0].stale && held.groups[0].needsVerification)
    assert.deepEqual(held.catalogs[1].map(m => [m.id, m.pricing, m.priceText]), [[selected, undefined, undefined]])
    assert.equal(connection.catalogGuard(1)(), false)
    assert.equal(connection.imagePrice(1, 'image'), undefined)
    assert.ok(!pending() && !previous())
  }
  assert.equal(previous(), false)
  data = { ...listing('b'), data: data.data }
  await sync()
  assert.equal(app.product().model, selected)
  assert.equal(app.product().groups[0].quoteIssue, undefined)
  assert.ok(!pending())
  assert.equal(app.product().catalogs[1][0]?.pricing?.rates[0]?.amount, '1')
  assert.equal(previous(), false)
  assert.ok(connection.catalogGuard(1, true, 'review')())
  assert.deepEqual((await app.clientState(connection)).seed(), draft)
  assert.deepEqual(await app.nativeTrace('saved', undefined, connection), answer)
  assert.equal(reads, 5)
})

test('a disputed quote at a Graph checkpoint blocks the next step until a new explicit review', async t => {
  const { c, reply, calls } = fixture(t)
  const data = listing()
  reply(data)
  const [first] = await c.models()
  const plan = (...ids: string[]) => commandPlan({
    nodes: ids.map(id => ({ id, x: 0, y: 0, wallet: 1, model: first.id, label: id, instruction: id })),
    links: ids.slice(1).map((to, i) => ({ from: ids[i], to }))
  }, c.wallets())
  const sent: string[] = []
  const review = (model: typeof first, accept: boolean) => {
    const current = c.catalogGuard(1, true, 'review')
    return confirmGraph({
      summary: priceText(model.pricing!), pages: [], signal: c.signal,
      check: () => assert.ok(current()), checkPolicy: async () => {}
    }, async dialog => accept ? dialog.buttons.indexOf(tr('运行一次')) : dialog.cancelId)
  }
  const run = (flow: ReturnType<typeof plan>, model: typeof first, checkpoint: () => Promise<void>) => runGraph({
    connection: c, signal: c.signal, model, blocks: [], phase() {}, delta() {},
    runtime: { node: '', worker: '', scratch: '' }
  }, flow, [], checkpoint, async stage => {
    assert.ok(stage.currentCatalog?.())
    sent.push(stage.stageLabel + '/' + stage.model.pricing?.rates[0]?.amount)
    return { answer: 'delivered', drafts: [] }
  })
  const initial = plan('first', 'second')
  assert.ok(await review(first, true))
  const original = c.catalogGuard(1, true, 'run')
  await assert.rejects(run(initial, first, async () => {
    data.data[0].pricing.rates[0].amount = '3'
    await assert.rejects(c.models(undefined, 1, 'sync'), rejects('protocol'))
  }), rejects('protocol'))
  assert.equal(initial.stages[0].result, 'delivered')
  assert.ok(c.catalogStatus(1).quoteIssue && !original())
  assert.deepEqual(sent, ['first/0.00000123'])
  assert.equal(calls.length, 5)
  data.ag_catalog.revision = 'b'.repeat(64)
  const [fresh] = await c.models(undefined, 1, 'sync')
  assert.ok(!original() && !c.catalogStatus(1).quoteIssue)
  assert.equal(await review(fresh, false), false)
  assert.deepEqual(sent, ['first/0.00000123'])
  assert.ok(await review(fresh, true))
  await run(plan('second'), fresh, async () => {})
  assert.deepEqual(sent, ['first/0.00000123', 'second/3'])
  assert.ok(!original())
})

test('a disputed quote is scoped to its wallet even for identical model IDs and revisions', async t => {
  const root = grant()
  const other = 'agd1.' + root.access_token.split('.')[1] + '.' + nonce()
  const session = parseSession({ ...root, group_platform: 'openai', wallets: [
    { group_id: 2, group_name: 'Group a', group_platform: 'openai', key_id: 8, access_token: other }
  ] })
  const c = new Connection(origin, session, async () => {})
  t.after(() => c.stop())
  const first = listing(), second = listing()
  Object.assign(second.ag_catalog, { group_id: 2, key_id: 8 })
  second.data[0].pricing.rates[0].amount = '2'
  const visits: number[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, origin + '/v1/models')
    assert.equal(init.method, 'GET')
    const secondGroup = new Headers(init.headers).get('authorization') === 'Bearer ' + other
    visits.push(secondGroup ? 2 : 1)
    return Response.json(secondGroup ? second : first)
  })
  const read = (group: number) => c.models(undefined, group, 'sync')
  await read(1)
  await read(2)
  const a = c.catalogGuard(1, true, 'run'), b = c.catalogGuard(2, true, 'run')
  first.data[0].pricing.rates[0].amount = '3'
  await assert.rejects(read(1), rejects('protocol'))
  await assert.rejects(c.models(), rejects('protocol'))
  assert.ok(!a() && b() && !c.catalogStatus(2).quoteIssue)
  second.ag_catalog.revision = 'b'.repeat(64)
  const [otherModel] = await read(2)
  const flow = commandPlan({
    nodes: [{ id: 'B', wallet: 2, model: 'chat', x: 0, y: 0, label: 'B', instruction: 'B' }],
    links: []
  }, c.wallets())
  const sent: unknown[] = []
  await runGraph({
    connection: c, signal: c.signal, model: otherModel, blocks: [], phase() {}, delta() {},
    runtime: { node: '', worker: '', scratch: '' }
  }, flow, [], async () => {}, async stage => {
    assert.ok(stage.currentCatalog?.() && b() && !a())
    sent.push([stage.wallet, stage.model.id, stage.model.pricing?.rates[0]?.amount])
    return { answer: 'B', drafts: [] }
  })
  assert.deepEqual(sent, [[2, 'chat', '2']])
  assert.ok(c.catalogStatus(1).quoteIssue && !c.catalogGuard(1)() && b())
  first.ag_catalog.revision = 'c'.repeat(64)
  assert.equal((await read(1))[0].pricing?.rates[0]?.amount, '3')
  assert.ok(!a() && b() && c.catalogGuard(1, true, 'review')())
  assert.deepEqual(visits, [1, 2, 1, 1, 2, 2, 2, 1])
})

test('quote protection cannot mask revocation, removal, capability loss or invalid data', async t => {
  const { c, reply, hold } = fixture(t)
  const enter = async () => {
    reply(listing())
    await c.models()
    const data = listing()
    data.data[0].pricing.rates[0].amount = '3'
    reply(data)
    await assert.rejects(c.models(undefined, 1, 'sync'), rejects('protocol'))
    assert.equal(c.catalogStatus(1).quoteIssue, true)
    return data
  }
  for (const change of ['key', 'group', 'capability', 'removed', 'invalid', 'unknown']) {
    const data = await enter()
    if (change === 'key') data.ag_catalog.key_id++
    if (change === 'group') data.ag_catalog.group_id++
    if (change === 'capability') data.data[0].context_window = 8000
    if (change === 'removed') data.data.shift()
    if (change === 'invalid') Reflect.deleteProperty(data.data[0].pricing.rates[0], 'amount')
    if (change === 'unknown') Object.assign(data.data[0], { unknown_policy: true })
    reply(data)
    await assert.rejects(c.models(), rejects('protocol'))
    assert.deepEqual(c.catalogStatus(1), { stale: true })
    assert.ok(!c.catalogGuard(1)())
  }
  await enter()
  const release = hold()
  const pending = c.models()
  await turn()
  release(new Response(null, { status: 401 }))
  await assert.rejects(pending, rejects('expired'))
  assert.deepEqual(c.catalogStatus(1), { stale: true })
  assert.ok(!c.catalogGuard(1)())
})

test('a first Web quote crossing UTC minute in transit seeds display only and legacy Sync is explicit', async t => {
  const now = Date.UTC(2026, 11, 16, 2, 10, 59, 997)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now })
  t.mock.method(performance, 'now', () => Date.now() - now)
  const session = personal()
  const selected = 'gpt-6.3-astra'
  const old = listing('a', selected, 3)
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.method, 'GET')
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 1 })
    assert.equal(url, origin + '/v1/models')
    if (++reads === 1) {
      t.mock.timers.tick(15)
      return Response.json(old)
    }
    const next = listing('b', selected)
    next.data.push({ ...next.data[0], id: 'new-model' })
    return Response.json(next)
  })
  const app = new Workbench({
    origin, runtime: {}, processEnv: {}, theme: () => false, notify() {},
    store: {
      restore: async () => ({ device: { session } }), profile: async () => ({}),
      last: async () => undefined, saveProfile: async () => {}
    }
  } as unknown as Host)
  await app.init()
  t.after(async () => { await app.close() })
  const profile = app.product()
  assert.equal(profile.model, selected)
  assert.ok(profile.groups[0].needsVerification)
  assert.equal(profile.catalogs[1][0].pricing, undefined)
  assert.equal(profile.catalogs[1][0].priceText, undefined)
  assert.deepEqual(profile.groups[0].generation, ['image'])
  app.state.workspace = 'fixture'
  const config = app.harness('fixture', () => {})
  const c = config.connection
  if ('employeeRoute' in c) throw Error('expected personal grant')
  const route = nativeGroups(config).get('/ag-1/v1/chat/completions')!
  assert.ok(!route.current() && !c.catalogGuard(1)())
  assert.equal(c.imageAccess(1), undefined)
  assert.equal(c.imagePrice(1, 'image'), undefined)
  t.mock.timers.tick(121000)
  assert.equal(reads, 1)
  assert.throws(() => catalogRows(old, performance.now(), Date.now()), rejects('catalogChanged'))
  await c.models()
  assert.ok(route.current())
  assert.deepEqual(app.state.models.map(m => m.id), [selected])
  await app.action({ type: 'sync' })
  assert.equal(app.state.model, selected)
  assert.deepEqual(app.state.models.map(m => m.id), [selected, 'new-model'])
  assert.equal(reads, 3)
})

test('Web key scope survives idle and check-only GETs, only manual Sync admits new IDs', async t => {
  const now = Date.UTC(2026, 11, 16, 1, 10, 59, 999)
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now })
  t.mock.method(performance, 'now', () => Date.now() - now)
  const { c, calls, reply, hold } = fixture(t)
  const haiku = 'claude-haiku-5-5', opus = 'claude-opus-5-5'
  let saved: { models: { id: string }[]; images: string[] } | undefined
  c.membership = () => saved
  c.onCatalog = (_, rows, error) => {
    if (rows && !error) saved = { models: rows, images: ['image'] }
  }
  const original = listing('a', haiku, 1)
  original.data.push({ ...original.data[0], id: opus })
  reply(original)
  assert.deepEqual((await c.models()).map(m => m.id), [haiku, opus])
  const approved = c.catalogGuard(1, true, 'run')
  const pending = c.catalogGuard(1, true, 'review')
  t.mock.timers.tick(660001)
  assert.equal(calls.length, 1)
  assert.ok(!approved() && !pending() && c.catalogStatus(1).needsVerification)
  assert.deepEqual(saved?.models.map(m => m.id), [haiku, opus])
  // Isolate catalogue traffic from a normal access-token rotation.
  c.session.renewAt = Date.now() + 500000
  const upstream = listing('b', opus)
  upstream.ag_catalog.group_name = '本地化'
  upstream.data.push({ ...upstream.data[0], id: haiku }, { ...upstream.data[0], id: 'new-model' })
  reply(upstream)
  for (const rows of await Promise.all([c.models(), c.models()]))
    assert.deepEqual(rows.map(m => m.id), [opus, haiku])
  assert.ok(approved() && !pending())
  assert.equal(calls.length, 2)
  t.mock.timers.tick(120001)
  assert.equal(calls.length, 2)
  const release = hold()
  const check = c.models()
  const sync = () => c.models(undefined, 1, 'sync')
  const both = Promise.all([sync(), sync()])
  await turn()
  const fresh = listing('c', opus)
  fresh.data = upstream.data
  reply(fresh)
  release(Response.json(fresh))
  assert.equal((await check).length, 2)
  for (const rows of await both) assert.equal(rows.length, 3)
  assert.ok(approved() && !pending())
  assert.equal(calls.length, 4)
  const fail = hold()
  const failure = sync()
  await turn()
  fail(new Response(null, { status: 503 }))
  await assert.rejects(failure)
  assert.ok(approved())
  assert.equal(saved?.models.length, 3)
  const changed = structuredClone(fresh)
  changed.ag_catalog.revision = 'd'.repeat(64)
  changed.data[0].pricing.rates[0].amount = '2'
  reply(changed)
  await c.models()
  assert.ok(!approved())
  assert.equal(calls.length, 6)
})

const chatOnlyRoutes = ['kimi-k2.6', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'claude-fable-5-2']
for (const saved of [undefined, 'historical-id', 'removed-id', ...chatOnlyRoutes]) {
  test('a scoped first choice cannot replace workspace history or a saved route: ' + (saved ?? 'none'), async t => {
    const root = await scratch(t)
    const session = personal()
    const allowed = 'claude-opus-5-5'
    const old = saved && chatOnlyRoutes.includes(saved) ? saved : 'historical-id'
    let data = listing('a', old)
    if (!saved) data.data = []
    if (saved === 'removed-id') data.data.push({ ...data.data[0], id: allowed })
    let reads = 0
    let offline = false
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(init.method, 'GET')
      if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 1 })
      assert.equal(url, origin + '/v1/models')
      reads++
      return offline ? new Response('', { status: 503 }) : Response.json(data)
    })
    const draft = { preferredModel: saved }
    const store = {
      restore: async () => ({ device: { session } }), profile: async () => ({}),
      last: async () => root, history: async () => ({ draft, tasks: [{ id: 'preserved', turns: [] }] }),
      folder: async () => {}, saveProfile: async () => {}, save: async () => {},
      clientState: async () => undefined, saveClientState: async () => {}
    }
    const app = new Workbench({
      origin, runtime: {}, processEnv: {}, theme: () => false, notify() {}, store
    } as unknown as Host)
    await app.init()
    t.after(async () => { await app.close() })
    assert.equal(reads, 1)
    assert.ok(app.state.account)
    assert.equal(app.state.workspace, root)
    assert.equal(app.state.tasks[0].id, 'preserved')
    assert.equal(app.state.model, saved === old ? old : undefined)
    assert.equal(app.state.issue, saved === old ? undefined : saved ? 'model' : 'noModels')
    if (saved && chatOnlyRoutes.includes(saved)) {
      assert.throws(() => app.harness(root, () => {}), rejects('model'))
      assert.equal(app.state.model, saved)
      assert.equal(reads, 1)
      const defaultMode = app.state.defaultPermission
      await app.action({ type: 'permission', scope: 'session', mode: 'chat' })
      assert.equal(app.state.draft?.permission, 'chat')
      assert.equal(app.state.defaultPermission, defaultMode)
      await app.action({ type: 'model', id: saved })
      assert.equal(app.state.model, saved)
      assert.equal(app.state.draft?.preferredModel, saved)
      assert.equal(app.state.tasks[0].id, 'preserved')
      assert.throws(() => app.harness(root, () => {}), rejects('model'))
      assert.equal(reads, 1)
      offline = true
      await app.action({ type: 'sync' })
      assert.equal(app.state.model, saved)
      assert.equal(app.state.draft?.preferredModel, saved)
      return
    } else if (saved !== old) assert.throws(() => app.harness(root, () => {}), rejects('workspace'))
    else {
      const { connection } = app.harness(root, () => {})
      assert.equal(app.canResumeWorkspace(connection, root), false)
      await app.clientState(connection)
      assert.equal(app.canResumeWorkspace(connection, root), true)
      assert.equal(app.canResumeWorkspace(connection, root + '-elsewhere'), false)
      const other = new Connection(origin, personal(), async () => {})
      assert.equal(app.canResumeWorkspace(other, root), false)
      other.stop()
      data = listing('b', allowed)
      await app.action({ type: 'sync' })
      assert.equal(app.state.model, undefined)
      assert.equal(app.canResumeWorkspace(connection, root), true)
      connection.stop()
      assert.equal(app.canResumeWorkspace(connection, root), false)
      return
    }
    offline = true
    await app.action({ type: 'sync' })
    assert.equal(app.state.model, undefined)
    assert.equal(app.state.draft?.preferredModel, saved)
    offline = false
    data = listing('b', old)
    data.data.push({ ...data.data[0], id: allowed })
    await app.action({ type: 'sync' })
    assert.equal(reads, 3)
    assert.equal(app.state.model, undefined)
    assert.equal(app.state.draft?.preferredModel, saved)
    assert.equal(app.state.tasks[0].id, 'preserved')
    await app.action({ type: 'model', id: old })
    assert.equal(app.state.model, undefined)
    await assert.rejects(app.productGroup(1, old), rejects('model'))
    await app.action({ type: 'model', id: allowed })
    assert.equal(app.state.model, allowed)
    assert.equal(app.state.draft?.preferredModel, allowed)
    assert.equal(reads, 3)
  })
}

// Workbench / LocalStore boundary only. A mounted Electron view and the
// actual editor contents on return require separate window verification.
for (const cold of [false, true]) {
  test(cold ? 'cold chat task needs an explicit tool selection before reopening a Host'
    : 'a separate chat task can return to the same mounted workspace without replacing its draft', async t => {
    const root = await scratch(t)
    const folder = await scratch(t)
    const local = () => new LocalStore(root, origin, {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async text => Buffer.from(text).reverse(),
      decryptStringAsync: async bytes => ({ result: Buffer.from(bytes).reverse().toString(), shouldReEncrypt: false })
    })
    const session = personal()
    const store = local()
    await store.write({ session })
    await store.folder(session.owner, folder)
    const tool = 'claude-haiku-5-5'
    const chat = cold ? 'claude-fable-5-2' : 'gpt-6.1-terra'
    const draft = { 'dsh.conversation.saved': '{"draft":"original unsent workbench text"}' }
    const posts: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      if (init.method !== 'GET') posts.push(url)
      assert.equal(init.method, 'GET')
      if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 1 })
      assert.equal(url, origin + '/v1/models')
      const data = listing('a', tool)
      data.data.push({ ...data.data[0], id: chat })
      return Response.json(data)
    })
    const start = async () => {
      const bench = new Workbench({
        origin, runtime: {}, processEnv: {}, theme: () => false, notify() {}, store: local()
      } as unknown as Host)
      await bench.init()
      assert.equal(bench.state.workspace, folder)
      return bench
    }
    let app = await start()
    t.after(async () => { await app.close() })
    const native = app.harness(root, () => {})
    const original = native.connection
    if ('employeeRoute' in original) throw Error('expected personal grant')
    assert.equal(native.model, tool)
    const client = await app.clientState(original)
    client.apply(draft)
    await client.flush()
    const defaults = app.state.defaultPermission
    await app.action({ type: 'permission', scope: 'session', mode: 'chat' })
    await app.action({ type: 'model', id: chat })
    assert.equal(app.state.model, chat)
    assert.equal(app.state.defaultPermission, defaults)
    assert.equal(app.state.draft?.permission, 'chat')
    assert.equal(app.state.draft?.preferredModel, chat)
    assert.deepEqual(client.seed(), draft)
    assert.throws(() => app.harness(root, () => {}), rejects('model'))
    if (cold) {
      await app.close()
      app = await start()
      assert.equal(app.canResumeWorkspace(original, folder), false)
      assert.equal(app.state.model, chat)
      assert.equal(app.state.draft?.permission, 'chat')
      assert.equal(app.state.draft?.preferredModel, chat)
      assert.throws(() => app.harness(root, () => {}), rejects('model'))
      await app.action({ type: 'model', id: tool })
      assert.equal(app.state.model, tool)
      const next = app.harness(root, () => {})
      assert.equal(next.model, tool)
      if ('employeeRoute' in next.connection) throw Error('expected personal grant')
      assert.notEqual(next.connection, original)
      assert.deepEqual((await app.clientState(next.connection)).seed(), draft)
    } else {
      assert.ok(app.canResumeWorkspace(original, folder))
      assert.ok(!app.canResumeWorkspace(original, folder + '-other'))
      assert.equal(native.model, tool)
      assert.deepEqual((await app.clientState(original)).seed(), draft)
      assert.equal(app.state.draft?.preferredModel, chat)
    }
    assert.deepEqual(posts, [])
  })
}

test('cold restore isolates adopted IDs and choices by key and account, even during late Sync', async t => {
  const root = await scratch(t)
  const local = () => new LocalStore(root, origin, {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => Buffer.from(text).reverse(),
    decryptStringAsync: async bytes => ({ result: Buffer.from(bytes).reverse().toString(), shouldReEncrypt: false })
  })
  const haiku = 'claude-haiku-5-5', opus = 'claude-opus-5-5'
  let data = listing('a', haiku)
  data.data.push({ ...data.data[0], id: opus })
  let wait: Promise<void> | undefined
  let reads = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.method, 'GET')
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 1 })
    assert.equal(url, origin + '/v1/models')
    reads++
    await wait
    return Response.json(data)
  })
  const start = async (owner = 100, key = 7) => {
    const store = local()
    data.ag_catalog.user_id = owner
    data.ag_catalog.key_id = key
    data.ag_catalog.observed_at = new Date().toISOString()
    data.ag_catalog.valid_until = new Date(Date.now() + 30000).toISOString()
    const session = parseSession({ ...grant(owner, key), image_group_ids: [1], group_platform: 'openai' })
    await store.write({ session })
    const bench = new Workbench({
      origin, runtime: {}, processEnv: {}, theme: () => false, notify() {}, store
    } as unknown as Host)
    await bench.init()
    assert.equal(bench.state.issue, undefined)
    return bench
  }
  await local().saveProfile('100', { models: { 1: opus }, tuning: { ['1/' + haiku]: { cap: 12000 } } })
  let app = await start()
  const view = (): ModelMemory => app.product().modelMemory[1]
  assert.equal(app.state.model, haiku)
  assert.deepEqual(view().preferences, [])
  const pick = (model: string, effort: unknown, sequence = app.product().catalogSequence) =>
    app.rememberModel({ group: 1, model, effort, category: 'example', sequence })
  await app.setTuning(1, haiku, 8192, 'medium')
  await Promise.all([pick(haiku, 'medium'), pick(opus, 'medium'), pick(haiku, null)])
  const star = { group: 1, model: opus, favourite: true, sequence: app.product().catalogSequence }
  await Promise.all([app.rememberModel(star), app.rememberModel(star)])
  await assert.rejects(app.rememberModel({ ...star, effort: null }), rejects('invalid'))
  assert.deepEqual(view().favourites, [opus])
  await assert.rejects(pick(haiku, 'invalid'), rejects('model'))
  await assert.rejects(pick(haiku, null, 0), rejects('catalogChanged'))
  assert.equal(view().selected, haiku)
  assert.equal(view().category, 'example')
  assert.deepEqual(view().preferences.find(p => p.id === haiku),
    { id: haiku, cap: 8192, childEffort: 'medium', effort: null })
  await app.close()
  data.data.push({ ...data.data[0], id: 'new-model' })
  data.ag_catalog.revision = 'b'.repeat(64)
  for (const [owner, key] of [[100, 8], [101, 7]]) {
    app = await start(owner, key)
    assert.equal(view().selected, undefined)
    assert.deepEqual(view().favourites, [])
    assert.deepEqual(view().preferences, [])
    assert.equal(view().models.length, 3)
    await app.close()
  }
  app = await start()
  assert.equal(view().selected, haiku)
  assert.equal(view().models.length, 2)
  assert.deepEqual(view().favourites, [opus])
  assert.equal(app.product().catalogs[1][0].cap, 8192)
  assert.equal(view().preferences.find(p => p.id === haiku)?.effort, null)
  app.state.workspace = 'fixture'
  const { connection } = app.harness('fixture', () => {})
  if ('employeeRoute' in connection) throw Error('expected personal grant')
  let release!: () => void
  wait = new Promise(resolve => { release = resolve })
  const sync = app.refreshModels(1, connection, new AbortController().signal, true)
  await turn()
  await pick(opus, 'medium')
  release()
  await sync
  assert.equal(view().selected, opus)
  assert.equal(view().models.length, 3)
  assert.doesNotMatch(JSON.stringify(view()), /pricing|\bkey_id\b|token|valid_until|USD|0\.00000123/)
  await app.close()
  app = await start()
  assert.equal(app.state.model, opus)
  await app.rememberModel({ ...star, sequence: app.product().catalogSequence, favourite: false })
  assert.deepEqual(view().favourites, [])
  assert.equal(view().selected, opus)
  assert.equal(view().preferences.find(p => p.id === opus)?.effort, 'medium')
  assert.equal(view().models.length, 3)
  await app.close()
  assert.equal(reads, 6)
  assert.deepEqual((await local().profile('100')).models, { 1: opus })
  assert.equal(savedModels({ models: [], images: [], preferences: 'bad' }), undefined)
  assert.equal(personalScope('100', undefined), undefined)
})

test('continuous scoped leases keep the route and confirmed stages, never a pending quote or a gap', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() })
  const start = Date.now()
  t.mock.method(performance, 'now', () => Date.now() - start)
  const { c, calls, reply, hold } = fixture(t)
  reply(listing('a', 'chat', 5000))
  await c.models()
  const route = c.catalogGuard(1, true, 'route')
  const approved = c.catalogGuard(1)
  const pending = c.catalogGuard(1, true, 'review')
  for (const [advance, ttl] of [[3500, 7000], [4900, 11000], [7700, 3000]]) {
    const release = hold()
    t.mock.timers.tick(advance)
    const joined = c.models()
    await turn()
    release(Response.json(listing('a', 'chat', ttl)))
    await Promise.all([c.models(), joined])
    assert.ok(route() && approved())
  }
  assert.equal(calls.length, 4)
  assert.equal(pending(), false)
  const late = hold()
  t.mock.timers.tick(2100)
  const renewal = c.models()
  await turn()
  t.mock.timers.tick(901)
  assert.ok(!route() && !approved() && c.catalogStatus(1).needsVerification)
  late(Response.json(listing('a', 'chat', 9000)))
  await renewal
  assert.ok(c.catalogGuard(1)() && !approved() && route())
  const reconnected = c.catalogGuard(1)
  c.invalidateCatalogs()
  reply(listing('a', 'chat', 9000))
  await c.models()
  assert.ok(!reconnected() && c.catalogGuard(1)())
  await c.stop()
  t.mock.timers.tick(20000)
  assert.equal(calls.length, 6)
})

test('late timer after a wall-clock jump cannot silently splice two same-price approvals', async t => {
  const now = Date.now()
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now })
  const { c, reply } = fixture(t)
  reply(listing('a', 'chat', 3000))
  await c.models()
  const before = c.catalogGuard()
  const events: number[] = []
  c.onCatalog = (_id, rows) => events.push(rows?.length ?? -1)
  t.mock.timers.setTime(now + 4000)
  assert.equal(before(), false)
  reply(listing('a', 'chat', 8000))
  await c.models()
  assert.deepEqual(events, [1])
  assert.ok(c.catalogGuard()() && !before())
})

test('timer expiry drains an approved image only and cannot erase a fresher read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { c, reply, calls } = fixture(t)
  reply(listing('a', 'chat', 5000))
  await c.models()
  const approved = c.catalogGuard(1)
  reply(listing('b'))
  await c.models()
  const latest = c.catalogGuard(1)
  t.mock.timers.tick(5001)
  assert.ok(approved() && latest())
  t.mock.timers.tick(60001)
  assert.ok(!latest())
  assert.ok(c.deliveryAllowed(1, 'image'))
  assert.ok(!c.deliveryAllowed(1, 'unapproved'))
  assert.equal(c.imageAccess(1), undefined)
  assert.equal(c.imagePrice(1, 'image'), undefined)
  assert.equal(calls.length, 2)
  c.invalidateCatalogs()
  assert.ok(!c.deliveryAllowed(1, 'image'))
})

test('permission and device scope are checked again before delayed rows can enter memory', async t => {
  const { c, hold, reply } = fixture(t)
  const delayed = hold()
  const read = c.models()
  await turn()
  c.session.deviceId = 'd'.repeat(32)
  delayed(Response.json(listing()))
  await assert.rejects(read, rejects('catalogChanged'))
  assert.deepEqual(c.imageAccess(1), [])
  const data = listing()
  c.session.imageGroupIds = []
  reply({ ...data, ag_catalog: { ...data.ag_catalog, device_id: c.session.deviceId } })
  assert.equal((await c.models())[0].id, 'chat')
  assert.equal(c.imageAccess(1), undefined)
  assert.equal(c.imagePrice(1, 'image'), undefined)
})

function deviceFixture(t: TestContext) {
  const deviceId = 'd'.repeat(32)
  const c = new Connection(origin, { ...personal(), deviceId, managed: false }, async () => {})
  const view = (revision: number, paused: boolean) => ({
    device_id: deviceId,
    managed: false,
    note: '',
    revision,
    keys: [{ group_id: 1, key_id: 7, paused }]
  })
  let respond = () => Promise.resolve(Response.json(view(1, false)))
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url.slice(origin.length))
    assert.equal(init.method, 'GET')
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + c.session.access)
    if (url === origin + '/v1/models') {
      const data = listing()
      return Response.json({ ...data, ag_catalog: { ...data.ag_catalog, device_id: deviceId } })
    }
    assert.equal(url, origin + '/api/v1/desktop/device')
    return respond()
  })
  t.after(() => c.stop())
  return {
    c,
    calls,
    view,
    read(body: unknown, status = 200) {
      respond = async () => Response.json(body, { status })
      return c.device()
    },
    async hold() {
      let release!: (response: Response) => void
      const wait = new Promise<Response>(resolve => (release = resolve))
      respond = () => wait
      const result = c.device()
      await turn()
      return { release, result }
    }
  }
}

test('device locks withdraw approvals independently of valid prices, routes and local pauses', async t => {
  const { c, calls, read, view } = deviceFixture(t)
  const models = await c.models()
  const route = nativeGroups({
    connection: c,
    groups: [{ id: 1, models }],
    group: 1,
    model: 'chat'
  } as unknown as NativeConfig).get('/ag-1/v1/chat/completions')!
  const approved = c.catalogGuard(1)
  const delivery = c.imageDeliveryGuard(1, 'image')
  c.onCatalog = () => assert.fail('no catalogue withdrawal or reload')
  await read(view(1, false))
  await read({ ...view(2, false), note: 'Only a note' })
  assert.ok(approved() && route.current())
  await read(view(3, true))
  c.setLocalPauses([])
  assert.ok(c.paused(1) && !approved() && route.current())
  assert.equal(c.imagePrice(1, 'image')?.rates[0]?.amount, '0.01')
  assert.equal(c.catalogStatus(1).revision, 'a'.repeat(64))
  c.setLocalPauses([1])
  await read(view(4, false))
  assert.ok(c.paused(1))
  c.setLocalPauses([])
  assert.ok(!c.paused(1) && !approved() && route.current() && c.catalogGuard(1)())
  assert.equal(delivery(), false)
  const fresh = c.catalogGuard(1)
  await read(view(4, false))
  assert.ok(fresh())
  assert.deepEqual(calls, ['/v1/models', ...Array(5).fill('/api/v1/desktop/device')])
})

test('superseded or inconsistent device reads and a disabled grant never release a lock', async t => {
  const { c, hold, read, view } = deviceFixture(t)
  const old = await hold()
  await read(view(4, true))
  old.release(Response.json(view(5, false)))
  await assert.rejects(old.result, rejects('deviceConflict'))
  await assert.rejects(read(view(3, false)), rejects('deviceConflict'))
  await assert.rejects(read(view(4, false)), rejects('deviceConflict'))
  await assert.rejects(read({ ...view(5, false), keys: [] }), rejects('protocol'))
  await assert.rejects(read({ code: 'DESKTOP_ASSIGNMENT_CHANGED' }, 401), rejects('expired'))
  assert.ok(c.paused(1))
  await read(view(5, false))
  assert.ok(!c.paused(1))
})

test('device reads tolerate rotation within the original grant, installation and keys', async t => {
  const { c, hold, view } = deviceFixture(t)
  const initial = c.session
  for (const change of ['key', 'grant', 'device', 'expiry', 'rotation']) {
    c.session = initial
    const { release, result } = await hold()
    c.session = { ...initial, account: { ...initial.account }, access: initial.access + 'rotated' }
    if (change === 'key') c.session.account.keyId = 8
    if (change === 'grant') c.session.access = personal().access
    if (change === 'device') c.session.deviceId = 'e'.repeat(32)
    if (change === 'expiry') c.session.account.expires = 0
    release(Response.json(view(2, true)))
    if (change === 'rotation') await result
    else await assert.rejects(result, rejects('expired'))
    assert.equal(c.paused(1), change === 'rotation')
  }
})

test('a changed secondary assignment prevents sending or applying an old device edit', async t => {
  const { c, calls, hold, view } = deviceFixture(t)
  const other = { groupId: 2, group: 'Other', keyId: 8, access: 'unused' }
  c.session.wallets = [other]
  const edit = c.device({ note: '', revision: 2, paused: [1] })
  other.keyId = 9
  await assert.rejects(edit, rejects('deviceConflict'))
  assert.deepEqual(calls, [])
  const { release, result } = await hold()
  other.keyId = 10
  const response = view(3, true)
  response.keys.push({ group_id: 2, key_id: 10, paused: false })
  release(Response.json(response))
  await assert.rejects(result, rejects('deviceConflict'))
  assert.ok(!c.paused(1))
})

test('legacy rows retain exact IDs and passive reads cannot provision an unlinked wallet', async t => {
  const { c, reply, calls } = fixture(t)
  c.session.wallets = [{ groupId: 2, group: 'Other', access: 'unused' }]
  await assert.rejects(c.models(undefined, 2), rejects('noGroup'))
  await assert.rejects(c.usage(2), rejects('noGroup'))
  assert.deepEqual(calls, [])
  reply({ data: [{ id: 'legacy', display_name: 'not trusted', pricing: listing().data[0].pricing }] })
  const [row] = await c.models()
  assert.equal(row.id, 'legacy')
  assert.equal(row.label, undefined)
  assert.equal(row.pricing, undefined)
})

test('picker, active route removal, offline, expiry, language and explicit Refresh use the same Host', async t => {
  const initial = language()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const session = personal()
  const requests: string[] = []
  const selected = 'claude-haiku-5-5'
  let data = listing('a', selected)
  let wait: Promise<void> | undefined
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(url.slice(origin.length))
    assert.equal(init.method, 'GET')
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + session.access)
    if (url === origin + '/v1/usage') return Response.json({ mode: 'unrestricted', balance: 1 })
    assert.equal(url, origin + '/v1/models')
    assert.equal(new Headers(init.headers).get('Accept-Language'), language())
    await wait
    return Response.json(data)
  })
  const bench = new Workbench({
    origin,
    runtime: {},
    processEnv: {},
    theme: () => false,
    notify() {},
    store: {
      restore: async () => ({ device: { session } }),
      profile: async () => ({}),
      last: async () => undefined
    }
  } as unknown as Host)
  await bench.init()
  bench.state.workspace = 'fixture'
  const config = bench.harness('fixture', () => {})
  const route = nativeGroups(config).get('/ag-1/v1/chat/completions')!
  assert.ok(route.current())
  assert.ok(!('pricing' in route.models[0]))
  const routes: string[][] = []
  let receive!: (event: unknown) => void
  const product = new Product(
    config,
    'fixture',
    bench,
    {
      busy: true,
      attachChannel(channel: { attach: (proc: unknown) => typeof receive }) {
        receive = channel.attach({
          connected: true,
          send(message: { type: string; id?: string }, done: () => void) {
            done()
            if (message.type === 'ag:route') receive({ type: 'ag:result', id: message.id })
          }
        })
        return () => {}
      },
      updateGroup(group: { id: number; models: { id: string }[] }) {
        routes.push(group.models.map(m => m.id))
        return group
      }
    } as unknown as NativeWindow,
    () => {},
    () => {},
    async () => false,
    {} as ConstructorParameters<typeof Product>[7]
  )
  t.after(async () => {
    product.dispose()
    setLanguage(initial)
    await config.connection.stop()
  })
  requests.length = 0
  let resolve!: () => void
  wait = new Promise<void>(done => (resolve = done))
  const open = () => product.request('refreshModels', {})
  const first = open()
  const second = open()
  await turn()
  assert.deepEqual(requests, ['/v1/models'])
  data = listing('b', 'other')
  resolve()
  await Promise.all([first, second])
  assert.equal(bench.product().groups[0].group, 'Group b')
  assert.equal(bench.product().model, undefined)
  assert.equal(route.current(), false)
  assert.deepEqual(routes.at(-1), ['other'])
  assert.match(bench.product().catalogs[1][0].priceText!, /10\.50 USD/)
  assert.ok(!JSON.stringify(bench.product()).includes(session.access))
  t.mock.timers.tick(60001)
  assert.deepEqual(routes.at(-1), ['other'])
  assert.ok(bench.product().groups[0].needsVerification)
  assert.equal(bench.product().catalogs[1][0].priceText, undefined)
  assert.deepEqual(requests, ['/v1/models'])
  data = listing('c', selected)
  product.resume()
  await turn()
  // The original selection was unavailable, never replaced by 'other'.
  assert.equal(bench.product().model, selected)
  await product.request('offline', {})
  assert.deepEqual(routes.at(-1), [])
  await open()
  assert.equal(bench.product().model, selected)
  setLanguage(initial === 'en' ? 'zh' : 'en')
  await turn()
  assert.deepEqual(requests, Array(3).fill('/v1/models'))
  await product.request('connect', { group: 1 })
  assert.deepEqual(requests.slice(3), ['/v1/models', '/v1/usage'])
  data = listing('d')
  data.data = []
  await config.connection.models()
  assert.deepEqual(routes.at(-1), [])
  assert.equal(bench.product().model, undefined)
  assert.deepEqual(config.connection.imageAccess(1), [])
})

test('DSH updates its existing provider and refuses a retry under replacement terms', async t => {
  const { orchestra } = await import(new URL('../runtime/ag-ui/orchestra.mjs', import.meta.url).href)
  const session = { id: 'fixture' }
  const options = { sessionId: session.id, provider: 'ag-1', model: 'chat' }
  const group = { provider: 'ag-1', name: 'Group', revision: 'a'.repeat(64), models: [{ id: 'chat' }] }
  const listeners = new Set(process.listeners('message'))
  const dispose: (() => void)[] = []
  type Hook = (...args: unknown[]) => unknown
  const hooks = new Map<string, Hook[]>()
  const names: string[] = []
  const events: string[] = []
  const noop = () => {}
  const deep: any = new Proxy(noop, { get: (_, k) => (k === 'then' ? undefined : deep), apply: () => deep })
  const ctx = new Proxy(
    {
      sessions: new Map([[session.id, session]]),
      effect: (setup: () => () => void) => dispose.push(setup()),
      get: noop,
      emit(type: string, ...args: unknown[]) {
        events.push(type)
        for (const listener of hooks.get(type) ?? []) listener(...args)
      },
      on(name: string, callback: Hook, flags?: { prepend?: boolean }) {
        const callbacks: Hook[] = hooks.get(name) ?? []
        if (flags?.prepend) callbacks.unshift(callback)
        else callbacks.push(callback)
        hooks.set(name, callbacks)
        return noop
      },
      piAiProviders: {
        register: () =>
          Object.assign(noop, {
            replace: (p: { models: { name: string }[] }) => names.push(p.models[0].name)
          })
      }
    },
    { get: (target, key) => Reflect.get(target, key) ?? deep }
  )
  t.after(() => {
    for (const close of dispose) close()
  })
  orchestra('http://127.0.0.1:9', [group], 'fixture', 'en').apply(ctx)
  const receive = process.listeners('message').find(fn => !listeners.has(fn)) as (event: unknown) => void
  assert.ok(receive)
  // Exercise the prepended guards up to their handoff to DSH. Broadcast
  // session events to both the image permission and turn listeners.
  const next = () => 'admitted'
  const stream = () => hooks.get('llm/stream')![0](options, next)
  const retry = () =>
    hooks.get('agent/request-error')![0](
      {
        provider: options.provider,
        agent: { session },
        failure: { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 1000 }
      },
      next
    )
  assert.equal(stream(), 'admitted')
  receive({ type: 'ag:route', route: group })
  assert.equal(await retry(), 'admitted')
  const changed = { ...group, revision: 'b'.repeat(64), models: [{ id: 'chat', label: 'Updated' }] }
  receive({ type: 'ag:route', route: changed })
  assert.deepEqual(names, ['Updated'])
  assert.ok(events.includes('llm/models-updated'))
  assert.equal(await retry(), undefined)
  assert.throws(stream, /could not be verified/)
  ctx.emit('session/event', session, { type: 'user/message', data: { source: { kind: 'user' } } })
  assert.throws(stream, /could not be verified/)
  const signal = new AbortController().signal
  const message = { id: 'm1', role: 'user', source: { kind: 'user', rpcId: 'one' } }
  const agent = { session, model: { current: () => options } }
  ctx.emit('agent/inbox/inserted', { agent, message })
  ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 2 } })
  ctx.emit('agent/inbox/claimed', { agent, message, turn: 2 })
  ctx.emit('session/event', session, { type: 'step/start', data: { turn: 2, step: 1 } })
  ctx.emit('agent/request', { agent, turn: 2, step: 1, signal }, noop)
  ctx.emit('session/event', session, { type: 'user/message', data: message })
  Object.assign(options, { signal, messages: [message] })
  assert.equal(stream(), 'admitted')
  receive({ type: 'ag:route', route: { ...changed, models: [] } })
  receive({ type: 'ag:route', route: changed })
  assert.throws(stream, /could not be verified/)
})
