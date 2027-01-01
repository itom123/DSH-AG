import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const comparator = readFileSync(new URL('../scripts/compare-releases.py', import.meta.url), 'utf8')

test('native evidence and both release formats cover every copied adapter exactly once', async () => {
  const { compiled } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  const runtime = new URL('../runtime/', import.meta.url)
  // The two generated files may be absent before the first build.
  const copied = new Set([
    ...readdirSync(runtime).filter(name => name.endsWith('.mjs')),
    ...readdirSync(new URL('ag-ui/', runtime)).map(name => 'ag-ui/' + name),
    'desktop-host.mjs',
    'ag-ui/client.js'
  ])
  copied.delete('ag-ui/orchestra.mjs')
  const expected = [...copied].sort()
  assert.equal(expected.length, 35)
  assert.deepEqual([...compiled].sort(), expected)
})

test('release evidence rejects a missing or un-inventoried runtime adapter', async () => {
  const { compiled } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  const runtime = new URL('../runtime/', import.meta.url)
  const inventory = [
    ...readdirSync(runtime).filter(name => name.endsWith('.mjs')),
    ...readdirSync(new URL('ag-ui/', runtime)).map(name => 'ag-ui/' + name),
    'desktop-host.mjs',
    'ag-ui/client.js'
  ]
    .filter(name => name !== 'ag-ui/orchestra.mjs')
    .sort()
  assert.throws(
    () =>
      assert.deepEqual(
        [...compiled].sort(),
        inventory.filter(name => name !== 'ag-ui/gateway.mjs')
      ),
    /deep-equal/
  )
  assert.throws(() => assert.deepEqual([...compiled, 'ag-ui/orchestra.mjs'].sort(), inventory), /deep-equal/)
})

test('the source receipts name files in this tree', async () => {
  const { reviewedSources } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  const root = new URL('../', import.meta.url)
  assert.equal(new Set(reviewedSources).size, 5)
  for (const name of reviewedSources) assert.ok(existsSync(new URL(name, root)), name)
})

// The comparison used to carry a hash for every DSH file AG rewrote. DSH ships
// unmodified, so a literal hash there means something is being edited again.
test('the release comparison takes its expectations from the tree and carries no pinned hashes', () => {
  assert.doesNotMatch(comparator, /\b[a-f0-9]{40,}\b/)
  assert.match(comparator, /dsh-sources\.json/)
  assert.doesNotMatch(comparator, /hostPatches|projectDirectoryPatch|presentation/)
})
