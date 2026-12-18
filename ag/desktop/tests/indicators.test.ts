import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const { meterGlyph, indicatorMarkup } = await import(
  new URL('../scripts/indicator-ui.mjs', import.meta.url).href
)

test('the 10 × 10 meter displays each native percentage, including zero and small fractions', () => {
  type Cell = { x: number; y: number; width: number; height: number }
  for (let n = 0; n <= 100; n++) {
    const [track, ...cells]: Cell[] = meterGlyph((tag: string, rect: Cell) => {
      assert.equal(tag, 'rect')
      return rect
    }, n)
    assert.equal(track.width, 10)
    assert.equal(track.height, 10)
    const used = new Set<number>()
    for (const cell of cells) {
      for (let x = cell.x; x < cell.x + cell.width; x++)
        for (let y = cell.y; y < cell.y + cell.height; y++) {
          assert.ok(x >= track.x && x < track.x + track.width && y >= track.y && y < track.y + track.height)
          used.add((y - track.y) * 10 + x - track.x)
        }
    }
    assert.equal(used.size, n)
  }
})

test('the DSH context and action controls only change their geometry and style hooks', async () => {
  const before = await readFile(
    new URL('../node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', import.meta.url),
    'utf8'
  )
  const after = indicatorMarkup(before, (text: string, from: string, to: string, count = 1) => {
    assert.equal(text.split(from).length - 1, count)
    return text.replaceAll(from, () => to)
  })
  const counts = (part: string) => after.split(part).length - 1
  assert.equal(counts('rx:`0`,ry:`0`,fill:`currentColor`'), 2)
  assert.equal(counts('"data-ag-composer-action":""'), 2)
  for (const hook of ['usage', 'composition', 'meter']) assert.equal(counts('"data-ag-' + hook + '":""'), 1)

  // Revert just the permitted decoration. Even a change to an aria-label,
  // the native Send path, the pressure formula or a handler must fail.
  const circles = before.match(
    /\[\(0,react_jsx_runtime.jsx\)\(`circle`,\{className:ContextMeter_module_css_default.track[^\]]+\]/
  )?.[0]
  assert.ok(circles)
  const restored = after
    .replace(/"data-ag-(?:meter|composition|usage|composer-action)":"",/g, '')
    .replaceAll('rx:`0`,ry:`0`,fill:`currentColor`', 'rx:`3`,fill:`currentColor`')
    .replace('(' + meterGlyph + ')(react_jsx_runtime.jsx,percent)', () => circles)
  const hash = (s: string) => createHash('sha256').update(s).digest('hex')
  assert.equal(hash(restored), hash(before))
})
