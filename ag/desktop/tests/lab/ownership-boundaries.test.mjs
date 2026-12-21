// Direct Node with --permission and read access only. No live launcher,
// Playwright, Electron, recorder, Host, native dependency or probe imports.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { join, posix, win32 } from 'node:path'
import vm from 'node:vm'
import browser from './playwright-policy.cjs'
import launcher from './playwright-launcher.cjs'
import { ownPipes } from './playwright-owner.cjs'
import policy from './terminal-policy.cjs'
import pins from './terminal-pins.cjs'
import { defaultBoundary, guardRecorder, verifiedRecorders, verifiedRefusal } from './terminal-owner.mjs'
import { journal, verifiedMain, verifiedRun } from './terminal-evidence.mjs'
import { adaptTerminal, inertInspector } from './terminal-adapter.mjs'
import { pipeTerminal, runRecorder } from './terminal-pipe.mjs'

class Clock {
  pending = new Map()
  time = 0
  now = () => this.time
  setTimeout = (fn, ms) => {
    this.pending.set(fn, ms)
    return fn
  }
  setInterval = this.setTimeout
  clearTimeout = fn => this.pending.delete(fn)
  clearInterval = this.clearTimeout
  callback(ms) {
    const [fn] = [...this.pending].find(([, n]) => n === ms)
    return fn
  }
}
function stream() {
  return Object.assign(new EventEmitter(), {
    pause() {},
    resume() {},
    write() {
      return true
    },
    destroy() {
      this.destroyed = true
    }
  })
}
function fakeChild() {
  const stdin = stream(),
    stdout = stream(),
    stderr = stream()
  return Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr],
    pid: 42,
    requests: 0,
    exitCode: null,
    signalCode: null,
    killed: false,
    kill() {
      this.requests++
      this.killed = true
      return true
    },
    exit(code = 0, signal = null) {
      this.exitCode = code
      this.signalCode = signal
      this.emit('exit', code, signal)
    },
    close(code = this.exitCode, signal = this.signalCode) {
      this.emit('close', code, signal)
    }
  })
}
function owned() {
  const child = fakeChild(),
    clock = new Clock(),
    failures = [],
    exits = []
  const owner = ownPipes(child, {
    clock,
    failed: e => failures.push(e.message),
    exited: (...e) => exits.push(e),
    retire() {}
  })
  return { child, clock, failures, exits, owner }
}

test('parent policy rejects remote, npm alias, debug, instrumentation, proxy and Node overrides', () => {
  browser.assertParent({ HTTPS_PROXY: 'http://127.0.0.1:1' })
  for (const key of [
    'SELENIUM_REMOTE_URL',
    'selenium_remote_headers',
    'PwDebug',
    'npm_config_pwdebug',
    'npm_package_config_PWDEBUG',
    'PW_PROFILE_DIR',
    'PW_INSTRUMENT_MODULES',
    'PWTEST_UNDER_TEST',
    'PLAYWRIGHT_BROWSERS_PATH',
    'PW_EXTENSION_MODE',
    'PWDEBUGIMPL',
    'NODE_OPTIONS',
    'Node_Path',
    'https_proxy',
    'ALL_PROXY',
    'ELECTRON_RUN_AS_NODE'
  ])
    assert.throws(
      () => browser.assertParent({ [key]: 'hidden-value' }),
      /^Error: Unexpected parent settings in isolated browser lab$/
    )
})

const system = 'C:\\Windows',
  temp = 'E:\\isolated'
const options = {
  executablePath: temp + '\\chrome-headless-shell.exe',
  args: browser.sealedArgs(),
  headless: true,
  env: { SystemRoot: system, windir: system, TEMP: temp, TMP: temp }
}

test('only sealed browser argv and a minimal synthetic environment are admitted', () => {
  const validate = supplied => browser.validateOptions('browser', supplied, system, temp)
  validate(options)
  validate({ ...options, args: [...options.args, '--disable-gpu'] })
  for (const change of [
    { headless: false },
    { userDataDir: temp },
    { __testHookSeleniumRemoteURL: 'fake' },
    { args: [] },
    { args: [...options.args, '--load-extension=synthetic'] },
    { env: undefined },
    { env: { ...options.env, PWDEBUG: '1' } },
    { executablePath: '\\\\remote\\chrome-headless-shell.exe' },
    { executablePath: temp + '\\other.exe' },
    { args: [...options.args, '--remote-debugging-port=1'] }
  ])
    assert.throws(() => validate({ ...options, ...change }))
  assert.throws(() => browser.sealedArgs('http://127.0.0.1:8123'))
})

test('driver ticket binds one dispatch, checks the parent again and joins child exit plus drain', async () => {
  const env = {},
    module = { exports: {} },
    hooks = { add() {}, remove() {} }
  const modules = {
    'node:async_hooks': await import('node:async_hooks'),
    'node:crypto': { createHash },
    'node:util': await import('node:util'),
    'node:path': { win32 },
    './playwright-owner.cjs': { ownPipes },
    './playwright-policy.cjs': {
      assertParent: browser.assertParent,
      launchOptions: (kind, value) => {
        browser.validateOptions(kind, value, system, temp)
        return value
      }
    }
  }
  vm.runInNewContext(source('playwright-launcher.cjs'), {
    module,
    process: { env },
    require: name => modules[name],
    console: { error: assert.fail }
  })
  const driver = module.exports
  const child = fakeChild()
  const profile = win32.join(temp, 'playwright_chromiumdev_profile-abc123')
  const call = {
    command: options.executablePath,
    args: [
      '--headless',
      '--disable-extensions',
      ...options.args,
      '--user-data-dir=' + profile,
      '--remote-debugging-pipe',
      '--no-startup-window'
    ],
    tempDirectories: ['artifacts', profile],
    env: options.env,
    stdio: 'pipe',
    onExit() {}
  }
  const spawn = (file, args, opt) => {
    assert.equal(file, options.executablePath)
    assert.equal(opt.shell, false)
    assert.equal(opt.windowsHide, true)
    assert.equal(opt.detached, false)
    return child
  }
  const dispatch = (args = call) => driver.launchProcess(args, spawn, hooks)
  assert.throws(() => dispatch(), /unowned/)
  const app = await driver.launch(
    'browser',
    {
      async launch() {
        await Promise.resolve()
        env.SELENIUM_REMOTE_URL = 'synthetic'
        assert.throws(() => dispatch(), /parent settings/)
        delete env.SELENIUM_REMOTE_URL
        assert.throws(() => dispatch({ ...call, shell: true }))
        assert.throws(() => dispatch({ ...call, env: {} }))
        assert.throws(() => dispatch({ ...call, args: ['--proxy-server=direct', ...call.args] }))
        assert.throws(() => dispatch({ ...call, args: ['--load-extension=other', ...call.args] }))
        assert.throws(() => dispatch({ ...call, tempDirectories: ['artifacts', 'unowned'] }))
        dispatch()
        assert.throws(() => dispatch(), /unowned/)
        return { close: async () => child.exit() }
      }
    },
    options
  )
  const close = app.close()
  assert.equal(close, app.close())
  await Promise.resolve()
  child.close()
  await close
  const address = 'ws://127.0.0.1:4333/devtools/browser/' + randomUUID()
  assert.equal(driver.endpoint(address, true), address)
  for (const bad of [
    'extension:',
    'ws://host/',
    address + '?x',
    address.replace('4333', '70000'),
    address.replace('127.0.0.1', '127.0.0.1@elsewhere')
  ])
    assert.throws(() => driver.endpoint(bad, true))
})

test('a clean close retires only its own child, even with queued callbacks and reused ids', async () => {
  const { child, owner, clock, exits, failures } = owned()
  const other = fakeChild()
  const closing = owner.close(() => {})
  const late = clock.callback(25000)
  child.exit()
  const drain = clock.callback(5000)
  assert.deepEqual(exits, [[0, null]])
  assert.equal(child.pid, other.pid)
  child.close()
  await closing
  late()
  drain()
  await owner.force()
  assert.deepEqual([child.requests, other.requests, clock.pending.size, failures.length], [0, 0, 0, 0])
})

test('exit with inherited pipes, spawn error and early close retire a stale stop and fail boundedly', async () => {
  for (const event of ['exit', 'error', 'close']) {
    const { child, owner, clock } = owned()
    child.emit(event, 0, null)
    void owner.force()
    if (event !== 'close') clock.callback(5000)()
    await assert.rejects(owner.done, /retain scratch/)
    assert.equal(child.requests, 0)
    assert.ok(child.stdio.every(s => s.destroyed))
  }
})

test('a refusal, exception or failed drain cannot become successful on a late zero exit', async () => {
  for (const mode of ['refused', 'threw', 'forced']) {
    const { child, owner, clock } = owned()
    child.kill = () => {
      child.requests++
      if (mode === 'threw') throw Error('denied')
      return mode === 'forced'
    }
    void owner.force()
    void owner.force()
    child.exit()
    child.close()
    await assert.rejects(owner.done, new RegExp(mode))
    assert.equal(child.requests, 1)
    assert.equal(clock.pending.size, 0)
  }
})

test('transport timeout, output limit, stream error and contradictory receipts remain failures', async () => {
  for (const mode of ['timeout', 'flood', 'stderr', 'stdout', 'duplicate', 'code', 'missing', 'signal']) {
    const { child, owner, clock } = owned()
    if (mode === 'timeout') {
      const closing = owner.close(() => new Promise(() => {}))
      clock.callback(25000)()
      await assert.rejects(closing, /timed out/)
    }
    if (mode === 'flood') child.stderr.emit('data', { length: 1048577 })
    if (mode === 'stdout' || mode === 'stderr') child[mode].emit('error', Error())
    if (mode === 'missing') child.emit('exit', undefined, null)
    else child.exit(0, mode === 'signal' ? 'SIGINT' : null)
    if (mode === 'duplicate') child.exit()
    child.close(mode === 'code' ? 1 : 0, null)
    await assert.rejects(owner.done)
    assert.ok(child.requests <= 1)
  }
})

const source = file => readFileSync(join(import.meta.dirname, file), 'utf8')
const dependencies = process.env.LAB_SOURCE_DEPENDENCIES ?? join(import.meta.dirname, '../../node_modules')
const dependency = file => readFileSync(join(dependencies, file), 'utf8')

const pipeRead = 'pipeRead.on("data", (buffer) => this._dispatch(buffer));'
const pipeWrite = 'this._pipeWrite.write(JSON.stringify(message));\n        this._pipeWrite.write("\\0");'
const browserTransport = 'transport = new PipeTransport2(stdio[3], stdio[4]);'

test('pinned Chromium pipe guards both directions and leaves the binary transport intact', () => {
  const bundle = dependency('playwright-core/lib/coreBundle.js')
  assert.throws(() => launcher.adaptLauncher(bundle.replace(pipeWrite, '')), /Review/)
  const changed = launcher.adaptLauncher(bundle)
  const lab = 'require(' + JSON.stringify(join(import.meta.dirname, 'playwright-launcher.cjs')) + ')'
  const binary = 'utils/pipeTransport.ts'
  const server = 'playwright-core/src/server/pipeTransport.ts'
  function section(text, name) {
    const parts = text.split('// packages/' + name + '\n')
    assert.equal(parts.length, 2)
    return parts[1].split('\n// packages/')[0]
  }
  const accept =
    'pipeRead.on("data", (buffer) => { if (' +
    lab +
    '.protocol(pipeRead).accept(buffer)) this._dispatch(buffer); });'
  const send = lab + '.protocol(this._pipeWrite).send(message);'
  const pipe = section(bundle, server)
  assert.equal(bundle.split(pipeRead).length, 3)
  assert.equal(pipe.split(pipeRead).length, 2)
  assert.equal(pipe.split(pipeWrite).length, 2)
  assert.ok(pipe.includes('PipeTransport2 = class {'))
  const stdio = 'const stdio = launchedProcess.stdio;\n            ' + browserTransport
  assert.equal(changed.split(stdio).length, 2)
  assert.ok(section(changed, server).includes(accept), 'Chromium must gate dispatch on its owned reader')
  assert.equal(
    section(changed, server),
    pipe.replace(pipeRead, () => accept).replace(pipeWrite, () => send)
  )
  assert.equal(section(changed, binary), section(bundle, binary))
  assert.equal(changed.split(lab + '.protocol(').length, 3)
  for (const [name, isBrowser] of [
    ['nodeMatch', false],
    ['chromeMatch', true]
  ]) {
    const target = lab + '.endpoint(' + name + '[1], ' + isBrowser + ')'
    const call = 'WebSocketTransport.connect(progress2, ' + target + ', { followRedirects: false })'
    assert.equal(changed.split(call).length, 2)
    assert.ok(!changed.includes('WebSocketTransport.connect(progress2, ' + name + '[1])'))
  }
})

test('Chromium pipe scope rejects missing, repeated and misplaced guards independently of the digest', () => {
  // Only the local adapter helper runs. The synthetic transport is always text.
  const helper = source('playwright-launcher.cjs').match(/function guardBrowserPipe\([^]*?\n\}/)[0]
  const guard = vm.runInNewContext('(' + helper + ')')
  const start = '    PipeTransport2 = class {'
  const end = '\n    };\n  }\n});'
  const pipe = [start, pipeRead, pipeWrite].join('\n') + end
  const decoy = pipeRead + '\n' + pipeWrite + '\n'
  const apply = text => guard(decoy + text, 'lab')
  const valid = pipe + '\n\n// packages/browser.ts\n' + browserTransport
  assert.ok(apply(valid).startsWith(decoy))
  for (const seam of [start, pipeRead, pipeWrite, browserTransport]) {
    for (const replacement of ['', seam + '\n' + seam])
      assert.throws(() => apply(valid.replace(seam, replacement)), /Playwright pipe/)
  }
  for (const drift of [
    valid.replace(end, ''),
    valid.replace(end, end + end),
    valid.replace('this._dispatch(buffer)', 'this._dispatch(other)'),
    valid.replace('"\\0"', '"\\n"'),
    valid.replace(pipeRead + '\n' + pipeWrite, pipeWrite + '\n' + pipeRead),
    valid.replace(pipeWrite, '\n// packages/other.ts\n' + pipeWrite),
    valid.replace('stdio[4]', 'stdio[3]')
  ])
    assert.throws(() => apply(drift), /Playwright pipe/)
})

test('pinned launcher transformation is parseable, local only and rejects drift', () => {
  const bundle = dependency('playwright-core/lib/coreBundle.js')
  assert.throws(() => launcher.adaptLauncher(bundle + ' '), /Review/)
  const changed = launcher.adaptLauncher(bundle)
  new vm.Script(changed) // compile only
  const start = changed.indexOf('async function launchProcess(options)')
  const section = changed.slice(start, changed.indexOf('function envArrayToObject(env)', start))
  assert.match(section, /Playwright helper refused/)
  assert.doesNotMatch(section, /rmSync|readline|child\.pid|killProcessTree/)
  assert.doesNotMatch(
    changed,
    /killProcessTree|return this\.launchWithSeleniumHub|command = \[command, \.\.\.electronArguments/
  )
  assert.match(changed, /Remote browser refused/)
  assert.match(changed, /Profile attach refused/)
  assert.match(changed, /endpoint\(chromeMatch\[1\], true\)/)
  assert.match(changed, /const shell = false;/)
  for (const name of ['chat', 'command', 'groups', 'layout']) {
    const code = source('package-' + name + '.mjs')
    assert.ok(
      code.indexOf('requireOwnedReview()') > 0 &&
        code.indexOf('requireOwnedReview()') < code.indexOf('const { withStack }')
    )
  }
})

test('pinned terminal adaptations replace the real inspector, app inventory and all PTY entry points', () => {
  for (const name of [
    'api-terminal-controller',
    'subprocess-local',
    'host-open-in-app',
    'workspace-changes'
  ]) {
    const text = dependency('@deepseek-ai/dsh-' + name + '/lib/index.js')
    const result = adaptTerminal(name, text, 'file:///inert.mjs')
    assert.throws(() => adaptTerminal(name, text + ' ', 'file:///inert.mjs'))
    if (name === 'subprocess-local') {
      assert.match(result, /const inspector = lab.inspector/)
      assert.doesNotMatch(result, /requireNodePty|terminalInspector \?\? createProcessInspector/)
      assert.match(result, /spawn\(spec\) \{ return lab.refuse/)
    } else if (name === 'api-terminal-controller') assert.match(result, /await lab.resolve\(ticket/)
    else if (name === 'workspace-changes') {
      assert.match(
        result,
        /async function resolveGit\(ctx, signal\) \{ return lab.workspaceGitUnavailable\(signal\)/
      )
      assert.doesNotMatch(result, /resolveExecutable\("git"/)
    } else assert.match(result, /async function resolveOpenInAppApps\(\) \{ return new Map\(\)/)
  }
  const blocked = []
  const inspector = inertInspector(kind => {
    blocked.push(kind)
    throw Error(kind)
  })
  for (const id of [undefined, 42, 42]) assert.deepEqual(inspector.snapshot().tree(id), [])
  assert.throws(() => inspector.signalGroup(42))
  assert.throws(() => inspector.signalProcess(42))
  assert.equal(blocked.length, 2)
})

// Keep the positive byte gate independent of the fake controls. An integrated
// change MUST fail this check until independently reviewed and re-pinned.
test('required terminal source pins cover the guarded entrypoints and their local imports', () => {
  // Enumerating only the pins would silently accept a removed helper. Start
  // with the executable inputs and follow their imports independently.
  const visited = new Set(['terminal-pins.cjs'])
  function visit(file) {
    if (visited.has(file)) return
    visited.add(file)
    assert.match(pins[file] ?? '', /^[0-9a-f]{64}$/, file)
    if (file.endsWith('.json')) return
    const imports = /(?:from\s+|require\(|import\(|new URL\()['"](\.[^'"]+)['"]/g
    for (const [, child] of source(file).matchAll(imports)) {
      // Only the Host imports this generated bridge. Verify it separately at build time.
      if (file === '../../runtime/host.mjs' && child === './desktop-host.mjs') continue
      visit(posix.join(posix.dirname(file), child))
    }
  }
  for (const file of [
    'lifecycle-preload.cjs',
    'terminal-guard.mjs',
    'terminal-recorder.mjs',
    'terminal-evidence.mjs',
    '../../runtime/host.mjs',
    '../fixture.ts'
  ])
    visit(file)
  assert.ok(visited.has('host-journal.cjs'))
  for (const file of [
    '../../runtime/ag-ui/fork-save.mjs',
    '../../runtime/ag-ui/images.mjs',
    '../../runtime/ag-ui/import-session.mjs',
    '../../runtime/ag-ui/orchestra.mjs',
    '../../runtime/ag-ui/retry.mjs',
    '../../runtime/ask.mjs',
    '../../runtime/startup-recovery.mjs',
    '../../src/en.json',
    '../../src/main/client.ts',
    '../../src/shared.ts',
    '../../src/startup-recovery.ts'
  ])
    assert.ok(visited.has(file), file)
  for (const file of [
    'terminal-focus.mjs',
    'lifecycle-owner.mjs',
    'owned-process.mjs',
    'owned-playwright.cjs',
    'playwright-policy.cjs',
    'playwright-launcher.cjs',
    'playwright-owner.cjs',
    '../../package.json',
    '../../pnpm-lock.yaml',
    '../../node_modules/node-win-x64/bin/node.exe',
    '../../node_modules/@deepseek-ai/dsh-workspace-changes/lib/index.js'
  ])
    assert.ok(Object.hasOwn(pins, file), file)
})

test('terminal pins cover the package imports of orchestra and the history importer', () => {
  // The local walk stops at bare names. Keep the emitted static imports of
  // dsh-llm, dsh-session, dsh-session-data and dsh-session-store independent
  // of the pins. Both the ESM entry and its export map are required.
  for (const name of [
    'cordis',
    'cosmokit',
    'dsh-brand',
    'dsh-error',
    'dsh-llm',
    'dsh-scope',
    'dsh-session',
    'dsh-session-data',
    'dsh-session-store',
    'dsh-timeout',
    'dsh-typert-protocol',
    'dsh-util-crypto',
    'dsh-util-values',
    'schemastery'
  ]) {
    const root = '../../node_modules/@deepseek-ai/' + name + '/'
    const entry = name === 'schemastery' ? 'lib/index.mjs' : 'lib/index.js'
    for (const file of ['package.json', entry]) assert.ok(Object.hasOwn(pins, root + file), root + file)
  }
})

test('required terminal source pins bind each Windows path to one exact digest', () => {
  assert.ok(Object.isFrozen(pins))
  const paths = new Set()
  for (const [file, digest] of Object.entries(pins)) {
    assert.match(digest, /^[0-9a-f]{64}$/, file)
    const path = win32.resolve('E:\\fixture\\tests\\lab', file).toLowerCase()
    assert.ok(!paths.has(path), file)
    paths.add(path)
  }
  // A repeated property is already overwritten by the time Object.entries runs.
  const keys = [...source('terminal-pins.cjs').matchAll(/^\s*'([^']+)':/gm)].map(match => match[1])
  assert.deepEqual(keys, Object.keys(pins))
})

for (const [file, digest] of Object.entries(pins)) {
  if (file.endsWith('.exe')) continue
  test('required terminal source pin: ' + file, () => {
    const prefix = '../../node_modules/'
    const path = file.startsWith(prefix)
      ? join(dependencies, file.slice(prefix.length))
      : join(import.meta.dirname, file)
    const bytes = readFileSync(path)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, file)
  })
}

for (const name of Object.keys(pins)) {
  test('a changed terminal input blocks dispatch: ' + name, () => {
    const section = source('terminal-policy.cjs').match(/function verify\(work, cwd\) \{[^]*?\n\}/)[0]
    const root = 'E:\\fixture\\tests\\lab'
    const byPath = new Map(Object.keys(pins).map(file => [win32.resolve(root, file), file]))
    let replacement = 'changed'
    const verify = vm.runInNewContext('(' + section + ')', {
      pins,
      __dirname: root,
      path: win32,
      plain() {},
      digestFile(file) {
        const key = byPath.get(file)
        return key === name ? replacement : pins[key]
      },
      lstatSync: () => assert.fail('advanced after a changed pin')
    })
    const failure = { message: 'Unreviewed terminal fixture bytes for ' + name }
    assert.throws(() => verify('fixture'), failure)
    replacement = (pins[name][0] === '0' ? '1' : '0') + pins[name].slice(1)
    assert.throws(() => verify('fixture'), failure)
  })
}

const f = policy.fixture(win32.join(temp, 'ag-terminal-test'), system)
const launch = randomUUID()
const session = 'session-example'
const sessionEnv = { ...f.env, TERM: 'xterm-256color', DSH_SESSION_ID: session }
function host() {
  const data = win32.join(f.home, 'profile')
  const cwd = win32.join(data, 'harness', 'fixture')
  const { LOGONSERVER, ...env } = f.env
  const config = {
    terminalHost: { work: f.work, system, label: '1-terminal', launch },
    home: f.home,
    folder: f.folder,
    data
  }
  const options = {
    cwd,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: {
      ...env,
      DSH_HOME: cwd,
      DSH_AGENTS_HOME: win32.join(cwd, 'agents'),
      DSH_TELEMETRY_MODE: 'DISABLED',
      DSH_CLIENT_VERSION: '0.3.0-rc.1'
    }
  }
  const args = ['--expose-internals', policy.script]
  return { config, args, options }
}

test('both Host and recorder receive explicit sanitized options or fail before spawn', () => {
  const { config, args, options } = host()
  let verified = 0
  const check = (opt, file = policy.node, argv = args) =>
    policy.hostLaunch(config, file, argv, opt, () => verified++)
  const safe = check(options)
  assert.equal(safe.args[0], '--import')
  assert.equal(safe.options.shell, false)
  assert.equal(safe.options.detached, false)
  assert.equal(safe.options.windowsHide, true)
  for (const patch of [
    { shell: true },
    { detached: true },
    { windowsHide: false },
    { windowsVerbatimArguments: true },
    { env: undefined },
    { cwd: temp },
    { stdio: ['pipe'] },
    ...[
      'NODE_OPTIONS',
      'Node_Path',
      'EXTRA',
      'ELECTRON_RUN_AS_NODE',
      'HOME',
      'PATH',
      'COMSPEC',
      'DSH_HOME'
    ].map(k => ({ env: { ...options.env, [k]: 'x' } }))
  ])
    assert.throws(() => check({ ...options, ...patch }))
  assert.throws(() => check(options, 'missing'))
  assert.throws(() => check(options, policy.node, [...args, 'extra']))
  assert.equal(verified, 1)
  const opts = {
    name: 'xterm-256color',
    cwd: f.folder,
    env: sessionEnv,
    cols: 80,
    rows: 20,
    useConptyDll: true
  }
  let spawned = 0
  const open = guardRecorder({
    ...f,
    launch,
    cwd: f.folder,
    verify: () => {
      throw Error('drift')
    },
    record() {},
    spawn: () => spawned++,
    refuse: kind => {
      throw Error(kind)
    }
  })
  for (const patch of [{}, { env: { ...sessionEnv, extra: 'x' } }, { cwd: temp }, { shell: true }])
    assert.throws(() => open(f.profile.path, f.profile.args, { ...opts, ...patch }))
  assert.equal(spawned, 0)
})

test('terminal Electron admission is pinned to the disposable profile, Windows binary and guarded entry', () => {
  const opt = {
    executablePath: win32.resolve(import.meta.dirname, '../../node_modules/electron/dist/electron.exe'),
    env: {
      ...f.env,
      AG_REVIEW_ORIGIN: 'http://127.0.0.1:4321',
      AG_LIFECYCLE_CONFIG: win32.join(f.work, 'config.json')
    },
    args: [
      '--user-data-dir=' + win32.join(f.home, 'profile'),
      '--disable-background-networking',
      win32.join(import.meta.dirname, 'lifecycle-preload.cjs')
    ],
    timeout: 30000
  }
  const validate = patch => browser.validateOptions('electron', { ...opt, ...patch }, system, temp)
  validate({})
  for (const patch of [
    { timeout: 0 },
    { executablePath: 'foreign' },
    { args: ['--inspect=0', ...opt.args] },
    { env: { ...opt.env, NODE_OPTIONS: 'x' } },
    { env: { ...opt.env, HOME: temp } },
    { env: { ...opt.env, AG_REVIEW_ORIGIN: 'https://outside.invalid' } }
  ])
    assert.throws(() => validate(patch))
})

test('only the explicit default request and the resolver failure, never a spawn, count as a refusal', async () => {
  const nonce = randomUUID(),
    request = { id: 'terminal-id' },
    agent = { id: session }
  const rows = [],
    signal = { aborted: false }
  let phase,
    file = f.guardShell,
    code = 'SUBPROCESS_EXECUTABLE_NOT_FOUND'
  const make = () =>
    defaultBoundary({
      launch,
      guardShell: f.guardShell,
      phase: () => phase,
      record: row => rows.push(row),
      refuse: reason => {
        throw Error('blocked ' + reason)
      }
    })
  const provider = {
    terminalEnvironment: () => ({ defaultShell: file }),
    resolveExecutable: async () => {
      if (code) throw Object.assign(Error('not found'), { code })
      return file
    }
  }
  // Execute just the pinned controller's resolveShell with fake capabilities.
  const raw = dependency('@deepseek-ai/dsh-api-terminal-controller/lib/index.js')
  const resolve = vm.runInNewContext('(' + raw.match(/async function resolveShell\(.*?\n\}/s)[0] + ')', {
    profile: path => ({ path, args: [] })
  })
  const guard = make()
  assert.throws(() => guard.begin(agent, request), /blocked/)
  phase = { launch, session, nonce }
  assert.throws(() => make().begin({ id: 'other' }, request), /blocked/)
  const ticket = guard.begin(agent, request)
  await assert.rejects(guard.resolve(ticket, provider, undefined, signal, resolve), /not found/)
  assert.equal(verifiedRefusal(rows, launch, nonce), true)
  assert.equal(verifiedRefusal([], launch, nonce), false)
  assert.equal(verifiedRefusal([...rows, ...rows], launch, nonce), false)
  assert.equal(verifiedRefusal(rows, randomUUID(), nonce), false)
  assert.equal(verifiedRefusal(rows, launch, randomUUID()), false)
  assert.throws(() => guard.begin(agent, request), /blocked/)
  for (const mode of ['file', 'found', 'error', 'late']) {
    const attempt = make()
    const ticket = attempt.begin(agent, request)
    file = mode === 'file' ? 'other' : f.guardShell
    code = mode === 'found' ? null : mode === 'error' ? 'other' : 'SUBPROCESS_EXECUTABLE_NOT_FOUND'
    if (mode === 'late') phase = undefined
    await assert.rejects(attempt.resolve(ticket, provider, undefined, signal, resolve), /blocked/)
  }
  assert.equal(rows.length, 1)
})

function pair() {
  const events = [],
    program = [],
    exits = [],
    markers = new Map()
  let failure = false,
    pending
  const open = guardRecorder({
    ...f,
    launch,
    cwd: f.folder,
    verify() {},
    record: entry => events.push(entry),
    requestStop(id, nonce) {
      if (failure) throw Error('marker failed')
      markers.set(id, nonce)
    },
    refuse: reason => {
      throw Error(reason)
    },
    spawn(file, args, { cwd, env }) {
      const id = env.LAB_TERMINAL_INSTANCE
      const shown = Object.fromEntries(
        Object.entries(f.env)
          .filter(
            ([key]) => !['SYSTEMDRIVE', 'LOGONSERVER', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME'].includes(key)
          )
          .map(([key, value]) => [key.toUpperCase(), value])
      )
      pending = { id, pid: 42, launch }
      program.push({
        ...pending,
        type: 'start',
        transport: 'pipe',
        ppid: 8,
        execPath: file,
        argv: [file, ...args],
        execArgv: [],
        cwd,
        tty: { stdin: false, stdout: false },
        env: { ...shown, TERM: env.TERM },
        envNames: Object.keys(env),
        session: true,
        identity: {
          USERNAME: 'synthetic',
          USERDOMAIN: 'synthetic',
          COMPUTERNAME: 'synthetic',
          LOGONSERVER: 'synthetic'
        }
      })
      return { pid: 42, onExit: fn => exits.push(fn), kill: () => assert.fail('native stop') }
    }
  })
  function start() {
    return open(f.profile.path, f.profile.args, {
      name: 'xterm-256color',
      cwd: f.folder,
      cols: 80,
      rows: 20,
      useConptyDll: true,
      env: sessionEnv
    })
  }
  function finish() {
    program.push({ ...pending, type: 'exit', reason: 'release', nonce: markers.get(pending.id) })
    exits.at(-1)({ exitCode: 0, signal: null })
  }
  return { events, program, start, finish, exits, markers, fail: value => (failure = value) }
}

test('failed marker remains visible on retry, undefined exit never suppresses a cooperative release', () => {
  const p = pair()
  const first = p.start()
  p.fail(true)
  assert.throws(() => first.kill(), /marker failed/)
  p.fail(false)
  p.exits[0]({ exitCode: undefined })
  first.kill()
  first.kill()
  assert.equal(p.markers.size, 1)
  assert.ok(p.events.some(row => row.type === 'node-pty.failure'))
  assert.equal(verifiedRecorders(p.events, p.program, launch), false)
})

function complete() {
  const p = pair()
  for (let i = 0; i < 2; i++) {
    const owner = p.start()
    owner.kill()
    p.finish()
    owner.kill()
  }
  return { a: p.events, b: p.program }
}

test('duplicate A success cannot mask B lease expiry or B nonzero exit, including reused numbers', () => {
  const { a, b } = complete()
  assert.equal(verifiedRecorders(a, b, launch), true)
  assert.equal(b[0].pid, b[2].pid)
  const mutations = [
    (a, b) => {
      b[3].reason = 'lease expired'
      b.push(b[1])
    },
    a => {
      a[5].exitCode = 1
      a.push(a[2])
    },
    a => a.splice(1, 1),
    a => a.reverse(),
    a => a.push(a[2]),
    a => a.pop(),
    a => {
      a[5].signal = 'SIGTERM'
    },
    a => {
      delete a[5].exitCode
    },
    a => {
      a[5].id = a[2].id
    },
    a => {
      a[2].launch = randomUUID()
    },
    (a, b) => {
      b[3].nonce = b[1].nonce
    },
    (a, b) => {
      b[1].reason = 'stdin end'
    },
    (a, b) => b.reverse(),
    (a, b) => b.push({ type: 'input' }),
    (a, b) => b.splice(1, 1),
    (a, b) => b.push({ ...b[3], type: 'signal' }),
    (a, b) => b.push(b[0]),
    (a, b) => {
      b[3].exitCode = 1
    },
    (a, b) => {
      b[3].pid = 79
    },
    a => {
      a[5].reason = 'timeout'
    },
    a => a.push(null)
  ]
  for (const mutate of mutations) {
    const copy = structuredClone({ a, b })
    mutate(copy.a, copy.b)
    assert.equal(verifiedRecorders(copy.a, copy.b, launch), false, String(mutate))
  }
})

function terminalRun() {
  const { a, b } = complete()
  const launches = ['0-setup', '1-terminal', '2-restart', '3-default-blocked'].map((label, i) => ({
    label,
    launch: i === 1 ? launch : randomUUID(),
    workspaceNonce: i === 1 ? randomUUID() : undefined,
    nonce: randomUUID(),
    hostPid: 8
  }))
  const rows = launches.flatMap(({ launch, nonce, workspaceNonce }, i) => [
    { type: 'guard-start', launch },
    { type: 'guard-module', name: 'subprocess-local', launch },
    { type: 'guard-module', name: 'api-terminal-controller', launch },
    { type: 'guard-module', name: 'host-open-in-app', launch },
    { type: 'guard-module', name: 'workspace-changes', launch },
    ...(i === 1 ? [{ type: 'workspace-git-unavailable', launch, nonce: workspaceNonce }] : []),
    ...(i === 1 ? a : i === 3 ? [{ type: 'default-refused', request: 'r', launch, nonce }] : []),
    { type: 'guard-end', launch, code: 0, fault: false }
  ])
  return { rows, b, launches }
}

for (const [name, mutate] of Object.entries({
  'missing inventory': rows =>
    rows.splice(
      rows.findIndex(r => r.name === 'host-open-in-app'),
      1
    ),
  'missing workspace': (rows, i) => rows.splice(i - 1, 1),
  'repeated workspace': (rows, i) => rows.splice(i, 0, rows[i - 1]),
  'unknown module': (rows, i) => (rows[i - 1].name = 'other'),
  'malformed module': (rows, i) => (rows[i - 1].skipped = true),
  'missing receipt': (rows, i) => rows.splice(i, 1),
  'repeated receipt': (rows, i) => rows.splice(i, 0, rows[i]),
  'receipt before adaptation': (rows, i) => rows.splice(i - 1, 0, ...rows.splice(i, 1)),
  'receipt after recorder': (rows, i) => rows.splice(i + 1, 0, ...rows.splice(i, 1)),
  'wrong launch': (rows, i) => (rows[i].launch = rows[0].launch),
  'wrong challenge': (rows, i) => (rows[i].nonce = randomUUID()),
  'empty challenge': (rows, i) => (rows[i].nonce = ''),
  'unexpected field': (rows, i) => (rows[i].fault = true),
  'sticky guard failure': rows => (rows.at(-1).fault = true)
})) {
  test('terminal run rejects ' + name, () => {
    const { rows, b, launches } = terminalRun()
    assert.ok(verifiedRun(rows, b, launches, f))
    mutate(
      rows,
      rows.findIndex(row => row.type === 'workspace-git-unavailable')
    )
    assert.equal(verifiedRun(rows, b, launches, f), false)
  })
}

test('four launches require final Host receipts, successful guards and the same policy on both starts', () => {
  const { rows, b, launches } = terminalRun()
  assert.ok(verifiedRun(rows, b, launches, f))
  assert.ok(!verifiedRun(rows.slice(0, -1), b, launches, f))
  assert.ok(!verifiedRun([...rows, rows.at(-2)], b, launches, f))
  const changed = structuredClone(b)
  changed[2].cwd = temp
  assert.ok(!verifiedRun(rows, changed, launches, f))
  const instance = randomUUID()
  const exit = {
    code: 0,
    signal: null,
    final: {
      phase: 'exit:0',
      launch,
      blocked: [],
      mainSpawns: [{ type: 'spawn', file: policy.node, args: host().args }],
      host: {
        instances: [instance],
        guarded: 1,
        pids: [8],
        exits: [{ instance, pid: 8, code: 0, signal: null }]
      }
    }
  }
  const valid = e => verifiedMain(e, launch, policy.node, policy.script)
  assert.ok(valid(exit))
  for (const change of [
    e => e.blocked.push({}),
    e => e.host.exits.push(e.host.exits[0]),
    e => (e.host.exits[0].code = 2),
    e => (e.phase = 'will-quit'),
    e => (e.launch = randomUUID())
  ]) {
    const copy = structuredClone(exit)
    change(copy.final)
    assert.ok(!valid(copy))
  }
  for (const malformed of ['\n', 'null\n', '{}', '{"at":2,"at":3,"launch":"' + launch + '"}\n'])
    assert.throws(() => journal(malformed))
})

test('direct pipe fixture waits for exit and drain, never tries native termination', () => {
  for (const mode of ['clean', 'duplicate', 'error', 'missing', 'held', 'blocked', 'lifetime', 'release']) {
    const child = fakeChild(),
      clock = new Clock(),
      errors = [],
      exits = []
    const pty = pipeTerminal(child, error => errors.push(error), clock)
    pty.onExit(exit => exits.push(exit))
    if (mode === 'lifetime') clock.callback(11 * 60000)()
    else if (mode === 'release') {
      pty.requested()
      clock.callback(5000)()
    } else if (mode === 'blocked') {
      child.stdin.write = () => false
      pty.write('z')
      clock.callback(2000)()
    } else if (mode === 'error') child.stdout.emit('error', Error())
    else {
      if (mode !== 'missing') child.exit()
      if (mode === 'duplicate') child.exit()
      if (mode === 'held') clock.callback(2000)()
      else child.close()
    }
    assert.equal(errors.length === 0, mode === 'clean')
    assert.equal(exits.length, 1)
    assert.equal(clock.pending.size, 0)
    assert.equal(child.requests, 0)
  }
})

test('recorder lease, clean close without end, IO errors, backpressure and write failure are terminal', () => {
  for (const mode of ['release', 'lease', 'close', 'input', 'output', 'stuck', 'write', 'drain']) {
    const input = stream(),
      output = stream(),
      clock = new Clock(),
      log = [],
      codes = []
    const marker = randomUUID()
    output.write = () => !['stuck', 'drain'].includes(mode)
    runRecorder({
      input,
      output,
      clock,
      start: { type: 'start' },
      write(row) {
        if (mode === 'write') throw Error('journal')
        log.push(row)
      },
      finish: code => codes.push(code),
      release: () => marker
    })
    if (mode === 'lease') clock.time = 600000
    if (mode === 'drain') output.emit('drain')
    if (mode === 'stuck') clock.callback(2000)()
    if (mode === 'input') input.emit('error', Error())
    if (mode === 'output') output.emit('error', Error())
    if (mode === 'close') input.emit('close')
    if (!codes.length) clock.callback(40)()
    input.emit('end')
    output.emit('close')
    assert.equal(codes.length, 1)
    assert.equal(codes[0] === 0, mode === 'release' || mode === 'drain')
    assert.equal(clock.pending.size, 0)
  }
})

test('protocol frames, partial messages and queued writes have finite limits', async () => {
  assert.throws(() => launcher.protocol(stream()), /Unowned/)
  for (const mode of ['read', 'write', 'truncated', 'clean']) {
    const child = fakeChild(),
      reader = stream(),
      writer = stream()
    child.stdio.push(writer, reader)
    const owner = ownPipes(child, { failed() {}, exited() {}, retire() {}, clock: new Clock() })
    const input = launcher.protocol(reader),
      output = launcher.protocol(writer)
    assert.equal(input.accept(Buffer.from('x')), true)
    if (mode === 'read') assert.equal(input.accept({ length: 32 * 1024 * 1024 }), false)
    else if (mode !== 'truncated') assert.equal(input.accept(Buffer.from('\0')), true)
    if (mode === 'write') {
      writer.writableLength = 32 * 1024 * 1024
      assert.throws(() => output.send({}), /protocol pipe/)
    }
    reader.emit('close')
    if (mode !== 'clean') assert.equal(input.accept(Buffer.from('\0')), false)
    child.exit()
    child.close()
    if (mode === 'clean') await owner.done
    else await assert.rejects(owner.done, /protocol/)
    assert.equal(input.accept(Buffer.from('\0')), false)
  }
})

test('the main spawn tap persists every refusal, and fails closed even when the log write fails', () => {
  const code = source('lifecycle-preload.cjs')
  const section = code.slice(
    code.indexOf('function denyTerminal'),
    code.indexOf('mod.syncBuiltinESMExports()')
  )
  const { config, args, options } = host()
  const records = [],
    probe = { blocked: [], host: { guarded: 0 } }
  let writes = true
  const cp = { spawn: () => assert.fail('unexpected spawn') }
  vm.runInNewContext(section, {
    config,
    probe,
    cp,
    now: () => 1,
    require: name => (name === 'node:path' ? win32 : policy),
    fs: {
      appendFileSync(file, line) {
        if (!writes) throw Error('journal unavailable')
        assert.equal(file, f.blockedLog)
        records.push(JSON.parse(line))
      }
    }
  })
  assert.throws(() => cp.spawn(policy.node, args, { ...options, detached: true }), /Refused/)
  for (const method of ['spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork'])
    assert.throws(() => cp[method](), /Refused/)
  assert.equal(records.length, 7)
  assert.ok(records.every(row => row.launch === launch))
  writes = false
  assert.throws(() => cp.exec(), /journal unavailable/)
  assert.equal(probe.blocked.length, 8)
  assert.equal(probe.mainSpawns.length, 0)
})

test('parent guards run before resolution, and cached or bypassed loaders are refused without loading the package', () => {
  const code = source('owned-playwright.cjs')
  for (const mode of ['ambient', 'cached', 'miss', 'drift']) {
    let requested = false,
      removed = false
    const require = name => {
      if (name === './playwright-policy.cjs') return browser
      if (name === './playwright-launcher.cjs') return launcher
      if (name === 'node:crypto') return { createHash }
      if (name === 'node:fs')
        return {
          readFileSync: file => (mode === 'drift' ? 'changed' : dependency('playwright-core/' + file))
        }
      if (name === 'node:module')
        return {
          registerHooks() {
            return {
              deregister() {
                removed = true
              }
            }
          }
        }
      if (name === 'node:url') return { pathToFileURL: file => ({ href: file }) }
      if (name === 'node:path')
        return { join: (...names) => names.filter(Boolean).join('/'), dirname: () => '' }
      if (name === 'playwright-core') {
        requested = true
        return {}
      }
      assert.fail('unexpected import')
    }
    require.cache = mode === 'cached' ? { 'lib/coreBundle.js': {} } : {}
    require.resolve = () => {
      if (mode === 'ambient') assert.fail('late parent check')
      return 'index.js'
    }
    const process = { env: mode === 'ambient' ? { PWDEBUG: '1' } : {} }
    assert.throws(
      () => vm.runInNewContext(code, { module: {}, require, process }),
      /parent settings|already loaded|not applied|Unreviewed/
    )
    assert.equal(requested, mode === 'miss')
    assert.equal(removed, mode === 'miss')
  }
})

test('a handle without a spawn receipt never gains stop authority, even if the error is late', async () => {
  const child = fakeChild()
  delete child.pid
  const clock = new Clock()
  const owner = ownPipes(child, { clock, failed() {}, exited() {}, retire() {} })
  void owner.force()
  clock.callback(5000)()
  await assert.rejects(owner.done, /missing direct launch receipt/)
  child.emit('error', Error('late'))
  assert.equal(child.requests, 0)
})

test('customer origin cannot replace the frozen launch guard or record an unobserved launch', () => {
  const guard = source('owned-playwright.cjs')
  const facade = guard.slice(
    guard.indexOf('module.exports = Object.freeze'),
    guard.indexOf('  if (!guarded)')
  )
  const module = {}
  vm.runInNewContext(facade, { module, launch: assert.fail, raw: {} })
  const electron = module.exports._electron
  assert.ok(Object.isFrozen(electron))
  const original = electron.launch
  const probe = source('../../scripts/origin-probe.mjs')
  assert.doesNotMatch(probe, /electron\.launch\s*=/)
  assert.match(probe, /inspectLaunch\([^]*?inspectProfile\([^]*?launches\.push\([^]*?screenWitness\.run\(/)
  assert.throws(
    () => vm.runInNewContext('"use strict"; electron.launch = () => {}', { electron }),
    /read only|read-only/
  )
  assert.equal(electron.launch, original)
})

test('an already closed Playwright handle cannot dispatch a new close request', async () => {
  const { child, owner } = owned()
  child.exit()
  child.close()
  await owner.done
  let dispatched = false
  await assert.rejects(
    owner.close(() => {
      dispatched = true
    }),
    /close failed/
  )
  assert.equal(dispatched, false)
  assert.equal(child.requests, 0)
})
