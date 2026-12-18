// Run directly with node repin.selftest.mjs. No stock installation or disk staging required.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareRenderings, copyProjectDirectoryHost, copyUiHosts } from './repin.mjs'

const hosts = [
  'dsh-mcp-client/lib/index.js',
  'dsh-mcp-account/lib/index.js',
  'dsh-session-auto-resume/lib/index.js',
  'dsh-plugin-manager/lib/index.js'
]

test('repin prepares exactly the four uiCopy Host targets in staging order, separate from client.js', () => {
  const copied = []
  copyUiHosts(rel => copied.push(rel.replaceAll('\\', '/')))
  assert.deepEqual(copied, hosts)
})

test('the project directory controller needs its own source, rendering and stage', () => {
  const rel = 'dsh-api-session-controller/lib/index.js'
  const copied = []
  copyProjectDirectoryHost(file => copied.push(file.replaceAll('\\', '/')))
  assert.deepEqual(copied, [rel])
  assert.throws(() => copyProjectDirectoryHost(() => { throw new Error('missing directory Host') }), /missing directory Host/)
  const path = '@deepseek-ai/' + rel
  const mods = [{ id: 'host:dsh-api-session-controller', group: 'host', path, stockSha: 'stock', agSha: 'fixed' }]
  const row = { path, stock: 'stock', ag: 'fixed' }
  const check = (rows, file) => compareRenderings({ mods }, rows, new Map([[path, file]])).problems
  assert.equal(check([row], 'fixed'), 0)
  assert.equal(check([], 'fixed'), 1)
  assert.equal(check([row], 'stock'), 1)
  assert.equal(check([{ ...row, stock: 'wrong' }], 'fixed'), 1)
})

test('a missing Host input stops population even when a client is available', () => {
  for (const [i, missing] of hosts.entries()) {
    const stock = new Set([...hosts, 'dsh-session-auto-resume/lib/client.js', 'dsh-client-ui-plugin-manager/lib/client.js'])
    stock.delete(missing)
    const copied = []
    const copy = rel => {
      const file = rel.replaceAll('\\', '/')
      if (!stock.has(file)) throw new Error('missing ' + file)
      copied.push(file)
    }
    assert.throws(() => copyUiHosts(copy), { message: 'missing ' + missing })
    assert.deepEqual(copied, hosts.slice(0, i))
  }
})

test('preparing a Host does not register its rendering or excuse wrong stock or extra files', () => {
  const mods = hosts.map((file, i) => ({
    id: 'host:' + file.split('/')[0], group: 'host', path: '@deepseek-ai/' + file,
    stockSha: 'stock-' + i, agSha: 'rendered-' + i
  }))
  const rows = []
  copyUiHosts(rel => {
    const file = rel.replaceAll('\\', '/')
    const i = hosts.indexOf(file)
    rows.push({ path: '@deepseek-ai/' + file, stock: 'stock-' + i, ag: 'rendered-' + i })
  })
  const check = (registered, renderings, path, status) => {
    const result = compareRenderings({ mods: registered }, renderings)
    assert.equal(result.problems, 1)
    assert.match(result.rows.find(row => row.path === path).status, status)
  }
  assert.equal(compareRenderings({ mods }, rows).problems, 0)
  for (const [i, row] of rows.entries()) {
    check(mods.filter((_, j) => i !== j), rows, row.path, /^UNREGISTERED:/)
    check(mods, rows.filter((_, j) => i !== j), row.path, /^NOT-RENDERED:/)
    check(mods, rows.with(i, { ...row, stock: 'wrong' }), row.path, /^STOCK-PIN-DIFFERS:/)
  }
  const extra = '@deepseek-ai/dsh-extra/lib/index.js'
  check(mods, [...rows, { path: extra, stock: 's', ag: 'a' }], extra, /^UNREGISTERED:/)
})
