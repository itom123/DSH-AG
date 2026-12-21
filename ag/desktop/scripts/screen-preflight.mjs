// Read-only batch checks. The per-launch guard and the origin witness still
// verify their own inputs and the evidence produced during each run.
import assert from 'node:assert/strict'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { fileHash, hashPattern, paths, root, sha, trees } from './origin-inputs.mjs'
import { names, plan } from './origin-probe.mjs'
import { customerScratch } from './qa-customer.mjs'
import { screenArgs, screenChecks } from './qa-screens.mjs'
import { checkMacPlist, checkScreenObserver, platformSettings } from '../tests/lab/screen-launch.mjs'
import hostnet from '../tests/lab/customer-hostnet.cjs'
import policy from '../tests/lab/playwright-policy.cjs'
import { assertPackagedEnvironment, assertPackagedReceipt } from './evidence-tier.mjs'

const disk = { root, paths, lstatSync, realpathSync, readFileSync, fileHash, trees }
const digest = value => typeof value === 'string' && hashPattern.test(value)

// Match screenFixture's pinned source set without changing the independently
// bound launcher. The regression checks this list against that guard.
const fixtures = [
  'host-journal.cjs',
  'customer-peer.cjs',
  'customer-hostnet.cjs',
  'customer-hostnet-preload.mjs',
  'screen-launch.mjs',
  'electron-native.mjs',
  'owned-process.mjs',
  'owned-playwright.cjs',
  'playwright-policy.cjs',
  'playwright-launcher.cjs',
  'playwright-owner.cjs',
  'screens.mjs',
  'screen-graph.mjs',
  'screen-status.mjs',
  'screen-branding.mjs',
  'screen-appearance.mjs',
  'screen-indicators.mjs',
  'screen-approvals.mjs',
  'screen-models.mjs',
  'screen-mark.mjs',
  'screen-lifecycle.mjs'
]

export function checkMacBackground(info) {
  assert.ok(
    info.LSUIElement === true &&
      info.LSBackgroundOnly === true &&
      info.CFBundleIdentifier === 'org.getag.qa.isolated' &&
      info.CFBundleName === 'AG Capture' &&
      info.CFBundleDisplayName === 'AG Capture' &&
      info.NSQuitAlwaysKeepsWindows === false &&
      !Object.keys(info).some(k =>
        /^NS(?:Camera|Microphone|AudioCapture|Bluetooth).*UsageDescription$/i.test(k)
      ),
    'Expected isolated background QA bundle'
  )
}

// Empty arguments mean the entire native suite, including on the outer Mac
// wrapper. Only the origin commands supply a build pin in place of the env pin.
export function preflightScreens({ platform, arch, env }, version, args = [], io = disk) {
  assertPackagedEnvironment(env)
  const mac = platform === 'darwin'
  assert.ok(mac ? arch === 'arm64' : platform === 'win32' && arch === 'x64')
  const origin = args.length === 1 ? /^--origin-(screens|customer)=([a-f0-9]{64})$/.exec(args[0]) : null
  if (args.some(arg => arg.startsWith('--origin-'))) assert.ok(origin, 'Invalid screen origin')
  const full = origin?.[1] === 'customer'
  let rows = screenChecks
  if (args.length && !origin) {
    rows = args
      .filter(arg => arg.startsWith('--screen'))
      .map(arg => {
        const row = screenChecks.find(r => arg === '--screen=' + r.name)
        assert.ok(row, 'Unknown screen')
        return row
      })
    if (!rows.length) return
  } else assert.equal(rows.length, 11, 'Incomplete screen plan')
  assert.equal(new Set(rows.map(row => row.name)).size, rows.length, 'Repeated screen output')
  for (const row of rows) checkScreenObserver(platform, row.name)
  const buildSHA = origin ? origin[2] : env.AG_SCREEN_BUILD_SHA256
  const { AG_SCREEN_MAC_SHA256: shellSHA, AG_SCREEN_PLIST_SHA256: plistSHA } = env
  assert.ok(digest(buildSHA), 'Missing external screen build pin')
  if (mac) {
    assert.ok(digest(shellSHA), 'Missing external post-sign shell pin')
    assert.ok(digest(plistSHA), 'Missing external post-sign plist pin')
    // playwright-policy.cjs rejects non-screen Mac launches. In particular
    // permission-matrix would otherwise open a Host before Chromium refuses.
    if (!origin && (!args.length || rows.length !== args.length))
      throw Error('HOLD: non-screen Mac Playwright launches require separate review')
  }

  const path = mac ? posix : win32
  const { join } = path
  const p = io.paths(mac ? 'mac' : 'win', version)
  const scratch = join(io.root, full ? customerScratch : '.tmp-native')
  function canonical(file) {
    assert.ok(!/[\0\r\n"]/.test(file) && io.realpathSync(file) === file, 'Noncanonical screen input')
    return io.lstatSync(file)
  }
  function check(file, expected) {
    assert.ok(
      digest(expected) && canonical(file).isFile() && io.fileHash(file) === expected,
      'Missing or changed screen input'
    )
  }
  if (mac) {
    const headless = env.AG_HEADLESS_SHELL
    assert.ok(headless && path.basename(headless) === 'chrome-headless-shell')
    const stat = canonical(headless)
    assert.ok(stat.isFile() && stat.mode & 0o111, 'Missing standalone headless shell')
  }
  assert.ok(canonical(io.root).isDirectory() && canonical(p.runtime).isDirectory())
  // permission-matrix creates native scratch. Standalone screens enter the
  // guard before mkdir, and strict capture supplies its own fresh directory.
  if (args.length || io.lstatSync(scratch, { throwIfNoEntry: false })) {
    assert.ok(canonical(scratch).isDirectory())
    for (const row of rows) {
      const outputs = names(row)
      if (origin) outputs.push('origin-' + row.name + '.json')
      for (const file of outputs)
        assert.ok(!io.lstatSync(join(scratch, file), { throwIfNoEntry: false }), 'Existing screen output')
    }
  }
  const record = join(full ? p.customerEvidence : p.evidence, 'build.json')
  assert.ok(canonical(record).isFile())
  const bytes = io.readFileSync(record)
  assert.ok(sha(bytes) === buildSHA, 'Wrong screen build record')
  assertPackagedReceipt(JSON.parse(bytes))
  const build = JSON.parse(bytes)
  const a = build.artifacts
  assert.ok(
    build.exit === 0 &&
      build.platform === platform &&
      build.arch === arch &&
      build.version === version &&
      build.installedLauncher === false &&
      digest(a.customer) &&
      digest(a.review) &&
      a.customer !== a.review,
    'Wrong screen build identity'
  )
  if (origin) check(join(full ? p.customerEvidence : p.evidence, 'begin.json'), build.beginSHA)
  check(p.node, a.node)
  check(join(p.runtime, 'host.mjs'), hostnet.HOST)
  check(join(p.runtime, 'startup-recovery.mjs'), hostnet.RECOVERY)
  check(join(p.runtime, hostnet.workspaceFile), hostnet.WORKSPACE)
  const roles = new Set(
    rows.map(row => (origin ? plan(row, full).args : screenArgs(row.name)).includes('--asar'))
  )
  if (roles.has(true)) check(p.asar, a.asar)
  if (roles.has(false)) {
    check(join(p.dist, 'main/review.mjs'), a.review)
    assert.deepEqual(io.trees(p.dist)[0], a.dist, 'Screen dist drift')
  }
  const lab = rows.some(row => row.name === 'appearance') ? [...fixtures, 'appearance-host.cjs'] : fixtures
  for (const file of lab) check(join(io.root, 'tests/lab', file), build.files['desktop/tests/lab/' + file])
  for (const file of ['origin-probe.mjs', 'origin-inputs.mjs', 'qa-customer.mjs', 'qa-screens.mjs'])
    check(join(io.root, 'scripts', file), build.files['desktop/scripts/' + file])
  assert.deepEqual(io.trees(p.runtime)[0], a.runtime, 'Screen runtime drift')

  // The private copy does not exist until after ditto, plist conversion and
  // strict signature verification. Never derive its expected hashes here.
  function verifyShell(child) {
    policy.assertParent(child)
    assert.ok(child.AG_SHIPPED === p.runtime && (origin || child.AG_SCREEN_BUILD_SHA256 === buildSHA))
    check(record, buildSHA)
    const target = platformSettings(platform, arch, child, io.root, scratch, path)
    if (mac) {
      assert.ok(target.shellSHA === shellSHA && target.plistSHA === plistSHA)
      assert.ok(canonical(target.tmp).isDirectory() && canonical(child.HOME).isDirectory())
      const plist = canonical(target.plist)
      const shell = canonical(target.shell)
      assert.ok(plist.isFile() && plist.nlink === 1)
      assert.ok(shell.isFile() && shell.nlink === 1 && shell.mode & 0o111)
      const xml = io.readFileSync(target.plist)
      assert.ok(sha(xml) === plistSHA, 'Wrong post-sign plist')
      checkMacPlist(xml.toString('utf8'))
    }
    check(target.shell, target.shellSHA)
  }
  return { origin, full, verifyShell }
}
