// The desktop Host owns this profile under its existing per-home lock.
// ConfigEditor, PluginManager and HMR all re-read bundle selection from
// disk. A launch-only layer disappears on the first unrelated edit. A
// command-line patch instead shadows the user's own preset permanently.
import { randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import {
  loadProfileDirectory,
  readProfileManifest,
  resolveBundleDir,
  writeProfileBundles
} from '@deepseek-ai/dsh-app-boot'
import { summaryPatches } from '../presets.mjs'

const web = '@deepseek-ai/dsh-web-app'
const name = '@getag/desktop-summary-defaults'
const file = 'defaults.patch.yml'
const identity =
  JSON.stringify({ name, private: true, version: '1.0.0', dsh: { bundle: { patch: file } } }) + '\n'
const conflict = () => Error('Unable to verify the desktop summary configuration')

function directory(path, create = false) {
  if (create && !lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw conflict()
  return path
}

function read(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw conflict()
  return readFileSync(path, 'utf8')
}

// The defaults contain full stock plugin declarations. Reject a name
// collision before registering anything. Publish only complete documents.
function publish(path, text) {
  const before = read(path)
  if (before === text) return
  const temp = path + '.' + randomUUID()
  writeFileSync(temp, text, { flag: 'wx', mode: 0o600, flush: true })
  try {
    if (read(path) !== before) throw conflict()
    renameSync(temp, path)
  } catch (error) {
    unlinkSync(temp)
    throw error
  }
}

export function desktopSummaryProfile(profile, providers, installAnchor) {
  const { dir } = profile
  const root = directory(dirname(dir))
  directory(dir)
  const manifestPath = join(dir, 'package.json')
  const before = read(manifestPath)
  const manifest = readProfileManifest('dsh', dir)
  const selected = manifest.dsh?.profile?.bundles
  if (
    !Array.isArray(selected) ||
    selected.filter(id => id === web).length !== 1 ||
    selected.filter(id => id === name).length > 1
  )
    throw conflict()
  if (selected.includes(name) && selected.indexOf(name) !== selected.indexOf(web) + 1) throw conflict()
  const stock = createRequire(installAnchor).resolve(web + '/package.json')
  if (profile.layers.find(layer => layer.packageName === web)?.packageDir !== dirname(stock)) throw conflict()
  const expected = summaryPatches(profile, providers)
  // The parent is private to this DSH_HOME. Keep AG's data outside the
  // profile's pnpm-managed dependencies, never in the DSH installation.
  const modules = directory(join(root, 'node_modules'), true)
  const scope = directory(join(modules, '@getag'), true)
  const path = join(scope, 'desktop-summary-defaults')
  const descriptor = join(path, 'package.json')
  if (lstatSync(path, { throwIfNoEntry: false })) {
    directory(path)
    if (read(descriptor) !== identity) throw conflict()
  } else {
    const temp = mkdtempSync(join(scope, '.summary-'))
    try {
      writeFileSync(join(temp, 'package.json'), identity, { mode: 0o600, flag: 'wx', flush: true })
      renameSync(temp, path)
    } catch (error) {
      const pending = join(temp, 'package.json')
      if (lstatSync(pending, { throwIfNoEntry: false })) unlinkSync(pending)
      rmdirSync(temp)
      throw error
    }
  }
  if (resolveBundleDir('dsh', name, installAnchor, dir) !== path) throw conflict()
  publish(join(path, file), JSON.stringify(expected) + '\n')
  if (!selected.includes(name)) {
    const bundles = [...selected]
    bundles.splice(bundles.indexOf(web) + 1, 0, name)
    // Use the official manifest writer on a sibling staging directory.
    // Preserve the rest of the project and don't overwrite a concurrent edit.
    const staging = mkdtempSync(join(dir, '.ag-summary-'))
    const next = join(staging, 'package.json')
    try {
      writeProfileBundles(staging, manifest, bundles)
      if (read(manifestPath) !== before) throw conflict()
      renameSync(next, manifestPath)
    } finally {
      if (lstatSync(next, { throwIfNoEntry: false })) unlinkSync(next)
      rmdirSync(staging)
    }
  }
  const current = loadProfileDirectory('dsh', dir, installAnchor)
  const at = current.layers.findIndex(row => row.packageName === web)
  const layer = current.layers[at + 1]
  if (
    at < 0 ||
    layer?.packageName !== name ||
    layer.packageDir !== path ||
    JSON.stringify(layer.patches) !== JSON.stringify(expected)
  )
    throw conflict()
  return current
}
