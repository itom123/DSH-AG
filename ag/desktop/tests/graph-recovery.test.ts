import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import test, { type TestContext } from 'node:test'
import { delegatedModels, plannedModels } from '../src/graph-access.ts'
import { tr } from '../src/i18n.ts'
import { Connection, type Session } from '../src/main/client.ts'
import { runGraph } from '../src/main/commands.ts'
import { Product, confirmGraph, reviewRate, type GraphDialog } from '../src/main/product.ts'
import { commandPlan, referenceLimit } from '../src/commands.ts'
import {
  issues,
  Problem,
  type CommandGraph,
  type GraphTemplate,
  type Model,
  type Turn,
  type WorkflowTrace
} from '../src/shared.ts'
import { scratch } from './fixture.ts'

type Message = Record<string, unknown>
type Summary = {
  command: string
  phase?: string
  storageError?: string
  error?: string
  done: boolean
  rows: { steps: number; context?: number }[]
}
type Trace = { summary: Summary; flow: WorkflowTrace; answer?: string }
type ImageCall = { workspace: string; calls: number; approve: () => Promise<boolean> }
const node = (id: string, wallet = 1, model = 'one') => ({
  id,
  label: id,
  wallet,
  model,
  instruction: 'work',
  x: 0,
  y: 0
})
const single: CommandGraph = { nodes: [node('Final')], links: [] }
const fork: CommandGraph = { ...single, access: 'read' }
const multi: CommandGraph = { nodes: [node('Blue'), node('Red', 2, 'three')], links: [], separate: true }
const groups = [1, 2].map(groupId => ({ groupId, group: 'Group ' + groupId, linked: true }))
const models: Model[] = ['one', 'two', 'three'].map(id => ({ id, images: false }))
const joined = (id: string) => '## 1 · Blue\n\nBlue-' + id + '\n\n## 2 · Red\n\nRed-' + id

function gate() {
  let release!: () => void
  const wait = new Promise<void>(resolve => {
    release = resolve
  })
  return { wait, release }
}

// Stubbed IPC and owner-keyed memory store. Only the image preflight uses
// a scratch directory. No renderer, engine, credentials or network services.
function fixture(t: TestContext, image?: ImageCall) {
  const account = new AbortController()
  const identity: Session = {
    owner: 'owner-A',
    access: 'test.grant.first',
    refresh: 'test.grant.refresh',
    renewAt: Number.MAX_SAFE_INTEGER,
    account: { ...groups[0], keyId: 1, name: 'Test', expires: Number.MAX_SAFE_INTEGER },
    wallets: groups.slice(1).map(g => ({ ...g, keyId: g.groupId, access: '' }))
  }
  // Use the real in-memory grant and pause comparisons. All I/O stays stubbed.
  const authority = new Connection('http://127.0.0.1:1', identity, async () => {})
  const connection = {
    get session() {
      return authority.session
    },
    set session(value: Session) {
      authority.session = value
    },
    catalogGuard: authority.catalogGuard.bind(authority),
    signal: account.signal,
    models: async () => models,
    origin: authority.origin,
    imageAccess: () => ['mock'],
    paused: authority.paused.bind(authority),
    access: async () => '',
    imageListing: () => []
  }
  const records = new Map<string, Turn>()
  const progress: Summary[] = []
  const sent: Message[] = []
  const dialogs: GraphDialog[] = []
  const state = {
    connection,
    account: identity.account,
    profiles: [] as number[][],
    groups,
    catalogs: { 1: models, 2: models } as Record<number, Model[]>,
    routes: {} as Record<string, string>,
    templates: [] as GraphTemplate[],
    layout: single,
    confirm: true,
    choose: undefined as ((dialog: GraphDialog) => Promise<number>) | undefined,
    policy: { preset: 'private-preset', presets: ['read-only'], depth: 3, capacity: 2, routesAllowed: false },
    pendingPolicy: undefined as ReturnType<typeof gate> | undefined,
    pendingStage: undefined as ReturnType<typeof gate> | undefined,
    afterStage: () => {},
    onReport: () => {},
    connects: [] as number[],
    replay: 'ok',
    answers: new Map<string, string>(),
    failStage: '',
    stopStage: '',
    failSave: false,
    reads: 0,
    writes: 0,
    settled: gate(),
    usage: [] as number[],
    beforeRead: async () => {},
    beforeSave: async () => {}
  }
  const bench = {
    state,
    activity: () => () => {},
    product(expected: typeof connection) {
      if (expected !== state.connection) throw new Problem('expired')
      const groups = state.groups.map(g => ({ ...g, paused: authority.paused(g.groupId) }))
      return { groups, catalogs: state.catalogs, routes: state.routes }
    },
    deviceSettings: authority.device.bind(authority),
    nativeSettings: async () => ({ graph: state.layout }),
    async productGroup(id: number) {
      state.connects.push(id)
      throw new Problem('noGroup')
    },
    async nativeTrace(id: string, turn?: Turn) {
      const key = identity.owner + '/' + id
      if (turn) {
        state.writes++
        await state.beforeSave()
        if (state.failSave) throw Error('write failed')
        records.set(key, structuredClone(turn))
      } else {
        state.reads++
        const stored = structuredClone(records.get(key))
        await state.beforeRead()
        return stored
      }
    }
  }
  let receive!: (m: Message) => void
  let finish!: (m: Message) => void
  const proc = {
    connected: true,
    send(message: Message, callback: () => void) {
      callback()
      if (message.type === 'ag:connected') return
      sent.push(structuredClone(message))
      const { id, type, command, session, label } = message
      const respond = (result: Message) => receive({ type: 'ag:result', id, ...result })
      if (type === 'ag:policy' && state.pendingPolicy) state.pendingPolicy.release()
      else if (type === 'ag:policy') respond({ policy: state.policy })
      else if (type === 'ag:stage') {
        if (state.pendingStage) return state.pendingStage.release()
        if (image) {
          receive({ type: 'ag:progress', id, n: image.calls })
          receive({
            type: 'ag:generate',
            id: 'picture',
            graphSession: session,
            graphCommand: command,
            graphStage: id,
            requester: image.calls === 1 ? 'graph' : 'graph-child',
            workspace: image.workspace,
            group: 1,
            model: 'mock',
            prompt: 'fixture',
            size: '1024x1024'
          })
          return
        }
        receive({ type: 'ag:progress', id, n: 1, audit: { raw: 'private-tool' } })
        state.afterStage()
        if (state.stopStage === label) receive({ type: 'ag:interrupt', id: command, session })
        else if (state.failStage === label) respond({ error: 'partial' })
        else respond({ answer: state.answers.get(String(label)) ?? String(label) + '-' + command })
      } else if (type === 'ag:combine') {
        if (state.replay === 'interrupt') receive({ type: 'ag:interrupt', id: command, session })
        else if (state.replay === 'wrong') respond({ answer: 'older reply' })
        else if (state.replay !== 'ok') respond({ error: state.replay })
        else respond({ answer: message.answer })
      } else if (type === 'ag:image-review') respond({ valid: true })
      else if (type === 'ag:done' && id === 'picture') state.settled.release()
      else if (type === 'ag:done') finish(message)
      else assert.equal(type, 'ag:cancel')
    }
  }
  let replaceHost!: () => void
  let reviewGraph!: (id: string, group: number, model: string) => void
  const host = {
    attachChannel(channel: { attach: (p: typeof proc) => typeof receive; reviewGraph: typeof reviewGraph }) {
      reviewGraph = channel.reviewGraph
      receive = channel.attach(proc)
      replaceHost = () => {
        receive = channel.attach({ ...proc })
      }
      return () => {}
    }
  }
  type Args = ConstructorParameters<typeof Product>
  const product = new Product(
    {
      connection,
      runtime: {},
      onUsage: (_id: number, status: number) => state.usage.push(status)
    } as unknown as Args[0],
    'synthetic',
    bench as unknown as Args[2],
    host as unknown as Args[3],
    (name, update) => {
      if (name === 'ag:profile') {
        const { groups } = update as ReturnType<typeof bench.product>
        state.profiles.push(groups.filter(g => g.paused).map(g => g.groupId))
      }
      if (name === 'ag:run') {
        progress.push(structuredClone(update) as Summary)
        state.onReport()
      }
    },
    () => {},
    review =>
      confirmGraph(review, async dialog => {
        dialogs.push(dialog)
        if (state.choose) return state.choose(dialog)
        return state.confirm ? dialog.buttons.indexOf(tr('运行一次')) : 0
      }),
    { images: { approve: image?.approve, normalize: (bytes: Buffer) => bytes } } as unknown as Args[7]
  )
  t.after(product.dispose)
  const run = (id: string, layout: CommandGraph, session = 's', automatic = false) => {
    state.layout = layout
    return new Promise<Message>(resolve => {
      finish = resolve
      receive({
        type: 'ag:execute',
        id,
        session,
        text: 'private-prompt',
        ...(automatic ? { automatic, provider: 'ag-1', model: 'one' } : {}),
        preset: 'private-preset',
        presets: ['read-only'],
        capacity: 2,
        depth: 3,
        policy: { local: 'private-policy' }
      })
    })
  }
  const read = (id = 's', full = true) => product.request('trace', { id, full })
  async function trace(id = 's', full = true) {
    const reply = await read(id, full)
    assert.ok('result' in reply && reply.result)
    return reply.result as Trace
  }
  const messages = (type: string) => sent.filter(m => m.type === 'ag:' + type)
  const stop = () => product.request('stop', { id: 's', command: 'run' })
  return {
    run,
    trace,
    read,
    state,
    identity,
    authority,
    replaceHost,
    reviewGraph,
    account,
    records,
    progress,
    sent,
    messages,
    connection,
    request: product.request,
    stop,
    dialogs
  }
}

function costFixture(t: TestContext, count: number) {
  const f = fixture(t)
  const catalog: Model[] = Array.from({ length: count }, (_, n) => ({
    id: 'model-' + n,
    images: false,
    efforts: ['high'],
    priceText: [undefined, tr('费率已隐藏'), tr('费率随请求而变'), '0 USD'][n]
  }))
  f.state.catalogs = { 1: catalog, 2: catalog }
  f.connection.models = async () => catalog
  const graph: CommandGraph = {
    separate: true,
    nodes: catalog.map(m => node(m.id, 1, m.id)),
    links: []
  }
  return { ...f, graph, catalog }
}

test('a compact quote has a single native approval and never equates a missing rate with zero', async t => {
  const f = costFixture(t, 8)
  f.catalog[1].pricing = {
    status: 'effective',
    currency: 'USD',
    rates: [{ kind: 'request', unit: 'request', amount: '123456789' }]
  }
  assert.equal((await f.run('run', f.graph)).error, undefined)
  assert.equal(f.dialogs.length, 1)
  const [box] = f.dialogs
  assert.deepEqual(box.buttons, [tr('取消'), tr('运行一次')])
  for (const rate of [tr('暂无费率'), tr('费率已隐藏'), tr('费率随请求而变'), '0 USD'])
    assert.ok(box.detail.includes(rate))
  assert.ok(!box.detail.includes('123456789'))
  assert.equal(reviewRate(undefined), tr('暂无费率'))
  assert.equal(reviewRate('0 USD'), '0 USD')
  assert.equal(f.messages('policy').length, 0)
})

test('a one-page run checks the live policy and refuses stop during its final check', async () => {
  for (const stop of [false, true]) {
    const gate = new AbortController()
    const seen: string[] = []
    const approval = confirmGraph({
      summary: 'one', pages: [], signal: gate.signal,
      check: () => { seen.push('terms') },
      checkPolicy: async () => {
        seen.push('policy')
        if (stop) gate.abort()
      }
    }, async dialog => dialog.buttons.indexOf(tr('运行一次')))
    if (stop) await assert.rejects(approval, { name: 'AbortError' })
    else assert.ok(await approval)
    assert.deepEqual(seen, stop ? ['terms', 'terms', 'policy'] : ['terms', 'terms', 'policy', 'terms'])
  }
})

test('one approval covers every reviewed group, model and effort, even with duplicate names', async t => {
  const f = costFixture(t, 15)
  f.state.groups = groups.map(g => ({ ...g, group: 'Shared name' }))
  const lastRate = '0.000000000000000001 USD per request'
  f.state.catalogs[2] = [{ ...f.catalog[0], priceText: lastRate }]
  f.graph.nodes.push(
    node('duplicate', 1, 'model-0'),
    { ...node('higher', 1, 'model-0'), effort: 'high' },
    node('other', 2, 'model-0')
  )
  const actions = ['查看全部分配', '下一页', '上一页', '下一页', '下一页', '返回摘要', '运行一次']
  const before: number[] = []
  f.state.choose = async box => {
    before.push(f.messages('stage').length)
    return box.buttons.indexOf(tr(actions.shift()!))
  }
  assert.equal((await f.run('run', f.graph)).error, undefined)
  assert.deepEqual(before, [0, 0, 0, 0, 0, 0, 0])
  assert.equal(f.messages('stage').length, f.graph.nodes.length)
  assert.equal(f.messages('policy').length, 7)
  const [summary, first, second, again, , last, final] = f.dialogs
  assert.ok(summary.detail.includes(tr('模型分配总数 · ') + '17'))
  assert.ok(summary.detail.includes(tr('查看全部分配')))
  assert.equal(summary.detail, final.detail)
  assert.equal(again.detail, first.detail)
  const full = [first, second, last].map(d => d.detail).join('\n')
  for (const model of f.catalog) assert.ok(full.includes(model.id + ' · '))
  assert.equal(full.split('model-0 · ').length - 1, 3)
  assert.ok(full.includes('model-0 · high'))
  assert.ok(full.includes('#1 · Shared name' + tr(' · 最多 ') + '68'))
  assert.ok(full.includes('#2 · Shared name' + tr(' · 最多 ') + '4'))
  assert.ok(last.detail.includes(lastRate))
  assert.ok(!first.detail.includes(lastRate))
  for (const box of f.dialogs) {
    assert.equal(box.defaultId, 0)
    assert.equal(box.cancelId, 0)
    assert.equal(box.buttons[0], tr('取消'))
    if (box.type === 'info') assert.ok(!box.buttons.includes(tr('运行一次')))
  }
})

test('long quotes stay intact on bounded pages with no consent required to exit', async t => {
  const f = costFixture(t, 4)
  const amount = '0.' + '7'.repeat(46)
  const rate = ['input', 'output', 'cache_read', 'cache_write']
    .map(k => k + ' per million tokens ' + amount + ' USD')
    .join(' · ')
  for (const model of f.catalog) model.priceText = rate
  f.state.choose = async box => box.buttons.indexOf(tr(box.type === 'question' ? '查看全部分配' : '取消'))
  assert.equal((await f.run('run', f.graph)).error, issues.cancelled)
  assert.equal(f.dialogs.length, 2)
  assert.ok(f.dialogs[1].detail.length <= 820)
  assert.ok(f.dialogs[1].detail.includes(rate))
  assert.equal(f.messages('stage').length, 0)
})

test('returning to the summary cannot preserve a withdrawn permission through Run once', async t => {
  const f = costFixture(t, 9)
  f.graph.access = 'read'
  const actions = ['查看全部分配', '返回摘要', '运行一次']
  f.state.choose = async box => {
    const action = actions.shift()!
    if (action === '运行一次') f.state.policy.presets = []
    return box.buttons.indexOf(tr(action))
  }
  assert.equal((await f.run('run', f.graph)).error, issues.graphAccess)
  assert.equal(f.dialogs.length, 3)
  assert.equal(f.messages('stage').length, 0)
})

test('same-grant rotation keeps the original review valid on navigation and approval', async t => {
  const f = costFixture(t, 9)
  const actions = ['查看全部分配', '下一页', '返回摘要', '运行一次']
  f.state.choose = async box => {
    f.connection.session = { ...f.identity, access: 'test.grant.rotated-' + actions.length }
    return box.buttons.indexOf(tr(actions.shift()!))
  }
  assert.equal((await f.run('run', f.graph)).error, undefined)
  assert.equal(f.dialogs.length, 4)
  assert.equal(f.dialogs[0].detail, f.dialogs[3].detail)
  assert.equal(f.messages('stage').length, 9)
})

test('ordinals cannot collide with a real group name, even on continuation pages', async t => {
  const f = costFixture(t, 9)
  const third = { groupId: 3, group: '#1 · Studio', linked: true }
  f.identity.wallets!.push({ ...third, keyId: 3, access: '' })
  f.state.groups = [...groups.map(g => ({ ...g, group: 'Studio' })), third]
  Object.assign(f.state.catalogs, { 3: f.catalog })
  f.graph.nodes.push(node('second', 2, 'model-0'), node('third', 3, 'model-0'))
  const actions = ['查看全部分配', '下一页', '取消']
  f.state.choose = async box => box.buttons.indexOf(tr(actions.shift()!))
  assert.equal((await f.run('run', f.graph)).error, issues.cancelled)
  const [, first, last] = f.dialogs
  assert.ok(first.detail.startsWith('#1 · Studio' + tr(' · 最多 ')))
  assert.ok(last.detail.startsWith('#1 · Studio' + tr(' · 最多 ')))
  assert.ok(last.detail.includes('#2 · Studio' + tr(' · 最多 ')))
  assert.ok(last.detail.includes('#3 · #1 · Studio' + tr(' · 最多 ')))
  assert.equal(f.messages('stage').length, 0)
})

for (const order of ['timeout', 'stop', 'timeout then stop', 'stop then timeout']) {
  test('unanswered review policy retains the first cause for ' + order, async t => {
    const f = costFixture(t, 9)
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const deadline = new AbortController()
    t.mock.method(AbortSignal, 'timeout', (ms: number) => (ms === 8000 ? deadline.signal : timeout(ms)))
    f.state.pendingPolicy = gate()
    f.state.choose = async box => box.buttons.indexOf(tr('查看全部分配'))
    const result = f.run('run', f.graph)
    await f.state.pendingPolicy.wait
    // No promise continuation can run between the two aborts.
    const stop = order.startsWith('stop')
    if (!stop) deadline.abort()
    const stopping = order.includes('stop') ? f.stop() : undefined
    if (order === 'stop then timeout') deadline.abort()
    await stopping
    assert.equal((await result).error, stop ? issues.cancelled : issues.timeout)
    assert.equal(f.progress.at(-1)?.phase, stop ? 'stopped' : 'failed')
    assert.equal(f.messages('policy').length, 1)
    assert.equal(f.messages('cancel').length, 1)
    assert.equal(f.messages('stage').length, 0)
  })
}

for (const [change, expected] of Object.entries({
  permission: issues.graphAccess,
  session: issues.expired,
  host: issues.expired,
  connection: issues.expired,
  grant: issues.catalogChanged,
  device: issues.catalogChanged,
  expiry: issues.catalogChanged,
  unlink: issues.catalogChanged,
  pause: issues.keyPaused,
  catalogue: issues.catalogChanged,
  stop: issues.cancelled,
  close: issues.cancelled
})) {
  test('pending detail review cannot approve after ' + change, async t => {
    const f = costFixture(t, 9)
    f.graph.nodes.push(node('later', 2, 'model-0'))
    let current = true
    if (change === 'catalogue') {
      f.connection.catalogGuard = (id?: number, revision = true) => {
        const valid = f.authority.catalogGuard(id, revision)
        return () => valid() && (id !== 2 || !revision || current)
      }
    }
    f.state.choose = async box => {
      if (box.type === 'question') return box.buttons.indexOf(tr('查看全部分配'))
      if (change === 'permission') f.state.policy.preset = 'different'
      if (change === 'session') f.connection.session = { ...f.identity, owner: 'owner-B' }
      if (change === 'host') f.replaceHost()
      if (change === 'connection') f.state.connection = { ...f.connection }
      if (change === 'grant') f.connection.session = { ...f.identity, access: 'test.replaced.value' }
      if (change === 'device') f.identity.deviceId = 'different'
      if (change === 'expiry') f.identity.account.expires = 0
      if (change === 'unlink') delete f.identity.wallets![0].keyId
      if (change === 'pause') f.authority.setLocalPauses([2])
      if (change === 'catalogue') current = false
      if (change === 'stop') await f.stop()
      return change === 'close' ? -1 : box.buttons.indexOf(tr('下一页'))
    }
    assert.equal((await f.run('run', f.graph)).error, expected)
    assert.equal(f.dialogs.length, 2)
    assert.equal(f.messages('stage').length, 0)
  })
}

test('a paused or unlinked later group blocks even the first missing catalogue load', async t => {
  for (const paused of [true, false]) {
    const f = fixture(t)
    f.state.catalogs[1] = []
    if (paused) f.authority.setLocalPauses([2])
    else delete f.identity.wallets![0].keyId
    assert.equal((await f.run('run', multi)).error, paused ? issues.keyPaused : issues.noGroup)
    assert.deepEqual(f.state.connects, [])
    assert.equal(f.dialogs.length, 0)
    assert.equal(f.messages('stage').length, 0)
  }
})

test('cold automatic routing resolves a mapped template before reading any model directory', async t => {
  const f = fixture(t)
  delete f.state.catalogs[1]
  f.state.routes.review = 'mapped'
  f.state.templates.push({ id: 'mapped', name: 'Mapped', graph: multi })
  f.authority.setLocalPauses([2])
  let reads = 0
  f.connection.models = async () => {
    reads++
    return models
  }
  assert.equal((await f.run('run', single, 's', true)).error, issues.keyPaused)
  assert.equal(reads, 0)
  assert.deepEqual(f.state.connects, [])
  assert.equal(f.dialogs.length, 0)
  f.authority.setLocalPauses([])
  f.state.templates[0].graph = { nodes: [node('Other', 2, 'three')], links: [] }
  assert.equal((await f.run('mapped', single, 's', true)).answer, 'Other-mapped')
  assert.deepEqual(f.state.connects, [])
  // Only the unmapped planner needs the origin's catalogue. This stub
  // records the cold load and deliberately refuses to connect.
  delete f.state.routes.review
  assert.equal((await f.run('unmapped', single, 's', true)).error, issues.noGroup)
  assert.deepEqual(f.state.connects, [1])
})

function delegation(t: TestContext) {
  const f = fixture(t)
  const x = 'gpt-6.3-astra', y = 'claude-haiku-5-5'
  f.state.policy.routesAllowed = true
  f.state.catalogs = Object.fromEntries([1, 2].map(wallet => [
    wallet, [x, y].map(id => ({ id, images: false, priceText: wallet === 1 ? '2.13 USD' : '4.27 USD' }))
  ]))
  f.connection.models = async () => f.state.catalogs[1]
  const layout: CommandGraph = {
    nodes: [node('Parent', 1, x)], links: [],
    delegateRoutes: [{ wallet: 1, model: x }, { wallet: 2, model: y }]
  }
  return { ...f, layout, x, y }
}

test('a single review binds A/X and B/Y, never A/Y or B/X, to this flight and this grant', async t => {
  const f = delegation(t)
  f.state.pendingStage = gate()
  const result = f.run('run', f.layout)
  await Promise.race([f.state.pendingStage.wait, result.then(r => assert.fail(String(r.error)))])
  assert.equal(f.dialogs.length, 1)
  const summary = f.dialogs[0].detail
  for (const label of ['Group 1', 'Group 2', '2.13 USD', '4.27 USD', f.x, f.y])
    assert.ok(summary.includes(label), summary)
  assert.doesNotMatch(summary, /test.grant|owner-A|private-policy/)
  const stage = f.messages('stage')[0]
  const id = String(stage.id)
  assert.deepEqual(stage.permittedRoutes, [{ provider: 'ag-1', model: f.x }, { provider: 'ag-2', model: f.y }])
  assert.equal(stage.limit, 4)
  const sent: string[] = []
  const post = (wallet: number, model: string) => {
    f.reviewGraph(id, wallet, model)
    sent.push(wallet + '/' + model)
  }
  post(1, f.x)
  post(2, f.y)
  assert.throws(() => post(1, f.y), { code: 'graphRoute' })
  assert.throws(() => post(2, f.x), { code: 'graphRoute' })
  assert.throws(() => post(3, f.y), { code: 'graphRoute' })
  f.identity.wallets![0].keyId = 45
  assert.throws(() => post(2, f.y), { code: 'catalogChanged' })
  await f.stop()
  assert.equal((await result).error, issues.cancelled)
  assert.throws(() => post(1, f.x), { code: 'graphRoute' })
  assert.deepEqual(sent, ['1/' + f.x, '2/' + f.y])
  assert.deepEqual(f.state.connects, [])
})

for (const direction of [[1, 2, 1], [2, 1, 2]]) {
  test('manual non-Composite sequence, no retries or fallback ' + direction, async t => {
    const f = delegation(t)
    const nodes = direction.map((w, i) => node('n' + i, w, w === 1 ? f.x : f.y))
    const plan = { nodes, links: [{ from: 'n0', to: 'n1' }, { from: 'n1', to: 'n2' }] }
    const before = structuredClone(plan)
    const sent: string[] = []
    f.state.afterStage = () => {
      const last = f.messages('stage').at(-1)!
      assert.equal(last.permittedRoutes, undefined)
      const group = Number(String(last.provider).slice(3))
      f.reviewGraph(String(last.id), group, String(last.model))
      sent.push(group + '/' + last.model)
    }
    assert.equal((await f.run('run', plan)).error, undefined)
    assert.deepEqual(sent, nodes.map(n => n.wallet + '/' + n.model))
    assert.deepEqual(plan, before)
    assert.equal(f.dialogs.length, 1)
    assert.deepEqual(f.state.connects, [])
  })
}

for (const change of ['cancel', 'native', 'third', 'unlinked', 'paused', 'locked', 'missing']) {
  test('no delegated or parent spend on ' + change, async t => {
    const f = delegation(t)
    if (change === 'cancel') f.state.confirm = false
    if (change === 'native') f.state.policy.routesAllowed = false
    if (change === 'third') f.layout.delegateRoutes![1].wallet = 3
    if (change === 'unlinked') f.state.groups = groups.map(g => ({ ...g, linked: g.groupId !== 2 }))
    if (change === 'paused') f.authority.setLocalPauses([2])
    if (change === 'locked') f.layout.nodes[0].inputOnly = true
    if (change === 'missing') f.state.catalogs[2] = [{ id: f.x, images: false }]
    assert.ok((await f.run('run', f.layout)).error)
    assert.equal(f.messages('stage').length, 0)
    if (change !== 'missing') assert.deepEqual(f.state.connects, [])
  })
}

test('a live stage checks every assigned wallet at submission and retires with the flight', async t => {
  const f = fixture(t)
  f.state.pendingStage = gate()
  const result = f.run('run', { nodes: multi.nodes, links: [{ from: 'Blue', to: 'Red' }] })
  await f.state.pendingStage.wait
  const id = String(f.messages('stage')[0].id)
  const submit = () => f.reviewGraph(id, 1, 'one')
  assert.doesNotThrow(submit)
  f.connection.session = { ...f.identity, access: 'test.grant.rotated' }
  assert.doesNotThrow(submit)
  assert.throws(() => f.reviewGraph(id, 2, 'one'), { code: 'graphRoute' })
  assert.throws(() => f.reviewGraph(id, 1, 'two'), { code: 'graphRoute' })
  f.authority.setLocalPauses([2])
  assert.throws(submit, { code: 'keyPaused' })
  await f.stop()
  assert.equal((await result).error, issues.cancelled)
  assert.throws(submit, { code: 'graphRoute' })
})

test('a Red device lock during Blue withdraws approval without refreshing the graph', async t => {
  const f = fixture(t)
  f.identity.deviceId = 'd'.repeat(32)
  f.identity.managed = false
  f.state.pendingStage = gate()
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, f.authority.origin + '/api/v1/desktop/device')
    calls.push(String(init.method))
    const locked = init.method === 'GET'
    return Response.json({
      device_id: f.identity.deviceId,
      managed: false,
      note: '',
      revision: locked ? 1 : 2,
      keys: [
        { group_id: 1, key_id: 1, paused: false },
        { group_id: 2, key_id: 2, paused: locked }
      ]
    })
  })
  const result = f.run('run', { nodes: multi.nodes, links: [{ from: 'Blue', to: 'Red' }] })
  await f.state.pendingStage.wait
  const id = String(f.messages('stage')[0].id)
  const submit = () => f.reviewGraph(id, 1, 'one')
  const blue = f.authority.catalogGuard(1)
  assert.doesNotThrow(submit)
  assert.ok('result' in (await f.request('device', {})))
  assert.throws(submit, { code: 'keyPaused' })
  assert.ok('result' in (await f.request('setDevice', { note: '', revision: 1, paused: [] })))
  assert.throws(submit, { code: 'catalogChanged' })
  assert.ok(blue() && !f.authority.paused(2) && f.authority.catalogGuard(2)())
  assert.deepEqual(f.state.profiles, [[2], []])
  assert.deepEqual(calls, ['GET', 'PUT'])
  assert.deepEqual(f.state.connects, [])
  assert.deepEqual(f.state.usage, [])
  assert.equal(f.messages('stage').length, 1)
  await f.stop()
  assert.equal((await result).error, issues.cancelled)
})

test('a pause in another assigned group after image approval prevents submission', async t => {
  const workspace = await scratch(t)
  const waiting = gate()
  const resumed = gate()
  let approvals = 0,
    posts = 0
  const f = fixture(t, {
    workspace,
    calls: 1,
    approve: async () => {
      approvals++
      return true
    }
  })
  f.connection.access = async () => {
    waiting.release()
    await resumed.wait
    return ''
  }
  t.mock.method(globalThis, 'fetch', async () => {
    posts++
    throw Error('unexpected image submission')
  })
  const result = f.run('run', { nodes: multi.nodes, links: [{ from: 'Blue', to: 'Red' }] })
  await Promise.race([waiting.wait, f.state.settled.wait.then(() => {
    assert.fail('Image preparation ended before access: ' + f.messages('done').find(m => m.id === 'picture')?.error)
  })])
  f.authority.setLocalPauses([2])
  resumed.release()
  await f.state.settled.wait
  await f.stop()
  await result
  assert.equal(approvals, 1)
  assert.equal(posts, 0)
  const receipt = f.messages('done').find(m => m.id === 'picture')!
  assert.equal(receipt.submitted, false)
  assert.equal(receipt.mayHaveBeenBilled, false)
  assert.deepEqual(await readdir(workspace), [])
})

for (const [when, expectedReads] of Object.entries({
  'before preflight': 0,
  'during preflight': 1,
  'during the dispatch read': 3,
  'between stages': 3
})) {
  test('pause of a later group stops native reads and dispatch ' + when, async t => {
    const f = fixture(t)
    const pause = () => f.authority.setLocalPauses([2])
    if (when === 'before preflight') f.state.onReport = pause
    if (when === 'between stages') f.state.afterStage = pause
    let reads = 0
    f.connection.models = async () => {
      reads++
      if (when === 'during preflight' || (when === 'during the dispatch read' && reads === 3)) pause()
      return models
    }
    const graph = { nodes: multi.nodes, links: [{ from: 'Blue', to: 'Red' }] }
    assert.equal((await f.run('run', graph)).error, issues.keyPaused)
    assert.equal(f.dialogs.length, 1)
    assert.equal(reads, expectedReads)
    assert.deepEqual(
      f.messages('stage').map(m => m.label),
      when === 'between stages' ? ['Blue'] : []
    )
  })
}

for (const calls of [1, 2]) {
  for (const submit of [false, true]) {
    test(`Stop ${submit ? 'during POST' : 'at approval'} with ${calls} model calls counts only sent images`, async t => {
      const workspace = await scratch(t)
      let approvals = 0,
        posts = 0
      const f = fixture(t, {
        workspace,
        calls,
        approve: async () => {
          approvals++
          if (!submit) await f.stop()
          return true
        }
      })
      t.mock.method(globalThis, 'fetch', async () => {
        posts++
        await f.stop()
        return Response.json({
          data: [
            {
              b64_json:
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
            }
          ]
        })
      })
      const [done] = await Promise.all([f.run('run', single), f.state.settled.wait])
      assert.equal(done.error, issues.cancelled)
      assert.equal(approvals, 1)
      assert.equal(posts, Number(submit))
      assert.deepEqual(f.state.usage, submit ? [200] : [])
      const receipt = f.messages('done').find(m => m.id === 'picture')!
      assert.equal(receipt.submitted, submit)
      assert.equal(receipt.mayHaveBeenBilled, submit)
      assert.deepEqual(await readdir(workspace), [])
      const expected = calls + posts
      const last = f.progress.at(-1)!
      assert.equal(last.phase, 'stopped')
      assert.equal(last.rows[0].steps, expected)
      assert.equal(f.records.get('owner-A/s')?.steps, expected)
      assert.equal((await f.trace()).flow.stages[0].steps, expected)
    })
  }
}

// Product owns approval, routing, local delivery and trace readback here.
// The synthetic Host emits only the requested completed stage and progress.
const linked: CommandGraph = {
  nodes: [node('A'), node('B', 2, 'three')],
  links: [{ from: 'A', to: 'B' }]
}
const encoded = (answer: string) => JSON.stringify([{ stage: 'A', answer }])
const special = '𠮷'.repeat(6001) + '"\\\n'
const exact = special + 'x'.repeat(referenceLimit - encoded(special).length)

for (const [label, value] of [
  ['12000', 'x'.repeat(12000)],
  ['12001', 'x'.repeat(12001)],
  ['6001 astral characters', '𠮷'.repeat(6001)],
  ['48000 encoded', exact],
  ['48001 encoded', exact + 'x']
] as const) {
  test('Graph handoff preserves ' + label + ' through trace readback', async t => {
    const f = fixture(t)
    f.state.answers.set('A', value)
    const tooLarge = encoded(value).length > referenceLimit
    const reply = await f.run('edge', linked)
    assert.equal(reply.error, tooLarge ? issues.graphInputs : undefined)
    assert.equal(reply.answer, tooLarge ? undefined : 'B-edge')
    const stages = f.messages('stage')
    assert.deepEqual(stages.map(m => [m.label, m.provider, m.model]),
      tooLarge ? [['A', 'ag-1', 'one']] : [['A', 'ag-1', 'one'], ['B', 'ag-2', 'three']])
    if (!tooLarge) {
      const blocks = stages[1].blocks as { text: string }[]
      assert.equal(blocks[1].text.split('\n').at(-1), encoded(value))
    }
    const count = f.sent.length
    for (let read = 0; read < 2; read++) {
      const current = await f.trace()
      assert.equal(current.summary.phase, tooLarge ? 'failed' : 'done')
      assert.equal(current.flow.stages[0].result, value)
      assert.deepEqual(current.flow.stages.map(row => [row.state, row.steps]),
        [['done', 1], tooLarge ? ['failed', 0] : ['done', 1]])
    }
    assert.equal(f.state.writes, 1)
    assert.equal(f.sent.length, count)
    assert.equal(f.messages('combine').length, 0)
  })
}

for (const status of ['ok', 'wrong'] as const) {
  test('Graph handoff joins long independent sections once / ' + status, async t => {
    const f = fixture(t)
    const blue = 'B'.repeat(240000)
    const red = 'R'.repeat(12001)
    const expected = '## 1 · Blue\n\n' + blue + '\n\n## 2 · Red\n\n' + red
    f.state.answers.set('Blue', blue).set('Red', red)
    f.state.replay = status
    const reply = await f.run('sections', multi)
    assert.equal(reply.error, status === 'ok' ? undefined : issues.partial)
    assert.deepEqual(f.messages('combine').map(m => m.answer), [expected])
    const trace = await f.trace()
    assert.equal(trace.answer, status === 'ok' ? expected : '')
    assert.deepEqual(trace.flow.stages.map(row => row.result),
      status === 'ok' ? [undefined, undefined] : [blue, red])
    assert.equal(f.messages('stage').length, 2)
    assert.equal(f.messages('combine').length, 1)
  })
}

test('Graph handoff keeps completed output after a downstream failure or stop', async t => {
  for (const cancel of [false, true]) {
    const f = fixture(t)
    f.state.answers.set('A', exact)
    if (cancel) f.state.stopStage = 'B'
    else f.state.failStage = 'B'
    const reply = await f.run('cut', linked)
    assert.equal(reply.error, cancel ? issues.cancelled : issues.partial)
    const trace = await f.trace()
    assert.equal(trace.flow.stages[0].result, exact)
    assert.deepEqual(trace.flow.stages.map(row => row.state), ['done', cancel ? 'stopped' : 'failed'])
    assert.equal(f.messages('stage').length, 2)
    assert.equal(f.messages('combine').length, 0)
  }
})

for (const layout of [multi, fork]) {
  const kind = layout === multi ? 'parallel' : 'fork'
  test(kind + ' success removes redundant results only after one accepted local replay', async t => {
    const f = fixture(t)
    const answer = layout === multi ? joined('a') : 'Final-a'
    assert.deepEqual(await f.run('a', layout), { type: 'ag:done', id: 'a', answer })
    assert.deepEqual(
      f.messages('combine').map(x => x.answer),
      [answer]
    )
    assert.equal(f.messages('stage').length, layout.nodes.length)
    const current = await f.trace()
    assert.equal(current.summary.phase, 'done')
    assert.equal(current.answer, answer)
    assert.ok(current.flow.stages.every(row => row.state === 'done' && row.result === undefined))
  })

  const errors = {
    busy: issues.busy,
    engine: issues.engine,
    wrong: issues.partial,
    interrupt: issues.cancelled,
    cancelled: issues.cancelled
  }
  for (const [status, expected] of Object.entries(errors)) {
    test(kind + ' saves completed results after ' + status + ' without replaying on recovery', async t => {
      const f = fixture(t)
      f.state.replay = status
      const reply = await f.run('b', layout)
      assert.equal(reply.answer, undefined)
      const stopped = status === 'interrupt' || status === 'cancelled'
      assert.equal(reply.error, expected)
      assert.equal(f.messages('stage').length, layout.nodes.length)
      assert.equal(f.messages('combine').length, 1)
      const count = f.sent.length
      const current = await f.trace()
      assert.equal(current.summary.phase, stopped ? 'stopped' : 'failed')
      assert.equal(current.answer, '')
      assert.deepEqual(
        current.flow.stages.map(row => row.result),
        layout.nodes.map(row => row.id + '-b')
      )
      assert.ok(current.flow.stages.every(row => row.state === 'done'))
      assert.deepEqual((await f.trace('s', false)).summary, current.summary)
      assert.equal(f.sent.length, count)
      assert.equal(f.state.writes, 1)
    })
  }
}

test('a direct final needs no replay, and a refusal before spend preserves its original ID', async t => {
  const f = fixture(t)
  assert.equal((await f.run('a', single)).answer, 'Final-a')
  f.state.confirm = false
  assert.equal((await f.run('b', fork)).error, issues.cancelled)
  assert.equal(f.messages('stage').length, 1)
  assert.equal(f.messages('combine').length, 0)
  assert.equal(f.state.writes, 1)
  assert.equal((await f.trace()).summary.command, 'a')
})

test('a stop before the join retains only completed sections without attempting replay', async t => {
  const f = fixture(t)
  f.state.stopStage = 'Red'
  const reply = await f.run('a', { ...multi, nodes: [node('Blue'), node('Red')] })
  assert.equal(reply.error, issues.cancelled)
  const current = await f.trace()
  assert.equal(current.summary.phase, 'stopped')
  assert.deepEqual(
    current.flow.stages.map(row => [row.state, row.result]),
    [
      ['done', 'Blue-a'],
      ['stopped', undefined]
    ]
  )
  assert.equal(f.messages('stage').length, 2)
  assert.equal(f.messages('combine').length, 0)
})

test('an error after spend replaces the previous answer even without any completed output', async t => {
  const f = fixture(t)
  await f.run('a', single)
  f.state.failStage = 'Final'
  assert.equal((await f.run('b', single)).error, issues.partial)
  const current = await f.trace()
  assert.equal(current.summary.command, 'b')
  assert.equal(current.summary.phase, 'failed')
  assert.equal(current.flow.stages[0].state, 'failed')
  assert.equal(current.answer, '')
})

test('delayed disk reads cannot mask a newer unsaved answer, and a later save retires it', async t => {
  const f = fixture(t)
  await f.run('old', single)
  const pending = gate()
  f.state.beforeRead = () => pending.wait
  const previous = f.trace()
  assert.equal(f.state.reads, 1)
  f.state.failSave = true
  assert.equal((await f.run('new', single)).answer, 'Final-new')
  pending.release()
  const last = f.progress.at(-1)!
  assert.equal(last.command, 'new')
  assert.equal(last.phase, 'done')
  assert.equal(last.storageError, issues.storage)
  assert.equal((await previous).summary.command, 'new')
  assert.equal(f.records.get('owner-A/s')?.id, 'old')
  const current = await f.trace()
  assert.equal(current.answer, 'Final-new')
  assert.equal(current.summary.storageError, issues.storage)
  assert.equal(current.summary.error, undefined)
  current.flow.stages.length = 0
  assert.equal((await f.trace()).flow.stages.length, 1)
  const summary = await f.trace('s', false)
  assert.deepEqual(Object.keys(summary), ['summary'])
  assert.doesNotMatch(JSON.stringify(summary), /Final-new|private-|instruction|result/)
  assert.equal(f.state.reads, 1)
  assert.equal(f.messages('stage').length, 2)
  f.state.failSave = false
  await f.run('next', single)
  const next = await f.trace()
  assert.equal(next.answer, 'Final-next')
  assert.equal(next.summary.storageError, undefined)
  assert.equal(f.state.reads, 2)
})

test('a pending write stays current, then failed replay and failed persistence remain distinct', async t => {
  const f = fixture(t)
  await f.run('old', single)
  const reached = gate(),
    save = gate()
  f.state.beforeSave = async () => {
    reached.release()
    await save.wait
  }
  f.state.replay = 'busy'
  f.state.failSave = true
  const done = f.run('pending', multi)
  await reached.wait
  assert.equal((await f.trace()).summary.command, 'pending')
  assert.equal(f.state.reads, 0)
  save.release()
  assert.equal((await done).error, issues.busy)
  const current = await f.trace()
  assert.equal(current.summary.phase, 'failed')
  assert.equal(current.summary.storageError, issues.storage)
  assert.equal(f.progress.at(-1)!.error, issues.busy)
  assert.deepEqual(
    current.flow.stages.map(row => row.result),
    ['Blue-pending', 'Red-pending']
  )
  assert.equal(f.messages('combine').length, 1)
  assert.equal(f.messages('stage').length, 3)
  assert.equal(f.state.reads, 0)
})

test('an evicted failed save cannot fall back to an older command for the same session', async t => {
  const f = fixture(t)
  await f.run('first', single)
  f.state.failSave = true
  await f.run('replacement', single)
  for (const id of ['a', 'b', 'c', 'd']) await f.run(id, single, id)
  assert.deepEqual(await f.read(), { error: issues.storage })
  assert.equal((await f.trace('a')).answer, 'Final-a')
  assert.equal((await f.trace('d')).answer, 'Final-d')
})

test('a switched owner cannot read the previous active connection’s unsaved result', async t => {
  const f = fixture(t)
  f.state.failSave = true
  await f.run('private', single)
  assert.equal((await f.trace()).summary.command, 'private')
  f.identity.owner = 'owner-B'
  assert.deepEqual(await f.read(), { error: issues.expired })
  assert.equal(f.state.reads, 0)
})

test('a replacement connection cannot reuse in-memory results, even with the same session ID', async t => {
  const f = fixture(t)
  f.state.failSave = true
  await f.run('a', single)
  f.state.connection = { ...f.connection, session: { ...f.identity, owner: 'owner-B' } }
  assert.deepEqual(await f.read(), { error: issues.expired })
  assert.equal(f.state.reads, 0)
})

test('logout during a deferred read or failed write cannot publish another account’s trace', async t => {
  const f = fixture(t)
  await f.run('old', single)
  const reached = gate(),
    release = gate()
  f.state.beforeRead = () => release.wait
  const previous = f.read()
  f.state.beforeSave = async () => {
    reached.release()
    await release.wait
  }
  f.state.failSave = true
  const pending = f.run('latest', single)
  await reached.wait
  f.account.abort()
  release.release()
  assert.deepEqual(await previous, { error: issues.expired })
  assert.deepEqual(await pending, { type: 'ag:done', id: 'latest', error: issues.expired })
  assert.deepEqual(await f.read(), { error: issues.expired })
  assert.equal(
    f.progress.some(p => p.command === 'latest' && p.done),
    false
  )
})

test('delegation is reconstructed by group from immutable history, with no authority or policy data', async t => {
  const f = fixture(t)
  const layout: CommandGraph = {
    ...multi,
    groupDelegation: true,
    stepLimit: 8,
    nodes: [...multi.nodes, node('Editor', 1, 'two'), node('Duplicate')]
  }
  await f.run('a', layout)
  const live = f.messages('stage')
  delete layout.groupDelegation
  layout.nodes = []
  const { flow } = await f.trace()
  assert.equal(flow.groupDelegation, true)
  assert.equal(flow.stepLimit, 8)
  assert.equal(flow.access, undefined)
  const scope = plannedModels(flow)
  assert.deepEqual([...scope.get(1)!], ['one', 'two'])
  assert.deepEqual([...scope.get(2)!], ['three'])
  for (const row of flow.stages) {
    assert.deepEqual(live.find(m => m.label === row.id)?.permittedModels, [...scope.get(row.wallet!)!])
    assert.equal(row.delegateModels, undefined)
    assert.deepEqual(delegatedModels(single, flow)(row.wallet, row.model), [row.model])
  }
  assert.doesNotMatch(JSON.stringify(f.records.get('owner-A/s')), /private-|permittedModels|owner-A|policy/)
  await f.run('b', single)
  assert.equal((await f.trace()).flow.groupDelegation, false)
})

test('queued windows respect each route and fresh bounds even if the first model is withdrawn', async t => {
  const f = fixture(t)
  const shared = { ...models[0], context: 128000 }
  f.state.catalogs = {
    1: [{ ...shared, cap: 32000 }, { ...models[1], context: 128000 }, { ...models[2], context: 128000 }],
    2: [{ ...shared, cap: 64000 }]
  }
  const raw = [shared, { ...models[1], context: 16000 }, models[2]]
  let reads = 0
  // Both groups pass preflight. Withdraw the first model on its dispatch check.
  f.connection.models = async () => (++reads === 3 ? [] : raw)
  const nodes = [node('Start', 2), node('Same'), node('Small', 1, 'two'), node('Unknown', 1, 'three')]
  const links = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id }))
  assert.equal((await f.run('a', { nodes, links })).error, issues.model)
  assert.equal(reads, 3)
  assert.equal(f.messages('stage').length, 0)
  assert.deepEqual(
    f.progress.at(-1)!.rows.map(row => row.context),
    [64000, 32000, 16000, 32768]
  )
  assert.equal(Object.hasOwn(shared, 'cap'), false)
})

test('a smaller window on the dispatch check narrows the native trace again', async t => {
  const f = fixture(t)
  f.state.catalogs[1] = [{ ...models[0], context: 128000, cap: 32000 }]
  let reads = 0
  f.connection.models = async () => [{ ...models[0], context: ++reads === 1 ? 128000 : 16000 }]
  assert.equal((await f.run('a', single)).answer, 'Final-a')
  assert.equal(f.progress.at(-1)!.rows[0].context, 16000)
})

test('the non-native graph path still delivers a single document with no redundant sections', async t => {
  const f = fixture(t)
  const flow = commandPlan(multi, groups)
  const out = await runGraph(
    {
      connection: f.connection,
      signal: f.account.signal,
      model: models[0],
      blocks: [],
      document: 'file',
      runtime: {},
      delta() {},
      phase() {}
    } as unknown as Parameters<typeof runGraph>[0],
    flow,
    [],
    async () => {},
    async step => ({ answer: step.stageLabel + '-doc', drafts: [] })
  )
  assert.equal(out.answer, '')
  assert.deepEqual(
    out.drafts.map(d => d.body),
    [joined('doc')]
  )
  assert.ok(flow.stages.every(row => row.result === undefined))
  assert.equal(f.sent.length, 0)
})
