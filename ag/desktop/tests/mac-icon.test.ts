import assert from 'node:assert/strict'
import test from 'node:test'

const { verifyIcon } = await import(new URL('../scripts/verify-mac.mjs', import.meta.url).href)

// Structure-only fixtures. The release gate also checks the actual app and archive.
function container(...types: string[]) {
  const parts = types.map(key => {
    const chunk = Buffer.alloc(key === 'ic10' ? 2048 : 24)
    chunk.write(key)
    chunk.writeUInt32BE(chunk.length, 4)
    if (['ic04', 'ic05'].includes(key)) chunk.write('ARGB', 8)
    return chunk
  })
  const icon = Buffer.concat([Buffer.alloc(8), ...parts])
  icon.write('icns')
  icon.writeUInt32BE(icon.length, 4)
  return icon
}

test('Mac icon verifier accepts iconutil ARGB, PNG and planar slots and preserves evidence order', () => {
  for (const types of [
    ['ic12', 'ic07', 'ic13', 'ic08', 'ic04', 'ic14', 'ic09', 'ic05', 'ic10', 'ic11', 'info'],
    ['ic04', 'ic05', 'ic10'],
    ['icp4', 'icp5', 'ic10'],
    ['is32', 'il32', 'ic10'],
    ['icp4', 'ic11', 'ic10']
  ]) {
    assert.deepEqual(verifyIcon(container(...types)), types)
  }
})

test('Mac icon verifier rejects missing sizes, false ARGB tags and broken containers', () => {
  assert.throws(() => verifyIcon(container('ic05', 'ic10')), /16px/)
  assert.throws(() => verifyIcon(container('ic04', 'ic10')), /32px/)
  assert.throws(() => verifyIcon(container('ic04', 'ic05')), /1024px/)
  for (const offset of [0, 4, 12, 16, 40]) {
    const bad = container('ic04', 'ic05', 'ic10')
    bad.writeUInt32BE(0, offset)
    assert.throws(() => verifyIcon(bad))
  }
})
