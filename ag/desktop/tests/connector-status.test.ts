// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { setLanguage } from '../src/i18n.ts'
import { connectorStatus } from '../src/native/connector-status.mjs'
const name = '@deepseek-ai/dsh-feishu'
const row = { moduleName: 'lab', entryId: 'entry' }
const bundle = { name, installed: true, enabled: true, rows: [row] }
const active = { ...row, enabled: true, fiberPhase: 'active' }
const deferred = (restartReason: string) => ({
  ok: true,
  value: { application: 'restart-required', restartReason }
})

test('the saved switch, a restart request and verified runtime activation are distinct', () => {
  const status = connectorStatus([name])
  assert.equal(status.state(name, true), 'savedOn')
  status.switching(name, true)({ ok: true, value: { application: 'applied' } })
  assert.equal(status.state(name, true), 'savedOn')
  for (const reason of ['no-hmr', 'host-module']) {
    const old = status.inventory()
    status.switching(name, true)(deferred(reason))
    old([bundle], [active])
    for (const plugins of [
      [],
      [{ ...active, enabled: false }],
      [{ ...active, moduleName: 'other' }],
      [{ ...active, fiberPhase: 'loading' }]
    ]) {
      status.inventory()([bundle], plugins)
      assert.equal(status.state(name, true), 'restartOn')
    }
    status.switching(name, false)({ ok: false })
    assert.equal(status.state(name, true), 'restartOn')
    status.inventory()([bundle], [active])
    assert.equal(status.state(name, true), 'running')
    assert.equal(status.state(name, true, { ...bundle, rows: [] }), 'savedOn')
    assert.equal(status.state(name, true, { ...bundle, rows: [{ ...row, moduleName: 'new' }] }), 'savedOn')
    status.switching(name, false)(deferred(reason))
    status.inventory()([{ ...bundle, enabled: false }], [active])
    assert.equal(status.state(name, false), 'restartOff')
    status.inventory()([{ ...bundle, enabled: false, rows: [{ moduleName: 'lab' }] }], [])
    assert.equal(status.state(name, false), 'savedOff')
  }
  for (const candidate of [
    { ...bundle, error: {} },
    { ...bundle, rows: [] },
    { ...bundle, rows: [row, { moduleName: 'extra' }] }
  ]) {
    status.inventory()([candidate], [active])
    assert.equal(status.state(name, true), 'savedOn')
  }
})

test('late results do not follow the same package across connections or supersede a newer read', () => {
  const status = connectorStatus([name])
  const late = status.switching(name, true)
  const inventory = status.inventory()
  status.reset()
  inventory([bundle], [active])
  late(deferred('no-hmr'))
  assert.equal(status.state(name, true), 'savedOn')
  const older = status.inventory()
  status.inventory()([bundle], [])
  older([bundle], [active])
  assert.equal(status.state(name, true), 'savedOn')
  status.switching(name, true)(deferred('host-module'))
  setLanguage('en')
  try {
    assert.match(status.label(name, true), /Restart/)
  } finally {
    setLanguage('zh')
  }
  assert.match(status.label(name, true), /重启/)
  status.reset()
  assert.equal(status.state(name, true), 'savedOn')
})

test("only the matching failed reauthorization adds an inline alert to a connected account", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/connector-status.test.ts:22 | Removed plugin-state or supportEntries and extracted/rewritten account/controller code. Needs public account/controller and remote shortcut APIs.")
})

test("new remote shortcuts reserve names without adopting same-name servers or authorizing them", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/connector-status.test.ts:154 | The case needs removed scripts/plugin-state.mjs remoteDraft or connectorIssue. Public connectorStatus is present but cannot satisfy all original assertions alone; no private stock extraction is required by this case itself.")
})

test("only a matching failed registration reports a conflict, and a concurrent click is not a second write", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/connector-status.test.ts:172 | The case needs removed scripts/plugin-state.mjs remoteDraft or connectorIssue. Public connectorStatus is present but cannot satisfy all original assertions alone; no private stock extraction is required by this case itself.")
})

test("pinned controller writes once, reads back the selection, and retains the restart notice", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/connector-status.test.ts:199 | Removed plugin-state or supportEntries and extracted/rewritten account/controller code. Needs public account/controller and remote shortcut APIs.")
})
