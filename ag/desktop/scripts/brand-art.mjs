// Use the same normalized master paths as the window caption. The two
// audited PNGs are committed because our Windows and arm64 ASAR archives
// must match byte for byte, including the PNG encoder's output.
import {
  AG_MARK_A,
  AG_MARK_G,
  AG_MARK_HEIGHT,
  AG_MARK_WIDTH
} from '../../frontend/src/components/brand/agMark.ts'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const assets = resolve(import.meta.dirname, '../assets')
const hash = data => createHash('sha256').update(data).digest('hex')
export const brandImages = ['ag.png', 'ag-dark.png']
export const iconSizes = [16, 20, 24, 28, 32, 40, 48, 64, 96, 128, 256]
const sides = 1024
function mark(width, x, y, ink) {
  const scale = width / AG_MARK_WIDTH
  return `<g fill="${ink}" transform="translate(${x - width / 2} ${y - (AG_MARK_HEIGHT * scale) / 2}) scale(${scale})"><path d="${AG_MARK_A}"/><path d="${AG_MARK_G}"/></g>`
}
function svg(w, h, content) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${content}</svg>`
}
// One pixel of transparent margin at 16px, then a pixel of paper on
// either side of the ink. A light plate stays legible on either desktop
// when the shell can only show one fixed executable or package icon.
export function iconSVG(size, dark) {
  const pad = Math.round(size / 16),
    edge = size - 2 * pad
  const [ink, paper] = dark ? ['#fff', '#000'] : ['#000', '#fff']
  return svg(
    size,
    size,
    `<rect x="${pad}" y="${pad}" width="${edge}" height="${edge}" fill="${paper}"/>` +
      mark(0.75 * size, size / 2, size / 2, ink)
  )
}
export const sourceDigest = () => hash([iconSVG(sides, false), iconSVG(sides, true)].join('\n'))
// Both dependencies are already present and pinned in the desktop lock.
// Only the desktop build tools rasterize paths, never the running app.
export async function renderPNG(size, dark) {
  const { default: sharp } = await import('sharp')
  return sharp(Buffer.from(iconSVG(size, dark)), { density: size < 128 ? 576 : 72 })
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toBuffer()
}
async function refresh() {
  await mkdir(assets, { recursive: true })
  const record = { source: sourceDigest() }
  for (const [idx, name] of brandImages.entries()) {
    const png = await renderPNG(sides, idx === 1)
    await writeFile(join(assets, name), png)
    record[name] = hash(png)
  }
  await writeFile(join(assets, 'brand.json'), JSON.stringify(record, null, 2) + '\n')
}
export async function stageBrand(output) {
  const record = JSON.parse(await readFile(join(assets, 'brand.json'), 'utf8'))
  if (record.source !== sourceDigest())
    throw Error('Rebuild and review AG artwork with node scripts/brand-art.mjs --refresh')
  for (const name of brandImages) {
    const bytes = await readFile(join(assets, name))
    if (hash(bytes) !== record[name]) throw Error('Unreviewed icon ' + name)
    await writeFile(join(output, name), bytes)
  }
  // Pass a real ICO path to the Windows shell so it can select a small
  // representation instead of scaling a single 1024px HICON.
  if (process.platform === 'win32') {
    for (const dark of [false, true])
      await writeFile(join(output, dark ? 'ag-dark.ico' : 'ag.ico'), await windowsIcon(dark))
  }
}
export async function windowsIcon(dark = false) {
  const { default: pngToIco } = await import('png-to-ico')
  const pngs = []
  for (const size of iconSizes) pngs.push(await renderPNG(size, dark))
  return pngToIco(pngs)
}
// The NSIS Modern UI pages use fixed light wizard paper. Record an
// uncompressed 24-bit DIB, bottom up, with rows padded to DWORDs.
async function bitmap(width, height, art) {
  const { default: sharp } = await import('sharp')
  const src = svg(width, height, '<rect width="100%" height="100%" fill="#fff"/>' + art)
  const rgb = await sharp(Buffer.from(src)).removeAlpha().raw().toBuffer()
  const stride = (width * 3 + 3) & ~3
  const out = Buffer.alloc(54 + stride * height)
  out.write('BM')
  for (const [at, n] of [
    [2, out.length],
    [10, 54],
    [14, 40],
    [18, width],
    [22, height],
    [34, stride * height]
  ])
    out.writeUInt32LE(n, at)
  out.writeUInt16LE(1, 26)
  out.writeUInt16LE(24, 28)
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - y - 1) * stride
    for (let x = 0; x < width; x++) {
      const p = 3 * (y * width + x)
      out[row + x * 3] = rgb[p + 2]
      out[row + x * 3 + 1] = rgb[p + 1]
      out[row + x * 3 + 2] = rgb[p]
    }
  }
  return out
}
export async function installerArt(folder) {
  const welcome = join(folder, 'ag-welcome.bmp'),
    header = join(folder, 'ag-header.bmp')
  // Three times the nominal MUI sizes. AspectFitHeight avoids stretching
  // the glyphs when localized dialogs have different aspect ratios.
  await writeFile(welcome, await bitmap(492, 942, mark(276, 246, 460, '#000')))
  await writeFile(header, await bitmap(450, 171, mark(151, 316, 85.5, '#000')))
  return ['/DAGWIZARD=' + welcome, '/DAGHEADER=' + header]
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv[2] !== '--refresh') throw Error('Use --refresh to regenerate both reviewed PNGs')
  await refresh()
}
