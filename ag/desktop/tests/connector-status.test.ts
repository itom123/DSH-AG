import assert from 'node:assert/strict'
import test from 'node:test'
import { setLanguage } from '../src/i18n.ts'

const helpers = '../src/native/connector-status.mjs'
const { connectorStatus } = await import(helpers)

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

test('only a matching failed registration reports a conflict, and a concurrent click is not a second write', async () => {
  const name = '@deepseek-ai/dsh-notion'
  const status = connectorStatus([name])
  const row = { entryId: 'one', moduleName: name }
  const bundle = { name, installed: true, official: true, enabled: true, rows: [row] }
  const failure = {
    ...row,
    fiberPhase: 'failed',
    diagnostic: 'Error: mcp-manager: server "notion" is already configured or registered'
  }
  status.inventory()([bundle], [{ ...failure, entryId: 'other' }])
  assert.equal(status.conflict(name), false)
  status.inventory()([bundle], [failure])
  assert.equal(status.state(name, true), 'conflict')
  let finish!: () => void
  const gate = new Promise<void>(done => {
    finish = done
  })
  let writes = 0
  const start = () =>
    status.exclusive(
      name,
      () => {
        writes++
        return gate
      },
      () => 'busy'
    )
  const first = start()
  assert.equal(await start(), 'busy')
  assert.equal(writes, 1)
  finish()
  await first
  status.reset()
  assert.equal(status.conflict(name), false)
  assert.equal(status.busy(name), false)
})
