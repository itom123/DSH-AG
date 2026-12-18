// Group model catalogue (GET …/device/models): strict parser, choice builder,
// request check and employee-safe view.
//
// The authenticated group catalogue is the only source of selectable models.
// Model IDs are exact, case-preserving strings (arbitrary authorized aliases
// included); no provider is inferred from a prefix, no model is added from a
// local index, and a requested model/effort is never silently reduced or
// replaced. The group's max_reasoning_effort is the authenticated ceiling.

import {
  decodeBody,
  exactKeys,
  findForbidden,
  isGroupId,
  isRecord,
  parseTimestamp,
  reject,
  sameBinding,
  staleGuard,
  type BindingContext,
  type Locale,
  type ManagedBinding,
  type Parsed
} from './contract.ts'

export const CATALOGUE_FIELDS = [
  'group_id',
  'source',
  'chat_models',
  'image_models',
  'max_reasoning_effort',
  'observed_at',
  'availability'
] as const
export const CATALOGUE_MAX_CHARS = 1024 * 1024
export const CATALOGUE_MAX_MODELS = 4096
/** Same bound as C's managed image request check (len(model) > 255 bytes is refused). */
export const MODEL_ID_MAX_BYTES = 255

/** Desktop effort vocabulary in rank order. 'off' sits below every server ceiling. */
export const EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]
/** C's canonical group ceilings (NormalizeMaxReasoningEffort); '' = no extra group ceiling. */
export type EffortCeiling = '' | Exclude<EffortLevel, 'off'>
const CEILINGS: readonly string[] = ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const KNOWN = new Set<string>(CATALOGUE_FIELDS)

export type ManagedCatalogue = Readonly<{
  /** The session this catalogue was requested for (image_models also depend on the employee). */
  binding: ManagedBinding
  groupId: number
  chatModels: readonly string[]
  imageModels: readonly string[]
  maxReasoningEffort: EffortCeiling
  observedAt: string
  observedAtMs: number
}>

const OUTER_SPACE = /^\s|\s$/u
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

function utf8Bytes(text: string): number {
  let bytes = 0
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0
    bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
  }
  return bytes
}

/**
 * Exact alias strings are kept as sent. Refused only when unusable or visually
 * ambiguous: empty, over 255 UTF-8 bytes, outer whitespace (C trims before
 * listing), a wildcard (C never lists patterns), control/format/separator
 * characters or lone surrogates. Image IDs also refuse inner spaces, as C's
 * image request check does.
 */
export function validModelId(id: unknown, kind: 'chat' | 'image'): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    !LONE_SURROGATE.test(id) &&
    utf8Bytes(id) <= MODEL_ID_MAX_BYTES &&
    !OUTER_SPACE.test(id) &&
    !id.includes('*') &&
    !CONTROL_OR_FORMAT.test(id) &&
    (kind === 'chat' || !id.includes(' '))
  )
}

function parseModelList(value: unknown, field: 'chat_models' | 'image_models'): Parsed<readonly string[]> {
  // C serialises a nil Go slice as null; the frozen wire says string[] (see NOTE.md).
  if (!Array.isArray(value)) return reject('invalid_type', `$.${field}`, field)
  if (value.length > CATALOGUE_MAX_MODELS) return reject('invalid_value', `$.${field}`, field)
  const seen = new Set<string>()
  for (let i = 0; i < value.length; i++) {
    const id: unknown = value[i]
    const at = `$.${field}[${i}]`
    if (typeof id !== 'string') return reject('invalid_type', at, field)
    if (!validModelId(id, field === 'chat_models' ? 'chat' : 'image'))
      return reject('invalid_value', at, field)
    if (seen.has(id)) return reject('inconsistent', at, field)
    seen.add(id)
  }
  return { ok: true, value: [...seen] }
}

const isCeiling = (v: string): v is EffortCeiling => CEILINGS.includes(v)

export function parseCatalogue(input: unknown, context: BindingContext): Parsed<ManagedCatalogue> {
  const stale = staleGuard(context)
  if (stale) return stale
  const decoded = decodeBody(input, CATALOGUE_MAX_CHARS)
  if (!decoded.ok) return decoded
  const body = decoded.value
  if (!isRecord(body)) return reject('not_object')
  const forbidden = findForbidden(body, KNOWN)
  if (forbidden) return forbidden
  const shape = exactKeys(body, CATALOGUE_FIELDS, '$')
  if (shape) return shape

  const groupId = body.group_id
  if (typeof groupId !== 'number') return reject('invalid_type', '$.group_id', 'group_id')
  if (!isGroupId(groupId)) return reject('invalid_value', '$.group_id', 'group_id')
  if (groupId !== context.requestedFor.groupId) return reject('binding_mismatch', '$.group_id', 'group_id')
  if (body.source !== 'authenticated_group_catalogue')
    return reject(typeof body.source === 'string' ? 'invalid_value' : 'invalid_type', '$.source', 'source')
  if (body.availability !== 'configured_not_live_verified')
    return reject(
      typeof body.availability === 'string' ? 'invalid_value' : 'invalid_type',
      '$.availability',
      'availability'
    )
  const ceiling = body.max_reasoning_effort
  if (typeof ceiling !== 'string')
    return reject('invalid_type', '$.max_reasoning_effort', 'max_reasoning_effort')
  if (!isCeiling(ceiling)) return reject('invalid_value', '$.max_reasoning_effort', 'max_reasoning_effort')
  const observedAt = body.observed_at
  if (typeof observedAt !== 'string') return reject('invalid_type', '$.observed_at', 'observed_at')
  const observedAtMs = parseTimestamp(observedAt)
  if (observedAtMs === undefined) return reject('invalid_value', '$.observed_at', 'observed_at')
  const chat = parseModelList(body.chat_models, 'chat_models')
  if (!chat.ok) return chat
  const images = parseModelList(body.image_models, 'image_models')
  if (!images.ok) return images
  return {
    ok: true,
    value: {
      binding: context.requestedFor,
      groupId,
      chatModels: chat.value,
      imageModels: images.value,
      maxReasoningEffort: ceiling,
      observedAt,
      observedAtMs
    }
  }
}

// ---------------------------------------------------------------------------
// Choices: per-model reasoning options for exactly the listed IDs.

/** Shape of desktop/src/model-index.json: [contextWindow, ...effortLevels], keyed by exact ID. */
export type ReferenceIndex = Readonly<Record<string, readonly unknown[]>>
/** Authenticated per-model metadata (e.g. declared by the managed /v1/models rows), keyed by exact ID. */
export type AuthenticatedModelMetadata = Readonly<
  Record<
    string,
    Readonly<{ efforts?: readonly unknown[]; defaultEffort?: unknown; maxOutputTokens?: unknown }>
  >
>
export type ChoiceSources = Readonly<{ metadata?: AuthenticatedModelMetadata; reference?: ReferenceIndex }>
export type EffortSource = 'authenticated' | 'reference' | 'none'
export type ChatChoice = Readonly<{
  id: string
  maxOutput?: number
  efforts: readonly EffortLevel[]
  effortSource: EffortSource
  limitedByGroupCeiling: boolean
}>
export type ModelChoices = Readonly<{
  binding: ManagedBinding
  ceiling: EffortCeiling
  chat: readonly ChatChoice[]
  images: readonly string[]
}>

export const isEffortLevel = (v: unknown): v is EffortLevel =>
  typeof v === 'string' && (EFFORT_LEVELS as readonly string[]).includes(v)

export const withinCeiling = (level: EffortLevel, ceiling: EffortCeiling): boolean =>
  ceiling === '' || EFFORT_LEVELS.indexOf(level) <= EFFORT_LEVELS.indexOf(ceiling)

// Canonical order, de-duplicated, unknown values dropped. As in the desktop's
// capabilities(), 'off' is offered only when authenticated metadata says it is the default.
const levels = (list: readonly unknown[], allowOff: boolean): EffortLevel[] =>
  EFFORT_LEVELS.filter(level => list.includes(level) && (level !== 'off' || allowOff))

export function modelChoices(catalogue: ManagedCatalogue, sources: ChoiceSources = {}): ModelChoices {
  const { metadata, reference } = sources
  const chat = catalogue.chatModels.map((id): ChatChoice => {
    // Exact-ID lookups only: no prefix, case or family matching.
    const meta = metadata && Object.hasOwn(metadata, id) ? metadata[id] : undefined
    const ref = reference && Object.hasOwn(reference, id) ? reference[id] : undefined
    let offered: EffortLevel[] = []
    let effortSource: EffortSource = 'none'
    if (meta && Array.isArray(meta.efforts)) {
      offered = levels(meta.efforts, meta.defaultEffort === 'off')
      effortSource = 'authenticated'
    } else if (Array.isArray(ref)) {
      offered = levels(ref.slice(1), false)
      if (offered.length) effortSource = 'reference'
    }
    const efforts = offered.filter(level => withinCeiling(level, catalogue.maxReasoningEffort))
    // Match the extended catalogue's capabilities() range. The reference
    // index can supply efforts, never an authenticated output ceiling.
    const limit = meta && Object.hasOwn(meta, 'maxOutputTokens') ? meta.maxOutputTokens : undefined
    return {
      id,
      efforts,
      effortSource,
      limitedByGroupCeiling: efforts.length < offered.length,
      ...(typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0 && limit <= 100_000_000
        ? { maxOutput: limit }
        : {})
    }
  })
  return {
    binding: catalogue.binding,
    ceiling: catalogue.maxReasoningEffort,
    chat,
    images: [...catalogue.imageModels]
  }
}

export type ModelRequest =
  Readonly<{ kind: 'chat'; model: string; effort?: EffortLevel }> | Readonly<{ kind: 'image'; model: string }>
export type ModelRefusal =
  'not_in_group_catalogue' | 'effort_above_group_ceiling' | 'effort_not_offered' | 'images_not_permitted'
export type ModelDecision =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false
      code: 'MANAGED_MODEL_UNAVAILABLE' | 'MANAGED_OWNER_DENIED'
      reason: ModelRefusal
    }>

/**
 * Check a request before it is sent. Never substitutes a model or lowers an
 * effort: C's default over-limit policy would silently downgrade, so a request
 * above the group ceiling is refused here instead. `imagesPermitted` is the
 * employee's explicit permission from policy/heartbeat.
 */
export function checkModelRequest(
  choices: ModelChoices,
  request: ModelRequest,
  options: Readonly<{ imagesPermitted: boolean; current: ManagedBinding | null | undefined }>
): ModelDecision {
  const refuse = (reason: ModelRefusal): ModelDecision => ({
    ok: false,
    code: reason === 'images_not_permitted' ? 'MANAGED_OWNER_DENIED' : 'MANAGED_MODEL_UNAVAILABLE',
    reason
  })
  // Choices built for another session (employee, group, device or epoch) never authorise a request.
  if (!sameBinding(choices.binding, options.current)) return refuse('not_in_group_catalogue')
  if (request.kind === 'image') {
    if (!options.imagesPermitted) return refuse('images_not_permitted')
    return choices.images.includes(request.model) ? { ok: true } : refuse('not_in_group_catalogue')
  }
  const choice = choices.chat.find(c => c.id === request.model)
  if (!choice) return refuse('not_in_group_catalogue')
  if (request.effort === undefined) return { ok: true }
  if (!isEffortLevel(request.effort)) return refuse('effort_not_offered')
  if (!withinCeiling(request.effort, choices.ceiling)) return refuse('effort_above_group_ceiling')
  return choice.efforts.includes(request.effort) ? { ok: true } : refuse('effort_not_offered')
}

// ---------------------------------------------------------------------------
// Employee-safe plain projection.

export type EffortOption = Readonly<{ level: EffortLevel; label: string }>
export type ChatModelView = Readonly<{
  id: string
  label: string
  efforts: readonly EffortOption[]
  note: string
}>
export type CatalogueView =
  | Readonly<{ state: 'unavailable'; note: string }>
  | Readonly<{
      state: 'ready'
      note: string
      chat: readonly ChatModelView[]
      chatEmpty: string
      images: Readonly<{
        enabled: boolean
        models: readonly Readonly<{ id: string; label: string }>[]
        note: string
      }>
    }>

const CATALOGUE_COPY = {
  en: {
    note: 'Models configured for your group. Availability is not live-verified.',
    unavailable: 'Your model list is unavailable right now. Try again later.',
    chatEmpty: 'No chat models are configured for your group.',
    imagesOff: 'Image generation is not enabled for you.',
    imagesEmpty: 'No image models are configured for your group.',
    reference: 'Reasoning levels from AG_> reference data.',
    ceiling: (level: string) => `Limited by your group's maximum reasoning level (${level}).`,
    efforts: {
      off: 'Off',
      minimal: 'Minimal',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'Extra high',
      max: 'Max'
    },
    refusal: {
      not_in_group_catalogue: "This model is not in your group's list. Choose another model.",
      effort_above_group_ceiling: "This reasoning level is above your group's maximum. Choose a lower level.",
      effort_not_offered: 'This reasoning level is not offered for this model.',
      images_not_permitted: 'Image generation is not enabled for you.'
    }
  },
  zh: {
    note: '为你的分组配置的模型。可用性未经实时验证。',
    unavailable: '暂时无法获取模型列表，请稍后再试。',
    chatEmpty: '你的分组未配置对话模型。',
    imagesOff: '未为你开通图片生成。',
    imagesEmpty: '你的分组未配置图片模型。',
    reference: '推理强度来自 AG_> 参考数据。',
    ceiling: (level: string) => `受你的分组最高推理强度（${level}）限制。`,
    efforts: {
      off: '关闭',
      minimal: '最低',
      low: '低',
      medium: '中',
      high: '高',
      xhigh: '超高',
      max: '最高'
    },
    refusal: {
      not_in_group_catalogue: '此模型不在你的分组列表中，请选择其他模型。',
      effort_above_group_ceiling: '此推理强度超过你的分组上限，请选择更低的强度。',
      effort_not_offered: '此模型不提供该推理强度。',
      images_not_permitted: '未为你开通图片生成。'
    }
  }
} as const

export const refusalText = (reason: ModelRefusal, locale: Locale): string =>
  CATALOGUE_COPY[locale].refusal[reason]

export function catalogueView(
  choices: ModelChoices | null | undefined,
  options: Readonly<{ locale: Locale; imagesPermitted: boolean; current: ManagedBinding | null | undefined }>
): CatalogueView {
  const copy = CATALOGUE_COPY[options.locale]
  if (!choices || !sameBinding(choices.binding, options.current))
    return { state: 'unavailable', note: copy.unavailable }
  const chat = choices.chat.map((c): ChatModelView => {
    const notes: string[] = []
    if (c.effortSource === 'reference') notes.push(copy.reference)
    if (c.limitedByGroupCeiling && choices.ceiling !== '')
      notes.push(copy.ceiling(copy.efforts[choices.ceiling]))
    return {
      id: c.id,
      label: c.id, // the exact alias string; no prettified or provider-derived name
      efforts: c.efforts.map(level => ({ level, label: copy.efforts[level] })),
      note: notes.join(options.locale === 'zh' ? '' : ' ')
    }
  })
  const enabled = options.imagesPermitted && choices.images.length > 0
  return {
    state: 'ready',
    note: copy.note,
    chat,
    chatEmpty: chat.length ? '' : copy.chatEmpty,
    images: {
      enabled,
      models: enabled ? choices.images.map(id => ({ id, label: id })) : [],
      note: !options.imagesPermitted ? copy.imagesOff : choices.images.length ? '' : copy.imagesEmpty
    }
  }
}
