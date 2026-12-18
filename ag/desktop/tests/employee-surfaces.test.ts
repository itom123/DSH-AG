import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import * as Vue from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'

// Mount the real extension factory against synthetic slots, hook cells and an
// isolated preload. No installed DSH sources, browser, account or Host.
const src = new URL('../src/', import.meta.url)
const source = (file: string) => readFileSync(new URL(file, src), 'utf8')
const native = await build({
  stdin: {
    contents: "import './identity.mjs'",
    resolveDir: fileURLToPath(new URL('native/', src))
  },
  bundle: true,
  packages: 'external',
  write: false,
  format: 'iife',
  jsxFactory: 'h',
  jsxFragment: 'React.Fragment'
})
const group = { groupId: 7, group: 'Shared', linked: true, generation: ['gpt-image-2'], validUntil: 2000 }
const price = '0.000000018 USD / request'
const rows = [
  { id: 'claude-haiku-5-5', label: 'Shared', priceText: price, efforts: ['low', 'high'] },
  { id: 'gpt-6-luna', label: 'Shared', priceText: '0 USD / request', efforts: ['low'] }
]
const profile = (sequence = 1) => ({
  employee: true,
  catalogSequence: sequence,
  groups: [group],
  catalogs: { 7: rows },
  imageShortcut: true
})
function elements(tree: any, type?: string): any[] {
  if (Array.isArray(tree)) return tree.flatMap(child => elements(child, type))
  if (!tree?.type) return []
  return [...(!type || tree.type === type ? [tree] : []), ...elements(tree.children, type)]
}
function text(tree: any): string {
  if (Array.isArray(tree)) return tree.map(text).join('')
  return typeof tree === 'string' ? tree : tree?.type ? text(tree.children) : ''
}

function fixture(employee = true) {
  let boot!: (p: unknown) => void
  let publish!: (p: unknown) => void
  let extension: any,
    timer: (() => void) | undefined,
    now = 1000
  let refresh: unknown = profile(5)
  const calls: string[] = []
  const slots = new Map<string, any>()
  const api = {
    workbenchMounted() {},
    ...(employee ? { employee: true } : {}),
    profile: () => new Promise(resolve => (boot = p => resolve({ result: p }))),
    onProfile(fn: typeof publish) {
      publish = fn
      return () => calls.push('unsubscribe')
    },
    async rememberModel(arg: { model: string; effort?: string }) {
      calls.push('remember:' + arg.model + '/' + arg.effort)
      return { result: profile(2) }
    },
    async refreshModels(...args: unknown[]) {
      calls.push('refresh:' + args.length)
      return { result: refresh }
    },
    async session() {
      return { result: { templates: [{ name: 'Personal' }] } }
    },
    onRun: () => () => {},
    save: async () => {
      calls.push('save')
      return {}
    }
  }
  const window = {
    __AG_PRODUCT__: api,
    __ModuleLoader__: { load: (entry: unknown) => (extension = entry) },
    addEventListener() {},
    removeEventListener() {}
  }
  const sandbox = {
    window,
    Set, // Vue checks prop constructors across the two synthetic VM contexts.
    document: {
      documentElement: {},
      querySelector: () => (slots.has('ag-context') ? {} : null),
      defaultView: { getComputedStyle: () => ({ getPropertyValue: () => '#111' }) }
    },
    Date: class extends Date {
      static now() {
        return now
      }
    },
    setTimeout: (fn: () => void) => (timer = fn),
    clearTimeout: () => (timer = undefined),
    require(name: string) {
      assert.equal(name, 'chart.js')
      return { Chart: { register() {} } }
    }
  }
  runInNewContext(native.outputFiles[0].text, sandbox)
  let cursor = 0
  let state: any[] = []
  const h = (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children })
  const React = {
    Fragment: 'fragment',
    createElement: h,
    useCallback: (fn: unknown) => fn,
    useSyncExternalStore: (_: unknown, get: () => unknown) => get(),
    useEffect() {},
    useLayoutEffect: (fn: () => void) => fn(),
    useRef: (current: any) => (state[cursor++] ??= { current }),
    useState(initial: any) {
      const i = cursor++
      const values = state
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], (value: unknown) => (values[i] = value)]
    }
  }
  const draft = { phase: 'plain', draft: '/image --model=gpt-image-2 clouds', draftRev: 9 }
  const actx = { bail: () => calls.push('edit') }
  const input = {
    state: { getSnapshot: () => draft },
    notify: () => calls.push('notice'),
    focus() {}
  }
  const directory = {
    current: { provider: 'ag-7', model: 'claude-haiku-5-5' },
    routable: true,
    status: 'ready'
  }
  const models = {
    store: { getSnapshot: () => directory, subscribe: () => () => {} },
    select: async (route: any) => {
      calls.push([route.provider, route.model, route.reasoningEffort].join('/'))
      directory.current = route
      return { ok: true }
    }
  }
  const disposers: any[] = []
  const scope = {
    slots: {
      inject: (_: string, fn: () => void) => fn(),
      register: (option: any, component: any) => slots.set(option.id ?? option.name, component)
    },
    effect() {},
    get: () => ({}),
    uiSession: {},
    sessions: { binding: () => undefined, scope: () => actx },
    conversation: {
      input: { for: () => input },
      blocks: {
        storeFor: () => ({ getSnapshot: () => undefined, subscribe: () => () => {} }),
        set: (_: string, block: any) => calls.push(block.reason)
      }
    }
  }
  extension
    .factory((name: string) => (name === 'react' ? React : { Tooltip: 'tooltip' }))
    .apply({
      ...scope,
      on: () => () => {},
      provide() {},
      effect: (fn: () => void) => disposers.push(fn()),
      inject: (names: string[], fn: (s: unknown) => void) => {
        if (names.includes('conversation')) fn(scope)
      }
    })
  function render(slot: string) {
    state = []
    const draw = () => {
      cursor = 0
      return slots.get(slot)({ agSession: 'test', models })
    }
    return draw
  }
  return {
    slots,
    calls,
    directory,
    render,
    publish,
    boot,
    expire() {
      now = 2000
      assert.ok(timer)
      timer()
    },
    refreshWith(p: unknown) {
      refresh = p
    },
    dispose: () => disposers.forEach(stop => stop())
  }
}

test('the preload edition gates personal registrations before any profile read completes', () => {
  const personal = fixture(false)
  const staff = fixture()
  for (const slot of [
    'settings.launcher',
    'ag-account',
    'ag-director',
    'models',
    'ag-tools',
    'ag-instructions',
    'ag-threads',
    'ag-branch'
  ]) {
    assert.ok(personal.slots.has(slot), slot)
    assert.ok(!staff.slots.has(slot), slot)
  }
  for (const slot of [
    'ag-studio',
    'conversation.composer',
    'ag-steps',
    'ag-cancel',
    'ag-recovery',
    'ag-context',
    'ag-held-input',
    'ag-picture-options',
    '@getag/dsh-ag-ui/visual-chart'
  ])
    assert.ok(staff.slots.has(slot), slot)
  personal.dispose()
  staff.dispose()
})

test('a late read or old publication cannot replace the assignment, restore a rate or select a fallback', async () => {
  const f = fixture()
  const studio = f.render('ag-studio')
  f.publish(profile(3))
  f.boot({ employee: false })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(elements(studio(), 'button').length, 1)
  assert.equal(elements(studio(), 'button')[0].props.disabled, false)
  f.directory.current.provider = 'ag-8'
  assert.equal(elements(studio(), 'button')[0].props.disabled, true)
  assert.match(f.calls.at(-1)!, /无权/)
  f.directory.current.provider = 'ag-7'
  f.publish({ ...profile(4), catalogs: { 7: [rows[1]] } })
  f.publish(profile(3))
  assert.match(text(f.render('ag-context')()), /原模型已不在/)
  assert.equal(f.directory.current.model, 'claude-haiku-5-5')
  f.publish({ ...profile(5), groups: [group, { ...group, groupId: 8 }] })
  assert.match(text(f.render('ag-context')()), /无权/)
  f.publish({ ...profile(6), groups: [{ ...group, groupId: 8 }], catalogs: { 8: rows } })
  assert.match(text(f.render('ag-context')()), /无权/)
  assert.equal(f.calls.length, 1)
  f.dispose()
})

test('context uses exact IDs and rates, with only native per-session effort editable', async () => {
  const f = fixture()
  f.publish(profile())
  const draw = f.render('ag-context')
  elements(draw(), 'button')[0].props.onClick()
  const form = () => {
    const child = elements(draw()).find(node => node.props.model?.id === 'claude-haiku-5-5')
    return child.type(child.props)
  }
  const tree = form()
  assert.ok(text(tree).includes(price))
  assert.doesNotMatch(text(tree), /子智能体|恢复默认|留空恢复默认/)
  assert.equal(elements(tree, 'input').length, 0)
  const [effort] = elements(tree, 'select')
  effort.props.onChange({ target: { value: 'high' } })
  const apply = elements(form(), 'form')[0].props.onSubmit
  f.publish({ ...profile(2), catalogs: { 7: [{ ...rows[0], priceText: '' }, rows[1]] } })
  assert.match(text(form()), /费率已更新.*暂无费率/)
  assert.ok(!text(form()).includes(price))
  await apply({ preventDefault() {} })
  assert.deepEqual(f.calls, [])
  elements(form(), 'select')[0].props.onChange({ target: { value: 'high' } })
  await elements(form(), 'form')[0].props.onSubmit({ preventDefault() {} })
  assert.deepEqual(f.calls, ['ag-7/claude-haiku-5-5/high', 'remember:claude-haiku-5-5/high'])
  f.dispose()
})

test('quote expiry keeps image choices, rejects old draft edits and syncs without parameters', async () => {
  const f = fixture()
  f.publish(profile())
  const draw = f.render('ag-picture-options')
  const picture = () => {
    const options = draw()
    return options.type(options.props)
  }
  const dock = picture()
  assert.equal(elements(dock, 'button').length, 0)
  assert.equal(elements(dock, 'select').length, 2)
  f.expire()
  assert.doesNotMatch(text(picture()), /已过期/)
  assert.equal(elements(picture(), 'select').length, 2)
  elements(dock, 'select')[0].props.onChange({ currentTarget: { value: 'gpt-image-2' } })
  f.refreshWith({ ...profile(2), groups: [{ ...group, validUntil: 3000, generation: undefined }] })
  await elements(f.render('ag-context')(), 'button')
    .find(b => b.props.className === 'ag-sync-models')
    .props.onClick()
  assert.match(text(picture()), /未授权/)
  assert.equal(elements(picture(), 'button').length, 0)
  assert.deepEqual(f.calls, ['notice', 'refresh:0'])
  f.dispose()
})

test('stale, paused, unlinked and ambiguous catalogues withhold choices and account actions', () => {
  const f = fixture()
  const draw = f.render('ag-context')
  f.publish({ ...profile(1), groups: [{ ...group, stale: true }] })
  assert.match(text(draw()), /分组授权已变化/)
  f.publish({ ...profile(2), groups: [{ ...group, paused: true }] })
  assert.match(text(draw()), /已暂停/)
  f.publish({ ...profile(3), groups: [{ ...group, linked: false }] })
  assert.match(text(draw()), /无权/)
  f.publish({ ...profile(4), catalogs: { 7: [rows[0], rows[0]] } })
  assert.match(text(draw()), /无法读取/)
  f.publish({ ...profile(5), employee: false })
  assert.match(text(draw()), /无权/)
  assert.equal(elements(draw(), 'button').length, 1)
  assert.equal(text(draw()).includes(price), false)
  assert.deepEqual(f.calls, [])
  f.dispose()
})

// Compile this SFC only, substituting its child components. The native
// island still supplies its actual props, change callbacks and disposers.
async function canvas() {
  const filename = 'CommandCanvas.vue'
  const { descriptor } = parse(source('ui/' + filename), { filename })
  const script = compileScript(descriptor, { id: 'employee', inlineTemplate: true })
  const out = await build({
    stdin: { contents: script.content, loader: 'ts', resolveDir: fileURLToPath(new URL('ui/', src)) },
    bundle: true,
    packages: 'external',
    external: ['*.vue'],
    write: false,
    format: 'cjs'
  })
  const module = { exports: {} as any }
  runInNewContext(out.outputFiles[0].text, {
    module,
    Set,
    innerWidth: 1100,
    crypto: { randomUUID: () => 'one' },
    require(name: string) {
      if (name === 'vue' || name === '@vue/runtime-dom') return Vue
      if (name === '@brand/agMark') return {}
      assert.ok(name.endsWith('.vue'), name)
      return () => Vue.h('div', name)
    }
  })
  return module.exports.default
}

test('open canvas receives expiry and prices without adopting a different group or a personal template', async () => {
  const f = fixture()
  f.publish(profile())
  const studio = f.render('ag-studio')
  await elements(studio(), 'button')[0].props.onClick()
  const { options } = elements(studio()).find(n => n.props.options).props
  const script = source('native/studio.mjs')
  let draw!: () => any
  const editor = runInNewContext(script.slice(script.indexOf('export function editor(') + 7) + '\neditor', {
    ...Vue,
    h: (component: any, props: any) => ({ component, props }),
    CommandCanvas: await canvas(),
    tr: (value: string) => value,
    mount: (_: unknown, _css: string, render: () => any) => {
      draw = render
      return () => {}
    }
  })
  const dispose = editor({}, '', options)
  const html = () => renderToString(Vue.h(draw().component, draw().props))
  const old = draw().props
  assert.equal(old.templates.length, 0)
  assert.equal(old.onCatalog, undefined)
  assert.equal(old.onStore, undefined)
  assert.equal(old.onRemoveTemplate, undefined)
  const first = await html()
  assert.ok(first.includes(price))
  assert.match(first, /GraphPermissions.vue/)
  assert.doesNotMatch(first, /我的布局|模型分组|交响协作|账户余额|Personal/)
  f.publish({ ...profile(2), catalogs: { 7: [{ ...rows[0], priceText: '0 USD / request' }] } })
  const updated = await html()
  assert.match(updated, /费率已更新/)
  assert.ok(!updated.includes(price))
  await old.onSave({ nodes: [{ wallet: 7, model: 'claude-haiku-5-5' }] }, true)
  await draw().props.onSave({ nodes: [{ wallet: 8, model: 'claude-haiku-5-5' }] }, true)
  assert.deepEqual(f.calls, [])
  f.expire()
  const stale = await html()
  assert.doesNotMatch(stale, /已过期/)
  assert.match(stale, /claude-haiku-5-5/)
  assert.doesNotMatch(stale, /USD/)
  f.refreshWith({ ...profile(4), groups: [{ ...group, validUntil: 3000 }] })
  await draw().props.onRefreshModels(8)
  assert.deepEqual(f.calls, ['refresh:0'])
  assert.ok((await html()).includes(price))
  dispose()
  f.dispose()
})
