import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'

// Exercise only the production stamp function, with in-memory file contents.
// Loading the runtime entry point would also load the staging toolchain.
const source = readFileSync(new URL('../../scripts/runtime.mjs', import.meta.url), 'utf8')
const writer = source.match(/^export (function engineVersion\([\s\S]*?^})/m)[1]
const body = writer.replace(' = import.meta.url', '')
const script = new Script(body + '\nengineVersion(install, base, platform)')
const market = 'market-display.mjs'

function stamp(platform, display, install = 'install') {
  const reads = []
  const value = script.runInNewContext(
    {
      URL,
      base: 'file:///desktop/scripts/runtime.mjs',
      platform,
      install,
      sha: text => createHash('sha256').update(text).digest('hex'),
      readFileSync(url, encoding) {
        assert.equal(encoding, 'utf8')
        reads.push(url.pathname)
        return url.pathname === '/desktop/scripts/' + market ? display : url.pathname
      }
    },
    { timeout: 500 }
  )
  return { value, reads }
}

for (const platform of ['win32-x64', 'darwin-arm64']) {
  test(platform + ' invalidates engine-version on a market display edit alone', () => {
    const before = stamp(platform, 'original')
    const after = stamp(platform, 'changed')
    assert.notEqual(after.value, before.value)
    assert.deepEqual(after.reads, before.reads)
    assert.equal(before.reads.length, 31)
    assert.deepEqual(before.reads.slice(9, 11), [
      '/desktop/scripts/indicator-ui.mjs',
      '/desktop/src/turn-activity.ts'
    ])
    assert.deepEqual(before.reads.slice(23, 26), [
      '/desktop/src/approval.ts',
      '/desktop/assets/strike.ts',
      '/desktop/assets/strike-icons.json'
    ])
    assert.equal(before.reads[29], '/desktop/scripts/' + market)
    assert.equal(before.reads[30], '/desktop/scripts/project-directory.mjs')
    assert.equal(new Set(before.reads).size, before.reads.length)
    assert.deepEqual(stamp(platform, 'original'), before)
    assert.notEqual(stamp(platform, 'original', 'other install').value, before.value)
  })
}
