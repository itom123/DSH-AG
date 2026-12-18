import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { compile, h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { expectedApprovalArt } from './strike-a4-synthetic.ts'
import { approvalIcon, approvalMiter, approvalModes, approvalOrder, approvalWeight } from '../src/approval.ts'
import { offered, vendorSections } from '../src/model-policy.ts'
import { suggested } from '../src/native/session-route.ts'
import { usageLabel, usageStatus } from '../src/shared.ts'

const source = (name: string) => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')
const account = source('native/account.jsx')

// Evaluate only the display adapter. The fixture has no Session, engine or network.
function fragment(start: string, end: string) {
  const a = account.indexOf(start)
  const b = account.indexOf(end, a + 1)
  assert.ok(a >= 0 && b > a)
  return ts.transpileModule(account.slice(a, b).replaceAll('export ', ''), {
    fileName: 'account.jsx',
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' }
  }).outputText
}

test('VI-00018, VI-00108: sidebar scope, zero, missing, quota and privacy', () => {
  const { money, sidebarUsage } = runInNewContext(
    fragment('export const money', 'export function account(') + '\n({money,sidebarUsage})',
    { usageLabel, usageStatus }
  )
  const profile = {
    defaultGroup: 3,
    selected: 1,
    groups: [1, 2, 3].map(groupId => ({ groupId, linked: true, group: 'Group ' + groupId })),
    usage: {
      1: { kind: 'balance', remaining: 1, at: 10 },
      2: { kind: 'balance', remaining: 0, at: 11 },
      3: { kind: 'quota', remaining: 0.0012, windows: [], at: 9 },
      4: { kind: 'balance', remaining: 999, at: 12 }
    }
  }
  const rows = sidebarUsage(profile)
  assert.equal(rows.length, 2)
  assert.equal(rows[0].amount, '$0.00')
  assert.equal(rows[1].amount, '<$0.01')
  assert.match(rows[1].hint, /\$0\.0012/)
  assert.equal(money(undefined), '—')
  assert.equal(money(NaN), '—')
  assert.equal(sidebarUsage({ ...profile, hideSidebarUsage: true }).length, 0)
})

// Retain hook cells across profile publications and call the actual select
// handlers. A disabled option may retain a label, never a dispatchable ID.
function picker() {
  const cells: unknown[] = []
  let index = 0
  const calls: unknown[] = []
  const render = runInNewContext(
    'let latest;\n' +
      fragment('function Selector(', 'function DeviceSettings(') +
      '\nprofile => Selector({profile: latest = profile})',
    {
      h: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
      Icon: 'icon',
      tr: (key: string) => key,
      offered,
      vendorSections,
      Favourite: 'Favourite',
      suggested,
      React: { Fragment: 'fragment', useLayoutEffect: (effect: () => void) => effect() },
      useRef: (current: unknown) => (cells[index++] ??= { current }),
      useState(value: unknown) {
        const slot = index++
        if (!(slot in cells)) cells[slot] = typeof value === 'function' ? value() : value
        return [cells[slot], (next: unknown) => (cells[slot] = next)]
      },
      subscribe: () => () => {},
      read: (result: unknown) => result,
      api: { setDefault: (...args: unknown[]) => calls.push(args) }
    }
  )
  return (profile: unknown) => {
    index = 0
    const nodes: any[] = []
    const text: string[] = []
    function visit(node: any) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (typeof node === 'string') text.push(node)
      if (!node?.type) return
      nodes.push(node)
      visit(node.children)
    }
    visit(render(profile))
    return {
      model: nodes.filter(n => n.type === 'select')[1].props,
      save: nodes.filter(n => n.type === 'button')[1].props,
      text: text.join(' '),
      calls
    }
  }
}

const group = { groupId: 1, linked: true, group: 'Studio' }
const row = { id: 'alpha', label: 'Shared', priceText: 'USD 0.000000018 / image · 1024 × 1024' }
const second = { id: 'beta', label: 'Shared', priceText: 'USD 0 / request' }
const initial = {
  groups: [group],
  catalogs: { 1: [row, second] },
  defaultGroup: 1,
  preferred: { 1: 'alpha' }
}

test('VI-00110: identical labels keep distinct IDs and exact rate units, with no implicit dispatch', () => {
  const render = picker()
  const first = render(initial)
  assert.equal(first.model.value, row.id)
  assert.ok(first.text.includes('Shared · alpha') && first.text.includes('Shared · beta'))
  assert.ok(first.text.includes(row.priceText) && !first.text.includes(second.priceText))
  first.model.onChange({ target: { value: second.id } })
  const changed = render(initial)
  assert.ok(changed.text.includes(second.priceText) && !changed.text.includes(row.priceText))
  const unknown = render({ ...initial, catalogs: { 1: [{ id: second.id }] } })
  assert.match(unknown.text, /暂无单价/)
  assert.ok(!unknown.text.includes(second.priceText))
  assert.equal(first.calls.length, 0)
})

test('an expired quote cannot be reused, but the catalogue age alone never changes the selected model', () => {
  const render = picker()
  const before = render(initial)
  const expired = render({ ...initial, groups: [{ ...group, validUntil: 1 }] })
  assert.equal(expired.model.value, before.model.value)
  assert.ok(!expired.text.includes('USD'))
  assert.equal(expired.calls.length, 0)
})

test('paused, stale and removed routes clear the price and cannot adopt another model', async () => {
  for (const changed of [
    { groups: [{ ...group, stale: true }] },
    { groups: [{ ...group, paused: true }] },
    { catalogs: { 1: [second] } },
    { groups: [] }
  ]) {
    const render = picker()
    const before = render(initial)
    const unavailable = render({ ...initial, ...changed })
    assert.equal(unavailable.model.value, '')
    assert.ok(unavailable.save.disabled && !unavailable.text.includes('USD'))
    await before.save.onClick()
    await unavailable.save.onClick()
    const restored = render(initial)
    assert.equal(restored.model.value, '')
    assert.equal(before.calls.length, 0)
  }
  const removed = picker()({ ...initial, catalogs: { 1: [second] } })
  assert.ok(removed.save.disabled)
  const expired = picker()({ ...initial, groups: [{ ...group, stale: true }], catalogs: {} })
  assert.equal(expired.model.title, row.id)
  assert.equal(expired.model.value, '')
  assert.ok(expired.model.disabled && expired.save.disabled && !expired.text.includes('USD'))
})

test('preview disclosure stays in its session and the DSH pending request owns both decisions', async () => {
  const { approvalText } = await import(new URL('../src/native/review.mjs', import.meta.url).href)
  const code = source('native/approval.jsx').split('export function installApproval')[1]
  const { outputText } = ts.transpileModule('function installApproval' + code, {
    fileName: 'approval.jsx',
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'h' }
  })
  const install = runInNewContext(outputText + '\ninstallApproval', {
    approvalText,
    tr: (key: string) => key,
    onLanguageChange: null,
    language: null
  })
  let card: any, decision: any, toggle: any
  const cells: unknown[] = []
  let index = 0
  const React = {
    createElement(type: string, props: any) {
      if (type === 'button') toggle = props
    },
    useEffect() {},
    useSyncExternalStore() {},
    useMemo: (fn: () => unknown) => fn(),
    useState(value: unknown) {
      const slot = index++
      if (!(slot in cells)) cells[slot] = value
      return [cells[slot], (next: unknown) => (cells[slot] = next)]
    }
  }
  const slots = {
    inject: (_name: string, register: () => void) => register(),
    register: (_spec: unknown, component: unknown) => (card = component)
  }
  install({ React, scope: { slots }, useRun: () => null })
  const raw = JSON.stringify({ file_path: 'note.txt', content: 'First line\nSecond line' })
  const answers: string[] = []
  const pending = {
    sessionId: 'one',
    key: 'same',
    callId: 'first',
    toolName: 'write',
    reason: raw,
    answerable: false,
    answer: (value: string) => answers.push(value)
  }
  const draw = (matched: typeof pending) => {
    index = 0
    card({
      matched,
      renderFactorySlot(name: string, request: unknown) {
        assert.equal(name, 'conversation.approval.card')
        decision = request
      }
    })
  }
  draw(pending)
  assert.equal(decision.canAnswer(), false)
  assert.equal(decision.callId, 'first')
  assert.notEqual(decision.description, raw)
  toggle.onClick()
  draw(pending)
  assert.equal(decision.description, raw)
  assert.equal(toggle['aria-pressed'], true)
  assert.deepEqual(answers, [])
  pending.answerable = true
  assert.equal(decision.canAnswer(), true)
  decision.onReject()
  draw({ ...pending, sessionId: 'two', callId: 'second' })
  assert.equal(decision.callId, 'second')
  assert.notEqual(decision.description, raw)
  assert.equal(toggle['aria-pressed'], false)
  decision.onAllow()
  assert.deepEqual(answers, ['rejected', 'allowed-once'])
})

test('VI-00541–545: the native factory and Vue approval template use the same full Strike artwork', async () => {
  const { approvalUI } = await import(new URL('../scripts/approval-ui.mjs', import.meta.url).href)
  const { preset } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  // Project the factory injection alone. Upstream patch counts stay covered by parity.
  const factory = approvalUI('factory:require=>{return agModeGlyph}', (s: string, a: string, b: string) =>
    s.replace(a, () => b)
  )
  const jsx = (type: string, props: object) => ({ type, props })
  const glyph = runInNewContext('({' + factory + '}).factory()', { react_jsx_runtime: { jsx, jsxs: jsx } })
  const template = source('ui/ApprovalIcon.vue').split('<template>')[1].split('</template>')[0]
  const render = compile(template)
  const expected = expectedApprovalArt()
  assert.equal(glyph('unrecognised'), undefined)
  assert.equal(approvalOrder.length, 5)
  assert.deepEqual(approvalOrder, [...expected.keys()])
  for (const mode of approvalOrder) {
    const art = expected.get(mode)
    assert.ok(art)
    assert.equal(approvalModes[mode].zh, art.zh)
    assert.equal(approvalModes[mode].en, art.en)
    const native = glyph(preset[mode]).props
    const paths = [native.children].flat()
    assert.equal(native['data-ag-approval'], mode)
    assert.equal(native['data-ag-vi'], art.id)
    assert.equal(native.viewBox, '0 0 16 16')
    assert.equal(native.strokeWidth, 1.8)
    assert.equal(native.strokeMiterlimit, 2.5)
    assert.equal(paths[0].props.d, art.d)
    assert.equal(paths.length, art.f ? 2 : 1)
    if (art.f) {
      assert.equal(paths[1].props.d, art.f)
      assert.equal(paths[1].props.fill, 'currentColor')
      assert.equal(paths[1].props.stroke, 'none')
    }
    const setup = () => ({ approvalIcon, approvalModes, approvalWeight, approvalMiter, mode })
    const svg = await renderToString(h({ setup, render }))
    assert.ok(svg.includes('data-ag-vi="' + art.id + '"'))
    assert.ok(svg.includes('data-ag-approval="' + mode + '"'))
    assert.ok(svg.includes('<path d="' + art.d + '"'))
    assert.equal((svg.match(/<path /g) ?? []).length, paths.length)
    if (art.f) assert.ok(svg.includes('<path d="' + art.f + '" fill="currentColor" stroke="none"'))
  }
})
