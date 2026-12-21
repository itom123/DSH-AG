// No live probe imports. No child processes, windows, input devices or sockets.
// HOLD for a separate protected rerun. No test subprocess or globs.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ownershipChecks } from './owned-process-checks.mjs'
import { guardRecorder, openRecorder, recorderState } from './terminal-owner.mjs'
import launcher from './playwright-launcher.cjs'

ownershipChecks(test)

class FakeChild extends EventEmitter {
  pid = 700
  image = 'node.exe'
  exitCode = null
  signalCode = null
  killed = false
  requests = []
  kill(signal = 'SIGTERM') {
    this.requests.push(signal)
    this.killed = true
    return true
  }
  end(code = 0, signal = null) {
    this.exitCode = code
    this.signalCode = signal
    this.emit('exit', code, signal)
  }
  close() {
    this.emit('close', this.exitCode, this.signalCode)
  }
}

const launch = randomUUID()
const fixture = { launch, cwd: 'private', env: { HOME: 'private' }, verify() {} }
const terminalOptions = {
  name: 'xterm-256color',
  useConptyDll: true,
  cwd: 'private',
  rows: 20,
  cols: 80,
  env: { HOME: 'private', TERM: 'xterm-256color', DSH_SESSION_ID: 'session-test' }
}

test('terminal guard rejects every non-recorder launch before invoking the fake PTY', () => {
  const profile = { path: 'pinned', args: ['recorder', '--log=private'] }
  let attempts = 0
  const deps = {
    ...fixture,
    profile,
    spawn: () => {
      attempts++
    }
  }
  const options = terminalOptions
  for (const args of [
    ['other', profile.args, options],
    [profile.path, ['wrong'], options],
    [profile.path, profile.args, {}],
    [profile.path, profile.args, { ...options, cwd: 'unrelated' }],
    [profile.path, profile.args, { ...options, useConptyDll: false }],
    [profile.path, profile.args, { ...options, detached: true }],
    [profile.path, profile.args, { ...options, env: { ...options.env, PATH: 'unknown' } }],
    [profile.path, profile.args, { ...options, env: { NODE_OPTIONS: 'injected' } }],
    [profile.path, profile.args, { ...options, env: { Node_Options: 'injected' } }],
    [profile.path, profile.args, { ...options, env: { lab_terminal_instance: 'stale' } }]
  ])
    assert.throws(() => openRecorder(deps, ...args), /pinned synthetic/)
  assert.equal(attempts, 0)
})

test('even the exact missing default reaching spawn is unexpected and neither denial starts a PTY', () => {
  const events = []
  const guard = guardRecorder({
    guardShell: 'private/no-default-shell.exe',
    profile: { path: 'pinned', args: [] },
    spawn: () => assert.fail('unexpected PTY spawn'),
    record: e => events.push(e.type),
    refuse: message => {
      throw Error(message)
    }
  })
  assert.throws(() => guard('private/no-default-shell.exe', [], {}), /unrecognised/)
  assert.throws(() => guard('other/no-default-shell.exe', [], {}), /unrecognised/)
  assert.deepEqual(events, [])
})

test('PTY close is a per-instance release and requires both exit witnesses', () => {
  const profile = { path: 'pinned', args: ['recorder'] }
  const events = []
  const exits = []
  const releases = []
  const program = []
  function launch() {
    return openRecorder(
      {
        ...fixture,
        profile,
        record: e => events.push(e),
        requestStop: id => releases.push(id),
        spawn(file, args, options) {
          program.push({
            type: 'start',
            launch: options.env.LAB_TERMINAL_LAUNCH,
            id: options.env.LAB_TERMINAL_INSTANCE,
            pid: 7
          })
          return { pid: 7, onExit: fn => exits.push(fn), kill: () => assert.fail('native PTY stop') }
        }
      },
      profile.path,
      profile.args,
      terminalOptions
    )
  }
  const first = launch()
  assert.equal(first.pid, undefined)
  const one = program[0].id
  first.kill()
  first.kill()
  assert.equal(recorderState(events, program, one), 'running')
  program.push({
    type: 'exit',
    id: one,
    pid: 7,
    reason: 'release',
    nonce: events[1].nonce,
    launch: fixture.launch
  })
  assert.equal(recorderState(events, program, one), 'incomplete')
  exits[0]({ exitCode: 0 })
  const second = launch()
  const two = program.at(-1).id
  first.kill()
  assert.notEqual(one, two)
  assert.deepEqual(releases, [one])
  assert.equal(recorderState(events, program, one), 'ended')
  assert.equal(recorderState(events, program, two), 'running')
  assert.equal(recorderState(events, program, 'other'), 'unknown')
  exits[1]({ exitCode: 1 })
  second.kill()
  assert.deepEqual(releases, [one])
})

test('Playwright fallback only sees its original live object, even before pipe close', () => {
  const original = new FakeChild()
  const unrelated = new FakeChild()
  const stillRunning = new FakeChild()
  original.end()
  launcher.stopDirectChild(original)
  launcher.stopDirectChild(stillRunning)
  launcher.stopDirectChild(stillRunning)
  assert.deepEqual(original.requests, [])
  assert.deepEqual(unrelated.requests, [])
  assert.deepEqual(stillRunning.requests, ['SIGKILL'])
})

test('unreviewed Playwright versions fail before loading', () => {
  assert.throws(() => launcher.adaptLauncher('unrecognised source'), /Review/)
})

test('desktop test inventory rejects PID, tree, image and stale delayed stops', () => {
  const base = join(import.meta.dirname, '..')
  const findings = []
  for (const path of readdirSync(base, { recursive: true })) {
    if (!/\.(?:mjs|cjs|js|ts|ps1|cs|py|go)$/.test(path) || path.endsWith('owned-process.test.mjs')) continue
    const source = readFileSync(join(base, path), 'utf8')
    const unsafe =
      /\b(?:taskkill|pkill|killall|Stop-Process|GetProcessById|CloseMainWindow|TerminateProcess|SC_CLOSE|0xF060)\b|\bprocess\.kill\s*\(|setTimeout\(\s*\(\)\s*=>\s*\w+\.kill\(/i
    if (unsafe.test(source)) findings.push(path)
  }
  assert.deepEqual(findings, [])
})
