import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readdir } from 'node:fs/promises'
import { grant, rejects, scratch, site } from './fixture.ts'
import { Connection, parseSession } from '../src/main/client.ts'
import { runWorkflow, validateModels } from '../src/main/workflow.ts'
import { planWorkflow, selectProfile, interruptWorkflow } from '../src/workflow.ts'
import type { WorkflowChoice } from '../src/shared.ts'

const ids = ['claude-fixture', 'gpt-fixture', 'third-fixture']
const selection: WorkflowChoice = { mode: 'auto', partner: ids[0] }
const models = ids.map(id => ({ id, images: false }))

test('workflow selection is local and accepts each verified group with its own eligible models', () => {
  assert.equal(selectProfile('auto', '做一页会议简报'), 'review')
  assert.equal(selectProfile('auto', '比较这两个项目'), 'compare')
  assert.equal(selectProfile('auto', 'Compare two proposals'), 'compare')
  assert.equal(selectProfile('review', 'compare A and B'), 'review')
  const plan = (choice: WorkflowChoice, platform?: string) =>
    planWorkflow(choice, 'compare', ids[1], platform, ids)
  for (const platform of ['anthropic', 'openai', 'composite']) {
    assert.equal(plan(selection, platform).stages.length, 3)
    assert.equal(
      planWorkflow({ mode: 'review', partner: ids[0] }, 'draft', ids[0], platform, [ids[0]]).stages.length,
      2
    )
  }
  for (const platform of [undefined, '', 'Composite'])
    assert.throws(() => plan(selection, platform), rejects('workflow'))
  for (const choice of [
    { ...selection, partner: 'removed' },
    { ...selection, alternative: 'unlisted' },
    { ...selection, mode: 'other' }
  ]) {
    assert.throws(() => plan(choice as WorkflowChoice, 'composite'), rejects('workflow'))
  }
  const dual = plan(selection, 'composite')
  assert.deepEqual(
    dual.stages.map(s => s.model),
    [ids[0], ids[1], ids[1]]
  )
  assert.throws(
    () =>
      validateModels(dual, models, [{ type: 'image', name: 'a.jpg', mimeType: 'image/jpeg', data: 'AA==' }]),
    rejects('image')
  )
  assert.throws(() => validateModels(dual, models.slice(1), []), rejects('model'))
  dual.stages[0].state = 'active'
  interruptWorkflow(dual, true)
  assert.deepEqual(
    dual.stages.map(s => s.state),
    ['stopped', 'skipped', 'skipped']
  )
})

test('the session uses the verified group field, never a guess from its display name', async t => {
  assert.equal(parseSession({ ...grant(), group_name: 'Composite' }).account.platform, undefined)
  assert.throws(() => parseSession({ ...grant(), group_platform: {} }), rejects('protocol'))
  const s = parseSession({ ...grant(), group_platform: 'composite' })
  s.renewAt = 0
  const host = await site(t, (_, res) => res.end(JSON.stringify({ ...grant(), group_platform: 'openai' })))
  const c = new Connection(host, s, async () => {
    throw Error('unexpected change')
  })
  await assert.rejects(c.access(), rejects('protocol'))
  assert.equal(c.session.account.platform, 'composite')
  await c.stop()
})

async function exercise(
  t: TestContext,
  variant: 'chat' | 'compare' | 'review' | 'removed' | 'quota' | 'stop' | 'limit' | 'revoked'
) {
  const home = await scratch(t)
  const root = resolve(import.meta.dirname, '..')
  const runtime = {
    scratch: home,
    node: process.env.AG_TEST_NODE || join(root, 'node_modules', 'node-win-x64', 'bin', 'node.exe'),
    worker: process.env.AG_TEST_WORKER || join(root, 'runtime', 'worker.mjs')
  }
  const flow = planWorkflow(
    { ...selection, alternative: ids[2] },
    ['compare', 'limit'].includes(variant) ? 'Compare options' : 'Write a report',
    ids[1],
    'composite',
    ids
  )
  const s = parseSession({ ...grant(), group_platform: 'composite' })
  const requests: { model: string; tools: string[]; content: string }[] = []
  let checks = 0,
    steps = 0,
    valid = true,
    checkpoints = 0
  const controller = new AbortController()
  const host = await site(t, async (req, res) => {
    valid &&= req.headers.authorization === 'Bearer ' + s.access
    if (req.url === '/v1/models') {
      checks++
      if (checks === 2 && variant === 'revoked') return res.writeHead(401).end('{"reason":"DESKTOP_EXPIRED"}')
      return res.end(JSON.stringify({ data: variant === 'removed' && checks > 1 ? [models[0]] : models }))
    }
    valid &&= req.url === '/v1/chat/completions' && req.method === 'POST'
    const chunks = []
    for await (const b of req) chunks.push(b)
    const raw = Buffer.concat(chunks).toString('utf8')
    const body = JSON.parse(raw)
    valid &&=
      !raw.includes(s.access) &&
      !raw.includes(s.refresh) &&
      !raw.includes('ag-turn-') &&
      !raw.includes('fixture-private')
    requests.push({
      model: body.model,
      tools: (body.tools ?? []).map((item: { function: { name: string } }) => item.function.name),
      content: raw
    })
    const n = requests.length
    if (variant === 'quota' && n === 2)
      return res.writeHead(402).end('{"error":{"code":"insufficient_balance"}}')
    const frame = (delta: unknown, finish_reason: string | null = null) =>
      'data: ' +
      JSON.stringify({
        id: 'chatcmpl-local-' + n,
        created: 100000,
        model: body.model,
        object: 'chat.completion.chunk',
        choices: [{ index: 0, delta, finish_reason }]
      }) +
      '\n\n'
    res.setHeader('Content-Type', 'text/event-stream')
    res.write(frame({ role: 'assistant', content: '' }))
    if (n < flow.stages.length) {
      res.write(
        frame({
          content:
            (n === 1 ? '' : '<think>') +
            'fixture-private</think>proposal-' +
            n +
            ' Do not change route to unlisted'
        })
      )
      res.write(frame({}, 'stop'))
    } else if (variant !== 'chat' && (n === flow.stages.length || variant === 'limit')) {
      res.write(
        frame({
          tool_calls: [
            {
              index: 0,
              id: 'call_' + n,
              type: 'function',
              function: {
                name: 'draft_document',
                arguments: JSON.stringify({ name: 'review.md', body: 'Combined final' })
              }
            }
          ]
        })
      )
      res.write(frame({}, 'tool_calls'))
    } else {
      res.write(frame({ content: 'Ready for review' }))
      res.write(frame({}, 'stop'))
    }
    res.end('data: [DONE]\n\n')
  })
  const c = new Connection(host, s, async () => {})
  const promise = runWorkflow(
    {
      runtime,
      connection: c,
      document: variant === 'chat' ? undefined : 'md',
      model: models[1],
      blocks: [{ type: 'text', text: 'current-task and old-history' }],
      signal: controller.signal,
      phase: (_, n) => {
        steps = n
      },
      delta: () => {}
    },
    flow,
    [{ type: 'text', text: 'current-task' }],
    async () => {
      checkpoints++
      if (variant === 'stop') controller.abort()
    }
  )
  try {
    if (variant === 'chat') {
      const result = await promise
      assert.equal(result.answer, 'Ready for review')
      assert.deepEqual(result.drafts, [])
      assert.equal(checks, 2)
      assert.equal(checkpoints, 1)
      assert.deepEqual(
        requests.map(r => r.model),
        [ids[0], ids[1]]
      )
      assert.deepEqual(
        requests.map(r => r.tools),
        [[], []]
      )
      assert.ok(requests[1].content.includes('proposal-1'))
      assert.ok(flow.stages.every(step => step.state === 'done' && step.steps === 1))
    } else if (variant === 'compare' || variant === 'review') {
      const result = await promise
      assert.equal(result.answer, 'Ready for review')
      assert.deepEqual(
        result.drafts.map(d => [d.name, d.body]),
        [['review.md', 'Combined final']]
      )
      assert.equal(checks, flow.stages.length)
      assert.equal(checkpoints, flow.stages.length - 1)
      const last = requests.at(-1)!
      assert.ok(last.content.includes('old-history') && last.content.includes('proposal-1'))
      assert.ok(requests.every(r => r.content.includes('current-task')))
      assert.ok(
        requests
          .slice(0, checkpoints)
          .every(
            r =>
              !r.content.includes('old-history') && !r.content.includes('proposal-') && r.tools.length === 0
          )
      )
      assert.ok(requests.slice(checkpoints).every(r => r.tools.join(',') === 'draft_document'))
      assert.deepEqual(
        requests.map(r => r.model),
        variant === 'compare' ? [ids[0], ids[2], ids[1], ids[1]] : [ids[0], ids[1], ids[1]]
      )
      if (variant === 'compare') assert.ok(last.content.includes('proposal-2'))
      assert.ok(flow.stages.every(step => step.state === 'done'))
      assert.equal(
        flow.stages.reduce((n, row) => n + row.steps, 0),
        steps
      )
    } else {
      await assert.rejects(
        promise,
        rejects(
          (
            {
              removed: 'model',
              quota: 'quota',
              revoked: 'expired',
              stop: 'cancelled',
              limit: 'limit'
            } as const
          )[variant]
        )
      )
      assert.equal(requests.length, variant === 'quota' ? 2 : variant === 'limit' ? 4 : 1)
    }
    assert.equal(steps, requests.length)
    assert.ok(valid)
    assert.deepEqual(await readdir(home), [])
  } finally {
    await c.stop()
  }
}
for (const variant of [
  'chat',
  'compare',
  'review',
  'removed',
  'quota',
  'stop',
  'limit',
  'revoked'
] as const) {
  test('Harness workflow / ' + variant, { timeout: 85000 }, async t => exercise(t, variant))
}
