// Randomise card order, edge order, numbering, layout, routes and completion
// order independently. The expected inputs are computed from source edges,
// never from the planner's own dependency list.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate as next } from 'node:timers/promises'
import { arrange, commandPlan, budget, canLink, indexGraph, ordered } from '../../src/commands.ts'
import { runGraph } from '../../src/main/commands.ts'
import { executionMap } from '../../src/ui/execution.ts'
import { root, output } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'
const N = 512,
  E = 4096
const runCount = 128
const anchor = 0x20261212
const fingerprint = createHash('sha256')
const stats = {
  environment: 'mixed-dags/simulated-responses',
  modelRequests: 0,
  seed: anchor,
  plots: [],
  nodeCount: 0,
  comparisons: 0,
  historyUses: 0,
  blockedCycles: 0,
  planned: 0
}
function randomFor(seed) {
  let x = seed >>> 0
  return n => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    return Math.floor(((x >>> 0) * n) / 4294967296)
  }
}
function shuffle(items, pick) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = pick(i + 1)
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}
async function trial(i) {
  const seed = (anchor + Math.imul(i, 0x9e3779b9)) >>> 0
  const pick = randomFor(seed)
  const k = [1, 2, 3, 5, 8, 16, 32, 64][Math.floor(i / 4) % 8]
  const assignments = Array.from({ length: k }, (_, j) => ({ groupId: j + 1, group: '分组 ' + (j + 1) }))
  const ids = shuffle(
    Array.from({ length: N }, (_, j) => 'N' + String(j).padStart(3, '0')),
    pick
  )
  const span = 1 + pick(24)
  const rows = ids.map((id, j) => ({
    id,
    x: 0,
    y: 0,
    label: '核对 · ' + (j % 9) + ' "来源"\\',
    wallet: j < k ? j + 1 : 1 + pick(k),
    instruction: 'ROLE_' + id,
    model: 'label-' + pick(3),
    box: '分区 ' + (j % span)
  }))
  const outgoing = new Set()
  const wires = new Set()
  function add(a, b) {
    if (a === b) return
    if (a > b) [a, b] = [b, a]
    wires.add(a * N + b)
    outgoing.add(ids[a])
  }
  // One ordered spine, a single uneven join, a split with disconnected exits,
  // and a graph whose edges can skip arbitrary numbers of layers.
  const family = ['spine', 'merge', 'split', 'mesh'][i % 4]
  for (let j = 0; j < N - 1; j++) {
    if (family === 'spine') add(j, j + 1)
    if (family === 'merge') add(j, j + 1 + pick(N - 1 - j))
    if (family === 'split') add(pick(j + 1), j + 1)
  }
  while (wires.size < E) add(pick(N), pick(N))
  const links = shuffle(
    [...wires].map(n => ({ from: ids[Math.floor(n / N)], to: ids[n % N] })),
    pick
  )
  const graph = { nodes: shuffle(rows.slice(), pick), links, separate: true }
  const lookup = new Map(rows.map(r => [r.id, r]))
  const ends = graph.nodes.filter(n => !outgoing.has(n.id)).map(n => n.id)
  const incoming = new Map(rows.map(r => [r.id, []]))
  for (const { from, to } of links) incoming.get(to).push(from)
  const rank = new Map()
  for (const id of ids) rank.set(id, Math.max(0, ...incoming.get(id).map(p => rank.get(p))) + 1)
  const depth = Math.max(...rank.values())
  arrange(graph)
  const occupied = new Set(graph.nodes.map(p => p.x + ':' + p.y))
  assert.equal(occupied.size, N)
  const tracks = ordered(graph, indexGraph(graph))
  assert.equal(tracks.length, depth)
  for (const [i, layer] of tracks.entries()) for (const r of layer) assert.equal(rank.get(r.id), i + 1)
  const example = links[pick(links.length - 1)]
  const trimmed = { ...graph, links: links.filter(e => e !== links.at(-1)) }
  assert.ok(!canLink(trimmed, example.to, example.from))
  const cyclic = {
    ...graph,
    links: [...links.filter(e => e !== example).slice(0, -1), example, { from: example.to, to: example.from }]
  }
  assert.equal(cyclic.links.length, E)
  assert.throws(
    () => commandPlan(cyclic, assignments),
    e => e.code === 'graph'
  )
  stats.blockedCycles++
  const flow = commandPlan(graph, assignments)
  assert.deepEqual(flow.outputs ?? [flow.stages.at(-1).id], ends)
  const quote = budget(flow, false)
  assert.equal(quote.total, N)
  assert.equal(quote.rows.length, k)
  for (const r of quote.rows) assert.equal(r.requests, rows.filter(s => s.wallet === r.wallet).length)
  const view = executionMap(flow)
  assert.ok(view)
  assert.deepEqual(view.graph.nodes, graph.nodes)
  assert.deepEqual(
    view.graph.links.map(e => e.from + ':' + e.to).sort(),
    links.map(e => e.from + ':' + e.to).sort()
  )
  const check = new Map(flow.stages.map(s => [s.id, s]))
  for (const s of rows) assert.deepEqual(check.get(s.id).from, incoming.get(s.id))
  const controller = new AbortController()
  const inflight = new Set(),
    finished = new Set(),
    started = new Set()
  let peak = 0,
    sent = 0,
    received = 0,
    histories = 0,
    reads = 0
  const options = {
    runtime: { node: '', worker: '', scratch: '' },
    model: { id: 'unused', images: false },
    connection: {
      signal: controller.signal,
      session: { account: assignments[0], wallets: assignments.slice(1) },
      async models(_signal, wallet) {
        reads++
        assert.ok(assignments.some(g => g.groupId === wallet))
        return [0, 1, 2].map(i => ({ id: 'label-' + i, images: false }))
      }
    },
    phase() {},
    delta() {},
    signal: controller.signal,
    blocks: [
      { type: 'text', text: 'PRIVATE-HISTORY' },
      { type: 'text', text: 'USER-REQUEST' }
    ]
  }
  const message = id => 'value_' + id + ' "🧭"\\\n来源'
  const out = await runGraph(
    options,
    flow,
    [{ type: 'text', text: 'USER-REQUEST' }],
    async () => {},
    async job => {
      const id = JSON.parse(job.blocks.at(-1).text.split('\n').at(-1)).task.slice(5)
      const row = lookup.get(id)
      assert.ok(row && !started.has(id))
      assert.equal(job.wallet, row.wallet)
      assert.equal(job.model.id, row.model)
      assert.ok(!inflight.has(row.wallet))
      started.add(id)
      inflight.add(row.wallet)
      peak = Math.max(peak, inflight.size)
      assert.ok(peak <= Math.min(k, 2))
      const parents = incoming.get(id)
      const final = ends.length === 1 && id === ends[0]
      assert.equal(job.stage.final, final)
      assert.equal(job.stage.limit, 1)
      assert.equal(job.blocks[0].text, final ? 'PRIVATE-HISTORY' : 'USER-REQUEST')
      assert.equal(job.blocks.length, 2 + Number(final) + Number(parents.length > 0))
      if (final) histories++
      if (parents.length) {
        const payload = JSON.parse(job.blocks.at(-2).text.split('\n').at(-1))
        assert.deepEqual(
          payload,
          parents.map(p => ({ stage: lookup.get(p).label, answer: message(p) }))
        )
        for (const p of parents) assert.ok(finished.has(p))
        received += parents.length
      }
      sent++
      job.phase('thinking', 1)
      if (pick(2)) await next()
      if (pick(3) === 0) await next()
      finished.add(id)
      inflight.delete(row.wallet)
      return { drafts: [], answer: message(id) }
    }
  )
  assert.equal(sent, N)
  assert.equal(finished.size, N)
  assert.equal(inflight.size, 0)
  assert.equal(received, E)
  assert.equal(reads, N + k)
  assert.equal(histories, Number(ends.length === 1))
  assert.deepEqual(
    out.answer.match(/value_N\d{3}/g),
    ends.map(n => 'value_' + n)
  )
  assert.ok(flow.stages.every(s => s.state === 'done' && s.steps === 1))
  assert.deepEqual(out.drafts, [])
  fingerprint.update(JSON.stringify([graph.nodes, links, out.answer]))
  stats.plots.push([seed, family, depth, k, peak, ends.length])
  stats.nodeCount += sent
  stats.comparisons += received
  stats.historyUses += histories
  stats.planned += quote.total
}
const start = performance.now()
for (let i = 0; i < runCount; i++) {
  try {
    await trial(i)
  } catch (e) {
    console.error('Failed deterministic trial', i)
    throw e
  }
  if ((i + 1) % 32 === 0) console.log('Checked mixed layouts', i + 1)
}
stats.durationMs = Math.round(performance.now() - start)
stats.fingerprint = fingerprint.digest('hex')
stats.plotColumns = ['seed', 'family', 'depth', 'wallets', 'peak', 'outputs']
stats.sources = {}
for (const file of [
  'src/commands.ts',
  'src/main/commands.ts',
  'src/ui/execution.ts',
  'tests/lab/network-soak.mjs'
])
  stats.sources[file] = await hash(join(root, file))
const evidence = join(output, 'evidence', process.platform === 'darwin' ? 'mac' : '')
await mkdir(evidence, { recursive: true })
await writeFile(join(evidence, 'topology-mixed.json'), JSON.stringify(stats, null, 2) + '\n')
console.log(
  'Seeded graph suite',
  stats.nodeCount,
  'stages',
  stats.comparisons,
  'edges',
  stats.durationMs,
  'ms'
)
