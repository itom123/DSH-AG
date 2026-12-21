// Offline Host probe for closing, quitting and reopening (DSH parity F1).
// Boots runtime/host.mjs twice in a disposable home against a dead model
// route and asks what quitting would interrupt. The second start has an
// active Schedule task whose Session was never loaded, and an interrupted
// Session marker with the optional session-auto-resume bundle switched on and
// a saved config asking to resume unattended with the person's own limits.
// The restart must keep those limits and list that Session for a decision
// instead of resuming it.
// No browser, account, credential, network or model request is involved.
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '../..')
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'ag-quit-probe-'))
const home = join(work, 'home')
const folder = join(work, 'Documents E')
const storages = join(home, 'storages')
const secret = randomBytes(32).toString('base64url')
const proof = randomBytes(32).toString('base64url')
await mkdir(folder, { recursive: true })

const hosts = hostScope()
async function boot() {
  const env = {
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(work, 'agents'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    HOME: work,
    USERPROFILE: work,
    TEMP: work,
    TMP: work,
    LOCALAPPDATA: work,
    APPDATA: work
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
    if (process.env[key]) env[key] = process.env[key]
  const owner = hosts.spawn(
    () =>
      spawn(process.execPath, ['--expose-internals', join(root, 'runtime/host.mjs')], {
        cwd: work,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env
      }),
    90000
  )
  const { child } = owner
  let text = ''
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', value => {
      text = (text + value).slice(-16000)
    })
  const answers = []
  owner.listen(message => {
    if (message?.type === 'quit-inspection') answers.push(message)
  })
  await owner.start({
    type: 'init',
    secret,
    proof,
    workspace: folder,
    route: 'http://127.0.0.1:6',
    primary: 'ag-1',
    model: 'ag-gpt',
    providers: [{ provider: 'ag-1', name: 'Probe', models: [{ id: 'ag-gpt' }] }]
  })
  return {
    async ask(requestId, quiet = false) {
      const before = answers.length
      owner.send({ type: 'quit-inspection', requestId })
      for (let i = 0; i < (quiet ? 8 : 100) && answers.length === before; i++) await wait(50)
      return answers.slice(before)
    },
    async stop() {
      const { code } = await owner.stop()
      return { code, log: redact(text) }
    }
  }
}
const redact = value =>
  value.replaceAll(secret, '[private]').replaceAll(proof, '[private]').replaceAll(work, '[temp]')
const unit = (name, version, global, tables) =>
  JSON.stringify({ unit: { name, version }, global, tables }, null, 2) + '\n'
const read = async name => JSON.parse(await readFile(join(storages, name + '.json'), 'utf8'))
const report = {}

try {
  // 1. A fresh Host has nothing to interrupt, ignores malformed requests and
  // keeps running after it answers.
  let host = await boot()
  assert.deepEqual(await host.ask(1), [
    { type: 'quit-inspection', requestId: 1, activeTasks: false, scheduledTasks: false, terminals: false }
  ])
  assert.deepEqual(await host.ask(0, true), [])
  assert.equal((await host.ask(2)).length, 1)
  let stopped = await host.stop()
  assert.equal(stopped.code, 0)
  report.idle = 'nothing to interrupt'

  // 2. An active task whose Session never loads, and an interrupted Session
  // the optional resume bundle would otherwise continue at this start.
  const manifest = join(home, 'profiles', 'desktop', 'package.json')
  const profile = JSON.parse(await readFile(manifest, 'utf8'))
  assert.ok(Array.isArray(profile.dsh?.profile?.bundles))
  profile.dsh.profile.bundles.push('@deepseek-ai/dsh-session-auto-resume')
  await writeFile(manifest, JSON.stringify(profile, null, 2) + '\n')
  // The person's saved limits, and a saved policy asking to resume unattended.
  await writeFile(
    join(home, 'profiles', 'desktop', 'cordis.patch.yml'),
    JSON.stringify([
      {
        id: 'session-auto-resume',
        config: { policy: 'resume', unsettledPolicy: 'resume', concurrency: 3, selectionLimit: 1 }
      }
    ])
  )
  await mkdir(storages, { recursive: true })
  const task = {
    record: {
      id: 'quit-probe',
      kind: 'at',
      title: 'Quit probe',
      prompt: 'Probe only.',
      scheduledAt: '2099-01-01T01:00:00.000Z'
    },
    status: 'active'
  }
  await writeFile(
    join(storages, 'schedule.json'),
    unit('schedule', 2, null, { tasks: { 'quit-probe': task } })
  )
  const interrupted = 'session-quit-probe-interrupted'
  await writeFile(
    join(storages, 'session_auto_resume.json'),
    unit('session_auto_resume', 1, { settled: true }, { running: { [interrupted]: { title: 'Probe' } } })
  )
  host = await boot()
  assert.deepEqual(await host.ask(3), [
    { type: 'quit-inspection', requestId: 3, activeTasks: false, scheduledTasks: true, terminals: false }
  ])
  report.schedule = 'an unloaded Session’s active task counts'
  // The overlay this Host composed: the person's limits kept, both policies ask.
  const overlays = (await readdir(join(home, 'ag-runtime'))).filter(name => name.endsWith('.yml'))
  assert.equal(overlays.length, 1)
  const rows = JSON.parse(await readFile(join(home, 'ag-runtime', overlays[0]), 'utf8'))
  assert.deepEqual(
    rows.filter(row => row.id === 'session-auto-resume'),
    [
      {
        id: 'session-auto-resume',
        config: { concurrency: 3, selectionLimit: 1, policy: 'ask', unsettledPolicy: 'ask' }
      }
    ]
  )
  report.limits = 'saved concurrency and selection limit kept; saved resume policy replaced by ask'
  let marker
  for (let i = 0; i < 100 && !marker?.awaitingDecision; i++) {
    marker = (await read('session_auto_resume').catch(() => undefined))?.tables?.running?.[interrupted]
    if (marker === undefined && i > 20) break
    await wait(100)
  }
  stopped = await host.stop()
  assert.equal(stopped.code, 0)
  // Policy ask keeps the marker for the recovery card. Policy resume would
  // have tried the Session and forgotten it, or continued it with a paid Turn.
  assert.deepEqual(marker, { title: 'Probe', awaitingDecision: true }, stopped.log)
  const after = await read('session_auto_resume')
  assert.deepEqual(after.tables.running[interrupted], { title: 'Probe', awaitingDecision: true })
  const saved = (await read('schedule')).tables.tasks['quit-probe']
  assert.equal(saved.status, 'active')
  assert.equal(saved.lastDelivery, undefined)
  report.resume = 'interrupted Session awaits a decision; nothing resumed or delivered'
  console.log(JSON.stringify(report))
} finally {
  await hosts.finish()
  const path = await realpath(work)
  if (dirname(path) === temp && /^ag-quit-probe-[A-Za-z0-9]+$/.test(basename(path)))
    await rm(path, { recursive: true, force: true, maxRetries: 5 })
}
