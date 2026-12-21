import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { modelPolicy } from '../src/model-policy.ts'

const workbench = new URL('../scripts/workbench-ui.mjs', import.meta.url).href
const {
  modelDisplay,
  modelHeadings,
  modelSections,
  modelIssue,
  modelQuote,
  modelScope,
  pageModelQuote,
  modelListKey,
  supportEntries,
  useModelDisplay,
  useFavouriteControl
} = await import(workbench)
const { groupModels } = await import(new URL('../src/native/model-summary.mjs', import.meta.url).href)
type Row = Record<string, any>
const jsx = (type: string, props: Row, key: string) => ({ type, props, key })
const provider = (id: number) => ({
  id: 'ag-' + id,
  name: 'AG_> · 交响',
  models: [
    { id: 'claude-haiku-5-5', name: 'A' },
    { id: 'gpt-6-luna', name: 'B' },
    { id: 'gpt-reserve', name: 'Hidden' }
  ]
})
const account = (groupId: number) => ({ groupId, group: '交响', linked: true, revision: 'one' })
const catalogue = [
  { id: 'claude-haiku-5-5', vendor: 'Studio', vendorId: 'A', label: 'Same' },
  { id: 'gpt-6-luna', vendor: 'Studio', vendorId: 'B', label: 'Same' },
  { id: 'gpt-reserve', vendor: 'Studio', vendorId: 'A' },
  { id: 'absent-in-dsh', label: 'Must not appear' }
]

test('group and vendor identity survive duplicate display names and a filtered first section', () => {
  const groups = [provider(1), provider(2)]
  const profile = { groups: [account(1), account(2)], catalogs: { 1: catalogue, 2: catalogue } }
  const sections = modelSections(modelDisplay(groups, profile), modelPolicy)
  assert.equal(sections.length, 4)
  assert.equal(new Set(sections.map((s: Row) => s.key)).size, 4)
  assert.deepEqual(
    sections.map((s: Row) => s.models.map((m: Row) => m.id)),
    [['claude-haiku-5-5'], ['gpt-6-luna'], ['claude-haiku-5-5'], ['gpt-6-luna']]
  )
  const both = modelHeadings(sections, jsx)
  assert.equal(both.title, null)
  assert.deepEqual(
    both.list([1, 2, 3, 4]).map((item: Row | number) => (typeof item === 'number' ? item : item.key)),
    ['ag-1', 1, 2, 'ag-2', 3, 4]
  )
  const one = modelHeadings(sections.slice(3), jsx)
  assert.deepEqual(
    one.title,
    jsx(
      'h2',
      { 'data-ag-model-group': 'ag-2', title: '交响 · #2', dir: 'auto', children: '交响 · #2' },
      'ag-2'
    )
  )
  assert.deepEqual(one.list([4]), [4])
  assert.equal(modelHeadings([], jsx).title, null)
  assert.deepEqual(groups, [provider(1), provider(2)])
})

test('an open menu keeps aged rows and rejects superseded and detached routes', async () => {
  let receive!: (profile: Row) => void
  let close!: () => void
  let respond!: (reply: Row) => void
  let removed = false
  const api = {
    refreshModels: () => new Promise<Row>(resolve => (respond = resolve)),
    onProfile(fn: typeof receive) {
      receive = fn
      return () => (removed = true)
    }
  }
  const hooks = {
    useState: () => [undefined, () => {}],
    useRef: () => ({}),
    useLayoutEffect: (subscribe: () => typeof close) => (close = subscribe())
  }
  const profile = { groups: [account(1)], catalogs: { 1: catalogue } }
  const group = modelDisplay([provider(1)], profile)[0].agGroup
  const menu = useModelDisplay(hooks, {}, true, api, api.refreshModels)
  assert.ok(menu.issue(group, 'claude-haiku-5-5'))
  receive(profile)
  assert.equal(menu.issue(group, 'claude-haiku-5-5'), undefined)
  receive({ ...profile, catalogs: { 1: catalogue.slice(1) } })
  assert.ok(menu.issue(group, 'claude-haiku-5-5'))
  receive({ ...profile, groups: [{ ...account(1), validUntil: 1, needsVerification: true }] })
  assert.equal(menu.issue(group, 'claude-haiku-5-5'), undefined)
  for (const change of [{ revision: 'two' }, { stale: true }, { paused: true }, { linked: false }]) {
    receive({ ...profile, groups: [{ ...account(1), ...change }] })
    assert.ok(menu.issue(group, 'claude-haiku-5-5'))
  }
  respond({ profile })
  await Promise.resolve()
  assert.ok(menu.issue(group, 'claude-haiku-5-5'))
  close()
  assert.ok(removed)
  receive(profile)
  assert.ok(menu.issue(group, 'claude-haiku-5-5'))
})

test('the menu confirms only a live exact model, including a pause or close during a local read', async () => {
  const profile = { groups: [account(1)], catalogs: { 1: catalogue } }
  const group = modelDisplay([provider(1)], profile)[0].agGroup
  let receive!: (profile: Row) => void
  let close!: () => void
  let reply!: (value: Row) => void
  const hooks = {
    useState: () => [undefined, () => {}],
    useRef: () => ({}),
    useLayoutEffect: (subscribe: () => typeof close) => (close = subscribe())
  }
  const api = {
    profile: () => new Promise<Row>(resolve => (reply = resolve)),
    onProfile(fn: typeof receive) {
      receive = fn
    }
  }
  const menu = useModelDisplay(hooks, {}, true, api, async () => ({ profile }))
  const results: string[] = []
  const confirm = () =>
    menu.confirm(
      group,
      'claude-haiku-5-5',
      () => results.push('selected'),
      (message: string) => results.push(message)
    )
  receive(profile)
  const pause = { ...profile, groups: [{ ...account(1), paused: true }] }
  const pending = confirm()
  receive(pause)
  reply({ result: profile })
  await pending
  receive(profile)
  const changed = confirm()
  reply({ result: pause })
  await changed
  assert.deepEqual(results, ['Group paused', 'Group paused'])
  for (const result of [
    { ...profile, groups: [{ ...account(1), revision: 'two' }] },
    { ...profile, catalogs: { 1: catalogue.slice(1) } },
    { ...profile, groups: [{ ...account(1), stale: true }] },
    { ...profile, employee: true, groups: [account(2)] },
    undefined
  ]) {
    receive(profile)
    const action = confirm()
    reply({ result })
    await action
    assert.match(results.at(-1)!, /catalogue/)
  }
  receive(profile)
  const aged = confirm()
  reply({ result: { ...profile, groups: [{ ...account(1), validUntil: 1 }] } })
  await aged
  assert.equal(results.at(-1), 'selected')
  receive(profile)
  const valid = confirm()
  reply({ result: profile })
  await valid
  const late = confirm()
  close()
  reply({ result: profile })
  await late
  assert.deepEqual(
    results.filter(s => s === 'selected'),
    ['selected', 'selected']
  )
})

test('scoped menu hides unrelated providers, rejects detached assignments and leaves public presets intact', () => {
  const preset = { ...provider(3), id: 'deepseek-account' }
  const groups = [provider(2), preset, provider(1)]
  const profile = { employee: true, groups: [account(1)], catalogs: { 1: catalogue, 2: catalogue } }
  const [assigned] = modelDisplay(groups, profile)
  assert.deepEqual(
    modelDisplay(groups, profile).map((g: Row) => g.id),
    ['ag-1']
  )
  assert.equal(modelIssue(assigned.agGroup, 'claude-haiku-5-5', profile), undefined)
  assert.match(modelIssue(undefined, 'claude-haiku-5-5', profile), /catalogue/)
  assert.match(
    modelIssue(assigned.agGroup, 'claude-haiku-5-5', { ...profile, groups: [account(2)] }),
    /catalogue/
  )
  for (const invalid of [[], [account(1), account(2)], [{ ...account(1), linked: false }], [account(0)]]) {
    assert.deepEqual(modelDisplay(groups, { ...profile, groups: invalid }), [])
    assert.deepEqual(groupModels({ ...profile, groups: invalid }), [])
  }
  const ordinary = { ...profile, employee: 'true' }
  assert.deepEqual(groupModels({ ...ordinary, groups: [account(1), account(2)] }, true), [])
  assert.equal(groupModels(profile)[0].id, 1)
  assert.equal(modelScope(ordinary, 1), undefined)
  assert.equal(modelDisplay(groups, ordinary)[1], preset)
  assert.equal(modelIssue(undefined, 'claude-haiku-5-5', ordinary), undefined)
  assert.deepEqual(modelDisplay(groups, undefined, modelScope(undefined, true)), [])
  assert.deepEqual(
    modelDisplay(groups, ordinary, modelScope(ordinary, true)).map((g: Row) => g.id),
    ['ag-1']
  )
})

// Exercise the real pinned contribution with a synthetic directory and
// bridge. No Host, renderer, prompt transport or account is involved.
function contribution(language = 'en') {
  const replace = (source: string, from: string, to: string, count = 1) => {
    assert.equal(source.split(from).length - 1, count, from)
    return source.split(from).join(to)
  }
  const pkg = 'dsh-client-ui-model-selection'
  const [, pin, stage] = supportEntries(replace).find(([name]: string[]) => name === pkg)
  const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../node_modules')
  const raw = readFileSync(join(stock, '@deepseek-ai', pkg, 'lib/client.js'), 'utf8')
  assert.equal(createHash('sha256').update(raw).digest('hex'), pin)
  const selected: Row[] = []
  const requests: unknown[][] = []
  const profile: Row = { groups: [account(1)], catalogs: { 1: catalogue } }
  const snapshot = {
    groups: [provider(1)],
    current: { provider: 'ag-1', model: 'gpt-6-luna', reasoningEffort: 'high' },
    failures: [{ id: 'ag-7', name: 'Unavailable', message: 'Offline' }]
  }
  const directory = {
    load: async () => snapshot,
    store: { getSnapshot: () => snapshot },
    select: async (selection: Row) => {
      selected.push(selection)
      return { ok: true }
    }
  }
  const api: Row = {
    refreshModels: async (...args: unknown[]) => {
      requests.push(args)
      return { result: profile }
    },
    profile: async () => ({ result: profile })
  }
  let ui!: Row
  const ctx = {
    effect: (fn: () => void) => fn(),
    plugin() {},
    inject: (names: string[], apply: (ctx: Row) => void) => {
      if (names.includes('commandUi')) apply(ctx)
    },
    locale: { bind: () => (name: string) => name, register() {} },
    get: () => ({ register: (entry: Row) => (ui = entry.ui) }),
    sessions: { subagentAddress: () => undefined },
    modelDirectories: { directoryFor: () => directory }
  }
  const modules: Row = {
    '@deepseek-ai/cordis': { Service: class {} },
    '@deepseek-ai/dsh-client-store': {},
    '@deepseek-ai/dsh-client-ui-primitives/client': {},
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {}
  }
  const load = (entry: Row) => entry.factory((name: string) => modules[name]).apply(ctx)
  const document = { documentElement: { dataset: { agLocale: language } } }
  new Function('window', 'globalThis', stage(raw))(
    { __ModuleLoader__: { load } },
    { __AG_PRODUCT__: api, document }
  )
  return { ui, profile, api, snapshot, requests, selected }
}

test('both editions star the exact visible model without selecting it, syncing or submitting on an IME event', async () => {
  for (const employee of [true, false]) {
    const { ui, profile, api, selected, requests } = contribution()
    profile.catalogSequence = 5
    profile.employee = api.employee = employee
    profile.modelMemory = { 1: { favourites: ['gpt-6-luna'], selected: 'gpt-6-luna' } }
    const saved: Row[] = []
    api.rememberModel = async (change: Row) => {
      saved.push(change)
      profile.modelMemory[1].favourites.push(change.model)
      return { result: profile }
    }
    const rows = await ui.options({ sessionId: 'a' })
    const item = rows.agView.favourite(rows[0])
    assert.equal(item.starred, false)
    assert.equal(rows.agView.favourite(rows[1]).starred, true)
    const control = useFavouriteControl(
      {
        createElement: (type: string, props: Row, ...children: unknown[]) => ({ type, props, children }),
        useState: (value: unknown) => [value, () => {}],
        useRef: (current: unknown) => ({ current })
      },
      item
    )
    const key = { code: 'KeyF', altKey: true, shiftKey: true, stopPropagation() {}, preventDefault() {} }
    assert.equal(control.key({ ...key, nativeEvent: { isComposing: true } }), false)
    assert.equal(control.key({ ...key, keyCode: 229 }), false)
    assert.equal(control.key({ ...key, code: 'Enter' }), false)
    assert.equal(control.key(key), true)
    control.key(key)
    await Promise.resolve()
    assert.deepEqual(saved, [{ group: 1, model: 'claude-haiku-5-5', favourite: true, sequence: 5 }])
    assert.equal(rows.agView.favourite(rows[0]).starred, true)
    profile.groups[0].stale = true
    assert.equal(rows.agView.favourite(rows[0]), undefined)
    assert.equal(profile.modelMemory[1].selected, 'gpt-6-luna')
    assert.deepEqual(selected, [])
    assert.deepEqual(requests, [])
  }
})

test('/model opens locally and rechecks the exact opaque route before applying', async () => {
  const { ui, profile, snapshot, requests, selected } = contribution()
  const session = { sessionId: 'A' }
  const abort = new AbortController()
  assert.deepEqual(requests, [])
  const rows = await ui.options(session, abort.signal)
  assert.deepEqual(
    rows.map((r: Row) => r.id),
    ['ag-1/claude-haiku-5-5', 'ag-1/gpt-6-luna', 'failure/ag-7']
  )
  const [a, b, failure] = rows
  assert.notEqual(a.group.name, b.group.name)
  assert.equal(a.group.label.props.children, 'Studio')
  assert.equal(a.label, 'Same · Claude Haiku 5.5')
  assert.equal(b.active, true)
  assert.equal(failure.label, 'Unavailable')
  await assert.rejects(ui.onSelect(failure, session))
  profile.groups[0].revision = 'two'
  await assert.rejects(ui.onSelect(b, session), /catalogue/)
  profile.groups[0] = account(2)
  await assert.rejects(ui.onSelect(b, session), /catalogue/)
  profile.groups[0] = account(1)
  profile.catalogs[1] = catalogue.slice(1)
  await assert.rejects(ui.onSelect(a, session), /catalogue/)
  profile.catalogs[1] = catalogue
  snapshot.groups[0].models.shift()
  await assert.rejects(ui.onSelect(a, session))
  assert.deepEqual(selected, [])
  await ui.onSelect(b, session)
  assert.deepEqual(selected, [snapshot.current])
  abort.abort()
  await assert.rejects(ui.onSelect(b, session), { name: 'AbortError' })
  assert.deepEqual(selected, [snapshot.current])
  assert.deepEqual(requests, [])
})

test('/model keeps a paused option inert, even after resume, with the native language and no quote', async () => {
  for (const [language, message] of [
    ['zh', '分组已暂停'],
    ['en', 'Group paused']
  ]) {
    const { ui, profile, selected } = contribution(language)
    const session = { sessionId: 'A' }
    profile.catalogs[1] = [{ ...catalogue[0], priceText: 'USD 0.0025 / request' }]
    profile.groups[0].paused = true
    const rows = await ui.options(session)
    assert.equal(rows[0].agModelId, 'claude-haiku-5-5')
    assert.equal(rows.agView.issue(rows[0]), message)
    assert.equal(rows.agView.quote(rows[0]), undefined)
    await assert.rejects(ui.onSelect(rows[0], session), { message })
    profile.groups[0].paused = false
    await assert.rejects(ui.onSelect(rows[0], session), { message })
    const reopened = await ui.options(session)
    assert.equal(reopened.agView.quote(reopened[0]), 'USD 0.0025 / request')
    profile.groups[0].paused = true
    await assert.rejects(ui.onSelect(reopened[0], session), { message })
    assert.deepEqual(selected, [])
  }
})

test('model paging uses actual variable row extents, preserves the search caret and skips IME', () => {
  const visits: number[] = []
  let highlighted = 1
  const rows = [
    [0, 36],
    [86, 166],
    [166, 206],
    [240, 290],
    [290, 345]
  ].map(([top, bottom], n) => ({
    getBoundingClientRect: () => ({ top, bottom }),
    focus: () => assert.fail('The search input owns keyboard focus'),
    scrollIntoView: (options: { block: string }) => {
      assert.equal(options.block, 'nearest')
      visits.push(n)
    }
  }))
  const search = { value: '', focus: () => {} }
  const press = (key: string, extra = {}) =>
    modelListKey(
      {
        key,
        target: search,
        preventDefault() {},
        stopPropagation() {},
        ...extra
      },
      { clientHeight: 128 },
      rows,
      highlighted,
      (i: number) => {
        highlighted = i
      },
      search,
      false
    )
  assert.equal(press('PageDown'), true)
  assert.equal(highlighted, 2)
  assert.equal(press('End'), true)
  assert.equal(highlighted, 4)
  assert.equal(press('PageUp'), true)
  assert.equal(highlighted, 3)
  search.value = 'cla'
  assert.equal(press('Home'), false)
  assert.equal(press('PageUp', { nativeEvent: { isComposing: true } }), false)
  assert.equal(press('Enter'), false)
  search.value = ''
  assert.equal(press('Home'), true)
  assert.deepEqual(visits, [2, 4, 3, 0])
})

test('quote paging reaches both ends without taking native selection, search or composition keys', () => {
  const note = { clientHeight: 41, scrollHeight: 1307, scrollTop: 0 }
  const card = {
    querySelector(selector: string) {
      assert.equal(selector, '.ag-model-quote')
      return note
    }
  }
  const press = (key: string, extra: Row = {}, target: Row = card) => {
    const actions: string[] = []
    const handled = pageModelQuote(
      {
        key,
        preventDefault: () => actions.push('prevent'),
        stopPropagation: () => actions.push('stop'),
        ...extra
      },
      target
    )
    assert.deepEqual(actions, handled ? ['prevent', 'stop'] : [])
    return handled
  }
  for (const key of ['Enter', 'Tab', 'Escape', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' ', 'a'])
    assert.equal(press(key), false)
  for (const extra of [
    { isComposing: true },
    { nativeEvent: { isComposing: true } },
    { keyCode: 229 },
    { nativeEvent: { keyCode: 229 } },
    { defaultPrevented: true },
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true }
  ])
    assert.equal(press('PageDown', extra), false)
  assert.equal(note.scrollTop, 0)
  assert.equal(press('PageDown', {}, { querySelector: () => null }), false)
  for (const key of ['PageDown', 'PageUp']) {
    for (let i = 0; i < 60; i++) {
      const before = note.scrollTop
      assert.ok(press(key))
      assert.ok(Math.abs(note.scrollTop - before) < note.clientHeight)
    }
    assert.equal(note.scrollTop, key === 'PageDown' ? note.scrollHeight - note.clientHeight : 0)
  }
  note.scrollHeight = note.clientHeight
  assert.equal(press('PageDown'), false)
  note.clientHeight = 0
  assert.equal(press('PageUp'), false)
})

test('both picker paths expose only the complete server quote and keep the model label and ID separate', async () => {
  const { ui, profile, selected, requests } = contribution()
  const long = '输入费率 每百万词元 0.0000001 USD · ' + '0123456789'.repeat(120) + ' · 末项 0 USD'
  const prices = [long, '费率已隐藏', '费率随请求而变', '暂无费率', 'Request 0 USD', undefined]
  profile.employee = true
  for (const priceText of prices) {
    profile.catalogs[1] = [{ ...catalogue[0], priceText }]
    const group = modelDisplay([provider(1)], profile)[0].agGroup
    const options = await ui.options({ sessionId: 'A' })
    const [row] = options
    assert.equal(row.label, 'Same')
    assert.equal(row.agModelId, 'claude-haiku-5-5')
    assert.equal(row.detail, undefined)
    assert.equal(modelQuote(group, row.agModelId, profile), priceText ?? '')
    assert.equal(options.agView.quote(row), priceText ?? '')
  }
  assert.deepEqual(requests, [])
  assert.deepEqual(selected, [])
})

test('picker quotes disappear on live withdrawal, expiry, pause, reprice or revision change', async () => {
  const priceText = 'Input per million tokens 0.002500 USD'
  const session = { sessionId: 'A' }
  const { ui, profile, api, selected } = contribution()
  const validUntil = Date.now() + 120000
  profile.groups[0].validUntil = validUntil
  profile.catalogSequence = 5
  profile.catalogs[1] = [{ ...catalogue[0], priceText }, catalogue[1]]
  const group = modelDisplay([provider(1)], profile)[0].agGroup
  const rows = await ui.options(session)
  const [a] = rows
  const quote = modelQuote(group, a.agModelId, profile)
  assert.equal(quote, priceText)
  const aged = { ...profile, groups: [{ ...account(1), validUntil: 1, needsVerification: true }] }
  assert.equal(modelQuote(group, a.agModelId, aged), undefined)
  assert.equal(modelIssue(group, a.agModelId, aged), undefined)
  assert.equal(rows.agView.quote(a), quote)
  assert.ok(rows.agView.deadlines.includes(validUntil))
  assert.equal(a.label, 'Same · Claude Haiku 5.5')
  assert.equal(a.detail, undefined)
  assert.equal(modelIssue(group, a.agModelId, { ...profile, catalogSequence: 6 }), undefined)
  let publish!: (next: Row) => void
  let removed = false
  api.onProfile = (fn: typeof publish) => {
    publish = fn
    return () => (removed = true)
  }
  for (const change of [
    { catalogs: { 1: catalogue.slice(1) } },
    { catalogs: { 1: [{ ...catalogue[0], priceText: 'New price' }] } },
    { groups: [{ ...account(1), stale: true }], catalogs: { 1: [] } },
    { groups: [{ ...account(1), paused: true }] },
    { groups: [{ ...account(1), revision: 'new' }] },
    { groups: [{ ...account(1), linked: false }] }
  ]) {
    const current = await ui.options(session)
    const off = current.agView.subscribe(() => {})
    const live = { ...profile, ...change }
    publish(live)
    assert.equal(modelQuote(group, a.agModelId, live), undefined)
    assert.equal(current.agView.quote(current[0]), undefined)
    assert.ok(current.agView.issue(current[0]))
    await assert.rejects(ui.onSelect(current[0], session))
    publish(profile)
    await assert.rejects(ui.onSelect(current[0], session))
    off()
  }
  assert.ok(removed)
  assert.deepEqual(selected, [])
})

test('/model enforces the single employee assignment, including legacy replacement and unrelated failures', async () => {
  const session = { sessionId: 'A' }
  for (const viaBridge of [true, false]) {
    const { ui, api, snapshot, profile, selected } = contribution()
    if (viaBridge) api.employee = true
    else profile.employee = true
    delete profile.groups[0].revision
    profile.catalogSequence = 4
    profile.catalogs[2] = catalogue
    snapshot.groups.unshift({ ...provider(3), id: 'deepseek-account' }, provider(2))
    const rows = await ui.options(session)
    assert.deepEqual(
      rows.map((row: Row) => row.id),
      ['ag-1/claude-haiku-5-5', 'ag-1/gpt-6-luna']
    )
    await assert.rejects(ui.onSelect({ ...rows[0], id: 'ag-2/claude-haiku-5-5' }, session), /catalogue/)
    await assert.rejects(ui.onSelect({ ...rows[0], id: 'ag-1/gpt-6-luna' }, session), /catalogue/)
    profile.catalogSequence++
    await assert.rejects(ui.onSelect(rows[0], session), /catalogue/)
    const renewed = await ui.options(session)
    profile.groups[0].linked = false
    await assert.rejects(ui.onSelect(renewed[0], session), /catalogue/)
    assert.equal((await ui.options(session)).length, 0)
    profile.groups = [account(2)]
    await assert.rejects(ui.onSelect(renewed[0], session), /catalogue/)
    profile.groups.push(account(1))
    assert.equal((await ui.options(session)).length, 0)
    assert.deepEqual(selected, [])
  }
})

test('/model keeps unscoped public presets usable and closes access on employee reassignment', async () => {
  const session = { sessionId: 'A' }
  const { ui, api, snapshot, profile, selected } = contribution()
  snapshot.groups.unshift({ ...provider(3), id: 'deepseek-account' })
  const publicRows = await ui.options(session)
  await ui.onSelect(publicRows[0], session)
  assert.deepEqual(selected, [{ provider: 'deepseek-account', model: 'claude-haiku-5-5' }])
  api.employee = true
  await assert.rejects(ui.onSelect(publicRows[0], session))
  delete api.refreshModels
  const rows = await ui.options(session)
  assert.equal(rows[0].id, 'ag-1/claude-haiku-5-5')
  let publish!: (next: Row) => void
  api.onProfile = (fn: typeof publish) => {
    publish = fn
  }
  rows.agView.subscribe(() => {})
  publish({ ...profile, groups: [account(2)] })
  assert.ok(rows.agView.detached)
  await assert.rejects(ui.onSelect(rows[0], session))
  assert.equal(selected.length, 1)
})

test('Settings never labels a surviving model as a withdrawn default', () => {
  const profile = {
    groups: [account(1)],
    catalogs: { 1: [catalogue[1]] },
    defaultGroup: 1,
    selected: 1,
    model: 'gpt-6-luna'
  }
  const defaults = (p: Row) =>
    groupModels(p)[0]
      .models.filter((m: Row) => m.isDefault)
      .map((m: Row) => m.id)
  assert.deepEqual(defaults(profile), ['gpt-6-luna'])
  assert.deepEqual(defaults({ ...profile, preferred: { 1: 'gpt-6-luna' } }), ['gpt-6-luna'])
  assert.deepEqual(defaults({ ...profile, preferred: { 1: 'claude-haiku-5-5' } }), [])
  assert.deepEqual(defaults({ ...profile, model: undefined, preferred: { 1: 'claude-haiku-5-5' } }), [])
  assert.deepEqual(defaults({ ...profile, model: undefined }), [])
  assert.deepEqual(defaults({ ...profile, selected: 2 }), [])
  assert.deepEqual(defaults({ ...profile, groups: [{ ...account(1), paused: true }] }), [])
})

test('Settings preserves the exact model ID and only presents current server price text', () => {
  const priceText = 'USD 0.0025 / request'
  const profile = {
    groups: [account(1)],
    catalogs: { 1: [{ ...catalogue[0], priceText }] }
  }
  const [row] = groupModels(profile)[0].models
  assert.equal(row.id, 'claude-haiku-5-5')
  assert.equal(row.label, 'Same')
  assert.equal(row.priceText, priceText)
  for (const change of [{ stale: true }, { validUntil: 1 }, { linked: false }, { paused: true }]) {
    const [group] = groupModels({ ...profile, groups: [{ ...account(1), ...change }] })
    assert.equal(group.models[0].priceText, undefined)
  }
})
