import { strict as assert } from 'node:assert'
import { setImmediate as yieldToLoop } from 'node:timers/promises'
import { arrange, commandPlan, ordered, budget, referenceLimit } from '../src/commands.ts'
import { runGraph } from '../src/main/commands.ts'
import type { Connection } from '../src/main/client.ts'
import type { Options } from '../src/main/engine.ts'
import { Problem, type CommandGraph, type Wallet } from '../src/shared.ts'

// All fixtures are deterministic. No URLs, device credentials, application
// state, model weights or renderer bridge are required by the scheduler test.
export const routes: Wallet[] = Array.from({ length: 8 }, (_, i) => ({
  groupId: i + 1,
  group: [
    'Claude 专属',
    'GPT 专属',
    'Composite · 策划',
    'Composite · 交付',
    '资料组',
    '核验组',
    '预算组',
    '复核组'
  ][i],
  platform: ['anthropic', 'openai', 'composite', 'composite'][i % 4]
}))
export function syntheticModel(w: number) {
  // Provider-shaped fixture IDs exercise the family palette and its neutral
  // fallback at overview zoom. None of these routes leave the recorder.
  return [
    'claude-sample',
    'gpt-sample',
    'deepseek-sample',
    'kimi-sample',
    'jev-sample',
    'gpt-check-sample',
    'claude-check-sample',
    'ag-sample'
  ][(w - 1) % 8]
}
export const scenarios = ['chain', 'funnel', 'dense', 'weave', 'single', 'islands'] as const
export type Scenario = (typeof scenarios)[number]
const pad = (n: number) => String(n).padStart(3, '0')
export function fixture(kind: Scenario): CommandGraph {
  const graph: CommandGraph = { nodes: [], links: [] }
  const node = (i: number) => 'n' + pad(i + 1)
  const edge = (from: number, to: number) => graph.links.push({ from: node(from), to: node(to) })
  for (let i = 0; i < 512; i++) {
    const wallet = kind === 'single' ? 1 : (i % routes.length) + 1
    graph.nodes.push({
      id: node(i),
      x: 0,
      y: 0,
      wallet,
      model: syntheticModel(wallet),
      label: '步骤 ' + pad(i + 1),
      instruction: 'TASK_' + node(i),
      ...(kind === 'dense' || kind === 'weave' || kind === 'single'
        ? { box: '工作区 ' + String(1 + Math.floor((i % 16) / 4)).padStart(2, '0') }
        : {})
    })
  }
  if (kind === 'chain') {
    for (let i = 1; i < 512; i++) edge(i - 1, i)
  } else if (kind === 'funnel') {
    for (let i = 1; i < 511; i++) {
      edge(0, i)
      edge(i, 511)
    }
  } else if (kind === 'islands') graph.separate = true
  else {
    graph.separate = true
    for (let r = 1; r < 32; r++)
      for (let j = 0; j < 16; j++) {
        if (kind === 'weave') {
          const used = new Set<number>()
          for (let k = 0; k < 8 + (r <= 8 ? 1 : 0); k++) {
            const depth = 1 + ((7 * j + 3 * k + r) % Math.min(6, r))
            let lane = (j + 5 * k + r) % 16
            while (used.has((r - depth) * 16 + lane)) lane = (lane + 1) % 16
            const from = (r - depth) * 16 + lane
            used.add(from)
            edge(from, r * 16 + j)
          }
        } else
          for (let k = 0; k < 8 + (r <= 8 ? 1 : 0); k++)
            edge((r - 1) * 16 + ((j + k * 5 + r) % 16), r * 16 + j)
      }
  }
  arrange(graph)
  return graph
}
export function milliseconds(start: number) {
  return Number((performance.now() - start).toFixed(2))
}
type Failure =
  'none' | 'preflight' | 'cancel' | 'revoke' | 'overflow' | 'join' | 'disconnect' | 'node' | 'persistence'
export async function dispatchFixture(kind: Scenario, failure: Failure = 'none') {
  const start = performance.now()
  const graph = fixture(kind)
  const flow = commandPlan(graph, routes)
  const planMs = milliseconds(start)
  const lookups = new Map(flow.stages.map(r => [r.id!, r]))
  const root = new AbortController(),
    device = new AbortController()
  const inFlight = new Set<number>(),
    finished = new Set<string>()
  let calls = 0,
    peak = 0,
    catalogs = 0,
    checks = 0,
    edges = 0,
    history = 0,
    finals = 0
  const connection = {
    signal: device.signal,
    session: { account: routes[0], wallets: routes.slice(1) },
    async models(_signal: AbortSignal, wallet: number) {
      ++catalogs
      if (failure === 'preflight' && wallet === 8) return []
      if (failure === 'revoke' && calls >= 97) throw new Problem('noGroup')
      return [{ id: syntheticModel(wallet), images: false }]
    }
  } as unknown as Connection
  const o: Options = {
    connection,
    runtime: { node: '', worker: '', scratch: '' },
    model: { id: 'unused', images: false },
    signal: root.signal,
    phase() {},
    delta() {},
    blocks: [{ type: 'text', text: 'HISTORY_PRIVATE' }]
  }
  const timer = performance.now()
  const execution = runGraph(
    o,
    flow,
    [{ type: 'text', text: 'REQUEST' }],
    async () => {
      checks++
      if (failure === 'persistence' && checks === 19) throw new Problem('storage')
    },
    async job => {
      assert.ok(!job.signal.aborted)
      const last = job.blocks.at(-1)
      assert.ok(last?.type === 'text')
      const id = JSON.parse(last.text.split('\n').at(-1)!).task.slice(5)
      const step = lookups.get(id)!
      assert.equal(step.wallet, job.wallet)
      assert.equal(step.model, job.model.id)
      assert.ok(!finished.has(id))
      assert.ok(!inFlight.has(job.wallet!), 'one request per wallet')
      inFlight.add(job.wallet!)
      peak = Math.max(inFlight.size, peak)
      assert.ok(peak <= 2, 'two active wallets')
      const from = step.from ?? []
      if (from.length) {
        const prior = job.blocks.at(-2)
        assert.ok(prior?.type === 'text')
        const payload = JSON.parse(prior.text.split('\n').at(-1)!)
        assert.deepEqual(
          payload,
          from.map(k => ({ stage: lookups.get(k)!.label, answer: 'OK_' + k }))
        )
        for (const parent of from) assert.ok(finished.has(parent))
        edges += from.length
      }
      if (job.stage?.final) finals++
      if (job.blocks[0].type === 'text' && job.blocks[0].text === 'HISTORY_PRIVATE') {
        history++
        assert.ok(job.stage?.final)
      }
      assert.equal(job.stage?.limit, 1)
      ++calls
      job.phase('thinking', 1)
      try {
        if (failure === 'cancel' && calls === 127) root.abort()
        if (failure === 'disconnect' && calls === 55) device.abort()
        if (failure === 'node' && calls === 28) throw new Problem('engine')
        await yieldToLoop()
        if (job.signal.aborted) throw new Problem('cancelled')
        finished.add(id)
        return {
          drafts: [],
          answer:
            failure === 'join' && id !== 'n001'
              ? '!'.repeat(11999)
              : failure === 'overflow'
                ? '!'.repeat(referenceLimit + 1)
                : 'OK_' + id
        }
      } finally {
        inFlight.delete(job.wallet!)
      }
    }
  )
  if (failure === 'none') {
    const answer = await execution
    assert.equal(calls, graph.nodes.length)
    assert.equal(edges, graph.links.length)
    assert.equal(finished.size, calls)
    assert.equal(peak, ['chain', 'single'].includes(kind) ? 1 : 2)
    assert.equal(finals, flow.outputs ? 0 : 1)
    assert.equal(history, finals)
    assert.equal(answer.drafts.length, 0)
    assert.equal(catalogs, calls + new Set(graph.nodes.map(n => n.wallet)).size)
    assert.equal(
      flow.stages.reduce((n, s) => n + s.steps, 0),
      calls
    )
    assert.ok(flow.stages.every(row => row.state === 'done'))
    if (flow.outputs)
      assert.deepEqual(
        answer.answer.match(/OK_n\d+/g),
        flow.outputs.map(id => 'OK_' + id)
      )
    else assert.equal(answer.answer, 'OK_n512')
  } else {
    const expected = {
      preflight: 'model',
      cancel: 'cancelled',
      revoke: 'noGroup',
      overflow: 'graphInputs',
      join: 'graphInputs',
      disconnect: 'cancelled',
      node: 'engine',
      persistence: 'storage'
    }[failure]
    await assert.rejects(execution, (e: unknown) => e instanceof Problem && e.message === expected)
    assert.ok(calls < graph.nodes.length)
    if (failure === 'preflight') assert.equal(calls, 0)
    if (failure === 'cancel') assert.ok(calls >= 127 && calls <= 128)
    if (failure === 'revoke') assert.equal(calls, 98)
    if (failure === 'overflow') {
      assert.ok(calls <= 2)
      assert.ok(flow.stages.some(row => row.state === 'done' && row.result?.length === referenceLimit + 1))
    }
    if (failure === 'join') {
      assert.ok(calls <= 5)
      assert.equal(flow.stages.at(-1)?.state, 'failed')
    }
    if (failure === 'persistence') assert.equal(checks, 19)
    const stopped = calls
    await yieldToLoop()
    assert.equal(calls, stopped)
  }
  assert.equal(inFlight.size, 0)
  return {
    kind,
    failure,
    nodes: graph.nodes.length,
    links: graph.links.length,
    ranks: ordered(graph).length,
    outputs: flow.outputs?.length ?? 1,
    wallets: budget(flow, false).rows.length,
    planMs,
    dispatchMs: milliseconds(timer),
    calls,
    catalogs,
    peak,
    checkpoints: checks,
    inputsCompared: edges,
    historyRecipients: history,
    finals,
    inFlight: inFlight.size
  }
}
