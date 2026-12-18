// HOLD. Synthetic profiles only, with both forms of login-shell probing
// disabled regardless of inherited opt-ins or local shell configuration.
import { labEnvironment, waitChild } from './owned-process.mjs'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { childEnvironment, forbidden } from '../../src/main/host-environment.ts'

const synthetic = process.argv.includes('--synthetic')
const decoys = {
  OPENAI_API_KEY: 'decoy-openai',
  ANTHROPIC_AUTH_TOKEN: 'decoy-anthropic',
  GITHUB_TOKEN: 'decoy-github',
  NODE_OPTIONS: '--require ./decoy.js',
  DYLD_INSERT_LIBRARIES: '/decoy.dylib',
  DSH_HOME: join(tmpdir(), 'decoy-dsh'),
  DSH_TELEMETRY_MODE: 'ENABLED',
  // Carries credentials, so it is refused even with the proxy opt-in.
  HTTPS_PROXY: 'http://user:decoy@127.0.0.1:9'
}
const windows = process.platform === 'win32'
const fold = name => (windows ? name.toUpperCase() : name)
// Windows restores these for every child it starts, whatever environment it was given.
const restored = [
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
// macOS adds this inside every child that loads CoreFoundation, as Node does, whatever environment
// it was given. It is allowed only where a child given an empty environment shows it too.
const darwinAdded = ['__CF_USER_TEXT_ENCODING']
// A proxy address may be passed with the proxy opt-in, never with a user name or password in it.
function credentials(value) {
  try {
    const url = new URL(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value) ? value : 'http://' + value)
    return !!(url.username || url.password)
  } catch {
    return value.includes('@')
  }
}

async function received(env) {
  const child = spawn(process.execPath, ['-p', 'JSON.stringify(Object.keys(process.env))'], {
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  const done = waitChild(child, 15000)
  let out = ''
  child.stdout.on('data', chunk => (out += chunk))
  await done
  return JSON.parse(out)
}

const home = await mkdtemp(join(tmpdir(), 'ag-env-probe-'))
const source = { ...labEnvironment(home), ...(synthetic ? decoys : {}) }
const failures = []
let confirmed = false
const added =
  process.platform === 'darwin' ? (await received({})).filter(name => darwinAdded.includes(name)) : []
try {
  for (const profile of ['native', 'sdk-tools', 'sdk-chat']) {
    // The native Host gets its own DSH_* values from AG. The SDK worker gets none.
    const forced =
      profile === 'native' ? { DSH_HOME: join(home, 'account'), DSH_TELEMETRY_MODE: 'DISABLED' } : {}
    const { env, notes } = await childEnvironment({
      profile,
      home,
      source,
      overrides: forced,
      optIn: new Set(),
      io: {
        shell: () => undefined,
        run: () => {
          throw Error('Shell disabled in lab')
        }
      }
    })
    const names = Object.keys(env)
    for (const name of names) {
      if (forbidden(name) && !(name in forced)) failures.push(`${profile}: ${name} must not be passed`)
      if (/^(?:https?|all)_proxy$/i.test(name) && credentials(env[name]))
        failures.push(`${profile}: ${name} was passed with credentials`)
    }
    // This disposable source never includes account opt-ins, even without decoys.
    for (const name of synthetic ? Object.keys(decoys) : []) {
      if (env[name] !== undefined && env[name] !== forced[name])
        failures.push(`${profile}: decoy ${name} leaked`)
    }
    const built = new Set(names.map(fold))
    for (const name of await received(env)) {
      if (!built.has(fold(name)) && !(windows && restored.includes(fold(name))) && !added.includes(name)) {
        failures.push(`${profile}: a child process was given ${name}`)
      }
    }
    console.log(`\n${profile}: ${names.length} variables`)
    console.log('  ' + [...names].sort().join(' '))
    console.log('  notes: ' + (notes.join('; ') || '(none)'))
  }
  confirmed = true
} finally {
  if (confirmed) await rm(home, { recursive: true, force: true })
}
if (failures.length) {
  console.error('\nFAILED\n' + failures.join('\n'))
  process.exitCode = 1
} else
  console.log(
    '\nOK: no secret, injection or DSH variable was passed' + (synthetic ? ' (decoys included)' : '')
  )
