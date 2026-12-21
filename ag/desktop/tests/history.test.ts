import test from 'node:test'
import assert from 'node:assert/strict'
import {
  appendFile,
  truncate,
  mkdtemp,
  readFile,
  rm,
  symlink,
  mkdir,
  writeFile,
  link
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { LocalLibrary } from '../src/main/library.ts'
import {
  threadNames,
  threadTree,
  ownerOf,
  lastText,
  handoffText,
  type Directory
} from '../src/native/threads.ts'
import { Problem } from '../src/shared.ts'
const { localFixture } = await import('./lab/' + 'local-fixture.mjs')
const { decodeHistory, safeText } = await import('../runtime/ag-ui/' + 'history-text.mjs')
const rejects = (code: string) => (e: unknown) => e instanceof Problem && e.code === code
async function fixture(t: import('node:test').TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'ag-history-'))
  const stop = new AbortController()
  const runtime = { node: process.execPath, scratch: home, worker: resolve('runtime/worker.mjs') }
  const book = new LocalLibrary(runtime, home, stop.signal)
  t.after(async () => {
    stop.abort()
    await rm(home, { recursive: true, force: true, maxRetries: 4 })
  })
  await localFixture(home)
  return { book, home, stop }
}
test('six local stores and two T3 schema generations import only the selected text', async t => {
  const { home, book } = await fixture(t)
  const db = join(home, '.t3/userdata/statev2.sqlite')
  const bytes = await readFile(db)
  const { available } = await book.sources()
  assert.deepEqual(available.sort(), ['claude', 'codex', 'codex-old', 'dsh', 'dsh-db', 't3'])
  for (const store of available) {
    const { items } = await book.list(store)
    assert.equal(items.length, store === 't3' ? 2 : 1, store)
    for (const row of items) {
      assert.equal(Object.hasOwn(row, 'ref'), false)
      const clean = await book.preview(row.key)
      assert.match(clean.items[0].text, /LocalPlan43/)
      assert.match(clean.items[1].text, /ImportedAnswer43/)
      assert.doesNotMatch(JSON.stringify(clean), /NeverReplay|Hidden|simulatedOnly|Blocked|PrivateFolder/)
      assert.equal(clean.redacted, store.startsWith('codex'))
      await assert.rejects(
        book.import('fake', async () => ({})),
        rejects('historyChanged')
      )
      const receipt = await book.import(clean.ticket, async (source, messages) => {
        assert.equal(source, store)
        assert.deepEqual(messages, clean.items)
        return { session: 'own-session' }
      })
      assert.equal(receipt.session, 'own-session')
      await assert.rejects(
        book.import(clean.ticket, async () => ({})),
        rejects('historyChanged')
      )
    }
  }
  assert.deepEqual(await readFile(db), bytes)
})
test('no path from renderer and no reads through symlinks, stale directory entries or linked files', async t => {
  const { home, book, stop } = await fixture(t)
  const outside = join(home, 'elsewhere')
  const root = join(home, '.codex/sessions')
  await mkdir(outside)
  const hidden = join(outside, 'rollout-hidden.jsonl')
  await writeFile(hidden, 'not an approved source')
  await symlink(outside, join(root, 'other'), process.platform === 'win32' ? 'junction' : 'dir')
  await link(hidden, join(root, 'rollout-linked.jsonl'))
  const result = await book.list('codex')
  assert.equal(result.items.length, 1)
  await assert.rejects(book.preview(hidden), rejects('historyChanged'))
  await appendFile(join(root, '2026/02/01/rollout-2026-02-01-test.jsonl'), '\n{}')
  await assert.rejects(book.preview(result.items[0].key), rejects('historyChanged'))
  const row = (await book.list('codex')).items[0]
  const copy = await book.preview(row.key)
  book.clear()
  await assert.rejects(
    book.import(copy.ticket, async () => ({})),
    rejects('historyChanged')
  )
  await assert.rejects(book.list('__proto__'), rejects('invalid'))
  await assert.rejects(book.list(root), rejects('invalid'))
  stop.abort()
  await assert.rejects(book.sources(), rejects('cancelled'))
})
test('ignore hidden material, structured tools, duplicate rollouts and role spoofing', () => {
  const msg = (role: string, text: string) => ({
    type: 'response_item',
    payload: { role, content: [{ type: 'input_text', text }], type: 'message' }
  })
  const data = [
    msg('user', '# AGENTS.md instructions for this folder'),
    msg('user', '<environment_context>private</environment_context>'),
    msg('user', 'Actual request<t3_context>Hidden</t3_context>'),
    { type: 'event_msg', payload: { type: 'user_message', message: 'Actual request' } },
    {
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', phase: 'commentary', content: 'Hidden' }
    },
    msg('assistant', 'Public answer'),
    msg('tool', 'Hidden')
  ]
  const clean = decodeHistory('codex', data.map(row => JSON.stringify(row)).join('\n'))
  assert.deepEqual(
    clean.items.map((row: { text: string }) => row.text),
    ['Actual request', 'Public answer']
  )
  assert.equal(safeText('Bearer 123456789012345678'), '[redacted]')
  assert.equal(safeText('-----BEGIN PRIVATE KEY-----\nexample\n-----END PRIVATE KEY-----'), '[redacted]')
  assert.throws(
    () =>
      decodeHistory(
        'dsh',
        JSON.stringify({ type: 'assistant/message', data: { role: 'user', content: 'never' } })
      ),
    /empty/
  )
})
test('large rollouts read a bounded complete tail, visibly marked as partial', async t => {
  const { home, book } = await fixture(t)
  const file = join(home, '.codex/sessions/rollout-2026-04-12-long.jsonl')
  await writeFile(file, '{"type":"session_meta"}\n')
  await truncate(file, 34 * 1024 * 1024)
  const msg = (role: string, text: string) =>
    JSON.stringify({ type: 'response_item', payload: { role, content: text, type: 'message' } })
  await appendFile(
    file,
    'discard partial row\n' +
      msg('assistant', 'Orphaned answer') +
      '\n' +
      msg('user', 'Latest complete question') +
      '\n' +
      msg('assistant', 'Final answer')
  )
  const row = (await book.list('codex')).items.find(item => item.name.includes('long'))
  assert.ok(row)
  const preview = await book.preview(row.key)
  assert.ok(preview.partial)
  assert.deepEqual(
    preview.items.map(x => x.text),
    ['Latest complete question', 'Final answer']
  )
})
test('redact a full pasted authorization field including any scheme or control characters', () => {
  for (const text of [
    'Authorization: Bearer syntheticValue',
    'authorization=Basic testOnlyValue',
    'api_key=TestOnlyValue',
    'proxy-authorization: Token testOnlyValue',
    'pass\u0000word: abc'
  ]) {
    assert.equal(safeText(text), '[redacted]')
  }
})
test('child sessions wake only the native owner, never a historical fork parent', () => {
  const list: Directory = { byId: {}, projectionsBySession: {} }
  for (const [id, parent, origin] of [
    ['historical'],
    ['main', 'historical', 'fork'],
    ['node', 'main', 'subagent'],
    ['child', 'node', 'subagent'],
    ['broken', 'missing', 'subagent'],
    ['cycle', 'cycle', 'subagent']
  ]) {
    list.byId[id] = { id, parentId: parent, origin, displayTitle: id }
  }
  assert.equal(ownerOf(list, 'child'), 'main')
  assert.equal(ownerOf(list, 'node'), 'main')
  assert.equal(ownerOf(list, 'main'), 'main')
  for (const id of ['broken', 'cycle', 'missing']) assert.equal(ownerOf(list, id), undefined)
})
test('subagent identity, read-only state, ordinary forks and cycles stay distinct', () => {
  const list: Directory = {
    byId: {},
    projectionsBySession: {
      root: {
        values: {
          subagentCatalog: [
            { id: 'a', mode: 'continuable' },
            { id: 'b', mode: 'one-shot' },
            { id: 'c', mode: 'external' }
          ]
        }
      }
    }
  }
  for (const [id, parent, origin] of [
    ['root'],
    ['a', 'root', 'subagent'],
    ['b', 'root', 'subagent'],
    ['c', 'root', 'subagent'],
    ['other', 'root'],
    ['x', 'y', 'subagent'],
    ['y', 'x', 'subagent']
  ]) {
    list.byId[id] = { id, displayTitle: id, parentId: parent, origin }
  }
  const all = threadTree(list, ['other'])
  assert.equal(all.length, 6)
  assert.equal(all[0].id, 'other')
  assert.equal(all[0].depth, 0)
  assert.equal(all.find(r => r.id === 'a')?.readonly, false)
  assert.equal(all.find(r => r.id === 'b')?.readonly, true)
  assert.deepEqual(
    threadTree(list, [], '', 'a').map(r => r.id),
    ['root', 'a', 'b']
  )
  assert.equal(threadTree(list, [], '', 'none').length, 0)
})
test('native branch names survive identical prompts across search, review dialogs and pins', () => {
  const list: Directory = {
    byId: {},
    projectionsBySession: {
      root: {
        values: {
          subagentCatalog: [
            { id: 'review', label: 'Review', mode: 'continuable' },
            { id: 'graph', label: '起草', mode: 'continuable' },
            { id: 'external', label: 'Review', mode: 'external' }
          ]
        }
      },
      graph: {
        values: {
          subagentCatalog: [
            { id: 'first', label: '核对明细', createdAt: 20, mode: 'continuable' },
            { id: 'second', label: '核对明细', createdAt: 18, mode: 'continuable' }
          ]
        }
      }
    }
  }
  list.byId.root = { id: 'root', displayTitle: 'Project report' }
  for (const id of ['second', 'first', 'review', 'graph', 'external']) {
    list.byId[id] = {
      id,
      displayTitle: 'Please continue',
      origin: 'subagent',
      parentId: ['first', 'second'].includes(id) ? 'graph' : 'root'
    }
  }
  const original = JSON.stringify(list)
  const names = threadNames(list)
  assert.equal(names.label(list.byId.review), 'Review')
  assert.equal(names.hint(list.byId.review), 'Review · Project report · Please continue')
  assert.equal(names.hint(list.byId.first), '02 · 核对明细 · 起草 · Please continue')
  assert.equal(names.label(list.byId.second), '01 · 核对明细')
  for (const query of ['please CONTINUE', '核对明细', '02 · 核对明细', 'project report']) {
    const rows = threadTree(list, ['second', 'first'], query, 'graph', true)
    assert.equal(rows.find(x => x.id === 'first')?.displayTitle, names.label(list.byId.first))
    assert.ok(!rows.some(x => x.id === 'external'))
  }
  assert.equal(threadTree(list, [], 'Review', undefined, true)[0]?.id, 'review')
  assert.equal(JSON.stringify(list), original)
  list.byId.first.updatedAt = 9876
  list.byId.second.displayTitle = 'Keep going'
  assert.equal(threadNames(list).label(list.byId.first), '02 · 核对明细')
  assert.equal(threadTree(list, ['first', 'second'], 'Keep going')[0].displayTitle, '01 · 核对明细')
  assert.doesNotThrow(() => names.hint(undefined))
})
test('narrow duplicate prefixes are separated without changing the underlying title or a normal fork', () => {
  const list: Directory = {
    byId: {},
    projectionsBySession: { root: { values: { subagentCatalog: [{ id: 'forked', label: 'Old' }] } } }
  }
  for (const [id, displayTitle] of [
    ['alpha', 'Specifications A'],
    ['beta', 'Specifications B'],
    ['forked', 'Independent']
  ]) {
    list.byId[id] = { id, displayTitle, origin: 'fork', parentId: 'root' }
  }
  const names = threadNames(list)
  assert.equal(names.label(list.byId.alpha), '01 · Specifications A')
  assert.equal(names.label(list.byId.beta), '02 · Specifications B')
  assert.equal(names.hint(list.byId.forked), 'Independent')
  assert.equal(names.children.size, 0)
})
test('512 same-label siblings keep their catalog order when activity and pin order reverse', () => {
  const children = Array.from({ length: 512 }, (_, i) => ({
    id: 'step-' + i,
    mode: 'continuable',
    label: '审阅',
    createdAt: 1234 + i
  }))
  const list: Directory = {
    byId: { root: { id: 'root', displayTitle: 'Annual review' } },
    projectionsBySession: { root: { values: { subagentCatalog: children } } }
  }
  for (const child of children)
    list.byId[child.id] = {
      id: child.id,
      displayTitle: 'Continue',
      origin: 'subagent',
      parentId: 'root',
      updatedAt: child.createdAt
    }
  const pins = children
    .slice()
    .reverse()
    .map(c => c.id)
  const rows = threadTree(list, pins, 'continue', 'root', true)
  assert.equal(rows.length, 512)
  assert.equal(new Set(rows.map(x => x.displayTitle)).size, 512)
  assert.equal(rows[0].displayTitle, '512 · 审阅')
  assert.equal(rows.at(-1)?.displayTitle, '01 · 审阅')
})
test('reply is explicit plain text and never copies thinking, tools, commands or attachments', () => {
  const event = {
    type: 'assistant/message',
    data: {
      message: {
        content: [
          { type: 'text', text: 'Visible\n/stop' },
          { type: 'thinking', text: 'Hidden' }
        ]
      }
    }
  }
  const quote = lastText([
    { type: 'event', event },
    { type: 'event', event: { ...event, type: 'tool/result' } }
  ])
  assert.equal(quote, 'Visible\n/stop')
  assert.match(handoffText('Check this', quote), /^Check this[\s\S]*> Visible\n> \/stop$/)
  assert.throws(() => handoffText('', ''))
  assert.throws(() => handoffText('x'.repeat(24001), ''))
})
