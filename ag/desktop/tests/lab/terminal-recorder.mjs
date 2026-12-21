// Synthetic byte echo only. Direct pipes, never a shell or native console.
import { appendFileSync, readFileSync } from 'node:fs'
import { identifier } from './terminal-owner.mjs'
import { runRecorder } from './terminal-pipe.mjs'

const log = process.argv[2]?.startsWith('--log=') && process.argv[2].slice(6)
const id = process.env.LAB_TERMINAL_INSTANCE
const launch = process.env.LAB_TERMINAL_LAUNCH
if (!log || process.argv.length !== 3 || !identifier(id) || !identifier(launch)) process.exit(64)
const release = () => {
  try {
    return readFileSync(log + '.' + id + '.stop', 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
const write = record =>
  appendFileSync(
    log,
    JSON.stringify({
      at: Date.now(),
      id,
      launch,
      pid: process.pid,
      ...record
    }) + '\n'
  )
// Values only for the variables the probe compares with its synthetic launch
// environment; every other variable is reported by name alone.
const shown = [
  'PATH',
  'PATHEXT',
  'COMSPEC',
  'TEMP',
  'TMP',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'SYSTEMROOT',
  'WINDIR',
  'TERM',
  'PSMODULEPATH'
]
const env = {}
for (const [name, value] of Object.entries(process.env))
  if (shown.includes(name.toUpperCase())) env[name.toUpperCase()] = value
// Account and machine names: only whether each is the lab's synthetic value.
const identity = {}
for (const name of ['USERNAME', 'USERDOMAIN', 'LOGONSERVER', 'COMPUTERNAME']) {
  const value = Object.entries(process.env).find(([key]) => key.toUpperCase() === name)?.[1]
  identity[name] = value === undefined ? 'absent' : /^(\\\\)?AGLAB/i.test(value) ? 'synthetic' : 'other'
}
const start = {
  type: 'start',
  transport: 'pipe',
  ppid: process.ppid,
  execPath: process.execPath,
  argv: process.argv,
  execArgv: process.execArgv,
  cwd: process.cwd(),
  tty: { stdin: !!process.stdin.isTTY, stdout: !!process.stdout.isTTY },
  size: { columns: process.stdout.columns ?? null, rows: process.stdout.rows ?? null },
  envNames: Object.keys(process.env).sort(),
  env,
  identity,
  session: typeof process.env.DSH_SESSION_ID === 'string' && process.env.DSH_SESSION_ID.length > 0
}

const end = runRecorder({
  start,
  input: process.stdin,
  output: process.stdout,
  write,
  release,
  clock: { now: () => performance.now(), setInterval, clearInterval, setTimeout, clearTimeout },
  finish: code => process.exit(code)
})
for (const signal of ['SIGHUP', 'SIGTERM', 'SIGBREAK', 'SIGINT']) process.on(signal, () => end(signal))
