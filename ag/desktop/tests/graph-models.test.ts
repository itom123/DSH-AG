import { attention, details, stepAudit } from '../src/graph-audit.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delegateOptions, diagramRoutes, modelAdapter, type ModelRoute } from '../src/graph-models.ts'
import { checkedGraph } from '../src/commands.ts'
const first = { provider: 'ag-1', model: 'gpt-6.3-astra' }
const second = { provider: 'ag-1', model: 'claude-haiku-5-5' }
const independent = { provider: 'ag-2', model: 'kimi-k3' }
function setup(enabled = false, allowedModels: ModelRoute[] = [], defaultModel?: ModelRoute) {
  let state = {
    status: 'ready',
    writable: true,
    revision: 8,
    value: { enabled, allowedModels, defaultModel }
  }
  const listeners = new Set<() => void>()
  const mark = () => {
    for (const fn of listeners) fn()
  }
  let calls = 0
  const host = modelAdapter({
    getSnapshot: () => state,
    subscribe(fn) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    async mutate(ops, revision) {
      calls++
      await Promise.resolve()
      assert.deepEqual(
        ops.map(op => [op.op, ...op.path]),
        [
          ['set', 'enabled'],
          ['set', 'allowedModels']
        ]
      )
      if (revision !== state.revision || !state.writable) return false
      state = {
        ...state,
        revision: revision + 1,
        value: {
          ...state.value,
          enabled: ops[0].value as boolean,
          allowedModels: ops[1].value as ModelRoute[]
        }
      }
      mark()
      return true
    }
  })
  return {
    host,
    read: () => state,
    count: () => calls,
    size: () => listeners.size,
    change(patch: Partial<typeof state>) {
      state = { ...state, revision: state.revision + 1, ...patch }
      mark()
    }
  }
}

test('a delegation request keeps correlated pairs only, never a saved approval or a binding action', () => {
  const groups = [1, 2, 3, 4, 5].map(groupId => ({
    groupId,
    group: 'Shared',
    linked: groupId !== 3,
    paused: groupId === 4,
    stale: groupId === 5,
    keyId: 41
  }))
  const rows = [first.model, second.model, 'kimi-k2.6', 'unknown'].map(id => ({ id, images: true }))
  const options = delegateOptions(groups, Object.fromEntries(groups.map(g => [g.groupId, rows])))
  assert.deepEqual(
    options.map(o => [o.wallet, o.model]),
    [
      [1, first.model],
      [1, second.model],
      [2, first.model],
      [2, second.model]
    ]
  )
  assert.ok(options.every(o => !('keyId' in o) && o.provider === 'ag-' + o.wallet))
  const request = [
    { wallet: 1, model: first.model },
    { wallet: 2, model: second.model }
  ]
  const checked = (delegateRoutes: typeof request) =>
    checkedGraph({ nodes: [], links: [], delegateRoutes }, groups)
  const saved = checked(request)
  assert.deepEqual(saved.delegateRoutes, request)
  assert.notEqual(saved.delegateRoutes![0], request[0])
  assert.equal(checked([]).delegateRoutes, undefined)
  for (const invalid of [
    [request[0], request[0]],
    [{ wallet: 6, model: first.model }],
    [{ wallet: 1, model: '*' }],
    [{ ...request[0], approved: true }],
    new Array(513).fill(request[0])
  ])
    assert.throws(() => checked(invalid))
})

test('a template can only suggest exact distinct routes from each connected group with two models', () => {
  const data = [
    [1, 'gpt-6.3-astra'],
    [1, 'claude-haiku-5-5'],
    [1, 'claude-haiku-5-5'],
    [1, 'retired'],
    [2, 'claude-haiku-5-5'],
    [3, 'gpt-6.3-astra'],
    [3, 'claude-haiku-5-5'],
    [4, 'gpt-6.3-astra'],
    [4, 'kimi-k3'],
    [6, 'gpt-6.3-astra'],
    [6, 'claude-haiku-5-5'],
    [7, 'claude-haiku-5-5'],
    [7, 'ki\0mi']
  ] as const
  const models = ['gpt-6.3-astra', 'claude-haiku-5-5', 'kimi-k3', 'ki\0mi'].map(id => ({ id, images: false }))
  const nodes = data.map(([wallet, model], i) => ({
    id: String(i),
    label: 'step',
    instruction: 'review',
    x: 0,
    y: 0,
    wallet,
    model
  }))
  const groups = [1, 2, 3, 4, 5, 7].map(groupId => ({
    groupId,
    group: 'group ' + groupId,
    linked: groupId !== 3
  }))
  const catalogs = { 1: models, 2: models, 3: models, 4: models, 6: models, 7: models }
  assert.deepEqual(diagramRoutes({ nodes, links: [] }, groups, catalogs), [
    { ...first, group: 'group 1' },
    { ...second, group: 'group 1' },
    { provider: 'ag-4', model: 'gpt-6.3-astra', group: 'group 4' },
    { provider: 'ag-4', model: 'kimi-k3', group: 'group 4' }
  ])
})
test('only the user action updates the official form, preserving its default, old routes and order', async () => {
  const t = setup(true, [independent, first], independent)
  const changes: boolean[] = []
  const stop = t.host.watch(() => changes.push(t.host.read().busy))
  const start = t.host.read()
  assert.ok(start.writable && !start.canUndo)
  assert.equal(t.count(), 0)
  const pending = t.host.apply(8, [first, second, second])
  assert.ok(t.host.read().busy)
  assert.equal(await t.host.apply(8, [first]), false)
  assert.equal(await pending, true)
  assert.equal(t.count(), 1)
  assert.deepEqual(t.read().value, {
    enabled: true,
    allowedModels: [independent, first, second],
    defaultModel: independent
  })
  assert.ok(t.host.read().canUndo)
  assert.equal(await t.host.apply(9), true)
  assert.deepEqual(t.read().value, start.value)
  assert.equal(await t.host.apply(10), false)
  assert.ok(changes[0] && !changes.at(-1))
  stop()
  t.host.dispose()
  assert.equal(t.size(), 0)
})
test('a fresh plugin can be enabled and fully restored without leaving the switch on', async () => {
  const t = setup()
  assert.equal(await t.host.apply(8, [first, second]), true)
  assert.equal(t.read().value.enabled, true)
  assert.equal(await t.host.apply(9), true)
  assert.deepEqual(t.read().value, { enabled: false, allowedModels: [], defaultModel: undefined })
})
test('a dormant route outside the selection or an invalid model cannot be activated silently', async () => {
  const t = setup(false, [independent])
  assert.equal(await t.host.apply(8, [first, second]), false)
  assert.equal(await t.host.apply(8, [independent, { ...second, provider: 'other' }]), false)
  assert.equal(await t.host.apply(8, [independent, { ...second, model: '\n' }]), false)
  assert.equal(await t.host.apply(8, []), false)
  assert.equal(t.count(), 0)
  assert.equal(await t.host.apply(8, [independent, first]), true)
  assert.equal(await t.host.apply(9), true)
  assert.deepEqual(t.read().value, { enabled: false, allowedModels: [independent], defaultModel: undefined })
})
test('concurrent, stale and read-only edits cannot overwrite a plugin change or undo it', async () => {
  const t = setup()
  const pending = t.host.apply(8, [first])
  t.change({})
  assert.equal(await pending, false)
  assert.equal(await t.host.apply(8, [first]), false)
  assert.equal(await t.host.apply(9, [first]), true)
  assert.equal(t.host.read().canUndo, true)
  t.change({ value: { enabled: true, allowedModels: [second], defaultModel: independent } })
  assert.equal(t.host.read().canUndo, false)
  assert.equal(await t.host.apply(11), false)
  t.change({ writable: false })
  assert.equal(await t.host.apply(12, [first]), false)
  assert.deepEqual(t.read().value.allowedModels, [second])
  assert.equal(t.count(), 2)
})
test('delegation receipts only contain permitted positive integer counters', () => {
  assert.equal(stepAudit({ failed: -1, restricted: '4', secret: 'ignored', declined: 1.4 }), undefined)
  assert.equal(attention(stepAudit({ completed: 1 })), false)
  assert.equal(attention(stepAudit({ completed: 1, declined: 1 })), true)
  const summary = stepAudit({
    routeDenied: 1,
    completed: 2,
    declined: 1,
    raw: 'ignored',
    messages: ['ignored']
  })
  assert.deepEqual(summary, { completed: 2, routeDenied: 1, declined: 1 })
  assert.deepEqual(details(summary), {
    agents: ['已完成委派 2'],
    issues: ['超出图纸模型范围 × 1', '已拒绝审批 × 1']
  })
})
