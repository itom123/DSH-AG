'use strict'
const digestFile = require('./launcher-digest.cjs')
const { realpathSync, lstatSync } = require('node:fs')
const { win32: path } = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const { pathToFileURL } = require('node:url')
const pins = require('./terminal-pins.cjs')

const root = path.resolve(__dirname, '../..')
const node = path.join(root, 'node_modules/node-win-x64/bin/node.exe')
const script = path.join(root, 'runtime/host.mjs')
const recorder = path.join(__dirname, 'terminal-recorder.mjs')
const guard = pathToFileURL(path.join(__dirname, 'terminal-guard.mjs')).href
const labels = ['0-setup', '1-terminal', '2-restart', '3-default-blocked']
function plain(file) {
  if (
    !/^[a-z]:\\[^\\]/i.test(file) ||
    file !== path.normalize(file) ||
    realpathSync.native(file).toLowerCase() !== file.toLowerCase()
  )
    throw Error('Unexpected terminal fixture path')
}
function verify(work, cwd) {
  if (cwd) plain(cwd)
  for (const [name, digest] of Object.entries(pins)) {
    const file = path.resolve(__dirname, name)
    plain(file)
    if (digestFile(file) !== digest) throw Error('Unreviewed terminal fixture bytes for ' + name)
  }
  for (const file of [work, path.join(work, 'home'), path.join(work, 'home', 'Lab workspace')]) plain(file)
  if (lstatSync(path.join(work, 'guard'), { throwIfNoEntry: false }))
    throw Error('Expected absent default program directory')
}
function fixture(work, system) {
  if (!/^ag-terminal-[\w-]+$/.test(path.basename(work)) || !/^[a-z]:\\Windows$/i.test(system))
    throw Error('Unexpected terminal fixture')
  const home = path.join(work, 'home')
  const folder = path.join(home, 'Lab workspace')
  const recorderLog = path.join(work, 'recorder.jsonl')
  const spawnLog = path.join(work, 'host-spawns.jsonl')
  const blockedLog = path.join(work, 'blocked.log')
  const guardShell = path.join(work, 'guard', 'no-default-shell.exe')
  const profile = { path: node, name: 'ag-lab-recorder', args: [recorder, '--log=' + recorderLog] }
  const env = {
    HOME: home,
    USERPROFILE: home,
    TEMP: home,
    TMP: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    SystemRoot: system,
    WINDIR: system,
    SYSTEMDRIVE: system.slice(0, 2),
    PATHEXT: '.EXE',
    PATH: [path.join(system, 'System32'), system, path.join(system, 'System32/Wbem')].join(';'),
    COMSPEC: guardShell,
    HOMEDRIVE: home.slice(0, 2),
    HOMEPATH: home.slice(2),
    USERNAME: 'AGLAB-USER',
    USERDOMAIN: 'AGLAB',
    LOGONSERVER: '\\\\AGLAB',
    COMPUTERNAME: 'AGLAB'
  }
  return { work, home, folder, profile, env, guardShell, recorderLog, spawnLog, blockedLog }
}

// Validate the whole command supplied by native.ts. Rebuild the launch from
// known values. Never forward a mutable options object or the ambient PATH.
function hostLaunch(config, command, args, options, check = verify) {
  const { work, system, label, launch } = config.terminalHost
  const f = fixture(work, system)
  const cwd = options?.cwd
  if (
    !labels.includes(label) ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(launch) ||
    config.home !== f.home ||
    config.data !== path.join(f.home, 'profile') ||
    config.folder !== f.folder ||
    command !== node ||
    !isDeepStrictEqual(args, ['--expose-internals', script]) ||
    !cwd ||
    path.dirname(cwd) !== path.join(config.data, 'harness') ||
    !/^[\w-]+$/.test(path.basename(cwd)) ||
    Object.keys(options).sort().join() !== 'cwd,env,stdio,windowsHide' ||
    options.windowsHide !== true ||
    !isDeepStrictEqual(options.stdio, ['ignore', 'ignore', 'ignore', 'ipc'])
  )
    throw Error('Unexpected terminal Host invocation')
  const overrides = {
    DSH_HOME: cwd,
    DSH_AGENTS_HOME: path.join(cwd, 'agents'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1'
  }
  const env = { ...f.env, ...overrides }
  const safePath = new Set(
    [
      ...env.PATH.split(';'),
      path.join(system, 'System32/WindowsPowerShell/v1.0'),
      path.join(system, 'System32/OpenSSH')
    ].map(dir => dir.toLowerCase())
  )
  // Windows can restore LOGONSERVER; native.ts deliberately omits it.
  const { LOGONSERVER, ...native } = env
  if (
    !options.env?.PATH ||
    options.env.PATH.split(';').some(dir => !safePath.has(dir.toLowerCase())) ||
    !isDeepStrictEqual(options.env, { ...native, PATH: options.env.PATH })
  )
    throw Error('Unexpected terminal Host environment')
  check(work, cwd)
  const code =
    'import { installTerminalGuard } from ' +
    JSON.stringify(guard) +
    ';installTerminalGuard(' +
    JSON.stringify({ work, system, label, launch }) +
    ')'
  return {
    args: ['--import', 'data:text/javascript,' + encodeURIComponent(code), ...args],
    options: { cwd, env, windowsHide: true, shell: false, detached: false, stdio: [...options.stdio] }
  }
}

module.exports = { fixture, verify, hostLaunch, node, script, recorder }
