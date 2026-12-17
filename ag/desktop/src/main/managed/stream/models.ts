// The control plane supplies quota.modelChoices(readCatalogue(...).value, sources).
// Keep the request checks at the last boundary before gateway(), independent of UI state.
import { exactCode } from './errors.ts'
import { activeRoute, bindSubmission, type Routes } from '../../route-contract.ts'
import { isCount, isObj, projectUsage, Refusal, strictValue } from './reply.ts'

export type ManagedBinding = Readonly<{
  employeeId: string
  groupId: number
  deviceId: string
  epoch: number
}>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const DEVICE = /^[0-9a-f]{32}$/

/** Lowercase canonical UUID, as Go uuid.NewString()/Postgres uuid::text emit. */
export const isEmployeeId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
export const isDeviceId = (v: unknown): v is string => typeof v === 'string' && DEVICE.test(v)
export const isGroupId = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0
const isEpoch = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0

const validBinding = (b: ManagedBinding) =>
  isEmployeeId(b.employeeId) && isGroupId(b.groupId) && isDeviceId(b.deviceId) && isEpoch(b.epoch)

export function sameBinding(
  a: ManagedBinding | null | undefined,
  b: ManagedBinding | null | undefined
): boolean {
  return (
    !!a &&
    !!b &&
    validBinding(a) &&
    validBinding(b) &&
    a.employeeId === b.employeeId &&
    a.groupId === b.groupId &&
    a.deviceId === b.deviceId &&
    a.epoch === b.epoch
  )
}

export const CATALOGUE_MAX_MODELS = 4096
/** Same bound as C's managed image request check (len(model) > 255 bytes is refused). */
export const MODEL_ID_MAX_BYTES = 255

/** Desktop effort vocabulary in rank order. 'off' sits below every server ceiling. */
export const EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]
/** C's canonical group ceilings (NormalizeMaxReasoningEffort); '' = no extra group ceiling. */
export type EffortCeiling = '' | Exclude<EffortLevel, 'off'>
const CEILINGS: readonly string[] = ['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const OUTER_SPACE = /^\s|\s$/u
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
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
    Buffer.byteLength(id) <= MODEL_ID_MAX_BYTES &&
    !OUTER_SPACE.test(id) &&
    !id.includes('*') &&
    !CONTROL_OR_FORMAT.test(id) &&
    (kind === 'chat' || !id.includes(' '))
  )
}

export type EffortSource = 'authenticated' | 'reference' | 'none'
export type ChatChoice = Readonly<{
  id: string
  vision?: boolean
  maxOutput?: number
  efforts: readonly EffortLevel[]
  effortSource: EffortSource
  limitedByGroupCeiling: boolean
}>
export type ModelChoices = Readonly<{
  binding: ManagedBinding
  routes?: Routes
  ceiling: EffortCeiling
  chat: readonly ChatChoice[]
  images: readonly string[]
}>

export const isEffortLevel = (v: unknown): v is EffortLevel =>
  typeof v === 'string' && (EFFORT_LEVELS as readonly string[]).includes(v)

export const withinCeiling = (level: EffortLevel, ceiling: EffortCeiling): boolean =>
  ceiling === '' || EFFORT_LEVELS.indexOf(level) <= EFFORT_LEVELS.indexOf(ceiling)

export const MAX_REQUEST = 16 << 20

// Only the chat-completions dialect used by the managed DSH provider. In particular,
// no alternate model/effort fields, provider selection, attribution or image output.
const CHAT_KEYS = new Set([
  'model',
  'messages',
  'stream',
  'stream_options',
  'n',
  'reasoning_effort',
  'store',
  'max_tokens',
  'max_completion_tokens',
  'temperature',
  'top_p',
  'stop',
  'seed',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'frequency_penalty',
  'presence_penalty'
])

const invalid = () => new Refusal('MANAGED_INVALID_REQUEST')
const unavailable = () => new Refusal('MANAGED_MODEL_UNAVAILABLE')

export function snapshot(choices: ModelChoices): ModelChoices {
  const { binding, chat, images, ceiling } = choices
  if (
    !sameBinding(binding, binding) ||
    !CEILINGS.includes(ceiling) ||
    !Array.isArray(chat) ||
    !Array.isArray(images) ||
    chat.length > CATALOGUE_MAX_MODELS ||
    images.length > CATALOGUE_MAX_MODELS ||
    new Set(chat.map(row => row.id)).size !== chat.length ||
    new Set(images).size !== images.length ||
    chat.some(
      row =>
        !validModelId(row.id, 'chat') ||
        !Array.isArray(row.efforts) ||
        row.efforts.some((e: unknown) => !isEffortLevel(e) || !withinCeiling(e, ceiling))
    ) ||
    images.some(id => !validModelId(id, 'image'))
  )
    throw unavailable()
  return {
    binding: { ...binding },
    ...(choices.routes && { routes: structuredClone(choices.routes) }),
    ceiling,
    images: [...images],
    chat: chat.map(row => ({ ...row, efforts: [...row.efforts] }))
  }
}

function chatModel(input: Record<string, unknown>, choices: ModelChoices): string {
  const { model, messages, stream, n, stream_options: options, tools, tool_choice: toolChoice } = input
  if (
    Object.keys(input).some(key => !CHAT_KEYS.has(key)) ||
    stream !== true ||
    (n !== undefined && n !== 1) ||
    !validModelId(model, 'chat') ||
    !Array.isArray(messages) ||
    !messages.length ||
    !messages.every(
      m =>
        isObj(m) &&
        typeof m.role === 'string' &&
        ['system', 'developer', 'user', 'assistant', 'tool', 'function'].includes(m.role)
    ) ||
    (input.store !== undefined && input.store !== false) ||
    (options !== undefined &&
      (!isObj(options) ||
        Object.keys(options).some(k => k !== 'include_usage') ||
        typeof options.include_usage !== 'boolean')) ||
    (tools !== undefined &&
      (!Array.isArray(tools) ||
        !tools.every(
          t => isObj(t) && t.type === 'function' && isObj(t.function) && typeof t.function.name === 'string'
        ))) ||
    (toolChoice !== undefined &&
      !(typeof toolChoice === 'string' && ['auto', 'none', 'required'].includes(toolChoice)) &&
      !(
        isObj(toolChoice) &&
        toolChoice.type === 'function' &&
        isObj(toolChoice.function) &&
        typeof toolChoice.function.name === 'string'
      ))
  )
    throw invalid()
  const choice = choices.chat.find(c => c.id === model)
  if (!choice) throw unavailable()
  if (choice.vision === false && messages.some(m =>
    m.content != null && typeof m.content !== 'string' && (!Array.isArray(m.content) ||
      m.content.some((part: unknown) => !isObj(part) || part.type !== 'text' || typeof part.text !== 'string'))
  )) throw unavailable()
  if (choice.maxOutput !== undefined) {
    for (const limit of [input.max_tokens, input.max_completion_tokens])
      if (limit !== undefined && (!isCount(limit) || limit > choice.maxOutput)) throw unavailable()
  }
  // presets.modelLimits maps the explicit 'off' choice to the wire value 'none'.
  const effort = input.reasoning_effort === 'none' ? 'off' : input.reasoning_effort
  if (
    effort !== undefined &&
    (!isEffortLevel(effort) || !withinCeiling(effort, choices.ceiling) || !choice.efforts.includes(effort))
  )
    throw unavailable()
  return model
}

function imageModel(input: Record<string, unknown>, choices: ModelChoices): string {
  const { model, prompt, n, size, response_format, quality } = input
  const keys = Object.keys(input).sort().join(',')
  if (
    (keys !== 'model,n,prompt,response_format,size' &&
      keys !== 'model,n,prompt,quality,response_format,size') ||
    !validModelId(model, 'image') ||
    n !== 1 ||
    response_format !== 'b64_json' ||
    typeof prompt !== 'string' ||
    !prompt.trim() ||
    /[\0\p{Cs}]/u.test(prompt) ||
    prompt.length > 8000 ||
    [...prompt].length > 4000 ||
    typeof size !== 'string' ||
    !['1024x1024', '1536x1024', '1024x1536'].includes(size) ||
    (quality !== undefined &&
      (typeof quality !== 'string' || !['auto', 'low', 'medium', 'high'].includes(quality)))
  )
    throw invalid()
  if (!choices.images.includes(model)) throw unavailable()
  return model
}

// Inspect a private byte snapshot before inserting the main-owned ticket.
// The resulting bytes go unchanged to both proof and dispatch.
export function prepare(op: 'chat' | 'images', bytes: Uint8Array, choices: ModelChoices, toolFree = false) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 2 || bytes.byteLength > MAX_REQUEST)
    throw invalid()
  const body = new Uint8Array(bytes)
  let value: unknown
  try {
    value = strictValue(body)
  } catch {
    throw invalid()
  }
  if (!isObj(value)) throw invalid()
  const model = op === 'chat' ? chatModel(value, choices) : imageModel(value, choices)
  // A dedicated main-owned chat listener narrows even a tool-capable route.
  // Validate; never erase definitions, control fields or prior tool actions.
  if (op === 'chat' && toolFree && (
    ['tools', 'tool_choice', 'parallel_tool_calls'].some(k => Object.hasOwn(value, k)) ||
    (value.messages as Record<string, unknown>[]).some(m =>
      m.role === 'tool' || m.role === 'function' ||
      ['tool_calls', 'tool_call_id', 'function_call'].some(k => Object.hasOwn(m, k)))
  )) throw unavailable()
  const route = choices.routes?.get(model)
  if (!route || !activeRoute(route)) throw unavailable()
  try {
    const bound = bindSubmission(route, { mode: 'managed', group: choices.binding.groupId },
      op === 'chat' ? 'chat' : 'image', value, op === 'chat'
        ? { efforts: [...choices.chat.find(c => c.id === model)!.efforts] } : undefined)
    const signed = new TextEncoder().encode(JSON.stringify(bound))
    if (signed.byteLength > MAX_REQUEST) throw invalid()
    return { body: signed, model, fresh: () => activeRoute(route) }
  } catch {
    throw unavailable()
  }
}

export function projectImage(value: unknown) {
  if (!isObj(value) || value.error != null || !Array.isArray(value.data) || value.data.length !== 1)
    throw new Refusal(exactCode(value))
  const item: unknown = value.data[0]
  if (!isObj(item) || item.error != null) throw new Refusal(exactCode(item))
  const b64 = item.b64_json
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0)
    throw new Refusal()
  return { data: [{ b64_json: b64 }], usage: projectUsage(value.usage) }
}

export type ChatMetadata = { efforts?: EffortLevel[]; contextWindow?: number; maxOutputTokens?: number }

// Optional /v1/models metadata can refine an exact chat id, never add a model.
// Return a null-prototype dictionary because arbitrary aliases are legal.
export function projectMetadata(value: unknown, choices: ModelChoices) {
  if (
    !isObj(value) ||
    value.error != null ||
    value.object !== 'list' ||
    !Array.isArray(value.data) ||
    value.data.length > CATALOGUE_MAX_MODELS * 2
  )
    throw new Refusal(exactCode(value))
  const ids = new Set(choices.chat.map(row => row.id))
  const metadata: Record<string, ChatMetadata> = Object.create(null)
  for (const item of value.data as unknown[]) {
    if (!isObj(item) || item.error != null || !validModelId(item.id, 'chat')) throw new Refusal()
    if (!ids.has(item.id)) continue
    if (Object.hasOwn(metadata, item.id)) throw new Refusal()
    const row: ChatMetadata = {}
    const levels = item.reasoning_efforts
    if (levels !== undefined) {
      if (!Array.isArray(levels)) throw new Refusal()
      row.efforts = EFFORT_LEVELS.filter(e => e !== 'off' && levels.includes(e))
    }
    if (isCount(item.context_window) && item.context_window) row.contextWindow = item.context_window
    if (isCount(item.max_output_tokens) && item.max_output_tokens)
      row.maxOutputTokens = item.max_output_tokens
    metadata[item.id] = row
  }
  return metadata
}
