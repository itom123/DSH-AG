import { includeRuntimeAsset, retireRuntimeAssets } from './runtime-assets.mjs'
import { prepareOffice, primary } from './primary.mjs'
import { stageVoice } from './voice-assets.mjs'
import { stageMediaChoice } from './media-choice.mjs'
import { presetDefaults } from './preset-defaults.mjs'
import { uiCopy, verifyClients } from './ui-copy.mjs'
import { stageProjectDirectory } from './project-directory.mjs'
import { macNode, macComputerUse } from './mac-resources.mjs'
import { stageComputerUse } from './cua-native.mjs'
import { stageDescriptions, stageGuides } from './plugin-guides.mjs'
import { createHash } from 'node:crypto'
import { installRuntime, windowsOffline } from './build-pnpm.mjs'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = resolve(import.meta.dirname, '..')
export const packageInfo = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
export const output = resolve(root, '../output/AG-Desktop-' + packageInfo.version)
const managedOutput = resolve(root, '../output/AG-Desktop-Managed-' + packageInfo.version)
// Build scripts only. No environment or application setting can select an edition.
export function packageTarget(args) {
  const employee = args.includes('--managed')
  if (employee && args.length !== 1) throw Error('Managed packages are customer only')
  if (!employee && args.some(arg => !['--review', '--test-inspector'].includes(arg)))
    throw Error('Unknown package option')
  return {
    employee,
    output: employee ? managedOutput : output,
    stage: join(root, employee ? '.tmp-build/managed' : '.tmp-build'),
    icon: employee ? 'ag-employee.ico' : 'ag.ico',
    prefix: employee ? 'AG-Desktop-Managed-' : 'AG-Desktop-'
  }
}
export const sha = value => createHash('sha256').update(value).digest('hex')
export function copy(from, to, filter = () => true) {
  mkdirSync(to, { recursive: true })
  for (const item of readdirSync(from, { withFileTypes: true })) {
    const path = join(from, item.name)
    if (!filter(path, item)) continue
    if (item.isSymbolicLink()) {
      // Only the two Python aliases in the pinned macOS runtime. Materialize
      // them as ordinary binaries, without following any other staged link.
      if (
        process.platform === 'darwin' &&
        from === join(primary, 'dependencies/python/bin') &&
        ['python3', 'python'].includes(item.name) &&
        realpathSync(path) === join(from, 'python3.12')
      ) {
        copyFileSync(realpathSync(path), join(to, item.name))
        continue
      }
      throw Error('Unexpected symbolic link in package inputs at ' + path)
    }
    if (item.isDirectory()) copy(path, join(to, item.name), filter)
    else copyFileSync(path, join(to, item.name))
  }
}
const source = join(root, '.tmp-runtime')
const cache = join(root, '.tmp-build')

async function nodeLicense() {
  const version = packageInfo.optionalDependencies['node-win-x64']
  const file = join(cache, 'node.LICENSE')
  const expected = '8e603aa87c70d36e497004f0dec63111511cb61b7d65ace12e10ea791599286c'
  const cached = existsSync(file)
  if (!cached && windowsOffline()) throw Error('Offline build needs .tmp-build/node.LICENSE')
  const data = cached
    ? readFileSync(file)
    : Buffer.from(
        await (
          await fetch('https://raw.githubusercontent.com/nodejs/node/v' + version + '/LICENSE', {
            signal: AbortSignal.timeout(30000)
          })
        ).arrayBuffer()
      )
  if (sha(data) !== expected)
    throw Error('Node license check failed. Verify the exact release before continuing.')
  writeFileSync(file, data)
  return data
}

// Preserve the full official runtime, including its client modules, native
// terminal, connectors, optional plugins, Office and platform resources.
function selected(path, item) {
  const normalized = path.slice(source.length + 1).replaceAll('\\', '/')
  if (/^node_modules\/node-win-x64(?:\/|$)/.test(normalized)) return false
  if (/^node_modules\/(?:\.bin|\.pnpm)(?:\/|$)/.test(normalized)) return false
  if (/^node_modules\/@deepseek-ai\/[^/]+\/src$/.test(normalized)) return false
  if (
    process.platform === 'darwin' &&
    /^node_modules\/@deepseek-ai\/dsh-cua-macos\/native\/bin\/darwin-x64(?:\/|$)/.test(normalized)
  )
    return false
  if (process.platform === 'darwin' && item.isDirectory()) {
    // Some upstream distributions include inactive Linux, Intel and Windows
    // variants in the same package. Ship the verified Apple silicon ones.
    if (
      /^node_modules\/(?:node-pty|@deepseek-ai\/libreoffice-kit\/frame-forwarding)\/prebuilds\/[^/]+$/.test(
        normalized
      )
    )
      return item.name === 'darwin-arm64'
    if (/^node_modules\/pnpm\/dist\/node_modules\/@reflink\/reflink-[^/]+$/.test(normalized))
      return item.name === 'reflink-darwin-arm64'
  }
  if (item.isDirectory()) return !/^(?:__tests__|test|tests|coverage|\.github|examples)$/.test(item.name)
  return (
    !/(\.map|\.d\.[cm]?ts|\.tsbuildinfo|\.log|\.pdb)$/i.test(item.name) &&
    !/^(?:\.modules\.yaml|\.pnpm-workspace-state-v1\.json|\.env.*|\.npmrc)$/i.test(item.name)
  )
}

export async function stageRuntime(target, employee = false) {
  const allowed = employee
    ? [
        join(managedOutput, 'Windows', 'AG Desktop Managed', 'resources', 'runtime'),
        join(managedOutput, 'macOS', 'AG Desktop Managed.app', 'Contents', 'Resources', 'runtime')
      ]
    : [
        join(cache, 'runtime'),
        join(output, 'Local', 'app', 'resources', 'runtime'),
        join(output, 'Windows', 'AG Desktop', 'resources', 'runtime'),
        join(output, 'macOS', 'AG Desktop.app', 'Contents', 'Resources', 'runtime')
      ]
  if (!allowed.includes(target)) throw Error('Unrecognized runtime output')
  mkdirSync(cache, { recursive: true })
  await prepareOffice()
  installRuntime()
  mkdirSync(target, { recursive: true })
  if (realpathSync(target) !== target) throw Error('Unrecognized runtime output')
  // Do not package a superseded local development adapter when rebuilding.
  const stamp = join(target, 'engine-version')
  const legacy = join(target, 'permissions.mjs')
  if (existsSync(legacy)) {
    if (
      realpathSync(legacy) !== legacy ||
      !existsSync(stamp) ||
      !/^[a-f0-9]{64}$/.test(readFileSync(stamp, 'utf8'))
    )
      throw Error('Unrecognized previous package. Use a fresh staging directory.')
    rmSync(legacy)
  }
  for (const name of [
    'worker.mjs',
    'draft.mjs',
    'presets.mjs',
    'host.mjs',
    'startup-recovery.mjs',
    'paused-config.mjs',
    'ask.mjs',
    'plugin-consent.mjs',
    'paths.mjs',
    'desktop-host.mjs'
  ])
    copyFileSync(join(root, 'runtime', name), join(target, name))
  retireRuntimeAssets(target)
  copy(join(root, 'runtime', 'ag-ui'), join(target, 'ag-ui'), includeRuntimeAsset)
  copy(primary, join(target, 'primary-runtime'))
  if (process.platform === 'darwin') macNode(target)
  else copyFileSync(join(root, 'node_modules/node-win-x64/bin/node.exe'), join(target, 'node.exe'))
  writeFileSync(join(target, 'Node-LICENSE.txt'), await nodeLicense())
  await stageEngine(target, stamp, engineVersion(readFileSync(join(source, '.fingerprint'), 'utf8')))
}

// engine-version decides when node_modules is copied again from the install.
// It hashes the install fingerprint, then every local module or data file
// that the helpers writing into node_modules load, newline-joined in this
// order, then the platform their pinned patches render for. The parity
// auditor reads this literal list. Type-only imports never load, and
// primary.mjs only feeds primary-runtime. tests/engine-version.test.ts loads
// the helpers and fails on any module missing here.
export function engineVersion(
  install,
  base = import.meta.url,
  platform = process.platform + '-' + process.arch
) {
  return sha(
    install +
      [
        'runtime.mjs',
        'runtime-assets.mjs',
        'build-pnpm.mjs',
        'mac-resources.mjs',
        'cua-native.mjs',
        'cua-offline.mjs',
        'voice-assets.mjs',
        'preset-defaults.mjs',
        'ui-copy.mjs',
        'update-ui.mjs',
        'workbench-ui.mjs',
        'indicator-ui.mjs',
        '../src/turn-activity.ts',
        '../src/native/admission.mjs',
        '../src/native/admission-store.mjs',
        '../src/native/receipts.mjs',
        '../src/native/held-drafts.mjs',
        '../runtime/ag-ui/held-input.mjs',
        'plugin-state.mjs',
        'recovery.mjs',
        '../runtime/presets.mjs',
        'voice-copy.mjs',
        'media-choice.mjs',
        'plugin-guides.mjs',
        'approval-ui.mjs',
        '../src/approval.ts',
        '../assets/strike.ts',
        '../assets/strike-icons.json',
        '../src/i18n.ts',
        '../src/en.json',
        '../src/model-policy.ts',
        'market-display.mjs',
        'project-directory.mjs',
        '../src/native/viewport.mjs',
        '../src/model-options.ts'
      ]
        .map(file => readFileSync(new URL(file, base), 'utf8'))
        .join('\n') +
      '\n' +
      platform
  )
}

async function stageEngine(target, stamp, fingerprint) {
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== fingerprint) {
    const modules = join(target, 'node_modules')
    if (existsSync(modules)) {
      // Replace only a previous, stamped package output in our own staging tree.
      if (
        realpathSync(modules) !== modules ||
        !existsSync(stamp) ||
        !/^[a-f0-9]{64}$/.test(readFileSync(stamp, 'utf8'))
      ) {
        throw Error('Unrecognized runtime output. Choose a fresh staging directory.')
      }
      rmSync(modules, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
    }
    copy(join(source, 'node_modules'), join(target, 'node_modules'), selected)
    writeFileSync(stamp, fingerprint)
  }
  presetDefaults(source, target)
  stageProjectDirectory(source, target)
  uiCopy(source, target, true)
  await stageVoice(target)
  const vendor = 'node_modules/@deepseek-ai'
  await stageMediaChoice(join(source, vendor), join(target, vendor))
  await stageGuides(source, target)
  await stageDescriptions(source, target)
  if (process.platform === 'darwin') macComputerUse(target)
  else await stageComputerUse(target)
  const paths = []
  function visit(p) {
    for (const item of readdirSync(p, { withFileTypes: true })) {
      const path = join(p, item.name)
      if (item.isSymbolicLink()) throw Error('Staged link')
      if (item.isDirectory()) visit(path)
      else paths.push(path)
    }
  }
  visit(target)
  // Re-read final bytes after all transforms, on both packaging paths.
  verifyClients(target, paths)
  console.log(
    'Runtime',
    paths.length,
    'files, max path',
    paths.reduce((max, path) => Math.max(max, path.length), 0),
    basename(dirname(target))
  )
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await stageRuntime(join(cache, 'runtime'))
