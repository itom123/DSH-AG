import test from 'node:test'
import assert from 'node:assert/strict'
import { blankDefault, holdComposer, sessionRoute, suggested } from '../src/native/session-route.ts'

const current = { provider: 'ag-3', model: 'old-gpt' }
const profile = {
  groups: [{ groupId: 12, group: '授权分组', linked: true }],
  catalogs: { 12: [{ id: 'deepseek-flash' }, { id: 'claude-haiku-5-5' }] },
  selected: 12,
  defaultGroup: 12,
  model: 'claude-haiku-5-5'
}
const directory = { current, routable: false, status: 'ready', pending: null }
const input = { phase: 'plain', draft: '', attachmentIds: [], occurrences: [], queue: [] }
const session = { blank: true }
const target = sessionRoute(profile, current)
test('destination compaction leaves history, response and safety room across all native agents', async () => {
  const { compaction, modelLimits } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  const first = compaction()
  assert.equal(first.id, 'compaction-basic')
  assert.notEqual(first.config, compaction().config)
  const { thresholdRatio, headroomTokens, maxTokens: summaryTokens } = first.config
  assert.ok(summaryTokens > 0)
  assert.equal(headroomTokens, 0)
  assert.equal(thresholdRatio, 0.7)
  assert.deepEqual(modelLimits({}), { contextWindow: 32768, maxTokens: 8192 })
  for (const context of [8192, 16384, 32768, 65536, 128000, 200000, 1000000]) {
    for (const cap of [4096, 8192]) {
      const { contextWindow, maxTokens } = modelLimits({ context }, cap)
      assert.equal(contextWindow, context)
      assert.equal(maxTokens, Math.min(cap, context / 4))
      // DSH computes this budget even for a switch with very little history.
      const messages = contextWindow - maxTokens
      const threshold = Math.floor(Math.min(contextWindow * thresholdRatio, messages - headroomTokens))
      const retain = Math.floor(messages * 0.16)
      assert.ok(threshold > retain && retain > 0)
      assert.ok(threshold + maxTokens <= contextWindow * 0.95)
      assert.ok(summaryTokens <= contextWindow / 2)
    }
  }
})

test('do not use an old provider that now needs a separate first-use consent', () => {
  const unlinked = { ...profile, groups: [{ ...profile.groups[0], linked: false }], catalogs: {} }
  const next = { provider: 'ag-12', model: 'claude-haiku-5-5' }
  const route = sessionRoute(unlinked, next)
  assert.equal(route?.issue, 'connect')
  assert.equal(
    blankDefault(unlinked, route, { ...directory, current: next }, session, input, false),
    undefined
  )
})
test('a native composer lock releases only its own session and yields to other plugins', () => {
  type Lock = { reason: string }
  const subscribers = new Set<() => void>()
  let value: Lock | undefined = { reason: 'shared read-only session' }
  const shared = value
  const state = {
    getSnapshot: () => value,
    subscribe(fn: () => void) {
      subscribers.add(fn)
      return () => {
        subscribers.delete(fn)
      }
    }
  }
  const blocks = {
    storeFor: (id: string) => {
      assert.equal(id, 'a')
      return state
    },
    set: (id: string, lock?: Lock) => {
      assert.equal(id, 'a')
      value = lock
      for (const notify of subscribers) notify()
    }
  }
  const release = holdComposer(blocks, 'a', 'select group')
  assert.equal(value, shared)
  blocks.set('a')
  assert.equal(state.getSnapshot()?.reason, 'select group')
  const other = { reason: 'select group' }
  blocks.set('a', other)
  release()
  assert.equal(state.getSnapshot(), other)
  assert.equal(subscribers.size, 0)
  blocks.set('a')
  const off = holdComposer(blocks, 'a', 'select model')
  const also = holdComposer(blocks, 'a', 'select model')
  off()
  assert.equal(state.getSnapshot()?.reason, 'select model')
  also()
  assert.equal(state.getSnapshot(), undefined)
  assert.equal(subscribers.size, 0)
})

test('new consent never exposes an old provider or a model outside the catalog', () => {
  assert.deepEqual(target, { group: 12, model: 'claude-haiku-5-5', name: '授权分组', issue: 'group' })
  assert.equal(suggested(profile, 12, 'old-gpt'), 'claude-haiku-5-5')
  assert.equal(
    suggested({ ...profile, preferred: { 12: 'deepseek-flash' } }, 12, 'old-gpt'),
    'deepseek-flash'
  )
  assert.equal(
    suggested({ ...profile, preferred: { 12: 'old-gpt' } }, 12, 'deepseek-flash'),
    'deepseek-flash'
  )
  assert.equal(suggested(profile, 3, 'old-gpt'), '')
  assert.equal(sessionRoute({ ...profile, groups: [] }, current), undefined)
  assert.equal(sessionRoute(profile, null)?.issue, undefined)
})
test('retain a permitted session override even when the default changes', () => {
  const next = {
    ...profile,
    groups: [...profile.groups, { groupId: 3, group: '会话', linked: true }],
    catalogs: { ...profile.catalogs, 3: [{ id: 'gpt-6-luna' }, { id: 'old-gpt' }] }
  }
  assert.deepEqual(sessionRoute(next, current), {
    group: 3,
    name: '会话',
    issue: undefined,
    model: 'old-gpt'
  })
  const retired = sessionRoute(
    { ...next, catalogs: { ...next.catalogs, 3: [{ id: 'gpt-6-luna' }] } },
    current
  )
  assert.deepEqual(retired, { group: 3, name: '会话', issue: 'model', model: 'gpt-6-luna' })
  assert.equal(blankDefault(next, retired, directory, session, input, false), undefined)
  assert.deepEqual(sessionRoute({ ...next, catalogs: profile.catalogs }, current), {
    group: 3,
    name: '会话',
    model: 'old-gpt',
    issue: undefined
  })
})
test('only a new, blank root session can adopt the sole explicit sign-in default', () => {
  assert.deepEqual(blankDefault(profile, target, directory, session, input, false), {
    provider: 'ag-12',
    model: 'claude-haiku-5-5'
  })
  for (const snapshot of [
    { blank: false },
    { blank: true, running: true },
    { blank: true, parentSessionId: 'p' },
    undefined
  ])
    assert.equal(blankDefault(profile, target, directory, snapshot, input, false), undefined)
  assert.equal(blankDefault(profile, target, directory, session, input, true), undefined)
  assert.equal(blankDefault(profile, target, directory, session, undefined, false), undefined)
  for (const draft of [
    { phase: 'busy' },
    { draft: ' ' },
    { draft: 'unsent' },
    { attachmentIds: ['file'] },
    { occurrences: [{}] },
    { queue: [{}] }
  ])
    assert.equal(blankDefault(profile, target, directory, session, { ...input, ...draft }, false), undefined)
})
test('refuse a pending selection, foreign provider or unconfirmed group or model', () => {
  for (const value of [
    { status: 'loading' },
    { routable: true },
    { routable: null },
    { pending: current },
    { current: null },
    ...['other', 'ag-', 'ag-0', 'ag-01', 'ag-1e2', 'ag-12x'].map(provider => ({
      current: { provider, model: 'contract' }
    }))
  ])
    assert.equal(blankDefault(profile, target, { ...directory, ...value }, session, input, false), undefined)
  for (const override of [
    { groups: [] },
    { groups: [{ ...profile.groups[0], linked: false }] },
    { groups: [...profile.groups, { groupId: 9, group: '额外授权', linked: false }] },
    { defaultGroup: 2 },
    { selected: 2 },
    { model: 'old-gpt' },
    { preferred: { 12: 'deepseek-flash' } },
    { catalogs: { 12: [] } }
  ]) {
    const p = { ...profile, ...override }
    assert.equal(blankDefault(p, sessionRoute(p, current), directory, session, input, false), undefined)
  }
})
