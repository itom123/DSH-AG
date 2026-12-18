import test from 'node:test'
import assert from 'node:assert/strict'
import { approvalIcon, approvalLabel, approvalModes, approvalOrder, approvalWeight } from '../src/approval.ts'
import { setLanguage } from '../src/i18n.ts'
import { graphModes, modeFor } from '../src/graph-access.ts'

test('one artwork per approval mode in the native menu order and both locales', () => {
  assert.deepEqual(approvalOrder, ['read', 'workspace', 'ask', 'full', 'auto'])
  assert.deepEqual(
    approvalOrder.map(k => approvalModes[k].en),
    ['Read Only', 'Workspace Write', 'Always ask', 'Full access', 'Auto review']
  )
  assert.equal(new Set(approvalOrder.map(k => approvalModes[k].path)).size, 5)
  assert.equal(approvalIcon.width, 16)
  assert.equal(approvalIcon.height, 16)
  assert.equal(approvalWeight, 1.8)
  for (const lang of ['en', 'zh'] as const) {
    setLanguage(lang)
    assert.deepEqual(
      approvalOrder.map(approvalLabel),
      approvalOrder.map(k => approvalModes[k][lang])
    )
  }
})
test('glyph order preserves the native values and the reviewer remains a runtime capability', async () => {
  const { preset, permissions } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  const ids = ['read-only', 'workspace-write', 'always-ask', 'danger-full-access', 'auto']
  assert.deepEqual(
    approvalOrder.map(key => preset[key]),
    ids
  )
  assert.deepEqual(
    approvalOrder.map(key => graphModes[key].preset),
    ids
  )
  assert.deepEqual(ids.map(modeFor), approvalOrder)
  for (const lang of ['en', 'zh'] as const) {
    const { config } = permissions('workspace', lang)[0]
    assert.deepEqual(Object.keys(config.presets), ids.slice(0, 4))
    assert.equal(config.defaultPreset, 'workspace-write')
    assert.equal(config.presets['always-ask'].name, approvalModes.ask[lang])
    assert.equal(config.presets['always-ask'].approval, 'ask')
    assert.equal(config.presets['danger-full-access'].approval, 'never')
  }
  assert.equal(modeFor('custom'), undefined)
})
