// Bootstrap environment for the two child processes AG starts: the native Host and the legacy
// SDK worker. One module owns both so they cannot drift apart.
//
// Nothing is inherited wholesale. Every variable below is named, checked and copied on purpose,
// so a provider key, an AG token, a Node or linker injection variable, a DSH_* name or the
// system's standalone DSH profile cannot reach a child through this module. Callers add their
// own explicit values (DSH_HOME and friends) through `overrides`, which are applied last.
//
// Default behaviour touches only fixed system locations: `stat` on known tool directories and,
// on macOS, the root-owned /etc/paths and /etc/paths.d files that path_helper reads for every
// login shell. It never starts a shell, never opens a user profile and never lists the
// environment. Four things are opt-in through AG_DESKTOP_HOST_ENV (comma separated):
//   proxy                    proxy URLs, NO_PROXY and CA bundle paths (credentials are refused)
//   ssh-agent                the SSH_AUTH_SOCK socket of the current user
//   login-shell              one bounded `-l -c` read of PATH and tool roots by name (macOS)
//   login-shell-interactive  the same with `-i`, which also runs the interactive rc file
// The login-shell read follows the upstream Desktop one (MIT) in intent only: the probe asks for
// named variables, so the shell's other exports are never printed or parsed.

import { spawn, type ChildProcess } from 'node:child_process'
import { open, readdir, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { posix, win32 } from 'node:path'
import { watchChild } from './child-lifetime.ts'

export type EnvOptIn = 'proxy' | 'ssh-agent' | 'login-shell' | 'login-shell-interactive'
export type ChildProfile = 'native' | 'sdk-tools' | 'sdk-chat'
export type Entry = {
  directory: boolean
  file: boolean
  socket: boolean
  uid: number
  mode: number
  size: number
}
export type ShellOutcome = { stdout: Buffer; finished?: Promise<boolean> } | { error: string }
export type EnvironmentIo = {
  stat: (path: string) => Promise<Entry | undefined>
  read: (path: string, limit: number) => Promise<string | undefined>
  names: (path: string, limit: number) => Promise<string[] | undefined>
  uid: () => number | undefined
  shell: () => string | undefined
  run: (shell: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) => Promise<ShellOutcome>
}
type Probe = { values?: Record<string, string>; note: string }
export type ProbeCache = Map<string, Promise<Probe>>
export type EnvironmentRequest = {
  profile: ChildProfile
  // Private profile directory. Required by the SDK profiles, ignored by the native Host.
  home?: string
  // Explicit values from the caller. Applied last and never filtered.
  overrides?: Readonly<Record<string, string>>
  source?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  optIn?: ReadonlySet<EnvOptIn>
  signal?: AbortSignal
  io?: Partial<EnvironmentIo>
  cache?: ProbeCache
}
// Notes name variables and counts only. A value never appears in them.
export type EnvironmentResult = { env: NodeJS.ProcessEnv; notes: string[] }

export const OPT_IN_VARIABLE = 'AG_DESKTOP_HOST_ENV'
const OPT_INS: readonly string[] = ['proxy', 'ssh-agent', 'login-shell', 'login-shell-interactive']

type Kind = 'text' | 'path' | 'paths' | 'token' | 'locale' | 'zone' | 'term'
type Spec = readonly [name: string, kind: Kind]

// The allowlist the native Host used before this module existed, name for name. PATH is built
// separately below.
export const BASE: readonly Spec[] = [
  ['SystemRoot', 'text'],
  ['WINDIR', 'text'],
  ['SYSTEMDRIVE', 'text'],
  ['ProgramFiles', 'text'],
  ['ProgramFiles(x86)', 'text'],
  ['ProgramData', 'text'],
  ['COMSPEC', 'text'],
  ['PATHEXT', 'text'],
  ['TEMP', 'text'],
  ['TMP', 'text'],
  ['TMPDIR', 'text'],
  ['CFFIXED_USER_HOME', 'text'],
  ['LANG', 'locale'],
  ['LC_ALL', 'locale'],
  ['SHELL', 'text'],
  ['HOME', 'text'],
  ['USERPROFILE', 'text'],
  ['APPDATA', 'text'],
  ['LOCALAPPDATA', 'text'],
  ['HOMEDRIVE', 'text'],
  ['HOMEPATH', 'text'],
  ['USERNAME', 'text'],
  ['USER', 'text']
]
// Machine facts that build tools, .NET, Python and node-gyp read on Windows.
export const WINDOWS_FACTS: readonly string[] = [
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'ProgramData',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'CommonProgramW6432',
  'ALLUSERSPROFILE',
  'PUBLIC',
  'NUMBER_OF_PROCESSORS',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'PROCESSOR_ARCHITEW6432',
  'PROCESSOR_IDENTIFIER',
  'PROCESSOR_LEVEL',
  'PROCESSOR_REVISION'
]
// Account and machine names. Only the native Host is given them here. Windows itself restores
// USERNAME, USERDOMAIN and a few more for every child it starts, so omitting a name is not a way
// to hide it from the SDK worker; this module just does not add any.
export const WINDOWS_IDENTITY: readonly string[] = ['COMPUTERNAME', 'USERDOMAIN', 'USERDOMAIN_ROAMINGPROFILE']
export const SHELL_FACTS: readonly Spec[] = [
  ['LANGUAGE', 'locale'],
  ['LC_CTYPE', 'locale'],
  ['LC_COLLATE', 'locale'],
  ['LC_MESSAGES', 'locale'],
  ['LC_MONETARY', 'locale'],
  ['LC_NUMERIC', 'locale'],
  ['LC_TIME', 'locale'],
  ['TZ', 'zone'],
  ['TERM', 'term'],
  ['COLORTERM', 'token'],
  ['NO_COLOR', 'token']
]
// Where a toolchain is installed. Read-only locations, so the private SDK profile may see them.
export const INSTALL_ROOTS: readonly Spec[] = [
  ['JAVA_HOME', 'path'],
  ['GOROOT', 'path'],
  ['DOTNET_ROOT', 'path'],
  ['ANDROID_HOME', 'path'],
  ['ANDROID_SDK_ROOT', 'path'],
  ['ANDROID_NDK_HOME', 'path']
]
// Per-user tool roots and the active environment. Native Host only: the SDK worker's private
// profile must not write into the user's caches.
export const USER_ROOTS: readonly Spec[] = [
  ['GOPATH', 'paths'],
  ['GOBIN', 'path'],
  ['CARGO_HOME', 'path'],
  ['RUSTUP_HOME', 'path'],
  ['NVM_DIR', 'path'],
  ['VOLTA_HOME', 'path'],
  ['PNPM_HOME', 'path'],
  ['BUN_INSTALL', 'path'],
  ['DENO_INSTALL', 'path'],
  ['PYENV_ROOT', 'path'],
  ['RBENV_ROOT', 'path'],
  ['ASDF_DIR', 'path'],
  ['ASDF_DATA_DIR', 'path'],
  ['CONDA_PREFIX', 'path'],
  ['CONDA_EXE', 'path'],
  ['CONDA_PYTHON_EXE', 'path'],
  ['CONDA_DEFAULT_ENV', 'token'],
  ['CONDA_SHLVL', 'token'],
  ['MAMBA_ROOT_PREFIX', 'path'],
  ['MAMBA_EXE', 'path'],
  ['VIRTUAL_ENV', 'path'],
  ['HOMEBREW_PREFIX', 'path'],
  ['HOMEBREW_CELLAR', 'path'],
  ['HOMEBREW_REPOSITORY', 'path']
]
export const PROXY_URLS: readonly string[] = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy'
]
export const PROXY_BYPASS: readonly string[] = ['NO_PROXY', 'no_proxy']
export const CERT_FILES: readonly string[] = [
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'REQUESTS_CA_BUNDLE',
  'CURL_CA_BUNDLE',
  'GIT_SSL_CAINFO'
]
export const CERT_DIRS: readonly string[] = ['SSL_CERT_DIR']
export const AGENT = 'SSH_AUTH_SOCK'

// Names no code path in this module may emit. SENSITIVE is the pinned upstream scrub for
// credential-shaped names, widened a little. The other two cover Node, linker and interpreter
// injection, DSH and AG identity, supplier routes, browser profiles, and package-manager settings
// that can carry registry tokens.
export const SENSITIVE = /KEY|PASSWORD|PASSWD|SECRET|TOKEN|CREDENTIAL|COOKIE|BEARER/i
const FORBIDDEN_PREFIX =
  /^(DSH_|ELECTRON_|AG_|CC_SWITCH|SUB2API_|(OPENAI|ANTHROPIC|DEEPSEEK|CLAUDE)_|(CHROME|PLAYWRIGHT|PUPPETEER)_|NODE_(OPTIONS|PATH|TLS|USE_ENV_PROXY)|LD_|DYLD_|XDG_|BASH_FUNC_|NPM_CONFIG_|PERL5|GIT_(SSH|EXTERNAL_DIFF|PAGER|EDITOR|ASKPASS|CONFIG))/i
const FORBIDDEN_NAME = new Set([
  'BASH_ENV',
  'ENV',
  'SHELLOPTS',
  'BASHOPTS',
  'PYTHONSTARTUP',
  'PYTHONPATH',
  'PYTHONHOME',
  'RUBYOPT',
  'RUBYLIB',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'JDK_JAVA_OPTIONS',
  'SSH_ASKPASS',
  'EDITOR',
  'VISUAL',
  'PAGER',
  'BROWSER'
])
export const forbidden = (name: string) =>
  SENSITIVE.test(name) || FORBIDDEN_PREFIX.test(name) || FORBIDDEN_NAME.has(name.toUpperCase())

// Per-user directories that hold command line tools. Checked for existence and ownership.
const USER_DIRECTORIES = [
  '.local/bin',
  '.cargo/bin',
  'go/bin',
  '.bun/bin',
  '.deno/bin',
  '.volta/bin',
  '.docker/bin',
  'Library/pnpm',
  '.dotnet/tools',
  '.asdf/shims',
  '.local/share/mise/shims',
  '.pyenv/shims'
]
const CONTROL = /[\u0000-\u001f\u007f]/
const LOOPBACK = ['localhost', '127.0.0.1', '::1']
const SHELLS = new Set(['zsh', 'bash', 'sh', 'dash', 'ksh'])
const PATH_LIMIT = 30000
const MARK = '_AG_ENV_PROBE_'
export const PROBE_MARK = MARK
const PROBE_LIMITS = { timeoutMs: 5000, maxBytes: 1024 * 1024 }
const PROXY_SCHEMES = new Set(['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:'])

export function parseOptIn(value: string | undefined): ReadonlySet<EnvOptIn> {
  const found = new Set<EnvOptIn>()
  if (!value || value.length > 256) return found
  for (const token of value.toLowerCase().split(/[\s,;]+/))
    if (OPT_INS.includes(token)) found.add(token as EnvOptIn)
  if (found.has('login-shell-interactive')) found.add('login-shell')
  return found
}

function text(value: string, limit = 8192) {
  return value.length > 0 && value.length <= limit && !CONTROL.test(value)
}
function absolute(value: string, platform: NodeJS.Platform, network = false) {
  if (!text(value, 4096) || value.split(platform === 'win32' ? /[\\/]/ : '/').includes('..')) return false
  if (platform !== 'win32') return value.startsWith('/')
  return /^[A-Za-z]:[\\/]/.test(value) || (network && /^\\\\[^\\/?]+[\\/][^\\/]+/.test(value))
}
const unquote = (value: string) => value.trim().replace(/^"(.*)"$/, '$1')
function identity(value: string, platform: NodeJS.Platform) {
  if (platform === 'win32')
    return win32
      .normalize(value)
      .replace(/[\\/]+$/, '')
      .toLowerCase()
  return posix.normalize(value).replace(/\/+$/, '') || '/'
}

// Windows folds environment names, so a lookup must too. The first spelling wins.
function reader(source: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  if (platform !== 'win32') return (name: string) => source[name] || undefined
  const folded = new Map<string, string>()
  for (const [name, value] of Object.entries(source)) {
    const key = name.toUpperCase()
    if (value && !folded.has(key)) folded.set(key, value)
  }
  return (name: string) => folded.get(name.toUpperCase())
}
type Reader = ReturnType<typeof reader>

function normalise(kind: Kind, value: string, platform: NodeJS.Platform): string | undefined {
  switch (kind) {
    case 'text':
      return text(value) ? value : undefined
    case 'path':
      return absolute(value, platform) && value.length <= 1024 ? value : undefined
    case 'paths': {
      const parts = value.split(platform === 'win32' ? ';' : ':')
      return parts.length <= 16 && parts.every(part => absolute(part, platform)) ? value : undefined
    }
    case 'token':
      return /^[A-Za-z0-9._@+:-]{1,128}$/.test(value) ? value : undefined
    case 'locale':
      return /^[A-Za-z0-9_.@-]{1,64}$/.test(value) ? value : undefined
    case 'zone':
      return /^[A-Za-z0-9_:+./-]{1,64}$/.test(value) ? value : undefined
    case 'term':
      return /^[A-Za-z0-9._+-]{1,64}$/.test(value) ? value : undefined
  }
}

// A proxy value is accepted only when it carries no credentials. It is passed through exactly as
// written: normalising it could change what the user's tools see.
export function checkProxy(raw: string): { value: string } | { reason: string } {
  const value = raw.trim()
  if (!value) return { reason: 'empty' }
  if (value.length > 2048 || /[\u0000-\u0020\u007f]/.test(value)) return { reason: 'format' }
  let url: URL
  try {
    url = new URL(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value) ? value : 'http://' + value)
  } catch {
    return { reason: 'format' }
  }
  if (!PROXY_SCHEMES.has(url.protocol)) return { reason: 'scheme' }
  if (url.username || url.password) return { reason: 'credentials' }
  if (!url.hostname) return { reason: 'format' }
  if (url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return { reason: 'path' }
  return { value }
}

// Keeps well-formed host patterns, then makes sure loopback can never be proxied: the Host talks
// to the AG forwarder over 127.0.0.1 with a bearer capability that a proxy must not see.
export function bypassList(raw: string | undefined, loopback: boolean): string | undefined {
  const entries: string[] = []
  for (const entry of (raw ?? '').split(/[,;\s]+/))
    if (/^[A-Za-z0-9._*:[\]/-]{1,255}$/.test(entry) && entries.length < 128) entries.push(entry)
  if (loopback)
    for (const name of LOOPBACK) if (!entries.some(entry => entry.toLowerCase() === name)) entries.push(name)
  return entries.length ? entries.join(',') : undefined
}

export function modulePath(value: string, platform: NodeJS.Platform) {
  const kept: string[] = []
  const seen = new Set<string>()
  let dropped = 0
  for (const part of value.split(platform === 'win32' ? ';' : ':')) {
    const entry = unquote(part)
    if (!entry) continue
    const key = identity(entry, platform)
    if (!absolute(entry, platform) || kept.length >= 32) dropped++
    else if (!seen.has(key)) {
      seen.add(key)
      kept.push(entry)
    }
  }
  const joined = kept.join(platform === 'win32' ? ';' : ':')
  return {
    value: joined.length > 0 && joined.length <= 8192 ? joined : undefined,
    kept: kept.length,
    dropped
  }
}

function windowsDirectories(get: Reader, native: boolean) {
  const system = unquote(get('SystemRoot') ?? get('WINDIR') ?? '')
  const root = absolute(system, 'win32') ? system : 'C:\\Windows'
  const programs = [...new Set([get('ProgramFiles'), get('ProgramW6432'), get('ProgramFiles(x86)')])].filter(
    (path): path is string => !!path && absolute(path, 'win32')
  )
  const join = (...parts: string[]) => win32.join(...parts)
  const fixed = [
    join(root, 'System32'),
    root,
    join(root, 'System32', 'Wbem'),
    join(root, 'System32', 'WindowsPowerShell', 'v1.0'),
    join(root, 'System32', 'OpenSSH')
  ]
  for (const base of programs)
    fixed.push(
      join(base, 'Git', 'cmd'),
      join(base, 'PowerShell', '7'),
      join(base, 'nodejs'),
      join(base, 'dotnet'),
      join(base, 'GitHub CLI'),
      join(base, 'Microsoft VS Code', 'bin'),
      join(base, 'Docker', 'Docker', 'resources', 'bin')
    )
  const data = get('ProgramData')
  if (data) fixed.push(join(data, 'chocolatey', 'bin'))
  if (!native) return fixed
  const local = get('LOCALAPPDATA')
  const roaming = get('APPDATA')
  const profile = get('USERPROFILE')
  if (local)
    fixed.push(
      join(local, 'Microsoft', 'WindowsApps'),
      join(local, 'Programs', 'Git', 'cmd'),
      join(local, 'Programs', 'Microsoft VS Code', 'bin'),
      join(local, 'pnpm'),
      join(local, 'Volta', 'bin')
    )
  if (roaming) fixed.push(join(roaming, 'npm'))
  if (profile)
    fixed.push(
      join(profile, '.cargo', 'bin'),
      join(profile, 'go', 'bin'),
      join(profile, '.bun', 'bin'),
      join(profile, '.deno', 'bin'),
      join(profile, '.local', 'bin'),
      join(profile, '.dotnet', 'tools'),
      join(profile, 'scoop', 'shims')
    )
  return fixed
}

function macDirectories(home: string | undefined, native: boolean) {
  const fixed = [
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    '/opt/local/bin',
    '/opt/local/sbin'
  ]
  if (home && native) for (const path of USER_DIRECTORIES) fixed.push(posix.join(home, path))
  return fixed
}

// The directories path_helper adds for every macOS login shell. Only root-owned files that
// nobody else can write are trusted, and the read is bounded.
async function systemPaths(io: EnvironmentIo) {
  const files = ['/etc/paths']
  for (const name of (await io.names('/etc/paths.d', 64)) ?? [])
    if (/^[A-Za-z0-9._-]{1,64}$/.test(name)) files.push('/etc/paths.d/' + name)
  const found: string[] = []
  for (const file of files) {
    const info = await io.stat(file)
    if (!info?.file || info.uid !== 0 || (info.mode & 0o022) !== 0 || info.size > 16384) continue
    for (const line of ((await io.read(file, 16384)) ?? '').split(/\r?\n/)) {
      const entry = line.trim()
      if (entry.startsWith('/') && text(entry, 1024) && found.length < 64) found.push(entry)
    }
  }
  return found
}

type PathPlan = {
  platform: NodeJS.Platform
  io: EnvironmentIo
  inherited: string | undefined
  // The login shell's own entries, when it was read. They keep their order and come first.
  priority: readonly string[]
  // Entries the system itself declares (macOS /etc/paths and /etc/paths.d).
  system: readonly string[]
  // Fixed tool directories. These are guesses, so they must also be owned by root or the user.
  fixed: readonly string[]
}
// Additions go after the inherited entries so nothing that already resolved can change. An
// added directory must exist and must not be world-writable. Inherited entries keep their place
// unless they are empty, relative, duplicated, or an existing world-writable directory.
async function commandPath(plan: PathPlan) {
  const { platform, io } = plan
  const windows = platform === 'win32'
  const mine = io.uid()
  const quiet = (info: Entry) => info.directory && (windows || (info.mode & 0o002) === 0)
  const owned = (info: Entry) => windows || info.uid === 0 || info.uid === mine
  const judge = async (entry: string, strict: boolean) => {
    if (!absolute(entry, platform)) return false
    const info = await io.stat(entry)
    return info !== undefined && quiet(info) && (!strict || owned(info))
  }
  const inherited = (plan.inherited ?? '').split(windows ? ';' : ':').map(unquote)
  const [priority, kept, system, fixed] = await Promise.all([
    Promise.all(plan.priority.map(entry => judge(entry, false))),
    Promise.all(
      inherited.map(async entry => {
        if (!absolute(entry, platform, true)) return false
        // A network entry the user already had is never probed, so startup cannot hang on it.
        if (windows) return true
        const info = await io.stat(entry)
        return info === undefined || quiet(info)
      })
    ),
    Promise.all(plan.system.map(entry => judge(entry, false))),
    Promise.all(plan.fixed.map(entry => judge(entry, true)))
  ])
  const seen = new Set<string>()
  const out: string[] = []
  const count = { kept: 0, added: 0, dropped: 0 }
  let length = 0
  const take = (entries: readonly string[], good: boolean[], inheritedGroup: boolean) =>
    entries.forEach((entry, index) => {
      if (!good[index]) {
        if (inheritedGroup && entry) count.dropped++
        return
      }
      const key = identity(entry, platform)
      // Inherited entries are never trimmed. Additions stop at the length limit.
      if (seen.has(key) || (!inheritedGroup && length + entry.length + 1 > PATH_LIMIT)) return
      seen.add(key)
      out.push(entry)
      length += entry.length + 1
      count[inheritedGroup ? 'kept' : 'added']++
    })
  take(plan.priority, priority, false)
  take(inherited, kept, true)
  take(plan.system, system, false)
  take(plan.fixed, fixed, false)
  return { value: out.join(windows ? ';' : ':'), ...count }
}

async function readBounded(path: string, limit: number) {
  const handle = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(limit)
    const { bytesRead } = await handle.read(buffer, 0, limit, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}
// A file system call on a stalled network drive must not stall startup.
function bounded<T>(work: Promise<T>, ms = 2000): Promise<T | undefined> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), ms)
    work.then(
      value => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(undefined)
      }
    )
  })
}

export function probeScript(names: readonly string[]) {
  const parts = [`printf '\\0%s\\0' ${MARK}`]
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('Invalid variable name')
    parts.push(`printf '%s=%s\\0' ${name} "\${${name}-}"`)
  }
  parts.push(`printf '\\0%s\\0' ${MARK}`)
  return parts.join('; ') + '; exit 0'
}
// Reads the last complete block between two markers, so anything an rc file printed first is
// ignored, and keeps only the names that were asked for.
export function parseProbe(stdout: Buffer | string, names: readonly string[]) {
  const parts = (typeof stdout === 'string' ? stdout : stdout.toString('utf8')).split('\0')
  const marks = parts.flatMap((part, index) => (part === MARK ? [index] : []))
  if (marks.length < 2) return undefined
  const values: Record<string, string> = {}
  for (const part of parts.slice(marks[marks.length - 2] + 1, marks[marks.length - 1])) {
    const at = part.indexOf('=')
    if (at > 0 && part.length > at + 1 && names.includes(part.slice(0, at)))
      values[part.slice(0, at)] = part.slice(at + 1)
  }
  return values
}

export function runShell(
  shell: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  signal?: AbortSignal,
  limits = PROBE_LIMITS
): Promise<ShellOutcome> {
  if (signal?.aborted) return Promise.resolve({ error: 'aborted' })
  let child: ChildProcess
  try {
    // Closed stdin gives prompts EOF. Never create or target a process group.
    child = spawn(shell, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  } catch {
    return Promise.resolve({ error: 'spawn' })
  }
  return readShell(child, signal, limits)
}

export function readShell(
  child: ChildProcess,
  signal: AbortSignal | undefined,
  limits = PROBE_LIMITS
): Promise<ShellOutcome> {
  const lifetime = watchChild(child, false)
  return new Promise(resolve => {
    const marker = Buffer.from('\0' + MARK + '\0')
    const chunks: Buffer[] = []
    let tail = Buffer.alloc(0)
    let bytes = 0
    let marks = 0
    let error: string | undefined
    const stop = (reason: string) => {
      error ??= reason
      lifetime.cancel()
      child.stdout?.destroy()
    }
    const abort = () => stop('aborted')
    function data(chunk: Buffer) {
      if (error || marks >= 2 || (lifetime.ended.aborted && !lifetime.exited)) return
      bytes += chunk.length
      if (bytes > limits.maxBytes) return stop('output-limit')
      chunks.push(chunk)
      const span = Buffer.concat([tail, chunk])
      let at = span.indexOf(marker)
      while (at !== -1) {
        marks++
        at = span.indexOf(marker, at + marker.length)
      }
      tail = span.subarray(Math.max(0, span.length - marker.length + 1))
      if (marks >= 2) {
        // The frame is available immediately. Import it only after the
        // direct shell exits cleanly, even if an rc helper inherits stdout.
        child.stdout?.off('data', data)
        child.stdout?.resume()
        if (lifetime.exited) child.stdout?.destroy()
        resolve({ stdout: Buffer.concat(chunks), finished: lifetime.done })
      }
    }
    signal?.addEventListener('abort', abort, { once: true })
    child.stdout?.on('error', lifetime.fail)
    child.stdout?.on('data', data)
    child.once('exit', (code, name) => {
      if (code !== 0 || name !== null) error ??= 'exit ' + (name ?? code)
      if (marks >= 2) child.stdout?.destroy()
    })
    lifetime.arm(limits.timeoutMs, () => {
      error ??= 'timeout'
      child.stdout?.destroy()
    })
    if (signal?.aborted) abort()
    void lifetime.done.then(clean => {
      signal?.removeEventListener('abort', abort)
      child.stdout?.off('data', data)
      child.stdout?.destroy()
      if (error || !clean) resolve({ error: error ?? 'spawn' })
      else resolve({ stdout: Buffer.concat(chunks) })
    })
  })
}

const systemIo: EnvironmentIo = {
  stat: path =>
    bounded(
      stat(path).then(info => ({
        directory: info.isDirectory(),
        file: info.isFile(),
        socket: info.isSocket(),
        uid: info.uid,
        mode: info.mode & 0o7777,
        size: info.size
      }))
    ),
  read: (path, limit) => bounded(readBounded(path, limit)),
  names: (path, limit) => bounded(readdir(path).then(names => names.sort().slice(0, limit))),
  uid: () => process.getuid?.(),
  shell: () => {
    try {
      return userInfo().shell ?? undefined
    } catch {
      return undefined
    }
  },
  run: (shell, args, env, cwd) => runShell(shell, args, env, cwd)
}

const probes: ProbeCache = new Map()

async function chooseShell(io: EnvironmentIo) {
  const account = io.shell()
  if (!account || !posix.isAbsolute(account) || !SHELLS.has(posix.basename(account))) return undefined
  const listed = ((await io.read('/etc/shells', 8192)) ?? '').split(/\r?\n/).map(line => line.trim())
  const info = await io.stat(account)
  const mine = io.uid()
  const sound = info?.file && (info.uid === 0 || info.uid === mine) && (info.mode & 0o022) === 0
  return listed.includes(account) && sound ? account : undefined
}

// One read per application process, shared by every child. Only the variables named here are
// printed, so the rest of the shell's exports are never seen. The probe environment is built
// from scratch: the Desktop process's own variables do not reach the user's rc files.
async function loginShell(
  names: readonly string[],
  interactive: boolean,
  get: Reader,
  io: EnvironmentIo,
  cache: ProbeCache,
  signal: AbortSignal | undefined,
  notes: string[]
) {
  if (signal?.aborted) {
    notes.push('login-shell failed: aborted')
    return undefined
  }
  const shell = await chooseShell(io)
  if (signal?.aborted) {
    notes.push('login-shell failed: aborted')
    return undefined
  }
  if (!shell) {
    notes.push('login-shell skipped: no supported account shell')
    return undefined
  }
  const key = [shell, interactive, ...names].join('|')
  let pending = cache.get(key)
  if (!pending) {
    pending = (async (): Promise<Probe> => {
      const env: NodeJS.ProcessEnv = {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        SHELL: shell,
        TERM: 'dumb',
        AG_ENV_PROBE: '1',
        DISABLE_AUTO_UPDATE: 'true',
        ZSH_TMUX_AUTOSTARTED: 'true',
        ZSH_TMUX_AUTOSTART: 'false'
      }
      for (const name of ['HOME', 'USER', 'LOGNAME', 'LANG', 'TMPDIR', 'PATH']) {
        const value = get(name)
        if (value && text(value)) env[name] = value
      }
      const home = get('HOME')
      const args = [...(interactive ? ['-i'] : []), '-l', '-c', probeScript(names)]
      try {
        const outcome = await io.run(shell, args, env, home && absolute(home, 'darwin') ? home : '/')
        if ('error' in outcome) return { note: 'login-shell failed: ' + outcome.error }
        if (outcome.finished && !(await outcome.finished)) return { note: 'login-shell failed: error' }
        const values = parseProbe(outcome.stdout, names)
        if (!values) return { note: 'login-shell failed: unparsed' }
        return { values, note: 'login-shell read: ' + posix.basename(shell) }
      } catch {
        return { note: 'login-shell failed: error' }
      }
    })()
    cache.set(key, pending)
  }
  // A caller that stops waiting leaves the shared read running: it is bounded and other children
  // still want its answer.
  const result = await new Promise<Probe | undefined>(resolve => {
    const stop = () => resolve(undefined)
    if (signal?.aborted) return stop()
    signal?.addEventListener('abort', stop, { once: true })
    void (pending as Promise<Probe>).then(value => {
      signal?.removeEventListener('abort', stop)
      resolve(value)
    })
  })
  notes.push(result?.note ?? 'login-shell failed: aborted')
  return result?.values
}

function privateProfile(get: Reader, home: string, platform: NodeJS.Platform) {
  const env: NodeJS.ProcessEnv = {}
  for (const name of ['SystemRoot', 'WINDIR', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT']) {
    const value = get(name)
    if (value) env[name] = value
  }
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home
  })
  if (platform === 'darwin')
    Object.assign(env, { TMPDIR: home, CFFIXED_USER_HOME: home, LANG: 'en_US.UTF-8' })
  return env
}

function seal(env: NodeJS.ProcessEnv, overrides: Readonly<Record<string, string>> | undefined) {
  // Defence in depth. No list above contains such a name, so this only fires if one is added.
  for (const name of Object.keys(env)) if (forbidden(name)) delete env[name]
  return Object.assign(env, overrides)
}

export async function childEnvironment(request: EnvironmentRequest): Promise<EnvironmentResult> {
  const { profile } = request
  const platform = request.platform ?? process.platform
  const windows = platform === 'win32'
  const native = profile === 'native'
  const get = reader(request.source ?? process.env, platform)
  const io: EnvironmentIo = { ...systemIo, ...request.io }
  const notes: string[] = []
  const env: NodeJS.ProcessEnv = {}
  if (!native) {
    if (!request.home || !absolute(request.home, platform)) throw new Error('A private profile is required')
    Object.assign(env, privateProfile(get, request.home, platform))
  }
  const minimal = () =>
    windows ? win32.join(env.SystemRoot || 'C:\\Windows', 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin'
  if (profile === 'sdk-chat') {
    // A chat-only turn has no tools, so it gets the smallest search path there is.
    env.PATH = minimal()
    return { env: seal(env, request.overrides), notes }
  }
  const optIn = request.optIn ?? parseOptIn(get(OPT_IN_VARIABLE))
  const proxy = optIn.has('proxy')
  const interactive = optIn.has('login-shell-interactive')
  const roots = native ? [...INSTALL_ROOTS, ...USER_ROOTS] : INSTALL_ROOTS
  let probe: Record<string, string> | undefined
  if (interactive || optIn.has('login-shell')) {
    if (platform !== 'darwin') notes.push('login-shell skipped: macOS only')
    else {
      // The same names whatever the profile, so every child shares one read per process.
      const names = ['PATH', ...[...INSTALL_ROOTS, ...USER_ROOTS].map(([name]) => name)]
      if (proxy) names.push(...PROXY_URLS, ...PROXY_BYPASS, ...CERT_FILES, ...CERT_DIRS)
      probe = await loginShell(names, interactive, get, io, request.cache ?? probes, request.signal, notes)
    }
  }
  const lookup = (name: string) => probe?.[name] ?? get(name)
  const put = (name: string, kind: Kind) => {
    const value = lookup(name)
    if (value === undefined) return
    const clean = normalise(kind, value, platform)
    if (clean === undefined) notes.push('rejected ' + name)
    else env[name] = clean
  }
  if (native) for (const [name, kind] of BASE) put(name, kind)
  if (windows) {
    for (const name of WINDOWS_FACTS) put(name, 'text')
    if (native) for (const name of WINDOWS_IDENTITY) put(name, 'text')
  }
  if (native) {
    for (const [name, kind] of SHELL_FACTS) put(name, kind)
    // A Finder or Dock launch carries no locale. The SDK worker already pins the same default.
    if (platform === 'darwin' && !env.LANG) env.LANG = 'en_US.UTF-8'
  }
  for (const [name, kind] of roots) put(name, kind)

  const modules = lookup('PSModulePath')
  if (modules !== undefined) {
    const safe = modulePath(modules, platform)
    if (safe.value) env.PSModulePath = safe.value
    notes.push(`PSModulePath kept=${safe.kept} dropped=${safe.dropped}`)
  }

  if (proxy) {
    let routed = false
    for (const name of windows ? PROXY_URLS.filter(n => n === n.toUpperCase()) : PROXY_URLS) {
      const value = lookup(name)
      if (value === undefined) continue
      const checked = checkProxy(value)
      if ('value' in checked) {
        env[name] = checked.value
        routed = true
      } else notes.push(`rejected ${name}: ${checked.reason}`)
    }
    const bypass = bypassList(lookup('NO_PROXY') ?? lookup('no_proxy'), routed)
    if (bypass) for (const name of windows ? ['NO_PROXY'] : PROXY_BYPASS) env[name] = bypass
    for (const name of [...CERT_FILES, ...CERT_DIRS]) {
      const value = lookup(name)
      if (value === undefined) continue
      const info = absolute(value, platform) ? await io.stat(value) : undefined
      const wanted = CERT_DIRS.includes(name) ? info?.directory : info?.file && info.size <= 8 * 1024 * 1024
      if (wanted) env[name] = value
      else notes.push('rejected ' + name)
    }
  }

  const socket = native && optIn.has('ssh-agent') ? get(AGENT) : undefined
  if (socket !== undefined) {
    const info =
      !windows && absolute(socket, platform) && socket.length <= 256 ? await io.stat(socket) : undefined
    if (info?.socket && info.uid === io.uid()) env[AGENT] = socket
    else notes.push('rejected ' + AGENT)
  }

  const home = windows ? get('USERPROFILE') : get('HOME')
  const result = await commandPath({
    platform,
    io,
    inherited: get('PATH'),
    priority: probe?.PATH ? probe.PATH.split(':').map(unquote) : [],
    system: platform === 'darwin' ? await systemPaths(io) : [],
    fixed:
      platform === 'darwin'
        ? macDirectories(home && absolute(home, platform) ? home : undefined, native)
        : windows
          ? windowsDirectories(get, native)
          : []
  })
  env.PATH = result.value || minimal()
  notes.push(`PATH kept=${result.kept} added=${result.added} dropped=${result.dropped}`)
  return { env: seal(env, request.overrides), notes }
}
