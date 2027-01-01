import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AGENT,
  CERT_DIRS,
  CERT_FILES,
  PROBE_MARK,
  PROXY_BYPASS,
  PROXY_URLS,
  childEnvironment,
  type Entry,
  type EnvOptIn,
  type EnvironmentIo,
  type EnvironmentResult
} from '../src/main/host-environment.ts'
import {
  CHOICES,
  CONSENT_VERSION,
  GESTURE_MS,
  changeChoice,
  confirmation,
  effectiveOptIn,
  engineReport,
  environmentStatus,
  gestureGate,
  offered,
  provided,
  savedChoices,
  type Choice,
  type EnvironmentStatus,
  type Plan
} from '../src/main/environment-settings.ts'
import { workerRequest } from '../src/main/engine.ts'
import { Product } from '../src/main/product.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import type { NativeWindow } from '../src/main/native.ts'
import { idleWork } from '../src/main/lifecycle.ts'
import type { ToolSet } from '../src/main/workspace.ts'
import { nonce, parseSession } from '../src/main/client.ts'
import { issues } from '../src/shared.ts'
import { setLanguage } from '../src/i18n.ts'
import { grant, rejects, scratch, site } from './fixture.ts'

type Row = { id: string; control: string; checked: boolean; facts: string[] }
type Fact = {
  id: string
  label: string
  text: string
  trouble: boolean
  parts: { text: string; trouble: boolean }[]
}
const view: {
  environmentRows: (status: unknown) => Row[]
  engineRows: (status: unknown) => Fact[]
  environmentView: (status: unknown) => { rows: Row[]; facts: Fact[]; hidden: string[]; notes: string[] }
} = await import(new URL('../src/native/environment.mjs', import.meta.url).href)
const { engineRows, environmentRows, environmentView } = view

// Everything below is synthetic: a fake file system, a fake shell, a loopback AG and a reversible
// storage codec. No real profile, shell, agent socket, proxy or network is touched.
const SECRET = 'sentinel-secret-41'
const macSource = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  HOME: '/Users/t',
  USER: 't',
  SHELL: '/bin/zsh',
  HTTPS_PROXY: 'http://proxy.invalid:8080',
  http_proxy: 'http://user:' + SECRET + '@proxy.invalid:3128',
  SSH_AUTH_SOCK: '/private/tmp/launchd-sentinel/Listeners',
  OPENAI_API_KEY: 'sk-' + SECRET
}
type Item = Partial<Entry>
function fakeIo(options: { run?: EnvironmentIo['run']; agentOwner?: number } = {}) {
  const tree: Record<string, Item> = {
    '/usr/bin': { directory: true, uid: 0, mode: 0o755 },
    '/bin': { directory: true, uid: 0, mode: 0o755 },
    '/usr/sbin': { directory: true, uid: 0, mode: 0o755 },
    '/sbin': { directory: true, uid: 0, mode: 0o755 },
    '/bin/zsh': { file: true, uid: 0, mode: 0o755 },
    '/opt/homebrew/bin': { directory: true, uid: 501, mode: 0o755 },
    '/private/tmp/launchd-sentinel/Listeners': { socket: true, uid: options.agentOwner ?? 501, mode: 0o600 }
  }
  const io: Partial<EnvironmentIo> = {
    stat: async path => {
      const item = tree[path]
      return item && { directory: false, file: false, socket: false, uid: 0, mode: 0o755, size: 0, ...item }
    },
    read: async path => (path === '/etc/shells' ? '/bin/bash\n/bin/zsh\n' : undefined),
    names: async () => [],
    uid: () => 501,
    shell: () => '/bin/zsh',
    run:
      options.run ??
      (async () => {
        throw new Error('no shell may run')
      })
  }
  return io
}
const probe = (...entries: string[]) =>
  Buffer.from(`motd\n\0${PROBE_MARK}\0${entries.map(e => e + '\0').join('')}\0${PROBE_MARK}\0`)
const plan = (over: Partial<Plan> = {}): Plan => ({
  platform: 'darwin',
  source: {},
  managed: false,
  saved: [],
  ...over
})

test('personal choices are platform-specific, versioned, bounded and never the interactive shell', () => {
  assert.deepEqual(
    CHOICES.filter(c => offered(c, 'darwin')),
    ['proxy', 'ssh-agent', 'login-shell']
  )
  assert.deepEqual(
    CHOICES.filter(c => offered(c, 'win32')),
    ['proxy']
  )
  const all = { version: CONSENT_VERSION, enabled: ['login-shell', 'proxy', 'ssh-agent', 'proxy'] }
  assert.deepEqual(
    savedChoices({ version: CONSENT_VERSION, enabled: ['login-shell', 'proxy', 'ssh-agent'] }, 'darwin'),
    ['proxy', 'ssh-agent', 'login-shell']
  )
  assert.deepEqual(savedChoices({ version: CONSENT_VERSION, enabled: ['ssh-agent', 'proxy'] }, 'win32'), [
    'proxy'
  ])
  for (const value of [
    undefined,
    null,
    'proxy',
    ['proxy'],
    { enabled: ['proxy'] },
    { version: CONSENT_VERSION - 1, enabled: ['proxy'] },
    { version: CONSENT_VERSION + 1, enabled: ['proxy'] },
    { version: String(CONSENT_VERSION), enabled: ['proxy'] },
    { version: CONSENT_VERSION, enabled: 'proxy' },
    all,
    { version: CONSENT_VERSION, enabled: ['login-shell-interactive', 'PATH', '__proto__'] }
  ])
    assert.deepEqual(savedChoices(value, 'darwin'), [], JSON.stringify(value))
})

test('launch-option flags stay in effect and personal choices join them only on an unmanaged account', () => {
  const launch = { AG_DESKTOP_HOST_ENV: 'proxy, login-shell-interactive' }
  const everything: Choice[] = ['proxy', 'ssh-agent', 'login-shell']
  assert.deepEqual(effectiveOptIn(plan({ source: launch })), [
    'proxy',
    'login-shell',
    'login-shell-interactive'
  ])
  assert.deepEqual(effectiveOptIn(plan({ saved: everything })), ['proxy', 'ssh-agent', 'login-shell'])
  assert.deepEqual(effectiveOptIn(plan({ saved: everything, managed: true })), [])
  assert.deepEqual(effectiveOptIn(plan({ source: launch, saved: everything, managed: true })), [
    'proxy',
    'login-shell',
    'login-shell-interactive'
  ])
  // A raw list that bypassed validation still cannot add what a platform does not offer.
  assert.deepEqual(effectiveOptIn(plan({ platform: 'win32', saved: everything })), ['proxy'])
  assert.deepEqual(effectiveOptIn(plan({ source: { AG_DESKTOP_HOST_ENV: 'x'.repeat(300) + ',proxy' } })), [])
})

function hooks(options: { gesture?: boolean; answer?: boolean } = {}) {
  const calls = { activated: 0, confirm: [] as Choice[], save: [] as Choice[][] }
  return {
    calls,
    activated: () => {
      calls.activated++
      return options.gesture ?? true
    },
    confirm: async (choice: Choice) => {
      calls.confirm.push(choice)
      return options.answer ?? true
    },
    save: async (enabled: Choice[]) => {
      calls.save.push(enabled)
    }
  }
}

test('the page cannot turn a choice on by itself: bad input, managed accounts and missing input are refused', async () => {
  for (const [choice, enabled, platform] of [
    ['proxy', 'true', 'darwin'],
    ['proxy', 1, 'darwin'],
    ['proxy', undefined, 'darwin'],
    ['login-shell-interactive', true, 'darwin'],
    ['__proto__', true, 'darwin'],
    ['PATH', true, 'darwin'],
    [{ toString: () => 'proxy' }, true, 'darwin'],
    [42, true, 'darwin'],
    ['ssh-agent', true, 'win32'],
    ['login-shell', true, 'win32'],
    ['ssh-agent', false, 'win32']
  ] as const) {
    const h = hooks()
    await assert.rejects(
      changeChoice({ ...plan({ platform }), ...h, choice, enabled }),
      rejects('invalid'),
      String(choice)
    )
    assert.deepEqual(h.calls, { activated: 0, confirm: [], save: [] })
  }
  const managed = hooks()
  await assert.rejects(
    changeChoice({ ...plan({ managed: true }), ...managed, choice: 'proxy', enabled: true }),
    rejects('invalid')
  )
  assert.deepEqual(managed.calls, { activated: 0, confirm: [], save: [] })
  // No fresh input in the view: the dialog never opens.
  const scripted = hooks({ gesture: false })
  await assert.rejects(
    changeChoice({ ...plan(), ...scripted, choice: 'ssh-agent', enabled: true }),
    rejects('gesture')
  )
  assert.deepEqual(scripted.calls, { activated: 1, confirm: [], save: [] })
  // Cancel is a normal answer: nothing is stored.
  const declined = hooks({ answer: false })
  assert.equal(
    await changeChoice({ ...plan(), ...declined, choice: 'login-shell', enabled: true }),
    'declined'
  )
  assert.deepEqual(declined.calls, { activated: 1, confirm: ['login-shell'], save: [] })
})

test('a confirmed choice is saved in order, and turning off or an existing grant needs no dialog', async () => {
  const yes = hooks()
  assert.equal(
    await changeChoice({ ...plan({ saved: ['login-shell'] }), ...yes, choice: 'proxy', enabled: true }),
    'saved'
  )
  assert.deepEqual(yes.calls, { activated: 1, confirm: ['proxy'], save: [['proxy', 'login-shell']] })
  for (const over of [{ saved: ['proxy'] as Choice[] }, { source: { AG_DESKTOP_HOST_ENV: 'proxy' } }]) {
    const quiet = hooks()
    assert.equal(await changeChoice({ ...plan(over), ...quiet, choice: 'proxy', enabled: true }), 'unchanged')
    assert.deepEqual(quiet.calls, { activated: 0, confirm: [], save: [] })
  }
  const off = hooks({ gesture: false, answer: false })
  assert.equal(
    await changeChoice({
      ...plan({ saved: ['proxy', 'ssh-agent'], managed: true }),
      ...off,
      choice: 'ssh-agent',
      enabled: false
    }),
    'saved'
  )
  assert.deepEqual(off.calls, { activated: 0, confirm: [], save: [['proxy']] })
  const none = hooks()
  assert.equal(await changeChoice({ ...plan(), ...none, choice: 'proxy', enabled: false }), 'unchanged')
  assert.deepEqual(none.calls.save, [])
})

test('one real input in the view allows at most one confirmation, and only for a short time', () => {
  let now = 1_000_000
  const gate = gestureGate(() => now)
  assert.equal(gate.take(true), false)
  gate.input('mouseMove')
  gate.input('mouseWheel')
  assert.equal(gate.take(true), false)
  gate.input('mouseUp')
  now += GESTURE_MS
  assert.equal(gate.take(true), true)
  assert.equal(gate.take(true), false, 'consumed')
  gate.input('keyDown')
  now += GESTURE_MS + 1
  assert.equal(gate.take(true), false, 'expired')
  gate.input('rawKeyDown')
  assert.equal(gate.take(false), false, 'not focused or not this document')
  assert.equal(gate.take(true), false, 'a refused check also consumes the input')
  gate.input('mouseDown')
  now -= 10
  assert.equal(gate.take(true), false, 'clock went backwards')
})

test('the native confirmation names what is passed or run, defaults to Cancel and is translated', () => {
  for (const choice of CHOICES) {
    const box = confirmation(choice)
    assert.equal(box.buttons.length, 2)
    assert.equal(box.buttons[0], '取消')
    assert.equal(box.defaultId, 0)
    assert.equal(box.cancelId, 0)
    assert.equal(box.noLink, true)
    assert.equal(box.type, choice === 'proxy' ? 'question' : 'warning')
    assert.ok(box.detail.includes('下次启动引擎时生效'))
  }
  assert.ok(confirmation('proxy').detail.includes('HTTP(S)_PROXY'))
  assert.ok(confirmation('ssh-agent').detail.includes('SSH_AUTH_SOCK'))
  assert.ok(confirmation('login-shell').detail.includes('-l -c'))
  setLanguage('en')
  try {
    for (const choice of CHOICES) {
      const box = confirmation(choice)
      const text = [box.message, box.detail, ...box.buttons].join('\n')
      assert.ok(!/\p{Script=Han}/u.test(text), text)
      assert.equal(box.buttons[0], 'Cancel')
    }
    assert.ok(confirmation('login-shell').detail.includes('opens no interactive shell'))
  } finally {
    setLanguage('zh')
  }
})

const names = (env: NodeJS.ProcessEnv) => Object.keys(env).sort()
const proxyNames = [...PROXY_URLS, ...PROXY_BYPASS, ...CERT_FILES, ...CERT_DIRS]

test('launch contexts: choices reach the native Host and tool workers within their own names only', async () => {
  const runs: string[][] = []
  const run: EnvironmentIo['run'] = async (_shell, args) => {
    runs.push(args)
    return { stdout: probe('PATH=/opt/homebrew/bin:/usr/bin', 'OPENAI_API_KEY=sk-from-profile') }
  }
  const io = fakeIo({ run })
  const cache = new Map()
  const build = (saved: Choice[], request: { profile: 'native' | 'sdk-tools' | 'sdk-chat'; home?: string }) =>
    childEnvironment({
      ...request,
      platform: 'darwin',
      source: macSource,
      io,
      cache,
      optIn: new Set(effectiveOptIn(plan({ source: macSource, saved })))
    })
  const everything: Choice[] = ['proxy', 'ssh-agent', 'login-shell']
  const plain = await build([], { profile: 'native' })
  const chosen = await build(everything, { profile: 'native' })
  // The only new names are the proxy result and the agent socket. PATH changes in place.
  assert.deepEqual(
    names(chosen.env).filter(name => !names(plain.env).includes(name)),
    ['HTTPS_PROXY', 'NO_PROXY', 'SSH_AUTH_SOCK', 'no_proxy']
  )
  assert.equal(chosen.env.PATH?.split(':')[0], '/opt/homebrew/bin')
  assert.ok(!JSON.stringify(chosen.env).includes(SECRET), 'credentials and keys never pass')
  assert.ok(chosen.notes.includes('rejected http_proxy: credentials'))
  // A personal choice runs the login shell without -i, once for every child of the process.
  assert.deepEqual(runs.length, 1)
  assert.ok(runs[0].includes('-l') && runs[0].includes('-c') && !runs[0].includes('-i'))

  // The legacy SDK worker: a tool turn gets the proxy and PATH, never the agent socket. A
  // chat-only turn is byte for byte the same with or without any choice.
  const home = '/Users/t/Library/Application Support/AG/sdk'
  const tools = {} as ToolSet
  const worker = (o: { tools?: ToolSet; environment?: EnvOptIn[] }) =>
    childEnvironment({ ...workerRequest(o, home), platform: 'darwin', source: macSource, io, cache })
  const optIn = effectiveOptIn(plan({ source: macSource, saved: everything }))
  const toolTurn = await worker({ tools, environment: optIn })
  assert.equal(toolTurn.env.HTTPS_PROXY, macSource.HTTPS_PROXY)
  assert.equal(toolTurn.env[AGENT], undefined)
  assert.equal(toolTurn.env.HOME, home)
  const chat = await worker({ environment: optIn })
  assert.deepEqual(chat, await worker({}))
  assert.deepEqual(
    names(chat.env),
    [
      'CFFIXED_USER_HOME',
      'HOME',
      'LANG',
      'PATH',
      'TMPDIR',
      ...['APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'USERPROFILE']
    ].sort()
  )
  assert.equal(chat.env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin')
  assert.equal(runs.length, 1, 'the shared read is not repeated')

  // Only the launch-option flag asks for the interactive shell, and it is preserved.
  const launch = { ...macSource, AG_DESKTOP_HOST_ENV: 'login-shell-interactive' }
  await childEnvironment({
    profile: 'native',
    platform: 'darwin',
    source: launch,
    io,
    cache: new Map(),
    optIn: new Set(effectiveOptIn(plan({ source: launch })))
  })
  assert.ok(runs[1].includes('-i'))
  // An agent socket owned by someone else is refused even with the choice on.
  const foreign = await childEnvironment({
    profile: 'native',
    platform: 'darwin',
    source: macSource,
    io: fakeIo({ agentOwner: 0 }),
    cache: new Map(),
    optIn: new Set<EnvOptIn>(['ssh-agent'])
  })
  assert.equal(foreign.env[AGENT], undefined)
  assert.ok(foreign.notes.includes('rejected ' + AGENT))
})

test('the status and the engine report carry names, counts and reason codes, never a value', async () => {
  const run: EnvironmentIo['run'] = async () => ({ stdout: probe('PATH=/opt/homebrew/bin') })
  const optIn = new Set<EnvOptIn>(['proxy', 'ssh-agent', 'login-shell'])
  const built = await childEnvironment({
    profile: 'native',
    platform: 'darwin',
    source: { ...macSource, SSL_CERT_FILE: '/Users/t/' + SECRET + '.pem' },
    io: fakeIo({ run }),
    cache: new Map(),
    optIn
  })
  const report = engineReport(optIn, built)
  assert.deepEqual(report.optIn, ['proxy', 'ssh-agent', 'login-shell'])
  assert.deepEqual(report.proxy, {
    passed: ['HTTPS_PROXY', 'NO_PROXY', 'no_proxy'],
    rejected: [
      { name: 'http_proxy', reason: 'credentials' },
      { name: 'SSL_CERT_FILE', reason: 'file' }
    ]
  })
  assert.equal(report.agent, 'passed')
  assert.deepEqual(report.shell, { state: 'read' })
  assert.ok(report.path.kept >= 1 && report.path.added >= 1)
  const status = environmentStatus({ ...plan({ source: macSource, saved: ['proxy'] }), engine: report })
  const visible = JSON.stringify([status, environmentRows(status), engineRows(status)])
  for (const leak of [SECRET, 'proxy.invalid', 'launchd-sentinel', '/Users/t', 'zsh', '8080', 'homebrew'])
    assert.ok(!visible.includes(leak), leak)
  assert.ok(status.agentAvailable)

  // Notes are parsed into a fixed vocabulary. Anything else is dropped, never echoed.
  const notes = (...lines: string[]): EnvironmentResult => ({ env: {}, notes: lines })
  const all = new Set<EnvOptIn>(['proxy', 'ssh-agent', 'login-shell'])
  assert.deepEqual(engineReport(all, notes('login-shell failed: exit 127', 'rejected SSH_AUTH_SOCK')), {
    optIn: ['proxy', 'ssh-agent', 'login-shell'],
    path: { kept: 0, added: 0, dropped: 0 },
    proxy: { passed: [], rejected: [] },
    agent: 'rejected',
    shell: { state: 'failed', reason: 'exit' }
  })
  for (const [line, reason] of [
    ['login-shell failed: timeout', 'timeout'],
    ['login-shell failed: output-limit', 'output-limit'],
    ['login-shell failed: ' + SECRET, 'error'],
    ['login-shell skipped: macOS only', 'platform'],
    ['login-shell skipped: no supported account shell', 'shell']
  ])
    assert.equal(engineReport(all, notes(line)).shell?.reason, reason)
  const odd = engineReport(
    all,
    notes(
      'rejected HTTP_PROXY: http://user:' + SECRET + '@x',
      'rejected OPENAI_API_KEY: credentials',
      'rejected HTTPS_PROXY: scheme',
      'rejected HTTPS_PROXY: format',
      'PATH kept=3 added=99999999 dropped=1'
    )
  )
  assert.deepEqual(odd.proxy?.rejected, [{ name: 'HTTPS_PROXY', reason: 'scheme' }])
  assert.deepEqual(odd.path, { kept: 3, added: 0, dropped: 1 })
  assert.ok(odd.proxy?.passed.every(name => proxyNames.includes(name)))
  assert.equal(engineReport(new Set(), notes('rejected SSH_AUTH_SOCK')).agent, undefined)
})

test('each row says whether it is on now, at the next start, on by the launch option or unavailable', () => {
  const engine = (...optIn: EnvOptIn[]) => engineReport(new Set(optIn), { env: {}, notes: [] })
  const state = (s: ReturnType<typeof environmentStatus>) =>
    Object.fromEntries(s.choices.map(r => [r.id, r.state]))
  assert.deepEqual(state(environmentStatus({ ...plan({ saved: ['proxy'] }), engine: engine() })), {
    proxy: 'pending-on',
    'ssh-agent': 'off',
    'login-shell': 'off'
  })
  const later = environmentStatus({ ...plan({ saved: ['proxy'] }), engine: engine('proxy', 'ssh-agent') })
  assert.deepEqual(state(later), { proxy: 'on', 'ssh-agent': 'pending-off', 'login-shell': 'off' })
  assert.ok(later.pending)
  const launch = environmentStatus({
    ...plan({
      source: { AG_DESKTOP_HOST_ENV: 'ssh-agent,login-shell-interactive' },
      managed: true,
      saved: ['proxy']
    }),
    engine: engine('ssh-agent', 'login-shell', 'login-shell-interactive')
  })
  assert.deepEqual(state(launch), { proxy: 'managed', 'ssh-agent': 'launch', 'login-shell': 'launch' })
  assert.ok(launch.choices.find(r => r.id === 'login-shell')?.interactive)
  assert.ok(!launch.pending)
  const rows = environmentRows(launch)
  assert.deepEqual(
    rows.map(r => [r.id, r.control, r.checked]),
    [
      ['proxy', 'locked', false],
      ['ssh-agent', 'locked', true],
      ['login-shell', 'locked', true]
    ]
  )
  const windows = environmentStatus({
    ...plan({ platform: 'win32', source: { SSH_AUTH_SOCK: 'x' } }),
    engine: engine()
  })
  assert.deepEqual(state(windows), { proxy: 'off', 'ssh-agent': 'platform', 'login-shell': 'platform' })
  assert.deepEqual(
    environmentRows(windows).map(r => [r.id, r.control]),
    [
      ['proxy', 'switch'],
      ['ssh-agent', 'none'],
      ['login-shell', 'none']
    ]
  )
  assert.ok(environmentRows(windows)[1].facts.some(text => text.includes('命名管道')))
  assert.deepEqual(environmentRows(undefined), [])
  assert.deepEqual(engineRows({}), [])
})

// AG_DESKTOP_HOST_ENV can name what the helper never provides on this platform. That row stays
// unavailable with its reason, keeps no switch, says the option changed nothing, and locks nothing.
test('a launch option naming what this platform cannot provide never reads as on', () => {
  const state = (s: EnvironmentStatus) => Object.fromEntries(s.choices.map(r => [r.id, r.state]))
  const note = '启动选项 AG_DESKTOP_HOST_ENV 包含此项，但此系统不支持，因此没有传递或运行任何内容。'
  assert.deepEqual(
    (['darwin', 'win32', 'linux'] as const).map(platform => CHOICES.filter(c => provided(c, platform))),
    [['proxy', 'ssh-agent', 'login-shell'], ['proxy'], ['proxy', 'ssh-agent']]
  )
  // A personal choice is only ever offered where the helper provides it.
  for (const platform of ['darwin', 'win32', 'linux'] as const)
    for (const choice of CHOICES) assert.ok(!offered(choice, platform) || provided(choice, platform))
  const option = 'proxy,ssh-agent,login-shell-interactive'
  const engine = engineReport(new Set(['proxy', 'ssh-agent', 'login-shell', 'login-shell-interactive']), {
    env: {},
    notes: ['rejected SSH_AUTH_SOCK', 'login-shell skipped: macOS only']
  })
  const windows = environmentStatus({
    ...plan({ platform: 'win32', source: { AG_DESKTOP_HOST_ENV: option, SSH_AUTH_SOCK: 'x' } }),
    engine
  })
  assert.deepEqual(state(windows), { proxy: 'launch', 'ssh-agent': 'platform', 'login-shell': 'platform' })
  assert.deepEqual(
    windows.choices.map(r => [r.launch, r.offered]),
    [
      [true, true],
      [true, false],
      [true, false]
    ]
  )
  assert.ok(!windows.pending)
  const rows = environmentRows(windows) as (Row & { label: string; tone: string })[]
  assert.deepEqual(
    rows.map(r => [r.id, r.control, r.checked, r.tone, r.label, r.facts.includes(note)]),
    [
      ['proxy', 'locked', true, 'ready', '启动选项已开启', false],
      ['ssh-agent', 'none', false, 'muted', 'Windows 不适用', true],
      ['login-shell', 'none', false, 'muted', 'Windows 不适用', true]
    ]
  )
  // The running engine agrees: nothing passed or run, and a platform limit is not a fault.
  assert.deepEqual(
    engineRows(windows).map(r => [r.id, r.text, r.trouble]),
    [
      ['path', '0 项沿用 · 0 项新增 · 0 项丢弃', false],
      ['proxy', 'AG 的环境中没有代理设置', false],
      ['ssh-agent', '未传递：Windows 不适用', false],
      ['login-shell', '已跳过：仅 macOS', false]
    ]
  )
  // Only unsupported names: nothing is locked, the proxy switch still asks, no note claims a lock.
  const only = environmentStatus(
    plan({ platform: 'win32', source: { AG_DESKTOP_HOST_ENV: 'ssh-agent,login-shell' } })
  )
  assert.deepEqual(state(only), { proxy: 'off', 'ssh-agent': 'platform', 'login-shell': 'platform' })
  assert.deepEqual(
    environmentRows(only).map(r => [r.control, r.checked]),
    [
      ['switch', false],
      ['none', false],
      ['none', false]
    ]
  )
  assert.ok(!only.choices.some(r => r.state === 'launch'))
  // Without the option the Windows rows carry no such note.
  assert.ok(
    !environmentRows(environmentStatus(plan({ platform: 'win32' }))).some(r => r.facts.includes(note))
  )
  // Linux passes an owned agent socket but never reads a login shell. macOS provides both.
  const source = { AG_DESKTOP_HOST_ENV: 'ssh-agent,login-shell' }
  const linux = environmentStatus(plan({ platform: 'linux', source }))
  assert.deepEqual(state(linux), { proxy: 'off', 'ssh-agent': 'launch', 'login-shell': 'platform' })
  assert.ok(environmentRows(linux)[2].facts.includes(note) && !environmentRows(linux)[1].facts.includes(note))
  assert.deepEqual(state(environmentStatus(plan({ source }))), {
    proxy: 'off',
    'ssh-agent': 'launch',
    'login-shell': 'launch'
  })
  // A managed account keeps the same truth: on by the option where provided, unavailable elsewhere.
  assert.deepEqual(state(environmentStatus(plan({ platform: 'win32', source, managed: true }))), {
    proxy: 'managed',
    'ssh-agent': 'platform',
    'login-shell': 'platform'
  })
})

// A partly refused proxy keeps the passed names in ink. Only the refused names, with their reason
// codes, are trouble. The line reads as before and never carries a value.
test('the running engine marks only the refused or failed part of a fact', () => {
  const report = (proxy: unknown, extra = {}) =>
    engineRows({
      platform: 'darwin',
      engine: { optIn: ['proxy'], path: { kept: 2, added: 1, dropped: 0 }, proxy, ...extra }
    })
  const [path, partial] = report({
    passed: ['HTTPS_PROXY', 'NO_PROXY'],
    rejected: [
      { name: 'HTTP_PROXY', reason: 'credentials' },
      { name: 'SSL_CERT_FILE', reason: 'file' }
    ]
  })
  assert.deepEqual(path.parts, [{ text: '2 项沿用 · 1 项新增 · 0 项丢弃', trouble: false }])
  assert.deepEqual(partial.parts, [
    { text: '已传递 HTTPS_PROXY, NO_PROXY', trouble: false },
    { text: '已拒绝 HTTP_PROXY (含凭据)', trouble: true },
    { text: '已拒绝 SSL_CERT_FILE (文件不可用)', trouble: true }
  ])
  assert.equal(
    partial.text,
    '已传递 HTTPS_PROXY, NO_PROXY · 已拒绝 HTTP_PROXY (含凭据) · 已拒绝 SSL_CERT_FILE (文件不可用)'
  )
  assert.equal(partial.trouble, true)
  const [, refused] = report({ passed: [], rejected: [{ name: 'ALL_PROXY', reason: 'scheme' }] })
  assert.deepEqual(refused.parts, [{ text: '已拒绝 ALL_PROXY (协议不支持)', trouble: true }])
  const [, passed] = report({ passed: ['HTTPS_PROXY'], rejected: [] })
  assert.deepEqual([passed.parts, passed.trouble], [[{ text: '已传递 HTTPS_PROXY', trouble: false }], false])
  const [, empty] = report({ passed: [], rejected: [] })
  assert.deepEqual([empty.text, empty.trouble], ['AG 的环境中没有代理设置', false])
  // Outside Windows a refused or missing agent socket and a failed shell read stay trouble.
  const [, , agent, shell] = report(
    { passed: [], rejected: [] },
    { agent: 'rejected', shell: { state: 'failed', reason: 'timeout' } }
  )
  assert.deepEqual(
    [agent.text, agent.trouble, shell.text, shell.trouble],
    ['未传递：套接字不存在或不属于你', true, '读取失败：超时', true]
  )
  for (const row of [path, partial, refused, passed, empty, agent, shell])
    assert.equal(row.text, row.parts.map(p => p.text).join(' · '))
})

// The page leaves out what this platform never provides: no row, no switch and no engine fact for
// the Windows SSH agent or a non-macOS login shell, and one note says so. What the platform does
// provide keeps its row, its switch and its facts exactly as environmentRows and engineRows build them.
test('the page hides choices this platform cannot provide and keeps the supported ones unchanged', () => {
  const engine = engineReport(new Set(['proxy', 'ssh-agent', 'login-shell']), {
    env: { HTTPS_PROXY: 'x' },
    notes: ['PATH kept=35 added=2 dropped=0', 'rejected SSH_AUTH_SOCK', 'login-shell skipped: macOS only']
  })
  const ids = (rows: { id: string }[]) => rows.map(row => row.id)
  const windows = environmentStatus({ ...plan({ platform: 'win32' }), engine })
  const shown = environmentView(windows)
  assert.deepEqual(ids(shown.rows), ['proxy'])
  assert.deepEqual(shown.rows, environmentRows(windows).slice(0, 1))
  assert.deepEqual(shown.hidden, ['ssh-agent', 'login-shell'])
  assert.deepEqual(ids(shown.facts), ['path', 'proxy'])
  assert.deepEqual(shown.facts, engineRows(windows).slice(0, 2))
  assert.equal(shown.facts[0].text, '35 项沿用 · 2 项新增 · 0 项丢弃')
  assert.equal(shown.notes.length, 1)
  assert.match(shown.notes[0], /仅适用于 macOS.*Windows/)
  // The proxy switch stays an ordinary, unlocked switch that reads the saved choice.
  assert.deepEqual([shown.rows[0].control, shown.rows[0].checked], ['switch', false])
  const saved = environmentView(environmentStatus(plan({ platform: 'win32', saved: ['proxy'] })))
  assert.deepEqual([saved.rows[0].control, saved.rows[0].checked], ['switch', true])
  // A launch option asking for what Windows lacks adds one more note and still shows no row.
  const asked = environmentView(
    environmentStatus(plan({ platform: 'win32', source: { AG_DESKTOP_HOST_ENV: 'ssh-agent,login-shell' } }))
  )
  assert.deepEqual(ids(asked.rows), ['proxy'])
  assert.equal(asked.notes.length, 2)
  assert.match(asked.notes[1], /AG_DESKTOP_HOST_ENV/)
  // macOS provides every choice: nothing is hidden and nothing is said.
  const mac = environmentStatus({ ...plan({}), engine })
  assert.deepEqual(environmentView(mac), {
    rows: environmentRows(mac),
    facts: engineRows(mac),
    hidden: [],
    notes: []
  })
  // Linux passes an owned agent socket when the launch option names it, but never reads a login shell.
  const linux = environmentView(
    environmentStatus(plan({ platform: 'linux', source: { AG_DESKTOP_HOST_ENV: 'ssh-agent' } }))
  )
  assert.deepEqual([ids(linux.rows), linux.hidden], [['proxy', 'ssh-agent'], ['login-shell']])
  assert.equal(linux.notes.length, 1)
  assert.deepEqual(environmentView(undefined), { rows: [], facts: [], hidden: [], notes: [] })
  // Hidden choices stay refused by the main process, whatever the page sends.
  for (const choice of ['ssh-agent', 'login-shell'] as const)
    assert.ok(!offered(choice, 'win32') && !provided(choice, 'win32'))
})

// The Environment switch keeps keyboard focus while its request runs: it is aria-disabled, ignores
// presses until the answer arrives, and nothing moves focus. Locked rows stay truly disabled.
test('the Environment switch keeps focus while busy and is disabled only when locked', async () => {
  const page = await readFile(join(import.meta.dirname, '../src/native/tools.jsx'), 'utf8')
  const start = page.indexOf('function HostEnvironment(')
  const tab = page.slice(start, page.indexOf('\n  }\n', start))
  assert.match(tab, /aria-disabled=\{busy \|\| undefined\}\s+disabled=\{row\.control === 'locked'\}/)
  assert.match(tab, /onClick=\{\(\) => \{\s+if \(!busy\) void run\(\(\) => api\.setEnvironment\(/)
  assert.doesNotMatch(tab, /\sdisabled=\{busy/)
  assert.doesNotMatch(tab, /\.focus\(|autoFocus/)
  assert.match(tab, /status\.choices\.some\(row => row\.state === 'launch'\)/)
  // The busy look is the shared disabled rule, not a second copy of it.
  const identity = await readFile(join(import.meta.dirname, '../src/native/identity.css'), 'utf8')
  assert.match(identity, /button:is\(:disabled, \[aria-disabled='true'\]\) \{\s+opacity: 0\.56;/)
  assert.equal(identity.match(/opacity: 0\.56;/g)?.length, 1)
  // The dark settings panel lifts the connection colour in exactly one rule (settings-polish).
  const sheets = await Promise.all(
    ['workspace', 'tools', 'identity', 'controls'].map(name =>
      readFile(join(import.meta.dirname, '../src/native/' + name + '.css'), 'utf8')
    )
  )
  const lifts = sheets
    .join('\n')
    .match(/\[data-ds-dark-theme\] \[data-shortcut-modal='settings'\] \{[^}]*--ag-good-ink:/g)
  assert.equal(lifts?.length, 1)
})

// AG_DESKTOP_HOST_ENV is an environment variable read when AG starts: a launch option, not an
// administrator or supervisor setting. The page, its notes and the dialogs say so in both languages.
test('the launch flag reads as a launch option in both languages, never as an administrator setting', async () => {
  const status = environmentStatus(
    plan({ source: { AG_DESKTOP_HOST_ENV: 'proxy,login-shell-interactive' }, saved: ['ssh-agent'] })
  )
  const english = JSON.parse(await readFile(join(import.meta.dirname, '../src/en.json'), 'utf8'))
  const page = await readFile(join(import.meta.dirname, '../src/native/tools.jsx'), 'utf8')
  const start = page.indexOf('function HostEnvironment(')
  const tab = page.slice(start, page.indexOf('\n  }\n', start))
  const notes = [...tab.matchAll(/tr\(\s*'([^']+)'\s*\)/g)].map(match => match[1])
  assert.ok(notes.length >= 8 && notes.some(note => note.includes('AG_DESKTOP_HOST_ENV')))
  for (const note of notes) assert.ok(Object.hasOwn(english, note), note)
  const expected = {
    zh: ['启动选项已开启', '启动选项已开启 · 交互'],
    en: ['On by launch option', 'On by launch option · interactive']
  }
  try {
    for (const language of ['zh', 'en'] as const) {
      setLanguage(language)
      const rows = environmentRows(status) as (Row & { label: string; state: string })[]
      const by = Object.fromEntries(rows.map(row => [row.id, row]))
      assert.deepEqual(
        [by.proxy.state, by['login-shell'].state, by['ssh-agent'].state],
        ['launch', 'launch', 'on']
      )
      assert.deepEqual([by.proxy.label, by['login-shell'].label], expected[language])
      assert.deepEqual([by.proxy.control, by['login-shell'].control], ['locked', 'locked'])
      const shown = JSON.stringify([
        rows,
        engineRows(status),
        CHOICES.map(choice => confirmation(choice)),
        notes.map(note => (language === 'zh' ? note : english[note]))
      ])
      assert.doesNotMatch(shown, /管理员|administrator|\badmin\b/i)
    }
  } finally {
    setLanguage('zh')
  }
})

// The page reuses the Tools rows. Its own rules take colours only from the AG tokens, which follow
// the light and dark themes, mark a pending change by weight as well as colour, and fold the engine
// facts into one column in a narrow Tools container.
test('the Environment styles use AG tokens, do not rely on colour alone and fold at narrow widths', async () => {
  const css = await readFile(join(import.meta.dirname, '../src/native/tools.css'), 'utf8')
  const start = css.indexOf('/* Environment:')
  const block = css.slice(start, css.indexOf('.ag-tools button.ag-tool-info {', start))
  assert.ok(start >= 0 && block.includes('.ag-environment-facts'))
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|color-mix)\(/i)
  for (const [, value] of block.matchAll(
    /(?:^|[;{\s])(?:color|background(?:-color)?|border(?:-\w+)?):\s*([^;]+);/g
  ))
    assert.match(value, /var\(--ag-[a-z-]+\)|^0$|^none$/, value)
  assert.match(
    block,
    /small\[data-state='pending'\]\s*\{[^}]*color: var\(--ag-vi-ink\);[^}]*font-weight: 600;/
  )
  assert.match(
    block,
    /@container ag-tools \(width < 28em\)\s*\{\s*\.ag-environment-facts div\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\);/
  )
  assert.match(css, /container-name: ag-tools;/)
})

// A loopback AG, a reversible codec and a synthetic workspace. The same shape as workbench.test.ts.
const codec: CryptoStore = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async text => Buffer.from(text).reverse(),
  decryptStringAsync: async bytes => ({
    result: Buffer.from(bytes).reverse().toString(),
    shouldReEncrypt: false
  })
}
async function bench(t: TestContext) {
  const folder = await scratch(t)
  const dir = join(folder, 'workspace')
  await mkdir(dir)
  const service = { owner: 100, key: 7, managed: undefined as boolean | undefined, device: '' }
  const origin = await site(t, (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/v1/desktop/capabilities') res.end('{"version":1,"pkce":"S256"}')
    else if (req.url === '/api/v1/desktop/token') res.end(JSON.stringify(grant(service.owner, service.key)))
    else if (req.url === '/api/v1/desktop/revoke') res.writeHead(204).end()
    else if (req.url === '/v1/models') res.end(JSON.stringify({ data: [{ id: 'A' }] }))
    else if (req.url === '/v1/usage') res.end('{"mode":"unrestricted","remaining":4,"balance":4}')
    else res.writeHead(404).end('{}')
  })
  const store = new LocalStore(join(folder, 'private'), origin, codec)
  const host: Host = {
    origin,
    runtime: { node: 'unreachable', worker: 'unreachable', scratch: dir },
    store,
    theme: () => false,
    notify() {},
    folder: async () => dir,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => {
      throw Error('Unexpected PDF')
    },
    reveal: async () => {},
    open: async target => {
      const q = new URL(target).searchParams
      await (await fetch(q.get('redirect_uri') + '?state=' + q.get('state') + '&code=' + nonce())).text()
    },
    platform: 'darwin',
    processEnv: {}
  }
  const bench = new Workbench(host)
  t.after(() => bench.close())
  return { bench, host, store, service, dir }
}

test('a confirmed choice is kept per account in the encrypted profile and survives a restart', async t => {
  const { bench: first, host, store, service, dir } = await bench(t)
  await store.folder('100', dir)
  await first.init()
  await first.action({ type: 'login' })
  assert.deepEqual(first.harness(dir, () => {}).environment, [])
  const connection = first.harness(dir, () => {}).connection
  await first.setEnvironmentChoices(
    ['login-shell', 'ssh-agent', 'login-shell-interactive' as Choice],
    connection
  )
  assert.deepEqual((await store.profile('100')).environment, {
    version: CONSENT_VERSION,
    enabled: ['ssh-agent', 'login-shell']
  })
  assert.deepEqual(first.harness(dir, () => {}).environment, ['ssh-agent', 'login-shell'])
  await first.close()

  const second = new Workbench(host)
  t.after(() => second.close())
  await second.init()
  assert.deepEqual(second.harness(dir, () => {}).environment, ['ssh-agent', 'login-shell'])
  // Consent belongs to the account it was given for: a stale connection cannot write, and
  // another account on the same device starts with nothing.
  await assert.rejects(second.setEnvironmentChoices(['proxy'], connection), rejects('expired'))
  await second.action({ type: 'logout' })
  service.owner = 200
  service.key = 8
  await second.action({ type: 'login' })
  await second.action({ type: 'workspace' })
  assert.deepEqual(second.environmentChoices().saved, [])
  assert.deepEqual(second.harness(dir, () => {}).environment, [])
  await second.action({ type: 'logout' })
  service.owner = 100
  service.key = 9
  await second.action({ type: 'login' })
  assert.deepEqual(second.environmentChoices().saved, ['ssh-agent', 'login-shell'])
  // The same record on Windows offers nothing the platform cannot do.
  host.platform = 'win32'
  assert.deepEqual(second.harness(dir, () => {}).environment, [])
  host.platform = 'darwin'
  // Turning everything off removes the record instead of storing an empty consent.
  await second.setEnvironmentChoices([], second.harness(dir, () => {}).connection)
  assert.equal((await store.profile('100')).environment, undefined)
  // An older consent version reads as off.
  await second.action({ type: 'logout' })
  const reopened = new LocalStore(join(dir, '..', 'private'), host.origin, codec)
  await reopened.saveProfile('100', { environment: { version: CONSENT_VERSION - 1, enabled: ['proxy'] } })
  await second.action({ type: 'login' })
  assert.deepEqual(second.environmentChoices().saved, [])
})

test('a managed account keeps launch-option flags but never applies a personal choice', async t => {
  const { bench: managed, host, store, dir } = await bench(t)
  const id = (await store.identity()).id
  await store.write({ session: parseSession({ ...grant(), device_id: id, managed: true }) })
  await store.folder('100', dir)
  await store.saveProfile('100', {
    environment: { version: CONSENT_VERSION, enabled: ['proxy', 'login-shell'] }
  })
  host.processEnv = { AG_DESKTOP_HOST_ENV: 'ssh-agent' }
  await managed.init()
  assert.equal(managed.environmentChoices().managed, true)
  assert.deepEqual(managed.harness(dir, () => {}).environment, ['ssh-agent'])
  assert.deepEqual(managed.hostEnvironment(), ['ssh-agent'])
})

function nativeHost(environment: NativeWindow['environment']): NativeWindow {
  return {
    origin: 'http://127.0.0.1:1',
    directory: '/synthetic',
    credential: 'synthetic',
    busy: false,
    // A normal launch with nothing to interrupt (F1, F4 fields of the same window).
    safe: false,
    failedPlugins: 0,
    inspectQuit: async () => idleWork,
    streamGrace: Promise.resolve(),
    environment,
    attachChannel: () => () => {},
    updateGroup: () => {
      throw Error('Unexpected group update')
    },
    resolveDragResource: async () => null,
    close: async () => {}
  }
}

test('the hosted page IPC reads the status and can turn choices off; turning one on needs the native dialog', async t => {
  const { bench: work, host, store, dir } = await bench(t)
  await store.folder('100', dir)
  await work.init()
  await work.action({ type: 'login' })
  host.processEnv = { ...macSource }
  const config = work.harness(dir, () => {})
  const running = engineReport(new Set(), { env: {}, notes: ['PATH kept=4 added=2 dropped=0'] })
  let gesture = false,
    answer = false
  const asked: Choice[] = []
  const product = new Product(
    config,
    dir,
    work,
    nativeHost(running),
    () => {},
    () => {},
    async () => false,
    {
      images: {
        approve: async () => false,
        normalize: bytes => bytes
      },
      choose: async () => undefined,
      approve: async () => false,
      environment: {
        activated: () => {
          const fresh = gesture
          gesture = false
          return fresh
        },
        confirm: async choice => {
          asked.push(choice)
          return answer
        }
      }
    }
  )
  t.after(() => product.dispose())
  // What ipcMain.handle('ag:product') runs after its sender check.
  type Reply = { result?: EnvironmentStatus & { outcome?: string }; error?: string }
  const call = async (operation: string, value: unknown) => (await product.request(operation, value)) as Reply
  const read = await call('environment', { choice: 'proxy', enabled: true })
  assert.ok(!JSON.stringify(read).includes(SECRET) && !JSON.stringify(read).includes('proxy.invalid'))
  assert.deepEqual(
    read.result?.choices.map(r => r.state),
    ['off', 'off', 'off']
  )
  assert.deepEqual(asked, [], 'reading never opens a dialog or stores anything')

  // Script in the page, no input: refused before any dialog.
  assert.deepEqual(await call('setEnvironment', { choice: 'proxy', enabled: true }), {
    error: issues.gesture
  })
  for (const value of [
    null,
    [],
    'proxy',
    { choice: 'login-shell-interactive', enabled: true },
    { enabled: true }
  ])
    assert.deepEqual(await call('setEnvironment', value), { error: issues.invalid })
  assert.deepEqual(await call('setEnv', { choice: 'proxy', enabled: true }), { error: issues.invalid })
  assert.deepEqual(asked, [])
  // A real input, then Cancel in the dialog: nothing changes.
  gesture = true
  assert.equal(
    (await call('setEnvironment', { choice: 'ssh-agent', enabled: true })).result?.outcome,
    'declined'
  )
  assert.equal((await store.profile('100')).environment, undefined)
  // A real input and an explicit confirmation: saved, pending until the next engine start.
  gesture = answer = true
  const saved = await call('setEnvironment', { choice: 'ssh-agent', enabled: true, value: SECRET })
  assert.equal(saved.result?.outcome, 'saved')
  assert.equal(saved.result?.pending, true)
  assert.deepEqual(
    saved.result?.choices.map(r => r.state),
    ['off', 'pending-on', 'off']
  )
  assert.deepEqual(asked, ['ssh-agent', 'ssh-agent'])
  assert.deepEqual((await store.profile('100')).environment, {
    version: CONSENT_VERSION,
    enabled: ['ssh-agent']
  })
  assert.ok(!JSON.stringify(await store.profile('100')).includes(SECRET))
  // The running engine is untouched: the next Host gets it.
  assert.deepEqual(running.optIn, [])
  assert.deepEqual(work.harness(dir, () => {}).environment, ['ssh-agent'])
  // Turning off needs no input and no dialog.
  assert.equal(
    (await call('setEnvironment', { choice: 'ssh-agent', enabled: false })).result?.outcome,
    'saved'
  )
  assert.deepEqual(asked, ['ssh-agent', 'ssh-agent'])
  assert.equal((await store.profile('100')).environment, undefined)
})
