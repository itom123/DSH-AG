// Direct, single-process regressions for both entry points. No Host, model,
// network, process controls or real profile. Each test owns its entire tree.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setLanguage } from '../src/i18n.ts'

const runtime = '../runtime/ag-ui/instructions.mjs'
const pane = '../src/native/instructions.mjs'
const {
  accountHomes,
  guardInstructions,
  heldNotice,
  instructionBarrier,
  instructionManager,
  instructionSources,
  settleInstructions
} = await import(runtime)
const { instructionView } = await import(pane)
const junction = process.platform === 'win32' ? 'junction' : 'dir'
const digest = (data: string) => createHash('sha256').update(data).digest('hex')
async function put(file: string, data: string | Buffer) {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, data)
}
async function fixture(t: TestContext) {
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(join(parent, 'ag-provenance-'))
  const home = join(root, 'home')
  const saved = { DSH_HOME: process.env.DSH_HOME, DSH_AGENTS_HOME: process.env.DSH_AGENTS_HOME }
  t.after(async () => {
    setLanguage('zh')
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    assert.equal(await realpath(root), root)
    assert.equal(dirname(root), parent)
    assert.match(basename(root), /^ag-provenance-[a-zA-Z0-9]+$/)
    await rm(root, { recursive: true, force: true })
  })
  function account(name = 'a') {
    const dsh = join(root, 'harness', name.repeat(64))
    const env = { DSH_HOME: dsh, DSH_AGENTS_HOME: join(dsh, 'agents') }
    const { files, ledger } = accountHomes(env, home)
    const sources = instructionSources(home)
    let prefs: Record<string, any> = {}
    const options = () => ({ env, home, initial: prefs.instructions, watch: false })
    // Reopen every time. No operation can depend on remembering damage in RAM.
    const use = async (fn: (manager: any) => Promise<any>) => {
      const manager = instructionManager(options())
      try {
        return await fn(manager)
      } finally {
        manager.dispose()
      }
    }
    const act = (source: number, op = 'enableInstruction') =>
      use(async m => {
        const { next } = await m.plan(prefs, { op, id: sources[source].id })
        prefs = next
        await m.commit(next.instructions)
      })
    const preview = (source: number) =>
      use(async m => {
        const { review } = await m.plan(prefs, { op: 'enableInstruction', id: sources[source].id })
        return review[0].preview
      })
    const blocked = async () => {
      let calls = 0
      let step: any
      const ctx = {
        on(event: string, fn: unknown) {
          if (event === 'agent/pre-step') step = fn
          return () => {}
        }
      }
      const check = async () => {
        await assert.rejects(
          step({ signal: new AbortController().signal, messages: [] }, async () => ++calls),
          (error: any) => {
            assert.equal(error.code, 'AG_INSTRUCTIONS_HELD')
            assert.ok(!error.message.includes(root))
            assert.doesNotMatch(error.message, /PRIVATE_|[a-f0-9]{32}/)
            return true
          }
        )
      }
      Object.assign(process.env, env)
      instructionBarrier.apply(ctx, { wait: 0 })
      await check()
      assert.ok((await settleInstructions(options()))?.slots.length)
      await use(async m => {
        const off = guardInstructions(ctx, m, () => true)
        try {
          await check()
          const data = await m.list()
          assert.ok(!JSON.stringify(data).includes(root))
          assert.doesNotMatch(JSON.stringify(data), /PRIVATE_/)
          for (const lang of ['zh', 'en']) {
            setLanguage(lang)
            const view = instructionView(data)
            assert.ok(view.notices.length && view.notices.every((n: any) => n.alert))
            assert.ok(view.linked.every((row: any) => row.chip.state !== 'ready'))
            assert.match(view.guidance.join(' '), /harness/)
            assert.match(view.notices[0].text, lang === 'zh' ? /暂停/ : /held/)
          }
        } finally {
          off()
        }
      })
      assert.equal(calls, 0)
    }
    return {
      dsh,
      env,
      files,
      ledger,
      sources,
      act,
      preview,
      blocked,
      use,
      list: () => use(m => m.list()),
      settle: () => settleInstructions(options())
    }
  }
  return { root, account }
}

test('a stale two-slot restore cannot partially revoke, replace or authorize the other slot', async t => {
  const { account } = await fixture(t)
  const a = account()
  await put(a.sources[0].path, 'PRIVATE_ONE')
  await put(a.sources[1].path, 'PRIVATE_OLD')
  await a.act(0)
  await a.act(1)
  const old = await readFile(a.ledger)
  await put(a.sources[1].path, 'PRIVATE_NEW')
  await a.act(1)
  const current = await readFile(a.ledger)
  await put(a.ledger, '{')
  await a.act(0, 'disableInstruction')
  await a.act(1, 'unlinkInstruction')
  for (const backup of [
    old,
    Buffer.from('{}'),
    Buffer.from('{'),
    Buffer.from('{"agents":["' + digest('PRIVATE_NEW\n') + '"]}')
  ]) {
    await put(a.ledger, backup)
    await a.blocked()
    assert.deepEqual(await readFile(a.ledger), backup)
    assert.equal(await readFile(a.files.dsh, 'utf8'), 'PRIVATE_ONE\n')
    assert.equal(await readFile(a.files.agents, 'utf8'), 'PRIVATE_NEW\n')
  }
  await put(a.ledger, current)
  assert.equal(await a.settle(), undefined)
  for (const file of [a.files.dsh, a.files.agents]) await assert.rejects(readFile(file), { code: 'ENOENT' })
})

test('identical handwritten text is safe only while approved and is never adopted', async t => {
  const { account, root } = await fixture(t)
  const a = account()
  await put(a.files.dsh, 'PRIVATE_HAND\n')
  await a.blocked()
  await put(a.sources[0].path, 'PRIVATE_HAND')
  await a.act(0)
  assert.equal(await a.settle(), undefined)
  assert.equal((await a.list()).rows[0].status, 'kept')
  await assert.rejects(readFile(a.ledger), { code: 'ENOENT' })
  await a.act(0, 'disableInstruction')
  await a.blocked()
  assert.equal(await readFile(a.files.dsh, 'utf8'), 'PRIVATE_HAND\n')
  await rename(a.files.dsh, join(root, 'saved.md'))
  await a.act(0)
  assert.equal((await a.list()).rows[0].status, 'ready')
  const backup = await readFile(a.ledger)
  await rename(a.files.dsh, join(root, 'owned.md'))
  await put(a.files.dsh, 'PRIVATE_HAND\n')
  assert.equal((await a.list()).rows[0].status, 'kept')
  await a.act(0, 'unlinkInstruction')
  await a.blocked()
  assert.deepEqual(await readFile(a.ledger), backup)
  assert.equal(await readFile(a.files.dsh, 'utf8'), 'PRIVATE_HAND\n')
})

test('a legacy digest grants no ownership and survives a move-aside and explicit review', async t => {
  const { account, root } = await fixture(t)
  const a = account()
  const approved = 'PRIVATE_APPROVED\n'
  await put(a.sources[0].path, approved)
  await a.act(0)
  const legacy = JSON.stringify({ dsh: [digest(approved)] })
  await put(a.ledger, legacy)
  // Existing source approval still permits an exact read. Disabling it
  // must neither delete that file nor let the old digest authorize a read.
  assert.equal(await a.settle(), undefined)
  assert.equal((await a.list()).rows[0].status, 'kept')
  await a.act(0, 'disableInstruction')
  await a.blocked()
  const held = await a.settle()
  for (const english of [true, false]) {
    const notice = heldNotice(held, english, true).message
    assert.match(notice, english ? /could not verify the copy record/ : /无法核对副本记录/)
    assert.match(notice, english ? /Do not resend it/ : /请勿重复发送/)
    assert.doesNotMatch(notice, /damaged|已损坏|PRIVATE_/)
  }

  const handwritten = 'PRIVATE_HAND\r\n'
  await put(a.files.agents, handwritten)
  const saved = [join(root, 'first.md'), join(root, 'second.md'), join(root, 'old.json')]
  await rename(a.files.dsh, saved[0])
  await a.blocked()
  await rename(a.files.agents, saved[1])
  assert.equal(await a.settle(), undefined)
  await rename(a.ledger, saved[2])
  // Discovering the saved text or opening its review cannot enable it.
  await put(a.sources[1].path, handwritten)
  assert.equal(await a.preview(1), 'PRIVATE_HAND')
  assert.equal(await a.settle(), undefined)
  for (const file of [a.files.dsh, a.files.agents, a.ledger])
    await assert.rejects(readFile(file), { code: 'ENOENT' })
  await a.act(1)
  assert.equal(await a.settle(), undefined)
  assert.deepEqual(
    (await a.list()).rows.map((r: any) => r.status),
    ['paused', 'ready']
  )
  assert.equal(JSON.parse(await readFile(a.ledger, 'utf8')).version, 2)
  assert.equal(await readFile(a.files.agents, 'utf8'), 'PRIVATE_HAND\n')
  await a.act(1, 'unlinkInstruction')
  for (const file of [a.files.dsh, a.files.agents]) await assert.rejects(readFile(file), { code: 'ENOENT' })
  assert.equal(await readFile(a.sources[1].path, 'utf8'), handwritten)
  assert.deepEqual(await Promise.all(saved.map(file => readFile(file, 'utf8'))), [
    approved,
    handwritten,
    legacy
  ])
})

test('moving the genuine file and its record to a different account grants no ownership', async t => {
  const { account } = await fixture(t)
  const a = account(),
    b = account('b')
  await put(a.sources[1].path, 'PRIVATE_A')
  await a.act(1)
  await rename(a.dsh, b.dsh)
  const saved = await readFile(b.ledger)
  await b.blocked()
  assert.deepEqual(await readFile(b.ledger), saved)
  assert.equal(await readFile(b.files.agents, 'utf8'), 'PRIVATE_A\n')
  await rename(b.ledger, b.ledger + '.aside')
  await b.blocked()
  await assert.rejects(readFile(b.ledger), { code: 'ENOENT' })
})

test('unverifiable sizes hold both entry points with empty, malformed and missing records', async t => {
  const { account } = await fixture(t)
  const a = account()
  for (const [i, size] of [61441, 245760, 245761, 1048576, 1048577].entries()) {
    if (i) await put(a.ledger, i % 2 ? '' : '{}')
    const file = i % 2 ? a.files.dsh : a.files.agents
    const bytes = Buffer.alloc(size, 97)
    await put(file, bytes)
    await a.blocked()
    assert.deepEqual(await readFile(file), bytes)
    await rename(file, file + '.' + size)
  }
})

test('a live manager rechecks both slots on every step and on a Settings refresh', async t => {
  const { account, root } = await fixture(t)
  const a = account()
  await put(a.sources[0].path, 'PRIVATE_OK')
  await a.act(0)
  await a.use(async m => {
    assert.equal(await m.settle(), undefined)
    await put(a.files.agents, 'PRIVATE_UNKNOWN')
    const held = await m.list()
    assert.equal(held.rows[0].status, 'failed')
    assert.ok(await m.settle())
    await rename(a.files.agents, join(root, 'saved.md'))
    assert.equal((await m.list()).rows[0].status, 'ready')
    assert.equal(await m.settle(), undefined)
    await put(a.files.dsh, 'PRIVATE_CHANGED')
    assert.ok(await m.settle())
    assert.equal(await readFile(a.files.dsh, 'utf8'), 'PRIVATE_CHANGED')
    assert.equal((await m.list()).rows[0].status, 'failed')
  })
})

test('a bad layout or non-file slot never counts as absence', async t => {
  const { account, root } = await fixture(t)
  const a = account()
  await mkdir(a.files.dsh, { recursive: true })
  await a.blocked()
  for (const env of [
    { ...a.env, DSH_AGENTS_HOME: join(root, 'other') },
    { ...a.env, DSH_HOME: a.dsh + '/..', DSH_AGENTS_HOME: join(root, 'harness', 'agents') }
  ]) {
    assert.ok(await settleInstructions({ env, home: join(root, 'home') }))
  }
})

for (const part of ['agents', 'state', 'account', 'harness', 'hardlink']) {
  test('redirected ' + part + ' is held even with an intact record and approved text', async t => {
    const { account, root } = await fixture(t)
    const a = account()
    await put(a.sources[1].path, 'PRIVATE_LINK')
    await a.act(1)
    assert.equal(await a.settle(), undefined)
    const saved = await readFile(a.ledger)
    const target = join(root, 'other')
    if (part === 'hardlink') {
      await link(a.files.agents, target)
    } else {
      const dir = part === 'account' ? a.dsh : part === 'harness' ? dirname(a.dsh) : join(a.dsh, part)
      await rename(dir, target)
      await symlink(target, dir, junction)
    }
    await a.blocked()
    await a.act(1, 'disableInstruction')
    await a.blocked()
    assert.equal(await readFile(a.files.agents, 'utf8'), 'PRIVATE_LINK\n')
    assert.deepEqual(await readFile(a.ledger), saved)
  })
}
