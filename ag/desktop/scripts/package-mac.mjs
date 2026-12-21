// Build on Apple silicon with Xcode Command Line Tools and the pinned
// arm64 Node distribution. No launch, enrollment, Apple identity or upload.
import { execFileSync } from 'node:child_process'
import { basename, join } from 'node:path'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { desktopIdentity } from '../src/branding.ts'
import { runPnpm } from './build-pnpm.mjs'
import { prepareTextures } from './graphics.mjs'
import { helperSuffixes } from './mac-helpers.mjs'
import { harden, packAssets, packEntry } from './package-core.mjs'
import { packageTarget, root, packageInfo, stageRuntime, sha } from './runtime.mjs'
import { minimumMacOS, verifyApp } from './verify-mac.mjs'
if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('Package on an Apple silicon Mac')
const { employee, output, stage: build, prefix } = packageTarget(process.argv.slice(2))
const { display, internal: basenameApp, id } = desktopIdentity(false, employee)
if (
  packageInfo.displayName !== 'AG_>' ||
  packageInfo.productName !== 'AG Desktop' ||
  !/^\d+\.\d+\.\d+$/.test(packageInfo.version)
)
  throw Error('Check product metadata')
if (employee) runPnpm(root, ['run', 'build:managed'])
const dist = join(root, 'node_modules/electron/dist')
const platform = join(output, 'macOS')
const product = join(platform, basenameApp + '.app')
const contents = join(product, 'Contents'),
  frameworks = join(contents, 'Frameworks')
const resources = join(contents, 'Resources')
const executable = join(contents, 'MacOS', basenameApp)
const run = (tool, args, opts = {}) =>
  execFileSync('/usr/bin/' + tool, args, { stdio: ['pipe', 'pipe', 'inherit'], timeout: 150000, ...opts })
const sign = path => run('codesign', ['--force', '--timestamp=none', '--sign', '-', path])
const metadata = (folder, edit) => {
  const path = join(folder, 'Info.plist')
  if (realpathSync(path) !== path) throw Error('Unexpected property list')
  const content = JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', path]))
  edit(content)
  writeFileSync(path, run('plutil', ['-convert', 'xml1', '-o', '-', '-'], { input: JSON.stringify(content) }))
}
const buildIcon = () => {
  const master = join(root, employee ? 'dist/managed/main/ag.png' : 'dist/main/ag.png')
  // This canonical ICNS was independently verified against the same committed
  // PNG in macpersonal204. Avoid ImageIO services in a headless sandbox.
  const icon = join(root, 'assets/ag.icns')
  if (
    sha(readFileSync(master)) !== '485caac06c6396dd311e2a1bbb67cb2a84dfe5a7b4288dc3d11f0039d0f3bac3' ||
    sha(readFileSync(icon)) !== 'c4a5225f9515eed202dcf1e4da6875cb0cf2a4e895280f69987cd513b30ac490'
  )
    throw Error('Review canonical Mac icon and source PNG')
  copyFileSync(icon, join(resources, 'AG.icns'))
}
await prepareTextures()
mkdirSync(build, { recursive: true })
mkdirSync(platform, { recursive: true })
if (realpathSync(platform) !== platform || realpathSync(build) !== build)
  throw Error('Unexpected Mac staging directory')
const marker = join(platform, employee ? '.ag-managed-staging' : '.ag-staging')
if (existsSync(product)) {
  if (
    realpathSync(product) !== product ||
    lstatSync(product).isSymbolicLink() ||
    !existsSync(marker) ||
    realpathSync(marker) !== marker ||
    readFileSync(marker, 'utf8') !== id + ' ' + packageInfo.version + '\n'
  )
    throw Error('Output is not an AG build directory')
  rmSync(product, { recursive: true })
}
if (existsSync(marker) && realpathSync(marker) !== marker) throw Error('Unexpected build record')
writeFileSync(marker, id + ' ' + packageInfo.version + '\n')
run('ditto', ['--norsrc', '--noextattr', join(dist, 'Electron.app'), product])
for (const path of [product, contents, frameworks, resources, join(contents, 'MacOS')])
  if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) throw Error('Unexpected Electron bundle')
for (const file of ['default_app.asar', 'electron.icns']) rmSync(join(resources, file))
renameSync(join(contents, 'MacOS', 'Electron'), executable)
const integrity = await packEntry(resources, basenameApp, false, employee)
const notices = join(resources, 'licenses')
packAssets(resources, notices)
for (const file of ['LICENSE', 'LICENSES.chromium.html'])
  copyFileSync(join(dist, file), join(notices, 'Electron-' + file))
buildIcon()
metadata(contents, info => {
  if (info.CFBundleIdentifier !== 'com.github.Electron' || info.LSUIElement || info.LSBackgroundOnly)
    throw Error('Unexpected application template')
  for (const key of Object.keys(info)) if (key.endsWith('UsageDescription')) delete info[key]
  // Only the static AG.icns should identify this bundle outside the
  // running Dock. A template asset catalog must never override that file.
  delete info.CFBundleIconName
  delete info.CFBundleIcons
  Object.assign(info, {
    CFBundleDisplayName: display,
    // Electron uses this name to find the renamed helper before it loads app.asar.
    CFBundleName: basenameApp,
    CFBundleExecutable: basenameApp,
    CFBundleIdentifier: id,
    CFBundleShortVersionString: packageInfo.version,
    CFBundleVersion: packageInfo.version,
    CFBundleIconFile: 'AG.icns',
    LSMinimumSystemVersion: minimumMacOS,
    LSApplicationCategoryType: 'public.app-category.productivity',
    CFBundleDevelopmentRegion: 'en',
    NSMicrophoneUsageDescription:
      'AG_> uses the microphone to check input levels and take dictation. Recognition runs on this Mac by default.',
    ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash: integrity } }
  })
})
// Localise the OS-owned consent sheet without requesting microphone access.
for (const [locale, reason] of Object.entries({
  en: 'AG_> uses the microphone to check input levels and take dictation. Recognition runs on this Mac by default.',
  'zh-Hans': '语音输入需要麦克风来显示音量和听写。默认在本机离线识别。'
})) {
  const folder = join(resources, locale + '.lproj')
  mkdirSync(folder, { recursive: true })
  const strings = join(folder, 'InfoPlist.strings')
  if (realpathSync(folder) !== folder) throw Error('Unexpected locale folder')
  const previous = existsSync(strings)
    ? JSON.parse(
        execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', strings], { encoding: 'utf8' })
      )
    : {}
  if (existsSync(strings) && realpathSync(strings) !== strings) throw Error('Unexpected locale resource')
  writeFileSync(
    strings,
    JSON.stringify({
      ...previous,
      CFBundleName: basenameApp,
      CFBundleDisplayName: display,
      NSMicrophoneUsageDescription: reason
    })
  )
  execFileSync('/usr/bin/plutil', ['-convert', 'binary1', strings])
}
for (const suffix of helperSuffixes) {
  const old = 'Electron Helper' + suffix,
    fresh = basenameApp + ' Helper' + suffix,
    label = display + ' Helper' + suffix
  const source = join(frameworks, old + '.app'),
    target = join(frameworks, fresh + '.app')
  if (realpathSync(source) !== source) throw Error('Unexpected helper bundle')
  renameSync(source, target)
  const folder = join(target, 'Contents')
  renameSync(join(folder, 'MacOS', old), join(folder, 'MacOS', fresh))
  metadata(folder, info =>
    Object.assign(info, {
      CFBundleName: fresh,
      CFBundleExecutable: fresh,
      CFBundleDisplayName: label,
      CFBundleIdentifier: id + '.helper' + (suffix ? '.' + suffix.slice(2, -1).toLowerCase() : ''),
      CFBundleShortVersionString: packageInfo.version,
      CFBundleVersion: packageInfo.version
    })
  )
  sign(target)
}
// Never deep-sign Resources. Preserve the official Computer Use app's
// Apple signature and the exact published model, Node and Python hashes.
await harden(product)
for (const name of readdirSync(frameworks).filter(name => name.endsWith('.framework'))) {
  const framework = join(frameworks, name)
  const version = realpathSync(join(framework, 'Versions/Current'))
  if (!version.startsWith(framework + '/Versions/')) throw Error('External framework')
  for (const folder of ['Helpers', 'Libraries']) {
    const dir = join(version, folder)
    if (!existsSync(dir)) continue
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, item.name)
      if (item.isFile() && /Mach-O/.test(run('file', ['-b', file], { encoding: 'utf8' }))) sign(file)
    }
  }
  sign(framework)
}
await stageRuntime(join(resources, 'runtime'), employee)
sign(product)
const report = await verifyApp(product, employee)
const archive = join(platform, prefix + packageInfo.version + '-mac-arm64.zip')
const temp = mkdtempSync(join(build, 'zip-'))
if (realpathSync(temp) !== temp) throw Error('Unexpected archive staging')
try {
  const zip = join(temp, basename(archive))
  run('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', product, zip], { timeout: 480000 })
  run('ditto', ['-x', '-k', zip, temp], { timeout: 480000 })
  const unzipped = await verifyApp(join(temp, basename(product)), employee)
  if (JSON.stringify(unzipped) !== JSON.stringify(report)) throw Error('Extracted Mac app did not match')
  if (existsSync(archive) && realpathSync(archive) !== archive) throw Error('Unexpected archive destination')
  renameSync(zip, archive)
} finally {
  rmSync(temp, { recursive: true })
}
writeFileSync(
  join(platform, employee ? 'mac-managed-package.json' : 'mac-package.json'),
  JSON.stringify({ ...report, archive: basename(archive), reopened: true }, null, 2) + '\n'
)
console.log(
  JSON.stringify({
    appleSilicon: true,
    verified: true,
    unpacked: true,
    files: report.count,
    asar: integrity,
    archive: basename(archive)
  })
)
