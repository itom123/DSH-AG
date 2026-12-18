// Rehearse import while the source application is open. Both writers use
// synthetic stores in a private test home. No access to the host's history.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, realpath, readFile, writeFile, rm, mkdir } from 'node:fs/promises'
import { dirname, join, basename, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import { output, packageInfo } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'
import { LocalLibrary } from '../../src/main/library.ts'
import { localFixture } from './local-fixture.mjs'
const base = await realpath(tmpdir())
const home = await mkdtemp(join(base, 'ag-open-history-'))
assert.ok(
  dirname(home) === base &&
    /^ag-open-history-[a-zA-Z0-9]+$/.test(basename(home)) &&
    home === (await realpath(home))
)
const runtime = join(
  output,
  process.platform === 'darwin'
    ? 'macOS/AG Desktop.app/Contents/Resources/runtime'
    : 'Windows/AG Desktop/resources/runtime'
)
const controller = new AbortController()
const book = new LocalLibrary(
  {
    node: join(runtime, process.platform === 'darwin' ? 'node' : 'node.exe'),
    worker: join(runtime, 'worker.mjs'),
    scratch: home
  },
  home,
  controller.signal
)
const results = {
  version: packageInfo.version,
  platform: process.platform,
  synthetic: true,
  modelRequests: 0,
  stores: [],
  shipped: {}
}
let phase = 'prepare'
const stamp = '2026-12-13T10:00:00.000Z'
async function exercise(source, file) {
  const db = new DatabaseSync(file)
  try {
    const t3 = source === 't3'
    const tables = t3 ? 'orchestration_v2_projection_threads' : 'session_summary'
    db.exec('PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;')
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal')
    if (t3) {
      // Cover the additional search columns and both formats, and keep an
      // unrelated tombstoned title and partial stream out of the results.
      db.exec(`ALTER TABLE orchestration_v2_projection_messages ADD COLUMN search_text TEXT;
      UPDATE orchestration_v2_projection_messages SET search_text='SearchTextOnly';
      INSERT INTO orchestration_v2_projection_threads VALUES('removed','Removed record','2026-01-01','2026-02-01');
      INSERT INTO projection_threads VALUES('example','Older copy','2026-01-01',NULL);`)
      const put = db.prepare(
        'INSERT INTO orchestration_v2_projection_messages(thread_id,role,created_at,payload_json,streaming) VALUES(?,?,?,?,?)'
      )
      put.run(
        'example',
        'assistant',
        stamp,
        JSON.stringify({ role: 'assistant', text: 'StreamInProgress' }),
        1
      )
      put.run(
        'example',
        'assistant',
        stamp,
        JSON.stringify({ role: 'assistant', text: 'CommentaryOnly', phase: 'commentary' }),
        0
      )
      put.run(
        'example',
        'assistant',
        stamp,
        JSON.stringify({ role: 'assistant', text: 'InternalOnly', isInternal: true }),
        0
      )
    }
    phase = source + ' initial'
    const readTitle = async () => {
      const { items } = await book.list(source)
      assert.equal(items.length, t3 ? 2 : 1)
      return items.find(i => (t3 ? i.name === 'Studio plan' : i.name.includes('Demo'))).key
    }
    const first = await readTitle()
    const sql = t3
      ? "UPDATE orchestration_v2_projection_threads SET updated_at='2026-12-13T10:01:00.000Z' WHERE thread_id='example'"
      : 'UPDATE session_summary SET last_event_time=12000'
    db.exec('BEGIN IMMEDIATE;' + sql)
    const phrase = 'NewCommittedAnswer'
    const reply = { role: 'assistant', text: phrase }
    if (t3)
      db.prepare(
        'INSERT INTO orchestration_v2_projection_messages(thread_id,role,created_at,payload_json,streaming) VALUES(?,?,?,?,0)'
      ).run('example', 'assistant', '2026-12-13T10:01:00.000Z', JSON.stringify(reply))
    else
      db.prepare('INSERT INTO session_events VALUES(?,?,?,?,?,?)').run(
        'example',
        200,
        'assistant/message',
        12000,
        1,
        zstdCompressSync(
          JSON.stringify({ message: { role: 'assistant', content: [{ type: 'text', text: phrase }] } })
        )
      )
    phase = source + ' active-writer'
    const snap = async () => Promise.all([hash(file), hash(file + '-wal')])
    const before = await snap()
    const visible = await book.preview(first)
    assert.equal(visible.items.length, 2)
    assert.doesNotMatch(
      JSON.stringify(visible),
      /NewCommittedAnswer|SearchTextOnly|StreamInProgress|CommentaryOnly|InternalOnly|Hidden|NeverReplay/
    )
    assert.deepEqual(await snap(), before)
    db.exec('COMMIT')
    phase = source + ' committed'
    // A previously confirmed preview cannot silently acquire new messages.
    let frozen = 0
    await book.import(visible.ticket, async (k, items) => {
      assert.equal(k, source)
      frozen = items.length
      assert.deepEqual(items, visible.items)
      return { session: 'copy' }
    })
    assert.equal(frozen, 2)
    await assert.rejects(book.preview(first), e => e.code === 'historyChanged')
    const stable = await snap()
    const current = await book.preview(await readTitle())
    assert.equal(current.items.length, 3)
    assert.equal(current.items.at(-1).text, phrase)
    assert.deepEqual(await snap(), stable)
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM ' + tables).get().n >= 1)
    results.stores.push({
      source,
      wal: true,
      snapshot: frozen,
      afterCommit: current.items.length,
      staleBlocked: true,
      unchanged: true
    })
  } finally {
    db.close()
  }
}
try {
  for (const name of ['local-history', 'history-worker', 'history-text']) {
    const file = 'ag-ui/' + name + '.mjs'
    results.shipped[name] = await hash(join(runtime, file))
    assert.equal(results.shipped[name], await hash(resolve(import.meta.dirname, '../../runtime', file)))
  }
  await localFixture(home)
  await exercise('t3', join(home, '.t3/userdata/statev2.sqlite'))
  await exercise('dsh-db', join(home, '.dsh/sessions/.segments/sessions.sqlite'))
  const folder = resolve(
    output,
    '../AG-Desktop-site-check/group-language/desktop-' + packageInfo.version.replaceAll('.', ''),
    ...(process.platform === 'darwin' ? ['mac'] : []),
    'history-written'
  )
  await mkdir(folder, { recursive: true })
  assert.equal(await realpath(folder), folder)
  const receipt = join(folder, 'open-history.json')
  await writeFile(receipt, JSON.stringify(results, null, 2) + '\n')
  assert.deepEqual(JSON.parse(await readFile(receipt, 'utf8')), results)
  console.log('History with active writers passed', results.stores.length)
} catch (e) {
  console.error(
    'Synthetic history check failed',
    phase,
    e.name,
    String(e.stack).match(/history-open\.mjs:\d+/)?.[0]
  )
  process.exitCode = 1
} finally {
  controller.abort()
  assert.equal(await realpath(home), home)
  await rm(home, { recursive: true, force: true, maxRetries: 4 })
}
