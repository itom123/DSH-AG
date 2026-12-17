import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { scratch, session, site } from './fixture.ts'
import { Connection } from '../src/main/client.ts'
import { execute, type Options } from '../src/main/engine.ts'
import { rootStamp, type ToolSet } from '../src/main/workspace.ts'
import type { Approval, OperationName } from '../src/shared.ts'

const root = resolve(import.meta.dirname, '..')
const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
const runtime = (scratch: string) => ({
  scratch,
  node: process.env.AG_TEST_NODE || join(root, 'node_modules/node-win-x64/bin/node.exe'),
  worker: process.env.AG_TEST_WORKER || join(root, 'runtime/worker.mjs')
})
const model = { id: 'ag-tool-contract', images: false }
const chunk = (delta: unknown, finish_reason: string | null = null) =>
  'data: ' +
  JSON.stringify({
    id: 'chatcmpl-machine',
    model: model.id,
    object: 'chat.completion.chunk',
    created: 100000,
    choices: [{ index: 0, delta, finish_reason }]
  }) +
  '\n\n'
type Call = [OperationName, Record<string, unknown>]
const command = (value: string): Call => [shell, { command: value, description: 'Verify isolated workspace' }]
// Scripted protocol fixtures drive the real DSH pipeline, native process and
// file tools. No model is simulated as evidence of production intelligence.
async function harness(t: TestContext, mode: ToolSet['mode'], calls: Call[], accept = true) {
  const home = await scratch(t)
  const folder = join(home, 'Documents E')
  await mkdir(folder)
  await writeFile(join(folder, 'input.txt'), 'orchid-28')
  await writeFile(join(folder, 'AGENTS.md'), 'PROJECT_GUIDELINE_ONE')
  const reviewed: { op: Approval }[] = []
  const seen: Approval[] = []
  const tools = new Set<string>()
  let reviews = 0
  let guideline = false
  const results: boolean[] = []
  const steps: string[] = []
  const device = session()
  const origin = await site(t, async (req, res) => {
    const incoming = []
    for await (const part of req) incoming.push(part)
    const raw = Buffer.concat(incoming).toString()
    const payload = JSON.parse(raw)
    assert.equal(req.url, '/v1/chat/completions')
    if (raw.includes('PROJECT_GUIDELINE_ONE')) guideline = true
    for (const tool of payload.tools ?? []) tools.add(tool.function.name)
    if (!payload.tools?.length && raw.includes('authorization reviewer')) {
      ++reviews
      res.setHeader('Content-Type', 'text/event-stream')
      res.write(
        chunk({
          role: 'assistant',
          content: JSON.stringify(
            accept
              ? { risk: 'low', decision: 'allow' }
              : { risk: 'high', decision: 'deny', reason: 'Test escalation' }
          )
        })
      )
      res.write(chunk({}, 'stop'))
      return res.end('data: [DONE]\n\n')
    }
    assert.equal(raw.includes('ag-turn-'), false)
    assert.equal(raw.includes('ag-test-'), false)
    assert.equal(raw.includes(device.access), false)
    const requested = calls[steps.length]
    steps.push(JSON.stringify(payload.messages.at(-1).content))
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(chunk({ role: 'assistant', content: '' }))
    if (requested) {
      res.write(
        chunk({
          tool_calls: [
            {
              index: 0,
              id: 'call_' + steps.length,
              type: 'function',
              function: { name: requested[0], arguments: JSON.stringify(requested[1]) }
            }
          ]
        })
      )
      res.write(chunk({}, 'tool_calls'))
    } else {
      res.write(chunk({ content: 'complete' }))
      res.write(chunk({}, 'stop'))
    }
    res.end('data: [DONE]\n\n')
  })
  const controller = new AbortController()
  const options: Options = {
    connection: new Connection(origin, device, async () => {}),
    model,
    runtime: runtime(home),
    blocks: [{ type: 'text', text: 'Inspect this folder.' }],
    signal: controller.signal,
    phase() {},
    delta() {},
    tools: {
      mode,
      folder,
      stamp: await rootStamp(folder),
      observe(op) {
        seen.push(op)
      },
      async decide(op) {
        reviewed.push({ op })
        return accept
      },
      result(_id, success) {
        results.push(success)
      }
    }
  }
  return {
    options,
    controller,
    folder,
    home,
    steps,
    results,
    reviewed,
    seen,
    tools,
    get reviews() {
      return reviews
    },
    get guideline() {
      return guideline
    }
  }
}

test('real SDK asks once for each directory, native read/write/edit and a foreground system command', async t => {
  const run = await harness(t, 'ask', [
    ['glob', { pattern: '*.txt' }],
    ['read', { file_path: 'input.txt' }],
    ['write', { file_path: 'result.txt', content: 'one' }],
    ['edit', { file_path: 'result.txt', old_string: 'one', new_string: 'two' }],
    command(
      shell === 'pwsh'
        ? 'if ($env:AG_RUN_TOKEN -or $env:DSH_AG_ROUTE_TOKEN) { throw "leak" }; Write-Output ("verified-" + (Get-Content -LiteralPath result.txt -Raw))'
        : 'test -z "$AG_RUN_TOKEN" && printf "verified-%s" "$(cat result.txt)"'
    )
  ])
  const { options, folder, steps, reviewed, results } = run
  const outcome = await execute(options)
  assert.equal(run.guideline, true)
  assert.ok(run.tools.size >= 20)
  for (const name of ['glob', 'read', 'write', 'edit', shell]) assert.ok(run.tools.has(name))
  assert.equal(outcome.answer, 'complete')
  assert.equal(steps.length, 6)
  assert.deepEqual(
    reviewed.map(v => v.op.tool),
    ['glob', 'read', 'write', 'edit', shell]
  )
  assert.equal(
    reviewed.every(v => v.op.workdir === folder),
    true
  )
  assert.match(steps[1], /input\.txt/)
  assert.match(steps[2], /orchid-28/)
  assert.equal(await readFile(join(folder, 'result.txt'), 'utf8'), 'two')
  assert.match(steps[5], /verified-two/)
  assert.deepEqual(results, [true, true, true, true, true])
})

test('denied actions do not run, even when the model follows up', async t => {
  const { options, folder, steps, reviewed, results } = await harness(
    t,
    'ask',
    [
      ['read', { file_path: 'input.txt' }],
      ['write', { file_path: 'deny.txt', content: 'no' }],
      command(shell === 'pwsh' ? 'Set-Content -LiteralPath denied.txt -Value x' : 'echo x > denied.txt')
    ],
    false
  )
  await execute(options)
  assert.equal(reviewed.length, 3)
  assert.equal(steps.join('').includes('orchid-28'), false)
  assert.deepEqual((await readdir(folder)).sort(), ['AGENTS.md', 'input.txt'])
  assert.deepEqual(results, [false, false, false])
})

test('automatic review uses a genuine model review request and permits a low-risk read', async t => {
  const run = await harness(t, 'auto', [['read', { file_path: 'input.txt' }]])
  await execute(run.options)
  assert.equal(run.reviews, 1)
  assert.equal(run.reviewed.length, 0)
  assert.match(run.steps[1], /orchid-28/)
})
test('automatic review escalates to the user, and a denial stops the write', async t => {
  const run = await harness(t, 'auto', [['write', { file_path: 'denied.txt', content: 'no' }]], false)
  await execute(run.options)
  assert.equal(run.reviews, 1)
  assert.equal(run.reviewed.length, 1)
  assert.ok(!(await readdir(run.folder)).includes('denied.txt'))
})
test('the workspace preset runs real file tools without AG auto-approving anything', async t => {
  const run = await harness(
    t,
    'workspace',
    [
      ['write', { file_path: 'plan.md', content: 'draft' }],
      ['edit', { file_path: 'plan.md', old_string: 'draft', new_string: 'done' }]
    ],
    false
  )
  await execute(run.options)
  assert.equal(run.reviewed.length, 0)
  assert.equal(await readFile(join(run.folder, 'plan.md'), 'utf8'), 'done')
})
test('read-only prevents an unapproved write', async t => {
  const run = await harness(
    t,
    'read',
    [
      ['read', { file_path: 'input.txt' }],
      ['write', { file_path: 'denied.txt', content: 'no' }]
    ],
    false
  )
  await execute(run.options)
  assert.match(run.steps[1], /orchid-28/)
  assert.ok(!(await readdir(run.folder)).includes('denied.txt'))
})
test('full access activates native local commands for this conversation', async t => {
  const { options, reviewed, steps, seen } = await harness(t, 'full', [command('echo independent-47')], false)
  await execute(options)
  assert.equal(reviewed.length, 0)
  assert.equal(seen[0].tool, shell)
  assert.match(steps[1], /independent-47/)
})
