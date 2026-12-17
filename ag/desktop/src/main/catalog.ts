import { tr } from '../i18n.ts'
import visionIndex from '../vision-index.json' with { type: 'json' }
import { capabilities, effortLevels, isEffort } from '../capabilities.ts'
import { Problem, type Model, type ModelPricing, type ModelRate } from '../shared.ts'
import { modelOptions } from '../model-options.ts'
import { readRoute, projectChat, type Route } from './route-contract.ts'
export type { Model, ModelPricing, ModelRate } from '../shared.ts'

type Json = Record<string, unknown>
function object(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

// Accept only names from this group's own listing. In particular an image
// input (vision) or an image-edit/video endpoint is not a generation route.
const stillImage =
  /^(?:[^/]+\/)*(?:gpt-image-\d+(?:\.\d+)?(?:-(?:mini|flare|sunburst))?(?:-[0-9]{4}-[0-9]{2}-[0-9]{2})?|grok-imagine(?:-image(?:-quality|-\d+(?:\.\d+)?)?)?)$/i
export function imageModels(data: Json, strict = false) {
  if (!Array.isArray(data.data)) throw new Problem('protocol')
  const list = new Set<string>()
  for (const entry of data.data) {
    const row = object(entry),
      m = row.id
    if (typeof m !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,159}$/.test(m)) continue
    const advertised = Array.isArray(row.supported_endpoints)
      ? row.supported_endpoints.some(
          name => name === '/v1/images/generations' || name === '/images/generations'
        )
      : row.supported_endpoints === undefined && stillImage.test(m)
    if (
      !advertised ||
      (row.supports_image_generation !== undefined && row.supports_image_generation !== true) ||
      (row.output_modalities !== undefined &&
        (!Array.isArray(row.output_modalities) || !row.output_modalities.includes('image')))
    )
      continue
    list.add(m)
    if (list.size > 50) throw new Problem('protocol')
    if (!strict && list.size >= 50) break
  }
  return [...list]
}
// Only a scoped AG response can supply display and price metadata. Never pass
// a server object through to a renderer, plugin, or the encrypted session.
function display(value: unknown) {
  return typeof value === 'string' &&
    value.length <= 150 &&
    value === value.trim() &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
    ? value || undefined
    : undefined
}
// Billing tiers identify public unit rates. They never add selectable dimensions.
const billingTiers = ['1K', '2K', '4K'] as const
type BillingTier = (typeof billingTiers)[number]
function pricing(raw: unknown, image = false): ModelPricing {
  const p = object(raw)
  const unavailable: ModelPricing = { status: 'unavailable', currency: 'USD', rates: [] }
  if (p.currency !== 'USD' || !Array.isArray(p.rates)) return unavailable
  if (p.status === 'hidden' || p.status === 'variable')
    return { status: p.status, currency: 'USD', rates: [] }
  if (p.status !== 'effective' || !p.rates.length || p.rates.length > 6) return unavailable
  const rates: ModelRate[] = []
  for (const row of p.rates) {
    const { kind, unit, amount, size } = object(row)
    if (
      (kind !== 'input' &&
        kind !== 'output' &&
        kind !== 'cache_read' &&
        kind !== 'cache_write' &&
        kind !== 'request' &&
        kind !== 'image') ||
      (unit !== 'million_tokens' && unit !== 'request' && unit !== 'image') ||
      (!image && unit === 'image') ||
      unit !== (kind === 'request' || kind === 'image' ? kind : 'million_tokens') ||
      (rates.length && rates[0].unit !== unit) ||
      typeof amount !== 'string' ||
      amount.length > 48 ||
      !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount) ||
      (kind === 'image' ? !billingTiers.some(tier => tier === size) : size !== undefined) ||
      rates.some(r => r.kind === kind && r.size === size)
    )
      return unavailable
    rates.push({ kind, unit, amount, ...(typeof size === 'string' ? { size } : {}) })
  }
  if (
    rates[0].unit === 'million_tokens' &&
    (!rates.some(r => r.kind === 'input') || !rates.some(r => r.kind === 'output'))
  )
    return unavailable
  return { status: 'effective', currency: 'USD', rates }
}

// No AG billing data enters a worker, a DSH provider profile or a prompt.
export function routeModel({ pricing: _pricing, priceText: _text, ...model }: Model) {
  return model
}

export function priceText(price: ModelPricing) {
  if (price.status === 'hidden') return tr('费率已隐藏')
  if (price.status === 'variable') return tr('费率随请求而变')
  if (price.status !== 'effective') return tr('暂无费率')
  const kinds = {
    input: tr('输入费率'),
    output: tr('输出费率'),
    cache_read: tr('缓存读取'),
    cache_write: tr('缓存写入（基础费率）'),
    request: tr('请求费率'),
    image: tr('生图费率')
  }
  const units = { million_tokens: tr('每百万词元'), request: tr('每次请求'), image: tr('每张图片') }
  return price.rates
    .map(r => [kinds[r.kind], r.size, units[r.unit], r.amount, price.currency].filter(Boolean).join(' '))
    .join(' · ')
}

// The returned image can fall into a different tier from the request.
// Show all disclosed rates and never infer a missing one.
export function imagePriceText(price: ModelPricing | undefined, requestedTier: BillingTier) {
  const text = price ? priceText(price) : tr('暂无费率')
  if (price?.status === 'effective' && price.rates[0]?.unit !== 'image') return text
  const lines = [text, tr('按尺寸计费时，费用取决于实际返回的图片尺寸。')]
  if (price?.status === 'effective') {
    const listed = new Set(price.rates.map(rate => rate.size))
    if (!listed.has(requestedTier)) lines.push(tr('所请求尺寸的费率未知。'))
    if (billingTiers.some(tier => tier !== requestedTier && !listed.has(tier)))
      lines.push(tr('未列出的尺寸档位费率未知。'))
  }
  return lines.join('\n')
}

function instant(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value))
    throw new Problem('protocol')
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== value.slice(0, 19))
    throw new Problem('protocol')
  return ms
}

function checkCapabilities(row: Json) {
  for (const key of [
    'supports_tools',
    'supports_streaming',
    'supports_vision',
    'supports_image_generation',
    'supports_reasoning'
  ])
    if (row[key] !== undefined && typeof row[key] !== 'boolean') throw new Problem('protocol')
  for (const size of [row.context_window, row.max_context_window, row.max_output_tokens])
    if (
      size !== undefined &&
      (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > 100000000)
    )
      throw new Problem('protocol')
  const list = (value: unknown, allowed: readonly string[]) =>
    value === undefined || (Array.isArray(value) && value.every(v => allowed.includes(v)))
  const levels = row.reasoning_efforts
  if (
    !list(row.input_modalities, ['text', 'image']) ||
    !list(row.output_modalities, ['text', 'image', 'audio']) ||
    !list(levels, ['none', ...effortLevels.slice(1)]) ||
    (row.default_reasoning_effort !== undefined &&
      (!Array.isArray(levels) || !levels.includes(row.default_reasoning_effort)))
  )
    throw new Problem('protocol')
}

function catalogHeader(data: Json, start: number, firstRead?: number) {
  const h = object(data.ag_catalog)
  const groupName = display(h.group_name)
  const max = h.max_reasoning_effort === '' ? undefined : h.max_reasoning_effort
  if (
    !Number.isFinite(start) ||
    start < 0 ||
    start > performance.now() ||
    data.object !== 'list' ||
    h.version !== 1 ||
    typeof h.group_id !== 'number' ||
    !Number.isSafeInteger(h.group_id) ||
    h.group_id < 1 ||
    !groupName ||
    typeof h.group_platform !== 'string' ||
    !/^[a-z][a-z0-9_-]{0,47}$/.test(h.group_platform) ||
    h.availability !== 'configured_not_live_verified' ||
    typeof h.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(h.revision) ||
    (max !== undefined && (!isEffort(max) || max === 'off'))
  )
    throw new Problem('protocol')
  const observed = instant(h.observed_at)
  const until = instant(h.valid_until)
  if (observed > Date.now()) throw new Problem('protocol')
  const ttl = until - observed
  const deadline = start + ttl
  if (ttl <= 0 || ttl > 60000 || !Array.isArray(data.data) || data.data.length > 550)
    throw new Problem('protocol')
  const ids = new Set<string>()
  let chat = 0
  let images = 0
  for (const entry of data.data) {
    const row = object(entry)
    const { id, display_name, vendor_id, vendor_name, supported_endpoints: paths } = row
    if (
      row.object !== 'model' ||
      !Array.isArray(paths) ||
      paths.length !== 1 ||
      typeof id !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,159}$/.test(id) ||
      ids.has(id) ||
      (display_name !== undefined && !display(display_name)) ||
      (vendor_name !== undefined && !display(vendor_name)) ||
      (vendor_id !== undefined && (typeof vendor_id !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(vendor_id)))
    )
      throw new Problem('protocol')
    if (paths[0] === '/v1/images/generations') {
      if (++images > 50) throw new Problem('protocol')
    } else if (paths[0] !== '/v1/chat/completions' || ++chat > 500) throw new Problem('protocol')
    ids.add(id)
  }
  const remaining = deadline - performance.now()
  // A Web quote may end at the next UTC minute, even while its first
  // response is in flight. Keep the original deadline for every caller.
  // A response already out of date when the request began is never seeded.
  const crossing = firstRead !== undefined && firstRead <= Date.now() && until > firstRead
  if (!crossing && (remaining <= 0 || until <= Date.now())) throw new Problem('catalogChanged')
  return {
    groupName,
    revision: h.revision,
    observed,
    max,
    deadline,
    validUntil: Math.min(until, Date.now() + Math.floor(remaining))
  }
}

// Parse presentation only. Callers authenticate and match their own proof,
// mode, principals, wallet, platform and epoch, then intersect permissions.
// No credential or principal is needed or returned by this projection.
export function catalogRows(data: Json, start: number, firstRead?: number) {
  const header = catalogHeader(data, start, firstRead)
  const h = object(data.ag_catalog)
  const chat: Model[] = []
  const images: string[] = []
  const routes = new Map<string, Route>()
  const imagePrices = new Map<string, ModelPricing>()
  const now = Date.now()
  const tick = performance.now()
  for (const raw of data.data as unknown[]) {
    const row = object(raw)
    if (h.route_version !== 1 || (h.mode !== 'personal' && h.mode !== 'managed')) continue
    const route = readRoute(row, { mode: h.mode, group: h.group_id as number }, now, tick)
    if (!route) continue
    const price = pricing(row.pricing, route.kind === 'image')
    if (price.status === 'unavailable') continue
    if (route.kind === 'image') {
      // The existing image approval and tool send the implicit auto quality only.
      if (!modelOptions([route.id], 'generation').options.length ||
          !route.options.some(o => o.quality === 'auto')) continue
      images.push(route.id)
      imagePrices.set(route.id, price)
    } else {
      const model = projectChat(route, header.max)
      if (!model) continue
      const name = display(row.display_name)
      const vendor = display(row.vendor_name)
      const vendorId = display(row.vendor_id)
      if (name) model.label = name
      if (vendor) model.vendor = vendor
      if (vendorId) model.vendorId = vendorId
      model.pricing = price
      chat.push(model)
    }
    routes.set(route.id, route)
  }
  if (firstRead === undefined && (header.deadline <= performance.now() || header.validUntil <= Date.now()))
    throw new Problem('catalogChanged')
  return { header, chat, images, imagePrices, routes }
}

// Historical, untrusted metadata for compatibility tools. The live directory
// above never calls this parser or selects from its reference-only fields.
export function models(data: Json, header?: ReturnType<typeof catalogHeader>): Model[] {
  if (!Array.isArray(data.data)) throw new Problem('protocol')
  const list = new Map<string, Model>()
  for (const entry of data.data) {
    const row = object(entry)
    const m = row.id
    if (typeof m !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,159}$/.test(m) || list.has(m)) continue
    if (
      stillImage.test(m) ||
      /^(?:.*\/)?(?:whisper|tts-|gpt-image|grok-imagine|dall-e|text-embedding|sora-|imagen-)|(?:^|[-_/])(embedding|rerank|image|video|tts)(?:[-_/]|$)/i.test(
        m
      )
    )
      continue
    // Legacy compatibility rows cannot prove a separate chat-only route.
    // Verified tools=no chat is projected independently by catalogRows.
    if (row.supports_tools === false || row.supports_streaming === false) continue
    if (header) checkCapabilities(row)
    if (
      Array.isArray(row.supported_endpoints) &&
      row.supported_endpoints.length &&
      row.supported_endpoints.every(path => typeof path === 'string' && /^\/(v1\/)?images\//.test(path))
    )
      continue
    if (Array.isArray(row.input_modalities) && !row.input_modalities.includes('text')) continue
    if (Array.isArray(row.output_modalities) && !row.output_modalities.includes('text')) continue
    // AG often returns just an id. Use only the pinned PI record for that
    // exact name then. A negative server declaration always wins.
    const images =
      row.supports_vision !== false &&
      (Array.isArray(row.input_modalities)
        ? row.input_modalities.includes('image')
        : row.supports_vision === true ||
          (row.input_modalities === undefined &&
            row.supports_vision === undefined &&
            visionIndex.includes(m)))
    // Only legacy reads accept provider-specific aliases. They must never
    // override a scoped response's effort list or default.
    const facts = header
      ? {
          context_window: row.context_window,
          max_context_window: row.max_context_window,
          max_output_tokens: row.max_output_tokens,
          supports_reasoning: row.supports_reasoning,
          reasoning_efforts: row.reasoning_efforts,
          default_reasoning_effort: row.default_reasoning_effort
        }
      : row
    const model: Model = { id: m, images, ...capabilities(m, facts) }
    if (header) {
      const name = display(row.display_name)
      const vendor = display(row.vendor_name)
      const vendorId = display(row.vendor_id)
      if (name) model.label = name
      if (vendor) model.vendor = vendor
      if (vendorId) model.vendorId = vendorId
      model.pricing = pricing(row.pricing)
      const max = header.max
      if (max && model.efforts) {
        model.efforts = model.efforts.filter(e => effortLevels.indexOf(e) <= effortLevels.indexOf(max))
        if (model.defaultEffort && !model.efforts.includes(model.defaultEffort)) delete model.defaultEffort
      }
    }
    list.set(m, model)
    if (list.size > 500) throw new Problem('protocol')
    if (!header && list.size >= 500) break
  }
  return Array.from(list.values())
}
