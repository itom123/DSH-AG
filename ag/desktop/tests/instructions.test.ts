import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { scratch } from './fixture.ts'
import { setLanguage } from '../src/i18n.ts'
import { instructionDialog } from '../src/main/instruction-review.ts'

const runtime = '../runtime/ag-ui/instructions.mjs',
  pane = '../src/native/instructions.mjs'
const notes = await import(runtime)
const { instructionManager, settleInstructions, inspect, accountHomes, compose, secretLike, localPath } =
  notes
const { maxSourceBytes } = notes
const { instructionView } = await import(pane)
const junction = process.platform === 'win32' ? 'junction' : 'dir'
type Row = { id: string; name: string; linked: boolean; status: string; problem?: string }
type Item = { name: string; chip?: { text: string }; info: string; actions: { label: string }[] }

// One OS home with several AG accounts, all inside a disposable folder. No
// test reads the real home, a real ~/.dsh or an installed AG profile.
async function machine(t: TestContext) {
  const root = await scratch(t)
  const home = join(root, 'home')
  await mkdir(home)
  async function account(name: string) {
    const dshHome = join(root, 'user-data', 'harness', name.repeat(64))
    await mkdir(dshHome, { recursive: true })
    const env = { DSH_HOME: dshHome, DSH_AGENTS_HOME: join(dshHome, 'agents') }
    let prefs: Record<string, any> = { links: [], roots: [], muted: ['image'] }
    const open = (options = {}) => {
      const manager = instructionManager({ home, env, initial: prefs.instructions, watch: false, ...options })
      t.after(() => manager.dispose())
      return manager
    }
    let m = open()
    const rows = async (known?: string[]): Promise<Row[]> => (await m.list(known)).rows
    const row = async (file: string, known?: string[]) => (await rows(known)).find(r => r.name === file)
    // The main process's order: plan, native consent, save, then commit.
    const act = async (op: string, file: string, known?: string[]) => {
      const target = await row(file, known)
      assert.ok(target, file)
      const { next, review } = await m.plan(prefs, { op, id: target.id }, known)
      prefs = next
      await m.commit(prefs.instructions)
      return review
    }
    const copy = (slot: 'dsh' | 'agents') => {
      const file = join(dshHome, ...(slot === 'dsh' ? [] : ['agents']), 'AGENTS.md')
      return readFile(file, 'utf8').catch(() => undefined)
    }
    return {
      dshHome,
      env,
      get m() {
        return m
      },
      prefs: () => prefs,
      restart(options = {}) {
        m.dispose()
        m = open(options)
      },
      rows,
      row,
      act,
      copy
    }
  }
  async function put(file: string, data: string | Uint8Array) {
    const path = join(home, ...file.split('/'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
    return path
  }
  return { root, home, account, put }
}

test('approved global files reach only this account’s official slots, in stock order, and revoke cleanly', async t => {
  const { account, put } = await machine(t)
  const a = await account('a')
  const sources = [
    await put('.dsh/AGENTS.md', 'DSH rule'),
    await put('.agents/AGENTS.md', 'Agents rule\r\nSecond line\r\n'),
    await put('.codex/AGENTS.md', 'Codex rule')
  ]
  const before = await Promise.all(sources.map(p => readFile(p)))
  const skill = join(a.dshHome, 'agents', 'skills', 'native', 'SKILL.md')
  await mkdir(dirname(skill), { recursive: true })
  await writeFile(skill, 'native skill')
  const listed = await a.rows()
  assert.deepEqual(
    listed.map(r => [r.name, r.status]),
    [
      ['~/.dsh/AGENTS.md', 'available'],
      ['~/.agents/AGENTS.md', 'available'],
      ['~/.codex/AGENTS.md', 'available']
    ]
  )
  // The renderer gets metadata only: no text and no machine path.
  const fields = ['active', 'bytes', 'destination', 'digest', 'id', 'lines', 'linked', 'name', 'slot']
  for (const row of listed) assert.deepEqual(Object.keys(row).sort(), [...fields, 'source', 'status'])
  assert.doesNotMatch(JSON.stringify(listed), /rule/)
  const [review] = await a.act('enableInstruction', '~/.agents/AGENTS.md')
  assert.equal(review.kind, 'instructions')
  assert.equal(review.destination, '$DSH_AGENTS_HOME/AGENTS.md')
  assert.equal(review.target, await realpath(sources[1]))
  assert.equal(review.preview, 'Agents rule\nSecond line')
  assert.equal(review.again, false)
  const saved = Object.keys(a.prefs().instructions[0]).sort()
  assert.deepEqual(saved, ['active', 'id', 'name', 'path', 'source', 'stamp'])
  assert.deepEqual(a.prefs().muted, ['image'])
  assert.equal(await a.copy('agents'), 'Agents rule\nSecond line\n')
  assert.equal(await a.copy('dsh'), undefined)
  await a.act('enableInstruction', '~/.dsh/AGENTS.md')
  await a.act('enableInstruction', '~/.codex/AGENTS.md')
  assert.equal(await a.copy('dsh'), 'DSH rule\n')
  assert.equal(
    await a.copy('agents'),
    'Agents rule\nSecond line\n\nInstructions linked from: ~/.codex/AGENTS.md\n\nCodex rule\n'
  )
  // Resuming the account keeps the approved copies without rewriting them.
  const written = (await stat(join(a.dshHome, 'AGENTS.md'))).mtimeMs
  a.restart()
  assert.deepEqual(
    (await a.rows()).map(r => r.status),
    ['ready', 'ready', 'ready']
  )
  await a.m.commit(a.prefs().instructions)
  assert.equal((await stat(join(a.dshHome, 'AGENTS.md'))).mtimeMs, written)
  await a.act('disableInstruction', '~/.agents/AGENTS.md')
  assert.equal(await a.copy('agents'), 'Instructions linked from: ~/.codex/AGENTS.md\n\nCodex rule\n')
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.status, 'paused')
  // Resuming an unchanged file asks again, without calling it changed.
  const [resumed] = await a.act('enableInstruction', '~/.agents/AGENTS.md')
  assert.equal(resumed.again, false)
  await a.act('disableInstruction', '~/.agents/AGENTS.md')
  await a.act('unlinkInstruction', '~/.codex/AGENTS.md')
  await a.act('unlinkInstruction', '~/.agents/AGENTS.md')
  assert.equal(await a.copy('agents'), undefined)
  await a.act('unlinkInstruction', '~/.dsh/AGENTS.md')
  assert.equal(await a.copy('dsh'), undefined)
  assert.deepEqual(a.prefs().instructions, [])
  assert.deepEqual(JSON.parse(await readFile(join(a.dshHome, 'state', 'ag-instructions.json'), 'utf8')), {})
  assert.equal(await readFile(skill, 'utf8'), 'native skill')
  assert.deepEqual(await Promise.all(sources.map(p => readFile(p))), before)
})

test('edits, moves and re-pointed links need another review; unusable files are refused with a reason', async t => {
  const { root, home, account, put } = await machine(t)
  const a = await account('b')
  const store = join(root, 'store')
  for (const name of ['one', 'two']) {
    await mkdir(join(store, name), { recursive: true })
    await writeFile(join(store, name, 'AGENTS.md'), 'Rule one')
  }
  // ~/.agents is a junction or symlink into a dotfiles folder.
  await symlink(join(store, 'one'), join(home, '.agents'), junction)
  await a.act('enableInstruction', '~/.agents/AGENTS.md')
  assert.equal(await a.copy('agents'), 'Rule one\n')
  await writeFile(join(store, 'one', 'AGENTS.md'), 'Rule one, edited')
  await a.m.reconcile()
  assert.equal(await a.copy('agents'), undefined)
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.problem, 'changed')
  const [again] = await a.act('enableInstruction', '~/.agents/AGENTS.md')
  assert.equal(again.again, true)
  assert.equal(await a.copy('agents'), 'Rule one, edited\n')
  // The same text behind a different target is still a change.
  await writeFile(join(store, 'two', 'AGENTS.md'), 'Rule one, edited')
  await rename(join(home, '.agents'), join(home, '.agents-one'))
  await symlink(join(store, 'two'), join(home, '.agents'), junction)
  await a.m.reconcile()
  assert.equal(await a.copy('agents'), undefined)
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.problem, 'changed')
  // Restoring the approved target needs no new consent.
  await rename(join(home, '.agents'), join(home, '.agents-two'))
  await rename(join(home, '.agents-one'), join(home, '.agents'))
  await a.m.reconcile()
  assert.equal(await a.copy('agents'), 'Rule one, edited\n')
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.status, 'ready')
  // A moved file or a dangling link stays listed as missing until unlinked.
  await rename(join(store, 'one', 'AGENTS.md'), join(store, 'one', 'moved.md'))
  await a.m.reconcile()
  assert.equal(await a.copy('agents'), undefined)
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.problem, 'missing')
  await rm(join(store, 'one'), { recursive: true })
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.problem, 'missing')
  await a.act('unlinkInstruction', '~/.agents/AGENTS.md')
  assert.equal(await a.row('~/.agents/AGENTS.md'), undefined)
  for (const [data, problem] of [
    [Buffer.alloc(maxSourceBytes + 1, 97), 'limit'],
    ['line\0zero', 'unsupported'],
    [Buffer.from([0x52, 0xc3, 0x28]), 'unsupported'],
    [' \n\t\n', 'empty'],
    ['Use token = abcdefghijklmnopqrstuvwxyz0123 here', 'secret']
  ] as const) {
    await put('.dsh/AGENTS.md', data)
    const found = await a.row('~/.dsh/AGENTS.md')
    assert.equal(found?.problem, problem)
    await assert.rejects(a.m.plan(a.prefs(), { op: 'enableInstruction', id: found?.id }))
  }
  await rm(join(home, '.dsh', 'AGENTS.md'))
  await mkdir(join(home, '.dsh', 'AGENTS.md'))
  assert.equal((await a.row('~/.dsh/AGENTS.md'))?.problem, 'unsupported')
  for (const path of ['\\\\server\\share\\AGENTS.md', '//server/share/AGENTS.md', 'relative/AGENTS.md'])
    assert.equal(localPath(path), false)
  assert.equal(await a.copy('dsh'), undefined)
})

test('another account, AG’s own copies and foreign files are never used, exposed or overwritten', async t => {
  const { root, home, account, put } = await machine(t)
  const a = await account('c'),
    b = await account('d')
  const source = await put('.agents/AGENTS.md', 'Shared rule')
  const original = await readFile(source)
  await a.act('enableInstruction', '~/.agents/AGENTS.md')
  assert.equal(await a.copy('agents'), 'Shared rule\n')
  // Account B sees the same file as unlinked and gets nothing until it asks.
  assert.equal((await b.row('~/.agents/AGENTS.md'))?.linked, false)
  await b.m.reconcile()
  assert.equal(await b.copy('agents'), undefined)
  // An account's copy is never a source, even through a junction.
  await symlink(join(a.dshHome, 'agents'), join(home, '.codex'), junction)
  assert.equal((await b.row('~/.codex/AGENTS.md'))?.problem, 'unsupported')
  assert.equal((await a.row('~/.codex/AGENTS.md'))?.problem, 'unsupported')
  // A slot file AG did not write is reported and left alone.
  await mkdir(join(b.dshHome, 'agents'))
  await writeFile(join(b.dshHome, 'agents', 'AGENTS.md'), 'Written by hand')
  await b.act('enableInstruction', '~/.agents/AGENTS.md')
  assert.equal(await b.copy('agents'), 'Written by hand')
  assert.equal((await b.row('~/.agents/AGENTS.md'))?.problem, 'occupied')
  await rm(join(b.dshHome, 'agents', 'AGENTS.md'))
  await b.m.reconcile()
  assert.equal(await b.copy('agents'), 'Shared rule\n')
  // A junctioned account folder could reach a real folder. Never write or delete through it,
  // whether that folder holds the source or no AGENTS.md at all.
  const c = await account('e'),
    e = await account('j')
  const spare = join(root, 'spare')
  await mkdir(spare)
  await symlink(join(home, '.agents'), join(c.dshHome, 'agents'), junction)
  await symlink(spare, join(e.dshHome, 'agents'), junction)
  await put('.gemini/GEMINI.md', 'Gemini rule')
  await c.act('enableInstruction', '~/.agents/AGENTS.md')
  await e.act('enableInstruction', '~/.gemini/GEMINI.md')
  assert.equal((await c.row('~/.agents/AGENTS.md'))?.problem, 'occupied')
  assert.equal((await e.row('~/.gemini/GEMINI.md'))?.problem, 'occupied')
  assert.deepEqual(await readdir(spare), [])
  await c.act('unlinkInstruction', '~/.agents/AGENTS.md')
  await e.act('unlinkInstruction', '~/.gemini/GEMINI.md')
  assert.deepEqual(await readFile(source), original)
  assert.deepEqual(await readdir(spare), [])
  // Outside AG's per-account layout the feature stays off and writes nothing.
  const id = a.prefs().instructions[0].id
  for (const env of [
    { DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.dsh', 'agents') },
    { DSH_HOME: join(root, 'user-data', 'harness', 'x'), DSH_AGENTS_HOME: join(home, '.agents') },
    { DSH_HOME: join(root, 'elsewhere', 'x'), DSH_AGENTS_HOME: join(root, 'elsewhere', 'x', 'agents') },
    { DSH_HOME: 'relative', DSH_AGENTS_HOME: join('relative', 'agents') },
    {}
  ]) {
    assert.equal(accountHomes(env, home), undefined)
    const m = instructionManager({ home, env, initial: a.prefs().instructions, watch: false })
    t.after(() => m.dispose())
    assert.deepEqual(await m.list(), { ready: false, rows: [] })
    await assert.rejects(m.plan(a.prefs(), { op: 'disableInstruction', id }))
    await m.commit([])
  }
  await assert.rejects(stat(join(home, '.dsh')))
  assert.deepEqual(await readFile(source), original)
})

test('the same text is sent once, and the shared budget is enforced before linking', async t => {
  const { home, account, put } = await machine(t)
  const a = await account('f')
  await put('.agents/AGENTS.md', 'Same rule')
  await put('.dsh/AGENTS.md', '\nSame rule\n')
  await symlink(join(home, '.agents'), join(home, '.codex'), junction)
  await a.act('enableInstruction', '~/.agents/AGENTS.md')
  for (const file of ['~/.dsh/AGENTS.md', '~/.codex/AGENTS.md']) {
    const row = await a.row(file)
    assert.equal(row?.problem, 'duplicate')
    await assert.rejects(a.m.plan(a.prefs(), { op: 'enableInstruction', id: row?.id }))
  }
  // Text the account already keeps in AG's own instructions is not linked again.
  const b = await account('g')
  const known = ['My notes\r\n\r\nSame rule']
  assert.equal((await b.row('~/.agents/AGENTS.md', known))?.problem, 'duplicate')
  await assert.rejects(b.act('enableInstruction', '~/.agents/AGENTS.md', known))
  assert.equal(await b.copy('agents'), undefined)
  assert.deepEqual(
    compose([
      { slot: 'agents', order: 1, native: true, name: '~/.agents/AGENTS.md', text: 'x', digest: 'd' },
      { slot: 'dsh', order: 0, native: true, name: '~/.dsh/AGENTS.md', text: 'x', digest: 'd' }
    ]),
    { dsh: 'x\n', agents: undefined }
  )
  const c = await account('h')
  await put('.config/opencode/AGENTS.md', 'a'.repeat(35 * 1024))
  await put('.gemini/GEMINI.md', 'b'.repeat(30 * 1024))
  await c.act('enableInstruction', '~/.config/opencode/AGENTS.md')
  await assert.rejects(c.act('enableInstruction', '~/.gemini/GEMINI.md'))
  assert.equal(
    await c.copy('agents'),
    'Instructions linked from: ~/.config/opencode/AGENTS.md\n\n' + 'a'.repeat(35 * 1024) + '\n'
  )
})

test('a watched source that changes drops its copy without user action', async t => {
  const { account, put } = await machine(t)
  const a = await account('i')
  const path = await put('.agents/AGENTS.md', 'Watched rule')
  await a.act('enableInstruction', '~/.agents/AGENTS.md')
  a.restart({ watch: true, interval: 25 })
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.status, 'ready')
  await writeFile(path, 'Edited')
  for (let i = 0; i < 150 && (await a.copy('agents')) !== undefined; i++)
    await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(await a.copy('agents'), undefined)
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.problem, 'changed')
})

// A drive that does not answer until the test lets it: the source read waits
// on `release`, as a sleeping disk or a cloud placeholder would.
function stalled(file: string) {
  let release = () => {}
  const held = new Promise<void>(resolve => (release = resolve))
  const read = async (c: { name: string }, harness: string) => {
    if (c.name === file) await held
    return inspect(c, harness)
  }
  return { read, release }
}
// True when `path` lies in a private folder from scratch() that no longer exists.
async function removedScratch(path: string) {
  const root = await realpath(tmpdir())
  for (let folder = path; dirname(folder) !== folder; folder = dirname(folder))
    if (dirname(folder) === root && /^ag-test-[a-zA-Z0-9]+$/.test(basename(folder)))
      return stat(folder).then(
        () => false,
        (error: NodeJS.ErrnoException) => error.code === 'ENOENT'
      )
  return false
}
// Another program holds the copy open without delete sharing (Windows), or
// its folder is read-only (elsewhere), so AG cannot remove it.
async function pin(t: TestContext, file: string) {
  if (process.platform !== 'win32') {
    const folder = dirname(file)
    await chmod(folder, 0o500)
    let readOnly = true
    // Runs once, from the test or as its last hook. Hooks run in the order
    // they were added, so the scratch folder may already be gone; only that
    // is not an error.
    const release = async () => {
      if (!readOnly) return
      try {
        await chmod(folder, 0o700)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !(await removedScratch(folder))) throw error
      }
      readOnly = false
    }
    t.after(release)
    return release
  }
  const script =
    "$f=[IO.File]::Open($env:AG_TEST_LOCK,'Open','Read','Read');[Console]::Out.WriteLine('locked');[void][Console]::In.ReadLine();$f.Close()"
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, AG_TEST_LOCK: file },
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true
  })
  const release = async () => {
    if (child.exitCode !== null) return
    child.stdin.end('\n')
    await once(child, 'exit')
  }
  t.after(release)
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', data => String(data).includes('locked') && resolve())
    child.once('exit', () => reject(Error('lock helper exited')))
  })
  return release
}

test('before DSH starts, copies are checked: stale ones go, valid and foreign ones stay untouched', async t => {
  const { home, account, put } = await machine(t)
  const a = await account('m')
  await put('.dsh/AGENTS.md', 'Kept rule')
  await put('.agents/AGENTS.md', 'Old rule')
  await a.act('enableInstruction', '~/.dsh/AGENTS.md')
  await a.act('enableInstruction', '~/.agents/AGENTS.md')
  a.m.dispose()
  const kept = (await stat(join(a.dshHome, 'AGENTS.md'))).mtimeMs
  // While AG is closed the source changes.
  await put('.agents/AGENTS.md', 'New rule')
  const settle = (initial = a.prefs().instructions) => settleInstructions({ home, env: a.env, initial })
  await settle()
  assert.equal(await a.copy('dsh'), 'Kept rule\n')
  assert.equal((await stat(join(a.dshHome, 'AGENTS.md'))).mtimeMs, kept)
  assert.equal(await a.copy('agents'), undefined)
  // Another program puts its own file in the slot AG no longer uses, and
  // saved settings paused every link while the DSH copy stayed.
  await writeFile(join(a.dshHome, 'agents', 'AGENTS.md'), 'Written by hand')
  await settle(a.prefs().instructions.map((x: { active: boolean }) => ({ ...x, active: false })))
  assert.equal(await a.copy('dsh'), undefined)
  assert.equal(await a.copy('agents'), 'Written by hand')
  await settle([])
  assert.equal(await a.copy('agents'), 'Written by hand')
  // Outside AG's account layout the check does nothing at all.
  await put('.dsh/AGENTS.md', 'Kept rule')
  await settleInstructions({ home, env: {}, initial: a.prefs().instructions })
  assert.equal(await a.copy('agents'), 'Written by hand')
  assert.equal(await readFile(join(home, '.dsh', 'AGENTS.md'), 'utf8'), 'Kept rule')
})

test('a check that cannot finish in time withdraws only AG copies, and verified ones return later', async t => {
  const { home, account, put } = await machine(t)
  const a = await account('n')
  await put('.agents/AGENTS.md', 'Slow rule')
  await a.act('enableInstruction', '~/.agents/AGENTS.md')
  await writeFile(join(a.dshHome, 'AGENTS.md'), 'Foreign rule')
  a.m.dispose()
  // Before launch: bounded, and the late result of the slow check is never written.
  const late = stalled('~/.agents/AGENTS.md')
  const started = Date.now()
  await settleInstructions({ home, env: a.env, initial: a.prefs().instructions, limit: 60, read: late.read })
  assert.ok(Date.now() - started < 5000)
  assert.equal(await a.copy('agents'), undefined)
  assert.equal(await a.copy('dsh'), 'Foreign rule')
  late.release()
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(await a.copy('agents'), undefined)
  a.restart()
  await a.m.reconcile()
  assert.equal(await a.copy('agents'), 'Slow rule\n')
  // Before a step: the same, then a later check puts the verified copy back.
  const slow = stalled('~/.agents/AGENTS.md')
  a.restart({ limit: 60, read: slow.read })
  await a.m.settle()
  assert.equal(await a.copy('agents'), undefined)
  // Copies are already out, so the next steps do not wait for the drive.
  await a.m.settle()
  slow.release()
  await a.m.reconcile()
  assert.equal(await a.copy('agents'), 'Slow rule\n')
  // Restoring the approved copy does not release the unverified sibling.
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.status, 'failed')
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.problem, 'held')
  assert.equal(await a.copy('dsh'), 'Foreign rule')
  assert.ok(await a.m.settle())
  await rename(join(a.dshHome, 'AGENTS.md'), join(a.dshHome, 'saved.md'))
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.status, 'ready')
  // A step that is cancelled first never withdraws anything.
  const held = stalled('~/.agents/AGENTS.md')
  a.restart({ limit: 60000, read: held.read })
  const stop = new AbortController()
  const pending = a.m.settle(stop.signal)
  stop.abort()
  await pending
  assert.equal(await a.copy('agents'), 'Slow rule\n')
  held.release()
  await a.m.reconcile()
  assert.equal(await a.copy('agents'), 'Slow rule\n')
})

test('the check before each step sees an edit the file watcher has not reported yet', async t => {
  const { account, put } = await machine(t)
  const a = await account('o')
  const path = await put('.agents/AGENTS.md', 'Watched rule')
  await a.act('enableInstruction', '~/.agents/AGENTS.md')
  a.restart({ watch: true, interval: 60000 })
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.status, 'ready')
  await writeFile(path, 'Edited')
  await a.m.settle()
  assert.equal(await a.copy('agents'), undefined)
  assert.equal((await a.row('~/.agents/AGENTS.md'))?.problem, 'changed')
})

test('Settings report both unapproved files and old copies AG could not remove as blocking', async t => {
  const { account, put } = await machine(t)
  const a = await account('p')
  await put('.dsh/AGENTS.md', 'Paused rule')
  await mkdir(join(a.dshHome, 'agents'), { recursive: true })
  await writeFile(join(a.dshHome, 'agents', 'AGENTS.md'), 'Written by hand')
  assert.deepEqual((await a.m.list()).slots, [
    { slot: 'agents', destination: '$DSH_AGENTS_HOME/AGENTS.md', state: 'unverified' }
  ])
  await a.act('enableInstruction', '~/.dsh/AGENTS.md')
  assert.equal((await a.m.list()).slots.length, 1)
  const release = await pin(t, join(a.dshHome, 'AGENTS.md'))
  await a.act('disableInstruction', '~/.dsh/AGENTS.md')
  const listed = await a.m.list()
  assert.equal(listed.rows.find((r: Row) => r.name === '~/.dsh/AGENTS.md')?.status, 'paused')
  assert.deepEqual(listed.slots, [
    { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'stale' },
    { slot: 'agents', destination: '$DSH_AGENTS_HOME/AGENTS.md', state: 'unverified' }
  ])
  // The check before a step tries again, cannot remove the copy, and holds
  // the step (instruction-hold.test.ts). The unapproved handwritten file also holds it.
  const held = await a.m.settle()
  assert.deepEqual(
    held.slots.map((s: { slot: string; reason: string }) => [s.slot, s.reason]),
    [
      ['dsh', 'stale'],
      ['agents', 'unverified']
    ]
  )
  assert.equal(await a.copy('dsh'), 'Paused rule\n')
  await release()
  // Refresh retries.
  assert.deepEqual((await a.m.list()).slots, [
    { slot: 'agents', destination: '$DSH_AGENTS_HOME/AGENTS.md', state: 'unverified' }
  ])
  assert.equal(await a.copy('dsh'), undefined)
  assert.equal(await a.copy('agents'), 'Written by hand')
  assert.ok(await a.m.settle())
  await rename(join(a.dshHome, 'agents', 'AGENTS.md'), join(a.dshHome, 'saved.md'))
  assert.equal(await a.m.settle(), undefined)
})

test('credential shapes are refused and ordinary instructions are not', () => {
  for (const text of [
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'key sk-proj-abcdefghijklmnopqrstuvwxyz',
    'ghp_' + 'a'.repeat(36),
    'AKIAABCDEFGHIJKLMNOP',
    'password: hunter2hunter2hunter2',
    'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
    'agd1.' + 'a'.repeat(12) + '.' + 'b'.repeat(12)
  ])
    assert.ok(secretLike(text), text)
  for (const text of [
    'Use the gh CLI and never print a token.',
    'SUB2API_ADMIN_API_KEY exists only in project sessions.',
    'Keep risk-assessment and task-tracking notes short.',
    'Password prompts go to the secret card.'
  ])
    assert.equal(secretLike(text), false, text)
})

test('consent and settings wording are bilingual, plain and metadata only', () => {
  const review = {
    name: '~/.agents/AGENTS.md‮',
    target: '/home/u/.agents/AGENTS.md',
    source: 'Agents',
    destination: '$DSH_AGENTS_HOME/AGENTS.md',
    bytes: 2048,
    lines: 1,
    digest: '0123456789abcdef',
    preview: 'Rule⁦ one'
  }
  const zh = instructionDialog(review)
  assert.equal(zh.message, '在此账户中使用这份全局指令？')
  assert.deepEqual(zh.buttons, ['取消', '在此账户使用', '查看来源文件'])
  assert.match(zh.detail, /^~\/\.agents\/AGENTS\.md {2}· {2}Agents\n/)
  assert.match(zh.detail, /\n2\.0 KB {2}· {2}1 行 {2}· {2}SHA-256 0123456789ab\n/)
  assert.match(zh.detail, / {2}Rule one/)
  assert.doesNotMatch(zh.detail, /[‪-‮⁦-⁩]/)
  const rows = [
    ['~/.dsh/AGENTS.md', true, true, 'ready', undefined, 10, 2],
    ['~/.agents/AGENTS.md', true, true, 'failed', 'changed'],
    ['~/.codex/AGENTS.md', true, false, 'paused'],
    ['~/.gemini/GEMINI.md', false, false, 'available', 'secret'],
    ['~/.config/opencode/AGENTS.md', false, false, 'available', undefined, 2048, 3]
  ].map(([name, linked, active, status, problem, bytes, lines], i) => ({
    id: String(i),
    name,
    source: 'Test',
    destination: '$DSH_AGENTS_HOME/AGENTS.md',
    linked,
    active,
    status,
    ...(problem ? { problem } : {}),
    ...(bytes ? { bytes, lines } : {})
  }))
  const summary = (items: Item[]) =>
    items.map(x => [x.name, x.chip?.text, x.info, x.actions.map(a => a.label)])
  const slots = [
    { slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'stale' },
    { slot: 'agents', destination: '$DSH_AGENTS_HOME/AGENTS.md', state: 'unsafe' }
  ]
  setLanguage('en')
  try {
    const en = instructionDialog({ ...review, again: true })
    assert.equal(en.message, 'Review the changed global instructions?')
    assert.deepEqual(en.buttons, ['Cancel', 'Use in this account', 'Show source file'])
    assert.match(en.detail, /1 line {2}·/)
    assert.match(en.detail, /Read before project instructions as: \$DSH_AGENTS_HOME\/AGENTS\.md/)
    const view = instructionView({ ready: true, rows })
    assert.deepEqual(summary(view.linked), [
      ['~/.dsh/AGENTS.md', 'Enabled', '10 B  ·  2 lines', ['Disable', 'Unlink']],
      ['~/.agents/AGENTS.md', 'Not in use', 'Source changed. Review before use.', ['Review', 'Unlink']],
      ['~/.codex/AGENTS.md', 'Disabled', '', ['Enable', 'Unlink']]
    ])
    assert.deepEqual(summary(view.found), [
      ['~/.gemini/GEMINI.md', undefined, 'Looks like it contains a credential, so it cannot be linked', []],
      ['~/.config/opencode/AGENTS.md', undefined, '2.0 KB  ·  3 lines', ['Link']]
    ])
    assert.deepEqual(view.linked[1].details, [
      'After the file is moved, replaced or edited, it is used only after you review it again.',
      'Account copy: $DSH_AGENTS_HOME/AGENTS.md'
    ])
    assert.deepEqual(instructionView({ ready: true, rows, slots }).notices, [
      {
        slot: 'dsh',
        alert: true,
        text: '$DSH_HOME/AGENTS.md: AG could not update this copy. Until AG removes it, new requests are held so DSH does not send its earlier text, including files you disabled or unlinked. Close any program using the file or allow changes, then refresh.'
      },
      {
        slot: 'agents',
        alert: true,
        text: '$DSH_AGENTS_HOME/AGENTS.md: Requests are held. Check the account folder, agents and state for redirects. Restore ordinary local folders and files without changing link targets. Move unreadable files or files over 60 KB aside for safekeeping and refresh.'
      }
    ])
  } finally {
    setLanguage('zh')
  }
  assert.deepEqual(
    instructionView({ ready: true, rows, slots }).notices.map((n: { text: string }) => n.text),
    [
      '$DSH_HOME/AGENTS.md：AG 无法更新这份副本。在 AG 移除它之前，新的请求会暂停，以免 DSH 发送其中较早的文字，包括已停用或已解除链接的文件。请关闭正在使用此文件的程序或允许修改，然后点刷新。',
      '$DSH_AGENTS_HOME/AGENTS.md：请求已暂停。请检查账户文件夹、agents 和 state 是否被重定向。若有链接，请恢复为本机普通文件夹或文件，不要修改链接目标。请保留无法读取或超过 60 KB 的文件，将它移出后点刷新。'
    ]
  )
  assert.deepEqual(
    instructionView({ ready: true, rows, slots: [{ slot: 'dsh', state: 'other' }] }).notices,
    []
  )
  assert.deepEqual(summary(instructionView({ ready: true, rows }).found)[1], [
    '~/.config/opencode/AGENTS.md',
    undefined,
    '2.0 KB  ·  3 行',
    ['链接']
  ])
  assert.equal(instructionView({ ready: false, rows: [] }).ready, false)
})

test('Settings explain a damaged record and how to recover, in either language, without paths', () => {
  const row = (name: string, status: string) => ({
    id: name,
    name,
    source: 'Test',
    destination: '$DSH_AGENTS_HOME/AGENTS.md',
    linked: true,
    active: true,
    status,
    problem: 'damaged'
  })
  // A file AG cannot vouch for holds every step: no link is in use.
  const rows = [row('~/.agents/AGENTS.md', 'failed')]
  const slots = [{ slot: 'dsh', destination: '$DSH_HOME/AGENTS.md', state: 'unverified' }]
  // Steps go through: a link whose approved text DSH still reads is in use,
  // one added since (AG writes nothing meanwhile) is not.
  const read = [row('~/.agents/AGENTS.md', 'kept'), row('~/.codex/AGENTS.md', 'failed')]
  const chips = (view: { linked: Item[] }) => view.linked.map(x => x.chip?.text)
  const zh = instructionView({ ready: true, rows, slots })
  assert.deepEqual(zh.notices, [
    {
      slot: 'dsh',
      alert: true,
      text: '$DSH_HOME/AGENTS.md：请求已暂停。此文件与当前核对过的指令不符。仅当本账户的备份与两处副本都相符时，才可恢复 $DSH_HOME/state/ag-instructions.json。若不确定，请先把两处现有的 AGENTS.md 分别移出到不同的备份文件夹，不要删除。再移出记录（如有），然后点刷新。'
    }
  ])
  assert.deepEqual(chips(zh), ['未生效'])
  assert.equal(zh.linked[0].info, 'AG 无法核对副本记录')
  assert.deepEqual(zh.linked[0].details, [
    'AG 不会改动副本。请求未暂停时，仍会读取只含已核对文字的副本。仅当本账户的备份与两处副本都相符时，才可恢复 $DSH_HOME/state/ag-instructions.json。若不确定，请先移出并保留两处副本，再移出记录，然后点刷新。',
    '账户副本：$DSH_AGENTS_HOME/AGENTS.md'
  ])
  // Disabling and unlinking stay available; they change saved settings only.
  assert.deepEqual(
    zh.linked[0].actions.map((a: { label: string }) => a.label),
    ['停用', '解除链接']
  )
  const zhRead = instructionView({ ready: true, rows: read, slots: [] })
  assert.deepEqual(chips(zhRead), ['仍在使用', '未生效'])
  assert.deepEqual(
    zhRead.linked.map((x: Item) => [x.info, x.actions.map(a => a.label)]),
    [
      ['AG 无法核对副本记录', ['停用', '解除链接']],
      ['AG 无法核对副本记录', ['停用', '解除链接']]
    ]
  )
  assert.deepEqual(zhRead.notices, [])
  setLanguage('en')
  try {
    const en = instructionView({ ready: true, rows, slots })
    assert.deepEqual(en.notices, [
      {
        slot: 'dsh',
        alert: true,
        text: '$DSH_HOME/AGENTS.md: Requests are held. This file does not match the instructions you currently approve. Restore $DSH_HOME/state/ag-instructions.json only from a backup for this account that matches both locations. If unsure, move each existing AGENTS.md outside the account folder into a separate backup folder. Do not delete them. Then move the record aside if present and refresh.'
      }
    ])
    assert.deepEqual(chips(en), ['Not in use'])
    assert.equal(en.linked[0].info, 'AG could not verify the copy record')
    assert.equal(
      en.linked[0].details[0],
      'AG leaves the copies untouched. When requests can proceed, a copy containing only approved text is still read. Restore $DSH_HOME/state/ag-instructions.json only from a backup for this account that matches both locations. If unsure, move both copies aside for safekeeping, then move the record aside and refresh.'
    )
    assert.deepEqual(chips(instructionView({ ready: true, rows: read, slots: [] })), [
      'Still in use',
      'Not in use'
    ])
    for (const text of [...en.notices.map((n: { text: string }) => n.text), ...en.linked[0].details])
      assert.ok(!/[A-Za-z]:[\\/]|\\/.test(text), 'machine path in Settings')
  } finally {
    setLanguage('zh')
  }
})
