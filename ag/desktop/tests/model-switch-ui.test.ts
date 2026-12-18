import test from 'node:test'
import assert from 'node:assert/strict'
import { applied, projected, suggested, watchSelection } from '../src/native/session-route.ts'

const old = { provider: 'ag-7', model: 'claude-haiku-5-5' }
const next = { provider: 'ag-7', model: 'claude-opus-5-5', reasoningEffort: 'high' }
type Choice = { provider: string; model: string; reasoningEffort?: string }
function fixture() {
  let block: { reason: string } | undefined
  const changes = new Set<() => void>()
  const state = {
    status: 'ready',
    current: old as Choice,
    pending: null as Choice | null,
    routable: true as boolean | null
  }
  const store = {
    subscribe(fn: () => void) {
      changes.add(fn)
      return () => changes.delete(fn)
    },
    getSnapshot: () => state
  }
  const seat = { getSnapshot: () => block, subscribe: () => () => {} }
  const stop = watchSelection(
    store,
    {
      storeFor: () => seat,
      set: (_, value) => {
        block = value
      }
    },
    'session',
    'syncing'
  )
  return {
    update(fields: Partial<typeof state>) {
      Object.assign(state, fields)
      for (const change of changes) change()
      return block?.reason
    },
    state,
    store,
    stop
  }
}

test('same-session switch blocks a retained model until acknowledgement AND the exact projected effort', () => {
  const f = fixture()
  assert.equal(f.update({ pending: next, status: 'selecting' }), 'syncing')
  assert.equal(f.update({ status: 'loading', routable: null }), 'syncing')
  assert.equal(f.update({ pending: null, status: 'ready', routable: true }), 'syncing')
  assert.equal(f.update({ current: { ...next, reasoningEffort: undefined } }), 'syncing')
  assert.equal(f.update({ current: next }), undefined)
  assert.ok(applied(f.state, next))
  assert.equal(applied(f.state, old), false)
  f.stop()
})

test('a superseding selection, a projection before acknowledgement and a stale reply cannot swap routes', () => {
  const f = fixture()
  const latest = { ...next, provider: 'ag-8' }
  f.update({ pending: next, status: 'selecting' })
  assert.equal(f.update({ pending: latest, current: next }), 'syncing')
  assert.equal(f.update({ current: latest }), 'syncing')
  assert.equal(f.update({ pending: null, status: 'ready' }), undefined)
  assert.equal(applied(f.state, next), false)
  assert.equal(f.update({ status: 'error' }), 'syncing')
  assert.equal(f.update({ status: 'ready' }), undefined)
  f.stop()
  assert.equal(f.update({ pending: next, status: 'selecting' }), undefined)
})

test('preference commits wait for the actual effort and stop observing superseded projections', async () => {
  const f = fixture()
  const models = { generation: 1, store: f.store }
  const before = projected(models, 1, next)
  f.update({ current: next, pending: next, status: 'selecting' })
  f.update({ current: next, pending: null, status: 'ready' })
  assert.equal(await before, true)
  const late = projected(models, 1, old)
  models.generation++
  f.update({ current: old })
  assert.equal(await late, false)
  const failed = projected(models, 2, next)
  f.update({ status: 'error' })
  assert.equal(await failed, false)
  f.stop()
})

test('memory is scoped to an authorised group, never a fallback or authority for a retired model', () => {
  const p = {
    groups: [{ groupId: 7, group: 'A', linked: true }],
    catalogs: { 7: [{ id: old.model }, { id: next.model }] },
    selected: 7,
    defaultGroup: 7,
    model: old.model,
    modelMemory: { 7: { selected: next.model } }
  }
  assert.equal(suggested(p, 7), next.model)
  assert.equal(suggested(p, 7, old.model), old.model)
  assert.equal(suggested({ ...p, catalogs: { 7: [{ id: old.model }] } }, 7), '')
  assert.equal(suggested({ ...p, catalogs: {} }, 7), '')
})
