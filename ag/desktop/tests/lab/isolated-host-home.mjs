import assert from 'node:assert/strict'
import * as files from 'node:fs/promises'
import { join } from 'node:path'

// Inspect only metadata. Opening a sibling lock can disturb a live reservation.
export async function isolatedHostHome(base, fs = files) {
  const directory = async path => {
    assert.ok(
      (await fs.lstat(path)).isDirectory() && (await fs.realpath(path)) === path,
      'Unexpected Host home'
    )
  }
  await directory(base)
  const entries = (await fs.readdir(base)).sort()
  const [id, host, main] = entries
  assert.ok(/^[0-9a-f]{64}$/.test(id), 'One isolated Host home')
  assert.ok(
    entries.length === 3 && host === id + '.host' && main === id + '.host-main-v1',
    'Unexpected Host home entries'
  )
  const home = join(base, id)
  await directory(home)
  for (const name of [host, main]) {
    const stat = await fs.lstat(join(base, name))
    assert.ok(stat.isFile() && stat.size === 0 && stat.nlink === 1, 'Unexpected profile lock')
  }
  return home
}
