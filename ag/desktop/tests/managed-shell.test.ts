import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import type { EmployeeView, ManagedBridge } from '../src/managed-desktop.ts'
import { translate } from '../src/ui/managed/copy.ts'
import { modelOptions } from '../src/model-options.ts'
import { vendorSections } from '../src/model-policy.ts'
import english from '../src/en.json' with { type: 'json' }

// Exercise the real shell setup, render bindings and handlers. Leave browser
// selection mechanics, the device form and the shared animation to their owners.
const filename = 'ManagedShell.vue'
const source = readFileSync(new URL('../src/ui/managed/' + filename, import.meta.url), 'utf8')
const { descriptor, errors } = parse(source, { filename })
assert.deepEqual(errors, [])
const script = compileScript(descriptor, { id: 'managed-shell', inlineTemplate: true })
const code = ts.transpileModule(script.content, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2023 }
}).outputText
const setup = compileFunction(code, ['exports', 'require', 'window', 'setInterval', 'clearInterval'])
const startup = { name: 'StartupStatus' }
const device = { name: 'ManagedDevice' }
const dictionary: Record<string, string> = english
const long = '模型'.repeat(60)
const haiku = 'claude-haiku-5-5'
const sonnet = 'claude-sonnet-5-5'
const astra = 'gpt-6.3-astra'
const flash = 'deepseek-flash'
const first = { id: haiku, vendor: 'DeepSeek', vendorId: 'deepseek', label: 'Same', priceText: 'Published unit price' }
function snapshot(revision: number, patch: Partial<EmployeeView> = {}): EmployeeView {
  return {
    revision, generation: 7, inputEpoch: 0, now: 100, busy: null, quota: null,
    folder: true, workspace: false, problem: null,
    status: {
      phase: 'active', employee: { id: 'employee', name: '' }, device: { id: 'device', alias: '' },
      group: { id: 17, name: '' }, pinSet: true, pinLocked: false, images: false, request: null,
      retirement: null, revocation: 'none', lastError: null
    },
    models: [haiku, flash, astra, sonnet, haiku, 'gpt-legacy'],
    catalog: {
      groupName: 'Assigned group',
      models: [
        first,
        { id: flash, vendor: 'DeepSeek', vendorId: 'deepseek' },
        { id: 'gpt-legacy', label: 'gpt-legacy' },
        { id: astra, vendor: 'OpenAI', vendorId: 'openai', label: 'Claude Sonnet 5.5' },
        { id: sonnet, vendor: 'OpenAI', vendorId: 'openai', label: long },
        { ...first },
        { id: 'claude-opus-5-5', vendor: 'Withdrawn', priceText: 'Private' }
      ]
    },
    ...patch
  }
}

function mount(locale: 'zh' | 'en' = 'en') {
  const uiLanguage = Vue.ref(locale)
  const reads: { resolve(view: EmployeeView): void; reject(error: Error): void }[] = []
  const actions: Parameters<ManagedBridge['action']>[] = []
  let watch!: (view: EmployeeView) => void
  let cleanup!: () => void
  let stopped = false
  let timers = 0
  const employee: ManagedBridge = {
    read: () => new Promise((resolve, reject) => reads.push({ resolve, reject })),
    watch: fn => {
      watch = fn
      return () => { stopped = true }
    },
    action: async (...args) => {
      actions.push(args)
      return snapshot(0)
    },
    secret: () => assert.fail('Entry must not submit credentials')
  }
  const imports: Record<string, unknown> = {
    vue: {
      ...Vue,
      onBeforeUnmount: (fn: () => void) => { cleanup = fn },
      withDirectives: (node: Vue.VNode) => node
    },
    '@brand/agMark': { AG_MARK_WIDTH: 100, AG_MARK_HEIGHT: 100 },
    '../../chrome.ts': { titleHeight: 32 },
    '../../model-options.ts': { modelOptions },
    '../../model-policy.ts': { vendorSections },
    '../ClosePreference.vue': { __esModule: true, default: { name: 'ClosePreference' } },
    '../../i18n.ts': { tr: (key: string) => uiLanguage.value === 'zh' ? key : dictionary[key] },
    '../reactive-language.ts': { uiLanguage },
    './copy.ts': { translate },
    '../StartupStatus.vue': { __esModule: true, default: startup },
    './ManagedDevice.vue': { __esModule: true, default: device }
  }
  const exports = {} as { default: { setup(props: object, ctx: object): (ctx: object, cache: unknown[]) => Vue.VNode } }
  setup(
    exports,
    (name: string) => {
      assert.ok(Object.hasOwn(imports, name), name)
      return imports[name]
    },
    { employee, employeeLanguage: { mac: false } },
    (_fn: unknown, ms: number) => {
      assert.equal(ms, 1000)
      return ++timers
    },
    () => { timers-- }
  )
  const render = exports.default.setup({}, { expose() {} })
  const cache: unknown[] = []
  const all = (type: unknown) => {
    const rows: Vue.VNode[] = []
    function visit(node: unknown) {
      if (Array.isArray(node)) node.forEach(visit)
      else if (Vue.isVNode(node)) {
        if (node.type === type) rows.push(node)
        visit(node.children)
      }
    }
    visit(render({}, cache))
    return rows
  }
  const button = (label: string) => {
    const node = all('button').find(v => v.children === label)
    assert.ok(node?.props, 'Missing button ' + label)
    return node.props
  }
  return {
    reads, actions, watch, all, button, uiLanguage,
    select: () => all('select')[0].props!,
    close() {
      assert.equal(timers, 1)
      cleanup()
      assert.ok(stopped)
      assert.equal(timers, 0)
    }
  }
}

for (const lang of ['en', 'zh'] as const) {
  test(lang + ' device read retries only on demand and a late active reply cannot undo revocation', async t => {
    const page = mount(lang)
    t.after(page.close)
    const label = lang === 'en' ? 'Retry' : '重试'
    assert.equal(page.all(startup)[0].props?.label, lang === 'en' ? 'Loading device…' : '正在读取设备…')
    assert.equal(page.reads.length, 1)
    page.reads[0].reject(Error('private diagnostic'))
    await Promise.resolve()
    assert.equal(page.all(startup).length, 0)
    assert.equal(page.all('div').filter(v => v.props?.role === 'alert').length, 1)
    assert.equal(page.reads.length, 1)
    const retry = page.button(label).onClick
    const done = retry()
    retry()
    assert.equal(page.reads.length, 2)
    assert.equal(page.all(startup).length, 1)
    const status: EmployeeView['status'] = {
      ...snapshot(3).status, phase: 'revoked', device: null, group: null, employee: null, pinSet: false
    }
    page.watch(snapshot(3, { status, models: [], catalog: undefined, folder: false }))
    page.reads[1].resolve(snapshot(2, { selected: haiku }))
    await done
    retry()
    assert.equal(page.all(device)[0].props?.status.phase, 'revoked')
    assert.equal(page.all('select').length, 0)
    assert.equal(page.all(startup).length, 0)
    assert.equal(page.reads.length, 2)
    assert.deepEqual(page.actions, [])
  })
}

test('an unresolved history has its own recovery message without exposing a locator or changing device state', t => {
  const page = mount()
  t.after(page.close)
  const alerts = () => page.all('div').filter(v => v.props?.role === 'alert').map(v => String(v.children))
  page.watch(snapshot(1))
  assert.deepEqual(alerts(), [])
  page.watch(snapshot(2, { problem: 'history', busy: 'workspace' }))
  assert.equal(page.all(startup).length, 0)
  assert.equal(alerts().length, 1)
  assert.match(alerts()[0], /couldn’t verify.*original files.*original system account.*administrator.*sign in again/i)
  assert.doesNotMatch(alerts()[0], /unpaired|reinstall|removed|restored|[a-f0-9]{64}/i)
  page.uiLanguage.value = 'zh'
  assert.match(alerts()[0], /暂时无法确认.*原文件已保留.*原系统账户.*管理员确认配对.*登录/)
  assert.doesNotMatch(alerts()[0], /解绑|重装|已恢复|删除|[a-f0-9]{64}/)
  page.watch(snapshot(3))
  assert.deepEqual(alerts(), [])
  assert.deepEqual(page.actions, [])
})

test('successful retry follows real startup and workspace progress without replacing errors or controls', async t => {
  const page = mount()
  t.after(page.close)
  page.reads[0].reject(Error('read failed'))
  await Promise.resolve()
  const done = page.button('Retry').onClick()
  const status: EmployeeView['status'] = {
    ...snapshot(1).status, phase: 'starting', employee: null, device: null, group: null, pinSet: false
  }
  page.reads[1].resolve(snapshot(1, { status, catalog: undefined, models: [], folder: false }))
  await done
  assert.equal(page.all(startup)[0].props?.label, 'Checking access…')
  assert.equal(page.all(device).length, 0)
  page.watch(snapshot(2, { busy: 'refreshQuota' }))
  assert.equal(page.all(startup).length, 0)
  page.watch(snapshot(3, { busy: 'workspace', selected: haiku }))
  assert.equal(page.all(startup)[0].props?.label, 'Opening workspace')
  assert.ok(!page.all('div').some(v => v.props?.role === 'status'))
  assert.equal(page.all(device).length, 0)
  assert.equal(page.all('h2').length, 0)
  page.button('Lock')
  page.watch(snapshot(4, { busy: 'workspace', problem: 'workspace' }))
  assert.equal(page.all(startup).length, 0)
  assert.ok(page.all('div').some(v => v.props?.role === 'alert'))
  assert.deepEqual(page.actions, [])
})

test('maker groups retain model identity, order, disclosed prices and only sync on explicit action', async t => {
  const page = mount()
  t.after(page.close)
  page.watch(snapshot(4))
  page.reads[0].reject(Error('late failure'))
  await Promise.resolve()
  assert.ok(!page.all('div').some(v => v.props?.role === 'alert'))
  assert.deepEqual(page.all('h2').map(v => v.children), ['Assigned group'])
  assert.deepEqual(page.all('optgroup').map(v => v.props?.label), ['Anthropic', 'DeepSeek', 'OpenAI'])
  assert.deepEqual(page.all('option').map(v => v.props?.value), ['', haiku, sonnet, flash, astra])
  assert.deepEqual(page.all('option').slice(1).map(v => v.children),
    ['Claude Haiku 5.5', 'Claude Sonnet 5.5', 'DeepSeek V4.1 Flash', 'GPT-6.3 Astra'])
  assert.equal(page.select()['aria-describedby'], 'managed-group')
  assert.equal(page.select()['aria-label'], 'Chat model')
  assert.equal(page.button('Open workspace').disabled, true)
  const choose = page.select()['onUpdate:modelValue']
  choose(sonnet)
  assert.equal(page.select().title, 'Claude Sonnet 5.5')
  assert.ok(page.all('span').some(v => v.children === 'Unit price unavailable'))
  page.uiLanguage.value = 'zh'
  assert.equal(page.all('optgroup')[1].props?.label, 'DeepSeek')
  assert.equal(page.select()['aria-label'], '对话模型')
  assert.ok(page.all('span').some(v => v.children === '单价暂不可用'))
  choose(haiku)
  assert.equal(page.all('span').filter(v => v.children === 'Published unit price').length, 1)
  assert.ok(!page.all('span').some(v => v.children === 'Second price' || v.children === 'Private'))
  assert.equal(page.select().onKeydown, undefined)
  assert.equal(page.select().onPointerdown, undefined)
  assert.deepEqual(page.actions, [])
  const sync = page.button('同步').onClick
  const first = sync()
  sync()
  choose(sonnet)
  page.watch(snapshot(5, { selected: haiku }))
  await first
  assert.equal(page.select().title, 'Claude Sonnet 5.5')
  assert.deepEqual(page.actions, [[7, 'catalog']])
  choose(haiku)
  await page.button('打开工作区').onClick()
  assert.deepEqual(page.actions.at(-1), [7, 'workspace', haiku])
  page.watch(snapshot(6, { busy: 'workspace' }))
  assert.equal(page.all(startup).length, 1)
  assert.equal(page.all(startup)[0].props?.label, '正在打开工作区')
  assert.equal(page.all(startup)[0].props?.role, 'status')
  assert.equal(page.all('select').length, 0)
  assert.equal(page.all('h2').length, 0)
  assert.equal(page.all(device).length, 0)
  page.button('锁定')
  page.watch(snapshot(7, { problem: 'workspace' }))
  assert.equal(page.all(startup).length, 0)
  assert.ok(page.all('div').some(v => v.props?.role === 'alert'))
  page.watch(snapshot(8, { workspace: true }))
  assert.equal(page.all('select').length, 0)
  assert.equal(page.all(startup).length, 0)
})

test('a fixed selection, expiry, removal and a different assignment never choose a replacement', async t => {
  const page = mount()
  t.after(page.close)
  page.reads[0].resolve(snapshot(1, { selected: haiku, routeActive: true }))
  await Promise.resolve()
  assert.equal(page.select().disabled, true)
  assert.equal(page.select().title, 'Claude Haiku 5.5')
  const open = page.button('Open workspace').onClick
  page.watch(snapshot(2, { models: [], catalog: undefined, problem: 'catalogue' }))
  assert.equal(page.all('optgroup').length, 0)
  assert.equal(page.select().disabled, true)
  assert.equal(page.select().title, undefined)
  await open()
  assert.deepEqual(page.actions, [])
  page.watch(snapshot(3, { models: [astra], selected: haiku }))
  assert.equal(page.select().disabled, false)
  assert.equal(page.button('Open workspace').disabled, true)
  page.select()['onUpdate:modelValue'](astra)
  assert.equal(page.button('Open workspace').disabled, false)
  page.watch(snapshot(4, { status: { ...snapshot(4).status, group: { id: 18, name: '' } } }))
  assert.equal(page.button('Open workspace').disabled, true)
  page.watch(snapshot(5, { models: [], catalog: { groupName: 'Empty', models: [] } }))
  assert.equal(page.button('Sync').disabled, false)
  assert.equal(page.all('option').length, 1)
  assert.ok(page.all('option')[0].props?.disabled !== undefined)
  assert.equal(page.button('Open workspace').disabled, true)
  assert.deepEqual(page.actions, [])
})

for (const lang of ['en', 'zh'] as const) {
  test(lang + ' an assigned chat-only row is visible but not a tool Host, without changing the allowance', async t => {
    const page = mount(lang)
    t.after(page.close)
    const only = 'claude-fable-5-2'
    const allowance: EmployeeView['allowance'] = {
      keyMode: 'dedicated', currency: 'USD', observedAtMs: 10, limit: 20, used: 4, remaining: 16,
      windows: [{ name: '7d', limit: 4, used: 4, remaining: 0 }]
    }
    const one = { id: only, vendor: 'OpenAI', label: 'Wrong', priceText: 'Hidden' }
    const catalog = { groupName: 'Assigned', models: [one, { id: astra, priceText: 'Private' }] }
    page.watch(snapshot(1, { models: [only], catalog, allowance }))
    assert.deepEqual(page.all('optgroup'), [])
    assert.deepEqual(page.all('bdi').map(n => n.children), ['Anthropic', 'Claude Fable 5.2'])
    assert.ok(page.all('span').some(n => String(n.children).includes('Hidden')))
    assert.ok(!page.all('span').some(n => String(n.children).includes('Private')))
    assert.ok(page.all('p').some(n => String(n.children).includes(lang === 'en' ? 'Chat only' : '仅对话')))
    assert.equal(page.all(device)[0].props?.allowance, allowance)
    const open = () => page.button(lang === 'en' ? 'Open workspace' : '打开工作区')
    assert.equal(open().disabled, true)
    page.watch(snapshot(2, { models: [only], catalog, selected: only, allowance }))
    assert.equal(open().disabled, true)
    await open().onClick()
    page.watch(snapshot(3, { models: [haiku], catalog: { groupName: 'Assigned', models: [
      first, { ...first, priceText: 'Second price' }
    ] } }))
    assert.equal(page.all('optgroup').length, 0)
    assert.equal(open().disabled, true)
    assert.deepEqual(page.actions, [])
  })
}
