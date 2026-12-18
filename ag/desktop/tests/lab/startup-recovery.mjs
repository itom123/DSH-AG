// Startup recovery probe (parity audit F4, probe P4). Boots the Desktop Host
// with temporary account homes that DSH 0.3.0-rc.1 cannot start: a local
// bundle that replaces a required row, an unreadable profile patch, and a
// plugin that ends the process on import. An optional row that only fails to
// import is a DSH warning and does not stop startup. Offline: a dead model
// route and a dead proxy. Expects bounded failure reports, a one-launch safe
// start that changes no profile file, and a reset that keeps a backup.
// Usage: node tests/lab/startup-recovery.mjs [runtime directory]
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const runtime = resolve(process.argv[2] ?? join(root, 'runtime'))
const defaults = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const bundle = '@example/ag-broken-bundle'
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-recovery-'))
const folder = join(work, 'Workspace')
// Neither this value nor a local path may reach the shell.
const marker = 'ag-private-' + randomBytes(8).toString('hex')
const deadProxy = 'http://127.0.0.1:9'
const results = []
let last = ''

async function account(name, { row, patch }) {
  const home = join(work, name)
  const profile = join(home, 'profiles', 'desktop')
  const pkg = join(profile, 'node_modules', ...bundle.split('/'))
  await mkdir(pkg, { recursive: true })
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: bundle,
      version: '1.0.0',
      type: 'module',
      exports: { '.': './index.mjs', './package.json': './package.json' },
      dsh: { bundle: { patch: './cordis.patch.yml' } }
    })
  )
  await writeFile(join(pkg, 'cordis.patch.yml'), `- insert:\n    - id: ${row}\n      name: '${bundle}'\n`)
  await writeFile(
    join(pkg, 'index.mjs'),
    row === 'ag-exit-row'
      ? 'process.exit(7)\n'
      : `throw Error(${JSON.stringify(marker)} + ' ' + process.env.DSH_HOME)\n`
  )
  const manifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [bundle]: '1.0.0' },
    dsh: { profile: { bundles: [...defaults, bundle] } }
  }
  await writeFile(join(profile, 'package.json'), JSON.stringify(manifest, undefined, 2) + '\n')
  await writeFile(join(profile, 'cordis.patch.yml'), patch)
  await writeFile(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\n')
  const files = async () => {
    const names = (await readdir(profile)).filter(file =>
      /^(?:package\.json|cordis\.patch\.yml.*)$/.test(file)
    )
    return Object.fromEntries(
      await Promise.all(names.sort().map(async file => [file, await readFile(join(profile, file), 'utf8')]))
    )
  }
  return { home, pkg, manifest, patch, files, original: await files() }
}

const hosts = hostScope()
async function boot(home, recovery, expected) {
  const env = {
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(home, 'agents'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    HOME: work,
    USERPROFILE: work,
    TEMP: work,
    TMP: work,
    LOCALAPPDATA: work,
    APPDATA: work,
    HTTP_PROXY: deadProxy,
    HTTPS_PROXY: deadProxy,
    http_proxy: deadProxy,
    https_proxy: deadProxy,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost'
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
    if (process.env[key]) env[key] = process.env[key]
  const secret = randomBytes(32).toString('base64url')
  const owner = hosts.spawn(
    () =>
      spawn(process.execPath, ['--expose-internals', join(runtime, 'host.mjs')], {
        cwd: home,
        env,
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe', 'ipc']
      }),
    120000
  )
  const { child } = owner
  let stderr = ''
  child.stderr.on('data', value => {
    stderr = (stderr + value).slice(-16000)
  })
  const init = {
    type: 'init',
    language: 'en',
    secret,
    proof: randomBytes(32).toString('base64url'),
    route: 'http://127.0.0.1:6',
    primary: 'ag-1',
    model: 'ag-model',
    workspace: folder,
    providers: [{ provider: 'ag-1', name: 'Probe', models: [{ id: 'ag-model', images: false }] }],
    ...(recovery ? { recovery } : {})
  }
  try {
    const message = await owner.start(init, expected)
    const status =
      message?.type === 'ready'
        ? (await fetch(message.url, { headers: { Cookie: 'dsh-desktop-session=' + secret } })).status
        : undefined
    last = stderr
    return { message, status }
  } finally {
    await owner.stop()
  }
}

// `expected` is a Host message type, or `exit` for a Host that ended without one.
async function step(name, home, recovery, expected) {
  const outcome = await boot(home, recovery, expected)
  const message = outcome.message
  results.push({ name, message, status: outcome.status })
  const text = JSON.stringify(message ?? null)
  for (const value of [marker, home, work, basename(work), temp])
    assert.ok(!text.includes(value), name + ' leaked private data')
  const fields = message?.code ? ['code', 'reason', 'safe', 'type'] : ['reason', 'safe', 'type']
  if (message?.type === 'failed') assert.deepEqual(Object.keys(message).sort(), fields)
  assert.equal(message?.type ?? 'exit', expected, name)
  if (expected === 'ready') assert.equal(outcome.status, 200, name)
  return message
}

async function reset(name, profile) {
  const message = await step(name + ': reset', profile.home, 'reset', 'ready')
  assert.equal(message.safe, undefined)
  const after = await profile.files()
  const backups = Object.keys(after).filter(file => /^cordis\.patch\.yml\.bak-\d+(?:-\d+)?$/.test(file))
  assert.equal(backups.length, 1, name)
  assert.equal(after[backups[0]], profile.patch, name)
  const kept = JSON.parse(after['package.json'])
  assert.deepEqual(kept.dsh.profile.bundles, defaults, name)
  assert.deepEqual(kept.dependencies, profile.manifest.dependencies, name)
  assert.ok(existsSync(join(profile.pkg, 'index.mjs')), name + ': the reset removed the installed package')
}

try {
  await mkdir(folder, { recursive: true })
  const saved = '# Saved workbench settings ' + marker + '\n[]\n'

  // A third-party bundle replaces a required row with a module that throws.
  const required = await account('required', { row: 'agent-loop', patch: saved })
  const failed = await step('required row', required.home, undefined, 'failed')
  assert.deepEqual([failed.reason, failed.safe], ['plugins', false])
  const safe = await step('required row: safe start', required.home, 'safe', 'ready')
  assert.equal(safe.safe, true)
  assert.deepEqual(await required.files(), required.original, 'A safe start changed the profile')
  await step('required row: normal start again', required.home, undefined, 'failed')
  assert.deepEqual(await required.files(), required.original)
  await reset('required row', required)
  await step('required row: normal start after reset', required.home, undefined, 'ready')

  // The profile patch layer cannot be read.
  const unreadable = await account('unreadable', { row: 'ag-optional-row', patch: '- id: [unclosed\n' })
  const profileFailure = await step('unreadable patch', unreadable.home, undefined, 'failed')
  assert.deepEqual([profileFailure.reason, profileFailure.safe], ['profile', false])
  await step('unreadable patch: safe start', unreadable.home, 'safe', 'ready')
  assert.deepEqual(await unreadable.files(), unreadable.original)
  await reset('unreadable patch', unreadable)

  // A plugin ends the Host on import. The shell reports an unexpected exit.
  const exiting = await account('exiting', { row: 'ag-exit-row', patch: saved })
  await step('process exit', exiting.home, undefined, 'exit')
  await step('process exit: safe start', exiting.home, 'safe', 'ready')
  assert.deepEqual(await exiting.files(), exiting.original)
  console.log(JSON.stringify({ passed: true, results }))
} catch (error) {
  // The Host's own stderr belongs to these synthetic homes. Redact and bound it.
  const redact = text =>
    String(text)
      .replaceAll(marker, '[marker]')
      .replaceAll(work, '[temp]')
      .replace(/[\w-]{42,}/g, '[id]')
  console.log(JSON.stringify({ passed: false, results }))
  console.error(redact(error?.message ?? error).slice(0, 300))
  console.error(redact(last).slice(-3000))
  process.exitCode = 1
} finally {
  await hosts.finish()
  const path = await realpath(work)
  if (dirname(path) !== temp || !/^agh-recovery-[A-Za-z0-9]+$/.test(basename(path)))
    throw Error('Invalid probe path')
  await rm(path, { recursive: true, force: true, maxRetries: 5 })
}
