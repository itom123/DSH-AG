import test from 'node:test'
import assert from 'node:assert/strict'
import { channel } from 'node:diagnostics_channel'
import { ChildProcess, spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import {
  AGENT,
  BASE,
  CERT_DIRS,
  CERT_FILES,
  INSTALL_ROOTS,
  PROBE_MARK,
  PROXY_BYPASS,
  PROXY_URLS,
  SHELL_FACTS,
  USER_ROOTS,
  WINDOWS_FACTS,
  WINDOWS_IDENTITY,
  bypassList,
  checkProxy,
  childEnvironment,
  forbidden,
  modulePath,
  parseOptIn,
  parseProbe,
  probeScript,
  runShell,
  type Entry,
  type EnvOptIn,
  type EnvironmentIo,
  type ProbeCache
} from '../src/main/host-environment.ts'

type Item = Partial<Entry> & { text?: string }
const dir = (uid = 501, mode = 0o755): Item => ({ directory: true, uid, mode })
const file = (text = '', uid = 0, mode = 0o644): Item => ({ file: true, uid, mode, text, size: text.length })
const socket = (uid = 501): Item => ({ socket: true, uid, mode: 0o600 })
const all = (...names: EnvOptIn[]) => new Set<EnvOptIn>(names)

// A synthetic file system. Paths are matched case-insensitively so the Windows fixtures can use
// their natural spelling. Every call is recorded, which is how the tests prove what was touched.
function fake(
  tree: Record<string, Item>,
  options: { uid?: number; shell?: string; run?: EnvironmentIo['run'] } = {}
) {
  const calls = { stat: [] as string[], read: [] as string[], names: [] as string[] }
  const table = new Map(Object.entries(tree).map(([path, item]) => [path.toLowerCase(), item]))
  const io: Partial<EnvironmentIo> = {
    stat: async path => {
      calls.stat.push(path)
      const item = table.get(path.toLowerCase())
      return item && { directory: false, file: false, socket: false, uid: 0, mode: 0o755, size: 0, ...item }
    },
    read: async path => {
      calls.read.push(path)
      return table.get(path.toLowerCase())?.text
    },
    names: async path => {
      calls.names.push(path)
      const prefix = path.toLowerCase() + '/'
      return [...table.keys()]
        .filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(key => key.slice(prefix.length))
        .sort()
    },
    uid: () => options.uid ?? 501,
    shell: () => options.shell,
    run:
      options.run ??
      (async () => {
        throw new Error('no shell may run')
      })
  }
  return { io, calls }
}

const windowsParent = {
  SystemRoot: 'C:\\Windows',
  WINDIR: 'C:\\Windows',
  SYSTEMDRIVE: 'C:',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  ProgramData: 'C:\\ProgramData',
  COMSPEC: 'C:\\Windows\\system32\\cmd.exe',
  PATHEXT: '.COM;.EXE;.BAT;.CMD',
  TEMP: 'C:\\Users\\t\\AppData\\Local\\Temp',
  TMP: 'C:\\Users\\t\\AppData\\Local\\Temp',
  LANG: 'en_US.UTF-8',
  HOME: 'C:\\Users\\t',
  USERPROFILE: 'C:\\Users\\t',
  APPDATA: 'C:\\Users\\t\\AppData\\Roaming',
  LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local',
  HOMEDRIVE: 'C:',
  HOMEPATH: '\\Users\\t',
  USERNAME: 't',
  COMPUTERNAME: 'WORKSTATION',
  USERDOMAIN: 'WORKSTATION',
  PROCESSOR_ARCHITECTURE: 'AMD64',
  NUMBER_OF_PROCESSORS: '12',
  PSModulePath: [
    'C:\\Users\\t\\Documents\\WindowsPowerShell\\Modules',
    'C:\\Program Files\\WindowsPowerShell\\Modules',
    'C:\\Windows\\system32\\WindowsPowerShell\\v1.0\\Modules'
  ].join(';'),
  PATH: 'C:\\Tools\\a;C:\\Tools\\b'
}
const macParent = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  HOME: '/Users/t',
  USER: 't',
  SHELL: '/bin/zsh',
  TMPDIR: '/var/folders/x/T/'
}
const system = (): Record<string, Item> => ({
  '/usr/bin': dir(0),
  '/bin': dir(0),
  '/usr/sbin': dir(0),
  '/sbin': dir(0)
})

// Names a real shell, a launcher or a stale configuration could plausibly export. None of them
// may ever reach a child, with every opt-in switched on.
const hostile: Record<string, string> = {
  OPENAI_API_KEY: 'sentinel-openai',
  ANTHROPIC_API_KEY: 'sentinel-anthropic',
  ANTHROPIC_AUTH_TOKEN: 'sentinel-auth',
  DEEPSEEK_API_KEY: 'sentinel-deepseek',
  DEEPSEEK_BASE_URL: 'https://sentinel.invalid',
  GITHUB_TOKEN: 'sentinel-github',
  GH_TOKEN: 'sentinel-gh',
  NPM_TOKEN: 'sentinel-npm',
  AWS_SECRET_ACCESS_KEY: 'sentinel-aws',
  AWS_ACCESS_KEY_ID: 'sentinel-aws-id',
  SUB2API_ADMIN_API_KEY: 'sentinel-admin',
  AG_TOKEN: 'sentinel-ag',
  AG_DESKTOP_ACCESS: 'sentinel-ag-access',
  AG_DESKTOP_HOST_ENV: 'proxy,ssh-agent,login-shell',
  CC_SWITCH_CONFIG: 'sentinel-switch',
  LIVESHARE_TOKEN: 'sentinel-liveshare',
  DSH_HOME: '/global/dsh',
  DSH_AGENTS_HOME: '/global/agents',
  DSH_TELEMETRY_MODE: 'ENABLED',
  DSH_CLIENT_VERSION: '9.9.9',
  DSH_PRIMARY_RUNTIME: '/global/runtime',
  DSH_AG_ROUTE_TOKEN: 'sentinel-route',
  DSH_WEB_SEARCH_PROVIDER: 'sentinel',
  NODE_OPTIONS: '--require /evil.js',
  NODE_PATH: '/evil',
  NODE_TLS_REJECT_UNAUTHORIZED: '0',
  NODE_USE_ENV_PROXY: '1',
  ELECTRON_RUN_AS_NODE: '1',
  ELECTRON_NO_ATTACH_CONSOLE: '1',
  LD_PRELOAD: '/evil.so',
  LD_LIBRARY_PATH: '/evil',
  DYLD_INSERT_LIBRARIES: '/evil.dylib',
  DYLD_LIBRARY_PATH: '/evil',
  BASH_ENV: '/evil.sh',
  ENV: '/evil.sh',
  SHELLOPTS: 'xtrace',
  PYTHONPATH: '/evil',
  PYTHONSTARTUP: '/evil.py',
  PERL5OPT: '-Mevil',
  RUBYOPT: '-revil',
  JAVA_TOOL_OPTIONS: '-javaagent:/evil.jar',
  _JAVA_OPTIONS: '-Devil=1',
  GIT_SSH_COMMAND: 'evil',
  GIT_ASKPASS: '/evil',
  GIT_CONFIG_GLOBAL: '/evil',
  SSH_ASKPASS: '/evil',
  EDITOR: 'evil',
  VISUAL: 'evil',
  PAGER: 'evil',
  BROWSER: 'evil',
  XDG_CONFIG_HOME: '/global/config',
  npm_config_registry: 'https://sentinel.invalid',
  NPM_CONFIG__AUTH: 'sentinel-npm-auth',
  CHROME_USER_DATA_DIR: '/global/browser-profile'
}

test('opt-in names are exact, case-insensitive and bounded', () => {
  assert.deepEqual([...parseOptIn(undefined)], [])
  assert.deepEqual([...parseOptIn('')], [])
  const parsed = (value: string) => [...parseOptIn(value)].sort()
  assert.deepEqual(parsed('Proxy, SSH-AGENT;login-shell'), ['login-shell', 'proxy', 'ssh-agent'])
  assert.deepEqual(parsed('login-shell-interactive'), ['login-shell', 'login-shell-interactive'])
  assert.deepEqual([...parseOptIn('all,true,1,proxy-all,*,login')], [])
  assert.deepEqual([...parseOptIn('proxy'.padEnd(300, ' '))], [])
})

test('the chat-only SDK environment is byte for byte what it was before', async () => {
  const legacy = (home: string, platform: 'win32' | 'darwin', parent: Record<string, string>) => {
    const env: Record<string, string> = {}
    for (const name of ['SystemRoot', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT']) {
      if (parent[name]) env[name] = parent[name]
    }
    const bin = '/usr/bin:/bin:/usr/sbin:/sbin'
    const path = platform === 'darwin' ? bin : win32.join(env.SystemRoot || 'C:\\Windows', 'System32')
    return {
      ...env,
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TEMP: home,
      TMP: home,
      ...(platform === 'darwin' ? { TMPDIR: home, CFFIXED_USER_HOME: home, LANG: 'en_US.UTF-8' } : {}),
      PATH: path
    }
  }
  const hostileAll = all('proxy', 'ssh-agent', 'login-shell', 'login-shell-interactive')
  const { io } = fake({})
  const cases = [
    { platform: 'win32', home: 'C:\\Temp\\ag-turn-a', parent: { ...windowsParent, ...hostile } },
    { platform: 'win32', home: 'C:\\Temp\\ag-turn-b', parent: { USERNAME: 't' } },
    { platform: 'darwin', home: '/var/folders/x/ag-turn-c', parent: { ...macParent, ...hostile } }
  ] as const
  for (const { platform, home, parent } of cases) {
    const result = await childEnvironment({
      profile: 'sdk-chat',
      home,
      source: parent,
      platform,
      optIn: hostileAll,
      io
    })
    assert.deepEqual(result.env, legacy(home, platform, parent))
    assert.deepEqual(result.notes, [])
  }
})

test('the native Host keeps every variable it used to pass, unchanged', async () => {
  const { io } = fake({ ...system(), '/Users/t': dir() })
  const legacy = BASE.map(([name]) => name)
  assert.equal(legacy.length, 23)
  const windows = await childEnvironment({ profile: 'native', source: windowsParent, platform: 'win32', io })
  const unchanged = (env: NodeJS.ProcessEnv, parent: Record<string, string>) => {
    for (const name of legacy) if (name in parent) assert.equal(env[name], parent[name], name)
  }
  unchanged(windows.env, windowsParent)
  assert.ok(windows.env.PATH?.startsWith('C:\\Tools\\a;C:\\Tools\\b'))
  const parent = { ...macParent, LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8', CFFIXED_USER_HOME: '/Users/t' }
  const mac = await childEnvironment({ profile: 'native', source: parent, platform: 'darwin', io })
  unchanged(mac.env, parent)
  assert.ok(mac.env.PATH?.startsWith('/usr/bin:/bin:/usr/sbin:/sbin'))
  // The caller's explicit values are applied last and win over everything.
  const forced = await childEnvironment({
    profile: 'native',
    source: { ...windowsParent, ...hostile },
    platform: 'win32',
    io,
    overrides: { DSH_HOME: 'C:\\acct', DSH_TELEMETRY_MODE: 'DISABLED' }
  })
  assert.equal(forced.env.DSH_HOME, 'C:\\acct')
  assert.equal(forced.env.DSH_TELEMETRY_MODE, 'DISABLED')
})

test('no provider key, token, injection variable, DSH name or global profile reaches any child', async () => {
  const everything = all('proxy', 'ssh-agent', 'login-shell', 'login-shell-interactive')
  const macTree = {
    ...system(),
    '/etc/shells': file('/bin/zsh\n'),
    '/bin/zsh': { file: true, uid: 0, mode: 0o755 },
    '/var/run/agent.sock': socket(),
    '/Users/t/.nvm/bin': dir()
  }
  const decoys = Object.entries(hostile)
    .map(([name, value]) => `${name}=${value}\0`)
    .join('')
  const run: EnvironmentIo['run'] = async () => ({
    stdout: Buffer.from(`\0${PROBE_MARK}\0PATH=/Users/t/.nvm/bin:/usr/bin\0${decoys}\0${PROBE_MARK}\0`)
  })
  const credentialed = 'http://u:p@proxy:1'
  const setups = [
    {
      platform: 'win32',
      source: { ...windowsParent, ...hostile, HTTPS_PROXY: credentialed, SSH_AUTH_SOCK: 'x' }
    },
    {
      platform: 'darwin',
      source: { ...macParent, ...hostile, https_proxy: credentialed, SSH_AUTH_SOCK: '/var/run/agent.sock' }
    }
  ] as const
  for (const { platform, source } of setups)
    for (const profile of ['native', 'sdk-tools', 'sdk-chat'] as const) {
      const { io } = fake(macTree, { shell: '/bin/zsh', run })
      const { env, notes } = await childEnvironment({
        profile,
        home: platform === 'win32' ? 'C:\\Temp\\ag-turn-x' : '/var/folders/x/ag-turn-x',
        source,
        platform,
        optIn: everything,
        io,
        cache: new Map()
      })
      const label = `${platform}/${profile}`
      assert.deepEqual(
        Object.keys(env).filter(name => forbidden(name)),
        [],
        label
      )
      const present = new Set(Object.keys(env).map(name => name.toUpperCase()))
      for (const name of Object.keys(hostile)) assert.ok(!present.has(name.toUpperCase()), label + ' ' + name)
      const text = JSON.stringify(env) + JSON.stringify(notes)
      assert.ok(!/sentinel|evil|u:p@|global/.test(text), label)
    }
})

test('Windows names fold case, so the child never gets two spellings of one variable', async () => {
  const { io } = fake({ 'C:\\Windows\\System32': dir() })
  const { env } = await childEnvironment({
    profile: 'native',
    platform: 'win32',
    io,
    source: {
      systemroot: 'C:\\Windows',
      Path: 'C:\\Tools\\a',
      PATH: 'C:\\Tools\\other',
      psmodulepath: 'C:\\Modules',
      processor_architecture: 'ARM64',
      programfiles: 'C:\\Program Files'
    }
  })
  const keys = Object.keys(env)
  assert.equal(new Set(keys.map(key => key.toUpperCase())).size, keys.length)
  assert.equal(env.SystemRoot, 'C:\\Windows')
  assert.equal(env.PSModulePath, 'C:\\Modules')
  assert.equal(env.PROCESSOR_ARCHITECTURE, 'ARM64')
  assert.equal(env.ProgramFiles, 'C:\\Program Files')
  assert.ok(env.PATH?.startsWith('C:\\Tools\\a;C:\\Windows\\System32'))
})

test('Windows machine facts, module paths and developer tools are passed to the native Host only as far as safe', async () => {
  const tree = {
    'C:\\Windows\\System32': dir(),
    'C:\\Program Files\\Git\\cmd': dir()
  }
  const { env, notes } = await childEnvironment({
    profile: 'native',
    platform: 'win32',
    io: fake(tree).io,
    source: {
      ...windowsParent,
      JAVA_HOME: 'C:\\Program Files\\Java\\jdk-21',
      GOPATH: 'C:\\Users\\t\\go;D:\\go',
      CARGO_HOME: 'relative\\cargo',
      VIRTUAL_ENV: 'C:\\work\\.venv',
      CONDA_DEFAULT_ENV: 'base',
      CONDA_PREFIX: 'C:\\conda\\..\\..\\Windows',
      TZ: 'Europe/London',
      TERM: 'xterm-256color',
      PSModulePath: 'C:\\Modules\\a;relative\\b;\\\\server\\share\\m;"C:\\Modules\\c";C:\\modules\\A;;'
    }
  })
  assert.equal(env.PROCESSOR_ARCHITECTURE, 'AMD64')
  assert.equal(env.NUMBER_OF_PROCESSORS, '12')
  assert.equal(env.COMPUTERNAME, 'WORKSTATION')
  assert.equal(env.PSModulePath, 'C:\\Modules\\a;C:\\Modules\\c')
  assert.equal(env.JAVA_HOME, 'C:\\Program Files\\Java\\jdk-21')
  assert.equal(env.GOPATH, 'C:\\Users\\t\\go;D:\\go')
  assert.equal(env.VIRTUAL_ENV, 'C:\\work\\.venv')
  assert.equal(env.CONDA_DEFAULT_ENV, 'base')
  assert.equal(env.TZ, 'Europe/London')
  assert.equal(env.TERM, 'xterm-256color')
  // Relative and traversing values are refused rather than passed on.
  assert.equal(env.CARGO_HOME, undefined)
  assert.equal(env.CONDA_PREFIX, undefined)
  assert.ok(notes.includes('rejected CARGO_HOME'))
  assert.ok(notes.includes('rejected CONDA_PREFIX'))
  assert.ok(notes.includes('PSModulePath kept=2 dropped=2'))
})

test('Windows PATH keeps the inherited order, drops unsafe entries and adds only existing tool directories', async () => {
  const { io, calls } = fake({
    'C:\\Windows\\System32': dir(),
    'C:\\Windows': dir(),
    'C:\\Program Files\\nodejs': dir(),
    'C:\\Users\\t\\AppData\\Roaming\\npm': dir(),
    'C:\\Users\\t\\.cargo\\bin': dir(),
    'C:\\Users\\t\\.local\\bin': file()
  })
  const inherited = [
    'C:\\Tools\\a',
    '',
    'C:\\Tools\\a\\',
    '"C:\\Program Files\\Git\\cmd"',
    '.',
    '..\\x',
    'relative',
    '%SystemRoot%\\system32',
    '\\\\fileserver\\share\\bin',
    'c:\\tools\\A'
  ]
  const source = {
    SystemRoot: 'C:\\Windows',
    ProgramFiles: 'C:\\Program Files',
    APPDATA: 'C:\\Users\\t\\AppData\\Roaming',
    USERPROFILE: 'C:\\Users\\t',
    Path: inherited.join(';')
  }
  const { env, notes } = await childEnvironment({ profile: 'native', source, platform: 'win32', io })
  assert.equal(
    env.PATH,
    [
      'C:\\Tools\\a',
      'C:\\Program Files\\Git\\cmd',
      '\\\\fileserver\\share\\bin',
      'C:\\Windows\\System32',
      'C:\\Windows',
      'C:\\Program Files\\nodejs',
      'C:\\Users\\t\\AppData\\Roaming\\npm',
      'C:\\Users\\t\\.cargo\\bin'
    ].join(';')
  )
  assert.ok(notes.includes('PATH kept=3 added=5 dropped=4'))
  // Entries the user already had are never probed, so a slow share cannot stall startup.
  assert.ok(calls.stat.every(path => !path.startsWith('\\\\') && !path.toLowerCase().startsWith('c:\\tools')))
  assert.deepEqual(calls.read, [])
})

test('the SDK tool profile gets machine directories and facts but no account, per-user directory or user cache root', async () => {
  const tree = {
    'C:\\Windows\\System32': dir(),
    'C:\\Program Files\\nodejs': dir(),
    'C:\\Users\\t\\AppData\\Roaming\\npm': dir(),
    'C:\\Users\\t\\.cargo\\bin': dir()
  }
  const home = 'C:\\Temp\\ag-turn-abc'
  const toolchain = { JAVA_HOME: 'C:\\jdk', GOPATH: 'C:\\go', CARGO_HOME: 'C:\\cargo', SSH_AUTH_SOCK: '/x' }
  const { env } = await childEnvironment({
    profile: 'sdk-tools',
    home,
    platform: 'win32',
    io: fake(tree).io,
    optIn: all('ssh-agent'),
    source: { ...windowsParent, ...toolchain }
  })
  for (const name of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) {
    assert.equal(env[name], home)
  }
  const withheld = [
    'USERNAME',
    'USER',
    'COMPUTERNAME',
    'USERDOMAIN',
    'HOMEDRIVE',
    'HOMEPATH',
    'GOPATH',
    'CARGO_HOME',
    AGENT
  ]
  for (const name of withheld) assert.equal(env[name], undefined, name)
  assert.equal(env.PROCESSOR_ARCHITECTURE, 'AMD64')
  assert.equal(env.ProgramFiles, 'C:\\Program Files')
  assert.equal(env.JAVA_HOME, 'C:\\jdk')
  assert.ok(env.PSModulePath?.includes('WindowsPowerShell'))
  assert.equal(env.PATH, 'C:\\Tools\\a;C:\\Tools\\b;C:\\Windows\\System32;C:\\Program Files\\nodejs')
  const bare = { profile: 'sdk-tools', source: {}, platform: 'win32' } as const
  await assert.rejects(childEnvironment(bare), /private profile/)
  await assert.rejects(childEnvironment({ ...bare, home: 'relative' }), /private profile/)
  const mac = await childEnvironment({
    profile: 'sdk-tools',
    home: '/var/folders/x/ag-turn-m',
    platform: 'darwin',
    io: fake({ ...system(), '/opt/homebrew/bin': dir(), '/Users/t/.cargo/bin': dir() }).io,
    source: macParent
  })
  assert.equal(mac.env.TMPDIR, '/var/folders/x/ag-turn-m')
  assert.equal(mac.env.LANG, 'en_US.UTF-8')
  assert.equal(mac.env.USER, undefined)
  assert.equal(mac.env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin')
})

test('macOS PATH adds the system-declared and common directories after the inherited ones, never reading a profile', async () => {
  const { io, calls } = fake({
    ...system(),
    '/opt/homebrew/bin': dir(),
    '/opt/homebrew/sbin': dir(),
    '/usr/local/bin': dir(501, 0o775),
    '/opt/local/bin': dir(999),
    '/Library/TeX/texbin': dir(0),
    '/Users/t/.cargo/bin': dir(),
    '/Users/t/.local/bin': dir(501, 0o777),
    '/Users/t/evil': dir(),
    '/Users/t/loose': dir(),
    '/etc/paths': file('/usr/local/bin\n/usr/bin\n/bin\n/not/there\nrelative\n\n'),
    '/etc/paths.d/tex': file('/Library/TeX/texbin\n'),
    '/etc/paths.d/evil': file('/Users/t/evil\n', 501),
    '/etc/paths.d/loose': file('/Users/t/loose\n', 0, 0o666)
  })
  const request = { profile: 'native', source: macParent, platform: 'darwin', io } as const
  const { env, notes } = await childEnvironment(request)
  assert.equal(
    env.PATH,
    [
      '/usr/bin:/bin:/usr/sbin:/sbin',
      '/usr/local/bin',
      '/Library/TeX/texbin',
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/Users/t/.cargo/bin'
    ].join(':')
  )
  assert.ok(notes.includes('PATH kept=4 added=5 dropped=0'))
  assert.equal(env.LANG, 'en_US.UTF-8')
  // Only the root-owned system path files were read. No shell ran: the fake would have thrown.
  assert.deepEqual(calls.read, ['/etc/paths', '/etc/paths.d/tex'])
  assert.ok(calls.stat.every(path => !/\.(zsh|bash|profile)|rc$/.test(path)))
})

test('an inherited world-writable PATH directory is dropped, a missing one is kept, and the length is capped', async () => {
  const { io } = fake({ ...system(), '/tmp/hijack': dir(501, 0o777), '/Users/t/shared': dir(777, 0o775) })
  const { env, notes } = await childEnvironment({
    profile: 'native',
    platform: 'darwin',
    io,
    source: { ...macParent, PATH: '/tmp/hijack:/usr/bin:/missing/bin::relative/bin:/Users/t/shared:/usr/bin' }
  })
  // The three system directories the user's PATH lacked are appended after everything it had.
  assert.equal(env.PATH, '/usr/bin:/missing/bin:/Users/t/shared:/bin:/usr/sbin:/sbin')
  assert.ok(notes.includes('PATH kept=3 added=3 dropped=2'))
  // The limit applies to additions only, and counts a separator for every entry.
  const entry = (i: number, size: number) => `/p${i}`.padEnd(size, 'x')
  const edge = [...Array.from({ length: 29 }, (_, i) => entry(i, 1000)), entry(29, 961)]
  const full = await childEnvironment({
    profile: 'native',
    platform: 'darwin',
    io,
    source: { ...macParent, PATH: edge.join(':') }
  })
  assert.equal(full.env.PATH, edge.join(':') + ':/usr/bin')
  assert.equal(full.env.PATH?.length, 29_999)
  assert.ok(full.notes.includes('PATH kept=30 added=1 dropped=0'))
  // What the user already had is never trimmed, even when it is longer than the limit.
  const over = Array.from({ length: 31 }, (_, i) => entry(i, 1000))
  const huge = await childEnvironment({
    profile: 'native',
    platform: 'darwin',
    io,
    source: { ...macParent, PATH: over.join(':') }
  })
  assert.equal(huge.env.PATH, over.join(':'))
  assert.ok(huge.notes.includes('PATH kept=31 added=0 dropped=0'))
})

test('module paths keep order, drop relative, network and duplicate entries and stay bounded', () => {
  assert.deepEqual(modulePath('C:\\a;"C:\\b";c:\\A\\;rel;\\\\srv\\m;;D:\\c', 'win32'), {
    value: 'C:\\a;C:\\b;D:\\c',
    kept: 3,
    dropped: 2
  })
  assert.deepEqual(modulePath('/a:/b:rel:/a/:/c/../d', 'darwin'), { value: '/a:/b', kept: 2, dropped: 2 })
  assert.deepEqual(modulePath(';;', 'win32'), { value: undefined, kept: 0, dropped: 0 })
  const many = modulePath(Array.from({ length: 40 }, (_, i) => `C:\\m${i}`).join(';'), 'win32')
  assert.equal(many.kept, 32)
  assert.equal(many.dropped, 8)
})

test('proxy values are accepted only without credentials, and are passed through as written', () => {
  for (const good of [
    'http://proxy:8080',
    'proxy.invalid:8080',
    'https://proxy.example.com',
    'http://proxy:8080/',
    'socks5h://127.0.0.1:1080',
    'http://[::1]:3128',
    'HTTP://Proxy:3128'
  ])
    assert.deepEqual(checkProxy(good), { value: good }, good)
  assert.deepEqual(checkProxy('  http://proxy:8080  '), { value: 'http://proxy:8080' })
  const bad: Record<string, string> = {
    'http://user:pass@proxy:8080': 'credentials',
    'user:pass@proxy:8080': 'credentials',
    'http://token@proxy:8080': 'credentials',
    'http://:pass@proxy': 'credentials',
    'ftp://proxy': 'scheme',
    'file:///etc/passwd': 'scheme',
    'http://proxy:8080/pac.js': 'path',
    'http://proxy:8080/?token=abc': 'path',
    'http://proxy#frag': 'path',
    '': 'empty',
    'http://': 'format',
    'http://proxy:8080 extra': 'format',
    'javascript:alert(1)': 'format',
    ['http://' + 'a'.repeat(3000)]: 'format'
  }
  for (const [value, reason] of Object.entries(bad)) {
    assert.deepEqual(checkProxy(value), { reason }, value.slice(0, 40))
  }
})

test('the bypass list keeps host patterns, drops anything else and always exempts loopback', () => {
  assert.equal(
    bypassList('a.com, *.b.com ;;10.0.0.0/8 $(x) `x` [::1]', true),
    'a.com,*.b.com,10.0.0.0/8,[::1],localhost,127.0.0.1,::1'
  )
  assert.equal(bypassList('LOCALHOST', true), 'LOCALHOST,127.0.0.1,::1')
  assert.equal(bypassList(undefined, true), 'localhost,127.0.0.1,::1')
  assert.equal(bypassList(undefined, false), undefined)
  assert.equal(bypassList('corp.local', false), 'corp.local')
})

test('proxy and certificate settings are opt-in, credential-free and never route loopback', async () => {
  const tree = {
    ...system(),
    '/etc/ssl/ca.pem': file('x', 501),
    '/etc/ssl/certs': dir(0),
    '/etc/ssl/huge.pem': { file: true, uid: 0, mode: 0o644, size: 9 * 1024 * 1024 }
  }
  const source = {
    ...macParent,
    HTTPS_PROXY: 'http://proxy.invalid:8080',
    HTTP_PROXY: 'proxy.invalid:8080',
    ALL_PROXY: 'socks5://127.0.0.1:1080',
    https_proxy: 'http://user:pass@proxy.invalid:8080',
    http_proxy: 'http://proxy.invalid:8080/pac',
    NO_PROXY: 'corp.local,10.0.0.0/8',
    SSL_CERT_FILE: '/etc/ssl/ca.pem',
    REQUESTS_CA_BUNDLE: '/etc/ssl/huge.pem',
    NODE_EXTRA_CA_CERTS: '/missing.pem',
    CURL_CA_BUNDLE: 'relative.pem',
    SSL_CERT_DIR: '/etc/ssl/certs',
    GIT_SSL_CAINFO: '/etc/ssl/certs'
  }
  const off = await childEnvironment({ profile: 'native', source, platform: 'darwin', io: fake(tree).io })
  const names = [...PROXY_URLS, ...PROXY_BYPASS, ...CERT_FILES, ...CERT_DIRS]
  assert.deepEqual(
    Object.keys(off.env).filter(name => names.includes(name)),
    []
  )
  const on = await childEnvironment({
    profile: 'native',
    source,
    platform: 'darwin',
    optIn: all('proxy'),
    io: fake(tree).io
  })
  const passed = Object.fromEntries(Object.entries(on.env).filter(([name]) => names.includes(name)))
  assert.deepEqual(passed, {
    HTTPS_PROXY: 'http://proxy.invalid:8080',
    HTTP_PROXY: 'proxy.invalid:8080',
    ALL_PROXY: 'socks5://127.0.0.1:1080',
    NO_PROXY: 'corp.local,10.0.0.0/8,localhost,127.0.0.1,::1',
    no_proxy: 'corp.local,10.0.0.0/8,localhost,127.0.0.1,::1',
    SSL_CERT_FILE: '/etc/ssl/ca.pem',
    SSL_CERT_DIR: '/etc/ssl/certs'
  })
  for (const note of [
    'rejected https_proxy: credentials',
    'rejected http_proxy: path',
    'rejected REQUESTS_CA_BUNDLE',
    'rejected NODE_EXTRA_CA_CERTS',
    'rejected CURL_CA_BUNDLE',
    'rejected GIT_SSL_CAINFO'
  ])
    assert.ok(on.notes.includes(note), note)
  assert.ok(!/pass|pac|proxy\.invalid/.test(on.notes.join('\n')))
  // With a proxy in force and no NO_PROXY at all, loopback is still exempt.
  const bare = await childEnvironment({
    profile: 'native',
    source: { ...macParent, HTTPS_PROXY: 'http://proxy.invalid:8080' },
    platform: 'darwin',
    optIn: all('proxy'),
    io: fake(system()).io
  })
  assert.equal(bare.env.NO_PROXY, 'localhost,127.0.0.1,::1')
  // Without a usable proxy nothing is invented.
  const none = await childEnvironment({
    profile: 'native',
    source: { ...macParent, HTTPS_PROXY: 'http://u:p@proxy:1' },
    platform: 'darwin',
    optIn: all('proxy'),
    io: fake(system()).io
  })
  assert.equal(none.env.NO_PROXY, undefined)
  assert.equal(none.env.HTTPS_PROXY, undefined)
  // Windows folds the names, so only one spelling is written. SDK tools may use it too.
  const windows = await childEnvironment({
    profile: 'sdk-tools',
    home: 'C:\\Temp\\ag-turn-p',
    source: { ...windowsParent, http_proxy: 'http://proxy.invalid:8080' },
    platform: 'win32',
    optIn: all('proxy'),
    io: fake({}).io
  })
  assert.equal(windows.env.HTTP_PROXY, 'http://proxy.invalid:8080')
  assert.equal(windows.env.http_proxy, undefined)
  assert.equal(windows.env.NO_PROXY, 'localhost,127.0.0.1,::1')
})

test('the ssh-agent socket is passed only on request, only to the native Host, only if the user owns it', async () => {
  const tree = {
    ...system(),
    '/var/run/agent.sock': socket(501),
    '/var/run/other.sock': socket(0),
    '/var/run/plain': file('x', 501)
  }
  const source = (path: string) => ({ ...macParent, SSH_AUTH_SOCK: path })
  const run = (path: string, optIn: Set<EnvOptIn>, profile: 'native' | 'sdk-tools' = 'native') =>
    childEnvironment({
      profile,
      home: '/var/folders/x/ag-turn-s',
      source: source(path),
      platform: 'darwin',
      optIn,
      io: fake(tree).io
    })
  assert.equal((await run('/var/run/agent.sock', all())).env[AGENT], undefined)
  assert.equal((await run('/var/run/agent.sock', all('ssh-agent'))).env[AGENT], '/var/run/agent.sock')
  assert.equal((await run('/var/run/agent.sock', all('ssh-agent'), 'sdk-tools')).env[AGENT], undefined)
  for (const path of ['/var/run/other.sock', '/var/run/plain', '/var/run/missing', 'relative.sock']) {
    const result = await run(path, all('ssh-agent'))
    assert.equal(result.env[AGENT], undefined, path)
    assert.ok(result.notes.includes('rejected ' + AGENT), path)
  }
  const windows = await childEnvironment({
    profile: 'native',
    source: { ...windowsParent, SSH_AUTH_SOCK: 'C:\\agent' },
    platform: 'win32',
    optIn: all('ssh-agent'),
    io: fake({ 'C:\\agent': socket() }).io
  })
  assert.equal(windows.env[AGENT], undefined)
})

function shellTree(extra: Record<string, Item> = {}): Record<string, Item> {
  return {
    ...system(),
    '/etc/shells': file('# List of acceptable shells\n/bin/bash\n/bin/zsh\n'),
    '/bin/zsh': { file: true, uid: 0, mode: 0o755 },
    '/opt/homebrew/bin': dir(),
    '/Users/t/.nvm/versions/node/v22/bin': dir(),
    ...extra
  }
}
const probeNames = ['PATH', ...[...INSTALL_ROOTS, ...USER_ROOTS].map(([name]) => name)]
function probeOutput(...entries: string[]) {
  const body = entries.map(entry => entry + '\0').join('')
  return Buffer.from(`banner\n\0${PROBE_MARK}\0${body}\0${PROBE_MARK}\0`)
}
const nvm = '/Users/t/.nvm/versions/node/v22/bin'
const loginPath = [nvm, '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':')

test('the login shell is opt-in, read by name through a minimal environment, and shared by every child', async () => {
  const runs: { shell: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string }[] = []
  const run: EnvironmentIo['run'] = async (shell, args, env, cwd) => {
    runs.push({ shell, args, env, cwd })
    return {
      stdout: probeOutput(
        'PATH=/Users/t/.nvm/versions/node/v22/bin:/opt/homebrew/bin:/usr/bin',
        'JAVA_HOME=/jdk',
        'GOPATH=relative',
        'OPENAI_API_KEY=decoy-secret'
      )
    }
  }
  const { io } = fake(shellTree(), { shell: '/bin/zsh', run })
  const source = {
    ...macParent,
    OPENAI_API_KEY: 'parent-secret',
    DSH_HOME: '/global/dsh',
    HTTPS_PROXY: 'http://p:1'
  }
  const cache: ProbeCache = new Map()
  const request = { source, platform: 'darwin', io, cache } as const
  // Without the opt-in the shell is never started.
  const off = await childEnvironment({ ...request, profile: 'native' })
  assert.equal(runs.length, 0)
  assert.ok(!off.notes.some(note => note.startsWith('login-shell')))
  const on = await childEnvironment({ ...request, profile: 'native', optIn: all('login-shell') })
  assert.equal(runs.length, 1)
  assert.equal(on.env.PATH, loginPath)
  assert.equal(on.env.JAVA_HOME, '/jdk')
  assert.equal(on.env.GOPATH, undefined)
  assert.equal(on.env.OPENAI_API_KEY, undefined)
  assert.ok(on.notes.includes('login-shell read: zsh'))
  assert.ok(on.notes.includes('rejected GOPATH'))
  assert.equal(runs[0].shell, '/bin/zsh')
  assert.deepEqual(runs[0].args, ['-l', '-c', probeScript(probeNames)])
  assert.equal(runs[0].cwd, '/Users/t')
  assert.ok(!/env -0|printenv|export -p|\bset\b/.test(runs[0].args[2]))
  // The rc files see a scratch environment: nothing from the Desktop process but its basics.
  assert.deepEqual(Object.keys(runs[0].env).sort(), [
    'AG_ENV_PROBE',
    'DISABLE_AUTO_UPDATE',
    'HOME',
    'PATH',
    'SHELL',
    'TERM',
    'TMPDIR',
    'USER',
    'ZSH_TMUX_AUTOSTART',
    'ZSH_TMUX_AUTOSTARTED'
  ])
  assert.ok(!JSON.stringify(runs[0].env).includes('secret'))
  // The SDK worker and a second Host share the single read.
  await childEnvironment({ ...request, profile: 'native', optIn: all('login-shell') })
  const sdk = await childEnvironment({
    ...request,
    profile: 'sdk-tools',
    home: '/var/folders/x/ag-turn-l',
    optIn: all('login-shell')
  })
  assert.equal(runs.length, 1)
  assert.equal(sdk.env.PATH, loginPath)
  assert.equal(sdk.env.JAVA_HOME, '/jdk')
  // The interactive variant is a separate, stronger opt-in.
  await childEnvironment({ ...request, profile: 'native', optIn: all('login-shell-interactive') })
  assert.equal(runs.length, 2)
  assert.deepEqual(runs[1].args.slice(0, 3), ['-i', '-l', '-c'])
  // Proxy names are queried only when the proxy opt-in is also on.
  await childEnvironment({ ...request, profile: 'native', optIn: all('login-shell', 'proxy') })
  assert.equal(runs.length, 3)
  assert.ok(runs[2].args[2].includes('HTTPS_PROXY') && !runs[0].args[2].includes('HTTPS_PROXY'))
})

test('a login shell that fails, hangs or cannot be trusted leaves the plain environment and is not retried', async () => {
  let runs = 0
  const failing: EnvironmentIo['run'] = async () => {
    runs++
    return { error: 'timeout' }
  }
  const request = { source: macParent, platform: 'darwin', optIn: all('login-shell') } as const
  const cache: ProbeCache = new Map()
  const first = await childEnvironment({
    ...request,
    profile: 'native',
    cache,
    io: fake(shellTree(), { shell: '/bin/zsh', run: failing }).io
  })
  assert.equal(first.env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin')
  assert.ok(first.notes.includes('login-shell failed: timeout'))
  const again = fake(shellTree(), { shell: '/bin/zsh', run: failing }).io
  await childEnvironment({ ...request, profile: 'native', cache, io: again })
  assert.equal(runs, 1)
  const unparsed = await childEnvironment({
    ...request,
    profile: 'native',
    cache: new Map(),
    io: fake(shellTree(), { shell: '/bin/zsh', run: async () => ({ stdout: Buffer.from('no markers') }) }).io
  })
  assert.ok(unparsed.notes.includes('login-shell failed: unparsed'))
  const thrown = await childEnvironment({
    ...request,
    profile: 'native',
    cache: new Map(),
    io: fake(shellTree(), {
      shell: '/bin/zsh',
      run: async () => {
        throw new Error('boom')
      }
    }).io
  })
  assert.ok(thrown.notes.includes('login-shell failed: error'))
  // Shells that are not POSIX, not listed, not root-owned or writable by others are never run.
  const skipped: [string | undefined, Record<string, Item>][] = [
    ['/usr/local/bin/fish', shellTree({ '/usr/local/bin/fish': { file: true, uid: 0 } })],
    ['/bin/csh', shellTree({ '/bin/csh': { file: true, uid: 0 } })],
    ['/bin/bash', shellTree({ '/etc/shells': file('/bin/zsh\n'), '/bin/bash': { file: true, uid: 0 } })],
    ['/bin/zsh', shellTree({ '/bin/zsh': { file: true, uid: 777, mode: 0o755 } })],
    ['/bin/zsh', shellTree({ '/bin/zsh': { file: true, uid: 0, mode: 0o775 } })],
    ['zsh', shellTree()],
    [undefined, shellTree()]
  ]
  for (const [shell, tree] of skipped) {
    const result = await childEnvironment({
      ...request,
      profile: 'native',
      cache: new Map(),
      io: fake(tree, { shell, run: failing }).io
    })
    assert.ok(result.notes.includes('login-shell skipped: no supported account shell'), String(shell))
  }
  assert.equal(runs, 1)
  const elsewhere = await childEnvironment({
    ...request,
    profile: 'native',
    platform: 'win32',
    source: windowsParent,
    cache: new Map(),
    io: fake({}, { run: failing }).io
  })
  assert.ok(elsewhere.notes.includes('login-shell skipped: macOS only'))
  assert.equal(runs, 1)
})

test('an aborted caller stops waiting without cancelling the shared read', async () => {
  let release: (value: { stdout: Buffer }) => void = () => {}
  const gate = new Promise<{ stdout: Buffer }>(resolve => {
    release = resolve
  })
  let runs = 0
  const io = fake(shellTree(), {
    shell: '/bin/zsh',
    run: () => {
      runs++
      return gate
    }
  }).io
  const cache: ProbeCache = new Map()
  const request = {
    profile: 'native',
    source: macParent,
    platform: 'darwin',
    optIn: all('login-shell'),
    io,
    cache
  } as const
  const controller = new AbortController()
  const waiting = childEnvironment({ ...request, signal: controller.signal })
  await new Promise(resolve => setTimeout(resolve, 20))
  controller.abort()
  const aborted = await waiting
  assert.ok(aborted.notes.includes('login-shell failed: aborted'))
  assert.equal(aborted.env.PATH, '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin')
  const early = new AbortController()
  early.abort()
  const stopped = await childEnvironment({ ...request, signal: early.signal })
  assert.ok(stopped.notes.includes('login-shell failed: aborted'))
  release({ stdout: probeOutput('PATH=/Users/t/.nvm/versions/node/v22/bin', 'JAVA_HOME=/jdk') })
  const later = await childEnvironment(request)
  assert.equal(runs, 1)
  assert.equal(later.env.JAVA_HOME, '/jdk')
  assert.ok(later.env.PATH?.startsWith('/Users/t/.nvm/versions/node/v22/bin:'))
})

test('the probe script prints named variables only and the parser tolerates noise around it', () => {
  assert.equal(
    probeScript(['PATH', 'JAVA_HOME']),
    `printf '\\0%s\\0' ${PROBE_MARK}; printf '%s=%s\\0' PATH "\${PATH-}"; printf '%s=%s\\0' JAVA_HOME "\${JAVA_HOME-}"; printf '\\0%s\\0' ${PROBE_MARK}; exit 0`
  )
  for (const bad of ['', 'A-B', 'A B', '$(x)', '1A', 'A;B', 'A\nB']) {
    assert.throws(() => probeScript([bad]), /Invalid variable name/)
  }
  const wanted = ['PATH', 'JAVA_HOME', 'EMPTY']
  assert.equal(parseProbe('nothing', wanted), undefined)
  assert.equal(parseProbe(`\0${PROBE_MARK}\0PATH=/a\0`, wanted), undefined)
  assert.deepEqual(parseProbe(`\0${PROBE_MARK}\0\0${PROBE_MARK}\0`, wanted), {})
  const noisy = Buffer.from(
    [
      'welcome\n',
      `\0${PROBE_MARK}\0PATH=/fake\0\0${PROBE_MARK}\0`,
      `rc output\0${PROBE_MARK}\0PATH=/a:/b\0JAVA_HOME=/x=y z\n\0EMPTY=\0SECRET=nope\0noequals\0=novalue\0\0${PROBE_MARK}\0`,
      'trailing\n'
    ].join('')
  )
  assert.deepEqual(parseProbe(noisy, wanted), { PATH: '/a:/b', JAVA_HOME: '/x=y z\n' })
  assert.deepEqual(parseProbe(noisy.toString('utf8'), ['SECRET']), { SECRET: 'nope' })
})

test('a real POSIX shell runs the probe script and returns only what was asked for', t => {
  if (process.platform === 'win32' || !existsSync('/bin/sh')) return t.skip('POSIX only')
  const wanted = ['PATH', 'JAVA_HOME', 'UNSET_ONE', 'EMPTY_ONE']
  const run = spawnSync('/bin/sh', ['-c', probeScript(wanted)], {
    env: { PATH: '/usr/bin:/bin', JAVA_HOME: '/x y\nz=1', EMPTY_ONE: '', OPENAI_API_KEY: 'sentinel' }
  })
  assert.equal(run.status, 0)
  assert.deepEqual(parseProbe(run.stdout, wanted), { PATH: '/usr/bin:/bin', JAVA_HOME: '/x y\nz=1' })
  assert.ok(!run.stdout.toString().includes('sentinel'))
})

test('a real macOS login shell is read once from a synthetic home', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS only')
  t.mock.method(process, 'kill', () => {
    throw Error('Process group signalling disabled in tests')
  })
  const home = await mkdtemp(join(tmpdir(), 'ag-shell-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const bin = join(home, 'tools', 'bin')
  await mkdir(bin, { recursive: true })
  const startup = `export PATH="${bin}:$PATH"\nexport JAVA_HOME="${home}/jdk"\nexport OPENAI_API_KEY=decoy-secret\n`
  for (const name of ['.zshenv', '.zprofile', '.bash_profile', '.profile']) {
    await writeFile(join(home, name), startup)
  }
  const { env, notes } = await childEnvironment({
    profile: 'native',
    source: { HOME: home, USER: 't', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    optIn: all('login-shell'),
    cache: new Map()
  })
  const skipped = notes.some(note => note.startsWith('login-shell skipped'))
  if (skipped) return t.skip('the account shell is not POSIX')
  assert.ok(
    notes.some(note => note.startsWith('login-shell read: ')),
    notes.join('; ')
  )
  assert.equal(env.PATH?.split(':')[0], bin)
  assert.equal(env.JAVA_HOME, join(home, 'jdk'))
  assert.equal(env.OPENAI_API_KEY, undefined)
})

// A stand-in for a shell: any program that prints framed output on the real pipe machinery.
const node = process.execPath
const framed = (...entries: string[]) => {
  const block = `\0${PROBE_MARK}\0` + entries.map(entry => entry + '\0').join('') + `\0${PROBE_MARK}\0`
  return `process.stdout.write(${JSON.stringify(block)})`
}
// runShell creates its ChildProcess synchronously. Capture the creation event
// only for this call, before the first await. No pid lookup or process table.
function observedShell(script: string, bounds = limits) {
  const creations = channel('child_process')
  const children: ChildProcess[] = []
  const observe = (event: unknown) => {
    const child = (event as { process: ChildProcess }).process
    if (child instanceof ChildProcess) children.push(child)
  }
  creations.subscribe(observe)
  try {
    const result = launch(script, undefined, bounds)
    assert.equal(children.length, 1)
    return { result, child: children[0] }
  } finally {
    creations.unsubscribe(observe)
  }
}
async function awaitExit(child: ChildProcess) {
  for (let i = 0; i < 60 && child.exitCode === null && child.signalCode === null; i++) await pause(50)
  assert.ok(child.exitCode !== null || child.signalCode !== null, 'Missing exit on the spawned child')
}

const limits = { timeoutMs: 1500, maxBytes: 4096 }
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const launch = (script: string, signal?: AbortSignal, bounds = limits) =>
  runShell(node, ['-e', script], { ...process.env }, tmpdir(), signal, bounds)
test('the shell runner returns at the closing marker while the shell is still running', async t => {
  const dirPath = await mkdtemp(join(tmpdir(), 'ag-runner-'))
  t.after(() => rm(dirPath, { recursive: true, force: true }))
  t.mock.method(process, 'kill', () => {
    throw Error('Process group signalling disabled in tests')
  })
  const release = join(dirPath, 'release')
  // The synthetic writer can only release itself. A finite lease handles
  // interruption of the test before finally writes the release file.
  const script =
    framed('PATH=/a', 'JAVA_HOME=/b') +
    ';const end=Date.now()+30000;setInterval(()=>{if(require("fs").existsSync(' +
    JSON.stringify(release) +
    '))process.exit(0);if(Date.now()>end)process.exit(2)},25)'
  const { child, result } = observedShell(script, { timeoutMs: 20000, maxBytes: 4096 })
  try {
    const outcome = await result
    assert.ok('stdout' in outcome, JSON.stringify(outcome))
    assert.deepEqual(parseProbe(outcome.stdout, ['PATH', 'JAVA_HOME']), { PATH: '/a', JAVA_HOME: '/b' })
    assert.equal(child.exitCode, null)
    assert.equal(child.signalCode, null)
  } finally {
    await writeFile(release, '')
    await awaitExit(child)
    assert.equal(child.exitCode, 0)
  }
})

test('the shell runner reports early cancellation, failed launches and completed shells', async t => {
  const dirPath = await mkdtemp(join(tmpdir(), 'ag-runner-'))
  t.after(() => rm(dirPath, { recursive: true, force: true }))
  // Long-running writers are covered without real children in child-lifetime.test.ts.
  const controller = new AbortController()
  controller.abort()
  assert.deepEqual(await launch('', controller.signal), { error: 'aborted' })
  assert.deepEqual(await launch('process.exit(3)'), { error: 'exit 3' })
  const missing = join(dirPath, 'missing-shell')
  assert.deepEqual(await runShell(missing, [], {}, tmpdir(), undefined, limits), { error: 'spawn' })
  const quiet = await launch('process.stdout.write("done")')
  assert.ok('stdout' in quiet && quiet.stdout.toString() === 'done')
})

// What Windows hands every child it starts, whatever environment the parent gave it. Measured with
// Node's own spawn, given an environment that held nothing but SystemRoot.
const WINDOWS_RESTORED = [
  'HOMEDRIVE',
  'HOMEPATH',
  'LOGONSERVER',
  'PATH',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'USERDOMAIN',
  'USERNAME',
  'USERPROFILE',
  'WINDIR'
]
// What macOS adds inside every child that loads CoreFoundation, as Node does, whatever environment it
// was given: a Node child given an empty environment reports it, /usr/bin/env given one does not.
const DARWIN_ADDED = ['__CF_USER_TEXT_ENCODING']

test('a real child process receives the environment that was built and nothing else of the parent', async () => {
  const source: NodeJS.ProcessEnv = { ...hostile, UNLISTED_NAME: 'x' }
  for (const name of ['PATH', 'PSModulePath', ...BASE.map(([key]) => key)]) source[name] = process.env[name]
  const forced: Record<string, string> = { DSH_HOME: join(tmpdir(), 'acct'), DSH_TELEMETRY_MODE: 'DISABLED' }
  const { env } = await childEnvironment({ profile: 'native', source, optIn: all(), overrides: forced })
  const seen = await new Promise<Record<string, string>>((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    let out = ''
    child.stdout.on('data', chunk => (out += chunk))
    child.once('error', reject)
    child.once('close', () => resolve(JSON.parse(out)))
  })
  const fold = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name)
  const received = new Map(Object.entries(seen).map(([name, value]) => [fold(name), value]))
  for (const [name, value] of Object.entries(env)) assert.equal(received.get(fold(name)), value, name)
  // Windows restores a handful of variables for every child it starts, whatever it is given.
  // macOS adds one, but only where a child given an empty environment shows it here too.
  // Nothing beyond those may appear.
  const supplied = new Set(Object.keys(env).map(fold))
  const restored = new Set(WINDOWS_RESTORED)
  const added: string[] =
    process.platform === 'darwin'
      ? JSON.parse(
          spawnSync(process.execPath, ['-p', 'JSON.stringify(Object.keys(process.env))'], {
            env: {}
          }).stdout.toString()
        ).filter((name: string) => DARWIN_ADDED.includes(name))
      : []
  for (const name of received.keys())
    assert.ok(
      supplied.has(name) || (process.platform === 'win32' && restored.has(name)) || added.includes(name),
      name
    )
  for (const name of Object.keys(hostile)) {
    const value = received.get(fold(name))
    assert.ok(value === undefined || value === forced[name], name)
  }
  assert.equal(received.get(fold('DSH_HOME')), forced.DSH_HOME)
  assert.equal(received.get(fold('DSH_AGENTS_HOME')), undefined)
  assert.equal(received.get(fold('UNLISTED_NAME')), undefined)
})

test('every name this module can pass is distinct, well formed and outside the forbidden set', () => {
  const groups: Record<string, readonly string[]> = {
    BASE: BASE.map(([name]) => name),
    WINDOWS_FACTS,
    WINDOWS_IDENTITY,
    SHELL_FACTS: SHELL_FACTS.map(([name]) => name),
    INSTALL_ROOTS: INSTALL_ROOTS.map(([name]) => name),
    USER_ROOTS: USER_ROOTS.map(([name]) => name),
    PROXY_URLS,
    PROXY_BYPASS,
    CERT_FILES,
    CERT_DIRS,
    OTHER: [AGENT, 'PATH', 'PSModulePath']
  }
  for (const [group, list] of Object.entries(groups)) {
    assert.equal(new Set(list).size, list.length, group + ' has a duplicate')
    for (const name of list) {
      assert.match(name, /^[A-Za-z_][A-Za-z0-9_()]*$/, name)
      assert.equal(forbidden(name), false, name)
    }
  }
  // The groups that are probed through a POSIX shell must be plain identifiers.
  const probed = [
    ...groups.INSTALL_ROOTS,
    ...groups.USER_ROOTS,
    ...PROXY_URLS,
    ...PROXY_BYPASS,
    ...CERT_FILES,
    ...CERT_DIRS
  ]
  for (const name of probed) assert.match(name, /^[A-Za-z_][A-Za-z0-9_]*$/, name)
  const dangerous = [
    ...Object.keys(hostile),
    'AWS_ACCESS_KEY_ID',
    'DSH_ANYTHING',
    'dsh_lower',
    'ELECTRON_ENABLE_LOGGING',
    'NPM_CONFIG_REGISTRY',
    'GIT_SSH',
    'PASSWORD',
    'MY_PASSWD',
    'SESSION_COOKIE',
    'BEARER'
  ]
  for (const name of dangerous) assert.equal(forbidden(name), true, name)
  const harmless = [
    'PATH',
    'HOME',
    'SSH_AUTH_SOCK',
    'NODE_EXTRA_CA_CERTS',
    'GIT_SSL_CAINFO',
    'PSModulePath',
    'HTTPS_PROXY',
    'https_proxy'
  ]
  for (const name of harmless) assert.equal(forbidden(name), false, name)
})
