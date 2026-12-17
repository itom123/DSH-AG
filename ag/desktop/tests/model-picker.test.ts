// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { groupModels } from '../src/native/model-summary.mjs'
type Row = Record<string, any>
const account = (groupId: number) => ({ groupId, group: '交响', linked: true, revision: 'one' })
const catalogue = [
  { id: 'claude-haiku-5-5', vendor: 'Studio', vendorId: 'A', label: 'Same' },
  { id: 'gpt-6-luna', vendor: 'Studio', vendorId: 'B', label: 'Same' },
  { id: 'gpt-reserve', vendor: 'Studio', vendorId: 'A' },
  { id: 'absent-in-dsh', label: 'Must not appear' }
]


test('Settings never labels a surviving model as a withdrawn default', () => {
  const profile = {
    groups: [account(1)],
    catalogs: { 1: [catalogue[1]] },
    defaultGroup: 1,
    selected: 1,
    model: 'gpt-6-luna'
  }
  const defaults = (p: Row) => groupModels(p)[0].models.filter((m: Row) => m.isDefault).map((m: Row) => m.id)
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
  assert.equal(row.label, 'Claude Haiku 5.5')
  assert.equal(row.priceText, priceText)
  for (const change of [{ stale: true }, { validUntil: 1 }, { linked: false }, { paused: true }]) {
    const [group] = groupModels({ ...profile, groups: [{ ...account(1), ...change }] })
    assert.equal(group.models[0].priceText, undefined)
  }
})

test("all 120 orders use the public maker for headings and keys across both editions and languages", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:65 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("a single wrong alias cannot displace the standard name, cross wallets or change quoted rates", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:101 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("group and vendor identity survive duplicate display names and a filtered first section", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:129 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("an open menu keeps aged rows and rejects superseded and detached routes", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:155 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("the menu confirms only a live exact model, including a pause or close during a local read", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:200 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("scoped menu hides unrelated providers, rejects detached assignments and leaves public presets intact", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:261 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("both editions star the exact visible model without selecting it, syncing or submitting on an IME event", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:344 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})

test("/model shows one canonical public name even when a single server label names a different model", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:382 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})

test("/model opens locally and rechecks the exact opaque route before applying", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:408 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})

test("/model keeps a paused option inert, even after resume, with the native language and no quote", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:443 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})

test("model paging uses actual variable row extents, preserves the search caret and skips IME", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:464 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("quote paging reaches both ends without taking native selection, search or composition keys", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:494 | The case calls removed scripts/workbench-ui.mjs model display, scope, quote, paging or hook helpers. Its own assertions do not require private stock extraction; those AG helpers are absent from this source snapshot. Existing model-summary covers only a subset and cannot replace the original assertions.")
})

test("both picker paths expose only the complete server quote and keep the model label and ID separate", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:546 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})

test("picker quotes disappear on live withdrawal, expiry, pause, reprice or revision change", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:566 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})

test("/model enforces the single employee assignment, including legacy replacement and unrelated failures", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:617 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})

test("/model keeps unscoped public presets usable and closes access on employee reassignment", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/model-picker.test.ts:645 | Removed workbench-ui model display/menu helpers or transformed model-selection contribution. Needs public model directory/picker interface; do not replace these multi-surface assertions with model-summary alone.")
})
