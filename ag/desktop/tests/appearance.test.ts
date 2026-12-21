import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { Data } from 'resedit'
import { brandAppearance } from '../src/chrome.ts'
import {
  AG_MARK_A,
  AG_MARK_G,
  AG_MARK_HEIGHT,
  AG_MARK_WIDTH
} from '../../frontend/src/components/brand/agMark.ts'

const art = await import(new URL('../scripts/brand-art.mjs', import.meta.url).href)

test('app, fixed panels and native shell can have independent appearances', () => {
  for (const choice of ['system', 'light', 'dark'] as const) {
    for (const app of [false, true])
      for (const shell of [false, true]) {
        const dark = choice === 'system' ? app : choice === 'dark'
        assert.deepEqual(brandAppearance(choice, app, shell), {
          dark,
          shell: shell ? 'ag-dark.png' : 'ag.png',
          about: dark ? 'ag-dark.png' : 'ag.png'
        })
      }
  }
})

test('packaged PNG pair is pinned to the two actual AG master paths', async t => {
  const assets = new URL('../assets/', import.meta.url)
  if (!existsSync(new URL('ag.png', assets)) || !existsSync(new URL('ag-dark.png', assets)))
    return t.skip('private AG PNG assets absent from public export')
  const pin = JSON.parse(await readFile(new URL('brand.json', assets), 'utf8'))
  assert.equal(art.sourceDigest(), pin.source)
  assert.deepEqual(art.brandImages, ['ag.png', 'ag-dark.png'])
  for (const [index, name] of art.brandImages.entries()) {
    const svg = art.iconSVG(1024, index === 1)
    for (const d of [AG_MARK_A, AG_MARK_G]) assert.ok(svg.includes('d="' + d + '"'))
    const png = await readFile(new URL(name, assets))
    assert.equal(createHash('sha256').update(png).digest('hex'), pin[name])
    assert.equal(png.readUInt32BE(16), 1024)
    assert.equal(png.readUInt32BE(20), 1024)
  }
})

test('each Windows icon layer has a transparent edge, clear paper and both unclipped glyphs', async () => {
  const sizes = [16, 20, 24, 28, 32, 40, 48, 64, 96, 128, 256]
  for (const dark of [false, true]) {
    const images = Data.IconFile.from(await art.windowsIcon(dark)).icons
    assert.deepEqual(
      images.map(item => item.width || 256),
      sizes
    )
    for (const { data } of images) {
      assert.ok(data.isIcon())
      const { width: n, bitCount } = data.bitmapInfo
      const p = Buffer.from(data.pixels)
      assert.equal(bitCount, 32)
      const ink = dark ? 255 : 0
      let l = n,
        r = -1,
        t = n,
        b = -1
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const i = (y * n + x) * 4,
            alpha = p[i + 3]
          if (!x || !y || x === n - 1 || y === n - 1) assert.ok(alpha <= 24, 'Outer edge at ' + n)
          if (alpha < 128 || Math.abs(p[i] - ink) > 127) continue
          l = Math.min(l, x)
          r = Math.max(r, x)
          t = Math.min(t, y)
          b = Math.max(b, y)
        }
      for (const x of [0.3, 0.7]) {
        const i = ((n * n) / 2 + Math.floor(n * x)) * 4
        assert.equal(p[i], ink)
        assert.equal(p[i + 3], 255)
      }
      const plate = (n * Math.floor(n / 4) + n / 2) * 4
      assert.equal(p[plate], 255 - ink)
      assert.equal(p[plate + 3], 255)
      assert.ok(l > Math.round(n / 16) && n - 1 - r > Math.round(n / 16))
      assert.ok(Math.abs(l + r + 1 - n) <= 1 && Math.abs(t + b + 1 - n) <= 1)
      const span = 0.75 * n
      assert.ok(
        Math.abs(r - l + 1 - span) <= 1 && Math.abs(b - t + 1 - (span * AG_MARK_HEIGHT) / AG_MARK_WIDTH) <= 1
      )
    }
  }
})
