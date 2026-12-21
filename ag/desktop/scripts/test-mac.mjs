// Reproducible, non-activating Electron harness for an Apple silicon builder.
// The shipping bundle is read-only throughout. Provision Playwright's standalone
// chromium-headless-shell separately. A regular browser must never be launched.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { watchChild, requireClean } from '../tests/lab/owned-process.mjs'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { root, output, packageInfo, copy } from './runtime.mjs'
import { root, output, packageInfo, copy } from './runtime.mjs'
import { toolChecks } from './qa-tools.mjs'
import { assertPackagedEnvironment } from './evidence-tier.mjs'
import { checkScreenOutput, screenArgs } from './qa-screens.mjs'
import { customerScratch } from './qa-customer.mjs'
import { checkMacBackground, preflightScreens } from './screen-preflight.mjs'
assertPackagedEnvironment()
assert.equal(process.platform, 'darwin')
assert.equal(process.arch, 'arm64')
const screens = preflightScreens(process, packageInfo.version, process.argv.slice(2))
// Standalone actions (including lifecycle, site, gateway and upgrades) have no screen plan.
if (!screens) throw Error('HOLD: standalone non-screen Mac actions require separate review')
const shell = process.env.AG_HEADLESS_SHELL
assert.ok(shell && basename(shell) === 'chrome-headless-shell' && realpathSync(shell) === shell)
const base = realpathSync(tmpdir())
if (screens) assert.ok(!/^\/(?:\/|(?:Volumes|Network)(?:\/|$))/.test(base), 'Require local Mac QA storage')
// The original preflight and standalone refusals always run first.
const customerCopy = screens.full && (await import('../tests/lab/mac-customer-mode.mjs')).customerCopy
const retained = screens.full && customerCopy.mode !== 'deterministic'
let prepared
if (retained) {
  assert.equal(customerCopy.mode, 'retained', 'HOLD: unknown Mac customer copy mode')
  const { customerCustody } = await import('../tests/lab/mac-customer-reservation.mjs')
  const { openPreparedCustomer } = await import('../tests/lab/mac-prepared-handoff.mjs')
  prepared = openPreparedCustomer(screens, customerCustody())
}
const temp = retained ? prepared.temp : mkdtempSync(join(base, 'ag-capture-'))
assert.equal(realpathSync(temp), temp)
const home = join(temp, 'home')
const app = join(temp, 'AG Capture.app')
const plutil = '/usr/bin/plutil'
const sign = '/usr/bin/codesign'
async function run(exe, args) {
  const child = spawn(exe, args, {
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: temp + '/', PATH: '/usr/bin:/bin' }
  })
  const owner = watchChild(child, 120000)
  const chunks = []
  let size = 0
  child.stdout.on('error', owner.failed)
  child.stdout.on('data', data => {
    size += data.length
    if (size <= 1024 * 1024) chunks.push(data)
    else owner.failed(Error('Unexpected Mac QA tool output'))
  })
  requireClean(await owner.closed)
  return Buffer.concat(chunks).toString('utf8')
}
async function stageCopy() {
  mkdirSync(home, { mode: 0o700 })
  await run('/usr/bin/ditto', [join(root, 'node_modules/electron/dist/Electron.app'), app])
  const plist = join(app, 'Contents/Info.plist')
  assert.equal(realpathSync(plist), plist)
  const readInfo = async () => JSON.parse(await run(plutil, ['-convert', 'json', '-o', '-', plist]))
  const config = await readInfo()
  Object.assign(config, {
    LSUIElement: true,
    LSBackgroundOnly: true,
    CFBundleName: 'AG Capture',
    CFBundleDisplayName: 'AG Capture',
    CFBundleIdentifier: 'org.getag.qa.isolated',
    NSQuitAlwaysKeepsWindows: false
  })
  for (const key of Object.keys(config))
    if (/^NS(?:Camera|Microphone|AudioCapture|Bluetooth).*UsageDescription$/.test(key)) delete config[key]
  const staged = join(temp, 'background.json')
  writeFileSync(staged, JSON.stringify(config), { flag: 'wx', mode: 0o600 })
  await run(plutil, ['-convert', 'xml1', '-o', plist, staged])
  await run(sign, ['--force', '--sign', '-', '--timestamp=none', app])
  await run(sign, ['--verify', '--strict', app])
  const info = await readInfo()
  checkMacBackground(info)
}
let complete = false
try {
  if (!retained) await stageCopy()
  // Only the provenance run uses the write observer. Keep the same guarded
  // background bundle, isolated environment and single-screen output checks.
  const { origin, full } = screens ?? {}
  const scenarios = origin ? [] : process.argv.slice(2)
  const commands = scenarios.length
    ? scenarios.map(name => {
        if (name === '--voice') return ['tests/lab/electron-native.mjs', '--voice']
        // Close, background, reopen and quit decisions and the workbench shortcuts (F1/F12) with the real Host.
        if (name === '--lifecycle') return ['tests/lab/lifecycle-shell.mjs']
        if (name === '--compact') return ['tests/lab/electron-native.mjs', '--english', '--compact']
        // Run one fixture headlessly without issuing a full release receipt.
        if (/^--screen=[a-z][a-z0-9-]*$/.test(name))
          return ['tests/lab/electron-native.mjs', ...screenArgs(name.slice('--screen='.length))]
        const tools = /^--tools-(zh|en)-([a-z]+)$/.exec(name)
        if (tools && toolChecks.some(([id]) => id === tools[2]))
          return [
            'tests/lab/electron-native.mjs',
            '--' + tools[2],
            ...(tools[1] === 'en' ? ['--english'] : [])
          ]
        if (
          [
            '--read-native-history',
            '--upgrade-from-061',
            '--upgrade-from-070',
            '--upgrade-from-071',
            '--english'
          ].includes(name)
        )
          return ['tests/lab/release-groups.mjs', '--through-gateway', name]
        assert.ok(['--site', '--through-gateway', '--after-expiry'].includes(name))
        return ['tests/lab/release-groups.mjs', ...(name === '--site' ? [] : [name])]
      })
    : [['scripts/test-native.mjs']]
  const selected = origin ? (await import('./origin-probe.mjs')).commands(origin[2], full) : commands
  for (const args of selected) {
    const installed = join(output, 'macOS/AG Desktop.app/Contents/Resources/runtime')
    const runtime = !retained && args.includes('--voice') ? join(temp, 'voice-runtime') : installed
    if (runtime !== installed) copy(installed, runtime)
    const options = {
      cwd: root,
      stdio: 'inherit',
      env: {
        PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
        SHELL: '/bin/zsh',
        HOME: home,
        CFFIXED_USER_HOME: home,
        TMPDIR: temp + '/',
        LANG: 'en_US.UTF-8',
        XDG_CACHE_HOME: join(home, '.cache'),
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_DATA_HOME: join(home, '.local/share'),
        AG_HEADLESS_SHELL: shell,
        AG_MAC_NODE: process.execPath,
        AG_TEST_NODE: process.execPath,
        AG_QA_ELECTRON: join(app, 'Contents/MacOS/Electron'),
        AG_SCREEN_MAC_SHA256: process.env.AG_SCREEN_MAC_SHA256,
        AG_SCREEN_PLIST_SHA256: process.env.AG_SCREEN_PLIST_SHA256,
        AG_SCREEN_BUILD_SHA256: process.env.AG_SCREEN_BUILD_SHA256,
        AG_SHIPPED: runtime,
        PYTHONDONTWRITEBYTECODE: '1',
        CI: '1'
      }
    }
    screens?.verifyShell(options.env)
    if (retained) prepared.before(args, options.env)
    const began = Date.now()
    let runSuite
    try {
      runSuite = spawnSync(process.execPath, args, options)
    } finally {
      if (retained) prepared.after(args, options.env, runSuite)
    }
    if (runSuite.error) throw runSuite.error
    assert.equal(runSuite.status, 0, 'Apple silicon QA failed')
    screens?.verifyShell(options.env)
    // A single screen skips the suite, so hold its output to the suite's own gate.
    const screen = args.find(arg => arg.startsWith('--screen='))?.slice(9)
    if (screen)
      checkScreenOutput(screen, join(root, full ? customerScratch : '.tmp-native'), {
        since: began,
        platform: 'darwin',
        arch: 'arm64',
        version: packageInfo.version
      })
  }
  if (retained) prepared.finish()
  complete = true
} finally {
  assert.ok(realpathSync(temp) === temp && dirname(temp) === base && basename(temp).startsWith('ag-capture-'))
  if (!retained && complete) rmSync(temp, { recursive: true, maxRetries: 3, retryDelay: 300 })
}
