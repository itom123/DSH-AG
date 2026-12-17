import { createHash } from 'node:crypto'
import { effortLevels } from '../capabilities.ts'
import { modelOptions } from '../model-options.ts'
import { Problem, type Effort, type Model } from '../shared.ts'
import { readStrictJson } from './managed/stream/strict-json.ts'

type Json = Record<string, unknown>
type Scope = { mode: 'personal' | 'managed'; group: number }
type Chat = {
  kind: 'chat'
  context: number
  input: number
  output: number
  shared: boolean
  tools: boolean
  vision: boolean
  files: boolean
  reasoning: NonNullable<Model['route']>['reasoning']
  efforts: Effort[]
  defaultEffort?: Effort
  streaming: boolean
}
type Image = { kind: 'image'; options: { size: string; quality: string }[] }
// Main only. Neither the dispatch revision nor the digests enter a profile,
// prompt, IPC record, saved preference, provider description or tool call.
export type Route = Readonly<Scope & {
  id: string
  revision: string
  facts: string
  observed: number
  until: number
  deadline: number
}> & (Chat | Image)
export type Routes = ReadonlyMap<string, Route>
const object = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const keys = (v: Json, names: string[]) =>
  Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k))
const digest = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const positive = (n: unknown): n is number =>
  Number.isSafeInteger(n) && typeof n === 'number' && n > 0 && n <= 100_000_000
function utc(v: unknown) {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)) return NaN
  const n = Date.parse(v)
  return Number.isFinite(n) && new Date(n).toISOString() === v ? n : NaN
}
function sameList(value: unknown, expected: readonly unknown[]) {
  return Array.isArray(value) && expected.length === value.length && expected.every((x, i) => x === value[i])
}
const chatFields = ['context_window', 'max_context_window', 'max_output_tokens', 'supports_tools',
  'supports_streaming', 'supports_vision', 'supports_reasoning', 'reasoning_efforts',
  'default_reasoning_effort', 'input_modalities']
const common = ['version', 'mode', 'group_id', 'model_id', 'endpoint', 'revision', 'route_digest',
  'source_digest', 'observed_at', 'valid_until', 'limits', 'reasoning', 'streaming', 'tools', 'vision',
  'files', 'image_generation']

function evidence(row: Json, r: Json): Chat | Image | undefined {
  const reason = r.reasoning
  if (!object(reason) || !keys(reason, ['mode', 'efforts', 'default'])) return
  const { mode, efforts, default: fallback } = reason
  if (!Array.isArray(efforts) || new Set(efforts).size !== efforts.length || typeof fallback !== 'string') return
  if (r.endpoint === '/v1/images/generations') {
    const img = r.image
    if (!keys(r, [...common, 'image']) || r.limits !== null || mode !== 'na' || efforts.length || fallback ||
        r.image_generation !== 'yes' || [r.streaming, r.tools, r.vision, r.files].some(v => v !== 'na') ||
        row.supports_image_generation !== true || !sameList(row.output_modalities, ['image']) ||
        chatFields.some(k => Object.hasOwn(row, k)) || !object(img) || !keys(img, ['options', 'max_images']) ||
        img.max_images !== 1 || !Array.isArray(img.options) || !img.options.length || img.options.length > 12) return
    const options: Image['options'] = []
    for (const pair of img.options) {
      if (!object(pair) || !keys(pair, ['size', 'quality'])) return
      const { size, quality } = pair
      if (typeof size !== 'string' || !['1024x1024', '1536x1024', '1024x1536'].includes(size) ||
          typeof quality !== 'string' || !['auto', 'low', 'medium', 'high'].includes(quality) ||
          options.some(o => o.size === size && o.quality === quality)) return
      options.push({ size, quality })
    }
    return { kind: 'image', options }
  }

  const l = r.limits
  if (r.endpoint !== '/v1/chat/completions' || !keys(r, common) || r.image_generation !== 'na' ||
      !object(l) || !keys(l, ['context', 'input', 'output', 'shared'])) return
  const { context, input, output, shared } = l
  if (!positive(context) || !positive(input) || !positive(output) || typeof shared !== 'boolean' ||
      input > context || (shared && output >= context) || row.context_window !== context ||
      row.max_context_window !== context || row.max_output_tokens !== output ||
      [r.streaming, r.tools, r.vision, r.files].some(v => v !== 'yes' && v !== 'no') ||
      row.supports_tools !== (r.tools === 'yes') || row.supports_streaming !== (r.streaming === 'yes') ||
      row.supports_vision !== (r.vision === 'yes') || row.supports_image_generation !== false ||
      row.supports_reasoning !== (mode !== 'none') ||
      !sameList(row.output_modalities, ['text']) || !Array.isArray(row.input_modalities) ||
      !sameList([...row.input_modalities].sort(), r.vision === 'yes' ? ['image', 'text'] : ['text']) ||
      !sameList(row.reasoning_efforts, efforts)) return
  if (mode === 'none') {
    if (efforts.length || fallback || Object.hasOwn(row, 'default_reasoning_effort')) return
  } else if ((mode !== 'effort' && mode !== 'adaptive' && mode !== 'manual') ||
      !efforts.includes(fallback) || row.default_reasoning_effort !== fallback ||
      efforts.some(v => v !== 'none' && !effortLevels.slice(1).includes(v))) return
  const map = (level: string): Effort => level === 'none' ? 'off' : level as Effort
  return {
    kind: 'chat', context, input, output, shared, streaming: r.streaming === 'yes',
    tools: r.tools === 'yes', vision: r.vision === 'yes', files: r.files === 'yes',
    reasoning: mode, efforts: efforts.map(map), ...(fallback ? { defaultEffort: map(fallback) } : {})
  }
}

// Called only *after* authenticating the outer grant. Reject contradictory
// raw fields before any reference index, tuning, label or default is applied.
export function readRoute(row: Json, scope: Scope, now = Date.now(), tick = performance.now()): Route | undefined {
  const r = row.ag_route_v1
  const id = row.id
  if (!object(r) || r.version !== 1 || r.mode !== scope.mode || r.group_id !== scope.group ||
      typeof id !== 'string' || !id || r.model_id !== id || !sameList(row.supported_endpoints, [r.endpoint]) ||
      !digest(r.route_digest) || !digest(r.source_digest) || !digest(r.revision)) return
  const observed = utc(r.observed_at), until = utc(r.valid_until)
  if (!(observed <= now && now < until)) return
  const data = evidence(row, r)
  if (!data) return
  // The minute ticket also binds the current quote. Keep it out of the
  // durable equality key, but include the evidence dates, endpoint and mode.
  const facts = createHash('sha256').update(JSON.stringify([
    scope.mode, scope.group, id, r.endpoint, r.route_digest, r.source_digest, observed, until, data
  ])).digest('hex')
  return { ...scope, id, observed, until, deadline: tick + (until - now), revision: r.revision, facts, ...data }
}

export function activeRoute(route: Route, now = Date.now(), tick = performance.now()) {
  return route.observed <= now && now < route.until && tick < route.deadline
}

export function projectChat(r: Route, ceiling?: Effort): Model | undefined {
  // pi-ai has a real input reserve. A valid independent service declaration
  // can still be unusable with this streaming adapter. Never synthesize W.
  if (r.kind !== 'chat' || !r.streaming || r.context <= 4096 || r.input < 4096 ||
      !modelOptions([r.id], 'chat').options.length) return
  const tools = r.tools && !!modelOptions([r.id], 'tools').options.length
  const images = r.vision && !!modelOptions([{ id: r.id, images: true }], 'vision').options.length
  const efforts = r.efforts.filter(level =>
    !ceiling || effortLevels.indexOf(level) <= effortLevels.indexOf(ceiling))
  if (r.defaultEffort && !efforts.includes(r.defaultEffort)) return
  return {
    id: r.id, context: r.context, maxOutput: r.output, images,
    route: { input: r.input, shared: r.shared, tools, files: r.files, reasoning: r.reasoning, until: r.until },
    ...(efforts.length ? { efforts, defaultEffort: r.defaultEffort } : {})
  }
}

export function acceptsImage(r: Route | undefined, size: unknown, quality: unknown = 'auto') {
  return r?.kind === 'image' && activeRoute(r) &&
    r.options.some(pair => pair.size === size && pair.quality === quality)
}

export function routeTerms(routes?: Routes) {
  return [...routes ?? []].map(([id, r]) => [id, r.facts]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
}

// Compare the authenticated supply before filtering membership, wall clock
// expiry or unsupported adapters. A server may renew a quote with the same
// semantics but not reuse a revision for different facts or rates.
export type Claims = {
  revision: string
  signature: string
  rows: Map<string, { revision: string; signature: string }>
}
export function catalogClaims(data: Json): Claims {
  const h = data.ag_catalog as Json
  const rows: Claims['rows'] = new Map()
  const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v, (_, item) =>
    object(item) ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item
  )).digest('hex')
  for (const raw of data.data as Json[]) {
    const { display_name, vendor_name, ...terms } = raw
    const r = raw.ag_route_v1
    rows.set(raw.id as string, {
      revision: object(r) && digest(r.revision) ? r.revision : '',
      signature: hash(terms)
    })
  }
  const { observed_at, valid_until, group_name, ...scope } = h
  return { revision: h.revision as string, signature: hash([scope, [...rows].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0)]), rows }
}
export function contradicts(old: Claims | undefined, next: Claims) {
  if (!old) return false
  if (old.revision === next.revision && old.signature !== next.signature) return true
  for (const [id, claim] of next.rows) {
    const prior = old.rows.get(id)
    if (claim.revision && prior?.revision === claim.revision && prior.signature !== claim.signature) return true
  }
  return false
}
export function selectRoutes(routes: Routes | undefined, rows: readonly { id: string }[], images: readonly string[]) {
  const ids = new Set([...rows.map(m => m.id), ...images])
  return new Map([...routes ?? []].filter(([id]) => ids.has(id)))
}

export function parseSubmission(bytes: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const result = readStrictJson(text, bytes.length, 64)
  if (!result.ok || !object(result.value)) throw new Problem('protocol')
  return result.value
}

const chatKeys = new Set([
  'model', 'messages', 'stream', 'stream_options', 'n', 'reasoning_effort', 'store',
  'max_tokens', 'max_completion_tokens', 'temperature', 'top_p', 'stop', 'seed', 'tools',
  'tool_choice', 'parallel_tool_calls', 'frequency_penalty', 'presence_penalty'
])

// Validate the actual adapter payload, including follow-ups, not a renderer
// estimate. Only the gateway can measure tokens after final mapping. Neither
// character counts nor an extra count_tokens request prove request fit here.
function validChat(body: Json, model: Model) {
  if (!model.route || !model.context || !model.maxOutput ||
      Object.keys(body).some(k => !chatKeys.has(k)) || body.stream !== true ||
      (body.n !== undefined && body.n !== 1) || (body.store !== undefined && body.store !== false) ||
      !Array.isArray(body.messages) || !body.messages.length ||
      (body.stream_options !== undefined && (!object(body.stream_options) ||
        !keys(body.stream_options, ['include_usage']) || typeof body.stream_options.include_usage !== 'boolean')) ||
      (body.parallel_tool_calls !== undefined && typeof body.parallel_tool_calls !== 'boolean')) return false
  const outputs = [body.max_tokens, body.max_completion_tokens].filter(n => n !== undefined)
  if (outputs.length !== 1 || !positive(outputs[0]) ||
      outputs[0] > model.maxOutput || outputs[0] > Math.min(model.cap ?? Infinity, model.context) - 4096) return false
  const effort = body.reasoning_effort
  if (effort !== undefined && (typeof effort !== 'string' || effort === 'off' ||
      !model.efforts?.includes(effort === 'none' ? 'off' : effort as Effort))) return false
  if (body.tools !== undefined && (!Array.isArray(body.tools) ||
      !body.tools.every(t => object(t) && t.type === 'function' && object(t.function) &&
        typeof t.function.name === 'string'))) return false
  if (!model.route.tools && (body.tools !== undefined || body.tool_choice !== undefined ||
      body.parallel_tool_calls !== undefined)) return false
  if (body.tool_choice !== undefined &&
      !(typeof body.tool_choice === 'string' && ['none', 'auto', 'required'].includes(body.tool_choice)) &&
      !(object(body.tool_choice) && keys(body.tool_choice, ['type', 'function']) &&
        body.tool_choice.type === 'function' && object(body.tool_choice.function) &&
        keys(body.tool_choice.function, ['name']) && typeof body.tool_choice.function.name === 'string')) return false
  for (const m of body.messages) {
    if (!object(m) || typeof m.role !== 'string' ||
        !['system', 'developer', 'user', 'assistant', 'tool'].includes(m.role) ||
        Object.keys(m).some(k => !['role', 'content', 'name', 'tool_calls', 'tool_call_id', 'refusal'].includes(k)) ||
        (m.tool_call_id !== undefined && typeof m.tool_call_id !== 'string') ||
        (m.tool_calls !== undefined && (!Array.isArray(m.tool_calls) || !m.tool_calls.every(call =>
          object(call) && keys(call, ['id', 'type', 'function']) && typeof call.id === 'string' &&
          call.type === 'function' && object(call.function) && keys(call.function, ['name', 'arguments']) &&
          typeof call.function.name === 'string' && typeof call.function.arguments === 'string'))) ||
        (!model.route.tools && (m.role === 'tool' || m.tool_calls !== undefined || m.tool_call_id !== undefined)))
      return false
    if (typeof m.content === 'string' || (m.content == null && m.role === 'assistant')) continue
    if (!Array.isArray(m.content)) return false
    for (const part of m.content) {
      if (!object(part)) return false
      if (part.type === 'text' && keys(part, ['type', 'text']) && typeof part.text === 'string') continue
      if (part.type === 'image_url' && model.images && object(part.image_url) &&
          keys(part, ['type', 'image_url']) &&
          Object.keys(part.image_url).every(k => ['url', 'detail'].includes(k)) &&
          (part.image_url.detail === undefined || ['auto', 'low', 'high'].includes(part.image_url.detail as string)) &&
          typeof part.image_url.url === 'string' &&
          /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(part.image_url.url)) continue
      // No lock-supported raw file/audio body. A text block extracted from
      // a file is dealt with before flattening at the attachment boundary.
      return false
    }
  }
  return true
}

// Resolve an omitted effort from the verified effective model before signing.
// Main owns the ticket; the service removes it before forwarding.
export function bindSubmission(route: Route | undefined, scope: Scope, kind: Route['kind'],
  body: Json, applied?: Pick<Model, 'cap' | 'efforts'>) {
  if (!route || !activeRoute(route) || route.mode !== scope.mode || route.group !== scope.group ||
      route.id !== body.model || route.kind !== kind || Object.hasOwn(body, 'ag_route_revision'))
    throw new Problem('catalogChanged')
  if (route.kind === 'chat') {
    const model = projectChat(route)
    if (!model) throw new Problem('model')
    if (applied) {
      if (applied.cap !== undefined && (!positive(applied.cap) || applied.cap > model.context!)) throw new Problem('model')
      model.cap = applied.cap
      model.efforts = model.efforts?.filter(e => applied.efforts?.includes(e))
      if (model.defaultEffort && !model.efforts?.includes(model.defaultEffort)) throw new Problem('model')
    }
    if (body.reasoning_effort === undefined && model.route?.reasoning !== 'none') {
      if (!model.defaultEffort || !model.efforts?.includes(model.defaultEffort)) throw new Problem('modelUnavailable')
      body = { ...body, reasoning_effort: model.defaultEffort === 'off' ? 'none' : model.defaultEffort }
    }
    if (!validChat(body, model)) throw new Problem('modelUnavailable')
  } else if (!modelOptions([route.id], 'generation').options.length ||
      !acceptsImage(route, body.size, body.quality) || body.n !== 1 || body.response_format !== 'b64_json' ||
      typeof body.prompt !== 'string' || !body.prompt.trim() ||
      Object.keys(body).some(k => !['model', 'size', 'quality', 'n', 'prompt', 'response_format'].includes(k)))
    throw new Problem('imageDenied')
  return { ...body, ...(route.kind === 'image' ? { quality: body.quality ?? 'auto' } : {}),
    ag_route_revision: route.revision }
}
