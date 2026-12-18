// Only use screenshots from this build's verified, paired release inventory.
// No network, package mutation or credentials. Consumers only need the HTML file.
import { readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const desktop = join(import.meta.dirname, '..')
export const { version } = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
assert.match(version, /^\d+\.\d+\.\d+$/)
const release = join(desktop, '../output/AG-Desktop-' + version)
const hashes = new Map(
  readFileSync(join(release, 'SHA256SUMS'), 'utf8')
    .trim()
    .split(/\r?\n/)
    .map(line => [line.slice(66), line.slice(0, 64)])
)
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const read = file => {
  const path = join(release, file)
  assert.equal(realpathSync(path), path)
  const bytes = readFileSync(path)
  assert.equal(sha(bytes), hashes.get(file), file)
  return bytes
}
const inventory = JSON.parse(read('evidence/cross-platform.json'))
assert.ok(
  inventory.version === version && inventory.service?.isolated && inventory.service.paidRequests === 0
)

export function releaseImage(platform, name) {
  assert.ok(['native', 'mac'].includes(platform) && /^[a-z0-9-]+$/.test(name))
  const base = platform === 'native' && name.startsWith('service-') ? '' : platform + '/'
  const bytes = read('evidence/' + base + name + '.png')
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  return 'data:image/png;base64,' + bytes.toString('base64')
}

export function writeGuide(suffix, guide, count) {
  assert.ok(['start', 'sessions'].includes(suffix))
  assert.doesNotMatch(guide, /__(SHOTS|VERSION|CSV|PAGES|ENGLISH)__|(?:src|href)=["'](?:file|https?):/i)
  const path = release + '-' + suffix + '.html'
  assert.equal(realpathSync(dirname(path)), dirname(path))
  if (existsSync(path)) assert.equal(realpathSync(path), path)
  writeFileSync(path, guide, 'utf8')
  assert.equal(readFileSync(path, 'utf8'), guide)
  console.log('Guide', suffix, version, count, 'screens', Buffer.byteLength(guide), 'bytes', sha(guide))
}
