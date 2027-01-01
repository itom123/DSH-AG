import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { root, output, sha } from './runtime.mjs'
import { adapters as compiled } from './build-checks.mjs'
import { stockDifferences } from './stock.mjs'

export const frameScales = [100, 125, 150, 175, 200]
export const windows = join(output, 'Windows', 'AG Desktop')
export const resources = join(windows, 'resources')
export const runtime = join(resources, 'runtime')
export const evidence = join(output, 'evidence')
export const native = join(evidence, 'native')
export const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
export const digest = file => sha(readFileSync(file))
// Source observations at suite time. The origin gate separately binds the
// complete Git export, generated files and actual build on each builder.
export const reviewedSources = [
  'src/native/recovery.jsx',
  'src/native/library.jsx',
  'src/en.json',
  'src/main/client.ts',
  'scripts/session-guide.mjs'
]

// Resources AG builds or installs beside the official packages.
export const features = [
  'ag-computer-use.json',
  'engine-version',
  'speech/assets.json',
  'speech/AGSpeech.exe',
  'node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/cua-helper.json'
]
export { compiled }

export function fingerprint() {
  const stock = stockDifferences(join(root, '.tmp-runtime'), runtime)
  if (stock.changed.length) throw Error('Staged DSH files differ: ' + stock.changed[0])
  return {
    executable: digest(join(windows, 'AG Desktop.exe')),
    asar: digest(join(resources, 'app.asar')),
    node: digest(join(runtime, 'node.exe')),
    adapter: Object.fromEntries(compiled.map(f => [f, digest(join(runtime, f))])),
    features: Object.fromEntries(features.map(f => [f, digest(join(runtime, f))])),
    officialFiles: stock.files,
    reviewedSources: Object.fromEntries(reviewedSources.map(f => [f, digest(join(root, f))])),
    testEntry: digest(join(root, 'dist/main/review.mjs'))
  }
}
