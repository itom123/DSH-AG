import assert from 'node:assert/strict'
import { getRawHeader, extractFile } from '@electron/asar'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  lstatSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  readlinkSync,
  createReadStream
} from 'node:fs'
import { basename, join, relative, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { root, packageTarget, packageInfo, sha } from './runtime.mjs'
import { verifyEntry, verifyFuses } from './package-core.mjs'
import { assets, valid } from './voice-assets.mjs'
import { verifyMacHelper } from './mac-resources.mjs'
import { verifyMacHelpers, verifyMacNames } from './mac-helpers.mjs'
import { verifyManagedBuild, verifyReviewBridge, verifyRuntimeInputs } from './parity/runtime-inputs.mjs'
const cmd = (exe, args) =>
  execFileSync(exe, args, {
    encoding: 'utf8',
    timeout: 120000,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', NODE_DISABLE_COMPILE_CACHE: '1' }
  }).trim()
// The upstream node-addon-require-builtin 0.1.10 macOS binary specifies
// LC_BUILD_VERSION 15.0, higher than the shell itself. Audit every shipped
// Mach-O including Python extensions and universal frameworks after unzip.
export const minimumMacOS = '15.0'
let vtool
function macTarget(path, data) {
  const magic = data.length >= 8 ? data.readUInt32BE() : 0
  const isFat = (magic === 0xcafebabe || magic === 0xcafebabf) && data.readUInt32BE(4) < 64
  if (!isFat && magic !== 0xcffaedfe && magic !== 0xcefaedfe) {
    assert.ok(!/\.(node|dylib|so)$/.test(path), 'Unexpected foreign module ' + path)
    return
  }
  // vtool preserves paths such as "AG Desktop Helper (GPU)" literally.
  vtool ??= cmd('/usr/bin/xcrun', ['--find', 'vtool'])
  const info = cmd(vtool, ['-arch', 'arm64', '-show-build', path])
  const modern = /cmd LC_BUILD_VERSION\s+cmdsize \d+\s+platform (?:1|MACOS)\s+minos ([\d.]+)/.exec(info)
  const older = /cmd LC_VERSION_MIN_MACOSX\s+cmdsize \d+\s+version ([\d.]+)/.exec(info)
  const version = modern?.[1] ?? older?.[1]
  assert.ok(version && /^\d+\.\d+(\.\d+)?$/.test(version), 'Missing macOS arm64 target ' + path)
  const rank = v => {
    const [major, minor, patch = 0] = v.split('.').map(Number)
    return major * 65536 + minor * 256 + patch
  }
  assert.ok(rank(version) <= rank(minimumMacOS), path + ' requires macOS ' + version)
  return version
}
const arm = exe => cmd('/usr/bin/lipo', [exe, '-verify_arch', 'arm64'])
function readInfo(folder) {
  return JSON.parse(cmd('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(folder, 'Info.plist')]))
}
export async function fileHash(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
// iconutil on macOS 15 can emit ARGB for the small slots, alongside PNG
// and classic planar entries. Require both small sizes and the Retina master.
export function verifyIcon(icon) {
  assert.equal(icon.toString('ascii', 0, 4), 'icns')
  assert.equal(icon.readUInt32BE(4), icon.length)
  const entries = []
  for (let at = 8; at < icon.length;) {
    const length = icon.readUInt32BE(at + 4)
    assert.ok(length > 8 && at + length <= icon.length)
    const key = icon.toString('ascii', at, at + 4)
    if (key === 'ic04' || key === 'ic05') {
      assert.ok(length > 12 && icon.toString('ascii', at + 8, at + 12) === 'ARGB', key)
    }
    entries.push(key)
    at += length
  }
  assert.ok(
    ['icp4', 'is32', 'ic04'].some(key => entries.includes(key)),
    'Missing 16px app icon'
  )
  assert.ok(
    ['icp5', 'il32', 'ic11', 'ic05'].some(key => entries.includes(key)),
    'Missing 32px app icon'
  )
  assert.ok(entries.includes('ic10'), 'Missing 1024px app icon')
  assert.ok(icon.length > 1600)
  return entries
}
export async function verifyApp(product, employee = false) {
  assert.equal(typeof employee, 'boolean')
  const productName = employee ? 'AG Desktop Managed' : packageInfo.productName
  assert.equal(process.platform, 'darwin')
  assert.equal(process.arch, 'arm64')
  assert.equal(realpathSync(product), product)
  assert.equal(basename(product), productName + '.app')
  const contents = join(product, 'Contents'),
    resources = join(contents, 'Resources'),
    runtime = join(resources, 'runtime')
  const exe = join(contents, 'MacOS', productName)
  const info = readInfo(contents)
  const id = employee ? 'org.getag.desktop.managed' : 'org.getag.desktop'
  const frameworks = join(contents, 'Frameworks')
  const apps = new Map()
  for (const name of readdirSync(frameworks)
    .filter(n => n.endsWith('.app'))
    .sort()) {
    const dir = join(frameworks, name, 'Contents')
    const plist = join(dir, 'Info.plist')
    assert.equal(realpathSync(plist), plist)
    apps.set(name, readInfo(dir))
  }
  const helpers = verifyMacHelpers(info, apps, {
    internal: productName,
    display: packageInfo.displayName,
    id
  })
  assert.equal(info.CFBundleVersion, packageInfo.version)
  assert.equal(info.LSMinimumSystemVersion, minimumMacOS)
  assert.ok(
    info.NSMicrophoneUsageDescription &&
      !info.LSUIElement &&
      !info.LSBackgroundOnly &&
      !info.NSCameraUsageDescription
  )
  assert.equal(info.CFBundleIconFile, 'AG.icns')
  assert.ok(!info.CFBundleIconName && !info.CFBundleIcons)
  const icon = readFileSync(join(resources, info.CFBundleIconFile))
  const iconEntries = verifyIcon(icon)
  assert.equal(info.CFBundleDevelopmentRegion, 'en')
  for (const [locale, needle] of [
    ['en', 'microphone'],
    ['zh-Hans', '麦克风']
  ]) {
    const file = join(resources, locale + '.lproj', 'InfoPlist.strings')
    const strings = JSON.parse(cmd('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]))
    verifyMacNames(strings, productName, packageInfo.displayName)
    assert.ok(strings.NSMicrophoneUsageDescription.includes(needle))
  }
  assert.ok(!existsSync(join(resources, 'default_app.asar')) && !existsSync(join(resources, 'app')))
  const asar = join(resources, 'app.asar')
  const header = getRawHeader(asar).headerString
  const asarHash = sha(header)
  assert.deepEqual(info.ElectronAsarIntegrity, {
    'Resources/app.asar': { hash: asarHash, algorithm: 'SHA256' }
  })
  const entry = JSON.parse(extractFile(asar, 'package.json'))
  assert.equal(entry.name, employee ? 'ag-desktop-managed' : 'ag-desktop')
  assert.equal(entry.productName, productName)
  assert.equal(entry.displayName, packageInfo.displayName)
  assert.equal(entry.main, 'main/index.mjs')
  assert.equal(entry.version, packageInfo.version)
  const release = extractFile(asar, entry.main).toString()
  const harness = extractFile(asar, 'main/harness.cjs')
  // Both targets must prove creation-bound Host watch, stop and retirement.
  // Only the approved IPC capabilities differ between their harnesses.
  if (employee) {
    verifyEntry(asar, false, employee)
    verifyManagedBuild(entry, path => extractFile(asar, path), root, header)
    verifyReviewBridge(release, harness, employee, extractFile(asar, 'main/preload.cjs'))
  } else verifyReviewBridge(release, harness)
  verifyRuntimeInputs(runtime, root)
  assert.ok(
    release.includes('https://api.getag.org') &&
      !/AG_REVIEW_ORIGIN|AG_SHIPPED|AG_QA_ELECTRON|process\.send\(/.test(release)
  )
  const main = join(root, employee ? 'dist/managed/main' : 'dist/main')
  for (const file of ['index.mjs', 'harness.cjs', 'preload.cjs', 'decision.cjs', 'ag.png', 'ag-dark.png'])
    assert.ok(extractFile(asar, 'main/' + file).equals(readFileSync(join(main, file))))
  await verifyFuses(product)
  cmd('/usr/bin/codesign', ['--verify', '--deep', '--strict', product])
  const macHelper = verifyMacHelper(runtime)
  const node = join(runtime, 'node')
  const python = join(runtime, 'primary-runtime/dependencies/python/bin/python3.12')
  const primaryNode = join(runtime, 'primary-runtime/dependencies/node/bin/node')
  const animator = join(
    runtime,
    'node_modules/@deepseek-ai/dsh-cua-animations/native/bin/darwin-arm64/dsh-cua-animator'
  )
  const terminal = join(runtime, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper')
  const platform = join(resources, 'lib/native/darwin-arm64')
  for (const file of [exe, node, primaryNode, python, join(runtime, 'speech/AGSpeech'), animator, terminal]) {
    assert.ok(lstatSync(file).mode & 0o100)
    arm(file)
  }
  for (const name of ['frame-forwarding', 'shared-texture-ingress', 'shared-texture-hop']) {
    const plug = join(platform, name + '.node')
    arm(plug)
    assert.equal(sha(readFileSync(plug)), JSON.parse(readFileSync(join(platform, name + '.json'))).sha256)
  }
  for (const name of helpers) {
    const folder = join(frameworks, name, 'Contents', 'MacOS')
    const executable = apps.get(name).CFBundleExecutable
    assert.deepEqual(readdirSync(folder), [executable])
    const file = join(folder, executable)
    assert.equal(realpathSync(file), file)
    const stat = lstatSync(file)
    assert.ok(stat.isFile() && stat.mode & 0o100, 'Missing executable helper ' + name)
    arm(file)
  }
  const speech = await assets(runtime)
  for (const pin of speech) assert.ok(await valid(join(runtime, 'speech/models', pin.part, pin.name), pin))
  const nodeVersion = cmd(node, ['-p', 'process.version+" "+process.arch'])
  assert.equal(nodeVersion, 'v' + packageInfo.optionalDependencies['node-win-x64'] + ' arm64')
  const primaryVersion = cmd(primaryNode, ['-p', 'process.version+" "+process.arch'])
  const pythonVersion = cmd(python, [
    '-I',
    '-B',
    '-c',
    'import platform,sys,zipfile;print(platform.python_version(),platform.machine())'
  ])
  assert.ok(primaryVersion.endsWith(' arm64') && pythonVersion.endsWith(' arm64'))
  const nativeTargets = {}
  const fingerprint = createHash('sha256')
  let count = 0,
    links = 0,
    bytes = 0
  const visit = path => {
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name))
      return
    }
    const local = relative(product, path)
    if (stat.isSymbolicLink()) {
      assert.ok(realpathSync(path).startsWith(product + '/') && !readlinkSync(path).startsWith('/'))
      links++
      fingerprint.update(JSON.stringify([local, readlinkSync(path)]))
    } else {
      assert.ok(stat.isFile())
      count++
      bytes += stat.size
      const data = readFileSync(path)
      const target = macTarget(path, data)
      if (target) nativeTargets[target] = (nativeTargets[target] ?? 0) + 1
      fingerprint.update(JSON.stringify([local, stat.size, stat.mode & 0o111, sha(data)]))
    }
  }
  visit(product)
  assert.ok(Object.values(nativeTargets).reduce((n, count) => n + count, 0) >= 100)
  return {
    ...(employee ? { scope: 'managed-package-components-only' } : {}),
    nativeTargets,
    version: packageInfo.version,
    id,
    arch: 'arm64',
    minimum: info.LSMinimumSystemVersion,
    entry: entry.name,
    signature: 'local ad hoc',
    notarized: false,
    strict: true,
    fuses: true,
    asarHash,
    iconEntries,
    iconSHA256: sha(icon),
    executable: sha(readFileSync(exe)),
    main: sha(release),
    engineVersionSHA256: sha(readFileSync(join(runtime, 'engine-version'))),
    count,
    bytes,
    links,
    tree: fingerprint.digest('hex'),
    helpers,
    macHelper,
    nodeVersion,
    primaryVersion,
    pythonVersion,
    speechBytes: speech.reduce((n, item) => n + item.bytes, 0)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (args.length) assert.deepEqual(args, ['--managed'])
  const { employee, output } = packageTarget(args)
  const product = join(output, 'macOS', employee ? 'AG Desktop Managed.app' : 'AG Desktop.app')
  const report = await verifyApp(product, employee)
  console.log(JSON.stringify(report))
}
