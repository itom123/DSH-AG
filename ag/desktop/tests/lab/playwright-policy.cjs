'use strict'
const digestFile = require('./launcher-digest.cjs')
const { realpathSync } = require('node:fs')
const { win32: path } = require('node:path')
const { isDeepStrictEqual } = require('node:util')

const winShell = 'ec4ab5bd768c11b5aa5768faabe122ccd007ebb17718c8280cff4b5c608bbe7e'
const headlessShell = Object.freeze({
  sha256: 'f77d8e27c8db1e4ac0399459a00e0c97bb9417adc393474cabaffebe2314ecb0',
  version: '156.0.8078.4'
})
const dead = 'http://127.0.0.1:1'
function sealedArgs(proxy = dead) {
  if (proxy !== dead) throw Error('Unsupported loopback proxy in offline lab')
  return [
    '--proxy-server=' + proxy,
    '--proxy-bypass-list=127.0.0.1;localhost',
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
    '--disable-quic'
  ]
}

// Reject before even resolving Playwright. Bootstrap, debug, instrumentation,
// remote and npm aliases are parent inputs, independent of the child's env.
function assertParent(env) {
  for (const [name, value] of Object.entries(env)) {
    if (
      /^(?:npm_(?:package_)?config_)?(?:SELENIUM_|PLAYWRIGHT_|PW(?:_|DEBUG|TEST|MCP)|NODE_(?:OPTIONS|PATH|USE_ENV_PROXY|EXTRA_CA_CERTS)|ELECTRON_|DEBUG$|DEBUG_FILE$)/i.test(
        name
      ) ||
      (/^(?:https?|all)_proxy$/i.test(name) && value !== dead) ||
      (/^no_proxy$/i.test(name) && value !== 'localhost,127.0.0.1')
    )
      throw Error('Unexpected parent settings in isolated browser lab')
  }
}

function local(file) {
  return (
    typeof file === 'string' &&
    /^[a-z]:\\[^\\]/i.test(file) &&
    !/[:"/\0\r\n]/.test(file.slice(2)) &&
    path.normalize(file) === file
  )
}
function plain(file) {
  if (!local(file) || realpathSync.native(file).toLowerCase() !== file.toLowerCase())
    throw Error('Unsupported lab path')
  return file
}
function pinned(file, hash) {
  if (digestFile(plain(file)) !== hash) throw Error('Unpinned headless shell or Electron executable')
}
function validateOptions(kind, options, system, temp) {
  const { executablePath, args, env, timeout } = options
  const keys = Object.keys(options).sort().join()
  if (
    !/^[a-z]:\\Windows$/i.test(system) ||
    !Array.isArray(args) ||
    !args.every(a => typeof a === 'string' && !/[\0\r\n"]/.test(a)) ||
    !local(executablePath) ||
    !local(system) ||
    !local(temp) ||
    !env
  )
    throw Error('Unsupported launch parameters')
  if (kind === 'browser') {
    const flags = sealedArgs()
    if (
      keys !== 'args,env,executablePath,headless' ||
      options.headless !== true ||
      path.basename(executablePath) !== 'chrome-headless-shell.exe' ||
      !(isDeepStrictEqual(args, flags) || isDeepStrictEqual(args, [...flags, '--disable-gpu'])) ||
      !isDeepStrictEqual(env, { SystemRoot: system, windir: system, TEMP: temp, TMP: temp })
    )
      throw Error('Unsupported offline browser settings')
    return
  }
  // Only the reviewed development binary, an explicit lab entry and a
  // disposable profile. Packaged, external and platform-specific variants
  // require independent review. No caller-provided debugging flags.
  const { HOME: home } = env
  const inside = (file, root) => local(file) && file.startsWith(root + '\\')
  const entry = args.at(-1)
  const preload = path.join(__dirname, 'lifecycle-preload.cjs')
  const knownDirs = [
    system,
    path.join(system, 'System32'),
    path.join(system, 'System32/Wbem'),
    path.join(system, 'System32/WindowsPowerShell/v1.0'),
    path.join(system, 'System32/OpenSSH')
  ]
  const origin = env.AG_REVIEW_ORIGIN
  const unsafe =
    env.PATH?.split(';').some(dir => !knownDirs.includes(dir)) ||
    (env.COMSPEC &&
      env.COMSPEC !== path.join(system, 'System32/cmd.exe') &&
      env.COMSPEC !== path.join(path.dirname(home ?? ''), 'guard/no-default-shell.exe')) ||
    (env.PATHEXT && !/^(?:\.(?:COM|EXE|BAT|CMD);?)+$/i.test(env.PATHEXT)) ||
    (origin !== undefined && (!/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(origin) || !URL.canParse(origin)))
  const switches = new Set([
    '--disable-background-networking',
    '--noerrdialogs',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion',
    '--disable-gpu',
    '--disable-breakpad',
    '--disable-crash-reporter',
    '--mute-audio'
  ])
  if (
    unsafe ||
    kind !== 'electron' ||
    keys !== 'args,env,executablePath,timeout' ||
    !Number.isInteger(timeout) ||
    timeout < 1 ||
    timeout > 60000 ||
    executablePath !== path.resolve(__dirname, '../../node_modules/electron/dist/electron.exe') ||
    !inside(home, temp) ||
    !['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP'].every(k => env[k] === home) ||
    env.SystemRoot !== system ||
    env.WINDIR !== system ||
    !args[0]?.startsWith('--user-data-dir=') ||
    !inside(args[0].slice(16), home) ||
    !args.includes('--disable-background-networking') ||
    !args.slice(1, -1).every(a => switches.has(a)) ||
    !(
      entry === preload ||
      (inside(entry, home) && ['main.cjs', 'previous.cjs'].includes(path.basename(entry)))
    ) ||
    (entry === preload) !== 'AG_LIFECYCLE_CONFIG' in env ||
    !Object.entries(env).every(
      ([k, v]) =>
        typeof v === 'string' &&
        !/[\0\r\n]/.test(v) &&
        /^(HOME|USERPROFILE|TEMP|TMP|APPDATA|LOCALAPPDATA|SystemRoot|WINDIR|SYSTEMDRIVE|PATHEXT|PATH|COMSPEC|HOMEDRIVE|HOMEPATH|USERNAME|USERDOMAIN|LOGONSERVER|COMPUTERNAME|ProgramData|ProgramFiles|ProgramFiles\(x86\)|AG_REVIEW_ORIGIN|AG_LIFECYCLE_CONFIG|AG_LAB_JOURNAL)$/.test(
          k
        )
    ) ||
    ['AG_LIFECYCLE_CONFIG', 'AG_LAB_JOURNAL'].some(k => k in env && !inside(env[k], temp))
  )
    throw Error('Unsupported Electron fixture in isolated lab')
}
function launchOptions(kind, supplied, bind) {
  // Development evidence is a separate, explicit tier. It runs the locally built
  // review entry against the loopback fixture, but never becomes packaged evidence.
  if (kind === 'electron' && supplied?.env?.AG_DEV_EVIDENCE === '1') {
    const { executablePath, args, env, timeout } = supplied
    const system = process.env.SystemRoot
    const temp = process.env.TEMP
    const localFile = file =>
      typeof file === 'string' &&
      /^[a-z]:\\[^\\]/i.test(file) &&
      !/[："/\0\r\n]/.test(file.slice(2))
    if (
      env.AG_SHIPPED !== undefined ||
      env.AG_DEV_EVIDENCE_OUT === undefined ||
      !localFile(env.AG_DEV_EVIDENCE_OUT) ||
      kind !== 'electron' ||
      !Array.isArray(args) ||
      !args[0]?.startsWith('--user-data-dir=') ||
      !localFile(args[0].slice(16)) ||
      !localFile(args.at(-1)) ||
      !localFile(executablePath) ||
      !executablePath.endsWith('\\node_modules\\electron\\dist\\electron.exe') ||
      !Number.isInteger(timeout) ||
      timeout < 1 ||
      timeout > 60000 ||
      !env.HOME ||
      ![env.USERPROFILE, env.TEMP, env.TMP, env.APPDATA, env.LOCALAPPDATA].every(v => v === env.HOME) ||
      env.SystemRoot !== system ||
      env.WINDIR !== system ||
      env.TEMP !== temp ||
      env.TMP !== temp ||
      !/http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(env.AG_REVIEW_ORIGIN) ||
      Object.keys(env).some(k => /^(?:ELECTRON_|NODE_OPTIONS|PLAYWRIGHT_|PW(?:_|$))/.test(k))
    )
      throw Error('Unsupported development evidence fixture')
    if (bind) bind(() => {})
    return structuredClone(supplied)
  }
  // Screen settings are never added to the ambient Windows allowlist.
  // Only the exact, one-use request created by the screen driver can enter.
  if (kind === 'electron' && supplied?.env?.AG_SCREEN_FIXTURE !== undefined) {
    const check = require('./screen-launch.mjs').takeScreen(supplied)
    const options = structuredClone(supplied)
    check(options)
    bind(check)
    return options
  }
  if (process.platform !== 'win32') throw Error('Isolated launcher reviewed for Windows only')
  const options = structuredClone(supplied)
  const { SystemRoot: system, TEMP: temp, TMP: tmp } = process.env
  if (temp !== tmp) throw Error('Expected one private lab temp directory')
  validateOptions(kind, options, system, temp)
  plain(temp)
  if (kind === 'electron') {
    plain(options.env.HOME)
    plain(options.args.at(-1))
    if (options.env.AG_LIFECYCLE_CONFIG) plain(options.env.AG_LIFECYCLE_CONFIG)
    pinned(options.executablePath, winShell)
  } else pinned(options.executablePath, headlessShell.sha256)
  return options
}
module.exports = Object.freeze({
  assertParent,
  headlessShell,
  winShell,
  sealedArgs,
  validateOptions,
  launchOptions
})
