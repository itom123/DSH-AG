// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
const load = (name: string) => import(name)
import { withSummaryDefaults } from '../runtime/presets.mjs'
const model = 'claude-haiku-5-5'
const target = { provider: 'ag-2', model }
const previous = { provider: 'ag-1', model }
const group = (provider: string, maxOutput: number, cap?: number) => ({
  provider, name: provider, revision: 'a'.repeat(64),
  models: [{ id: model, images: false, context: 1_000_000, maxOutput, cap }]
})

test('startup uses five unmodified upstream declarations before user patches with exact summary ceilings', async () => {
  const { loadOverlayPatches, composeEntries } = await load('@deepseek-ai/dsh-app-boot')
  const { fileURLToPath } = await import('node:url')
  const names = ['chat', 'cordis', 'minimal', 'ptc', 'standard']
  const patches = names.flatMap(name => loadOverlayPatches('dsh', fileURLToPath(
    new URL('../node_modules/@deepseek-ai/dsh-web-app/presets/' + name + '.patch.yml', import.meta.url))))
  const profile = { layers: [{ packageName: '@deepseek-ai/dsh-web-app', patches }] }
  const original = structuredClone(profile)
  const basic = (row: any) => row.config.plugins.find((p: any) => p.id === 'compaction')
    .config.find((p: any) => p.id === 'compaction-basic')
  for (const limit of [1, 128, 512, 2048, 4096, 32768]) {
    const groups = [group('ag-2', 32768), group('ag-1', limit)]
    const configured = withSummaryDefaults(profile, groups)
    const layers = configured.layers.map((l: any) => l.patches)
    const entries = composeEntries(layers)
    assert.equal(entries.length, 5)
    for (const entry of entries) {
      const config = basic(entry).config
      assert.deepEqual(config.modelPolicies, [
        { ...target, maxTokens: 32768 },
        ...(limit === 4096 ? [] : [{ ...previous, maxTokens: limit }])
      ])
      assert.equal(config.maxTokens, 4096)
      assert.equal(config.headroomTokens, 0)
      assert.equal(config.thresholdRatio, 0.8)
    }
    const selected = structuredClone(entries[0])
    basic(selected).config = { maxTokens: 128 }
    const saved = [{ id: selected.id, config: selected.config }]
    assert.deepEqual(basic(composeEntries([...layers, saved])[0]).config, { maxTokens: 128 })
    assert.deepEqual(profile, original)
  }
})
