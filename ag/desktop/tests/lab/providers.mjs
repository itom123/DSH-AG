// Two local Qwen models speak to AG over different wire protocols. No vendor
// identity, credential or production endpoint is used in this exercise.
import { output as reviewRoot } from '../../scripts/runtime.mjs'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { connect } from './flow.mjs'
import { execute } from '../../src/main/engine.ts'
import { request, revoke } from '../../src/main/client.ts'
import { runWorkflow } from '../../src/main/workflow.ts'
import { planWorkflow } from '../../src/workflow.ts'

const small = 'Qwen3-0.6B',
  large = 'Qwen3-1.7B'
const desktop = resolve(import.meta.dirname, '../..')
const evidence = join(reviewRoot, 'evidence')
export async function checkUsage(ctx, device, models, before) {
  const key = device.session.account.keyId
  let usage, rows
  for (let i = 0; i < 12; i++) {
    rows = (await ctx.call('/usage?api_key_id=' + key, undefined, ctx.userToken)).items
    usage = await device.usage()
    if (rows.length === models.length && usage.requests === models.length) break
    await delay(700)
  }
  assert.deepEqual(rows.map(r => r.model).sort(), [...models].sort())
  assert.equal(usage.requests, models.length)
  const tokens = rows.reduce(
    (n, r) =>
      n + r.input_tokens + r.output_tokens + (r.cache_read_tokens ?? 0) + (r.cache_creation_tokens ?? 0),
    0
  )
  const cost = rows.reduce((n, r) => n + r.actual_cost, 0)
  assert.ok(tokens > 0 && cost > 0)
  assert.equal(tokens, usage.tokens)
  assert.ok(Math.abs(cost - usage.cost) < 1e-8 && Math.abs(before - usage.remaining - cost) < 1e-8)
  return {
    requests: usage.requests,
    tokens,
    cost,
    site: rows.map(r => ({
      model: r.model,
      input: r.input_tokens,
      output: r.output_tokens,
      cacheRead: r.cache_read_tokens ?? 0,
      cacheWrite: r.cache_creation_tokens ?? 0,
      cost: r.actual_cost
    })),
    deviceAndSiteMatch: true
  }
}
export default async function run(ctx) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(ctx.userMail, 'workflow@example.test')
  const runtime = {
    node: join(desktop, 'node_modules/node-win-x64/bin/node.exe'),
    worker: join(desktop, 'runtime/worker.mjs'),
    scratch: ctx.temp
  }
  const out = ctx.evidence ?? evidence
  await mkdir(out, { recursive: true })
  const report = {
    environment: 'isolated',
    providers: { anthropic: 'llama.cpp /v1/messages', openai: 'llama.cpp /v1/chat/completions' },
    runs: []
  }
  for (const platform of ['anthropic', 'openai', 'composite']) {
    const group = ctx.groups.find(g => g.platform === platform)
    const expected = platform === 'composite' ? [small, large] : [platform === 'anthropic' ? small : large]
    assert.ok(group && group.is_exclusive)
    const check = await ctx.call(
      '/desktop/catalog',
      { group_id: group.id, expected_user_id: ctx.user.id },
      ctx.userToken
    )
    assert.deepEqual(check, { status: 'available' })
    const c = await connect({ ...ctx, group })
    const entry = { platform, exclusive: true, catalog: check.status, models: [] }
    try {
      assert.equal(c.session.account.platform, platform)
      assert.equal(c.session.account.groupId, group.id)
      const models = await c.models()
      entry.models = models.map(m => m.id)
      assert.deepEqual([...entry.models].sort(), expected)
      const before = await c.usage()
      assert.equal(before.requests, 0)
      const task =
        platform === 'composite'
          ? 'Summarise why a team should check a date before sending an invitation. Use a single short English sentence. Do not create a file.'
          : 'Reply with the single English word READY and nothing else. No file.'
      const blocks = [{ type: 'text', text: task }]
      let steps = 0
      const options = {
        runtime,
        connection: c,
        blocks,
        model: models.find(m => m.id === expected.at(-1)),
        signal: AbortSignal.timeout(180000),
        phase: (_, n) => {
          steps = n
        },
        delta: () => {}
      }
      const flow =
        platform === 'composite'
          ? planWorkflow({ mode: 'auto', partner: small }, task, large, platform, entry.models)
          : null
      console.log('Local route', platform, entry.models.join(' and '))
      const output = flow ? await runWorkflow(options, flow, blocks, async () => {}) : await execute(options)
      assert.ok(output.answer.trim())
      assert.deepEqual(output.drafts, [])
      entry.drafts = output.drafts.length
      assert.doesNotMatch(output.answer, /<\/?(?:think(?:ing)?|reasoning)>/i)
      entry.nonEmptyAnswer = true
      const scheduled = flow
        ? flow.stages.flatMap(s => Array(s.steps).fill(s.model))
        : Array(steps).fill(expected[0])
      assert.equal(scheduled.length, steps)
      if (flow) {
        assert.ok(flow.stages[0].result && flow.stages.every(s => s.state === 'done'))
        assert.deepEqual([...new Set(scheduled)], [small, large])
        entry.stages = flow.stages.map(s => ({
          label: s.label,
          model: s.model,
          requests: s.steps,
          state: s.state
        }))
      }
      entry.usage = await checkUsage(ctx, c, scheduled, before.remaining)
      console.log('Matched', platform, entry.usage.requests, entry.usage.tokens)
    } finally {
      await c.stop()
      await revoke(ctx.site, c.session.refresh)
      await assert.rejects(
        request(ctx.site, '/v1/models', new AbortController().signal, undefined, c.session.access),
        err => err.code === 'expired'
      )
      entry.revoked = true
    }
    report.runs.push(entry)
    await writeFile(join(out, 'providers.json'), JSON.stringify(report, null, 2) + '\n')
  }
}
