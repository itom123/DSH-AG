// Only read the two entry points as text. No suite imports, native tools or launches.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkMacBackground, preflightScreens } from '../../scripts/screen-preflight.mjs'
import { sha } from '../../scripts/origin-inputs.mjs'
import { commands, names } from '../../scripts/origin-probe.mjs'
import { launchCount } from '../../scripts/qa-customer.mjs'
import { screenArgs, screenChecks, screenFrames } from '../../scripts/qa-screens.mjs'
import hostnet from './customer-hostnet.cjs'

const source = file => readFileSync(new URL('../../scripts/' + file + '.mjs', import.meta.url), 'utf8')
function ordered(file, ...steps) {
  const script = source(file)
  let cursor = 0
  for (const step of steps) {
    const index = script.indexOf(step, cursor)
    assert.ok(index >= 0, file + ' missing or out of order: ' + step)
    cursor = index + step.length
  }
}

test('native checks the whole plan before fingerprint or dispatch and keeps output gates', () => {
  ordered(
    'test-native',
    'preflightScreens(process, packageInfo.version)',
    'screens.verifyShell(screenEnv())',
    'const build = await productFingerprint()',
    'screens.verifyShell(env)',
    'spawnSync(process.execPath',
    'screens.verifyShell(env)',
    "check(\n  'DSH permissions'",
    'runToolChecks(check)',
    'runScreens(check)',
    'verifyScreenFrames(files)',
    'await productFingerprint()',
    'verifyShared({'
  )
})

test('Mac checks inputs before staging and verifies signed bytes around each dispatch', () => {
  ordered(
    'test-mac',
    'preflightScreens(process, packageInfo.version, process.argv.slice(2))',
    'Require local Mac QA storage',
    'mkdtempSync(join(',
    "await run('/usr/bin/ditto'",
    "await run(sign, ['--verify', '--strict'",
    'const info = await readInfo()',
    'checkMacBackground(info)',
    'verifyShell(options.env)',
    'spawnSync(process.execPath, args, options)',
    'verifyShell(options.env)',
    'checkScreenOutput(screen,'
  )
})

const direct = screenChecks.map(row => '--screen=' + row.name)
const version = '0.8.0'
const mac = { platform: 'darwin', arch: 'arm64' }
const windows = { platform: 'win32', arch: 'x64' }
const root = '/qa/desktop'
const tmp = '/private/tmp/ag-capture-abc123'
const bundle = tmp + '/AG Capture.app/Contents'
const shell = bundle + '/MacOS/Electron'
const plist = bundle + '/Info.plist'
const headless = '/qa/chrome-headless-shell'
const info = {
  LSUIElement: true,
  LSBackgroundOnly: true,
  CFBundleIdentifier: 'org.getag.qa.isolated',
  CFBundleName: 'AG Capture',
  CFBundleDisplayName: 'AG Capture',
  NSQuitAlwaysKeepsWindows: false
}
const xml =
  '<plist><dict>' +
  Object.entries(info)
    .map(
      ([key, value]) =>
        '<key>' +
        key +
        '</key>' +
        (typeof value === 'boolean' ? '<' + value + '/>' : '<string>' + value + '</string>')
    )
    .join('') +
  '</dict></plist>'

// Use the guard's own two lists as the independent expected source set.
const guard = readFileSync(new URL('screen-launch.mjs', import.meta.url), 'utf8')
const members = fragment => [...fragment.matchAll(/'([a-z-]+\.[cm]js)'/g)].map(m => m[1])
const lab = members(guard.split('const fixtures = [')[1].split('const verify =')[0])
const scripts = members(guard.split('for (const file of fixtures)')[1].split('  verify()')[0])

function specimen(mode = 'direct') {
  const full = mode === 'customer'
  const scratch = root + (full ? '/.tmp-native-customer' : '/.tmp-native')
  const p = {
    runtime: '/qa/resources/runtime',
    node: '/qa/resources/runtime/node',
    asar: '/qa/resources/app.asar',
    dist: root + '/dist',
    evidence: '/qa/origin-mac',
    customerEvidence: '/qa/origin-customer-mac'
  }
  const folder = full ? p.customerEvidence : p.evidence
  const record = folder + '/build.json'
  const dirs = new Set([root, scratch, p.runtime])
  const files = new Map()
  const measured = new Set()
  const tree = dir => ({ tree: sha(dir), bytes: 10, count: 1, links: 0 })
  const add = (name, bytes = name) => {
    files.set(name, Buffer.from(bytes))
    return sha(bytes)
  }
  add(headless)
  const build = {
    ...mac,
    version,
    exit: 0,
    installedLauncher: false,
    beginSHA: add(folder + '/begin.json', '{}'),
    artifacts: {
      customer: sha('main'),
      review: add(p.dist + '/main/review.mjs'),
      asar: add(p.asar),
      node: add(p.node),
      runtime: tree(p.runtime),
      dist: tree(p.dist)
    },
    files: {}
  }
  for (const name of [...lab.map(f => 'tests/lab/' + f), ...scripts.map(f => 'scripts/' + f)])
    build.files['desktop/' + name] = add(root + '/' + name)
  // The three fixed digests stand in for the unavailable runtime members.
  for (const [file, digest] of [
    ['host.mjs', hostnet.HOST],
    ['startup-recovery.mjs', hostnet.RECOVERY],
    [hostnet.workspaceFile, hostnet.WORKSPACE]
  ])
    add(p.runtime + '/' + file, digest)
  const pin = add(record, JSON.stringify(build))
  const env = {
    AG_HEADLESS_SHELL: headless,
    AG_SCREEN_MAC_SHA256: sha('signed'),
    AG_SCREEN_PLIST_SHA256: sha(xml),
    ...(mode === 'direct' && { AG_SCREEN_BUILD_SHA256: pin })
  }
  const args = mode === 'direct' ? direct : ['--origin-' + mode + '=' + pin]
  const io = {
    root,
    paths(key) {
      assert.equal(key, 'mac')
      return p
    },
    realpathSync: name => name,
    lstatSync(name, options) {
      if (!dirs.has(name) && !files.has(name)) {
        if (options?.throwIfNoEntry === false) return
        throw Error('Missing synthetic member')
      }
      return { isFile: () => files.has(name), isDirectory: () => dirs.has(name), nlink: 1, mode: 0o755 }
    },
    readFileSync: name => files.get(name),
    fileHash(name) {
      measured.add(name)
      const bytes = files.get(name)
      return /^[a-f0-9]{64}$/.test(bytes) ? bytes.toString() : sha(bytes)
    },
    trees: dir => [tree(dir)]
  }
  function stage() {
    dirs.add(tmp)
    dirs.add(tmp + '/home')
    add(shell, 'signed')
    add(plist, xml)
    return {
      ...env,
      HOME: tmp + '/home',
      CFFIXED_USER_HOME: tmp + '/home',
      TMPDIR: tmp + '/',
      AG_QA_ELECTRON: shell,
      AG_SHIPPED: p.runtime
    }
  }
  const before = (options = args) => preflightScreens({ ...mac, env }, version, options, io)
  return { io, env, files, scratch, dirs, before, stage, record, build, p, measured, pin }
}

test('full suites and mixed Mac requests stop before any file, stage or launch callback', () => {
  const { env } = specimen()
  const untouched = new Proxy(
    {},
    {
      get() {
        assert.fail('unexpected I/O')
      }
    }
  )
  const before = (host, args, patch = {}) =>
    preflightScreens({ ...host, env: { ...env, ...patch } }, version, args, untouched)
  assert.throws(() => before(windows, []), /HOLD: Windows/)
  assert.throws(() => before(mac, []), /HOLD: non-screen Mac/)
  assert.throws(() => before(mac, ['--voice', '--screen=graph']), /HOLD: non-screen Mac/)
  assert.equal(before(mac, ['--voice']), undefined)
  assert.throws(() => before(mac, ['--screen=unknown']), /Unknown screen/)
  assert.throws(() => before(mac, ['--screen=graph', '--screen=graph']), /Repeated/)
  assert.throws(() => before(mac, ['--origin-customer=bad']), /Invalid screen origin/)
  assert.throws(() => before(mac, ['--origin-screens=' + sha('build'), '--voice']), /Invalid screen origin/)
  for (const key of ['AG_SCREEN_MAC_SHA256', 'AG_SCREEN_PLIST_SHA256', 'AG_SCREEN_BUILD_SHA256']) {
    const plans = [[], direct]
    if (key !== 'AG_SCREEN_BUILD_SHA256')
      plans.push(['--origin-screens=' + sha('build')], ['--origin-customer=' + sha('build')])
    for (const args of plans)
      for (const value of [undefined, '', 'A'.repeat(64), 'a'.repeat(63)])
        assert.throws(() => before(mac, args, { [key]: value }), /Missing external/)
  }
})

test('all three screen-only plans bind the right roles before a private Mac bundle exists', () => {
  assert.equal(new Set(screenChecks.map(r => r.item)).size, 9)
  assert.equal(screenChecks.length, 11)
  assert.equal(new Set(screenChecks.flatMap(screenFrames)).size, 111)
  assert.equal(
    screenChecks.reduce((n, r) => n + launchCount(r.name), 0),
    26
  )
  assert.equal(lab.length, 22)
  assert.equal(scripts.length, 4)
  for (const mode of ['direct', 'screens', 'customer']) {
    const s = specimen(mode)
    const gate = s.before()
    assert.equal(gate.full, mode === 'customer')
    assert.equal(Boolean(gate.origin), mode !== 'direct')
    const rows = gate.origin
      ? commands(gate.origin[2], gate.full).map(a => a.slice(2))
      : screenChecks.map(r => screenArgs(r.name))
    for (const [i, { name }] of screenChecks.entries()) {
      const customer =
        gate.full ||
        ['mark', 'appearance'].includes(name) ||
        (gate.origin && ['approvals', 'indicators'].includes(name))
      assert.deepEqual(rows[i], [
        '--english',
        ...(customer ? ['--customer', '--asar'] : []),
        ...(name === 'approvals' ? ['--frame-scale=1'] : []),
        '--screen=' + name
      ])
    }
    assert.ok(s.measured.has(s.p.asar))
    assert.equal(s.measured.has(s.p.dist + '/main/review.mjs'), !gate.full)
    for (const name of Object.keys(s.build.files)) assert.ok(s.measured.has('/qa/' + name), name)
    assert.ok(!s.files.has(shell) && !s.files.has(plist))
    const child = s.stage()
    checkMacBackground(info)
    gate.verifyShell(child)
    gate.verifyShell(child)
  }
})

test('every missing or changed input and late output collision aborts the plan before staging', () => {
  const s = specimen('screens')
  for (const [file, bytes] of [...s.files]) {
    s.files.delete(file)
    assert.throws(() => s.before(), undefined, file)
    if (file !== headless) {
      s.files.set(file, Buffer.from('changed'))
      assert.throws(() => s.before(), undefined, file)
    }
    s.files.set(file, bytes)
  }
  s.dirs.delete(s.scratch)
  assert.throws(() => s.before(), /Missing/)
  s.dirs.add(s.scratch)
  for (const name of [...names(screenChecks.at(-1)), 'origin-indicators.json']) {
    s.files.set(s.scratch + '/' + name, Buffer.from('occupied'))
    assert.throws(() => s.before(), /Existing screen output/)
    s.files.delete(s.scratch + '/' + name)
  }
  for (const dir of [s.p.dist, s.p.runtime]) {
    const actual = s.io.trees
    s.io.trees = name => (name === dir ? [{ tree: sha('changed') }] : actual(name))
    assert.throws(() => s.before(), /drift/)
    s.io.trees = actual
  }
})

test('direct selection checks all requested entries and refuses even a newly pinned wrong identity', () => {
  const s = specimen()
  s.files.delete(s.p.asar)
  s.before(['--screen=graph'])
  assert.throws(() => s.before(['--screen=graph', '--screen=appearance']), /Missing/)
  for (const patch of [{ exit: 1 }, { installedLauncher: true }, windows, { version: 'other' }]) {
    const wrong = Buffer.from(JSON.stringify({ ...s.build, ...patch }))
    s.files.set(s.record, wrong)
    s.env.AG_SCREEN_BUILD_SHA256 = sha(wrong)
    assert.throws(() => s.before(['--screen=graph']), /identity/)
  }
})

test('independent post-sign bytes and top-level background settings gate first and subsequent dispatch', () => {
  for (const key of Object.keys(info))
    assert.throws(() => checkMacBackground({ ...info, [key]: undefined, nested: info }))
  for (const key of ['Camera', 'Microphone', 'AudioCapture', 'BluetoothAlways'])
    assert.throws(() => checkMacBackground({ ...info, ['NS' + key + 'UsageDescription']: '' }))
  for (const file of [shell, plist]) {
    const s = specimen('customer')
    const gate = s.before()
    const child = s.stage()
    s.files.delete(file)
    assert.throws(() => gate.verifyShell(child))
    s.stage()
    gate.verifyShell(child)
    const other = file === shell ? 'changed' : xml + '\n'
    s.files.set(file, Buffer.from(other))
    assert.throws(() => gate.verifyShell(child))
    const pin = file === shell ? 'AG_SCREEN_MAC_SHA256' : 'AG_SCREEN_PLIST_SHA256'
    assert.throws(() => gate.verifyShell({ ...child, [pin]: sha(other) }))
  }
  const s = specimen()
  const gate = s.before()
  const child = s.stage()
  for (const patch of [
    { HOME: tmp },
    { AG_SHIPPED: root },
    { NODE_OPTIONS: 'x' },
    { AG_QA_ELECTRON: headless }
  ])
    assert.throws(() => gate.verifyShell({ ...child, ...patch }))
  s.files.set(s.record, Buffer.from('changed'))
  assert.throws(() => gate.verifyShell(child))
})

test('no dispatch for an alias, linked signed input, non-executable or unsafe pinned XML', () => {
  for (const file of [shell, plist]) {
    const s = specimen()
    const gate = s.before()
    const child = s.stage()
    s.io.realpathSync = name => (name === file ? name + '.alias' : name)
    assert.throws(() => gate.verifyShell(child), /Noncanonical/)
    s.io.realpathSync = name => name
    const stat = s.io.lstatSync
    s.io.lstatSync = name => (name === file ? { ...stat(name), nlink: 2 } : stat(name))
    assert.throws(() => gate.verifyShell(child))
    if (file === shell) {
      s.io.lstatSync = name => (name === file ? { ...stat(name), mode: 0o600 } : stat(name))
      assert.throws(() => gate.verifyShell(child))
    }
  }
  const s = specimen()
  const unsafe = xml.replace('<true/>', '<false/>')
  s.env.AG_SCREEN_PLIST_SHA256 = sha(unsafe)
  const gate = s.before()
  const child = s.stage()
  s.files.set(plist, Buffer.from(unsafe))
  assert.throws(() => gate.verifyShell(child), /Unverified isolated screen launch/)
})
