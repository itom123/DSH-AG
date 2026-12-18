import { test } from 'node:test'
import assert from 'node:assert/strict'
import { automaticPlan, checkedRoutes } from '../src/routing.ts'
import { exampleGraph, commandPlan } from '../src/commands.ts'
import { placeGraph, selectedGraph } from '../src/ui/network.ts'
import { issue } from '../src/shared.ts'
const groups = [
  { groupId: 1, group: '交响' },
  { groupId: 2, group: 'Claude 专属' }
]
const models = ['gpt-6-luna', 'gpt-6.3-astra', 'claude-haiku-5-5', 'kimi-k3', 'deepseek-flash'].map(
  (id, i) => ({
    id,
    images: i !== 2
  })
)
const layout = {
  id: 'mine',
  name: '校验',
  graph: exampleGraph(1, ['gpt-6-luna', 'claude-haiku-5-5'], 'review')
}
layout.graph.nodes[0].wallet = 2

test('opt-in router keeps the foreground model and current group, choosing from supplied rows only', () => {
  for (const id of ['kimi-k2.6', 'unknown']) {
    assert.throws(
      () => automaticPlan('Draft', {}, [], 1, id, [...models, { id, images: true }], false),
      e => issue(e) === 'model'
    )
  }
  const undo = structuredClone(models)
  const review = automaticPlan('写出摘要', {}, [], 1, 'gpt-6-luna', models, false)
  assert.equal(review.kind, 'review')
  assert.deepEqual(
    review.graph.nodes.map(n => n.model),
    ['claude-haiku-5-5', 'gpt-6-luna']
  )
  const compare = automaticPlan('Compare these two examples', {}, [], 1, 'gpt-6.3-astra', models, true)
  assert.equal(compare.kind, 'compare')
  assert.deepEqual(
    compare.graph.nodes.map(n => n.model),
    ['kimi-k3', 'deepseek-flash', 'gpt-6.3-astra']
  )
  assert.deepEqual(
    compare.graph.nodes.map(n => n.wallet),
    [1, 1, 1]
  )
  assert.deepEqual(models, undo)
  assert.throws(
    () => automaticPlan('Draft', {}, [], 1, 'no-such-model', models, false),
    e => issue(e) === 'model'
  )
  assert.throws(
    () => automaticPlan('Draft', {}, [], 1, 'claude-haiku-5-5', models, true),
    e => issue(e) === 'image'
  )
})

test('one authorized model stays usable on an exclusive group without borrowed endpoints', () => {
  const plan = automaticPlan('比较成本', {}, [], 2, 'claude-haiku-5-5', [models[2]], false)
  assert.deepEqual(
    plan.graph.nodes.map(n => [n.wallet, n.model]),
    Array(3).fill([2, 'claude-haiku-5-5'])
  )
  assert.equal(commandPlan(plan.graph, groups).stages.length, 3)
})

test('explicit saved layouts preserve exact per-node choices and are isolated from later edits', () => {
  const routes = checkedRoutes({ review: 'mine', compare: '' }, [layout], groups)
  assert.deepEqual(routes, { review: 'mine' })
  const chosen = automaticPlan('Summarize', routes, [layout], 1, 'gpt-6-luna', models, false)
  assert.equal(chosen.source, '校验')
  assert.deepEqual(chosen.graph, layout.graph)
  chosen.graph.nodes[0].wallet = 1
  assert.equal(layout.graph.nodes[0].wallet, 2)
  assert.equal(automaticPlan('对比', routes, [layout], 1, 'gpt-6-luna', models, false).source, '当前分组')
})

test('invalid presets and lost access block before execution without fallback', () => {
  for (const x of [null, [1], { prompt: 'run a tool' }, { compare: 3 }]) {
    assert.throws(
      () => checkedRoutes(x, [layout], groups),
      e => issue(e) === 'invalid'
    )
  }
  assert.throws(
    () => checkedRoutes({ review: 'mine' }, [layout], [groups[0]]),
    e => issue(e) === 'noGroup'
  )
  assert.throws(
    () => checkedRoutes({ review: 'lost' }, [layout], groups),
    e => issue(e) === 'routeMissing'
  )
  assert.throws(
    () => automaticPlan('Draft', { review: 'lost' }, [], 1, 'gpt-6-luna', models, false),
    e => issue(e) === 'routeMissing'
  )
  const bad = structuredClone(layout)
  bad.graph.links = []
  assert.throws(
    () => checkedRoutes({ review: 'mine' }, [bad], groups),
    e => issue(e) === 'graph'
  )
})
test('reusable selections remap identifiers and group names without hidden outbound dependencies', () => {
  const graph = exampleGraph(1, ['gpt-6-luna', 'claude-haiku-5-5', 'kimi-k3'], 'symphony')
  const [x, y, end] = graph.nodes
  const saved = structuredClone(graph)
  const part = selectedGraph(graph, new Set([x.id, end.id]))
  assert.deepEqual(part.links, [{ from: x.id, to: end.id }])
  const a = placeGraph(graph, part, 6, 10)!
  const b = placeGraph(graph, part, 6, 10)!
  assert.equal(a.nodes.length, 2)
  assert.equal(a.nodes[0].label, x.label)
  assert.notEqual(a.nodes[0].box, x.box)
  assert.notEqual(a.nodes[0].id, b.nodes[0].id)
  assert.ok(a.nodes.every(n => !graph.nodes.some(m => m.id === n.id)))
  assert.deepEqual(a.links, [{ from: a.nodes[0].id, to: a.nodes[1].id }])
  assert.equal(a.nodes[1].x - a.nodes[0].x, end.x - x.x)
  assert.equal(a.nodes[1].y - a.nodes[0].y, end.y - x.y)
  assert.equal(placeGraph(graph, part, 4, 4096), undefined)
  assert.equal(placeGraph(graph, part, 512, 2), undefined)
  part.nodes[0].model = y.model
  assert.deepEqual(graph, saved)
})
