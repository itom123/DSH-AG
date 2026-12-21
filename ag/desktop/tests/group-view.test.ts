import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test, { afterEach, beforeEach, describe } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { language, setLanguage, tr } from '../src/i18n.ts'
import { offered, vendorSections } from '../src/model-policy.ts'
import { modelOptions } from '../src/model-options.ts'
import { suggested } from '../src/native/session-route.ts'
import { issues } from '../src/shared.ts'

function section(source: string, start: string, end: string) {
  const i = source.indexOf(start)
  const j = source.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, start)
  return source.slice(i, j)
}

const path = '../scripts/ui-copy.mjs'
const { chatClient } = await import(path)
const stock = readFileSync(
  process.env.AG_USAGE_CHAT ??
    new URL('../node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js', import.meta.url),
  'utf8'
)
assert.equal(
  createHash('sha256').update(stock).digest('hex'),
  'e5d7810390247698b94119560f46708b095d2c3901925c7118b583634f322e7a'
)

// Use the staged dictionaries as well as the actual turn projection and renderer.
function chat(source: string, employee = false) {
  return runInNewContext(
    [
      section(source, 'const zh={', 'const ja={'),
      section(source, 'function displayFailure(', 'function isTokenDelta('),
      section(source, 'function endFailure(', 'function fallbackState$1('),
      section(source, 'function failureMessage(', 'function retryIcon('),
      '({zh,en,failureFrom,failureMessage})'
    ].join('\n'),
    employee ? { __AG_PRODUCT__: { employee: true } } : {},
    { timeout: 1000 }
  )
}
const upstream = chat(stock)
const translated = chatClient(stock)
const staged = chat(translated)
const managed = chat(translated, true)

const seven = { groupId: 7, group: 'Seven', linked: true }
const nine = { groupId: 9, group: 'Nine', linked: true }
const first = { groupId: 12, group: 'First', linked: false }
const original = {
  defaultGroup: 7,
  selected: 7,
  groups: [seven, nine, first],
  catalogs: { 7: [{ id: 'deepseek-v4-pro' }], 9: [{ id: 'kimi-k3' }, { id: 'deepseek-v4-pro' }] }
}
const narrowed = { ...original, groups: [seven], catalogs: { 7: original.catalogs[7] } }

// Keep one Selector's hooks through profile publications. Record the very
// first render, before effects or any follow-up render could mask stale props.
const source = readFileSync(new URL('../src/native/account.jsx', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(section(source, 'function Selector(', 'function DeviceSettings('), {
  fileName: 'Selector.jsx',
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' }
})
function selector(session?: { group: number; model: string }) {
  const calls: unknown[][] = []
  const state: unknown[] = []
  const subscribers = new Set<() => void>()
  let index = 0
  const api = {
    connect: async (group: number): Promise<unknown> => {
      calls.push(['load', group])
      return original
    },
    setDefault: async (group: number, model: string): Promise<unknown> => {
      calls.push(['default', group, model])
      return { ...original, defaultGroup: group }
    }
  }
  const scope = {
    api,
    subscribe(fn: () => void) {
      subscribers.add(fn)
      return () => subscribers.delete(fn)
    },
    useRef(current: unknown) {
      return (state[index++] ??= { current })
    },
    React: {
      useLayoutEffect(fn: () => void, [choice]: unknown[]) {
        const slot = index++
        if (state[slot] !== choice) fn()
        state[slot] = choice
      }
    },
    tr,
    language,
    modelOptions,
    suggested,
    offered,
    vendorSections,
    Favourite: 'Favourite',
    Icon: 'icon',
    read: (reply: unknown) => reply,
    h: (type: string, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    useState(value: unknown) {
      const slot = index++
      if (!(slot in state)) state[slot] = typeof value === 'function' ? value() : value
      return [
        state[slot],
        (next: unknown) => {
          state[slot] = typeof next === 'function' ? next(state[slot]) : next
        }
      ]
    }
  }
  const view = runInNewContext(
    'let latest; const publish = p => {latest = p};' +
      outputText +
      '\n({publish, render: props => Selector({...props, profile: latest})})',
    scope,
    { timeout: 1000 }
  )
  view.publish(original)
  function render() {
    index = 0
    const fields: any[] = [],
      buttons: any[] = [],
      text: string[] = [],
      usage: number[] = []
    function visit(node: any) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (typeof node === 'string') text.push(node)
      if (node?.type === 'select') fields.push(node.props)
      if (node?.type === 'button') buttons.push(node.props)
      if (node?.children) visit(node.children)
    }
    visit(
      view.render({
        session,
        onSelect: session && ((group: number, model: string) => calls.push(['apply', group, model])),
        onClose: () => calls.push(['close']),
        children: (group: number) => usage.push(group)
      })
    )
    const [group, model] = fields
    const [load, save] = buttons
    return { group, model, load, save, usage, text: text.join(' '), values: [group.value, model.value] }
  }
  function publish(profile: unknown) {
    view.publish(profile)
    for (const update of subscribers) update()
  }
  return { render, publish, calls }
}
const change = (field: { onChange(event: unknown): void }, value: string) =>
  field.onChange({ target: { value } })

for (const lang of ['en', 'zh'] as const)
  describe(lang, () => {
    const previous = language()
    beforeEach(() => setLanguage(lang))
    afterEach(() => setLanguage(previous))
    test('employee AUTH keeps the redacted projection and names only available actions', () => {
      const translate = (key: string) => managed[lang][key]
      const label = translate('message.failure.auth')
      assert.equal(
        label,
        lang === 'en'
          ? 'Model access denied. Refresh the model list or check Device and quota.'
          : '模型请求被拒绝。请刷新模型目录，或查看「设备与额度」。'
      )
      assert.doesNotMatch(label, /AG_> Account|Devices and keys|AG_> 账户|设备与密钥|API key|API 密钥/)
      for (const message of [issues.keyPaused, issues.expired, issues.noGroup, 'private diagnostic']) {
        const error = { code: 'AUTH', message }
        const event = { type: 'turn/end', seq: 3, time: 5, data: { reason: { kind: 'error', error } } }
        const projected = managed.failureFrom({ event })
        assert.deepEqual({ ...projected }, { seq: 3, time: 5, code: 'AUTH', message: '' })
        assert.equal(managed.failureMessage(projected.message, projected.code, translate), label)
        assert.equal(managed.failureMessage(message, 'AUTH', translate), label)
      }
    })
    test('AUTH stays redacted for a pause, expiry, denial and arbitrary diagnostics', () => {
      const translate = (key: string) => staged[lang][key]
      const label = translate('message.failure.auth')
      assert.ok(label.includes(tr('AG_> 账户')) && label.includes(tr('设备与密钥')))
      assert.match(label, lang === 'en' ? /If the group is paused/ : /如果分组已暂停/)
      assert.doesNotMatch(label, /API key|API 密钥|DeepSeek|diagnostic/i)
      for (const message of [issues.keyPaused, issues.expired, issues.noGroup, 'diagnostic']) {
        const error = { code: 'AUTH', message }
        const event = { type: 'turn/end', seq: 3, time: 5, data: { reason: { kind: 'error', error } } }
        const projected = staged.failureFrom({ event })
        assert.deepEqual({ ...projected }, { seq: 3, time: 5, code: 'AUTH', message: '' })
        assert.equal(staged.failureMessage(projected.message, projected.code, translate), label)
        assert.equal(staged.failureMessage(message, 'AUTH', translate), label)
      }
      for (const code of [
        'QUOTA',
        'ACCOUNT_QUOTA',
        'ACCOUNT_SIGNED_OUT',
        'ACCOUNT_SIGN_IN_REQUIRED',
        'INTERRUPTED',
        'SERVER'
      ]) {
        assert.equal(
          staged.failureMessage('fallback', code, translate),
          upstream.failureMessage('fallback', code, (key: string) => upstream[lang][key])
        )
      }
    })

    test('loss of a mounted selection clears both fields and requires explicit reselection', async () => {
      const s = selector()
      assert.deepEqual(s.render().values, [7, 'deepseek-v4-pro'])
      change(s.render().group, '9')
      const old = s.render()
      assert.deepEqual(old.values, [9, 'kimi-k3'])
      s.publish(narrowed)
      const lost = s.render()
      assert.deepEqual(lost.values, ['', ''])
      assert.deepEqual(lost.usage, [])
      assert.ok(lost.text.includes(tr('分组已失效，请重新选择。')))
      assert.doesNotMatch(lost.text, /Authorised\.|已获授权|Nine|kimi-k3/)
      assert.ok(lost.model.disabled && lost.load.disabled && lost.save.disabled && !lost.group.disabled)
      for (const item of [old, lost]) {
        await item.load.onClick()
        await item.save.onClick()
      }
      assert.deepEqual(s.calls, [])
      s.publish(original)
      assert.deepEqual(s.render().values, ['', ''])
      change(s.render().group, '7')
      await s.render().save.onClick()
      assert.deepEqual(s.calls, [['default', 7, 'deepseek-v4-pro']])
      s.publish({ ...narrowed, groups: [] })
      const none = s.render()
      assert.ok(none.group.disabled && none.load.disabled && none.save.disabled)
      assert.ok(none.text.includes(tr('没有已授权的分组。')))
    })

    test('authorised first use loads only on request and keeps the published catalogue', async () => {
      const s = selector()
      change(s.render().group, '12')
      const empty = s.render()
      assert.ok(empty.text.includes(tr('已获授权。首次载入这个分组将为本设备开通访问。')))
      assert.ok(empty.model.disabled && empty.save.disabled && !empty.load.disabled)
      assert.deepEqual(s.calls, [])
      const loading = empty.load.onClick()
      s.publish({
        ...original,
        groups: [seven, nine, { ...first, linked: true }],
        catalogs: { ...original.catalogs, 12: [{ id: 'deepseek-flash' }, { id: 'deepseek-flash' }] }
      })
      await loading
      const loaded = s.render()
      assert.deepEqual(loaded.values, [12, 'deepseek-flash'])
      assert.ok(!loaded.save.disabled)
      assert.doesNotMatch(loaded.text, /deepseek-flash|Authorised\.|已获授权/)
      assert.deepEqual(s.calls, [['load', 12]])
    })

    test('late replies cannot revive a grant or apply a conversation choice', async () => {
      for (const action of ['load', 'save'] as const) {
        const s = selector()
        change(s.render().group, '9')
        const pending = s.render()[action].onClick()
        s.publish(narrowed)
        assert.deepEqual(s.render().values, ['', ''])
        await pending
        assert.doesNotMatch(s.render().text, /Nine|kimi-k3/)
        assert.deepEqual(s.calls, [action === 'load' ? ['load', 9] : ['default', 9, 'kimi-k3']])
      }
      const s = selector({ group: 9, model: 'deepseek-v4-pro' })
      const old = s.render()
      assert.deepEqual(old.values, [9, 'deepseek-v4-pro'])
      s.publish({ ...original, catalogs: { 9: [{ id: 'kimi-k3' }] } })
      const retired = s.render()
      assert.deepEqual(retired.values, [9, ''])
      assert.ok(!retired.model.disabled && retired.save.disabled)
      await retired.save.onClick()
      change(retired.model, 'kimi-k3')
      assert.deepEqual(s.render().values, [9, 'kimi-k3'])
      s.publish({ ...narrowed, catalogs: original.catalogs })
      assert.deepEqual(s.render().values, ['', ''])
      await old.save.onClick()
      assert.deepEqual(s.calls, [])
      change(s.render().group, '7')
      assert.deepEqual(s.calls, [])
      await s.render().save.onClick()
      assert.deepEqual(s.calls, [['apply', 7, 'deepseek-v4-pro'], ['close']])
    })
  })
