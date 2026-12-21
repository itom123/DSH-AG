// Public locked compaction, token meter, loop, projections and tool pipeline.
// Only the model, provider registry and the AG Host transport are simulated.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { group, model, open, text, tool, type Route } from './stock-loop-fixture.ts'

const load = (name: string) => import(name)
const destination: Route = { ...group, models: [{ id: model, context: 65536, maxOutput: 32768 }] }
const previous = (maxOutput: number): Route => ({
  ...group,
  provider: 'ag-2',
  models: [{ id: model, context: 262144, maxOutput }]
})

// The same public id belongs to two different paying groups. Two genuine
// turns let the native meter keep the last turn and condense the first.
async function answered(t: TestContext, limit: number, hot = false) {
  const old = previous(limit)
  const a = await open(t, true, hot ? [destination] : [destination, old])
  if (hot) {
    assert.ok(!a.profiles.has(old.provider))
    a.publish!(old)
  }
  assert.equal(a.profiles.get(old.provider).models[0].maxTokens, limit)
  a.agent.model.select({ provider: old.provider, model })
  a.replies.push(tool(1), text('old answer'), text('latest answer'))
  for (const marker of ['first', 'last']) {
    assert.deepEqual(await a.send('user', marker + 'x'.repeat(75000)), { kind: 'completed' })
  }
  assert.deepEqual(
    a.calls.map(c => c.provider),
    ['ag-2', 'ag-2', 'ag-2']
  )
  assert.equal(a.summaries.length, 0)
  assert.deepEqual(a.effects, [1])
  const tokens = a.ctx.tokenMeter.measure(a.agent.session).totalTokens
  assert.ok(tokens > 32768 && tokens < 65536)
  a.measurements.length = 0
  return a
}

for (const change of ['stable', 'new group', 'lowered', 'withdrawn', 'truncated']) {
  test('stock pressure uses the new target and summary keeps the answering route: ' + change, async t => {
    const a = await answered(t, 512, change === 'new group')
    const history = a.agent.session.surface.nodes.slice()
    const attempts = a.events('assistant/message')
    if (change === 'lowered') {
      a.publish!(previous(256))
      assert.equal(a.profiles.get('ag-2').models[0].maxTokens, 256)
    }
    if (change === 'withdrawn') {
      a.publish!({ ...previous(512), models: [] })
      assert.ok(!a.profiles.has('ag-2'))
    }
    a.agent.model.select({ provider: destination.provider, model })
    a.summaryReplies.push(text('condensed', change === 'truncated' ? 'max-tokens' : 'stop'))
    a.replies.push(text('new reply'))
    const result = await a.send()
    assert.equal(a.measurements[0], 'ag-1')
    assert.deepEqual(
      a.summaries.map(s => [s.provider, s.model, s.maxTokens]),
      [['ag-2', model, change === 'new group' ? 4096 : 512]]
    )
    assert.equal(a.submitted.length, change === 'stable' || change === 'truncated' ? 1 : 0)
    assert.equal(a.events('compaction/start').length, 1)
    assert.equal(a.events('compaction/end').length, 1)
    if (change === 'stable') {
      assert.deepEqual(result, { kind: 'completed' })
      assert.equal(a.calls.length, 4)
      assert.equal(a.calls[3].provider, 'ag-1')
      assert.match(JSON.stringify(a.calls[3].messages), /condensed/)
      assert.equal(a.events('compaction/summary').length, 1)
      assert.equal(a.events('compaction/summary')[0].data.provider, 'ag-2')
    } else {
      assert.equal(result.kind, 'error')
      assert.equal(result.error.code, 'MODEL_SWITCH_COMPACTION_FAILED')
      assert.match(
        result.error.message,
        change === 'truncated'
          ? /incomplete checkpoint/
          : change === 'withdrawn'
            ? /could not be verified/
            : /summary exceeds/
      )
      assert.equal(a.events('compaction/summary').length, 0)
      assert.deepEqual(a.agent.session.surface.nodes, history)
      assert.deepEqual(a.events('assistant/message'), attempts)
      assert.equal(a.agent.session.requestHeader().config.provider, 'ag-2')
      assert.equal(a.calls.length, 3)
    }
    assert.deepEqual(a.effects, [1])
    assert.equal(a.events('tool/result').length, 1)
  })
}

for (const [before, after] of [
  [262144, 8192],
  [8192, 262144]
]) {
  test('stock same-model window change prepares one fresh next request from ' + before, async t => {
    const route = (cap: number) => ({
      ...group,
      models: [{ id: model, context: 262144, maxOutput: 65536, cap }]
    })
    const a = await open(t, true, [route(before)])
    a.replies.push(text('remembered'), text('continued'))
    assert.deepEqual(await a.send(), { kind: 'completed' })
    const old = a.agent.session.requestHeader()
    a.publish!(route(after))
    assert.deepEqual(a.agent.session.requestHeader(), old)
    assert.equal(old.config.maxTokens, before === 8192 ? 4096 : 65536)
    assert.equal(old.adapterDefaults.maxTokens, true)
    assert.deepEqual(await a.send(), { kind: 'completed' })
    assert.deepEqual(
      a.calls.map(c => c.maxTokens),
      [old.config.maxTokens, after === 8192 ? 4096 : 65536]
    )
    assert.match(JSON.stringify(a.calls[1].messages), /remembered/)
    assert.equal(a.events('assistant/message').length, 2)
    assert.equal(a.events('model/selection').length, 0)
    assert.equal(a.summaries.length, 0)
    assert.equal(a.events('compaction/start').length, 0)
    assert.deepEqual(a.effects, [])
  })
}

for (const guarded of [false, true]) {
  test('stock manual summary beyond 4096 keeps the original tool receipt, guarded=' + guarded, async t => {
    const large = { ...group, models: [{ id: model, context: 1048576, maxOutput: 131072 }] }
    const a = await open(t, guarded, [large])
    a.replies.push(tool(1), text('done'), text('retained'))
    await a.send('user', 'input'.repeat(12000))
    await a.send()
    const output = 'abcdefgh'.repeat(2500)
    assert.ok(
      a.ctx.tokenMeter.estimateMessage({ role: 'user', content: [{ type: 'text', text: output }] }) > 4096
    )
    a.summaryReplies.push(text(output))
    const result = await a.ctx.compaction.compactNow(a.agent, new AbortController().signal)
    assert.ok(result)
    assert.deepEqual(
      a.submitted.map(s => [s.provider, s.model, s.maxTokens]),
      [['ag-1', model, 65536]]
    )
    assert.equal(a.events('compaction/summary')[0].data.summary[0].text, output)
    assert.equal(a.events('compaction/end').length, 1)
    assert.deepEqual(a.effects, [1])
    assert.equal(a.events('tool/result').length, 1)
    assert.equal(a.calls.length, 3)
  })
}

test('SDK and Host summary ceilings use each declared route and the locked adapter still fits the wire', async () => {
  const { compaction, modelLimits, summaryConfig } = await load('../runtime/presets.mjs')
  const { buildBaseOptions } = await load('../node_modules/@earendil-works/pi-ai/dist/api/simple-options.js')
  for (const [limit, cap, expected] of [
    [1, undefined, 1],
    [128, undefined, 128],
    [512, undefined, 512],
    [4097, undefined, 4097],
    [32768, undefined, 32768],
    [131072, undefined, 65536],
    [131072, 8192, 4096],
    [131072, 32768, 28672],
    [0, undefined, 4096],
    [undefined, undefined, 4096]
  ] as const) {
    const row = { id: model, context: 262144, maxOutput: limit, cap }
    const limits = modelLimits(row)
    const sdk = compaction(limits.maxTokens, row).config
    const host = summaryConfig([{ ...group, models: [row] }, previous(256)])
    const actual =
      host.modelPolicies.find((p: any) => p.provider === group.provider)?.maxTokens ?? host.maxTokens
    assert.equal(actual, expected)
    assert.equal(sdk.maxTokens, expected)
    assert.equal(host.modelPolicies.find((p: any) => p.provider === 'ag-2').maxTokens, 256)
    assert.equal(host.headroomTokens, 0)
    const message = { role: 'user', content: 'x'.repeat(4096), timestamp: 1 }
    const projected = buildBaseOptions(limits, { messages: [message] }, { maxTokens: actual }, 'fixture')
    assert.ok(projected.maxTokens > 0 && projected.maxTokens <= actual)
    if (cap === 8192) assert.ok(projected.maxTokens < actual)
  }
})
