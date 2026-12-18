import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readdir, writeFile } from 'node:fs/promises'
import { checkedBook, contextFor, emptyBook, bytes } from '../src/memory.ts'
import { Connection } from '../src/main/client.ts'
import { execute } from '../src/main/engine.ts'
import { scratch, rejects, session, site } from './fixture.ts'

test('account and session books are independent, explicit and bounded by encoded bytes', () => {
  const a = emptyBook(),
    b = emptyBook()
  a.entries.push({ text: 'account', enabled: true }, { text: 'paused', enabled: false })
  b.instructions = 'local'
  assert.deepEqual(contextFor(a, b), {
    account: { notes: ['account'], instructions: '' },
    task: { notes: [], instructions: 'local' }
  })
  assert.equal(contextFor({ ...a, enabled: false }, emptyBook()), undefined)
  assert.deepEqual(checkedBook({ ...a, path: 'ignore' } as typeof a), a)
  assert.equal(bytes('测'), 3)
  for (const invalid of [
    { ...a, instructions: 'x\0' },
    { ...a, entries: [{ text: '   ', enabled: true }] },
    { ...a, entries: Array(41).fill({ text: 'note', enabled: true }) },
    { ...a, instructions: '🗂'.repeat(2049) },
    { ...b, entries: [{ text: '测'.repeat(2731), enabled: true }] },
    { ...b, entries: [{ text: 7, enabled: true }] }
  ])
    assert.throws(() => checkedBook(invalid), rejects('memory'))
})

test(
  'official AGENTS.md loader isolates both levels without inheriting host instructions or tools',
  { timeout: 90000 },
  async t => {
    const root = resolve(import.meta.dirname, '..'),
      scratchDir = await scratch(t)
    await writeFile(join(scratchDir, 'AGENTS.md'), 'HOST_SHOULD_NOT_APPEAR')
    await writeFile(join(scratchDir, 'CLAUDE.md'), 'OTHER_SHOULD_NOT_APPEAR')
    const sent: string[] = []
    const origin = await site(t, async (req, res) => {
      let raw = ''
      for await (const c of req) raw += c
      const body = JSON.parse(raw)
      assert.equal(body.tools?.length ?? 0, 0)
      sent.push(JSON.stringify(body.messages))
      const frame = (delta: unknown, stop: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-memory',
          created: 10000,
          model: 'ag-chat',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason: stop }]
        }) +
        '\n\n'
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(
        frame({ role: 'assistant', content: 'received' }, null) + frame({}, 'stop') + 'data: [DONE]\n\n'
      )
    })
    const connection = new Connection(origin, session(), async () => {})
    t.after(() => connection.stop())
    const globalBook = {
      ...emptyBook(),
      instructions: 'ACCOUNT_RULE',
      entries: [{ text: 'GLOBAL_NOTE', enabled: true }]
    }
    const localBook = {
      ...emptyBook(),
      instructions: 'SESSION_RULE',
      entries: [
        { text: 'LOCAL_NOTE', enabled: true },
        { text: 'HIDDEN_NOTE', enabled: false }
      ]
    }
    for (const context of [
      contextFor(globalBook, localBook),
      contextFor(globalBook),
      contextFor(undefined, localBook),
      undefined
    ]) {
      const r = await execute({
        runtime: {
          scratch: scratchDir,
          node: process.env.AG_TEST_NODE || join(root, 'node_modules/node-win-x64/bin/node.exe'),
          worker: process.env.AG_TEST_WORKER || join(root, 'runtime/worker.mjs')
        },
        connection,
        context,
        model: { id: 'ag-chat', images: false },
        blocks: [{ type: 'text', text: 'CURRENT_TASK' }],
        signal: AbortSignal.timeout(20000),
        phase: () => {},
        delta: () => {}
      })
      assert.equal(r.answer, 'received')
      assert.deepEqual(r.drafts, [])
      assert.deepEqual((await readdir(scratchDir)).sort(), ['AGENTS.md', 'CLAUDE.md'])
    }
    assert.equal(sent.length, 4)
    for (const [i, text] of sent.entries()) {
      assert.doesNotMatch(text, /SHOULD_NOT_APPEAR|ag-turn-|HIDDEN_NOTE|ag-test-|AG_RUN_PROOF/)
      assert.ok(text.includes('CURRENT_TASK'))
      for (const mark of ['ACCOUNT_RULE', 'GLOBAL_NOTE', 'SESSION_RULE', 'LOCAL_NOTE']) {
        const active = mark === 'ACCOUNT_RULE' || mark === 'GLOBAL_NOTE' ? i < 2 : i === 0 || i === 2
        assert.equal(text.split(mark).length - 1, active ? 1 : 0, mark + ' at step ' + i)
      }
    }
    assert.ok(sent[0].indexOf('ACCOUNT_RULE') < sent[0].indexOf('SESSION_RULE'))
  }
)
