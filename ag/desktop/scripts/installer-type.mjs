// The shipped fonts are WOFF2. GDI requires a standalone sfnt. Keep just
// the outlines needed by the native controls. No hint programs, system font
// registration, font discovery or downloads. Name IDs 0/13 carry both credits
// and the complete shared OFL. The private derivative uses a new family name.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { create } from 'fontkit'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
const concat = Buffer.concat
function encode(bytes, numbers) {
  const b = Buffer.alloc(bytes * numbers.length)
  for (const [i, n] of numbers.entries()) b.writeUIntBE(bytes === 2 ? n & 65535 : n >>> 0, bytes * i, bytes)
  return b
}
const words = (...n) => encode(2, n)
const longs = (...n) => encode(4, n)
const align = b => concat([b, Buffer.alloc(-b.length & 3)])
function sum(b) {
  let n = 0
  for (let i = 0; i < b.length; i += 4) n = (n + b.readUInt32BE(i)) >>> 0
  return n
}
function sfnt(tables) {
  const names = Object.keys(tables).sort()
  const head = [longs(65536), words(names.length, 128, 3, 16 * names.length - 128)]
  let offset = 12 + 16 * names.length,
    patch
  const blocks = []
  for (const name of names) {
    const b = align(tables[name])
    if (name === 'head') patch = offset + 8
    head.push(Buffer.from(name), longs(sum(b), offset, tables[name].length))
    blocks.push(b)
    offset += b.length
  }
  const result = concat([...head, ...blocks])
  result.writeUInt32BE((0xb1b0afba - sum(result)) >>> 0, patch)
  return result
}
function naming(copyright, license) {
  const family = 'AG Setup Mono'
  const records = [],
    texts = []
  let pos = 0
  for (const [id, text] of [
    [0, copyright],
    [1, family],
    [2, 'Regular'],
    [3, family + ' 1.0'],
    [4, family],
    [5, 'Version 1.0'],
    [6, 'AGSetupMono-Regular'],
    [13, license],
    [14, 'https://openfontlicense.org/']
  ]) {
    const b = Buffer.from(text, 'utf16le').swap16()
    records.push(words(3, 1, 1033, id, b.length, pos))
    texts.push(b)
    pos += b.length
  }
  return concat([words(0, records.length, 6 + records.length * 12), ...records, ...texts])
}
function mapping(chars) {
  const codes = [...chars, 65535],
    count = codes.length,
    k = Math.floor(Math.log2(count))
  const deltas = codes.map((c, i) => (c === 65535 ? 1 : i + 1 - c))
  return concat([
    words(0, 1, 3, 1),
    longs(12),
    words(
      4,
      16 + 8 * count,
      0,
      count * 2,
      2 << k,
      k,
      2 * count - (2 << k),
      ...codes,
      0,
      ...codes,
      ...deltas,
      ...codes.map(() => 0)
    )
  ])
}
function outline(points) {
  if (!points.length) return Buffer.alloc(0)
  const ends = [],
    flags = [],
    xs = [],
    ys = []
  let x = 0,
    y = 0
  for (const [i, p] of points.entries()) {
    if (p.endContour) ends.push(i)
    flags.push(p.onCurve ? 1 : 0)
    xs.push(p.x - x)
    ys.push(p.y - y)
    x = p.x
    y = p.y
  }
  if (ends.at(-1) !== points.length - 1) throw Error('Open contour')
  const xx = points.map(p => p.x),
    yy = points.map(p => p.y)
  return align(
    concat([
      words(ends.length, Math.min(...xx), Math.min(...yy), Math.max(...xx), Math.max(...yy), ...ends, 0),
      Buffer.from(flags),
      words(...xs, ...ys)
    ])
  )
}
function source(bytes, weight) {
  // Decode the WOFF2 transformed glyf once. The normal getVariation path
  // expects an sfnt directory, so apply gvar to copies via a second reader.
  const base = create(bytes),
    variable = create(bytes)
  if (base.unitsPerEm !== 1000) throw Error('Unexpected AG type metrics')
  variable.variationCoords = [weight]
  function expand(glyph, depth = 0) {
    if (depth > 6) throw Error('Unsupported composite depth')
    const raw = base._transformedGlyphs[glyph.id]
    if (raw.numberOfContours < 0) {
      return raw.components.flatMap(part => {
        const points = expand(base.getGlyph(part.glyphID), depth + 1)
        for (const p of points) {
          const { x, y } = p
          p.x = Math.round(x * part.scaleX + y * part.scale01 + part.dx)
          p.y = Math.round(y * part.scaleY + x * part.scale10 + part.dy)
        }
        return points
      })
    }
    const points = (raw.points || []).map(p => Object.assign(Object.create(Object.getPrototypeOf(p)), p))
    if (points.length) {
      const extended = [...points, ...glyph._getPhantomPoints({ xMin: 0, yMax: 1000 })]
      variable._variationProcessor.transformPoints(glyph.id, extended)
    }
    return points
  }
  return {
    copyright: base.copyright,
    glyph(code) {
      const glyph = base.glyphForCodePoint(code)
      if (!glyph.id) return
      return { points: expand(glyph), advance: glyph.advanceWidth }
    }
  }
}
export async function installerType(dir) {
  const files = ['setup.nsi', 'setup-layout.nsh']
  const text = (await Promise.all(files.map(f => readFile(new URL(f, import.meta.url), 'utf8'))))
    .flatMap(s =>
      s
        .split(/\r?\n/)
        .filter(l => l.startsWith('!insertmacro AGCopy ') || l.startsWith('  StrCpy $AGEstimate '))
    )
    .join('')
  const codes = [...new Set([...text, ' ', ...'0123456789%.-/()v'].map(c => c.charCodeAt(0)))].sort(
    (a, b) => a - b
  )
  const latin = source(
    await readFile(new URL('../../frontend/public/fonts/jetbrains-mono-latin.woff2', import.meta.url)),
    500
  )
  const root = dirname(createRequire(import.meta.url).resolve('@fontsource-variable/noto-sans-sc/index.css'))
  const css = await readFile(join(root, 'index.css'), 'utf8')
  const license = await readFile(join(root, 'LICENSE'), 'utf8')
  if (!license.includes('SIL OPEN FONT LICENSE Version 1.1')) throw Error('Missing font license')
  const faces = [
    ...css.matchAll(/url\(\.\/files\/([a-z0-9-]+\.woff2)\).*?\n\s*unicode-range:\s*([^;]+);/g)
  ].map(m => ({
    file: m[1],
    ranges: m[2].split(',').map(r =>
      r
        .trim()
        .slice(2)
        .split('-')
        .map(x => parseInt(x, 16))
    )
  }))
  const glyphs = [Buffer.alloc(0)],
    widths = [words(600, 0)],
    offsets = [0]
  let nch = 0,
    length = 0,
    sc
  for (const code of codes) {
    let g = latin.glyph(code)
    if (!g) {
      const face = faces.find(f => f.ranges.some(([a, b = a]) => code >= a && code <= b))
      if (!face) throw Error('Unsupported installer type U+' + code.toString(16))
      face.font ??= source(await readFile(join(root, 'files', face.file)), 450)
      sc = face.font.copyright
      g = face.font.glyph(code)
    }
    if (!g) throw Error('Missing glyph ' + code)
    offsets.push(length)
    const shape = outline(g.points)
    glyphs.push(shape)
    widths.push(words(g.advance, g.points.length ? shape.readInt16BE(2) : 0))
    length += shape.length
    nch = Math.max(nch, g.points.length)
  }
  offsets.push(length)
  const table = sfnt({
    'OS/2': concat([
      words(0, 600, 400, 5, 0, 650, 600, 0, 75, 650, 600, 0, 350, 50, 250, 0),
      Buffer.alloc(10),
      longs(1, 0x08000000, 0, 0),
      Buffer.from('AG  '),
      words(64, 32, codes.at(-1), 950, -250, 0, 1000, 300)
    ]),
    head: concat([
      longs(65536, 65536, 0, 0x5f0f3cf5),
      words(3, 1000),
      Buffer.alloc(16),
      words(-200, -300, 1200, 1100, 0, 8, 2, 1, 0)
    ]),
    hhea: concat([
      longs(65536),
      words(950, -250, 0, 1200, -200, -200, 1200, 1, 0, 0, 0, 0, 0, 0, 0, glyphs.length)
    ]),
    maxp: concat([longs(65536), words(glyphs.length, nch, nch, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    name: naming([latin.copyright, sc].join('\n'), license),
    cmap: mapping(codes),
    post: concat([longs(0x30000, 0), words(-100, 50), Buffer.alloc(20)]),
    hmtx: concat(widths),
    loca: longs(...offsets),
    glyf: concat(glyphs)
  })
  const check = create(table)
  if (check.familyName !== 'AG Setup Mono' || codes.some(code => !check.hasGlyphForCodePoint(code)))
    throw Error('Invalid AG face')
  const path = join(dir, 'ag-type.ttf')
  await writeFile(path, table)
  return path
}
