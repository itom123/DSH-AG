// No dependency imports or disk fixtures. Only tracked bytes and an in-memory
// Windows tree with inert strings in place of every installed dependency.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import test from 'node:test'
import { isDeepStrictEqual as same } from 'node:util'
import { compileFunction } from 'node:vm'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const source = name => readFileSync(new URL('../../' + name, import.meta.url))
const root = 'E:\\qa\\desktop'
const file = name => win32.join(root, name)
const verifier = 'tests/lab/appearance-binding.cjs'
const inputs = 'tests/lab/appearance-inputs.json'
const observer = 'tests/lab/appearance-host.cjs'
const platform = '@koromix/koffi-win32-x64'
const member = 'win32_x64/koffi.node'
const binding = 'node_modules/' + platform + '/' + member
const original = source(inputs)
const code = source(verifier).toString()
assert.ok(code.includes("const reviewed = '" + sha(original) + "'"))
const reviewed = JSON.parse(original)
const digest = reviewed.packages[platform][member]
const tracked = Object.keys(reviewed.source).map(name => [name, source(name)])

test('reviewed observer, launcher, batch and lock still match the held source', () => {
  assert.equal(digest, 'eb0587c804bb76262968bf83028528da4dc2d4322f558845cce205c709e2ba20')
  assert.ok(code.includes("const sha256 = '" + digest + "'"))
  assert.equal(Object.keys(reviewed.packages.koffi).length, 81)
  assert.equal(Object.keys(reviewed.packages[platform]).length, 5)
  assert.equal(Object.keys(reviewed.playwright).length, 4)
  assert.equal(tracked.length, 25)
  for (const [name, bytes] of tracked) assert.equal(sha(bytes), reviewed.source[name], name)
  assert.match(source(observer).toString(), /^const approvedBinding = null$/m)
  assert.ok(
    source(observer)
      .toString()
      .includes("const reviewedBinding = '" + digest + "'")
  )
  assert.match(source('tests/lab/electron-native.mjs').toString(), /if \(screen\) checkScreenObserver\(/)
  assert.match(
    source('scripts/screen-preflight.mjs').toString(),
    /for \(const row of rows\) checkScreenObserver\(/
  )
  assert.match(
    source('scripts/qa-origin.mjs').toString(),
    /for \(const row of screenChecks\) checkScreenObserver\(/
  )
})

function fixture() {
  const pins = structuredClone(reviewed)
  const disk = new Map(tracked.map(([name, bytes]) => [file(name), bytes]))
  const files = Object.fromEntries(tracked.map(([name, bytes]) => ['desktop/' + name, sha(bytes)]))
  for (const [pkg, entries] of Object.entries({ ...pins.packages, 'playwright-core': pins.playwright })) {
    for (const path of Object.keys(entries)) {
      const bytes = Buffer.from('inert ' + pkg + '/' + path)
      disk.set(file('node_modules/' + pkg + '/' + path), bytes)
      entries[path] = sha(bytes)
    }
  }
  // Substitute both pins only in the closed VM. The verifier has no injection
  // point for a root, digest, module resolver or secondary package.
  const table = Buffer.from(JSON.stringify(pins))
  const staged = code.replace(sha(original), sha(table)).replace(digest, sha(disk.get(file(binding))))
  disk.set(file(verifier), Buffer.from(staged))
  disk.set(file(inputs), table)
  files['desktop/' + verifier] = sha(staged)
  files['desktop/' + inputs] = sha(table)
  const proc = { platform: 'win32', arch: 'x64' }
  const fs = {
    realpathSync: Object.assign(p => p, { native: p => p }),
    readFileSync: p => disk.get(p),
    readdirSync: dir => [
      ...new Set(
        [...disk.keys()]
          .filter(p => p.startsWith(dir + '\\'))
          .map(p => p.slice(dir.length + 1).split('\\')[0])
      )
    ],
    lstatSync: p => ({
      isFile: () => disk.has(p),
      isDirectory: () => fs.readdirSync(p).length > 0,
      size: BigInt(disk.get(p)?.length ?? 0),
      nlink: p === fs.link ? 2n : 1n,
      ino: 7n
    })
  }
  const modules = new Map([
    ['node:path', win32],
    ['node:fs', fs],
    ['node:crypto', { createHash }]
  ])
  const load = key => {
    assert.ok(modules.has(key), key)
    return modules.get(key)
  }
  function compile() {
    const mod = {}
    compileFunction(staged, ['module', 'require', 'process', '__dirname'])(mod, load, proc, file('tests/lab'))
    return mod.exports
  }
  let verify
  return { verify: () => (verify ??= compile())(files), compile, disk, files, fs, proc }
}

// Use the actual driver's admission and two one-use checks, with a fresh
// simulated build, filesystem, parent, module cache and no launch operation.
function driver(full = false) {
  const { compile, disk, files, fs, proc } = fixture()
  const lab = file('tests/lab')
  const customerScratch = '.tmp-native-customer'
  const scratch = file(full ? customerScratch : '.tmp-native')
  const witness = full ? () => () => () => {} : undefined
  const home = win32.join(scratch, 'ag-shell-Ab1Cd2')
  const data = win32.join(home, 'AG Desktop')
  const site = 'http://127.0.0.1:50001'
  const id = 'e'.repeat(32)
  const system = 'C:\\Windows'
  const args = ['--english', '--customer', '--asar', '--screen=appearance']
  const shell = file('node_modules/electron/dist/electron.exe')
  const p = {
    runtime: file('runtime'),
    asar: file('app.asar'),
    node: file('runtime/node.exe'),
    evidence: file('origin-win'),
    customerEvidence: file('origin-customer-win')
  }
  const add = (name, text = name) => {
    disk.set(name, Buffer.from(text))
    return sha(text)
  }
  const rows = ['graph', 'status', 'branding', 'indicators', 'approvals', 'models', 'mark', 'lifecycle']
  for (const row of rows) {
    const name = 'tests/lab/screen-' + row + '.mjs'
    files['desktop/' + name] = add(file(name))
  }
  const build = {
    ...proc,
    files,
    version: '0.8.0',
    exit: 0,
    installedLauncher: false,
    artifacts: { node: add(p.node), asar: add(p.asar), review: sha('review'), customer: sha('customer') }
  }
  const record = win32.join(full ? p.customerEvidence : p.evidence, 'build.json')
  const env = { AG_SHIPPED: p.runtime, SystemRoot: system, TEMP: scratch, TMP: scratch }
  Object.assign(proc, { env, argv: ['node', file('tests/lab/electron-native.mjs'), ...args], execArgv: [] })
  const bootstrap = 'inert bootstrap'
  const boot = win32.join(home, 'main.cjs')
  add(boot, bootstrap)
  add(win32.join(home, 'Documents E/counts.csv'), 'label,count\norchid,17\niris,26\n')
  const trace = []
  const key = file(verifier)
  const load = path => {
    assert.equal(path, key)
    trace.push('load')
    const verify = compile()
    const run = map => {
      assert.deepEqual(map, files)
      trace.push('verify')
      return verify(map)
    }
    load.cache[key] = { exports: run, loaded: true, filename: key }
    return run
  }
  load.cache = Object.create(null)
  load.resolve = path => path
  const fileHash = path => sha(disk.get(path))
  const imports = {
    ...win32,
    ...fs,
    path: win32,
    process: proc,
    root,
    same,
    sha,
    lab,
    fileHash,
    customerScratch,
    createRequire: () => load,
    pathToFileURL: path => ({ href: 'file:' + path }),
    existsSync: path => disk.has(path),
    lstatSync: (path, options) =>
      options?.bigint
        ? fs.lstatSync(path)
        : { isFile: () => disk.has(path), isDirectory: () => !disk.has(path), nlink: 1 },
    json: () => ({ version: build.version }),
    paths: () => p,
    trees: () => [],
    pinned: (path, pin) => {
      assert.equal(path, record)
      assert.equal(fileHash(path), pin)
      return JSON.parse(disk.get(path))
    },
    screenArgs: () => args,
    needsChat: () => false,
    launchCount: () => 4,
    screenOptions: value => assert.deepEqual(value, args),
    screenWitness: { getStore: () => witness },
    peer: { localOrigin: value => value === site },
    journal: { launch: () => ({ env: {} }) },
    policy: { assertParent() {}, winShell: add(shell) },
    hostnet: {
      checkHost() {},
      workspaceFile: 'workspace',
      WORKSPACE: add(file('runtime/workspace')),
      arm: () => ({}),
      replay() {}
    }
  }
  const text = source('tests/lab/screen-launch.mjs').toString()
  const body = text
    .slice(text.indexOf('const permits ='))
    .replaceAll('export function ', 'function ')
    .replaceAll('import.meta.dirname', 'lab')
    .replaceAll('import.meta.url', "'file:///inert'")
  const exports = '\nreturn { screenFixture, takeScreen, takeAppearanceStart }'
  const guard = compileFunction(body + exports, Object.keys(imports))(...Object.values(imports))
  const server = { listening: true, address: () => ({ address: '127.0.0.1', port: 50001 }) }
  const admit = () => {
    const buildSHA = add(record, JSON.stringify(build))
    if (full) {
      witness.pins = { name: 'appearance', full, customer: true, buildSHA, shellSHA: imports.policy.winShell }
      proc.argv = ['node', file('scripts/origin-probe.mjs'), '--origin-customer=' + buildSHA, ...args]
    } else env.AG_SCREEN_BUILD_SHA256 = buildSHA
    return guard.screenFixture('appearance', true)
  }
  function prepare(boundary, attempt) {
    const options = {
      executablePath: shell,
      timeout: 22000,
      colorScheme: null,
      args: ['--user-data-dir=' + data, '--disable-background-networking', boot],
      env: {
        HOME: home,
        USERPROFILE: home,
        TEMP: home,
        TMP: home,
        APPDATA: home,
        LOCALAPPDATA: home,
        SystemRoot: system,
        WINDIR: system,
        PATH: win32.join(system, 'System32'),
        AG_REVIEW_ORIGIN: site,
        AG_SCREEN_FIXTURE: id,
        ...(attempt >= 3 && { AG_TEST_LOADING: '1' })
      }
    }
    const state = boundary.launch({ home, data, bootstrap, id, site, server, options })
    const check = guard.takeScreen(state.request)
    return { state, check: () => check(structuredClone(state.request)) }
  }
  return { admit, prepare, trace, disk, files, fs, load, guard, record }
}

test('the Windows appearance guard authenticates verifier and table before loading either', () => {
  for (const name of [verifier, inputs]) {
    for (const mutate of [
      d => delete d.files['desktop/' + name],
      d => (d.files['desktop/' + name] = sha('wrong')),
      d => d.disk.set(file(name), Buffer.from('changed')),
      d => (d.fs.link = file(name)),
      d => (d.fs.realpathSync.native = path => (path === file(name) ? path + '.other' : path))
    ]) {
      const d = driver()
      mutate(d)
      assert.throws(d.admit, /Unverified|HOLD/)
      assert.deepEqual(d.trace, [])
    }
  }
})

test('no alternate verifier, stale module cache or substituted build can supply the check', () => {
  const key = file(verifier)
  for (const mutate of [
    d => (d.load.resolve = path => path + '.other'),
    d => (d.load.cache[key] = { loaded: true, exports: () => {} })
  ]) {
    const d = driver()
    mutate(d)
    assert.throws(d.admit, /Unverified/)
    assert.deepEqual(d.trace, [])
  }
  for (const mutate of [
    d => (d.load.cache[key] = { ...d.load.cache[key] }),
    d => (d.load.cache[key].exports = () => {}),
    d => d.disk.set(d.record, Buffer.from('{}')),
    d => d.disk.set(key, Buffer.from('changed')),
    d => d.disk.set(file(inputs), Buffer.from('changed'))
  ]) {
    const d = driver()
    const { check } = d.prepare(d.admit(), 1)
    check()
    mutate(d)
    assert.throws(check, /Unverified/)
    assert.deepEqual(d.trace, ['load', 'verify', 'verify'])
  }
})

test('admission and both checks call the binding verifier and reject late dependency drift', () => {
  const d = driver()
  const { check } = d.prepare(d.admit(), 1)
  check()
  check()
  assert.deepEqual(d.trace, ['load', 'verify', 'verify', 'verify'])
  assert.throws(check, /Unverified/)
  for (const before of [0, 1]) {
    const current = driver()
    const step = current.prepare(current.admit(), 1)
    if (before) step.check()
    current.disk.set(file(binding), Buffer.from('changed'))
    assert.throws(step.check, /HOLD/)
  }
})

test('the full customer witness uses its own independently pinned record', () => {
  const d = driver(true)
  const { check } = d.prepare(d.admit(), 1)
  check()
  d.disk.set(d.record, Buffer.from('replaced customer record'))
  assert.throws(check, /Unverified/)
  assert.deepEqual(d.trace, ['load', 'verify', 'verify'])
})

// Bind the real phase and window checks to the same isolated guard. The bytes
// below are deliberately NOT an image. No screenshot, app or PNG decoder runs.
const phases = ['login-light', 'login-dark', 'loading-light', 'loading-dark']
function sequence(badRead = false) {
  const d = driver()
  const boundary = d.admit()
  const writes = new Map()
  const samples = []
  const dimensions = size => ({ width: size ? 32 : 16, height: size ? 32 : 16 })
  const imports = {
    assert,
    createHash,
    process: { platform: 'win32' },
    join: win32.join,
    lab: file('tests/lab'),
    takeAppearanceStart: d.guard.takeAppearanceStart,
    running: child => child.live,
    completionFor: child => child.done,
    realpath: path => path,
    readPng: () => dimensions(samples.at(-1)[2]),
    bounded: value => value,
    writeFile(path, bytes, options) {
      assert.equal(options.flag, 'wx')
      assert.ok(!writes.has(path))
      writes.set(path, bytes)
    },
    readFile: path => (badRead && writes.size === 4 ? Buffer.from('changed') : writes.get(path)),
    lstat: path => ({ isFile: () => true, nlink: 1, size: writes.get(path).length })
  }
  const text = source('tests/lab/screen-appearance.mjs').toString()
  const body = text
    .slice(text.indexOf('const signIns ='))
    .replaceAll('export async ', 'async ')
    .replaceAll('import.meta.dirname', 'lab')
  const exports = '\nreturn { observeStart, windowIcons }'
  const view = compileFunction(body + exports, Object.keys(imports))(...Object.values(imports))
  function start(attempt) {
    const { state, check } = d.prepare(boundary, attempt)
    check()
    check()
    state.started()
    const child = { live: true, done: {} }
    const tab = { isClosed: () => !child.live }
    const target = { dispose() {} }
    const app = {
      process: () => child,
      browserWindow: page => {
        assert.equal(page, tab)
        return target
      },
      evaluate: (fn, args) => fn({ app }, args),
      testBrand: {
        windowIcon(window, dark, size) {
          assert.equal(window, target)
          samples.push([attempt, dark, size])
          const png = Buffer.from('inert-' + samples.length + '-IEND----').toString('base64')
          return { ...dimensions(size), png }
        }
      }
    }
    return {
      app,
      tab,
      child,
      observe: (phase = phases[attempt - 1]) => view.observeStart(app, tab, phase),
      close: (hosts = attempt === 1 ? 0 : 1) => {
        child.live = false
        state.record({ code: 0, signal: null, drained: true, hosts }, {})
      },
      icons(dark, theme = 'dark') {
        const host = {
          integrated: dark,
          packaged: true,
          simulated: true,
          background: '#000000',
          icon: dark ? 'ag-dark.ico' : 'ag.ico'
        }
        return view.windowIcons(this.app, this.tab, boundary.scratch, dark, false, { body: { theme }, host })
      }
    }
  }
  const through = count => {
    for (let i = 1; i <= count; i++) {
      const current = start(i)
      current.observe()
      if (i === count) return current
      current.close()
    }
  }
  return { ...d, start, through, samples, writes, finish: () => boundary.finish({}, {}) }
}

test('only guarded creation four measures two ordered pairs before the final shutdown', async () => {
  const d = sequence()
  const fourth = d.through(4)
  for (const dark of [false, true]) {
    const pair = await fourth.icons(dark)
    assert.deepEqual(
      pair.map(x => [x.label, x.width]),
      [
        ['small', 16],
        ['large', 32]
      ]
    )
  }
  fourth.close()
  d.finish()
  assert.deepEqual(d.samples, [
    [4, false, 0],
    [4, false, 1],
    [4, true, 0],
    [4, true, 1]
  ])
  assert.deepEqual(
    [...d.writes.keys()].map(p => win32.basename(p)),
    [
      'window-art-light-small.png',
      'window-art-light-large.png',
      'window-art-dark-small.png',
      'window-art-dark-large.png'
    ]
  )
  // Admission, two checks per creation, each sample and final replay.
  assert.deepEqual(d.trace, ['load', ...Array(1 + 8 + 4 + 1).fill('verify')])
})

test('wrong phases, omitted observations, wrong Host counts and partial pairs fail', async () => {
  const outOfOrder = sequence()
  outOfOrder.start(1)
  assert.throws(() => outOfOrder.guard.takeAppearanceStart('loading-dark'), /Unverified/)
  assert.throws(() => sequence().start(1).close(), /Unverified/)
  for (const attempt of [1, 2, 3, 4]) {
    const current = sequence().through(attempt)
    if (attempt === 4) {
      await current.icons(false)
      await current.icons(true)
    }
    assert.throws(() => current.close(attempt === 1 ? 1 : 0), /Unverified/)
  }
  const partial = sequence().through(4)
  await partial.icons(false)
  assert.throws(() => partial.close(), /Unverified/)
  const failed = sequence(true).through(4)
  await failed.icons(false)
  await assert.rejects(failed.icons(true), assert.AssertionError)
  assert.throws(() => failed.close(), /Unverified/)
})

test('earlier, changed, closed or light targets and late dependency drift produce no sample', async () => {
  for (const fault of ['third', 'app', 'tab', 'child', 'completion', 'closed', 'light', 'order', 'drift']) {
    const d = sequence()
    const target = d.through(fault === 'third' ? 3 : 4)
    if (fault === 'app') target.app = { ...target.app }
    if (fault === 'tab') target.tab = { ...target.tab }
    if (fault === 'child') target.app.process = () => ({ ...target.child })
    if (fault === 'completion') target.child.done = {}
    if (fault === 'closed') target.child.live = false
    if (fault === 'drift') d.disk.set(file(binding), Buffer.from('late mutation'))
    await assert.rejects(
      target.icons(fault === 'order', fault === 'light' ? 'light' : 'dark'),
      /assert|Unverified|HOLD/i,
      fault
    )
    assert.deepEqual(d.samples, [])
    assert.equal(d.writes.size, 0)
  }
})

test('the complete private tree proves one exact member and each invocation rereads it', () => {
  const { verify, disk } = fixture()
  const expected = { file: file(binding), sha256: sha(disk.get(file(binding))) }
  assert.deepEqual(verify(), expected)
  for (const name of [
    binding,
    'node_modules/koffi/src/koffi/index.cjs',
    'node_modules/playwright-core/lib/coreBundle.js',
    'node_modules/' + platform + '/index.js',
    'pnpm-lock.yaml',
    observer
  ]) {
    const bytes = disk.get(file(name))
    disk.set(file(name), Buffer.alloc(bytes.length, 65))
    assert.throws(verify, /HOLD/, name)
    disk.set(file(name), bytes)
  }
  assert.deepEqual(verify(), expected)
})

test('reject stale mappings, a rehashed observer, incomplete source and alternate copies', () => {
  for (const mutate of [
    ({ files }) => (files['desktop/' + binding] = digest),
    ({ disk, files }) => {
      const pins = JSON.parse(disk.get(file(inputs)))
      pins.packages[platform][member] = 'f'.repeat(64)
      const stale = Buffer.from(JSON.stringify(pins))
      disk.set(file(inputs), stale)
      files['desktop/' + inputs] = sha(stale)
    },
    ({ disk, files }) => {
      const changed = Buffer.from('different observer')
      disk.set(file(observer), changed)
      files['desktop/' + observer] = sha(changed)
    },
    ({ files }) => delete files['desktop/tests/lab/owned-playwright.cjs'],
    ({ files }) => delete files['desktop/' + inputs],
    ({ files }) => {
      const name = 'desktop/' + observer
      Object.setPrototypeOf(files, { [name]: files[name] })
      delete files[name]
    },
    ({ files }) => delete files['desktop/' + verifier],
    ({ disk }) => disk.delete(file('pnpm-lock.yaml')),
    ({ disk }) => disk.delete(file('node_modules/koffi/index.d.ts')),
    ({ disk }) => disk.set(file('node_modules/koffi/extra.node'), disk.get(file(binding))),
    ({ disk }) => {
      disk.set(file('node_modules/koffi/koffi.node'), disk.get(file(binding)))
      disk.delete(file(binding))
    },
    ({ proc }) => (proc.arch = 'arm64'),
    ({ proc }) => (proc.platform = 'darwin'),
    ({ fs }) => (fs.realpathSync.native = p => (p === file(binding) ? p + '.other' : p)),
    ({ fs }) => (fs.realpathSync.native = p => (p === file('node_modules') ? p + '.other' : p)),
    ({ fs }) => (fs.link = file(binding))
  ]) {
    const state = fixture()
    mutate(state)
    assert.throws(state.verify, /HOLD/, String(mutate))
  }
})
