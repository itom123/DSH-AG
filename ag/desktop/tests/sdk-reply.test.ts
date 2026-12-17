import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { StreamCheck, WorkerReply } from '../src/main/engine.ts'
import { prompt } from '../src/main/workbench.ts'
import { historyScope, taskHistory } from '../src/task-history.ts'
import { requestLimit } from '../src/workspace.ts'
import { draft } from '../src/main/files.ts'
import type { Turn } from '../src/shared.ts'
import { rejects } from './fixture.ts'

type Message = Record<string, unknown>
type Deliver = (result: {finalResponse: string; finishReason: string}, write: (m: Message) => Promise<void>) => Promise<void>
// Simulate only the AG worker's transport with its exact function body.
// Do not load the worker entry point, the desktop or a transport service.
async function sender(): Promise<Deliver> {
  const source = await readFile(new URL('../runtime/worker.mjs', import.meta.url), 'utf8')
  const start = source.indexOf('async function deliverAnswer(')
  const end = source.indexOf('\nfunction sendAnswerFrame(', start)
  assert.ok(start >= 0 && end > start)
  return Function('return (' + source.slice(start, end) + ')')() as Deliver
}

const sse = (text: string, reason: string | null = null) => Buffer.from('data: ' +
  JSON.stringify({choices: [{delta: {content: text}, finish_reason: reason}]}) + '\n\n')
const done = Buffer.from('data: [DONE]\n\n')

test('SDK bounded reply covers first answer and text after a tool without another request', async () => {
  const deliver = await sender()
  for (const tools of [false, true]) {
    assert.equal(requestLimit(undefined, tools, true, false), tools ? 10 : 4)
    if (tools) {
      const call = new StreamCheck(() => assert.fail('tool text'), undefined, true)
      call.push(sse('', 'tool_calls'))
      call.push(done)
      call.finish()
    }
    for (const value of ['a'.repeat(131072), 'b'.repeat(131071) + '𠮷',
      'c'.repeat(131069) + '<thinking>hidden</thinking>tail', 'z'.repeat(360000)]) {
      const output: string[] = []
      const check = new StreamCheck(v => output.push(v), undefined, tools)
      check.push(sse(value))
      check.push(sse('', 'stop'))
      check.push(done)
      assert.deepEqual(output, [])
      check.finish()
      const expected = value.replace('<thinking>hidden</thinking>', '')
      assert.deepEqual(output, [expected])
      assert.throws(() => check.finish(), rejects('protocol'))
      const reply = new WorkerReply()
      const accepted: string[] = []
      let outstanding = false
      await deliver({ finishReason: 'completed', finalResponse: value }, async frame => {
        assert.equal(outstanding, false)
        outstanding = true
        await Promise.resolve()
        const wire = JSON.parse(JSON.stringify(frame))
        assert.ok((wire.answer ?? wire.text ?? '').length <= 131072)
        const result = reply.receive(wire)
        if (result !== undefined) accepted.push(result)
        outstanding = false
      })
      assert.deepEqual(accepted, [expected])
      assert.throws(() => reply.receive({ type: 'done', answer: 'twice' }), rejects('protocol'))
    }
  }
})

test('SDK bounded reply rejects broken streams, repeated limits and stale receipts', async () => {
  const deliver = await sender()
  const fragment = 'a'.repeat(131072)
  for (const reason of ['max-tokens', 'max-tokens', 'cancelled', 'error', 'unknown']) {
    const receipts: Message[] = []
    await deliver({finishReason: reason, finalResponse: fragment}, async m => { receipts.push(m) })
    assert.deepEqual(receipts, [{type: 'failed', code: reason === 'max-tokens' ? 'limit' : 'engine'}])
  }
  const reply = new WorkerReply()
  let writes = 0
  await assert.rejects(deliver({finishReason: 'completed', finalResponse: fragment.repeat(3)}, async frame => {
    if (++writes === 2) throw Error('stop')
    assert.equal(reply.receive(frame), undefined)
  }), /stop/)
  assert.equal(writes, 2)
  assert.throws(() => reply.receive({type: 'done', parts: 3, units: 3 * fragment.length}), rejects('partial'))
  for (const index of [0, 2]) {
    const r = new WorkerReply()
    r.receive({type: 'answer-part', index: 0, text: fragment})
    assert.throws(() => r.receive({type: 'answer-part', index, text: 'z'}), rejects('protocol'))
  }
  for (const steps of [
    [sse(fragment), sse('', 'stop')], [sse(fragment), done],
    [sse(fragment, 'stop'), sse('late'), done], [sse(fragment, 'content_filter'), done]
  ]) {
    const check = new StreamCheck(() => assert.fail('partial result'))
    assert.throws(() => { for (const item of steps) check.push(item); check.finish() }, rejects('partial'))
  }
  const stopped = new StreamCheck(() => assert.fail('length'))
  assert.throws(() => stopped.push(sse(fragment, 'length')), rejects('limit'))
  const capped = new StreamCheck(() => assert.fail('byte cap'))
  assert.throws(() => capped.push(Buffer.alloc(8 * 1024 * 1024 + 1)), rejects('limit'))
  assert.throws(() => draft('limit.md', fragment + 'x'), rejects('file'))
})

function former(input: string, answer: string): Turn {
  return {id: 'old', at: 1, steps: 1, phase: 'done', model: 'm', input, answer,
    files: ['never-upload.txt'], drafts: []}
}
const target = { wallet: 1, model: 'm' }
const last = { ...target, use: 'last', turn: 'old' } as const
test('SDK task history keeps final paragraphs for revision and export with no old attachments', () => {
  const turn = former('q'.repeat(3001) + 'question-tail', 'a'.repeat(6001) + 'answer-tail')
  turn.drafts = [draft('reply.md', 'd'.repeat(3001) + 'draft-tail')]
  const old = structuredClone(turn)
  for (const doc of [undefined, 'md'] as const) {
    const input = doc ? '导出上文' : '修订末段'
    const task = {id: 'old', title: '', updated: 1, turns: [turn]}
    assert.throws(() => prompt(task, input, [], doc), rejects('historyChoice'))
    const blocks = prompt(task, input, [], doc, last, target)
    const payload = taskHistory([turn], last, target)
    assert.deepEqual(JSON.parse(payload), [{question: turn.input, answer: turn.answer,
      drafts: [{name: 'reply.md', content: turn.drafts[0].body}]}])
    assert.equal(blocks.length, 1)
    const block = blocks[0]
    assert.ok(block.type === 'text' && block.text.includes(payload) && block.text.includes(input))
    assert.ok(!block.text.includes('never-upload'))
  }
  assert.deepEqual(turn, old)
  const only = JSON.parse(taskHistory([{ ...turn, answer: '' }], last, target))
  assert.equal(only[0].answer.documents[0].content, turn.drafts[0].body)
  assert.equal(only[0].drafts, undefined)
})

test('SDK task history fits 24172 encoded units with complete recent turns and an explicit oversize boundary', () => {
  const turns = ['aa', 'bbb', 'ccc', 'ddd'].map(q => former(q, 'a'.repeat(6000)))
  const rows = turns.map(t => ({question: t.input, answer: t.answer, drafts: []}))
  assert.equal(JSON.stringify(rows).length, 24172)
  const before = structuredClone(turns)
  const wire = taskHistory([...turns, {...turns[0], phase: 'failed'}, {...turns[0], phase: 'stopped'}])
  assert.ok(wire.length <= 24000)
  assert.deepEqual(JSON.parse(wire), rows.slice(1))
  assert.deepEqual(turns, before)
  const long = former('q', 'first' + '"\\\n𠮷'.repeat(20000) + 'last')
  assert.throws(() => taskHistory([long]), rejects('historyChoice'))
  const [item] = JSON.parse(taskHistory([long], last, target))
  assert.equal(item.answer, long.answer)
  assert.equal(item.excerpt, undefined)
  const seven = Array.from({length: 7}, () => former('q', 'a'))
  assert.equal(historyScope(seven)?.count, 6)
  assert.equal(JSON.parse(taskHistory(seven)).length, 6)
})
