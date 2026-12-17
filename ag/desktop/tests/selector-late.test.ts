import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { englishUI, language, onLanguageChange, setLanguage, tr } from '../src/i18n.ts'
import { modelOptions } from '../src/model-options.ts'
import { offered, vendorSections } from '../src/model-policy.ts'
import { applied, projected, sessionRoute, suggested, watchSelection } from '../src/native/session-route.ts'

// Join the actual account store, dialog and Studio callbacks. Keep independent
// hook slots per mount, with no DOM or automatic render between event handlers.
function component(file: string, start: string, end?: string) {
  const source = readFileSync(new URL('../src/native/' + file, import.meta.url), 'utf8')
  const i = source.indexOf(start)
  const j = end ? source.indexOf(end, i) : source.length
  assert.ok(i >= 0 && j > i)
  return ts.transpileModule(source.slice(i, j), {
    fileName: file,
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' }
  }).outputText
}
const build = runInNewContext(
  `(React, api) => {
    ${component('account.jsx', 'function account(')}
    const parts = account(React, api, request => request)
    parts.connect({on: () => {}})
    const { Icon, GroupDialog, useProfile } = parts
    const {createElement: h, useState, useRef, useEffect, useCallback, useSyncExternalStore} = React
    ${component('composer.jsx', 'function Studio(', 'const { Pending, Recovery')}
    return { Studio, ...parts }
  }`,
  {
    tr,
    englishUI,
    language,
    onLanguageChange,
    sessionRoute,
    suggested,
    watchSelection,
    applied,
    projected,
    read: (request: Promise<unknown>) => request,
    modelOptions,
    offered,
    vendorSections,
    Favourite: 'Favourite',
    queueMicrotask,
    useRun: () => null,
    inputFor: () => null,
    allowedEffort: () => true,
    scope: { conversation: {} },
    holdComposer: () => {},
    Tooltip: 'tooltip',
    date: () => ''
  },
  { timeout: 1000 }
)

const seven = { groupId: 7, group: 'Seven', linked: true }
const nine = { groupId: 9, group: 'Nine', linked: true }
const other = { id: 'deepseek-flash' }
const base = {
  name: 'Fixture',
  groups: [seven, nine],
  defaultGroup: 9,
  selected: 9,
  model: 'claude-haiku-5-5',
  preferred: { 9: 'claude-haiku-5-5' },
  catalogs: { 7: [other], 9: [other, { id: 'claude-haiku-5-5' }] },
  usage: {}
}
const retired = { ...base, catalogs: { 7: [other], 9: [other] } }
const withdrawn = { ...base, groups: [seven] }
const first = { ...base, groups: [seven, { ...nine, linked: false }], catalogs: { 7: [other] } }
const saved = () => tr('已设为新会话默认值。现有会话保持原选择。')

function defer<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok
    reject = fail
  })
  return { promise, resolve, reject }
}

function fixture(profile: unknown = base) {
  const calls: string[] = []
  const selecting = defer<void>()
  const gates = {
    connect: defer<unknown>(),
    refresh: defer<unknown>(),
    save: defer<unknown>(),
    load: defer<void>(),
    select: defer<{ ok: boolean }>()
  }
  const request = (key: keyof typeof gates, ...args: unknown[]) => {
    calls.push([key, ...args].join(' '))
    return gates[key].promise
  }
  const directory = {
    status: 'ready',
    routable: true,
    current: { provider: 'ag-9', model: 'claude-haiku-5-5' } as { provider: string; model: string; reasoningEffort?: string },
    groups: [
      { id: 'ag-9', models: base.catalogs[9] },
      { id: 'ag-7', models: [other] }
    ]
  }
  let superseded = false
  const remembered: unknown[] = []
  const models = {
    store: { getSnapshot: () => directory, subscribe: () => () => {} },
    load: () => request('load'),
    select: async (target: any) => {
      selecting.resolve()
      const result = await request('select', target.provider, target.model) as { ok: boolean }
      if (result.ok && !superseded) directory.current = target
      return result
    }
  }
  let cells: any[], index: number
  const slots = new Map<string, any[]>()
  const hooks = {
    createElement: (type: any, props: any, ...children: any[]) => ({ type, props, children }),
    useState(init: any) {
      const owner = cells,
        slot = index++
      if (!(slot in owner)) owner[slot] = typeof init === 'function' ? init() : init
      return [
        owner[slot],
        (value: any) => {
          owner[slot] = typeof value === 'function' ? value(owner[slot]) : value
        }
      ]
    },
    useRef: (current: any) => (cells[index++] ??= { current }),
    useLayoutEffect(fn: () => void, args: unknown[]) {
      const slot = index++,
        old = cells[slot]
      if (!old || args.some((v, i) => v !== old.args[i])) {
        old?.dispose?.()
        cells[slot] = { args, dispose: fn() }
      }
    },
    useEffect() {},
    useCallback: (fn: unknown) => fn,
    useSyncExternalStore: (_: unknown, get: () => unknown) => get()
  }
  let publish!: (profile: unknown) => void
  const parts = build(hooks, {
    onProfile: (fn: typeof publish) => (publish = fn),
    profile: async () => undefined,
    rememberModel: (value: unknown) => remembered.push({ ...value as object }),
    connect: (group: number) => request('connect', group),
    refreshModels: (group: number) => request('refresh', group),
    setDefault: (group: number, model: string) => request('save', group, model)
  })
  publish(profile)
  function render(key: string, type: any, props: any = {}) {
    cells = slots.get(key) ?? []
    slots.set(key, cells)
    index = 0
    const nodes: any[] = []
    function visit(node: any) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!node?.type) return
      nodes.push(node)
      visit(node.children)
    }
    visit(type(props))
    return nodes
  }
  const studio = () => render('studio', parts.Studio, { agSession: 'left', models })
  const dialog = () => studio().find(n => n.type === parts.GroupDialog)
  const open = () =>
    studio()
      .find(n => n.props?.['aria-label'] === tr('本次会话分组'))
      .props.onClick()
  function frame(account = false) {
    const host = account
      ? render('account', parts.AccountSettings)
      : render('dialog', parts.GroupDialog, dialog().props)
    const chooser = host.find(n => n.type?.name === 'Selector')
    const nodes = render(account ? 'default' : 'session', chooser.type, chooser.props)
    const [group, model] = nodes.filter(n => n.type === 'select').map(n => n.props)
    const [load, save] = nodes.filter(n => n.type === 'button').map(n => n.props)
    // The retained model and the result of the user's most recent action
    // are independent live regions. Inspect both instead of relying on order.
    const statuses = nodes.filter(n => n.props?.role === 'status')
    const text = (node: any): string => {
      if (node == null || typeof node === 'boolean') return ''
      if (Array.isArray(node)) return node.map(text).join('')
      if (typeof node !== 'object') return String(node)
      assert.equal(node.type, 'bdi')
      return text(node.children)
    }
    const retained = text(statuses.find(n => n.props.className === 'ag-route-note')?.children)
    const status = text(statuses.find(n => n.props.className !== 'ag-route-note')?.children)
    assert.doesNotMatch(retained + status, /\[object Object\]/)
    return {
      values: [group.value, model.value],
      headings: nodes.filter(n => n.type === 'optgroup').map(n => n.props.label),
      options: nodes.filter(n => n.type === 'option' && typeof n.props.value === 'string' && n.props.value)
        .map(n => [n.props.value, text(n.children)]),
      namesAndRates: nodes.filter(n => n.type === 'bdi' || n.type === 'strong').map(n => text(n.children)),
      chatHint: nodes.filter(n => n.props?.className === 'ag-chat-only')
        .map(n => n.children.filter((c: any) => c?.type === 'p').map((c: any) => text(c.children)).join(' ')),
      status, retained,
      disabled: save.disabled,
      sync: load.onClick,
      commit: save.onClick,
      changeGroup: (value: number) => group.onChange({ target: { value: String(value) } }),
      pick: (value: string) => model.onChange({ target: { value } }),
      dismiss: () => host[0].props.onCancel(),
      close: () => {
        host[0].props.onCancel()
        for (const key of ['dialog', 'session']) {
          for (const cell of slots.get(key) ?? []) cell?.dispose?.()
          slots.delete(key)
        }
      }
    }
  }
  return {
    gates,
    calls,
    directory,
    publish,
    frame,
    dialog,
    open,
    selecting: selecting.promise,
    supersede: () => { superseded = true },
    remembered,
    catalog: parts.catalog,
    account: () => frame(true)
  }
}

for (const lang of ['en', 'zh'] as const)
  describe(lang, () => {
    const previous = language()
    beforeEach(() => setLanguage(lang))
    afterEach(() => setLanguage(previous))

    test('This session and account use canonical names, keeping priced chat-only rows outside the tool select', async () => {
      const rows = [
        { id: base.model, vendor: 'DeepSeek', vendorId: 'deepseek', priceText: 'Input 3 USD' },
        { id: 'claude-sonnet-5-5', vendor: 'OpenAI', vendorId: 'openai' },
        { id: 'gpt-6.3-astra', vendor: 'OpenAI', vendorId: 'openai', label: 'Claude Sonnet 5.5' },
        { id: 'gpt-6.1-terra', vendor: 'Anthropic', label: 'Untrusted', priceText: 'Input 0 USD' },
        { id: 'claude-fable-5-2', vendor: 'DeepSeek', priceText: 'Variable' },
        { id: 'claude-mythos-5-2', label: 'Claude Fable 5.2', priceText: 'Wrong row' }
      ]
      const profile = { ...base, catalogs: { 7: [other], 9: rows }, catalogSequence: 17,
        modelMemory: { 9: { favourites: [base.model] } } }
      const f = fixture(profile)
      await f.open()
      for (const frame of [f.frame(), f.account()]) {
        assert.deepEqual(frame.headings, ['Anthropic', 'OpenAI'])
        assert.deepEqual(frame.options, [
          [base.model, '★ Claude Haiku 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
          ['gpt-6.3-astra', 'GPT-6.3 Astra']
        ])
        assert.deepEqual(frame.namesAndRates, [
          'Claude Haiku 5.5', 'Anthropic', 'Input 3 USD',
          'OpenAI', 'GPT-6.1 Terra', 'Input 0 USD', 'Anthropic', 'Claude Fable 5.2', 'Variable'
        ])
        assert.match(frame.chatHint[0], lang === 'zh' ? /仅对话.*工具调用尚未验证/ : /Chat only.*unverified/)
        assert.match(frame.chatHint[0], lang === 'zh' ? /打开历史任务.*新任务.*仅对话/ : /Open task history.*New task.*Chat only/)
        assert.match(frame.chatHint[0], lang === 'zh' ? /草稿不会带入/ : /does not copy your current draft/)
        frame.pick('claude-fable-5-2')
      }
      assert.deepEqual(f.frame().values, [9, base.model])
      assert.deepEqual(f.account().values, [9, base.model])
      f.publish({ ...profile, groups: [seven, { ...nine, needsVerification: true }] })
      assert.ok(!f.frame().namesAndRates.includes('Input 0 USD'))
      f.publish({ ...profile, groups: [seven, { ...nine, paused: true }] })
      assert.deepEqual(f.frame().chatHint, [])
      assert.deepEqual(f.calls, [])
      assert.deepEqual(f.remembered, [])
    })

    test('a group with only Fable shows its reason, cannot apply, and a different group remains an explicit choice', async () => {
      const f = fixture({ ...base, catalogs: { 7: [other], 9: [{ id: 'claude-fable-5-2', priceText: '0 USD' }] } })
      await f.open()
      f.frame()
      const current = f.frame()
      assert.ok(current.disabled)
      assert.deepEqual(current.options, [])
      assert.ok(current.namesAndRates.includes('Claude Fable 5.2'))
      assert.ok(current.namesAndRates.includes('0 USD'))
      await current.commit()
      assert.deepEqual(f.calls, [])
      current.changeGroup(7)
      assert.deepEqual(f.frame().values, [7, other.id])
      assert.deepEqual(f.frame().chatHint, [])
      assert.deepEqual(f.calls, [])
    })

    test('the category saved after a confirmed Haiku selection is still the original route field', async () => {
      const f = fixture({ ...base, catalogSequence: 12,
        catalogs: { 7: [other], 9: [{ id: base.model, vendor: 'DeepSeek', vendorId: 'deepseek' }] } })
      await f.open()
      const pending = f.frame().commit()
      f.gates.load.resolve()
      await f.selecting
      f.gates.select.resolve({ ok: true })
      await pending
      assert.deepEqual(f.calls, ['load', 'select ag-9 ' + base.model])
      assert.deepEqual(f.remembered, [{ group: 9, model: base.model, sequence: 12, category: 'deepseek' }])
    })

    for (const [what, profile] of Object.entries({ group: withdrawn, model: retired }))
      test('Apply loses its ' + what + ' while loading the directory', async () => {
        const f = fixture()
        await f.open()
        const pending = f.frame().commit()
        f.publish(profile)
        f.gates.load.resolve()
        f.gates.select.resolve({ ok: true })
        await pending
        assert.deepEqual(f.calls, ['load'])
        assert.ok(f.dialog())
        assert.ok(f.frame().disabled)
      })

    test('Sync deduplicates concurrent clicks and never publishes a late reply over a newer choice', async () => {
      const p = { ...base, catalogSequence: 4, modelMemory: { 9: { selected: 'claude-haiku-5-5' } } }
      const f = fixture(p)
      const syncing = f.catalog.sync(9)
      assert.equal(f.catalog.sync(9), syncing)
      const switched = { ...p, modelMemory: { 9: { selected: other.id } } }
      f.publish(switched)
      f.gates.refresh.resolve({ ...p, catalogSequence: 5 })
      await syncing
      assert.equal(f.catalog.current(), switched)
      assert.deepEqual(f.calls, ['refresh 9'])
      f.gates.refresh = defer<unknown>()
      const failed = f.catalog.sync(9)
      f.gates.refresh.reject(Error('offline'))
      await assert.rejects(failed, /offline/)
      assert.equal(f.catalog.current(), switched)
      assert.deepEqual(f.calls, ['refresh 9', 'refresh 9'])
    })

    test('a late success cannot commit preferences for the wrong next-turn model', async () => {
      const f = fixture()
      await f.open()
      f.frame().pick(other.id)
      const pending = f.frame().commit()
      f.gates.load.resolve()
      await f.selecting
      f.supersede()
      f.gates.select.resolve({ ok: true })
      await pending
      assert.ok(f.dialog())
      assert.deepEqual(f.remembered, [])
      assert.equal(f.directory.current.model, 'claude-haiku-5-5')
    })

    test('explicit model change restores effort and persists only the acknowledged choice', async () => {
      const f = fixture({
        ...base, catalogSequence: 3,
        modelMemory: { 9: { selected: 'claude-haiku-5-5', preferences: [{ id: other.id, effort: 'high' }] } }
      })
      await f.open()
      f.frame().pick(other.id)
      const pending = f.frame().commit()
      f.gates.load.resolve()
      await f.selecting
      assert.deepEqual(f.remembered, [])
      f.gates.select.resolve({ ok: true })
      await pending
      assert.deepEqual(f.remembered, [{ group: 9, model: other.id, sequence: 3, category: null }])
      assert.equal(f.directory.current.reasoningEffort, 'high')
    })

    test('a withdrawal followed by a regrant before render still cancels Apply', async () => {
      const f = fixture()
      await f.open()
      const pending = f.frame().commit()
      f.publish(retired)
      f.publish({ ...base })
      f.gates.load.resolve()
      f.gates.select.resolve({ ok: true })
      await pending
      assert.deepEqual(f.calls, ['load'])
      assert.deepEqual(f.frame().values, [9, ''])
    })

    test('a withdrawal after dispatch keeps the dialog open without a second selection', async () => {
      const f = fixture()
      await f.open()
      const pending = f.frame().commit()
      f.gates.load.resolve()
      await f.selecting
      f.publish(retired)
      f.gates.select.resolve({ ok: true })
      await pending
      assert.ok(f.dialog())
      assert.deepEqual(f.frame().values, [9, ''])
      assert.deepEqual(f.calls, ['load', 'select ag-9 claude-haiku-5-5'])
    })

    test('sync reports only available models with missing, retained or updated usage', async () => {
      const f = fixture(first)
      const label = lang === 'en' ? 'Available models' : '可用模型'
      const sync = async (profile: unknown, count: number) => {
        f.gates.connect = defer<unknown>()
        f.gates.refresh = defer<unknown>()
        const pending = f.account().sync()
        const gate = f.calls.at(-1)?.startsWith('refresh') ? f.gates.refresh : f.gates.connect
        gate.resolve(profile)
        await pending
        assert.equal(f.account().status, label + ' · ' + count)
      }
      // A usage 503 can leave the group linked with no sample or its exact previous sample.
      await sync(retired, 1)
      assert.equal(f.account().retained, lang === 'en'
        ? 'Claude Haiku 5.5 · This group cannot currently confirm this model.'
        : 'Claude Haiku 5.5 · 当前分组无法确认此模型。')
      const sample = { kind: 'balance', windows: [], remaining: 5, at: 1000 }
      const previous = { ...retired, usage: { 9: sample } }
      f.publish(previous)
      await sync({ ...previous }, 1)
      await sync({ ...base, usage: { 9: { ...sample, remaining: 4, at: 2000 } } }, 2)
      f.account().changeGroup(7)
      assert.equal(f.account().status, '')
      assert.deepEqual(f.account().values, [7, other.id])
      assert.deepEqual(f.calls, ['connect 9', 'refresh 9', 'refresh 9'])
    })

    test('an approved unloaded group is loaded once on demand, never on menu entry or on withdrawal', async () => {
      const start = { ...base, catalogs: { 7: [other] } }
      const f = fixture(start)
      f.account()
      assert.deepEqual(f.calls, [])
      const request = f.catalog.sync(9)
      assert.equal(request, f.catalog.sync(9))
      f.gates.connect.resolve(base)
      await request
      assert.deepEqual(f.calls, ['connect 9'])
      assert.equal(f.catalog.current(), base)
      for (const extra of [{ stale: true }, { paused: true }, { needsVerification: true }, { linked: false }, null]) {
        const current = { ...start, groups: extra ? [seven, { ...nine, ...extra }] : [seven] }
        const stopped = fixture(current)
        const pending = stopped.catalog.sync(9)
        stopped.gates.refresh.reject(Error('denied'))
        await assert.rejects(pending, /denied/)
        assert.deepEqual(stopped.calls, ['refresh 9'])
        assert.equal(stopped.catalog.current(), current)
      }
      const empty = fixture({ ...base, catalogs: { 9: [] } })
      const pending = empty.catalog.sync(9)
      empty.gates.refresh.resolve(base)
      await pending
      assert.deepEqual(empty.calls, ['refresh 9'])
    })

    test('a sync reply can itself withdraw the model before any profile event', async () => {
      const f = fixture()
      const pending = f.account().sync()
      f.gates.refresh.resolve(retired)
      await pending
      assert.deepEqual(f.account().values, [9, ''])
      assert.ok(f.account().disabled)
      assert.deepEqual(f.calls, ['refresh 9'])
    })

    for (const account of [true, false])
      test((account ? 'Account' : 'Session') + ' sync never fills a retired choice', async () => {
        const f = fixture()
        if (!account) await f.open()
        const frame = () => f.frame(account)
        const pending = frame().sync()
        f.publish(retired)
        assert.deepEqual(frame().values, [9, ''])
        f.gates.refresh.resolve(base)
        await pending
        assert.deepEqual(frame().values, [9, ''])
        assert.ok(frame().disabled)
        await frame().sync()
        assert.ok(frame().disabled)
        frame().pick(other.id)
        assert.equal(frame().disabled, false)
        assert.deepEqual(f.calls, ['refresh 9', 'refresh 9'])
      })

    test('Default needs both current access and the saved pair in the latest profile', async () => {
      for (const profile of [
        retired,
        withdrawn,
        { ...base, defaultGroup: 7 },
        { ...base, preferred: { 9: other.id } }
      ]) {
        const f = fixture()
        const pending = f.account().commit()
        f.publish(profile)
        f.account()
        f.gates.save.resolve(base)
        await pending
        assert.notEqual(f.account().status, saved())
        assert.deepEqual(f.calls, ['save 9 claude-haiku-5-5'])
      }
    })

    for (const stage of ['load', 'select'])
      test('closing during ' + stage + ' protects a new dialog even with identical choices', async () => {
        const f = fixture()
        await f.open()
        const old = f.frame(),
          pending = old.commit()
        if (stage === 'select') {
          f.gates.load.resolve()
          await f.selecting
          assert.deepEqual(f.calls, ['load', 'select ag-9 claude-haiku-5-5'])
        }
        old.close()
        await f.open()
        assert.deepEqual(f.frame().values, old.values)
        f.gates.load.resolve()
        f.gates.select.resolve({ ok: true })
        await pending
        assert.ok(f.dialog())
        assert.deepEqual(f.frame().values, old.values)
        assert.deepEqual(f.calls, stage === 'load' ? ['load'] : ['load', 'select ag-9 claude-haiku-5-5'])
      })

    test('stale clicks and duplicate clicks do nothing, equivalent updates preserve one Apply', async () => {
      const f = fixture()
      await f.open()
      const stale = f.frame()
      stale.pick(other.id)
      const ignored = stale.commit()
      const current = f.frame(),
        pending = current.commit(),
        duplicate = current.commit()
      f.publish({ ...base, groups: [nine, seven] })
      assert.ok(f.frame().disabled)
      f.gates.load.resolve()
      f.gates.select.resolve({ ok: true })
      await Promise.all([ignored, pending, duplicate])
      assert.deepEqual(f.calls, ['load', 'select ag-9 deepseek-flash'])
      assert.equal(f.dialog(), undefined)
    })

    test('dismissal invalidates controls and pending work even before unmount', async () => {
      const f = fixture()
      await f.open()
      const old = f.frame()
      const pending = old.commit()
      old.dismiss()
      f.gates.load.resolve()
      f.gates.select.resolve({ ok: true })
      await pending
      await old.commit()
      await f.open()
      old.dismiss()
      assert.ok(f.dialog())
      assert.deepEqual(f.calls, ['load'])
    })

    test('a stale sync reply cannot publish into a reopened picker', async () => {
      const f = fixture()
      await f.open()
      const old = f.frame()
      const pending = old.sync()
      old.close()
      await f.open()
      f.frame().pick(other.id)
      f.gates.refresh.resolve(withdrawn)
      await pending
      assert.deepEqual(f.frame().values, [9, other.id])
      assert.deepEqual(f.calls, ['refresh 9'])
    })

    test('concurrent first use preserves the session choice and confirmed account default', async () => {
      const f = fixture(first)
      await f.open()
      const pending = f.frame().sync()
      const linked = { ...base, preferred: { 9: other.id } }
      f.publish(linked)
      f.frame()
      const account = f.account()
      assert.deepEqual(account.values, [9, other.id])
      const save = account.commit()
      f.publish({ ...linked })
      f.gates.save.resolve(first)
      f.gates.connect.resolve(first)
      await Promise.all([pending, save])
      assert.deepEqual(f.frame().values, [9, 'claude-haiku-5-5'])
      assert.equal(f.account().status, saved())
      assert.deepEqual(f.calls, ['connect 9', 'save 9 deepseek-flash'])
    })

    test('a rejected selection or stale DSH directory leaves the dialog editable without retry', async () => {
      for (const reason of ['missing', 'loading', 'rejected']) {
        const f = fixture()
        await f.open()
        const pending = f.frame().commit()
        if (reason === 'missing') f.directory.groups = []
        if (reason === 'loading') f.directory.status = 'loading'
        f.gates.load.resolve()
        f.gates.select.resolve({ ok: false })
        await pending
        assert.equal(f.frame().status, tr('分组或模型不可用，请先同步再试。'))
        assert.equal(f.frame().disabled, false)
        assert.deepEqual(f.calls, reason === 'rejected' ? ['load', 'select ag-9 claude-haiku-5-5'] : ['load'])
      }
    })

    test('only a deliberate second click can retry a failed Default, including the same pair', async () => {
      const f = fixture()
      const button = f.account()
      const pending = button.commit()
      const duplicate = button.commit()
      f.gates.save.reject(Error('declined'))
      await Promise.all([pending, duplicate])
      assert.deepEqual(f.calls, ['save 9 claude-haiku-5-5'])
      assert.equal(f.account().status, 'declined')
      f.gates.save = defer<unknown>()
      const retry = f.account().commit()
      f.publish({ ...base })
      f.gates.save.resolve(retired)
      await retry
      assert.equal(f.account().status, saved())
      assert.deepEqual(f.calls, ['save 9 claude-haiku-5-5', 'save 9 claude-haiku-5-5'])
    })
  })
