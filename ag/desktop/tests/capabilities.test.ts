import test from 'node:test'
import assert from 'node:assert/strict'
import {
  allowedEffort,
  capabilities,
  checkedTuning,
  contextBudget,
  contextSize,
  contextPresets,
  effortLevels,
  pressureValue,
  tokenNumber,
  tuneModels
} from '../src/capabilities.ts'
import index from '../src/model-index.json' with { type: 'json' }
import type { Model } from '../src/shared.ts'

const model = (id: string, row: Record<string, unknown> = {}): Model => ({
  id,
  images: false,
  ...capabilities(id, row)
})

test('published AG capabilities override exact model references independently for each group', () => {
  const row = model('gpt-6-astra', {
    context_window: 48000,
    supported_reasoning_levels: [{ effort: 'high' }, 'low', 'bogus', 'none', 'high', { id: 'max' }],
    default_reasoning_level: 'low'
  })
  assert.deepEqual(row, {
    id: 'gpt-6-astra',
    images: false,
    context: 48000,
    efforts: ['low', 'high', 'max'],
    defaultEffort: 'low'
  })
  const other = model(row.id, {
    max_context_window: 128000,
    supports_reasoning: false,
    reasoning_efforts: ['high']
  })
  assert.equal(other.context, 128000)
  assert.equal(other.efforts, undefined)
  assert.equal(model(row.id, { reasoning_efforts: [] }).efforts, undefined)
  assert.equal(model(row.id, { reasoning_efforts: 'auto' }).efforts, undefined)
  const custom = model('jev-custom', {
    supported_reasoning_efforts: ['none', 'low', 'high', 'max'],
    default_reasoning_effort: 'none'
  })
  assert.deepEqual(custom.efforts, ['off', 'low', 'high', 'max'])
  assert.equal(custom.defaultEffort, 'off')
  assert.equal(allowedEffort(custom, 'medium'), false)
  assert.equal(allowedEffort(custom, undefined), true)
  assert.equal(allowedEffort(other, 'high'), false)
  assert.equal(allowedEffort(row, 'off'), false)
  assert.equal(allowedEffort(row, 'HIGH'), false)
})

test('only exact known model IDs receive reference capabilities and unknown defaults are explicit', () => {
  for (const id of [
    '__proto__',
    'toString',
    'claude-haiku-5-5-unknown',
    'gpt-6-astra/private',
    'jEv',
    'Kimi-Custom'
  ]) {
    const unknown = model(id, { context_window: 1e10, max_context_window: -1 })
    assert.equal(unknown.context, undefined)
    assert.equal(unknown.efforts, undefined)
    assert.equal(unknown.contextSource, undefined)
    assert.deepEqual(contextBudget(unknown), { window: 32768, output: 28672, compact: 26214, recent: 5242 })
  }
  assert.deepEqual(model('gpt-6-astra').efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(model('claude-haiku-5-5').efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(model('deepseek-v4-pro').efforts, ['high', 'max'])
  assert.deepEqual(model('gemini-3-flash-preview').efforts, ['minimal', 'low', 'medium', 'high'])
  assert.equal(model('kimi-k2.7-code').efforts, undefined)
  assert.equal(model('MiniMax-M3').efforts, undefined)
  assert.equal(model('claude-haiku-5-5').contextSource, 'reference')
  assert.equal(model('deepseek-v4-flash').effortSource, 'reference')
})

test('context presets are fixed fractions of the validated model capacity', () => {
  assert.deepEqual(contextPresets({ id: 'large', images: false, context: 128000 }), [96000, 64000, 32000])
  assert.deepEqual(contextPresets({ id: 'small', images: false, context: 8192 }), [])
  assert.ok(contextPresets({ id: 'unknown', images: false }).every(value => value >= 8192))
})
test('the UI cap and auto-compaction point match the native DSH preset on every pinned route', async () => {
  const { modelLimits, compaction } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  const { thresholdRatio, headroomTokens } = compaction().config
  assert.equal(headroomTokens, 0)
  assert.equal(Object.keys(index).length, 96)
  for (const id of Object.keys(index)) {
    const row = model(id)
    for (const cap of [undefined, 8192, 32000, 64000, 128000]) {
      const item = { ...row, cap }
      const { contextWindow, maxTokens, reasoningEfforts } = modelLimits(item)
      assert.deepEqual(contextBudget(item), {
        window: contextWindow,
        output: maxTokens,
        compact: Math.floor(contextWindow * thresholdRatio),
        recent: Math.min(32768, Math.floor(contextWindow * 0.16))
      })
      const selected = item.efforts ?? []
      assert.deepEqual(Object.keys(reasoningEfforts ?? {}), selected)
      assert.ok(selected.every(e => effortLevels.includes(e) && allowedEffort(item, e)))
    }
  }
})

test('invalid and stale preferences cannot widen context or inject unsupported effort into another group', () => {
  const row = model('example', { context_window: 64000, reasoning_efforts: ['low', 'high'] })
  const pref = checkedTuning(row, 32000, 'high')
  assert.deepEqual(pref, { cap: 32000, childEffort: 'high' })
  const settings = { '4/example': pref }
  assert.deepEqual(tuneModels(5, [row], settings), [row])
  assert.deepEqual(tuneModels(4, [row], settings), [{ ...row, ...pref }])
  const now = model('example', { context_window: 16000, reasoning_efforts: ['low'] })
  assert.deepEqual(tuneModels(4, [now], settings), [now])
  assert.equal(contextSize({ ...now, cap: 65000 }), 16000)
  assert.deepEqual(checkedTuning(row, 64000, null), {})
  for (const cap of [1, 8191, 65000, '64000', NaN, 8192.2, Infinity])
    assert.throws(() => checkedTuning(row, cap, null))
  for (const child of ['medium', 'max', 'high!', false, {}])
    assert.throws(() => checkedTuning(row, null, child))
  assert.throws(() => checkedTuning(model('custom'), 32769, null))
})

test('zero, missing and current pressure remain distinct from billed tokens', () => {
  assert.equal(pressureValue({ projectedTokens: 0, pressureTokens: 42 }), 0)
  assert.equal(pressureValue({ pressureTokens: 12840.1 }), 12840)
  for (const v of [
    undefined,
    {},
    { projectedTokens: -1 },
    { projectedTokens: Infinity },
    { total_tokens: 99 }
  ])
    assert.equal(pressureValue(v), undefined)
  assert.deepEqual([undefined, 0, 820, 12840, 1000000].map(tokenNumber), ['—', '0', '820', '12.8K', '1M'])
})
