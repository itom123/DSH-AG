import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { denyDelete, released } from './deny-delete.ts'
import { scratch } from './fixture.ts'
import { setLanguage } from '../src/i18n.ts'

// F8 follow-up: a copy of linked global instructions that AG no longer
// approves, or cannot verify, and cannot remove, must never reach a model
// step. The pinned loader cannot skip one file, so the step is held before
// DSH composes it. Everything runs in disposable folders with synthetic files.
const runtime = '../runtime/ag-ui/instructions.mjs',
  tools = '../runtime/ag-ui/tools.mjs',
  pane = '../src/native/instructions.mjs'
const notes = await import(runtime)
const { toolManager } = await import(tools)
const { instructionView } = await import(pane)
const { instructionManager, settleInstructions, inspect, heldNotice, instructionBarrier, recordName } = notes

type Step = (payload: { signal: AbortSignal }, next: () => Promise<unknown>) => Promise<unknown>
type Held = { slots: { slot: string; destination: string; reason: string; digest?: string }[] }

async function machine(t: TestContext) {
  const root = await scratch(t)
  const home = join(root, 'home')
  const dshHome = join(root, 'user-data', 'harness', 'h'.repeat(64))
  await mkdir(home, { recursive: true })
  await mkdir(dshHome, { recursive: true })
  const env = { DSH_HOME: dshHome, DSH_AGENTS_HOME: join(dshHome, 'agents') }
  let prefs: Record<string, any> = { links: [], roots: [], muted: [] }
  const put = async (file: string, text: string) => {
    const path = join(home, ...file.split('/'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
    return path
  }
  const slot = (name: 'dsh' | 'agents') => join(dshHome, ...(name === 'dsh' ? [] : ['agents']), 'AGENTS.md')
  const copy = (name: 'dsh' | 'agents') => readFile(slot(name), 'utf8').catch(() => undefined)
  const open = (options = {}) => {
    const m = instructionManager({ home, env, initial: prefs.instructions, watch: false, ...options })
    t.after(() => m.dispose())
    return m
  }
  // The main process's order: plan, native consent, save, then commit.
  async function act(m: any, op: string, file: string) {
    const row = (await m.list()).rows.find((r: { name: string }) => r.name === file)
    assert.ok(row, file)
    const { next } = await m.plan(prefs, { op, id: row.id })
    prefs = next
    await m.commit(prefs.instructions)
  }
  return { root, home, dshHome, env, put, slot, copy, open, act, prefs: () => prefs }
}

// Locks are released right after the test body, before the scratch folder
// goes, so a failing assertion (as on the pinned revision) fails at once, and
// a release that fails as well never takes its place.
const releases: (() => unknown)[] = []
function check(name: string, fn: (t: TestContext) => Promise<void> | void) {
  test(name, t => released(releases, () => fn(t), t))
}

// Another program holds the file open without delete sharing (Windows), or
// its folder is read-only (elsewhere), so AG cannot remove or replace it.
async function lock(t: TestContext, file: string, share = 'Read') {
  if (process.platform !== 'win32') {
    const target = share === 'Read' ? dirname(file) : file
    await chmod(target, share === 'Read' ? 0o500 : 0o000)
    const release = () => chmod(target, share === 'Read' ? 0o700 : 0o600)
    releases.push(release)
    return release
  }
  const script =
    "$f=[IO.File]::Open($env:AG_TEST_LOCK,'Open','Read',$env:AG_TEST_SHARE);[Console]::Out.WriteLine('locked');[void][Console]::In.ReadLine();$f.Close()"
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, AG_TEST_LOCK: file, AG_TEST_SHARE: share },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true
  })
  const release = async () => {
    if (child.exitCode !== null) return
    child.stdin.end('\n')
    await once(child, 'exit')
  }
  releases.push(release)
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', data => String(data).includes('locked') && resolve())
    child.once('exit', () => reject(Error('lock helper exited')))
  })
  // Never keeps the test process alive; its stdin closing ends the helper.
  child.unref()
  return release
}

// A fake DSH context that records pre-step listeners like cordis does:
// `prepend` puts a listener in front, and a dispatch walks a snapshot.
function context() {
  const hooks: { fn: Step; on: boolean }[] = []
  const ctx = {
    skills: { registerProvider: () => () => {}, register: () => () => {} },
    mcpManager: { list: () => [] },
    on(name: string, fn: Step, options: { prepend?: boolean }) {
      if (['agent/created', 'agent/inbox/claimed', 'schedule/resolve-agent'].includes(name)) return () => {}
      assert.equal(name, 'agent/pre-step')
      const hook = { fn, on: true }
      if (options?.prepend) hooks.unshift(hook)
      else hooks.push(hook)
      return () => {
        hook.on = false
      }
    },
    plugin(plugin: { apply: (ctx: unknown, config?: unknown) => void }, config?: unknown) {
      plugin.apply(ctx, config)
    }
  }
  // One model step: every listener in order, then DSH's loader reading slots.
  async function step(
    read: () => Promise<unknown> = async () => 'composed',
    signal = new AbortController().signal
  ) {
    const chain = hooks.filter(h => h.on)
    let i = 0
    const payload = { signal }
    const next = (): Promise<unknown> => (i < chain.length ? chain[i++].fn(payload, next) : read())
    return next()
  }
  return { ctx, hooks, step }
}

const held = (error: unknown) => {
  assert.ok(error instanceof Error)
  assert.equal((error as Error & { code?: string }).code, 'AG_INSTRUCTIONS_HELD')
  return true
}

check(
  'a disabled or unlinked copy AG cannot remove holds the step before DSH reads it, then the next step goes through',
  async t => {
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'DSH_SECRET_RULE_TEXT')
    const notes0 = m.open()
    await m.act(notes0, 'enableInstruction', '~/.dsh/AGENTS.md')
    assert.equal(await m.copy('dsh'), 'DSH_SECRET_RULE_TEXT\n')
    const { ctx, step } = context()
    let english = false
    const manager = toolManager(ctx, m.prefs(), () => english, notes0)
    t.after(() => manager.dispose())
    const release = await lock(t, m.slot('dsh'))
    // Pause: AG cannot remove its copy, so DSH would read the paused text.
    const plan = await manager.request({
      op: 'plan',
      change: { op: 'disableInstruction', id: m.prefs().instructions[0].id }
    })
    await manager.request({ op: 'commit', prefs: plan.next, scope: 'instructions' })
    assert.equal(await m.copy('dsh'), 'DSH_SECRET_RULE_TEXT\n')
    let reads = 0
    const loader = async () => {
      reads++
      return 'composed'
    }
    let error: any
    await step(loader).catch(e => (error = e))
    assert.ok(held(error))
    assert.equal(reads, 0, 'DSH composed a step that holds a disabled copy')
    assert.match(error.message, /^AG_> 已暂停此请求。/)
    assert.ok(error.message.includes('$DSH_HOME/AGENTS.md'))
    english = true
    await step(loader).catch(e => (error = e))
    assert.match(
      error.message,
      /^AG_> held this request\. .*\$DSH_HOME\/AGENTS\.md.*This request was not sent to the model\.$/
    )
    for (const leak of [m.dshHome, m.home, m.root, 'DSH_SECRET_RULE_TEXT', '\\', 'C:'])
      assert.ok(!error.message.includes(leak), 'notice leaks ' + leak)
    // Settings say the same, with the slot name only.
    const listed = (await manager.request({ op: 'instructions', known: [] })).instructions
    assert.deepEqual(listed.slots, [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'stale' }])
    assert.equal(reads, 0)
    await release()
    // No timer needed: the next step tries again, removes the copy and goes on.
    assert.equal(await step(loader), 'composed')
    assert.equal(reads, 1)
    assert.equal(await m.copy('dsh'), undefined)
    // Unlinking while locked is held the same way.
    const again = await machine(t)
    await again.put('.agents/AGENTS.md', 'Agents rule')
    const n = again.open()
    await again.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    const unlock = await lock(t, again.slot('agents'))
    await again.act(n, 'unlinkInstruction', '~/.agents/AGENTS.md')
    const verdict: Held = await n.settle()
    assert.deepEqual(
      verdict.slots.map(s => [s.slot, s.destination, s.reason]),
      [['agents', '$DSH_AGENTS_HOME/AGENTS.md', 'stale']]
    )
    await unlock()
    assert.equal(await n.settle(), undefined)
    assert.equal(await again.copy('agents'), undefined)
  }
)

check(
  'a changed source whose copy cannot be removed is held; a copy that refuses deletion is held too',
  async t => {
    const m = await machine(t)
    const source = await m.put('.agents/AGENTS.md', 'Approved rule')
    const n = m.open()
    await m.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    const release = await lock(t, m.slot('agents'))
    await writeFile(source, 'Edited, not reviewed')
    const verdict: Held = await n.settle()
    assert.deepEqual(
      verdict.slots.map(s => s.slot),
      ['agents']
    )
    assert.equal(await m.copy('agents'), 'Approved rule\n')
    assert.equal(await readFile(source, 'utf8'), 'Edited, not reviewed')
    await release()
    assert.equal(await n.settle(), undefined)
    assert.equal(await m.copy('agents'), undefined)
    if (process.platform !== 'win32') return
    // The Windows form of "held read-only": deletion is refused, reading is not.
    const b = await machine(t)
    await b.put('.dsh/AGENTS.md', 'Kept rule')
    const nb = b.open()
    await b.act(nb, 'enableInstruction', '~/.dsh/AGENTS.md')
    const allow = denyDelete(b.slot('dsh'), releases)
    await b.act(nb, 'disableInstruction', '~/.dsh/AGENTS.md')
    assert.equal(await b.copy('dsh'), 'Kept rule\n')
    assert.deepEqual(
      ((await nb.settle()) as Held).slots.map(s => s.slot),
      ['dsh']
    )
    allow()
    assert.equal(await nb.settle(), undefined)
    assert.equal(await b.copy('dsh'), undefined)
  }
)

check(
  'unknown files hold steps, current copies and older copies of still-approved text go through',
  async t => {
    const m = await machine(t)
    await m.put('.agents/AGENTS.md', 'Agents rule')
    await m.put('.codex/AGENTS.md', 'Codex rule')
    const n = m.open()
    // An unregistered file is indistinguishable from a revoked copy.
    await writeFile(m.slot('dsh'), 'Written by hand')
    assert.ok(await n.settle())
    await rename(m.slot('dsh'), join(m.root, 'handwritten.md'))
    await m.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    assert.equal(await n.settle(), undefined)
    // AG cannot update its copy to add a newly linked file. The old copy holds
    // only approved text, so steps continue; the new link shows it did not apply.
    const release = await lock(t, m.slot('agents'))
    await m.act(n, 'enableInstruction', '~/.codex/AGENTS.md')
    assert.equal(await m.copy('agents'), 'Agents rule\n')
    assert.equal(await n.settle(), undefined)
    const listed = await n.list()
    assert.equal(listed.rows.find((r: { name: string }) => r.name === '~/.codex/AGENTS.md').problem, 'failed')
    assert.deepEqual(listed.slots, [])
    assert.equal(listed.rows.find((r: { name: string }) => r.name === '~/.agents/AGENTS.md').status, 'kept')
    // Resuming a link whose text the locked copy still holds needs no write.
    await m.act(n, 'disableInstruction', '~/.codex/AGENTS.md')
    assert.equal(await n.settle(), undefined)
    await release()
    await m.act(n, 'enableInstruction', '~/.codex/AGENTS.md')
    assert.equal(
      await m.copy('agents'),
      'Agents rule\n\nInstructions linked from: ~/.codex/AGENTS.md\n\nCodex rule\n'
    )
    assert.equal(await readFile(join(m.root, 'handwritten.md'), 'utf8'), 'Written by hand')
  }
)

// A drive that does not answer until the test lets it.
function stalled(file: string) {
  let release = () => {}
  const wait = new Promise<void>(resolve => (release = resolve))
  const read = async (c: { name: string }, harness: string) => {
    if (c.name === file) await wait
    return inspect(c, harness)
  }
  return { read, release }
}

check('a check that cannot finish in time holds the step when the copy cannot be withdrawn', async t => {
  const m = await machine(t)
  await m.put('.agents/AGENTS.md', 'Slow rule')
  const first = m.open()
  await m.act(first, 'enableInstruction', '~/.agents/AGENTS.md')
  first.dispose()
  const release = await lock(t, m.slot('agents'))
  const slow = stalled('~/.agents/AGENTS.md')
  const started = Date.now()
  // Before launch: bounded, and the copy that could not be withdrawn is reported.
  const atLaunch: Held = await settleInstructions({
    home: m.home,
    env: m.env,
    initial: m.prefs().instructions,
    limit: 60,
    read: slow.read
  })
  assert.ok(Date.now() - started < 5000)
  assert.deepEqual(
    atLaunch.slots.map(s => [s.slot, s.reason]),
    [['agents', 'stale']]
  )
  // Before a step: the same, every time, without waiting on the drive again.
  const n = m.open({ limit: 60, read: slow.read })
  assert.ok(await n.settle())
  const second = Date.now()
  assert.ok(await n.settle())
  assert.ok(Date.now() - second < 2000)
  assert.equal(await m.copy('agents'), 'Slow rule\n')
  await release()
  slow.release()
  await n.reconcile()
  assert.equal(await n.settle(), undefined)
  assert.equal(await m.copy('agents'), 'Slow rule\n')
  // A cancelled step is never held: DSH stops it anyway.
  const stop = new AbortController()
  stop.abort()
  assert.equal(await n.settle(stop.signal), undefined)
})

check('while AG cannot read its own record, only text it can vouch for goes through', async t => {
  const m = await machine(t)
  await m.put('.dsh/AGENTS.md', 'Current rule')
  const n = m.open()
  await m.act(n, 'enableInstruction', '~/.dsh/AGENTS.md')
  const ledger = join(m.dshHome, 'state', 'ag-instructions.json')
  assert.ok(JSON.parse(await readFile(ledger, 'utf8')).dsh)
  // Another program holds the record open without read sharing (Windows), or
  // it is unreadable (elsewhere). AG changes no slot meanwhile.
  const release = await lock(t, ledger, 'None')
  assert.equal(await n.settle(), undefined, 'the current, approved copy was held')
  await m.act(n, 'disableInstruction', '~/.dsh/AGENTS.md')
  assert.equal(await m.copy('dsh'), 'Current rule\n')
  const verdict: Held = await n.settle()
  assert.deepEqual(
    verdict.slots.map(s => [s.slot, s.reason]),
    [['dsh', 'unknown']]
  )
  assert.match(heldNotice(verdict, true).message, /could not check/)
  await release()
  assert.equal(await n.settle(), undefined)
  assert.equal(await m.copy('dsh'), undefined)
  // A damaged record is not an absent one: the file it can no longer tell
  // apart holds the step instead of reading as foreign.
  await writeFile(m.slot('dsh'), 'Restored old copy')
  await writeFile(ledger, '{')
  assert.deepEqual(
    ((await n.settle()) as Held).slots.map(s => [s.slot, s.reason]),
    [['dsh', 'damaged']]
  )
  assert.deepEqual((await n.list()).slots, [
    { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }
  ])
  assert.equal(await m.copy('dsh'), 'Restored old copy')
  assert.equal(await readFile(ledger, 'utf8'), '{')
})

check('guards on one step check once, and the launch barrier waits for AG’s tool manager', async t => {
  const m = await machine(t)
  await m.put('.dsh/AGENTS.md', 'Barrier rule')
  const n = m.open()
  await m.act(n, 'enableInstruction', '~/.dsh/AGENTS.md')
  n.dispose()
  const saved = { ...process.env }
  t.after(() => {
    for (const key of ['DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_AG_UI_LANG']) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })
  Object.assign(process.env, m.env, { DSH_AG_UI_LANG: 'en' })
  // DSH mounts the barrier with the ag-ui row. A turn it starts by itself
  // reaches the barrier before AG's tool manager exists.
  const { ctx, step } = context()
  ctx.plugin(instructionBarrier, { wait: 5000 })
  let checks = 0
  const release = await lock(t, m.slot('dsh'))
  // The link was disabled while AG was closed; the copy cannot be removed.
  const paused = m.prefs().instructions.map((x: object) => ({ ...x, active: false }))
  const late = instructionManager({ home: m.home, env: m.env, initial: paused, watch: false })
  t.after(() => late.dispose())
  const lateSettle = late.settle
  late.settle = (signal?: AbortSignal) => (checks++, lateSettle(signal))
  let reads = 0
  const pending = step(async () => (reads++, 'composed'))
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(reads, 0, 'the barrier let a step through before AG checked')
  // AG's tool manager mounts: its guard goes in front of later steps.
  const tools = toolManager(ctx, { links: [], roots: [], muted: [], instructions: paused }, () => true, late)
  t.after(() => tools.dispose())
  await assert.rejects(pending, held)
  assert.equal(reads, 0)
  assert.equal(checks, 1)
  // Later steps: the tool manager's guard checks once, the barrier passes.
  await assert.rejects(
    step(async () => (reads++, 'composed')),
    held
  )
  assert.equal(checks, 2)
  await release()
  assert.equal(await step(async () => (reads++, 'composed')), 'composed')
  assert.equal(checks, 3)
  assert.equal(reads, 1)
  assert.equal(await m.copy('dsh'), undefined)
  tools.dispose()
  // No tool manager within the wait: a copy of AG's that nothing has checked
  // since launch is held. Replacing the file cannot bypass the barrier.
  const lone = context()
  lone.ctx.plugin(instructionBarrier, { wait: 50 })
  await settleInstructions({ home: m.home, env: m.env, initial: m.prefs().instructions })
  assert.equal(await m.copy('dsh'), 'Barrier rule\n')
  let error: any
  await lone.step().catch(e => (error = e))
  assert.ok(held(error))
  assert.match(error.message, /could not check/)
  await writeFile(m.slot('dsh'), 'Written by hand')
  await assert.rejects(lone.step(), held)
  assert.equal(await m.copy('dsh'), 'Written by hand')
  await rename(m.slot('dsh'), join(m.root, 'handwritten.md'))
  assert.equal(await lone.step(), 'composed')
})

check('the held notice names only slots, in either language', () => {
  const both = {
    slots: [
      { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', reason: 'stale', digest: 'a'.repeat(64) },
      { slot: 'agents', destination: '$DSH_AGENTS_HOME/AGENTS.md', reason: 'stale', digest: 'b'.repeat(64) }
    ]
  }
  const zh = heldNotice(both, false).message
  const en = heldNotice(both, true).message
  assert.ok(zh.includes('$DSH_HOME/AGENTS.md、$DSH_AGENTS_HOME/AGENTS.md'))
  assert.ok(en.includes('$DSH_HOME/AGENTS.md and $DSH_AGENTS_HOME/AGENTS.md'))
  for (const text of [zh, en]) assert.ok(!/[a-f0-9]{16}/.test(text), 'digest in notice')
  assert.match(heldNotice({ slots: [{ ...both.slots[0], reason: 'unknown' }] }, false).message, /无法检查/)
})

// AG's record tells its own copy from a file it did not write. A record that
// is there but damaged (a crash before its data reached the disk, another
// program, a hand edit) must never read as absent: an old copy of text the
// user no longer approves would then read as a foreign file DSH sends.
const record = (m: { dshHome: string }) => join(m.dshHome, 'state', 'ag-instructions.json')
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const raw = (file: string) =>
  readFile(file).then(
    data => data.toString('hex'),
    () => undefined
  )
// Each exists, and none is a record AG could have written.
const damagedRecords: [string, (digest: string) => string | Uint8Array][] = [
  ['empty', () => ''],
  ['zeroed by a crash', () => new Uint8Array(96)],
  ['cut short', d => JSON.stringify({ dsh: [d] }).slice(0, 40)],
  ['unparsable', () => '{'],
  ['with a byte-order mark', d => '﻿' + JSON.stringify({ dsh: [d] })],
  ['null', () => 'null'],
  ['a list', d => JSON.stringify([d])],
  ['a digest as a string', d => JSON.stringify({ dsh: d })],
  ['an upper-case digest', d => JSON.stringify({ dsh: [d.toUpperCase()] })],
  ['a short digest', d => JSON.stringify({ dsh: [d.slice(1)] })],
  ['a number among the digests', d => JSON.stringify({ dsh: [d, 7] })],
  ['an empty list', () => JSON.stringify({ dsh: [] })],
  ['five digests', d => JSON.stringify({ dsh: [d, ...['a', 'b', 'c', 'd'].map(c => c.repeat(64))] })],
  ['an unknown field', d => JSON.stringify({ dsh: [d], version: 2 })],
  ['a misspelt slot', d => JSON.stringify({ dhs: [d] })],
  ['far too large', d => JSON.stringify({ dsh: [d] }).padEnd(80 * 1024)]
]

check('a damaged record never turns an old copy into a file DSH reads, and AG changes nothing', async t => {
  for (const [name, make] of damagedRecords) {
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'Approved rule')
    const first = m.open()
    await m.act(first, 'enableInstruction', '~/.dsh/AGENTS.md')
    first.dispose()
    const own = sha('Approved rule\n')
    const book = JSON.parse(await readFile(record(m), 'utf8'))
    assert.equal(book.version, 2)
    assert.match(book.dsh[0], /^[a-f0-9]{64}$/)
    assert.notEqual(book.dsh[0], own)
    // While AG is closed the record is damaged and the source edited, so the
    // copy holds text the user has not approved in its current form.
    await writeFile(record(m), make(own))
    await m.put('.dsh/AGENTS.md', 'Edited, not reviewed')
    const before = [await raw(m.slot('dsh')), await raw(record(m))]
    const launch: Held = await settleInstructions({
      home: m.home,
      env: m.env,
      initial: m.prefs().instructions
    })
    assert.deepEqual(
      launch?.slots.map(s => [s.slot, s.reason]),
      [['dsh', 'damaged']],
      name
    )
    const n = m.open()
    const verdict: Held = await n.settle()
    assert.deepEqual(
      verdict?.slots.map(s => [s.slot, s.destination, s.reason]),
      [['dsh', '$DSH_HOME/AGENTS.md', 'damaged']],
      name
    )
    const listed = await n.list()
    assert.deepEqual(
      listed.slots,
      [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }],
      name
    )
    assert.equal(listed.rows.find((r: { name: string }) => r.name === '~/.dsh/AGENTS.md').problem, 'changed')
    // Nothing deleted, overwritten or adopted, the record included.
    assert.deepEqual([await raw(m.slot('dsh')), await raw(record(m))], before, name)
    assert.deepEqual(await readdir(join(m.dshHome, 'state')), ['ag-instructions.json'], name)
    n.dispose()
  }
})

check(
  'the step guard holds while the record is damaged; no timer acts, and the next step after the user restores it goes through',
  async t => {
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'DSH_RULE_TEXT')
    await m.put('.agents/AGENTS.md', 'Agents rule')
    const first = m.open()
    await m.act(first, 'enableInstruction', '~/.dsh/AGENTS.md')
    await m.act(first, 'enableInstruction', '~/.agents/AGENTS.md')
    first.dispose()
    const backup = await readFile(record(m))
    // A crash zeroes the record; then the user edits ~/.dsh/AGENTS.md.
    await writeFile(record(m), Buffer.alloc(backup.length))
    await m.put('.dsh/AGENTS.md', 'DSH_RULE_TEXT, edited')
    const notes0 = m.open()
    const { ctx, step } = context()
    let english = false
    const manager = toolManager(ctx, m.prefs(), () => english, notes0)
    t.after(() => manager.dispose())
    let reads = 0
    const loader = async () => (reads++, 'composed')
    let error: any
    await step(loader).catch(e => (error = e))
    assert.ok(held(error))
    assert.equal(reads, 0, 'DSH composed a step with a copy AG cannot vouch for')
    assert.match(error.message, /^AG_> 已暂停此请求。AG 无法核对/)
    english = true
    await step(loader).catch(e => (error = e))
    assert.match(
      error.message,
      /^AG_> held this request\. AG could not verify .*\$DSH_HOME\/AGENTS\.md.*\$DSH_HOME\/state\/ag-instructions\.json.*This request was not sent to the model\.$/
    )
    for (const leak of [m.dshHome, m.home, m.root, 'DSH_RULE_TEXT', '\\', 'C:'])
      assert.ok(!error.message.includes(leak), 'notice leaks ' + leak)
    // Settings: the slot that holds steps, and links AG cannot apply meanwhile.
    const listed = (await manager.request({ op: 'instructions', known: [] })).instructions
    assert.deepEqual(listed.slots, [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }])
    assert.deepEqual(
      listed.rows.map((r: { problem?: string }) => r.problem),
      ['changed', 'damaged']
    )
    // The user restores the record. No timer acts on it: the copies stay as
    // they are until the next step checks them.
    await writeFile(record(m), backup)
    const waiting = [await raw(m.slot('dsh')), await raw(m.slot('agents')), await raw(record(m))]
    await new Promise(resolve => setTimeout(resolve, 1500))
    assert.deepEqual([await raw(m.slot('dsh')), await raw(m.slot('agents')), await raw(record(m))], waiting)
    assert.equal(await step(loader), 'composed')
    assert.equal(reads, 1)
    assert.equal(await m.copy('dsh'), undefined)
    assert.equal(await m.copy('agents'), 'Agents rule\n')
    const after = (await manager.request({ op: 'instructions', known: [] })).instructions
    assert.deepEqual(after.slots, [])
    assert.deepEqual(
      after.rows.map((r: { status: string; problem?: string }) => r.problem ?? r.status),
      ['changed', 'ready']
    )
  }
)

check(
  'with a damaged record, approved copies and empty slots go through; unregistered text stays private',
  async t => {
    // A crash damages only the record: the copies still hold approved text.
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'DSH rule')
    await m.put('.agents/AGENTS.md', 'Agents rule')
    const n = m.open()
    await m.act(n, 'enableInstruction', '~/.dsh/AGENTS.md')
    await m.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    await writeFile(record(m), '{"dsh":["')
    const before = [await raw(m.slot('dsh')), await raw(m.slot('agents')), await raw(record(m))]
    assert.equal(await n.settle(), undefined, 'an approved copy was held')
    const listed = await n.list()
    assert.deepEqual(listed.slots, [])
    assert.deepEqual(
      listed.rows.map((r: { problem?: string }) => r.problem),
      ['damaged', 'damaged']
    )
    assert.deepEqual([await raw(m.slot('dsh')), await raw(m.slot('agents')), await raw(record(m))], before)
    // An empty slot holds nothing, and AG does not write into it meanwhile.
    await rm(m.slot('dsh'))
    assert.equal(await n.settle(), undefined)
    assert.equal(await m.copy('dsh'), undefined)
    // Only the slot with a file AG cannot vouch for is held and named.
    await m.act(n, 'disableInstruction', '~/.agents/AGENTS.md')
    assert.equal(await m.copy('agents'), 'Agents rule\n')
    const verdict: Held = await n.settle()
    assert.deepEqual(
      verdict.slots.map(s => [s.slot, s.reason]),
      [['agents', 'damaged']]
    )
    for (const english of [true, false]) {
      const message = heldNotice(verdict, english).message
      assert.ok(message.includes('$DSH_AGENTS_HOME/AGENTS.md') && !message.includes('$DSH_HOME/AGENTS.md'))
    }
    // No record on a clean install is indistinguishable from a removed one.
    const c = await machine(t)
    await writeFile(c.slot('dsh'), 'Written by hand')
    await c.put('.agents/AGENTS.md', 'Agents rule')
    const nc = c.open()
    assert.ok(await nc.settle())
    assert.deepEqual((await nc.list()).slots, [
      { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }
    ])
    await c.act(nc, 'enableInstruction', '~/.agents/AGENTS.md')
    assert.equal(await c.copy('agents'), 'Agents rule\n')
    assert.ok(await nc.settle())
    assert.equal(await c.copy('dsh'), 'Written by hand')
    await rename(c.slot('dsh'), join(c.root, 'handwritten.md'))
    // A correct record whose copy has gone: nothing is held, and AG writes it again.
    await rm(c.slot('agents'))
    assert.equal(await nc.settle(), undefined)
    assert.equal(await c.copy('agents'), 'Agents rule\n')
  }
)

check(
  'after the user deletes a file AG cannot vouch for and then the damaged record, steps go on and AG resumes',
  async t => {
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'DSH rule')
    await m.put('.agents/AGENTS.md', 'Agents rule')
    const first = m.open()
    await m.act(first, 'enableInstruction', '~/.dsh/AGENTS.md')
    await m.act(first, 'enableInstruction', '~/.agents/AGENTS.md')
    first.dispose()
    await writeFile(record(m), '')
    await m.put('.dsh/AGENTS.md', 'DSH rule, edited')
    const n = m.open()
    assert.ok(await n.settle())
    // The user deletes the file it did not write: steps go on, the approved
    // copy stays, and AG still writes nothing while the record is damaged.
    await rm(m.slot('dsh'))
    assert.equal(await n.settle(), undefined)
    assert.equal(await m.copy('agents'), 'Agents rule\n')
    assert.equal(await readFile(record(m), 'utf8'), '')
    // A surviving approved file is readable but never adopted.
    await rm(record(m))
    assert.equal(await n.settle(), undefined)
    assert.equal(await raw(record(m)), undefined)
    assert.deepEqual(
      (await n.list()).rows.map((r: { status: string }) => r.status),
      ['failed', 'kept']
    )
    await rename(m.slot('agents'), join(m.root, 'safe.md'))
    assert.equal(await n.settle(), undefined)
    assert.equal(await m.copy('agents'), 'Agents rule\n')
    assert.equal(JSON.parse(await readFile(record(m), 'utf8')).version, 2)
    // Removing only the record never releases unapproved text.
    const b = await machine(t)
    await writeFile(b.slot('dsh'), 'Written by hand')
    await mkdir(join(b.dshHome, 'state'))
    await writeFile(record(b), 'null')
    const nb = b.open()
    assert.deepEqual(
      ((await nb.settle()) as Held).slots.map(s => s.reason),
      ['damaged']
    )
    await rm(record(b))
    assert.ok(await nb.settle())
    assert.deepEqual((await nb.list()).slots, [
      { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }
    ])
    assert.equal(await b.copy('dsh'), 'Written by hand')
    assert.equal(await raw(record(b)), undefined)
  }
)

check(
  'the launch barrier and the preflight hold a file AG cannot vouch for while its record is damaged; empty slots pass',
  async t => {
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'Barrier rule')
    const n = m.open()
    await m.act(n, 'enableInstruction', '~/.dsh/AGENTS.md')
    n.dispose()
    const saved = { ...process.env }
    t.after(() => {
      for (const key of ['DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_AG_UI_LANG']) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    })
    Object.assign(process.env, m.env, { DSH_AG_UI_LANG: 'en' })
    await writeFile(record(m), '{"dsh":[]}')
    // No tool manager within the wait: any file is held, and the record named.
    const lone = context()
    lone.ctx.plugin(instructionBarrier, { wait: 50 })
    let reads = 0
    let error: any
    await lone.step(async () => (reads++, 'composed')).catch(e => (error = e))
    assert.ok(held(error))
    assert.equal(reads, 0)
    assert.match(error.message, /could not verify/)
    assert.ok(error.message.includes(recordName))
    // Once AG's tool manager checks, the approved copy goes through.
    const late = instructionManager({
      home: m.home,
      env: m.env,
      initial: m.prefs().instructions,
      watch: false
    })
    t.after(() => late.dispose())
    const tools = toolManager(lone.ctx, m.prefs(), () => true, late)
    t.after(() => tools.dispose())
    assert.equal(await lone.step(async () => (reads++, 'composed')), 'composed')
    assert.equal(reads, 1)
    tools.dispose()
    // An empty slot holds nothing, without a tool manager too.
    await rm(m.slot('dsh'))
    const empty = context()
    empty.ctx.plugin(instructionBarrier, { wait: 50 })
    assert.equal(await empty.step(), 'composed')
    // Before launch the host's check reports the file and writes nothing.
    await writeFile(m.slot('dsh'), 'Older text\n')
    const before = [await raw(m.slot('dsh')), await raw(record(m))]
    const launch: Held = await settleInstructions({
      home: m.home,
      env: m.env,
      initial: m.prefs().instructions
    })
    assert.deepEqual(
      launch.slots.map(s => [s.slot, s.reason]),
      [['dsh', 'damaged']]
    )
    assert.deepEqual([await raw(m.slot('dsh')), await raw(record(m))], before)
  }
)

check('eight saved links reach the five sources once each, and each check stays cheap', async t => {
  const m = await machine(t)
  const files = [
    '.dsh/AGENTS.md',
    '.agents/AGENTS.md',
    '.codex/AGENTS.md',
    '.config/opencode/AGENTS.md',
    '.gemini/GEMINI.md'
  ]
  // Near the shared budget: five files of 11 KiB each.
  for (const [i, file] of files.entries())
    await m.put(file, 'Rule ' + i + '\n' + String.fromCharCode(97 + i).repeat(11 * 1024))
  const n = m.open()
  for (const file of files) await m.act(n, 'enableInstruction', '~/' + file)
  n.dispose()
  const saved = m.prefs().instructions
  assert.equal(saved.length, 5)
  // As many entries as are read: the five links, a repeat, a second stamp
  // for a linked file and an unknown id.
  const eight = [
    ...saved,
    { ...saved[0] },
    { ...saved[1], stamp: 'f'.repeat(64) },
    { ...saved[2], id: 'x'.repeat(64) }
  ]
  const full = m.open({ initial: eight })
  assert.deepEqual(
    (await full.list()).rows.map((r: { status: string; problem?: string }) => r.problem ?? r.status),
    ['ready', 'ready', 'ready', 'ready', 'ready']
  )
  // Each check before a step reads five sources and composes 31 subsets.
  const started = performance.now()
  for (let i = 0; i < 10; i++) assert.equal(await full.settle(), undefined)
  const each = (performance.now() - started) / 10
  t.diagnostic('check before a step, five links near the budget: ' + each.toFixed(1) + ' ms')
  assert.ok(each < 500, each + ' ms per check')
  // Damaged record: approved copies still pass; an edited source holds its slot.
  await writeFile(record(m), 'x')
  assert.equal(await full.settle(), undefined)
  await m.put('.codex/AGENTS.md', 'Edited')
  assert.deepEqual(
    ((await full.settle()) as Held).slots.map(s => [s.slot, s.reason]),
    [['agents', 'damaged']]
  )
})

const recovery = (text: string) => {
  assert.ok(text.includes(recordName))
  assert.match(text, /本账户.*两处|this account.*both locations/)
  assert.match(
    text,
    /先.*移出.*再移出记录|move .*(?:aside|outside the account folder).*then move the record aside/is
  )
  assert.doesNotMatch(text, /删除记录|delete the record|delete the damaged record/)
}

check('a damaged record is explained in the held notice, in either language, by name only', () => {
  const one = {
    slots: [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', reason: 'damaged', digest: 'a'.repeat(64) }]
  }
  const two = {
    slots: [
      ...one.slots,
      { slot: 'agents', destination: '$DSH_AGENTS_HOME/AGENTS.md', reason: 'damaged', digest: 'b'.repeat(64) }
    ]
  }
  assert.equal(recordName, '$DSH_HOME/state/ag-instructions.json')
  const zh = heldNotice(one, false).message
  const en = heldNotice(one, true).message
  assert.match(zh, /^AG_> 已暂停此请求。.*此请求未发送给模型。$/)
  assert.match(en, /^AG_> held this request\. .*This request was not sent to the model\.$/)
  for (const english of [true, false]) {
    for (const held of [one, two]) {
      const text = heldNotice(held, english).message
      for (const slot of held.slots) assert.ok(text.includes(slot.destination))
      assert.ok(!/[a-f0-9]{16}/.test(text), 'digest in notice')
      assert.ok(!/[A-Za-z]:[\\/]|\\/.test(text), 'machine path in notice')
      recovery(text)
    }
  }
  recovery(heldNotice({ slots: [{ ...one.slots[0], reason: 'unknown' }, two.slots[1]] }, true).message)
})

// Settings while the record is damaged, beside an intact record, an edited
// source, the recovery and a file the user wrote. A link whose approved text
// is in the copy DSH reads is still in use, never "not in use"; while a step
// is held, nothing is. AG changes no file and no record on any of these paths.
type Listed = {
  rows: { name: string; status: string; problem?: string }[]
  slots: { slot: string; state: string }[]
}
function settings(listed: Listed, english = false) {
  setLanguage(english ? 'en' : 'zh')
  try {
    const view = instructionView(listed)
    return {
      rows: listed.rows.map(r => [r.name, r.status, r.problem]),
      chips: view.linked.map((i: { chip?: { text: string } }) => i.chip?.text),
      hints: view.linked.map((i: { details: string[] }) => i.details[0]),
      notices: view.notices.map((n: { text: string }) => n.text) as string[]
    }
  } finally {
    setLanguage('zh')
  }
}
const quiet = (m: { home: string; dshHome: string; root: string }, text: string) => {
  for (const leak of [m.root, m.home, m.dshHome, 'rule', 'Written by hand', '\\', 'C:'])
    assert.ok(!text.includes(leak), 'leaks ' + leak)
  assert.ok(!/[a-f0-9]{16}/.test(text), 'digest in ' + text)
}

check(
  'with a damaged record, links whose approved copy DSH still reads are in use; an edited source holds steps and none is; restoring the record ends it',
  async t => {
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'DSH rule')
    await m.put('.agents/AGENTS.md', 'Agents rule')
    const n = m.open()
    await m.act(n, 'enableInstruction', '~/.dsh/AGENTS.md')
    await m.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    const backup = await readFile(record(m))
    const disk = async () => [await raw(m.slot('dsh')), await raw(m.slot('agents')), await raw(record(m))]
    // No damage: as before.
    assert.equal(await n.settle(), undefined)
    let zh = settings(await n.list())
    assert.deepEqual(zh.rows, [
      ['~/.dsh/AGENTS.md', 'ready', undefined],
      ['~/.agents/AGENTS.md', 'ready', undefined]
    ])
    assert.deepEqual(zh.chips, ['已启用', '已启用'])
    // Damaged, sources unchanged: steps go through and DSH reads both approved
    // copies, so both links are still in use while AG writes nothing.
    await writeFile(record(m), '{"dsh":["')
    const damaged = await disk()
    // A refresh detects damage even before the next model step.
    assert.deepEqual(settings(await n.list()).chips, ['仍在使用', '仍在使用'])
    assert.equal(await n.settle(), undefined)
    assert.equal(await m.copy('dsh'), 'DSH rule\n')
    assert.equal(await m.copy('agents'), 'Agents rule\n')
    const kept = await n.list()
    zh = settings(kept)
    assert.deepEqual(zh.rows, [
      ['~/.dsh/AGENTS.md', 'kept', 'damaged'],
      ['~/.agents/AGENTS.md', 'kept', 'damaged']
    ])
    assert.deepEqual(zh.chips, ['仍在使用', '仍在使用'])
    assert.deepEqual(zh.notices, [])
    const en = settings(kept, true)
    assert.deepEqual(en.chips, ['Still in use', 'Still in use'])
    assert.match(en.hints[0], /only approved text is still read\./)
    for (const hint of [zh.hints[0], en.hints[0]]) {
      assert.ok(hint.indexOf('备份') >= 0 || hint.indexOf('backup') >= 0)
      recovery(hint)
      quiet(m, hint)
    }
    assert.deepEqual(await disk(), damaged)
    // Damaged, source edited: the old copy holds every step, so no link is in
    // use, and the notice says which file is held and why, record first.
    await m.put('.dsh/AGENTS.md', 'DSH rule, edited')
    const verdict: Held = await n.settle()
    assert.deepEqual(
      verdict.slots.map(s => [s.slot, s.reason]),
      [['dsh', 'damaged']]
    )
    const holding = await n.list()
    zh = settings(holding)
    assert.deepEqual(zh.rows, [
      ['~/.dsh/AGENTS.md', 'failed', 'changed'],
      ['~/.agents/AGENTS.md', 'failed', 'damaged']
    ])
    assert.deepEqual(zh.chips, ['未生效', '未生效'])
    const en2 = settings(holding, true)
    assert.deepEqual(en2.chips, ['Not in use', 'Not in use'])
    assert.equal(zh.notices.length, 1)
    assert.match(zh.notices[0], /^\$DSH_HOME\/AGENTS\.md：请求已暂停/)
    assert.match(en2.notices[0], /^\$DSH_HOME\/AGENTS\.md: Requests are held/)
    const messages = [heldNotice(verdict, false).message, heldNotice(verdict, true).message]
    for (const text of [zh.notices[0], en2.notices[0], ...messages]) {
      recovery(text)
      quiet(m, text)
    }
    assert.deepEqual(await disk(), damaged)
    // Recovery: the user restores the record from a backup. AG removes only its
    // own old copy; the approved link is in use again, and the edited one once
    // it is reviewed.
    await writeFile(record(m), backup)
    assert.equal(await n.settle(), undefined)
    assert.equal(await m.copy('dsh'), undefined)
    assert.equal(await m.copy('agents'), 'Agents rule\n')
    zh = settings(await n.list())
    assert.deepEqual(zh.rows, [
      ['~/.dsh/AGENTS.md', 'failed', 'changed'],
      ['~/.agents/AGENTS.md', 'ready', undefined]
    ])
    assert.deepEqual(zh.chips, ['未生效', '已启用'])
    assert.deepEqual(zh.notices, [])
    await m.act(n, 'enableInstruction', '~/.dsh/AGENTS.md')
    assert.equal(await m.copy('dsh'), 'DSH rule, edited\n')
    assert.deepEqual(settings(await n.list()).chips, ['已启用', '已启用'])
  }
)

check(
  'with a damaged record, a file the user wrote holds steps and Settings say to keep it; deleting only the record keeps steps on hold',
  async t => {
    const b = await machine(t)
    await b.put('.agents/AGENTS.md', 'Agents rule')
    const n = b.open()
    await b.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    await writeFile(b.slot('dsh'), 'Written by hand')
    await writeFile(record(b), 'null')
    assert.deepEqual(
      ((await n.settle()) as Held).slots.map(s => [s.slot, s.reason]),
      [['dsh', 'damaged']]
    )
    const listed = await n.list()
    const zh = settings(listed),
      en = settings(listed, true)
    // The approved Agents copy is in place, but no step goes through.
    assert.deepEqual(zh.rows, [['~/.agents/AGENTS.md', 'failed', 'damaged']])
    assert.deepEqual([zh.chips, en.chips], [['未生效'], ['Not in use']])
    for (const text of [...zh.notices, ...en.notices]) recovery(text)
    await rm(record(b))
    assert.ok(await n.settle())
    assert.equal(await b.copy('dsh'), 'Written by hand')
    const after = await n.list()
    assert.deepEqual(after.slots, [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }])
    assert.deepEqual(settings(after).rows, [['~/.agents/AGENTS.md', 'failed', 'occupied']])
    assert.equal(await raw(record(b)), undefined)
    await rename(b.slot('dsh'), join(b.root, 'handwritten.md'))
    assert.equal(await n.settle(), undefined)
    assert.deepEqual(settings(await n.list()).rows, [['~/.agents/AGENTS.md', 'kept', 'occupied']])
  }
)

check(
  'with a damaged record, a link added since is not in use, while links the copy already holds are',
  async t => {
    const c = await machine(t)
    await c.put('.agents/AGENTS.md', 'Agents rule')
    await c.put('.codex/AGENTS.md', 'Codex rule')
    const n = c.open()
    await c.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    await writeFile(record(c), '')
    await c.act(n, 'enableInstruction', '~/.codex/AGENTS.md')
    // AG writes nothing: the copy keeps the approved Agents text only.
    assert.equal(await n.settle(), undefined)
    assert.equal(await c.copy('agents'), 'Agents rule\n')
    assert.equal(await readFile(record(c), 'utf8'), '')
    const zh = settings(await n.list())
    assert.deepEqual(zh.rows, [
      ['~/.agents/AGENTS.md', 'kept', 'damaged'],
      ['~/.codex/AGENTS.md', 'failed', 'damaged']
    ])
    assert.deepEqual(zh.chips, ['仍在使用', '未生效'])
  }
)

check(
  'the pinned loader sees only approved copies through the guard before and after record repair',
  async t => {
    const m = await machine(t)
    await m.put('.dsh/AGENTS.md', 'OLD_MARK')
    await m.put('.agents/AGENTS.md', 'KEPT_MARK')
    const n = m.open()
    await m.act(n, 'enableInstruction', '~/.dsh/AGENTS.md')
    await m.act(n, 'enableInstruction', '~/.agents/AGENTS.md')
    const backup = await readFile(record(m))
    const pkg = '@deepseek-ai/dsh-agent-instructions'
    const { loadBaselineInstructions } = await import(pkg)
    const workspace = join(m.root, 'workspace')
    await mkdir(workspace)
    const read = async () =>
      (
        await loadBaselineInstructions({
          cwd: workspace,
          projectRoot: workspace,
          dshHome: m.dshHome,
          agentsHome: m.env.DSH_AGENTS_HOME,
          maxBytes: 65536
        })
      )?.text
    const { ctx, step } = context()
    const manager = toolManager(ctx, m.prefs(), () => true, n)
    t.after(() => manager.dispose())
    await writeFile(record(m), '')
    const calls: string[] = []
    const load = async () => calls.push(await read())
    await step(load)
    assert.match(calls[0], /OLD_MARK/)
    assert.match(calls[0], /KEPT_MARK/)
    await m.put('.dsh/AGENTS.md', 'UNREVIEWED_MARK')
    assert.match(await read(), /OLD_MARK/, 'without the guard the loader still reads the old file')
    await assert.rejects(step(load), held)
    assert.equal(calls.length, 1)
    await writeFile(record(m), backup)
    await step(load)
    assert.equal(calls.length, 2)
    assert.match(calls[1], /KEPT_MARK/)
    assert.doesNotMatch(calls[1], /OLD_MARK|UNREVIEWED_MARK/)
  }
)
