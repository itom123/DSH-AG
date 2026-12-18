// Test-only: stage an isolated copy of the AG browser runtime from this
// checkout, for the stock-vs-AG parity probes. It never touches the release
// output, the pristine install, the dependency folders or any profile.
//
//   node tests/lab/parity-stage.mjs --out <new folder> [--official <pristine install>]
//
// It mirrors the browser-relevant steps of scripts/runtime.mjs stageRuntime()
// and calls the product's own functions for every patch (uiCopy, presetDefaults,
// stageGuides, stageDescriptions, adaptVoiceCopy, stageMediaChoice). Not staged, because they need network access,
// compilers or multi-gigabyte payloads and play no part in the browser probes:
// the Office primary runtime, the speech models and helper, the Computer Use
// native build, and the Node licence file. The manifest records this.
//
// Inputs that must already exist, as for the packaged build:
//   runtime/desktop-host.mjs and runtime/ag-ui/client.js   node scripts/bridges.mjs, node scripts/identity.mjs
//   <official>                                              the pristine --prod install (.tmp-runtime)
//   node_modules/node-win-x64/bin/node.exe                  the pinned Windows Node
import { adaptVoiceCopy } from '../../scripts/voice-copy.mjs'
import { stageMediaChoice } from '../../scripts/media-choice.mjs'
import { configuration as voiceBundles, voiceDefaults } from '../../scripts/voice-assets.mjs'
import { stageDescriptions, stageGuides } from '../../scripts/plugin-guides.mjs'
import { policy } from '../../scripts/parity/runtime-inputs.mjs'
import { presetDefaults } from '../../scripts/preset-defaults.mjs'
import { uiCopy } from '../../scripts/ui-copy.mjs'
import { checkFresh, describeRuntime, digestSet, gitState, listFiles, stampFor } from './parity-runtime.mjs'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const desktop = resolve(import.meta.dirname, '../..')

// The pristine install's files that scripts/runtime.mjs does not ship.
export function shipsFromInstall(rel, item) {
  if (/^node_modules\/node-win-x64(?:\/|$)/.test(rel)) return false
  if (/^node_modules\/(?:\.bin|\.pnpm)(?:\/|$)/.test(rel)) return false
  if (/^node_modules\/@deepseek-ai\/[^/]+\/src$/.test(rel)) return false
  if (item.isDirectory()) return !/^(?:__tests__|test|tests|coverage|\.github|examples)$/.test(item.name)
  return (
    !/(\.map|\.d\.[cm]?ts|\.tsbuildinfo|\.log|\.pdb)$/i.test(item.name) &&
    !/^(?:\.modules\.yaml|\.pnpm-workspace-state-v1\.json|\.env.*|\.npmrc)$/i.test(item.name)
  )
}

function copyTree(from, to, keep, rel = '') {
  mkdirSync(to, { recursive: true })
  for (const item of readdirSync(from, { withFileTypes: true })) {
    const next = rel ? rel + '/' + item.name : item.name
    if (!keep(next, item)) continue
    if (item.isSymbolicLink()) throw Error('Unexpected symbolic link in staging inputs at ' + next)
    if (item.isDirectory()) copyTree(join(from, item.name), join(to, item.name), keep, next)
    else copyFileSync(join(from, item.name), join(to, item.name))
  }
}

export async function stageBrowserRuntime({ out, official, log = () => {} }) {
  assert.equal(process.platform + '-' + process.arch, 'win32-x64', 'The browser stage is Windows x64 only')
  out = resolve(out)
  official = realpathSync(official)
  assert.ok(isAbsolutePath(out), 'Use an absolute --out')
  if (existsSync(out) && readdirSync(out).length) throw Error('Choose a new, empty staging folder: ' + out)
  mkdirSync(out, { recursive: true })
  assert.equal(
    realpathSync(out).toLowerCase(),
    out.toLowerCase(),
    'The staging folder must not pass through a link'
  )
  const target = join(out, 'runtime')
  mkdirSync(target)
  const head = gitState(desktop)
  assert.deepEqual(head.productChanges, [], 'Stage only from committed product files')
  for (const name of ['desktop-host.mjs', 'ag-ui/client.js'])
    assert.ok(existsSync(join(desktop, 'runtime', name)), 'Build runtime/' + name + ' first')

  const started = Date.now()
  for (const name of policy.adapters.top) copyFileSync(join(desktop, 'runtime', name), join(target, name))
  copyTree(join(desktop, 'runtime', 'ag-ui'), join(target, 'ag-ui'), () => true)
  copyFileSync(join(desktop, 'node_modules/node-win-x64/bin/node.exe'), join(target, 'node.exe'))
  log('host files, AG plugin and node.exe copied')

  // The pristine install, minus what the release build leaves out.
  copyTree(join(official, 'node_modules'), join(target, 'node_modules'), (rel, item) =>
    shipsFromInstall('node_modules/' + rel, item)
  )
  log('node_modules copied', Math.round((Date.now() - started) / 1000) + ' s')
  const stamp = stampFor(official, desktop)
  writeFileSync(join(target, 'engine-version'), stamp)

  presetDefaults(official, target, true)
  const patches = uiCopy(official, target, true)
  // stageVoice() minus the speech assets: the two bundles' client copy and defaults.
  const scoped = 'node_modules/@deepseek-ai'
  for (const [key, bundle] of Object.entries(voiceBundles)) {
    await adaptVoiceCopy(join(official, scoped), join(target, scoped), key, bundle.bundle)
    const relative = join(scoped, bundle.bundle, 'cordis.patch.yml')
    const original = await readFile(join(official, relative))
    const updated = voiceDefaults(key, original)
    const file = join(target, relative)
    const existing = await readFile(file)
    if (existing.toString('utf8') === updated) continue
    assert.ok(existing.equals(original), 'Unexpected staged voice bundle')
    await writeFile(file, updated)
  }
  await stageMediaChoice(join(official, scoped), join(target, scoped))
  await stageGuides(official, target)
  await stageDescriptions(official, target)
  log('patches applied')

  const files = listFiles(target)
  let bytes = 0
  for (const rel of files) bytes += statSync(join(target, rel)).size
  const full = digestSet(target, files)
  const fresh = await checkFresh(target, { official })
  const manifest = {
    schema: 1,
    builtFrom: head.head,
    builtAt: new Date().toISOString(),
    stagedWith: 'tests/lab/parity-stage.mjs',
    officialFingerprint: readFileSync(join(official, '.fingerprint'), 'utf8'),
    engineVersion: stamp,
    clientPatches: patches,
    tree: { files: files.length, bytes, sha256: full.aggregate },
    notStaged: [
      'primary-runtime (Office, Python, workspace-dependency payload)',
      'speech (models and AGSpeech helper)',
      'Computer Use native build and ag-computer-use.json',
      'Node-LICENSE.txt'
    ],
    fresh: { ok: fresh.ok, problems: fresh.problems }
  }
  assert.ok(fresh.ok, 'The new stage is not fresh: ' + fresh.problems.join('; '))
  writeFileSync(join(out, 'stage-manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  return {
    target,
    manifest,
    identity: describeRuntime(target, { role: 'after', official, fresh, stage: manifest })
  }
}

function isAbsolutePath(path) {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = name => {
    const at = process.argv.indexOf('--' + name)
    return at > 0 ? process.argv[at + 1] : undefined
  }
  const out = arg('out')
  if (!out)
    throw Error('Usage: node tests/lab/parity-stage.mjs --out <new folder> [--official <pristine install>]')
  const result = await stageBrowserRuntime({
    out,
    official: arg('official') ?? join(desktop, '.tmp-runtime'),
    log: (...parts) => console.log('stage:', ...parts)
  })
  console.log('Staged', result.manifest.tree.files, 'files', result.manifest.tree.bytes, 'bytes')
  console.log('engine-version', result.manifest.engineVersion)
  console.log('tree sha256', result.manifest.tree.sha256)
  console.log('browser set sha256', result.identity.browserSet.aggregate)
}
