import assert from 'node:assert/strict'
import test from 'node:test'
import { installerPlan } from '../../scripts/installer-plan.mjs'

const file = (name, mib = 0) => ({ name, bytes: mib * 1024 ** 2, sha256: 'a'.repeat(64) })
const measured = entries => installerPlan(entries, false, { progress: true }).include
const lines = (text, macro) =>
  text
    .split('!macro ' + macro)[1]
    .split('!macroend')[0]
    .split('\r\n')
    .slice(1)
    .map(line => line.trim())
    .filter(Boolean)

// Inspect the actual generated NSIS instructions, including both expansions
// of the shared verification walk. No measurement may precede its error jump.
function reports(text, verify) {
  const code = lines(text, verify ? 'AGVerify' : 'AGExtract')
  const checkpoints = []
  let completed = 0
  for (const [i, op] of code.entries()) {
    if (verify ? op === 'Call ${PREFIX}AGFile' : op.startsWith('File ')) {
      assert.equal(code[i + 1], verify ? 'IfErrors ${FAILURE}' : 'IfErrors writeFailed')
      completed++
    }
    if (!op.startsWith('!insertmacro AGCheckpoint ')) continue
    if (verify) {
      assert.equal(code[i - 1], '!if "${PREFIX}" == ""')
      assert.equal(code[i + 1], '!endif')
    }
    if (completed)
      assert.equal(code[i - (verify ? 2 : 1)], verify ? 'IfErrors ${FAILURE}' : 'IfErrors writeFailed')
    const [count, next] = op.split(' ').slice(2).map(Number)
    assert.equal(count, completed)
    assert.ok(!checkpoints.length || count > checkpoints.at(-1)[0])
    checkpoints.push([count, next])
  }
  assert.deepEqual(checkpoints.at(-1), [completed, 0])
  return checkpoints
}

test('folder grouping and digest order report the correct next large file, excluding directories', () => {
  const entries = [{ name: 'dir', sha256: null }, file('dir\\large', 65), file('root'), file('dir\\b')]
  const text = measured(entries)
  assert.ok(text.includes('!define AG_FILE_TOTAL 3\r\n'))
  assert.deepEqual(reports(text, false), [
    [0, 0],
    [1, 65],
    [2, 0],
    [3, 0]
  ])
  assert.deepEqual(reports(text, true), [
    [0, 65],
    [1, 0],
    [2, 0],
    [3, 0]
  ])
  const plain = installerPlan(entries, false, { progress: false }).include
  const stripped = text
    .replace(/^!define AG_FILE_TOTAL \d+\r\n/m, '')
    .replace(/^  !if "\$\{PREFIX\}" == ""\r\n  !insertmacro AGCheckpoint \d+ \d+\r\n  !endif\r\n/gm, '')
    .replace(/^  !insertmacro AGCheckpoint \d+ \d+\r\n/gm, '')
  assert.equal(stripped, plain)
})

test('a single large file starts at zero and the final file always gets a report', () => {
  for (const verify of [false, true]) {
    assert.deepEqual(reports(measured([file('large', 128)]), verify), [
      [0, 128],
      [1, 0]
    ])
  }
})

test('P87-sized synthetic inventory has bounded reports and holds the count during large files', () => {
  const count = 24215
  const text = measured(Array.from({ length: count }, (_, i) => file('item' + i, i === 331 ? 208 : 0)))
  for (const verify of [false, true]) {
    const points = reports(text, verify)
    assert.ok(points.length <= 384 + 3 + 2 * 32)
    assert.deepEqual(points.slice(0, 3), [
      [0, 0],
      [1, 0],
      [64, 0]
    ])
    const large = points.findIndex(([, size]) => size === 208)
    assert.deepEqual(points.slice(large, large + 2), [
      [331, 208],
      [332, 0]
    ])
    assert.deepEqual(points.at(-1), [count, 0])
  }
})
