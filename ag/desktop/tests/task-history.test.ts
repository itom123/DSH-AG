import test from 'node:test'
import assert from 'node:assert/strict'
import { historyScope, lastFitsAlone, sdkRequestBytes, taskHistory, unsentTaskText } from '../src/task-history.ts'
import { exportableBody } from '../src/main/answer.ts'
import { checkRequestBytes, readSdkRequest } from '../src/main/engine.ts'
import { draft, type Input } from '../src/main/files.ts'
import { prompt } from '../src/main/workbench.ts'
import type { Task, Turn } from '../src/shared.ts'
import { rejects } from './fixture.ts'

const route = { wallet: 1, model: 'same' }
const last = { use: 'last', turn: 'final', ...route } as const
const current = { ...last, use: 'none' } as const
function task(text: string): Task {
  const turn: Turn = { id: 'final', at: 1, steps: 1, phase: 'done', ...route, input: 'source',
    answer: text, files: ['previous-attachment'], drafts: [] }
  return { id: 'task', title: 'test', updated: 1, turns: [
    { ...turn, id: 'early', answer: 'older' }, turn,
    { ...turn, id: 'interrupted', phase: 'stopped', answer: 'interrupted' }
  ] }
}
const file: Input = { info: { id: 'x', name: 'new.txt', image: false, size: 6 },
  block: { type: 'text', text: 'newest' } }

test('SDK explicit current-only document keeps the current attachment and does not touch an oversized prior reply', () => {
  const saved = task('甲'.repeat(43691))
  const before = structuredClone(saved)
  assert.throws(() => prompt(saved, 'new', [file], 'md'), rejects('historyChoice'))
  const blocks = prompt(saved, 'new', [file], 'md', current, route)
  assert.deepEqual(blocks, prompt(undefined, 'new', [file], 'md'))
  assert.deepEqual(blocks[0], file.block)
  assert.equal(taskHistory(saved.turns, current, route), '')
  assert.throws(() => prompt(saved, 'new', [], 'md'), rejects('historyChoice'))
  assert.deepEqual(saved, before)
})

test('SDK full last turn requires the displayed destination and the same last completed turn', () => {
  const answer = 'a'.repeat(23990) + '中间' + '"\\\n' + '𠮷最后一行'
  assert.ok(answer.length > 24000)
  const saved = task(answer)
  const scope = historyScope(saved.turns)!
  assert.equal(lastFitsAlone(scope.latest), true)
  assert.deepEqual([scope.count, scope.total, scope.latest.id], [0, 2, 'final'])
  const full = taskHistory(saved.turns, last, route)
  assert.deepEqual(JSON.parse(full), [{ question: 'source', answer, drafts: [] }])
  const blocks = prompt(saved, 'revise last line', [file], undefined, last, route)
  const text = blocks[1]
  assert.ok(text.type === 'text' && text.text.includes(full))
  assert.doesNotMatch(text.text, /older|previous-attachment|interrupted/)
  for (const change of [{ wallet: 2 }, { model: 'other' }, { turn: 'early' }])
    assert.throws(() => taskHistory(saved.turns, { ...last, ...change }, route), rejects('historyChoice'))
  assert.throws(() => taskHistory([], last, route), rejects('historyChoice'))
  assert.throws(() => taskHistory(saved.turns, last), rejects('historyChoice'))
  assert.equal(JSON.parse(taskHistory(task('short').turns)).length, 2)
})

test('SDK short turns continue through 7 to 8 without a chooser and stop at a long intervening turn', () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({
    ...task('收到').turns[1], id: String(i), input: '好' + i
  }))
  for (let n = 7; n <= 10; n++) {
    const scope = historyScope(rows)!
    assert.deepEqual([scope.count, scope.total], [6, n])
    assert.equal(taskHistory(rows), scope.recent)
    assert.deepEqual(JSON.parse(scope.recent).map((row: { question: string }) => row.question),
      rows.slice(-6).map(t => t.input))
    assert.doesNotMatch(scope.recent, /previous-attachment/)
    rows.push({ ...rows[0], id: String(n), input: '好' + n })
  }
  rows.at(-3)!.answer = '长'.repeat(24001)
  assert.equal(historyScope(rows)?.count, 2)
  assert.deepEqual(JSON.parse(taskHistory(rows)).map((row: { question: string }) => row.question), ['好9', '好10'])
  rows.at(-1)!.answer = '长'.repeat(24001)
  assert.throws(() => taskHistory(rows), rejects('historyChoice'))
})

test('SDK local export matches the actual UTF-8 body and supported file formats without model input', () => {
  const ok = '甲'.repeat(43690)
  for (const extension of ['md', 'txt', 'pdf']) {
    const name = 'AG-test.' + extension
    assert.equal(exportableBody(ok), true)
    assert.equal(draft(name, ok).body, ok)
    for (const body of [ok + '甲', ' ', 'x\0y', 'hidden</think>visible']) {
      assert.equal(exportableBody(body), false)
      assert.throws(() => draft(name, body), rejects('file'))
    }
  }
  assert.equal(exportableBody(ok + 'ab'), true)
  assert.throws(() => draft('AG-test.docx', ok), rejects('file'))
})

test('SDK request boundary counts real serialized bytes including escapes, image, and tool declarations', async () => {
  const saved = task('"\n\\𠮷'.repeat(10000))
  const blocks = prompt(saved, 'revise', [file], undefined, last, route)
  const messages = [{ role: 'user', content: [...blocks,
    { type: 'image_url', image_url: { url: 'data:image/png;base64,' + 'YQ=='.repeat(12) } }] }]
  const packet = (tail: string) => Buffer.from(JSON.stringify({ model: route.model, stream: true, messages,
    tools: [{ type: 'function', function: { name: 'draft_document', description: tail } }] }))
  const room = 6 * 1024 * 1024 - packet('').length
  const exact = packet('a'.repeat(room))
  assert.equal(exact.byteLength, sdkRequestBytes)
  async function* chunks(data: Buffer) {
    yield data.subarray(0, 111)
    yield data.subarray(111, -1)
    yield data.subarray(-1)
  }
  assert.deepEqual((await readSdkRequest(chunks(exact))).messages, messages)
  await assert.rejects(readSdkRequest(chunks(packet('a'.repeat(room + 1)))), rejects('requestSize'))
  const tooBig = packet('a'.repeat(room + 1))
  for (const wire of [{ step: 1, staged: false }, { step: 2, staged: false }, { step: 1, staged: true }]) {
    const reason = !wire.staged && wire.step === 1 ? 'firstRequestSize' : 'requestSize'
    await assert.rejects(readSdkRequest(chunks(tooBig), wire), rejects(reason))
    assert.throws(() => checkRequestBytes(tooBig.length, wire), rejects(reason))
  }
  assert.throws(() => checkRequestBytes(exact.byteLength + 1), rejects('requestSize'))
  // Fits the 8 MiB answer stream but cannot fit in this request even by itself.
  const large = task('甲'.repeat(2 * 1024 * 1024))
  assert.equal(lastFitsAlone(large.turns[1]), false)
  assert.throws(() => prompt(large, 'revise', [], undefined, last, route), rejects('requestSize'))
  assert.deepEqual(prompt(large, 'new', [], undefined, current, route), prompt(undefined, 'new', []))
})

test('SDK first local refusal recovers only text on demand without replacing a draft or changing tasks', () => {
  const saved = task('previous')
  const failed = saved.turns[2]
  Object.assign(failed, { input: 'edit me', phase: 'failed', error: 'firstRequestSize', steps: 0 })
  const before = structuredClone(saved)
  assert.equal(unsentTaskText(saved, saved.id, failed.id, '', 0), 'edit me')
  assert.equal(unsentTaskText(saved, saved.id, failed.id, ' ', 0), undefined)
  assert.equal(unsentTaskText(saved, saved.id, failed.id, '', 1), undefined)
  assert.equal(unsentTaskText(saved, 'other', failed.id, '', 0), undefined)
  assert.equal(unsentTaskText(saved, saved.id, 'final', '', 0), undefined)
  assert.deepEqual(saved, before)
  for (const entry of [{ steps: 1 }, { error: 'requestSize' }, { error: 'partial' },
    { error: 'cancelled' }, { error: 'offline' }]) {
    Object.assign(failed, before.turns[2], entry)
    assert.equal(unsentTaskText(saved, saved.id, failed.id, '', 0), undefined)
  }
})
