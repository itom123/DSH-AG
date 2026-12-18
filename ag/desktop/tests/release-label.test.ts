import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { applicationVersion, buildMark } from '../src/main/release-label.ts'

test('the application manifest must match the packaged edition, even under a different Electron launcher', () => {
  const meta = { name: 'ag-desktop', version: '0.8.0', main: 'main/index.mjs' }
  for (const [name, review, employee] of [
    ['ag-desktop', false, false],
    ['ag-desktop-managed', false, true],
    ['ag-desktop-review', true, false]
  ] as const) {
    assert.equal(applicationVersion({ ...meta, name }, true, review, employee), meta.version)
    assert.equal(
      applicationVersion({ ...meta, name: 'electron', version: '45.7.0' }, true, review, employee),
      ''
    )
    assert.equal(applicationVersion(meta, false, review, employee), meta.version)
  }
  for (const other of [
    null,
    {},
    { ...meta, name: 'dsh' },
    { ...meta, main: 'lib/index.js' },
    { ...meta, version: 91 }
  ])
    assert.equal(applicationVersion(other, true, false, false), '')
  assert.equal(applicationVersion(meta, true, false, true), '')
})

test('display fingerprint covers the archive and the runtime stamp independently', () => {
  const a = '1'.repeat(64),
    b = '2'.repeat(64)
  assert.equal(
    buildMark(a, b),
    createHash('sha256')
      .update(a + '\n' + b)
      .digest('hex')
      .slice(0, 12)
  )
  assert.notEqual(buildMark(a, b), buildMark(a, a))
  assert.notEqual(buildMark(a, b), buildMark(b, b))
  assert.throws(() => buildMark(a, ''))
})
