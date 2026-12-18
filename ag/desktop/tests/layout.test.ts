import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frame, lights, titleHeight } from '../src/chrome.ts'
import {
  compactWidth,
  defaults,
  fit,
  minReading,
  minimum,
  readSizes,
  resizedByKey
} from '../src/ui/layout.ts'

test('native frame uses the active AG paper with no Windows overlay on macOS', () => {
  assert.deepEqual(frame('win32', false), {
    titleBarStyle: 'hidden',
    titleBarOverlay: { height: 50, color: '#ffffff', symbolColor: '#000000' }
  })
  assert.deepEqual(frame('win32', true).titleBarOverlay, {
    height: 50,
    color: '#000000',
    symbolColor: '#ffffff'
  })
  assert.deepEqual(frame('darwin', true), {
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 15, y: 18 }
  })
  for (const zoom of [0.8, 1, 1.25, 1.5, 2])
    assert.ok(Math.abs(lights(zoom).y + 7 - (titleHeight * zoom) / 2) <= 0.5)
})

test('stored widths are optional, finite, bounded and independent of task contents', () => {
  for (const raw of [null, 'broken', '[]', 'null', '{"rail":null,"inspector":"bad"}', '{"rail":1e500}'])
    assert.deepEqual(readSizes(raw), defaults)
  assert.deepEqual(readSizes('{"rail":30,"inspector":995,"message":"unrelated"}'), {
    rail: 224,
    inspector: 560
  })
  assert.deepEqual(readSizes('{"rail":260.9,"inspector":392.3}'), { rail: 261, inspector: 392 })
})

test('both separators follow physical arrow direction, reset and endpoint constraints', () => {
  assert.equal(resizedByKey('rail', 'ArrowRight', 256, 430), 264)
  assert.equal(resizedByKey('inspector', 'ArrowRight', 320, 560), 312)
  assert.equal(resizedByKey('inspector', 'ArrowLeft', 320, 560, true), 352)
  assert.equal(resizedByKey('rail', 'ArrowLeft', 228, 360), 224)
  assert.equal(resizedByKey('rail', 'End', 256, 360), 360)
  assert.equal(resizedByKey('inspector', 'Home', 350, 412), 256)
  assert.equal(resizedByKey('inspector', 'a', 350, 412), undefined)
})

test('window pressure limits geometry without modifying preferred sizes', () => {
  for (const desired of [defaults, { rail: 430, inspector: 560 }, minimum, { rail: 355, inspector: 411 }]) {
    const original = { ...desired }
    for (let width = 340; width <= 2250; width += 5) {
      const { width: shown, max } = fit(width, desired, true, true)
      assert.ok(shown.rail >= minimum.rail && shown.inspector >= minimum.inspector)
      assert.ok(shown.rail <= max.rail && shown.inspector <= max.inspector)
      if (width >= compactWidth) {
        assert.ok(width - shown.rail - shown.inspector >= minReading)
        for (const side of ['rail', 'inspector'] as const) {
          const expanded = fit(width, { ...desired, [side]: max[side] }, true, true, side).width
          assert.equal(expanded[side], max[side])
          assert.ok(width - expanded.rail - expanded.inspector >= minReading)
          assert.ok(expanded.rail >= minimum.rail && expanded.inspector >= minimum.inspector)
        }
      } else {
        assert.ok(Math.max(shown.rail, shown.inspector) <= width - 56)
      }
      if (width >= 1500) assert.deepEqual(shown, original)
    }
    assert.deepEqual(desired, original)
  }
  assert.deepEqual(fit(960, { rail: 430, inspector: 560 }, true, true, 'inspector').width, {
    rail: 224,
    inspector: 296
  })
  assert.equal(fit(960, { rail: 430, inspector: 560 }, false, true).width.inspector, 520)
  assert.equal(fit(960, { rail: 430, inspector: 560 }, true, false).width.rail, 430)
})
