import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { releaseImage, version, writeGuide } from './guide-assets.mjs'
import { english } from './guide-en.mjs'

const csv = 'flower,items\norchid,17\niris,26\n'
const template = readFileSync(join(import.meta.dirname, 'guide.html'), 'utf8')
const photos = Array.from(template.matchAll(/data-photo="([a-z-]+)"/g), m => m[1])
assert.equal(photos.length, 6)
assert.equal(new Set(photos).size, photos.length)
assert.deepEqual(
  english.map(step => step.key),
  Array.from(template.matchAll(/data-key="([a-z]+)"/g), m => m[1])
)
for (const page of english) {
  assert.equal(page.body.length, 3)
  assert.ok(page.title && page.label && page.alt && page.body.every(s => s.length > 0))
  for (const field of page.body) assert.doesNotMatch(field.replace(/<\/?(?:b|code)>/g, ''), /[<>]/)
  photos.push(page.photo)
}
assert.equal(new Set(photos).size, 12)
const data = {}
for (const platform of ['native', 'mac']) {
  data[platform] = {}
  for (const name of photos) data[platform][name] = releaseImage(platform, name)
}
const guide = template
  .replace('__VERSION__', version)
  .replace('__ENGLISH__', () => JSON.stringify(english).replaceAll('<', '\\u003c'))
  .replace('__SHOTS__', () => JSON.stringify(data))
  .replace('__CSV__', 'data:text/csv;charset=utf-8;base64,' + Buffer.from(csv).toString('base64'))
writeGuide('start', guide, photos.length * 2)
