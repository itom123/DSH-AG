// The observer encodes a top-down bitmap. Parse only its bounded, single-image
// RGBA format. No native image loader, package resolution or rendering fallback.
import assert from 'node:assert/strict'
import { crc32, inflateSync } from 'node:zlib'
import { iconSizes } from '../../scripts/brand-art.mjs'
import { readPng } from '../../scripts/qa-approvals.mjs'
import { sha } from '../../scripts/origin-inputs.mjs'

function paeth(a, b, c) {
  const da = Math.abs(b - c),
    db = Math.abs(a - c),
    dc = Math.abs(a + b - 2 * c)
  return da <= db && da <= dc ? a : db <= dc ? b : c
}
const filters = [() => 0, a => a, (_, b) => b, (a, b) => (a + b) >> 1, paeth]

function decode(bytes, n) {
  assert.deepEqual(readPng(bytes), { width: n, height: n }, 'PNG dimensions differ from receipt')
  assert.equal(bytes.subarray(24, 29).toString('hex'), '0806000000', 'Expected non-interlaced RGBA8')
  const data = []
  let at = 33
  for (;;) {
    assert.ok(at + 12 <= bytes.length, 'Missing PNG end')
    const end = at + 8 + bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    assert.ok(end + 4 <= bytes.length, 'Short PNG chunk')
    assert.equal(crc32(bytes.subarray(at + 4, end)), bytes.readUInt32BE(end), 'PNG checksum')
    if (type === 'IEND') {
      assert.ok(data.length && end === at + 8 && end + 4 === bytes.length, 'Incomplete or trailing PNG')
      break
    }
    if (type === 'IDAT') data.push(bytes.subarray(at + 8, end))
    else
      assert.ok(
        !data.length && ['sRGB', 'gAMA', 'cHRM', 'pHYs', 'sBIT', 'iCCP'].includes(type),
        'Unexpected PNG chunk'
      )
    at = end + 4
  }
  const compressed = Buffer.concat(data)
  const stride = n * 4
  const length = (stride + 1) * n
  const { buffer, engine } = inflateSync(compressed, { info: true, maxOutputLength: length })
  assert.ok(buffer.length === length && engine.bytesWritten === compressed.length, 'Invalid PNG stream')
  const pixels = Buffer.alloc(n * stride)
  let input = 0
  for (let y = 0; y < n; y++) {
    const predict = filters[buffer[input++]]
    assert.ok(predict, 'Unknown PNG filter')
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x
      const a = x >= 4 ? pixels[i - 4] : 0
      const b = y ? pixels[i - stride] : 0
      const c = y && x >= 4 ? pixels[i - stride - 4] : 0
      pixels[i] = buffer[input++] + predict(a, b, c)
    }
  }
  return pixels
}

// brand-art.mjs emits png-to-ico's uncompressed bottom-up BGRA layers.
// Follow icon-pixels.ps1's layout, including DWORD padding on the AND mask.
export function iconLayers(ico) {
  assert.equal(ico.readUInt32LE(0), 0x10000, 'Invalid ICO')
  assert.equal(ico.readUInt16LE(4), iconSizes.length, 'Wrong ICO layer count')
  const layers = new Map()
  let previousEnd = 6 + 16 * iconSizes.length
  for (const [index, n] of iconSizes.entries()) {
    const dir = 6 + index * 16
    assert.ok((ico[dir] || 256) === n && (ico[dir + 1] || 256) === n, 'Wrong ICO size')
    const length = ico.readUInt32LE(dir + 8)
    const offset = ico.readUInt32LE(dir + 12)
    const end = offset + length
    const size = n * n * 4
    assert.ok(offset >= previousEnd && end <= ico.length, 'Overlapping or missing ICO layer')
    assert.ok(length >= 40 + size + Math.ceil(n / 32) * 4 * n, 'Short ICO layer')
    const dib = ico.subarray(offset, end)
    assert.ok(
      dib.readUInt32LE(0) === 40 &&
        dib.readUInt32LE(4) === n &&
        dib.readUInt32LE(8) === 2 * n &&
        dib.readUInt16LE(14) === 32 &&
        dib.readUInt32LE(16) === 0,
      'Unexpected ICO bitmap'
    )
    layers.set(n, dib.subarray(40, 40 + size))
    previousEnd = end
  }
  return layers
}

// Called after the original appearance predicate validates the ordered samples,
// contrast thresholds and geometry. Remeasure the same points as appearance-host.
export function checkPixels(bytes, sample, layers) {
  const n = sample.width
  const expected = layers.get(n)
  assert.ok(expected, 'No matching packaged ICO size')
  assert.equal(sha(bytes), sample.sha256, 'Scratch PNG digest')
  const rgba = decode(bytes, n)
  const red = (x, y) => {
    const i = 4 * (Math.floor(y) * n + Math.floor(x))
    assert.ok(rgba[i + 3], 'Invisible icon sample')
    return rgba[i]
  }
  assert.equal(rgba[3], sample.cornerAlpha, 'Corner alpha')
  assert.equal(red(n / 2, n / 4), sample.plate, 'Plate')
  assert.equal(red((n * 3) / 10, n / 2), sample.a, 'A glyph')
  assert.equal(red((n * 7) / 10, n / 2), sample.g, 'G glyph')
  // Match the existing HICON comparison. RGB under transparency can change
  // during premultiplication. A PNG cannot witness the separate AND mask.
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * 4
      const j = ((n - 1 - y) * n + x) * 4
      const alpha = expected[j + 3]
      assert.ok(Math.abs(rgba[i + 3] - alpha) <= 2, 'ICO alpha mismatch')
      if (alpha === 255)
        for (let c = 0; c < 3; c++)
          assert.ok(Math.abs(rgba[i + c] - expected[j + 2 - c]) <= 2, 'ICO colour mismatch')
    }
  }
  return sha(rgba)
}
