import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CATALOGUE_FIELDS,
  catalogueView,
  checkModelRequest,
  modelChoices,
  parseCatalogue,
  refusalText,
  type ManagedBinding,
  type ModelRefusal,
  type ModelRequest,
  type Parsed,
  type ReferenceIndex,
  type RejectReason
} from '../../../src/main/managed/quota/index.ts'
import { SYNTHETIC_OTHER_EMPLOYEE_ID, binding, context, section, type Json } from './fixture-adapter.ts'

const OBSERVED = Date.UTC(2026, 11, 14)
const r = (reason: RejectReason, at = '$', field = '') => ({ ok: false, reason, at, field })
const ok = <T>(result: Parsed<T>): T => {
  if (!result.ok) assert.fail('rejected: ' + JSON.stringify(result))
  return result.value
}
const cat = (patch: Json = {}): Json => ({ ...section('model_example'), ...patch })
const expectAll = (cases: ReadonlyArray<readonly [unknown, ReturnType<typeof r>]>) => {
  for (const [input, expected] of cases)
    assert.deepEqual(parseCatalogue(input, context()), expected, JSON.stringify(expected))
}

// Shaped like desktop/src/model-index.json: [contextWindow, ...effortLevels], exact IDs.
const reference: ReferenceIndex = {
  'claude-opus-5-5': [1000000, 'low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-6-astra': [400000, 'minimal', 'low', 'medium', 'high', 'xhigh'],
  'deepseek-v4-pro': [1000000, 'high', 'max', 'bogus'],
  'reference-only-model': [128000, 'low', 'high']
}

test('fixture model_example parses for its group, from JSON or raw text', () => {
  assert.deepEqual(Object.keys(section('model_example')).sort(), [...CATALOGUE_FIELDS].sort())
  const b = binding()
  assert.deepEqual(ok(parseCatalogue(section('model_example'), context(b))), {
    binding: b,
    groupId: 31,
    chatModels: ['fixture-chat-alias'],
    imageModels: ['fixture-image-alias'],
    maxReasoningEffort: '',
    observedAt: '2026-12-14T00:00:00Z',
    observedAtMs: OBSERVED
  })
  assert.deepEqual(
    parseCatalogue(JSON.stringify(section('model_example')), context(b)),
    parseCatalogue(section('model_example'), context(b))
  )
  ok(parseCatalogue(cat({ chat_models: [], image_models: [] }), context())) // lists can be empty
})

test('catalogue binding: another group, a superseded session, another employee, no session', () => {
  const b = binding()
  assert.deepEqual(
    parseCatalogue(cat({ group_id: 32 }), context(b)),
    r('binding_mismatch', '$.group_id', 'group_id')
  )
  assert.deepEqual(
    parseCatalogue(section('model_example'), context(b, binding({ epoch: 9 }))),
    r('stale_binding')
  )
  assert.deepEqual(
    parseCatalogue(
      section('model_example'),
      context(b, binding({ employeeId: SYNTHETIC_OTHER_EMPLOYEE_ID }))
    ),
    r('stale_binding')
  )
  assert.deepEqual(parseCatalogue(section('model_example'), context(b, null)), r('stale_binding'))
})

test('exact alias strings are preserved: case-sensitive, unicode, server order, 255-byte bound', () => {
  const aliases = [
    '交响-Chat.Alias_v2',
    'Alpha',
    'alpha',
    'claude-opus-5-5-high',
    'gpt-6-astra',
    'corp/model:v1',
    'model with inner space',
    'x'.repeat(255),
    '模'.repeat(85)
  ]
  const parsed = ok(
    parseCatalogue(cat({ chat_models: aliases, image_models: ['IMG-Alias.v1', 'gpt-image-2'] }), context())
  )
  assert.deepEqual(parsed.chatModels, aliases)
  assert.deepEqual(parsed.imageModels, ['IMG-Alias.v1', 'gpt-image-2'])
})

test('catalogue strictness: shape, ids, ceilings, and C null lists', () => {
  expectAll([
    [cat({ provider: 'openai' }), r('unknown_field')],
    [cat({ owner: 1 }), r('forbidden_field', '$', 'owner')],
    [cat({ api_key: 'k' }), r('forbidden_field', '$', 'api_key')],
    [cat({ group_id: '31' }), r('invalid_type', '$.group_id', 'group_id')],
    [cat({ group_id: 0 }), r('invalid_value', '$.group_id', 'group_id')],
    [cat({ group_id: 31.5 }), r('invalid_value', '$.group_id', 'group_id')],
    [cat({ group_id: 2 ** 53 }), r('invalid_value', '$.group_id', 'group_id')],
    [cat({ source: 'local_index' }), r('invalid_value', '$.source', 'source')],
    [cat({ availability: 'live' }), r('invalid_value', '$.availability', 'availability')],
    [
      cat({ max_reasoning_effort: 'ultra' }),
      r('invalid_value', '$.max_reasoning_effort', 'max_reasoning_effort')
    ],
    [
      cat({ max_reasoning_effort: 'High' }),
      r('invalid_value', '$.max_reasoning_effort', 'max_reasoning_effort')
    ],
    [
      cat({ max_reasoning_effort: 'extra-high' }),
      r('invalid_value', '$.max_reasoning_effort', 'max_reasoning_effort')
    ],
    [
      cat({ max_reasoning_effort: 'off' }),
      r('invalid_value', '$.max_reasoning_effort', 'max_reasoning_effort')
    ],
    [
      cat({ max_reasoning_effort: null }),
      r('invalid_type', '$.max_reasoning_effort', 'max_reasoning_effort')
    ],
    [cat({ observed_at: '2026-12-14' }), r('invalid_value', '$.observed_at', 'observed_at')],
    [cat({ chat_models: null }), r('invalid_type', '$.chat_models', 'chat_models')],
    [cat({ image_models: null }), r('invalid_type', '$.image_models', 'image_models')],
    [cat({ chat_models: 'a' }), r('invalid_type', '$.chat_models', 'chat_models')],
    [cat({ chat_models: [1] }), r('invalid_type', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: [''] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: [' padded'] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['padded '] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['tab\there'] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['zero\u200bwidth'] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['rtl\u202eoverride'] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['line\nseparator'] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['gpt-*'] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['x'.repeat(256)] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['模'.repeat(86)] }), r('invalid_value', '$.chat_models[0]', 'chat_models')],
    [cat({ chat_models: ['a', 'b', 'a'] }), r('inconsistent', '$.chat_models[2]', 'chat_models')],
    [cat({ image_models: ['image alias'] }), r('invalid_value', '$.image_models[0]', 'image_models')],
    [
      cat({ chat_models: Array.from({ length: 4097 }, (_, i) => 'm' + i) }),
      r('invalid_value', '$.chat_models', 'chat_models')
    ]
  ])
  const lone = JSON.stringify(cat({ chat_models: ['x'] })).replace('"x"', '"\\ud800"')
  assert.deepEqual(parseCatalogue(lone, context()), r('invalid_value', '$.chat_models[0]', 'chat_models'))
  const dup = JSON.stringify(section('model_example')).replace('"group_id":31', '"group_id":31,"group_id":31')
  assert.deepEqual(parseCatalogue(dup, context()), r('json_duplicate_key'))
})

test('choices: exactly the listed IDs; reference only by exact ID; no prefix/case inference', () => {
  const listed = [
    'claude-opus-5-5',
    'claude-opus-5-5-high',
    'Claude-Opus-5-5',
    'gpt-6-astra',
    'fixture-chat-alias',
    'deepseek-v4-pro'
  ]
  const parsed = ok(parseCatalogue(cat({ chat_models: listed }), context()))
  const choices = modelChoices(parsed, { reference })
  assert.deepEqual(choices.chat, [
    {
      id: 'claude-opus-5-5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      effortSource: 'reference',
      limitedByGroupCeiling: false
    },
    { id: 'claude-opus-5-5-high', efforts: [], effortSource: 'none', limitedByGroupCeiling: false },
    { id: 'Claude-Opus-5-5', efforts: [], effortSource: 'none', limitedByGroupCeiling: false },
    {
      id: 'gpt-6-astra',
      efforts: ['minimal', 'low', 'medium', 'high', 'xhigh'],
      effortSource: 'reference',
      limitedByGroupCeiling: false
    },
    { id: 'fixture-chat-alias', efforts: [], effortSource: 'none', limitedByGroupCeiling: false },
    {
      id: 'deepseek-v4-pro',
      efforts: ['high', 'max'],
      effortSource: 'reference',
      limitedByGroupCeiling: false
    }
  ])
  assert.ok(!choices.chat.some(c => c.id === 'reference-only-model')) // the local index never adds a model
  assert.ok(modelChoices(parsed).chat.every(c => c.efforts.length === 0 && c.effortSource === 'none'))
  const odd = ok(parseCatalogue(cat({ chat_models: ['constructor', 'toString', '__proto__'] }), context()))
  assert.ok(modelChoices(odd, { reference }).chat.every(c => c.effortSource === 'none'))
})

test('choices: authenticated metadata first, then reference; the group ceiling is applied and reported', () => {
  const parsed = ok(
    parseCatalogue(
      cat({
        chat_models: ['claude-opus-5-5', 'gpt-6-astra', 'fixture-chat-alias'],
        max_reasoning_effort: 'high'
      }),
      context()
    )
  )
  const metadata = {
    'gpt-6-astra': { efforts: [] },
    'fixture-chat-alias': { efforts: ['low', 'off', 'max', 'bogus'], defaultEffort: 'off' },
    'unlisted-model': { efforts: ['low'] }
  }
  const choices = modelChoices(parsed, { metadata, reference })
  assert.equal(choices.ceiling, 'high')
  assert.deepEqual(choices.chat, [
    {
      id: 'claude-opus-5-5',
      efforts: ['low', 'medium', 'high'],
      effortSource: 'reference',
      limitedByGroupCeiling: true
    },
    { id: 'gpt-6-astra', efforts: [], effortSource: 'authenticated', limitedByGroupCeiling: false },
    {
      id: 'fixture-chat-alias',
      efforts: ['off', 'low'],
      effortSource: 'authenticated',
      limitedByGroupCeiling: true
    }
  ])
  const noDefault = modelChoices(parsed, { metadata: { 'fixture-chat-alias': { efforts: ['off', 'low'] } } })
  assert.deepEqual(noDefault.chat[2]?.efforts, ['low']) // 'off' only with an authenticated off default
  const minimal = ok(
    parseCatalogue(cat({ chat_models: ['fixture-chat-alias'], max_reasoning_effort: 'minimal' }), context())
  )
  assert.deepEqual(modelChoices(minimal, { metadata }).chat[0]?.efforts, ['off'])
})

test('checkModelRequest: exact IDs, no substitution, ceiling refused not lowered, images separate, bound', () => {
  const b = binding()
  const parsed = ok(
    parseCatalogue(
      cat({
        chat_models: ['claude-opus-5-5', 'fixture-chat-alias'],
        image_models: ['fixture-image-alias'],
        max_reasoning_effort: 'high'
      }),
      context(b)
    )
  )
  const choices = modelChoices(parsed, { reference })
  const check = (request: ModelRequest, imagesPermitted = true, current: ManagedBinding | null = b) =>
    checkModelRequest(choices, request, { imagesPermitted, current })
  const refused = (reason: ModelRefusal, code = 'MANAGED_MODEL_UNAVAILABLE') => ({ ok: false, code, reason })
  assert.deepEqual(check({ kind: 'chat', model: 'claude-opus-5-5' }), { ok: true })
  assert.deepEqual(check({ kind: 'chat', model: 'claude-opus-5-5', effort: 'high' }), { ok: true })
  assert.deepEqual(
    check({ kind: 'chat', model: 'claude-opus-5-5', effort: 'max' }),
    refused('effort_above_group_ceiling')
  )
  assert.deepEqual(
    check({ kind: 'chat', model: 'claude-opus-5-5', effort: 'minimal' }),
    refused('effort_not_offered')
  )
  assert.deepEqual(
    check({ kind: 'chat', model: 'fixture-chat-alias', effort: 'low' }),
    refused('effort_not_offered')
  )
  assert.deepEqual(check({ kind: 'chat', model: 'Claude-Opus-5-5' }), refused('not_in_group_catalogue'))
  assert.deepEqual(check({ kind: 'chat', model: 'reference-only-model' }), refused('not_in_group_catalogue'))
  assert.deepEqual(check({ kind: 'chat', model: 'fixture-image-alias' }), refused('not_in_group_catalogue'))
  assert.deepEqual(check({ kind: 'image', model: 'fixture-chat-alias' }), refused('not_in_group_catalogue'))
  assert.deepEqual(check({ kind: 'image', model: 'fixture-image-alias' }), { ok: true })
  assert.deepEqual(
    check({ kind: 'image', model: 'fixture-image-alias' }, false),
    refused('images_not_permitted', 'MANAGED_OWNER_DENIED')
  )
  assert.deepEqual(
    check({ kind: 'chat', model: 'claude-opus-5-5' }, true, binding({ epoch: 2 })),
    refused('not_in_group_catalogue')
  )
  assert.deepEqual(
    check({ kind: 'chat', model: 'claude-opus-5-5' }, true, null),
    refused('not_in_group_catalogue')
  )
  assert.deepEqual(
    check({ kind: 'chat', model: 'claude-opus-5-5', effort: 'ultra' as never }),
    refused('effort_not_offered')
  )
  assert.equal(
    refusalText('effort_above_group_ceiling', 'en'),
    "This reasoning level is above your group's maximum. Choose a lower level."
  )
  assert.equal(refusalText('not_in_group_catalogue', 'zh'), '此模型不在你的分组列表中，请选择其他模型。')
})

test('catalogueView: exact labels, effort names, notes, image gating, binding (EN/ZH)', () => {
  const b = binding()
  const parsed = ok(
    parseCatalogue(
      cat({ chat_models: ['claude-opus-5-5', 'fixture-chat-alias'], max_reasoning_effort: 'high' }),
      context(b)
    )
  )
  const choices = modelChoices(parsed, { reference })
  assert.deepEqual(catalogueView(choices, { locale: 'en', imagesPermitted: true, current: b }), {
    state: 'ready',
    note: 'Models configured for your group. Availability is not live-verified.',
    chat: [
      {
        id: 'claude-opus-5-5',
        label: 'claude-opus-5-5',
        efforts: [
          { level: 'low', label: 'Low' },
          { level: 'medium', label: 'Medium' },
          { level: 'high', label: 'High' }
        ],
        note: "Reasoning levels from AG_> reference data. Limited by your group's maximum reasoning level (High)."
      },
      { id: 'fixture-chat-alias', label: 'fixture-chat-alias', efforts: [], note: '' }
    ],
    chatEmpty: '',
    images: { enabled: true, models: [{ id: 'fixture-image-alias', label: 'fixture-image-alias' }], note: '' }
  })
  const zh = catalogueView(choices, { locale: 'zh', imagesPermitted: false, current: b })
  assert.ok(zh.state === 'ready')
  assert.equal(zh.note, '为你的分组配置的模型。可用性未经实时验证。')
  assert.deepEqual(
    zh.chat[0]?.efforts.map(e => e.label),
    ['低', '中', '高']
  )
  assert.equal(zh.chat[0]?.note, '推理强度来自 AG_> 参考数据。受你的分组最高推理强度（高）限制。')
  assert.deepEqual(zh.images, { enabled: false, models: [], note: '未为你开通图片生成。' })

  const empty = modelChoices(ok(parseCatalogue(cat({ chat_models: [], image_models: [] }), context(b))))
  const emptyView = catalogueView(empty, { locale: 'en', imagesPermitted: true, current: b })
  assert.ok(emptyView.state === 'ready')
  assert.equal(emptyView.chatEmpty, 'No chat models are configured for your group.')
  assert.deepEqual(emptyView.images, {
    enabled: false,
    models: [],
    note: 'No image models are configured for your group.'
  })

  const unavailable = {
    state: 'unavailable',
    note: 'Your model list is unavailable right now. Try again later.'
  }
  assert.deepEqual(
    catalogueView(choices, { locale: 'en', imagesPermitted: true, current: binding({ epoch: 2 }) }),
    unavailable
  )
  assert.deepEqual(catalogueView(null, { locale: 'en', imagesPermitted: true, current: b }), unavailable)
  assert.deepEqual(catalogueView(choices, { locale: 'zh', imagesPermitted: true, current: null }), {
    state: 'unavailable',
    note: '暂时无法获取模型列表，请稍后再试。'
  })
})
