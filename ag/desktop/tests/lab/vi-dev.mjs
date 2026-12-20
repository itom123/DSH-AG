import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'

const args = process.argv.slice(2)
const outAt = args.indexOf('--out')
const output = resolve(outAt >= 0 ? args[outAt + 1] : resolve('.tmp-native', 'vi-dev'))
assert.ok(isAbsolute(output), 'The output directory must be absolute')
await mkdir(output, { recursive: true })
const screens = args.includes('--screens') ? args[args.indexOf('--screens') + 1] : 'hub'
assert.equal(screens, 'hub', 'The dev tier currently captures the hub screen set')
const child = spawn(process.execPath, ['tests/lab/electron-native.mjs', '--hub', '--english'], {
  cwd: resolve(import.meta.dirname, '../..'),
  windowsHide: true,
  stdio: 'inherit',
  env: {
    ...process.env,
    AG_DEV_EVIDENCE: '1',
    AG_DEV_EVIDENCE_OUT: output
  }
})
const result = await new Promise(resolveResult => {
  child.once('error', error => resolveResult({ error }))
  child.once('exit', (code, signal) => resolveResult({ code, signal }))
})
if (result.error) throw result.error
assert.equal(result.code, 0, `Dev evidence capture failed (${result.signal ?? result.code})`)
const files = (await readdir(output)).filter(name => name.endsWith('.json'))
assert.ok(files.length > 0, 'No dev receipts were written')
for (const name of files) {
  const receipt = JSON.parse(await readFile(resolve(output, name), 'utf8'))
  assert.equal(receipt.tier, 'dev', name)
}
console.log(`Wrote ${files.length} dev receipts to ${output}`)
