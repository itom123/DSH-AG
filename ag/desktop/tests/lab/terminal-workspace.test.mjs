// Read-only. Exercise the installed DSH listener and the guard's actual hooks
// inside an isolated context. No driver, Host, native module or hook is loaded.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import vm from 'node:vm'
import { verifyFinal } from './lifecycle-owner.mjs'
import { adaptTerminal, inertInspector, terminalModules } from './terminal-adapter.mjs'
import { identifier } from './terminal-owner.mjs'
import { verifiedGuard, verifiedWorkspace } from './terminal-evidence.mjs'

const launch = '10000000-0000-0000-0000-000000000001'
const workspaceNonce = '20000000-0000-0000-0000-000000000002'
const arm = JSON.stringify({ launch, nonce: workspaceNonce })
const guardURL = 'file:///fixture/tests/lab/terminal-guard.mjs'
const dependencies = process.env.LAB_SOURCE_DEPENDENCIES ?? join(import.meta.dirname, '../../node_modules')
const source = file => readFileSync(join(import.meta.dirname, file), 'utf8')
const entry = name => '@deepseek-ai/dsh-' + name + '/lib/index.js'
const names = ['subprocess-local', 'api-terminal-controller', 'host-open-in-app', 'workspace-changes']
const raw = Object.fromEntries(names.map(n => [n, readFileSync(join(dependencies, entry(n)), 'utf8')]))
const guard = source('terminal-guard.mjs')
const body = guard.slice(guard.indexOf('export let boundary')).replaceAll('export ', '')
const install = new vm.Script(body.replaceAll('import.meta.url', 'guardURL') + '\ninstallTerminalGuard')
function section(text, from, to) {
  const start = text.indexOf(from)
  const end = text.indexOf(to, start + from.length)
  assert.ok(start >= 0 && end > start)
  return text.slice(start, end)
}

function fixture(label = '1-terminal', marker = arm) {
  const rows = [],
    blocked = [],
    calls = []
  let hooks,
    exit,
    checks = 0
  const forbidden = () => {
    calls.push('unexpected external operation')
    assert.fail(calls.at(-1))
  }
  const cp = { spawn: forbidden }
  const context = vm.createContext({
    guardURL,
    URL,
    Buffer,
    terminalModules,
    adaptTerminal,
    inertInspector,
    identifier,
    cp,
    net: { Socket: class {} },
    process: {
      platform: 'win32',
      once(event, fn) {
        assert.equal(event, 'exit')
        exit = fn
      }
    },
    policy: {
      fixture: () => ({
        profile: { path: 'fixture-node' },
        guardShell: 'missing',
        spawnLog: 'log',
        blockedLog: 'denied'
      }),
      verify() {
        checks++
      }
    },
    join: (...parts) => parts.join('/'),
    readFileSync(file) {
      assert.equal(file, 'lab/workspace-turn.json')
      if (!marker) throw Error('absent')
      return marker
    },
    appendFileSync(file, line) {
      assert.ok(['log', 'denied'].includes(file))
      const target = file === 'log' ? rows : blocked
      target.push(JSON.parse(line))
    },
    syncBuiltinESMExports() {},
    registerHooks(value) {
      hooks = value
    },
    AsyncLocalStorage: class {},
    defaultBoundary: () => ({}),
    // Stop at the last admission check. Never dispatch even a pipe child.
    guardRecorder: deps => deps.verify
  })
  install.runInContext(context)({ label, launch, work: 'lab' })
  const lab = vm.runInContext('boundary', context)
  const load = (
    name,
    { url = 'file:///fixture/node_modules/' + entry(name), text = raw[name], format = 'module' } = {}
  ) => hooks.load(url, {}, () => ({ format, source: text })).source
  const adapted = {}
  function prepare(omit) {
    for (const name of names) if (name !== omit) adapted[name] = load(name)
  }
  function end(success) {
    exit(0)
    assert.deepEqual(calls, [])
    assert.equal(rows.at(-1).fault, !success)
    assert.equal(verifiedGuard(rows, { launch, label, workspaceNonce }), success)
    assert.ok(blocked.every(row => row.launch === launch))
  }
  function denied(reason) {
    assert.throws(() => lab.pty.spawn(), /unplanned recorder/)
    assert.deepEqual(
      blocked.map(row => row.kind),
      [reason, 'unplanned recorder']
    )
    assert.equal(checks, 1)
    end(false)
  }
  return {
    lab,
    load,
    prepare,
    adapted,
    hooks,
    rows,
    blocked,
    cp,
    forbidden,
    end,
    denied,
    checks: () => checks
  }
}

async function turns(f, { original, header = { cwd: 'synthetic' }, type = 'turn/start' } = {}) {
  const promises = [],
    starts = [],
    lookups = [],
    messages = []
  const text = original ? raw['workspace-changes'] : f.adapted['workspace-changes']
  const apply = vm.runInNewContext(
    section(text, 'function eligible(session) {', '\n//#endregion\nexport { Config, apply, inject, name };') +
      '\napply',
    {
      lab: f.lab,
      AbortController,
      tmpdir: () => 'lab',
      TurnRecorder: class {
        constructor(session, cwd, options) {
          promises.push(options.git)
        }
        start(turn) {
          starts.push(turn)
        }
      }
    }
  )
  const provider = vm.runInNewContext(
    '({' +
      section(
        f.adapted['subprocess-local'],
        'async resolveExecutable(command, env, signal) {',
        '\n\texecutableCandidates('
      ) +
      '})',
    { lab: f.lab, childEnv: f.forbidden, isAbsolute: f.forbidden }
  )
  let receive
  apply(
    {
      logger: { info: message => messages.push(message) },
      get() {},
      effect() {},
      provide() {},
      on(event, fn) {
        if (event === 'session/event') receive = fn
      },
      subprocess: {
        spawn: f.forbidden,
        resolveExecutable(...args) {
          lookups.push(args[0])
          return provider.resolveExecutable(...args)
        }
      }
    },
    { timeoutMs: 3000, outputMaxBytes: 1024, maxFiles: 1, maxFileBytes: 1, diffTimeoutMs: 100 }
  )
  const session = { id: 'session-example', header }
  for (const turn of [1, 2]) receive(session, { type, data: { turn } })
  for (const value of await Promise.all(promises)) assert.equal(value, null)
  assert.ok(messages.every(message => message.includes('git is unavailable')))
  return { starts, lookups, unavailable: messages.length }
}

test('unadapted opening turn faults even when DSH catches the Git provider refusal', async () => {
  const f = fixture()
  f.prepare()
  assert.deepEqual(await turns(f, { original: true }), { starts: [1, 2], lookups: ['git'], unavailable: 1 })
  f.denied('unexpected executable lookup')
})

test('one held-turn Git absence is cached across turns, before both recorder admissions', async () => {
  const f = fixture()
  f.prepare()
  assert.deepEqual(await turns(f), { starts: [1, 2], lookups: [], unavailable: 1 })
  assert.ok(verifiedWorkspace(f.rows, { launch, workspaceNonce }))
  for (let i = 0; i < 2; i++) f.lab.pty.spawn()
  assert.equal(f.checks(), 3)
  assert.deepEqual(f.blocked, [])
  f.end(true)
})

for (const [name, options] of Object.entries({
  idle: { type: 'user/message' },
  subagent: { header: { cwd: 'synthetic', origin: 'subagent' } },
  delegated: { header: { cwd: 'synthetic', delegationDepth: 1 } },
  'missing cwd': { header: {} }
})) {
  test(name + ' cannot consume the held-turn receipt', async () => {
    const f = fixture()
    f.prepare()
    assert.deepEqual(await turns(f, options), { starts: [], lookups: [], unavailable: 0 })
    assert.ok(!verifiedWorkspace(f.rows, { launch, workspaceNonce }))
    assert.throws(() => f.lab.pty.spawn(), /unplanned recorder/)
    assert.deepEqual(
      f.blocked.map(row => row.kind),
      ['unplanned recorder']
    )
    f.end(false)
  })
}

for (const [name, label, marker, reason] of [
  ...['0-setup', '2-restart', '3-default-blocked'].map(label => [
    label,
    label,
    arm,
    'unexpected workspace Git discovery'
  ]),
  ['unarmed', '1-terminal', null, 'workspace Git discovery outside held turn'],
  ['partial', '1-terminal', '{', 'workspace Git discovery outside held turn'],
  ['replayed launch', '1-terminal', arm.replace(launch, workspaceNonce), 'unbound workspace Git discovery'],
  [
    'invalid challenge',
    '1-terminal',
    arm.replace(workspaceNonce, 'wrong'),
    'unbound workspace Git discovery'
  ],
  ['duplicate key', '1-terminal', '{"nonce":"wrong",' + arm.slice(1), 'unbound workspace Git discovery']
]) {
  test('refuse workspace discovery during ' + name, async () => {
    const f = fixture(label, marker)
    f.prepare()
    await assert.rejects(turns(f), new RegExp(reason))
    f.denied(reason)
  })
}

for (const [name, action, reason] of [
  ['another plugin instance', f => turns(f), 'unexpected workspace Git discovery'],
  ['Git outside workspace', f => f.lab.checkResolver('git'), 'unexpected executable lookup'],
  ['another program', f => f.lab.checkResolver('other'), 'unexpected executable lookup'],
  [
    'overridden profile environment',
    f => f.lab.checkResolver('fixture-node', {}),
    'unexpected executable lookup'
  ],
  ['default outside request', f => f.lab.checkResolver('missing'), 'unexpected executable lookup'],
  [
    'ordinary subprocess',
    f => {
      const spawn = section(
        f.adapted['subprocess-local'],
        'spawn(spec) {',
        '\n\t\tvalidateSubprocessSpec(spec);'
      )
      vm.runInNewContext('({' + spawn + '}}).spawn({})', { lab: f.lab })
    },
    'ordinary subprocess'
  ],
  ...[
    ['resolveLaunch', 'app lookup'],
    ['launchResolved', 'app launch']
  ].map(([fn, kind]) => [
    kind,
    f => {
      const body = section(f.adapted['host-open-in-app'], 'async function ' + fn + '(', '\n}')
      return vm.runInNewContext('(' + body + '\n})()', { lab: f.lab })
    },
    kind
  ]),
  ['native PTY', f => f.hooks.resolve('node-pty', {}, f.forbidden), 'native terminal'],
  ['native subpath', f => f.hooks.resolve('node-pty/lib', {}, f.forbidden), 'native terminal'],
  [
    'resolved PTY',
    f => f.hooks.resolve('alias', {}, () => ({ url: 'file:///node-pty/lib/index.js' })),
    'native terminal'
  ],
  ['ConPTY', f => f.hooks.resolve('alias', {}, () => ({ url: 'file:///conpty.node' })), 'native terminal'],
  ...['fork', 'createTerminal', 'open'].map(alias => [alias, f => f.lab.pty[alias](), 'pty alias']),
  ...['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'].map(method => [
    'child_process.' + method,
    f => f.cp[method](),
    'child_process.' + method
  ])
]) {
  test('after workspace discovery still refuse ' + name, async () => {
    const f = fixture()
    f.prepare()
    await turns(f)
    await assert.rejects(async () => action(f), { message: 'Terminal lab refused ' + reason })
    f.denied(reason)
  })
}

test('the app catalogue stays empty without probing the OS', async () => {
  const f = fixture()
  f.prepare()
  const body = f.adapted['host-open-in-app'].match(/async function resolveOpenInAppApps\(\) \{.*?\}/)[0]
  const apps = await vm.runInNewContext('(' + body + ')()', { Map })
  assert.deepEqual(apps, new Map())
  await turns(f)
  f.end(true)
})

test('a missing inventory module refuses discovery before any recorder', async () => {
  const f = fixture()
  f.prepare('host-open-in-app')
  await assert.rejects(turns(f), /unexpected workspace Git discovery/)
  f.denied('unexpected workspace Git discovery')
})

test('an aborted opening turn cannot arm either recorder', () => {
  const f = fixture()
  f.prepare()
  assert.throws(() => f.lab.workspaceGitUnavailable(AbortSignal.abort()), /unexpected workspace Git/)
  assert.ok(!verifiedWorkspace(f.rows, { launch, workspaceNonce }))
  f.denied('unexpected workspace Git discovery')
})

test('a third recorder remains a sticky fault', async () => {
  const f = fixture()
  f.prepare()
  await turns(f)
  f.lab.pty.spawn()
  f.lab.pty.spawn()
  assert.throws(() => f.lab.pty.spawn(), /unplanned recorder/)
  assert.equal(f.checks(), 3)
  assert.deepEqual(
    f.blocked.map(row => row.kind),
    ['unplanned recorder']
  )
  f.end(false)
})

for (const name of names) {
  test('refuse byte drift in ' + name, () => {
    const f = fixture()
    assert.throws(() => f.load(name, { text: raw[name] + ' ' }), /dependency drift/)
    f.denied('terminal dependency drift')
  })
}

// Isolate the structural check from the independent SHA-256 check. Even a
// hypothetical re-pin cannot authorize a missing or ambiguous substitution.
for (const [kind, pattern] of [
  ['resolver', /async function resolveGit\(ctx, signal\) \{.*?\n\}/s],
  ['lookup', /executable = await ctx\.subprocess\.resolveExecutable\("git", void 0, signal\);/]
]) {
  test('reject missing or repeated workspace ' + kind + ' independently of the digest', () => {
    const code = source('terminal-adapter.mjs')
    const adapt = vm.runInNewContext(
      code.slice(code.indexOf('const pins =')).replaceAll('export ', '') +
        '\nfunction createHash() { return { update() { return this }, digest() { return pins["workspace-changes"] } } }\nadaptTerminal'
    )
    const text = raw['workspace-changes']
    const seam = text.match(pattern)[0]
    for (const copies of [0, 2]) {
      const changed = text.replace(seam, () => seam.repeat(copies))
      assert.throws(
        () => adapt('workspace-changes', changed, guardURL),
        /Missing or repeated terminal guard seam/
      )
    }
  })
}

for (const [name, options] of Object.entries({
  duplicate: {},
  'wrong format': { format: 'commonjs' },
  'other package root': { url: 'file:///other/node_modules/' + entry('workspace-changes') },
  query: { url: 'file:///fixture/node_modules/' + entry('workspace-changes') + '?v=2' }
})) {
  test('refuse workspace module with ' + name, () => {
    const f = fixture()
    if (name === 'duplicate') f.load('workspace-changes')
    assert.throws(() => f.load('workspace-changes', options), /unexpected terminal dependency/)
    f.denied('unexpected terminal dependency')
  })
}

test('the held turn, both launch gates and the final blocked log remain mandatory', () => {
  const driver = source('terminal-focus.mjs')
  assert.match(
    driver,
    /policy\.verify\(work\)[^]*?policy\.verify\(work\)[^]*?await playwright\._electron\.launch/
  )
  assert.match(
    driver,
    /workspace-turn\.json[^]*?await sendTurn\(h, 'HoldTurnAG-141[^]*?\.held, 'held Turn'[^]*?await rm\(arm\)[^]*?assert\.ok\(verifiedWorkspace\([^]*?await key\(h, .{3}, \['control'\]\)/
  )
  assert.match(
    driver,
    /verifiedGuard\(await jsonl\(spawnLog\), receipt\)[^]*?assert\.equal\(await readFile\(blockedLog, 'utf8'\), ''/
  )
  assert.match(driver, /verifiedRun\(report\.spawns, report\.program, report\.launches, f\)/)
  assert.match(driver, /const exit = await lifecycleExit\(h, evidence\)[^]*?verifiedMain\(exit, h\.launch,/)
})

test('the terminal Host tap and final receipt require ready even after a clean rollback', () => {
  // Exercise just the tap with the real journal observer and a synthetic IPC peer.
  const journal = {}
  vm.runInNewContext(source('host-journal.cjs'), { module: journal, require: () => ({}) })
  const tap = section(source('lifecycle-preload.cjs'), 'function tapHost(child)', 'function denyTerminal(')
  for (const [mode, accepted] of [
    ['ready', true],
    ['reply before callback', true],
    ['failed', false],
    ['premature receipt', false],
    ['missing receipt', false],
    ['late receipt', false],
    ['missing callback', false],
    ['callback after disconnect', false],
    ['duplicate receipt', false]
  ]) {
    const host = { launch, instances: [], pids: [], receipts: [], ready: [], exits: [] }
    let delivery
    const child = Object.assign(new EventEmitter(), {
      pid: 42,
      connected: true,
      killed: false,
      exitCode: null,
      signalCode: null,
      send({ type }, callback) {
        if (type === 'stop' && ['reply before callback', 'callback after disconnect'].includes(mode))
          delivery = callback
        else if (type !== 'stop' || mode !== 'missing callback') callback(null)
        return true
      }
    })
    vm.runInNewContext(tap + '\ntapHost(child)', {
      child,
      config: { terminalHost: {} },
      probe: { host },
      crypto: { randomUUID: () => 'host-instance' },
      now: () => 1,
      require(name) {
        assert.equal(name, './host-journal.cjs')
        return journal.exports
      }
    })
    child.send({ type: 'init' }, () => {})
    child.emit('message', { type: mode === 'failed' ? 'failed' : 'ready' })
    // The request must precede the reply. Transport can finish later, but only while connected.
    const stop = () => child.send({ type: 'stop' }, () => {})
    if (mode === 'premature receipt') {
      child.emit('message', { type: 'stopped' })
      assert.equal(host.receipts[0].invalid, true)
      assert.throws(stop, /Refused unverified Host request/)
    } else {
      stop()
      if (mode === 'late receipt') child.connected = false
      if (mode !== 'missing receipt') child.emit('message', { type: 'stopped' })
      if (mode === 'duplicate receipt') child.emit('message', { type: 'stopped' })
      if (mode === 'reply before callback') delivery(null)
    }
    child.connected = false
    child.emit('disconnect')
    if (mode === 'callback after disconnect') {
      assert.equal(host.receipts[0].invalid, true)
      delivery(null)
    }
    child.exitCode = 0
    child.emit('exit', 0, null)
    child.emit('close', 0, null)
    const [row] = host.receipts
    assert.equal(row.complete, true)
    assert.equal(!!row.invalid, !accepted, mode)
    const final = { pid: 7, phase: 'exit:0', host }
    const check = () => verifyFinal(final, launch, { pid: 7 }, { code: 0, signal: null })
    if (accepted) check()
    else assert.throws(check, /Missing main or Host exit evidence/)
    if (mode === 'failed') {
      // The final reader independently rejects an otherwise clean recovery receipt.
      delete row.invalid
      assert.throws(check, /Missing main or Host exit evidence/)
    }
  }
})

test('profile home selection requires one directory and only its two empty lock files', async () => {
  const text = source('terminal-focus.mjs')
  const select = text.match(/async function dshHome\(\) \{.*?\n\}/s)[0]
  const id = 'a'.repeat(64)
  const pair = [id + '.host-main-v1', id + '.host']
  const choose = (entries, mode, marker) =>
    vm.runInNewContext('(' + select + ')()', {
      assert: { ...assert, deepEqual: (a, b, message) => assert.deepEqual([...a], [...b], message) },
      data: 'lab',
      join: (...parts) => parts.join('/'),
      readdir: async () => [...entries],
      realpath: async path => (mode === 'redirect' ? 'elsewhere' : path),
      lstat: async path => {
        const fault = !marker || path.endsWith('/' + marker) ? mode : undefined
        return {
          isDirectory: () => path.endsWith('/' + id) && fault !== 'wrong home',
          isFile: () => pair.some(file => path.endsWith('/' + file)) && fault !== 'link',
          nlink: fault === 'hardlink' ? 2 : 1,
          size: fault === 'nonempty' ? 1 : 0
        }
      }
    })
  const valid = [...pair, id]
  assert.equal(await choose(valid), 'lab/harness/' + id)
  for (const invalid of [
    [],
    [id],
    [id, pair[0]],
    [id, pair[1]],
    [id, pair[0], 'b'.repeat(64) + '.host'],
    [...valid, 'other'],
    [...valid, 'b'.repeat(64)]
  ])
    await assert.rejects(choose(invalid))
  for (const name of [id.slice(1), id.toUpperCase(), 'g'.repeat(64)])
    await assert.rejects(choose([name, name + '.host', name + '.host-main-v1']), /One isolated Host home/)
  for (const mode of ['redirect', 'wrong home', 'link', 'hardlink', 'nonempty'])
    await assert.rejects(choose(valid, mode))
  for (const marker of pair) {
    for (const suffix of ['-journal', '-wal', '-shm'])
      await assert.rejects(choose([...valid, marker + suffix]), /Unexpected Host home entries/)
    for (const mode of ['link', 'hardlink', 'nonempty'])
      await assert.rejects(choose(valid, mode, marker), /Unexpected profile lock/)
  }
})
