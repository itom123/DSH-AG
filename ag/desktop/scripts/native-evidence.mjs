import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { root, output, sha } from './runtime.mjs'
import { packageText, policy } from './parity/runtime-inputs.mjs'

export const frameScales = [100, 125, 150, 175, 200]
export const windows = join(output, 'Windows', 'AG Desktop')
export const resources = join(windows, 'resources')
export const runtime = join(resources, 'runtime')
export const evidence = join(output, 'evidence')
export const native = join(evidence, 'native')
export const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
export const digest = file => sha(readFileSync(file))
export const compiled = [
  'host.mjs',
  'startup-recovery.mjs',
  'paused-config.mjs',
  'worker.mjs',
  'ask.mjs',
  'plugin-consent.mjs',
  'draft.mjs',
  'paths.mjs',
  'presets.mjs',
  'desktop-host.mjs',
  'ag-ui/index.mjs',
  'ag-ui/web-search.mjs',
  'ag-ui/quit-inspection.mjs',
  'ag-ui/package.json',
  'ag-ui/gateway.mjs',
  'ag-ui/summary-profile.mjs',
  'ag-ui/fork-save.mjs',
  'ag-ui/links.mjs',
  'ag-ui/tools.mjs',
  'ag-ui/instructions.mjs',
  'ag-ui/held-input.mjs',
  'ag-ui/managed.mjs',
  'ag-ui/mcp-channel.d.mts',
  'ag-ui/mcp-channel.mjs',
  'ag-ui/mcp-credentials.mjs',
  'ag-ui/retry.mjs',
  'ag-ui/workflows.mjs',
  'ag-ui/images.mjs',
  'ag-ui/picture-intent.mjs',
  'ag-ui/history-worker.mjs',
  'ag-ui/history-text.mjs',
  'ag-ui/local-history.mjs',
  'ag-ui/import-session.mjs',
  'ag-ui/speech.mjs',
  'ag-ui/client.js'
]

// uiCopy writes these before the presentation clients. Keep the production
// stock readback separate from both the patched index and the client receipt.
const hosts = ['dsh-mcp-client', 'dsh-session-auto-resume', 'dsh-experimental-speech-to-text']
// Source observations at suite time. The origin gate separately binds the
// complete Git export, generated files and actual build on each builder.
export const reviewedSources = [
  'src/native/recovery.jsx',
  'src/native/library.jsx',
  'src/en.json',
  'src/main/client.ts',
  'scripts/session-guide.mjs'
]

const directoryController = 'dsh-api-session-controller'
export function featurePaths(p) {
  const text = packageText(p)
  const stock = p.runtimeInputs.stockInputs
  assert.equal(text.length, 88, 'Staged package text')
  assert.equal(stock.length, 16, 'Unchanged runtime inputs')
  // Bind group and order before Object.fromEntries can hide duplicates.
  const inventory = [...text.map(m => [m.group, m.path]), ...stock.map(m => ['same', m.path])]
  assert.equal(
    sha(JSON.stringify(inventory)),
    '452c1b9ac769ebac02b33b4fa4a120a87075ef36bf954dc1b370d6abf562212d',
    'Runtime feature inventory'
  )
  assert.deepEqual(
    text.filter(m => m.presentation).map(m => m.path),
    text.slice(0, 19).map(m => m.path),
    'Presentation inventory'
  )
  assert.deepEqual(
    [text[19], text[20], text[22]].map(m => [m.group, m.path]),
    hosts.map(name => ['host', '@deepseek-ai/' + name + '/lib/index.js']),
    'Host inventory'
  )
  assert.equal(
    text[21].path,
    '@deepseek-ai/dsh-api-session-controller/lib/index.js',
    'Directory Host inventory'
  )
  return [
    'ag-computer-use.json',
    'engine-version',
    ...inventory.map(([, path]) => 'node_modules/' + path),
    'speech/assets.json',
    'speech/AGSpeech.exe',
    'node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/cua-helper.json'
  ]
}

export function fingerprint() {
  const features = Object.fromEntries(featurePaths(policy).map(f => [f, digest(join(runtime, f))]))
  const hostPatch = name => {
    const path = 'node_modules/@deepseek-ai/' + name + '/lib/index.js'
    return { path, sourceSHA256: digest(join(root, '.tmp-runtime', path)), sha256: features[path] }
  }
  return {
    executable: digest(join(windows, 'AG Desktop.exe')),
    asar: digest(join(resources, 'app.asar')),
    node: digest(join(runtime, 'node.exe')),
    adapter: Object.fromEntries(compiled.map(f => [f, digest(join(runtime, f))])),
    features,
    hostPatches: hosts.map(hostPatch),
    projectDirectoryPatch: hostPatch(directoryController),
    reviewedSources: Object.fromEntries(reviewedSources.map(f => [f, digest(join(root, f))])),
    testEntry: digest(join(root, 'dist/main/review.mjs'))
  }
}
