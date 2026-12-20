// Dev-tier VI capture driver. Runs the locally built Personal review entry in the
// lab's isolated Electron (tests/lab/electron-native.mjs --vi) and checks every
// receipt it wrote. The output is development evidence only; packaged gates
// refuse it (scripts/evidence-tier.mjs).
//
//   node tests/lab/vi-dev.mjs --out <new empty directory> [--chinese]
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { readDevReceipt } from '../../scripts/dev-evidence.mjs'

const args = process.argv.slice(2)
const value = flag => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
const out = value('--out')
assert.ok(out && isAbsolute(out), 'Pass --out with a new absolute directory')
const screens = value('--screens') ?? 'vi'
assert.equal(screens, 'vi', 'The dev tier captures the VI matrix (tests/lab/vi-screens.mjs)')
for (const name of ['AG_SHIPPED', 'AG_SCREEN_FIXTURE', 'AG_SCREEN_BUILD_SHA256', 'AG_QA_ELECTRON'])
  assert.equal(process.env[name], undefined, name + ' belongs to packaged evidence')
await mkdir(out, { recursive: true })
const output = await realpath(out)
assert.deepEqual(await readdir(output), [], 'The output directory must be new or empty')
const desktop = resolve(import.meta.dirname, '../..')
const child = spawn(
  process.execPath,
  ['tests/lab/electron-native.mjs', '--vi', ...(args.includes('--chinese') ? [] : ['--english'])],
  {
    cwd: desktop,
    windowsHide: true,
    stdio: 'inherit',
    env: { ...process.env, AG_DEV_EVIDENCE: '1', AG_DEV_EVIDENCE_OUT: output }
  }
)
const result = await new Promise(done => {
  child.once('error', error => done({ error }))
  child.once('exit', (code, signal) => done({ code, signal }))
})
if (result.error) throw result.error
assert.equal(result.code, 0, `Dev evidence capture failed (${result.signal ?? result.code})`)
const files = await readdir(output)
const receipts = files.filter(name => name.endsWith('.json') && name !== 'vi-matrix.json')
assert.ok(receipts.length > 0, 'No dev receipts were written')
for (const name of receipts) {
  const receipt = readDevReceipt(join(output, name))
  const png = await readFile(join(output, name.replace(/\.json$/, '.png')))
  assert.equal(createHash('sha256').update(png).digest('hex'), receipt.pngSHA256, name)
}
assert.equal(files.filter(name => name.endsWith('.png')).length, receipts.length, 'Every PNG needs a receipt')
const matrix = JSON.parse(await readFile(join(output, 'vi-matrix.json'), 'utf8'))
console.log(
  `Wrote ${receipts.length} dev receipts to ${output}; ${matrix.unreachable.length} unreachable (vi-matrix.json)`
)
