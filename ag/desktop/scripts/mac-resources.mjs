// Apple silicon builds use the same release inputs as Windows. Validate the
// vendor-signed helper before staging it and never replace its signature.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
  chmodSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const command = (bin, args) => execFileSync(bin, args, { stdio: 'inherit', timeout: 180000 })
export function macNode(target) {
  const input = process.env.AG_MAC_NODE || process.execPath
  if (
    process.platform !== 'darwin' ||
    process.arch !== 'arm64' ||
    sha(input) !== '266dec4dce3a6cdcf5cdc38722a00cf5ae6a12cc51068d2a227655bbb75751ec'
  )
    throw Error('Build with the official Node v26.13.1 darwin-arm64 executable')
  const node = join(target, 'node')
  copyFileSync(input, node)
  chmodSync(node, 0o755)
  command(node, ['--version'])
}
export function verifyMacHelper(target) {
  const helper = join(target, 'node_modules/@deepseek-ai/dsh-cua-macos')
  const manifest = join(helper, 'cua-helper.json')
  // The lockfile's integrity hash fixes the package. Apple's signature check
  // below covers every file in the bundle the manifest names.
  const info = JSON.parse(readFileSync(manifest, 'utf8'))
  const hash = info.applications.find(x => x.architecture === 'arm64').bundle
  const app = join(helper, 'native/bin/darwin-arm64', hash, 'DSH Computer Use.app')
  if (!/^[a-f0-9]{64}$/.test(hash) || info.teamId !== 'NAN929V4UM' || realpathSync(app) !== app)
    throw Error('Unexpected Computer Use bundle')
  command('/usr/bin/codesign', [
    '--verify',
    '--strict',
    '--deep',
    '-R=anchor apple generic and certificate leaf[subject.OU] = "' + info.teamId + '"',
    app
  ])
  command('/usr/bin/lipo', [join(app, 'Contents/MacOS/dsh-cua-native'), '-verify_arch', 'arm64'])
  return { bundle: hash, team: info.teamId, version: info.version }
}

export function macComputerUse(target) {
  const helper = verifyMacHelper(target)
  const origin = join(target, 'node_modules/@deepseek-ai/dsh-cua-animations/native')
  const folder = join(origin, 'bin/darwin-arm64')
  const animator = join(folder, 'dsh-cua-animator')
  mkdirSync(folder, { recursive: true })
  if (realpathSync(folder) !== folder) throw Error('Unexpected output folder')
  // The Swift package manifest requires SwiftPM 6. The standalone target
  // has no third-party dependencies and also compiles with CLT Swift 5.10.
  const files = readdirSync(join(origin, 'macos'))
    .filter(x => x.endsWith('.swift'))
    .sort()
  if (files.length !== 8) throw Error('Review animator sources')
  command('/usr/bin/xcrun', [
    'swiftc',
    '-O',
    '-parse-as-library',
    '-swift-version',
    '5',
    '-target',
    'arm64-apple-macos14.0',
    '-module-name',
    'CuaAnimator',
    ...files.map(f => join(origin, 'macos', f)),
    '-o',
    animator
  ])
  command('/usr/bin/codesign', ['--force', '--timestamp=none', '--sign', '-', animator])
  const shader = join(origin, 'window-border')
  const source = readFileSync(join(shader, 'Border.metal'), 'utf8')
  if (!source.includes('#include "BorderColor.h"')) throw Error('Changed Metal source')
  writeFileSync(
    join(folder, 'WindowBorder.metal'),
    source.replace('#include "BorderColor.h"', () => readFileSync(join(shader, 'BorderColor.h'), 'utf8'))
  )
  const metadata = { platform: 'darwin-arm64', sha256: sha(animator) }
  writeFileSync(animator + '.json', JSON.stringify(metadata) + '\n')
  console.log('Apple silicon Computer Use verified', JSON.stringify({ helper, animator: metadata }))
}
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]))
  throw Error('Run the Mac packaging command')
