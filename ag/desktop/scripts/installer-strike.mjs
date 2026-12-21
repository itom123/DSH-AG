// Five 4x poses. GDI joins the Studio lockup, the extensible underscore
// and the terminal point at the measured position on a single surface.
import { AG_MARK_A, AG_MARK_G, AG_MARK_SEATS } from '../../frontend/src/components/brand/agMark.ts'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { installerType } from './installer-type.mjs'
import { installerArt } from './brand-art.mjs'

export const signature = ['<path d="' + AG_MARK_A + '"/><path d="' + AG_MARK_G + '"/>']
const width = 640
const height = 800

export async function strikeSheet() {
  const { create } = await import('fontkit')
  const data = await readFile(
    new URL('../../frontend/public/fonts/jetbrains-mono-latin.woff2', import.meta.url)
  )
  const font = create(data)
  function keys(str) {
    return [...str]
      .map((key, i) => {
        const glyph = font.glyphForCodePoint(key.codePointAt(0))
        if (!glyph.id) throw Error('Missing Studio ASCII glyph')
        const size = 114 / font.unitsPerEm
        const left = AG_MARK_SEATS[i].x - (glyph.advanceWidth * size) / 2
        return (
          '<path stroke="currentColor" stroke-width="28" transform="translate(' +
          left +
          ' 84) scale(' +
          size +
          ' -' +
          size +
          ')" d="' +
          glyph.path.toSVG() +
          '"/>'
        )
      })
      .join('')
  }
  const [ag] = signature
  function letter(char, x) {
    const glyph = font.glyphForCodePoint(char.codePointAt(0))
    const scale = 30 / font.unitsPerEm
    return (
      '<path fill="#080808" stroke="#080808" stroke-width="20" transform="translate(' +
      x +
      ' 31) scale(' +
      scale +
      ' -' +
      scale +
      ')" d="' +
      glyph.path.toSVG() +
      '"/>'
    )
  }
  function slip(offsets) {
    return offsets
      .map(
        (x, i) =>
          '<g clip-path="url(#band' + i + ')"><g transform="translate(' + x + ' 0)">' + ag + '</g></g>'
      )
      .join('')
  }
  const poses = [ag, slip([9, -14, 5]), keys('#@'), keys('%!'), slip([-7, 11, -3])]
  const rows = poses.map(
    (pose, index) =>
      '<g transform="translate(0 ' +
      40 * index +
      ')" color="#080808" fill="currentColor">' +
      '<g transform="translate(3.47 5.55) scale(.2889)">' +
      pose +
      '</g>' +
      letter('A', 77) +
      letter('G', 95) +
      letter('>', 131) +
      '</g>'
  )
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="800" viewBox="0 0 160 200">',
    '<rect width="160" height="200" fill="#fff"/><defs>',
    ...[
      [0, 34],
      [34, 22],
      [56, 44]
    ].map(
      ([y, h], i) =>
        '<clipPath id="band' + i + '"><rect x="-18" y="' + y + '" width="234" height="' + h + '"/></clipPath>'
    ),
    '</defs>',
    ...rows,
    '</svg>'
  ].join('')
}

export async function strikeArt(folder) {
  const base = await installerArt(folder)
  const { default: sharp } = await import('sharp')
  // Only monochrome glyphs are baked. The accent is drawn at native scale.
  const pixels = await sharp(Buffer.from(await strikeSheet()))
    .removeAlpha()
    .flip()
    .raw()
    .toBuffer()
  if (pixels.length !== width * height * 3) throw Error('Unexpected Strike bitmap geometry')
  const header = Buffer.alloc(54)
  header.write('BM')
  header.writeUInt32LE(header.length + pixels.length, 2)
  header.writeUInt32LE(header.length, 10)
  header.writeUInt32LE(40, 14)
  header.writeUInt32LE(width, 18)
  header.writeUInt32LE(height, 22)
  header.writeUInt16LE(1, 26)
  header.writeUInt16LE(24, 28)
  header.writeUInt32LE(pixels.length, 34)
  const wizard = join(folder, 'ag-strike.bmp')
  await writeFile(wizard, Buffer.concat([header, pixels]))
  return [
    ...base.map(arg => (arg.startsWith('/DAGWIZARD=') ? '/DAGWIZARD=' + wizard : arg)),
    '/DAGUIFONT=' + (await installerType(folder))
  ]
}
