import test, { type TestContext } from 'node:test'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readFile, readdir } from 'node:fs/promises'
import { execute, StreamCheck } from '../src/main/engine.ts'
import { answerText } from '../src/main/answer.ts'
import { draft } from '../src/main/files.ts'
import { Connection } from '../src/main/client.ts'
import { scratch, rejects, session, site } from './fixture.ts'

const root = resolve(import.meta.dirname, '..')
const selected = { id: 'ag-chat', images: false }
const runtime = (home: string) => ({
  scratch: home,
  node: process.env.AG_TEST_NODE || join(root, 'node_modules', 'node-win-x64', 'bin', 'node.exe'),
  worker: process.env.AG_TEST_WORKER || join(root, 'runtime', 'worker.mjs')
})
const frame = (delta: unknown, finish_reason: string | null = null) =>
  'data: ' +
  JSON.stringify({
    id: 'chatcmpl-fixture',
    created: 100000,
    model: selected.id,
    object: 'chat.completion.chunk',
    choices: [{ index: 0, delta, finish_reason }]
  }) +
  '\n\n'
const end = 'data: [DONE]\n\n'

test('incremental UTF-8, private reasoning and usage-only chunks', () => {
  const values: string[] = []
  const check = new StreamCheck(v => values.push(v))
  const bytes = Buffer.from(
    frame({ reasoning_content: 'private' }) +
      frame({ content: '核对🧾' }) +
      frame({}, 'stop') +
      'data: {"choices":[],"usage":{"total_tokens":7}}\n\n' +
      end
  )
  for (const b of bytes) check.push(Uint8Array.of(b))
  check.finish()
  assert.equal(values.join(''), '核对🧾')
})
test('Messages prefixes with only a closing delimiter stay private across chunk boundaries', () => {
  for (const [wire, expected] of [
    ['<think>private</think>done', 'done'],
    ['prefix</THINK>\n\nready', 'ready'],
    ['<thinking>private</thinking>answer', 'answer'],
    ['private</reasoning>answer', 'answer'],
    ['left<think>x<think>y</think>z</think>right', 'leftright'],
    ['complete<think>unfinished', 'complete'],
    ['real <b>markup</b> is data', 'real <b>markup</b> is data']
  ]) {
    const parts: string[] = []
    let activity = 0
    const check = new StreamCheck(
      v => parts.push(v),
      () => {
        activity++
      }
    )
    for (const ch of wire) check.push(Buffer.from(frame({ content: ch })))
    assert.deepEqual(parts, [])
    assert.equal(activity, 1)
    check.push(Buffer.from(frame({}, 'stop') + end))
    check.finish()
    assert.equal(parts.join(''), expected)
    assert.equal(answerText(wire), expected)
    if (wire !== expected) assert.throws(() => draft('a.md', wire), rejects('file'))
  }
})

test('cut streams, invalid termination and limits are never success', () => {
  for (const s of [
    end,
    frame({}, 'stop'),
    frame({ content: 'x' }),
    frame({}, 'content_filter') + end,
    'data: {"error":{}}\n\n'
  ]) {
    const check = new StreamCheck(() => {})
    assert.throws(() => {
      check.push(Buffer.from(s))
      check.finish()
    }, rejects('partial'))
  }
  assert.throws(() => new StreamCheck(() => {}).push(Buffer.from(frame({}, 'length'))), rejects('limit'))
  assert.throws(() => new StreamCheck(() => {}).push(Buffer.alloc(530000)), rejects('limit'))
})

async function run(
  t: TestContext,
  variant: 'success' | 'image' | 'stop' | 'quota' | 'cut' | 'bad-name' | 'limit'
) {
  if (variant === 'image' && !existsSync(join(root, '../frontend/public/ag-icon.png')))
    return t.skip('private AG icon asset absent from public export')
  const home = await scratch(t)
  const controller = new AbortController()
  const device = session()
  const image =
    variant === 'image'
      ? 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      : undefined
  let steps = 0,
    valid = true,
    privateDir = true
  const origin = await site(t, async (req, res) => {
    steps++
    const chunks = []
    for await (const b of req) chunks.push(b)
    const raw = Buffer.concat(chunks).toString('utf8'),
      body = JSON.parse(raw)
    valid &&=
      req.url === '/v1/chat/completions' &&
      req.headers.authorization === 'Bearer ' + device.access &&
      body.model === selected.id &&
      body.stream === true &&
      body.tools.length === 1 &&
      body.tools[0].function.name === 'draft_document' &&
      !raw.includes(device.refresh) &&
      !raw.includes(device.access)
    if (image && steps === 1)
      valid &&= raw.includes(
        'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAQAcJaQAA3AA/v4G0AA='
      )
    privateDir &&=
      !raw.toLowerCase().includes('ag-test-') && !raw.includes('ag-turn-') && !raw.includes('dsh_session_log')
    if (variant === 'stop') {
      controller.abort()
      return
    }
    if (variant === 'quota') {
      res
        .writeHead(402, { 'Content-Type': 'application/json' })
        .end('{"error":{"code":"insufficient_balance"}}')
      return
    }
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(frame({ role: 'assistant', content: '' }))
    if (variant === 'cut') {
      res.end(frame({ content: 'unconfirmed' }))
      return
    }
    if (steps === 1 || variant === 'limit') {
      res.write(
        frame({
          tool_calls: [
            {
              index: 0,
              id: 'call_' + steps,
              type: 'function',
              function: {
                name: 'draft_document',
                arguments: JSON.stringify({
                  name: variant === 'bad-name' ? '../bad.md' : 'report.md',
                  body: 'A summary'
                })
              }
            }
          ]
        })
      )
      res.write(frame({}, 'tool_calls'))
    } else {
      res.write(frame({ content: 'fixture-private</thi' }))
      res.write(frame({ content: 'nk>AG 回复' }))
      res.write(frame({}, 'stop'))
    }
    res.end(end)
  })
  const connection = new Connection(origin, device, async () => {})
  const partial: string[] = []
  const phases: string[] = []
  try {
    const output = await execute({
      runtime: runtime(home),
      connection,
      document: 'md',
      model: { ...selected, images: !!image },
      signal: controller.signal,
      blocks: image
        ? [
            { type: 'image', name: 'symbol.png', mimeType: 'image/png', data: image },
            { type: 'text', text: 'Describe the picture in a Markdown file' }
          ]
        : [{ type: 'text', text: 'Create a report.md file' }],
      phase: p => phases.push(p),
      delta: value => partial.push(value)
    })
    assert.ok(variant === 'success' || variant === 'image')
    assert.equal(steps, 2)
    assert.equal(output.answer, 'AG 回复')
    assert.equal(output.drafts.length, 1)
    assert.equal(output.drafts[0].saved, false)
    assert.equal(output.drafts[0].body, 'A summary')
    assert.equal(partial.join(''), 'AG 回复')
    assert.ok(phases.includes('drafting'))
  } finally {
    await connection.stop()
    assert.ok(valid, 'Only the selected model and draft tool may cross the relay')
    assert.ok(privateDir, 'No local paths or session logs may reach the model')
    assert.deepEqual(await readdir(home), [])
    assert.equal(steps, variant === 'success' || variant === 'image' ? 2 : variant === 'limit' ? 4 : 1)
  }
}
test('official Harness, draft tool and two streamed requests', { timeout: 50000 }, t => run(t, 'success'))
test('official Harness serializes an opted-in picture to the local fixture', { timeout: 50000 }, t =>
  run(t, 'image')
)
for (const [mode, expected] of [
  ['stop', 'cancelled'],
  ['quota', 'quota'],
  ['cut', 'partial'],
  ['bad-name', 'file'],
  ['limit', 'limit']
] as const) {
  test('official Harness rejects ' + mode + ' and removes temporary files', { timeout: 50000 }, async t => {
    await assert.rejects(run(t, mode), rejects(expected))
  })
}

// DSH skips an override whose id the bundle does not declare, with only a
// load warning. After an upstream rename the old id would disable nothing.
test('every chat-only row the worker disables is declared by the pinned minimal SDK bundle', async () => {
  const worker = await readFile(join(root, 'runtime', 'worker.mjs'), 'utf8')
  const list = /\[([^\]]*)\]\.map\(id => \(\{ id, disabled: true \}\)\)/.exec(worker)
  assert.ok(list, 'chat-only rows in runtime/worker.mjs')
  const disabled = [...list[1].matchAll(/'([^']+)'/g)].map(m => m[1])
  const bundle = await readFile(
    join(root, 'node_modules', '@deepseek-ai', 'dsh-sdk-minimal', 'cordis.patch.yml'),
    'utf8'
  )
  const declared = new Set([...bundle.matchAll(/^ {4}- id: ([a-z0-9-]+)\r?$/gm)].map(m => m[1]))
  assert.ok(declared.has('tool-fs') && declared.has('persistent-pwsh'))
  assert.deepEqual(
    disabled.filter(id => !declared.has(id)),
    []
  )
  for (const id of ['tool-fs', 'persistent-bash', 'persistent-pwsh', 'terminal-bash', 'terminal-pwsh', 'pty'])
    assert.ok(disabled.includes(id), id)
})

test('unsolicited tool calls stop a chat stream before another request can be made', () => {
  for (const chunk of [
    frame({ tool_calls: [{ function: { name: 'draft_document' } }] }),
    frame({ function_call: { name: 'draft_document' } }),
    frame({}, 'tool_calls')
  ]) {
    const stream = new StreamCheck(() => assert.fail('unexpected output'))
    assert.throws(() => stream.push(Buffer.from(chunk)), rejects('protocol'))
  }
})
