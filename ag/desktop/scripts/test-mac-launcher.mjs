// Check Electron helper discovery and hardened startup on Apple silicon.
// Only launch a sealed, non-activating test copy unpacked from the ZIP.
// The entry guard replaces package.json's main in this copy alone.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync
} from 'node:fs'
import { createPackage, extractAll, extractFile, getRawHeader, listPackage } from '@electron/asar'
import { root, output, sha } from './runtime.mjs'
import { verifyFuses } from './package-core.mjs'
import { verifyApp, fileHash } from './verify-mac.mjs'

assert.equal(process.platform, 'darwin')
assert.equal(process.arch, 'arm64')
const base = realpathSync(tmpdir())
const temp = mkdtempSync(join(base, 'ag-probe-'))
assert.equal(realpathSync(temp), temp)
const home = join(temp, 'home')
const app = join(temp, 'AG Desktop.app')
const meta = join(app, 'Contents/Info.plist')
const exe = join(app, 'Contents/MacOS/AG Desktop')
const asar = join(app, 'Contents/Resources/app.asar')
const plutil = '/usr/bin/plutil'
const sign = '/usr/bin/codesign'
const product = join(output, 'macOS')
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const run = (tool, args) => execFileSync(tool, args, { encoding: 'utf8', timeout: 170000 })
const sections = file => {
  const data = readFileSync(file)
  assert.equal(data.readUInt32LE(0), 0xfeedfacf)
  assert.equal(data.readUInt32LE(4), 0x0100000c)
  const entries = data.readUInt32LE(16)
  let offset = 32
  for (let i = 0; i < entries; i++) {
    if (data.readUInt32LE(offset) === 25) {
      const count = data.readUInt32LE(offset + 64)
      for (let j = 0; j < count; j++) {
        const start = offset + 72 + j * 80
        if (data.toString('ascii', start, start + 7) !== '__text\0') continue
        const pos = data.readUInt32LE(start + 48)
        const size = Number(data.readBigUInt64LE(start + 40))
        assert.ok(pos > 0 && size > 0 && pos + size <= data.length)
        return sha(data.subarray(pos, pos + size))
      }
    }
    offset += data.readUInt32LE(offset + 4)
  }
  throw Error('Missing arm64 text section')
}
try {
  const suite = read(join(output, 'evidence/mac/suite.json'))
  const pkg = read(join(product, 'mac-package.json'))
  const archive = join(product, pkg.archive)
  assert.equal(pkg.archive, 'AG-Desktop-' + pkg.version + '-mac-arm64.zip')
  const checksum = await fileHash(archive)
  assert.equal(checksum, suite.build.archiveSHA256)
  run('/usr/bin/ditto', ['-x', '-k', archive, temp])
  const { archive: _name, reopened, ...original } = pkg
  assert.ok(reopened && original.strict)
  assert.deepEqual(await verifyApp(app), original)
  const hash = sections(exe)
  const helper = join(
    app,
    'Contents/Frameworks/AG Desktop Helper (Renderer).app/Contents/MacOS/AG Desktop Helper (Renderer)'
  )
  const renderer = await fileHash(helper)
  const source = join(temp, 'source')
  const driver = 'probe.cjs'
  const bootstrap = join(root, 'tests/lab/mac-launcher.cjs')
  extractAll(asar, source)
  const entry = join(source, 'package.json')
  const info = read(entry)
  assert.equal(info.main, 'main/index.mjs')
  writeFileSync(entry, JSON.stringify({ ...info, main: driver }))
  copyFileSync(bootstrap, join(source, driver))
  const staged = join(temp, 'probe.asar')
  await createPackage(source, staged)
  const originalFiles = listPackage(asar)
  assert.ok(!originalFiles.includes('/' + driver))
  assert.deepEqual(
    listPackage(staged)
      .filter(name => name !== '/' + driver)
      .sort(),
    originalFiles.sort()
  )
  let verified = 0
  for (const name of originalFiles) {
    if (name === '/package.json' || originalFiles.some(child => child.startsWith(name + '/'))) continue
    const path = name.slice(1)
    assert.ok(extractFile(asar, path).equals(extractFile(staged, path)), path)
    verified++
  }
  assert.ok(verified >= 6)
  assert.ok(extractFile(staged, driver).equals(readFileSync(bootstrap)))
  assert.equal(JSON.parse(extractFile(staged, 'package.json')).main, driver)
  const get = () => JSON.parse(run(plutil, ['-convert', 'json', '-o', '-', meta]))
  const change = {
    ...get(),
    LSUIElement: true,
    LSBackgroundOnly: true,
    CFBundleIdentifier: 'org.getag.qa.launcher',
    NSQuitAlwaysKeepsWindows: false
  }
  for (const key of Object.keys(change)) if (key.endsWith('UsageDescription')) delete change[key]
  const hashASAR = sha(getRawHeader(staged).headerString)
  change.ElectronAsarIntegrity = { 'Resources/app.asar': { algorithm: 'SHA256', hash: hashASAR } }
  const file = join(temp, 'hidden.json')
  writeFileSync(file, JSON.stringify(change), { flag: 'wx' })
  run(plutil, ['-convert', 'xml1', '-o', meta, file])
  assert.ok([asar, exe, meta, helper, app].every(file => realpathSync(file) === file))
  copyFileSync(staged, asar)
  run(sign, ['--force', '--sign', '-', '--timestamp=none', app])
  run(sign, ['--verify', '--deep', '--strict', app])
  await verifyFuses(app, false)
  const check = get()
  assert.ok(
    check.LSUIElement &&
      check.LSBackgroundOnly &&
      check.CFBundleIdentifier === 'org.getag.qa.launcher' &&
      !check.NSMicrophoneUsageDescription
  )
  assert.equal(check.ElectronAsarIntegrity['Resources/app.asar'].hash, hashASAR)
  assert.equal(await fileHash(asar), await fileHash(staged))
  assert.equal(sections(exe), hash)
  assert.equal(await fileHash(helper), renderer)
  mkdirSync(home, { mode: 0o700 })
  const child = spawnSync(
    exe,
    [
      '--noerrdialogs',
      '--disable-breakpad',
      '--disable-background-networking',
      '--disable-sync',
      '--use-mock-keychain',
      '--user-data-dir=' + join(temp, 'session')
    ],
    {
      cwd: temp,
      timeout: 42000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        HOME: home,
        CFFIXED_USER_HOME: home,
        TMPDIR: temp + '/',
        AG_LAUNCH_ROOT: temp,
        LANG: 'en_US.UTF-8',
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        XDG_CACHE_HOME: join(home, '.cache'),
        XDG_CONFIG_HOME: join(home, '.config')
      }
    }
  )
  if (child.error) throw child.error
  const diagnostic = child.stderr?.match(/AG_STAGE [A-Za-z0-9_]+ \d+/)?.[0] ?? ''
  assert.equal(child.status, 0, 'Hidden launcher failed ' + (child.signal ?? child.status) + ' ' + diagnostic)
  const result = read(join(temp, 'result.json'))
  assert.ok(
    result.hidden &&
      result.signin &&
      result.showSuppressed &&
      result.isolated &&
      result.renderer &&
      result.sandbox &&
      !result.inspector
  )
  assert.equal(await fileHash(archive), checksum)
  assert.deepEqual(result.languages, ['en', 'zh'])
  const english = join(temp, 'signin-en.png')
  assert.ok(readFileSync(english).subarray(1, 4).toString() === 'PNG')
  const png = join(temp, 'signin.png')
  assert.ok(readFileSync(png).subarray(1, 4).toString() === 'PNG')
  assert.notEqual(await fileHash(png), await fileHash(english))
  const proof = {
    ...result,
    screenshotEnglish: await fileHash(english),
    archiveSHA256: checksum,
    renderHelper: renderer,
    launcherText: hash,
    filesCompared: verified,
    source:
      'Isolated re-signed background copy from the verified archive. Guard added before the original entry. No visible windows, real login or system key store.'
  }
  const evidence = join(output, 'evidence/mac')
  assert.equal(realpathSync(evidence), evidence)
  copyFileSync(png, join(evidence, 'launcher.png'))
  copyFileSync(english, join(evidence, 'launcher-en.png'))
  writeFileSync(
    join(evidence, 'launcher.json'),
    JSON.stringify({ ...proof, screenshot: await fileHash(png) }, null, 2) + '\n'
  )
  console.log(
    'Verified hidden arm64 launcher, renderer and sign-in surface.',
    verified,
    'unchanged application files.'
  )
} finally {
  assert.ok(dirname(temp) === base && basename(temp).startsWith('ag-probe-') && realpathSync(temp) === temp)
  rmSync(temp, { recursive: true, maxRetries: 4, retryDelay: 300 })
}
