import test from 'node:test'
import assert from 'node:assert/strict'
import { chatOnlyModel, modelOptions } from '../src/model-options.ts'
import { modelPolicy } from '../src/model-policy.ts'
import { models } from '../src/main/catalog.ts'
import { observe, remember, visibleMemory } from '../src/main/model-memory.ts'
import index from '../src/model-index.json' with { type: 'json' }
import vision from '../src/vision-index.json' with { type: 'json' }

const ids = ['gpt-6.3-astra', 'claude-haiku-5-5', 'claude-opus-5-5', 'deepseek-flash',
  'deepseek-v4-pro', 'kimi-k2.6']
const list = (rows: readonly { id: string }[]) => rows.map(m => m.id)
const rows = models({ data: ids.map(id => ({ id })) })

test('desktop choices require exact scoped routes and distinct task evidence', () => {
  const other = ['deepseek-20240101', 'deepseek-lab', 'deepseek-v4-pro:latest', 'owner/deepseek-flash',
    'deepseek-r1-distill', 'deepseek-*', 'DeepSeek-Flash', 'unknown', 'constructor', 'gpt-image-2']
  const group = [...other.map(id => ({ id })), ...rows]
  assert.deepEqual(list(modelOptions(group, 'chat').options), ids)
  for (const purpose of ['tools', 'graph'] as const)
    assert.deepEqual(list(modelOptions(group, purpose).options), ids.slice(0, -1))
  assert.deepEqual(list(modelOptions(rows, 'vision').options), ids.filter(id => id !== 'deepseek-v4-pro'))
  assert.deepEqual(modelOptions([{ id: ids[0], images: false }], 'vision').options, [])
  assert.deepEqual(modelOptions([{ id: ids[4], images: true }], 'vision').options, [])
  assert.deepEqual(list(modelOptions(['art', 'gpt-image-2', 'gpt-image-2', ids[0]], 'generation').options),
    ['gpt-image-2'])
  assert.deepEqual(modelOptions(rows, 'generation').options, [])
  assert.deepEqual(modelOptions([], 'chat').options, [])
  assert.deepEqual(modelOptions(other, 'tools').options, [])
  assert.equal(modelOptions(rows, 'chat').retained, undefined)
  const denied = models({ data: [{ id: ids[0], supports_streaming: false }, { id: ids[1], supports_tools: false }] })
  assert.deepEqual(modelOptions(denied, 'chat').options, [])
})

test('the scoped labels disambiguate distinct routes and never merge prices or restore an authority', () => {
  const a = { ...rows[1], label: 'Team', priceText: 'One', vendor: 'Local', vendorId: 'local' }
  const b = { ...a, id: ids[2], priceText: 'Two' }
  const group = [a, b, { ...a }]
  const before = structuredClone(group)
  const { options, retained } = modelOptions(group, 'chat', b.id)
  assert.equal(retained, undefined)
  assert.deepEqual(options.map(m => [m.vendor, m.name, m.detail, m.id, m.priceText]), [
    ['Local', 'Claude Haiku 5.5', undefined, a.id, 'One'],
    ['Local', 'Claude Opus 5.5', undefined, b.id, 'Two']
  ])
  assert.ok(options.every(m => m.label === 'Team' && m.vendorId === 'local' && m.brandName === 'Anthropic'))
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
  assert.match(modelOptions(rows, 'tools', ids[5]).retained!.reason, /Chat only.*Tool calls/)
})

const additions = [
  ['gpt-6.1-sol', 'OpenAI', 'GPT-6.1 Sol'],
  ['gpt-6.1-terra', 'OpenAI', 'GPT-6.1 Terra'],
  ['gpt-6.2-astra', 'OpenAI', 'GPT-6.2 Astra'],
  ['gpt-6.2-sol', 'OpenAI', 'GPT-6.2 Sol'],
  ['claude-fable-5-2', 'Anthropic', 'Claude Fable 5.2']
] as const

test('new public IDs require a real catalogue row and never infer a streaming tool route', () => {
  for (const [id, brand, name] of additions) {
    assert.ok(Object.hasOwn(index, id))
    const input = { id, vendor: 'DeepSeek', vendorId: 'deepseek', label: 'Claude Sonnet 5.5',
      priceText: 'Request 0 USD', images: false, supports_tools: true }
    const current = modelOptions([input], 'chat', id)
    const [row] = current.options
    assert.equal(row.name, name)
    assert.equal(row.brandName, brand)
    assert.equal(row.brandKey, brand.toLowerCase())
    assert.equal(row.chatOnly, true)
    for (const field of Object.keys(input) as (keyof typeof input)[]) assert.equal(row[field], input[field])
    assert.equal(chatOnlyModel(id), true)
    assert.deepEqual(modelOptions([], 'chat', id).options, [])
    assert.deepEqual(modelOptions([input], 'vision').options, [])
    assert.deepEqual(list(modelOptions([{ ...input, images: true }], 'vision').options), [id])
    for (const purpose of ['tools', 'graph', 'generation'] as const) {
      const shown = modelOptions([input], purpose, id, 'zh')
      assert.deepEqual(shown.options, [])
      assert.deepEqual(list(shown.chatOnly), purpose === 'tools' ? [id] : [])
      assert.equal(shown.retained?.name, name)
      assert.ok(!('priceText' in shown.retained!))
      if (purpose !== 'generation') assert.match(shown.retained!.reason, /仅对话.*工具/)
    }
    for (const denial of [{ supports_tools: false }, { supports_streaming: false },
      { input_modalities: ['audio'] }, { supported_endpoints: ['/v1/images/generations'] }]) {
      const denied = models({ data: [{ id, ...denial }] })
      assert.deepEqual(modelOptions(denied, 'chat').options, [])
      assert.deepEqual(modelOptions(denied, 'tools').chatOnly, [])
    }
    assert.deepEqual(modelOptions([input, { ...input, priceText: 'Different' }], 'tools').chatOnly, [])
  }
  for (const id of ['gpt-6.3-astra', 'claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']) {
    assert.equal(chatOnlyModel(id), false)
    for (const purpose of ['tools', 'graph'] as const)
      assert.deepEqual(list(modelOptions([id], purpose).options), [id])
  }
})

test('historical Mythos and misleading aliases cannot create, rename or replace Fable', () => {
  const mythos = 'claude-mythos-5-2'
  const fable = 'claude-fable-5-2'
  assert.ok(modelPolicy(mythos).hidden)
  for (const id of [mythos, 'claude-mythos-preview', 'anthropic/' + fable, 'CLAUDE-FABLE-5-2',
    'gpt-6.1-sol-xhigh', 'gpt-6.2-sol-preview', 'gpt-6.3-astra-copy', 'private']) {
    const alias = { id, label: 'Claude Fable 5.2', vendorId: 'openai', vendor: 'OpenAI' }
    const only = modelOptions([alias], 'chat', id)
    assert.deepEqual(only.options, [])
    assert.equal(only.retained?.brandKey, id === mythos ? 'anthropic' : 'other')
    if (id === mythos) assert.equal(only.retained?.name, 'Claude Mythos 5.2')
    const both = modelOptions([alias, { id: fable, label: 'Claude Mythos 5.2' }], 'chat', id)
    assert.deepEqual(list(both.options), [fable])
    assert.equal(both.options[0].name, 'Claude Fable 5.2')
    assert.equal(both.retained?.id, id)
  }
})

test('a display brand does not replace the saved route category or import a favourite', () => {
  const original = { ...rows[1], vendorId: 'deepseek', vendor: 'DeepSeek', label: 'Other' }
  const fable = { ...original, id: 'claude-fable-5-2' }
  const known = [original, fable]
  const grant = observe(undefined, known, [])
  const view = modelOptions(known, 'chat')
  const [haiku] = view.options
  assert.equal(haiku.brandKey, 'anthropic')
  assert.throws(() => remember(grant, known, { model: haiku.id, category: haiku.brandKey }))
  const selected = remember(grant, known, { model: haiku.id, category: haiku.vendorId })
  const starred = remember(selected, known, { model: fable.id, favourite: true })
  assert.equal(starred.category, 'deepseek')
  assert.equal(starred.selected, original.id)
  assert.deepEqual(visibleMemory(starred).favourites, [fable.id])
  assert.deepEqual(visibleMemory(observe(starred, [original], [])).favourites, [])
  assert.throws(() => remember(starred, [original], { model: fable.id, favourite: true }))
  assert.deepEqual(modelOptions(visibleMemory(starred).models, 'chat').options.map(m => m.name),
    ['Claude Haiku 5.5', 'Claude Fable 5.2'])
})

test('the serialised native picker uses the same bounded exact matrix as profile and employee entry', () => {
  const picker = Function('return (' + modelOptions.toString() + ')')() as typeof modelOptions
  const pool = Object.keys(index).map(id => ({ id, images: vision.includes(id) }))
  const options = modelOptions(pool, 'chat').options
  assert.equal(options.length, 15)
  assert.equal(modelOptions(pool, 'tools').options.length, 9)
  assert.equal(modelOptions(pool, 'graph').options.length, 9)
  assert.equal(new Set(options.map(m => m.name)).size, options.length)
  assert.deepEqual(list(modelOptions(pool.map(m => m.id), 'chat').options), list(options))
  assert.ok(options.every(m => !modelPolicy(m.id).hidden && m.name !== m.id))
  for (const task of ['chat', 'tools', 'graph', 'vision', 'generation'] as const)
    for (const locale of ['en', 'zh'] as const)
      assert.deepEqual(picker(pool, task, 'old', locale), modelOptions(pool, task, 'old', locale))
})
