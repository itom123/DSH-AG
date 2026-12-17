import test from 'node:test'
import assert from 'node:assert/strict'
import {
  arrange,
  bounds,
  boxes,
  budget,
  canLink,
  checkedGraph,
  commandPlan,
  edgeLimit,
  exampleGraph,
  extent,
  indexGraph,
  nodeLimit,
  ordered,
  reviewThreshold
} from '../src/commands.ts'
import {
  copyNodes,
  alignNodes,
  fitView,
  miniGeometry,
  graphModelName,
  graphPalette,
  modelFamily,
  refineMovement,
  zoomAt,
  world
} from '../src/ui/network.ts'
import { executionMap, currentStage } from '../src/ui/execution.ts'
import { referencePlan } from '../src/commands.ts'
import { fixture, dispatchFixture, routes, scenarios, syntheticModel } from './topologies.ts'
import { rejects } from './fixture.ts'
for (const kind of scenarios)
  test('512-node graph, geometry and actual dispatcher with synthetic responses / ' + kind, async () => {
    const graph = fixture(kind)
    assert.equal(graph.nodes.length, 512)
    assert.equal(nodeLimit, 512)
    if (['weave', 'single', 'dense'].includes(kind)) assert.equal(graph.links.length, 4096)
    const ids = new Set(graph.nodes.map(n => n.x + ':' + n.y))
    assert.equal(ids.size, 512)
    const copy = structuredClone(graph)
    arrange(graph)
    assert.deepEqual(graph, copy)
    const b = bounds(graph.nodes)
    const fit = fitView(graph.nodes, 875, 450, true)
    const map = miniGeometry(graph, 180, 110)
    for (const [x, y] of [
      [b.left, b.top],
      [b.right, b.bottom]
    ]) {
      assert.ok((x - fit.x) * fit.z >= 0 && (x - fit.x) * fit.z <= 875)
      assert.ok((y - fit.y) * fit.z >= 0 && (y - fit.y) * fit.z <= 450)
      assert.ok((x + map.x) * map.scale >= 0 && (x + map.x) * map.scale <= 180)
      assert.ok((y + map.y) * map.scale >= 0 && (y + map.y) * map.scale <= 110)
    }
    const before = world(fit, { x: 210, y: 73 }),
      after = world(zoomAt(fit, { x: 210, y: 73 }, 1.25), { x: 210, y: 73 })
    assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 1e-8)
    assert.equal(checkedGraph(graph, routes).nodes.length, nodeLimit)
    const done = await dispatchFixture(kind)
    assert.equal(done.calls, nodeLimit)
  })
test('capacity checks catch cycles, repeated links, malformed regions, bad coordinates and over-limit imports', () => {
  const g = fixture('dense')
  assert.equal(edgeLimit, 4096)
  assert.equal(canLink(g, 'n001', 'n512'), false)
  assert.equal(copyNodes(g, new Set(['n001']), nodeLimit, edgeLimit), undefined)
  assert.throws(
    () => checkedGraph({ ...g, links: [...g.links, { from: 'n001', to: 'n512' }] }, routes),
    rejects('graph')
  )
  assert.throws(
    () => checkedGraph({ ...g, nodes: [...g.nodes, { ...g.nodes[0], id: 'overflow' }] }, routes),
    rejects('graph')
  )
  for (const box of ['x\ny', '\0', 'x'.repeat(49), null, {}])
    assert.throws(
      () =>
        checkedGraph({ ...g, nodes: [{ ...g.nodes[0], box: box as string }, ...g.nodes.slice(1)] }, routes),
      rejects('graph')
    )
  assert.throws(
    () => checkedGraph({ ...g, links: [...g.links.slice(1), g.links[1]] }, routes),
    rejects('graph')
  )
  const chain = fixture('chain')
  chain.links.push({ from: 'n512', to: 'n001' })
  assert.throws(() => ordered(chain, indexGraph(chain)), rejects('graph'))
  chain.nodes[0].x = extent + 1
  assert.throws(() => checkedGraph(chain, routes), rejects('graph'))
})
test('named boxes, batch align and copy preserve the original identities and exclude external edges', () => {
  const g = exampleGraph(1, [syntheticModel(1)], 'project')
  assert.equal(g.nodes.length, 10)
  assert.equal(g.links.length, 12)
  assert.equal(boxes(g).length, 3)
  const plan = commandPlan(g, routes)
  assert.equal(budget(plan, false).total, 10)
  assert.ok(budget(plan, false).total > reviewThreshold)
  assert.equal(budget(plan, true).total, 11)
  assert.equal(budget(commandPlan(fixture('weave'), routes), true).total, 512)
  const rows = boxes(g)[0].nodes,
    selected = new Set(rows.map(n => n.id))
  const original = structuredClone(g)
  const copy = copyNodes(g, selected, nodeLimit, edgeLimit)!
  assert.equal(copy.nodes.length, 3)
  for (const n of copy.nodes)
    assert.ok(g.nodes.every(old => Math.abs(old.x - n.x) >= 224 || Math.abs(old.y - n.y) >= 116))
  assert.equal(copy.links.length, 2)
  assert.ok(copy.nodes.every(n => !selected.has(n.id) && n.box !== rows[0].box))
  assert.ok(copy.links.every(e => !selected.has(e.from) && !selected.has(e.to)))
  assert.deepEqual(original, g)
  const shift = refineMovement(copy.nodes, { x: extent * 2, y: -2 * extent })
  assert.equal(bounds(copy.nodes).top + shift.y, -extent)
  assert.equal(Math.max(...copy.nodes.map(n => n.x)) + shift.x, extent)
  alignNodes(copy.nodes, 'x', false)
  assert.ok(copy.nodes.every(n => n.x === copy.nodes[0].x))
  alignNodes(copy.nodes, 'y', true)
  assert.ok(copy.nodes[2].y - copy.nodes[1].y >= 176)
})
for (const failure of [
  'preflight',
  'revoke',
  'cancel',
  'disconnect',
  'node',
  'overflow',
  'persistence'
] as const)
  test('fail closed in 4,096-edge graph / ' + failure, async () => {
    const sample = await dispatchFixture('dense', failure)
    assert.ok(sample.calls < nodeLimit)
    assert.equal(sample.inFlight, 0)
  })
test('very wide joins disclose the limit, stop early and never silently drop input', async () => {
  const g = fixture('funnel')
  const limits = referencePlan(commandPlan(g, routes))
  assert.equal(limits.widest, 510)
  assert.ok(limits.average > 0 && limits.average < 100)
  assert.equal(limits.hints.size, 510)
  assert.ok(!limits.impossible)
  for (const n of g.nodes) n.label = '"'.repeat(48)
  assert.ok(referencePlan(commandPlan(g, routes)).impossible)
  const stopped = await dispatchFixture('funnel', 'join')
  assert.ok(stopped.calls <= 5)
})
test('execution map freezes the original placement and dependencies even after changing session layouts', () => {
  const g = fixture('weave')
  const expected = structuredClone(g)
  const flow = commandPlan(g, routes)
  g.nodes.reverse()
  g.nodes[0].x += 550
  g.links.splice(1)
  const opened = executionMap(flow)!
  assert.deepEqual(opened.graph.nodes, expected.nodes)
  assert.deepEqual(
    opened.graph.links.map(l => l.from + ':' + l.to).sort(),
    expected.links.map(l => l.from + ':' + l.to).sort()
  )
  assert.equal(opened.graph.links.length, 4096)
  const first = flow.stages[0]
  first.state = 'done'
  first.result = 'test answer'
  flow.stages[1].state = 'active'
  assert.equal(currentStage(flow.stages), flow.stages[1])
  flow.stages[2].state = 'failed'
  assert.equal(currentStage(flow.stages), flow.stages[2])
  const old = structuredClone(flow)
  for (const s of old.stages) delete s.layout
  const oldGeometry = executionMap(old)!
  assert.equal(oldGeometry.graph.nodes.length, 512)
  assert.ok(!JSON.stringify(oldGeometry.graph).includes('test answer'))
  assert.equal(old.stages[0].layout, undefined)
  const broken = structuredClone(flow)
  broken.stages[1].layout!.order = broken.stages[0].layout!.order
  assert.equal(executionMap(broken), undefined)
  old.stages[0].from = [old.stages[0].id!]
  assert.equal(executionMap(old), undefined)
})

test('model colour follows the requested model, never a group name or a substring', () => {
  const labels = {
    'gpt-6-luna': 'OpenAI',
    'gpt-6.1-terra': 'OpenAI',
    'gpt-6.2-sol': 'OpenAI',
    'gpt-6.3-astra': 'OpenAI',
    'claude-haiku-5-5': 'Anthropic',
    'claude-sonnet-5-5': 'Anthropic',
    'claude-fable-5-2': 'Anthropic',
    'claude-mythos-5-2': 'Anthropic',
    'deepseek-flash': 'DeepSeek',
    'kimi-k3': 'Moonshot',
    'gemini-3.7-flash': 'Google',
    'openai/gpt-6-luna': '其他模型',
    'Claude-Haiku-5-5': '其他模型',
    'anthropic:claude-3.7': '其他模型',
    'gpt-6.3-astra-private': '其他模型',
    'claude-made-up': '其他模型',
    'unknown-gpt': '其他模型',
    GPTish: '其他模型',
    '': '其他模型'
  }
  for (const [model, name] of Object.entries(labels)) assert.equal(modelFamily(model).name, name)
  assert.equal(modelFamily('openai/claude-4'), modelFamily('claude-4'))
  assert.equal(graphModelName('gpt-6.3-astra'), 'GPT-6.3 Astra')
  assert.equal(graphModelName('claude-haiku-5-5'), 'Claude Haiku 5.5')
  assert.equal(graphModelName('claude-mythos-5-2'), 'Claude Mythos 5.2')
  assert.equal(graphModelName('openai/claude-4'), 'openai/claude-4')
  const colours = [...graphPalette, ...Object.keys(labels).map(modelFamily)]
  assert.equal(new Set(colours.map(entry => entry.fill)).size, 8)
  const luminance = (value: string) =>
    value
      .slice(1)
      .match(/../g)!
      .map(hex => parseInt(hex, 16) / 255)
      .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((n, c, i) => n + c * [0.2126, 0.7152, 0.0722][i], 0)
  for (const { fill, ink } of colours) {
    const [min, max] = [luminance(fill), luminance(ink)].sort((a, b) => a - b)
    assert.ok((max + 0.05) / (min + 0.05) >= 4.5, `${fill} / ${ink}`)
  }
})
