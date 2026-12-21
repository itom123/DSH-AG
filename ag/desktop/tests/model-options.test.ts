import test from 'node:test'
import assert from 'node:assert/strict'
import { modelOptions } from '../src/model-options.ts'
import { modelPolicy } from '../src/model-policy.ts'
import { models } from '../src/main/catalog.ts'
import index from '../src/model-index.json' with { type: 'json' }
import vision from '../src/vision-index.json' with { type: 'json' }

const ids = [
  'gpt-6.3-astra',
  'claude-haiku-5-5',
  'claude-opus-5-5',
  'deepseek-flash',
  'deepseek-v4-pro',
  'kimi-k2.6'
]
const list = (rows: readonly { id: string }[]) => rows.map(m => m.id)
const rows = models({ data: ids.map(id => ({ id })) })

test('desktop choices require exact scoped routes and distinct task evidence', () => {
  const other = [
    'deepseek-20240101',
    'deepseek-lab',
    'deepseek-v4-pro:latest',
    'owner/deepseek-flash',
    'deepseek-r1-distill',
    'deepseek-*',
    'DeepSeek-Flash',
    'unknown',
    'constructor',
    'gpt-image-2'
  ]
  const group = [...other.map(id => ({ id })), ...rows]
  assert.deepEqual(list(modelOptions(group, 'chat').options), ids)
  for (const purpose of ['tools', 'graph'] as const)
    assert.deepEqual(list(modelOptions(group, purpose).options), ids.slice(0, -1))
  assert.deepEqual(
    list(modelOptions(rows, 'vision').options),
    ids.filter(id => id !== 'deepseek-v4-pro')
  )
  assert.deepEqual(modelOptions([{ id: ids[0], images: false }], 'vision').options, [])
  assert.deepEqual(modelOptions([{ id: ids[4], images: true }], 'vision').options, [])
  assert.deepEqual(list(modelOptions(['art', 'gpt-image-2', 'gpt-image-2', ids[0]], 'generation').options), [
    'gpt-image-2'
  ])
  assert.deepEqual(modelOptions(rows, 'generation').options, [])
  assert.deepEqual(modelOptions([], 'chat').options, [])
  assert.deepEqual(modelOptions(other, 'tools').options, [])
  assert.equal(modelOptions(rows, 'chat').retained, undefined)
  const denied = models({
    data: [
      { id: ids[0], supports_streaming: false },
      { id: ids[1], supports_tools: false }
    ]
  })
  assert.deepEqual(modelOptions(denied, 'chat').options, [])
})

test('the scoped labels disambiguate distinct routes and never merge prices or restore an authority', () => {
  const a = { ...rows[1], label: 'Team', priceText: 'One', vendor: 'Local', vendorId: 'local' }
  const b = { ...a, id: ids[2], priceText: 'Two' }
  const group = [a, b, { ...a }]
  const before = structuredClone(group)
  const { options, retained } = modelOptions(group, 'chat', b.id)
  assert.equal(retained, undefined)
  assert.deepEqual(
    options.map(m => [m.vendor, m.name, m.detail, m.id, m.priceText]),
    [
      ['Local', 'Team', 'Claude Haiku 5.5', a.id, 'One'],
      ['Local', 'Team', 'Claude Opus 5.5', b.id, 'Two']
    ]
  )
  assert.deepEqual(group, before)
  assert.deepEqual(modelOptions([a, { ...a, priceText: 'Changed' }], 'chat', a.id).options, [])
  assert.equal(modelOptions([a], 'chat').options[0].detail, undefined)
  assert.equal(modelOptions([{ ...a, label: a.id }], 'chat').options[0].name, 'Claude Haiku 5.5')
  const history = { id: 'old', label: 'Earlier model', priceText: 'stale' }
  const previous = modelOptions([history, a], 'chat', history.id, 'zh')
  assert.match(previous.retained!.reason, /保留/)
  assert.equal(previous.retained?.name, history.label)
  assert.equal('priceText' in previous.retained!, false)
  assert.deepEqual(list(previous.options), [a.id])
  assert.match(modelOptions(undefined, 'chat', a.id).retained!.reason, /cannot currently confirm/)
  assert.equal(modelOptions([], 'chat', a.id).retained?.id, a.id)
  assert.match(modelOptions(rows, 'tools', ids[5]).retained!.reason, /task/)
})

test('the serialised native picker uses the same bounded exact matrix as profile and employee entry', () => {
  const picker = Function('return (' + modelOptions.toString() + ')')() as typeof modelOptions
  const pool = Object.keys(index).map(id => ({ id, images: vision.includes(id) }))
  const options = modelOptions(pool, 'chat').options
  assert.equal(options.length, 10)
  assert.deepEqual(
    list(
      modelOptions(
        pool.map(m => m.id),
        'chat'
      ).options
    ),
    list(options)
  )
  assert.ok(options.every(m => !modelPolicy(m.id).hidden && m.name !== m.id))
  for (const task of ['chat', 'tools', 'graph', 'vision', 'generation'] as const)
    for (const locale of ['en', 'zh'] as const)
      assert.deepEqual(picker(pool, task, 'old', locale), modelOptions(pool, task, 'old', locale))
})
