// The two reads have different jobs. Only the device response grants a list of exact
// IDs. A validated gateway response can narrow that list and supply presentation data.
import reference from '../../model-index.json' with { type: 'json' }
import { capabilities } from '../../capabilities.ts'
import { Problem, type Model, type ModelPricing } from '../../shared.ts'
import type { EmployeeModel, EmployeePresentation } from '../../managed-desktop.ts'
import { catalogRows, priceText, routeModel } from '../catalog.ts'
import { modelChoices, readCatalogue, type ManagedCatalogue, type ManagedClient } from './index.ts'
import { createManagedStream, type ModelChoices, type Scope } from './stream/index.ts'
import { current } from './stream/gateway.ts'
import { hasForbiddenField, PRESENCE_CUTOFF_MS } from './contract.ts'
import {
  projectMetadata,
  sameBinding,
  withinCeiling,
  type ChatMetadata,
  type EffortCeiling,
  type EffortLevel
} from './stream/models.ts'
import { isObj } from './stream/reply.ts'

export type EmployeeCatalogue = {
  choices: ModelChoices
  models: Model[]
  presentation: EmployeePresentation
  // Main-only public contract values. Host rows deliberately omit pricing.
  chatPrices?: Map<string, ModelPricing>
  imagePrices?: Map<string, ModelPricing>
  observed: number
  deadline: number
  validUntil: number
  revision?: string
  metadataTime?: number
}

const catalogFields = new Set([
  'mode',
  'employee_id',
  'device_id',
  'group_id',
  'group_name',
  'group_platform',
  'version',
  'revision',
  'observed_at',
  'valid_until',
  'availability',
  'max_reasoning_effort'
])
const legacyFields = [
  'id',
  'object',
  'owned_by',
  'supported_endpoints',
  'output_modalities',
  'supports_image_generation',
  'reasoning_efforts',
  'context_window',
  'max_output_tokens'
]
const rowFields = new Set([
  ...legacyFields,
  'display_name',
  'vendor_id',
  'vendor_name',
  'supports_tools',
  'supports_streaming',
  'supports_vision',
  'supports_reasoning',
  'input_modalities',
  'max_context_window',
  'default_reasoning_effort',
  'pricing'
])

function protocol(): never {
  throw new Problem('protocol')
}

// Only the signed gateway knows the employee's effective prices. Keep formatted
// disclosures on the profile side of the bridge, separate from Host configuration.
function display(m: Model): EmployeeModel {
  return {
    id: m.id,
    ...(m.label ? { label: m.label } : {}),
    ...(m.vendor && m.vendorId ? { vendor: m.vendor, vendorId: m.vendorId } : {}),
    ...(m.pricing ? { priceText: priceText(m.pricing) } : {})
  }
}

function legacy(
  flat: ManagedCatalogue,
  groupName: string,
  metadata?: Record<string, ChatMetadata>
): EmployeeCatalogue {
  const choices = modelChoices(flat, { reference, metadata })
  const models = choices.chat.map(({ id, efforts, effortSource, maxOutput }): Model => {
    const { context, contextSource } = capabilities(id, { context_window: metadata?.[id]?.contextWindow })
    return {
      id,
      images: false,
      context,
      contextSource,
      ...(maxOutput !== undefined ? { maxOutput } : {}),
      ...(efforts.length ? { efforts: [...efforts] } : {}),
      ...(effortSource === 'reference' ? { effortSource } : {})
    }
  })
  return {
    choices,
    models,
    observed: flat.observedAtMs,
    deadline: Infinity,
    validUntil: flat.observedAtMs + PRESENCE_CUTOFF_MS,
    presentation: { groupName, models: models.map(display), images: choices.images.map(id => ({ id })) }
  }
}

function ceilingFor(max: EffortLevel | undefined, prior: EffortCeiling): EffortCeiling {
  if (max === 'off') protocol()
  return max && withinCeiling(max, prior) ? max : prior
}

// The common parser handles rate values and units. An employee reply must
// additionally omit private fields, including rates behind a hidden price.
function checkDisclosure(price: unknown) {
  if (
    !isObj(price) ||
    Object.keys(price).some(k => !['status', 'currency', 'rates'].includes(k)) ||
    !Array.isArray(price.rates) ||
    (price.status !== 'effective' && price.rates.length) ||
    price.rates.some(
      rate => !isObj(rate) || Object.keys(rate).some(k => !['kind', 'unit', 'amount', 'size'].includes(k))
    )
  )
    protocol()
}

export function projectEmployeeCatalog(
  data: Record<string, unknown>,
  flat: ManagedCatalogue,
  start: number,
  tick: number,
  firstRead?: number
): EmployeeCatalogue {
  const h = data.ag_catalog
  const { binding } = flat
  if (
    hasForbiddenField(data) ||
    !isObj(h) ||
    h.mode !== 'managed' ||
    h.group_platform !== 'composite' ||
    h.employee_id !== binding.employeeId ||
    h.device_id !== binding.deviceId ||
    h.group_id !== binding.groupId ||
    Object.keys(h).some(key => !catalogFields.has(key)) ||
    data.object !== 'list' ||
    Object.keys(data).length !== 3 ||
    !Array.isArray(data.data)
  )
    protocol()
  // Do not echo binding IDs or managed credential material in any display field.
  const privateText = (v: unknown) =>
    typeof v === 'string' &&
    (v.includes(binding.employeeId) || v.includes(binding.deviceId) || /hg[a-z]1\.|^\d{8}$/i.test(v))
  if (privateText(h.group_name)) protocol()
  const raw = new Map<string, Record<string, unknown>>()
  for (const row of data.data) {
    if (
      !isObj(row) ||
      typeof row.id !== 'string' ||
      raw.has(row.id) ||
      [row.id, row.display_name, row.vendor_name, row.vendor_id].some(privateText) ||
      (row.owned_by !== undefined && row.owned_by !== 'managed') ||
      Object.keys(row).some(key => !rowFields.has(key))
    )
      protocol()
    checkDisclosure(row.pricing)
    raw.set(row.id, row)
  }
  const { header, chat, images, imagePrices } = catalogRows(data, start, firstRead)
  const ceiling = ceilingFor(header.max, flat.maxReasoningEffort)
  const allowed = new Set(flat.chatModels)
  const media = new Set(flat.imageModels)
  const models: Model[] = []
  const chatPrices = new Map<string, ModelPricing>()
  const visible: EmployeeModel[] = []
  const selected: ModelChoices['chat'][number][] = []
  for (const model of chat) {
    const id = model.id
    const row = raw.get(id)
    if (
      !row ||
      !allowed.has(id) ||
      media.has(id) ||
      (Array.isArray(row.input_modalities) && !row.input_modalities.includes('text'))
    )
      continue
    const offered = model.efforts ?? []
    const efforts = offered.filter(level => withinCeiling(level, ceiling))
    const projected: Model = routeModel(model)
    if (!projected.vendor || !projected.vendorId) {
      delete projected.vendor
      delete projected.vendorId
    }
    if (efforts.length) projected.efforts = [...efforts]
    else delete projected.efforts
    if (projected.defaultEffort && !efforts.includes(projected.defaultEffort)) delete projected.defaultEffort
    if (projected.childEffort && !efforts.includes(projected.childEffort)) delete projected.childEffort
    models.push(projected)
    if (model.pricing) chatPrices.set(id, model.pricing)
    visible.push(display(model))
    selected.push({
      id,
      efforts,
      limitedByGroupCeiling: efforts.length < offered.length,
      effortSource: model.effortSource ?? (row.reasoning_efforts !== undefined ? 'authenticated' : 'none'),
      vision: model.images,
      maxOutput: model.maxOutput
    })
  }
  // catalogRows already requires the single generation endpoint, affirmative
  // generation capability and image-only output in the extended protocol.
  const generation = images.filter(id => media.has(id))
  return {
    choices: { binding, ceiling, chat: selected, images: generation },
    chatPrices,
    imagePrices: new Map(generation.map(id => [id, imagePrices.get(id)!] as const)),
    models,
    observed: flat.observedAtMs,
    revision: header.revision,
    metadataTime: header.observed,
    deadline: tick + Math.min(header.deadline - start, header.validUntil - header.observed, 60_000),
    validUntil: header.validUntil,
    presentation: {
      groupName: header.groupName,
      models: visible,
      images: generation.map(id => {
        const price = imagePrices.get(id)
        return { id, ...(price ? { priceText: priceText(price) } : {}) }
      })
    }
  }
}

type Negotiation = {
  groupName: string
  extended: boolean
  firstRead?: boolean
  onExtension(): void
  onDevice(flat: ManagedCatalogue): void
}

export function stillPermitted(c: EmployeeCatalogue, flat: ManagedCatalogue) {
  const chat = new Set(flat.chatModels)
  const images = new Set(flat.imageModels)
  return (
    sameBinding(c.choices.binding, flat.binding) &&
    c.choices.chat.every(
      m =>
        chat.has(m.id) &&
        (!c.revision || !images.has(m.id)) &&
        m.efforts.every(e => withinCeiling(e, flat.maxReasoningEffort))
    ) &&
    c.choices.images.every(id => images.has(id))
  )
}

export async function employeeCatalogue(
  client: ManagedClient,
  scope: Scope,
  negotiation: Negotiation
): Promise<EmployeeCatalogue> {
  const { lifecycle, wire } = client
  const { groupName, extended } = negotiation
  const advertised = wire.advertised()
  if (!advertised.includes('POST /v1/chat/completions')) throw new Problem('model')
  const result = await readCatalogue(lifecycle, scope.signal)
  if (!result.ok || !current(scope, result.value.binding, 'chat')) throw new Problem('model')
  const flat = result.value
  negotiation.onDevice(flat)
  const base = modelChoices(flat)
  let catalog: EmployeeCatalogue
  const firstRead = negotiation.firstRead ? Date.now() : undefined
  if (advertised.includes('GET /v1/models')) {
    const tick = lifecycle.catalogueClock().tick
    const start = performance.now()
    const reply = await createManagedStream(scope, base).catalog(value => {
      if (!isObj(value)) protocol()
      if (Object.hasOwn(value, 'ag_catalog')) {
        negotiation.onExtension()
        return projectEmployeeCatalog(value, flat, start, tick, firstRead)
      }
      // Only a known managed v1 projection can be legacy. An invalid envelope,
      // transport failure or lost extension is never permission to fall back.
      if (
        extended ||
        Object.keys(value).length !== 2 ||
        !Array.isArray(value.data) ||
        value.data.some(
          item =>
            !isObj(item) ||
            Object.keys(item).some(k => !legacyFields.includes(k)) ||
            (item.object !== undefined && item.object !== 'model') ||
            (item.owned_by !== undefined && item.owned_by !== 'managed')
        )
      )
        protocol()
      return legacy(flat, groupName, projectMetadata(value, base))
    })
    if (!reply.ok || !current(scope, flat.binding, 'chat')) throw new Problem('model')
    catalog = reply.value
  } else {
    if (extended) protocol()
    catalog = legacy(flat, groupName)
  }
  if (!advertised.includes('POST /v1/images/generations') || !lifecycle.status().images) {
    catalog.choices = { ...catalog.choices, images: [] }
    catalog.presentation.images = []
    catalog.imagePrices?.clear()
  }
  const { now, tick, limit } = lifecycle.catalogueClock()
  catalog.deadline = Math.min(
    catalog.deadline,
    limit,
    tick + (Math.min(catalog.validUntil, flat.observedAtMs + PRESENCE_CUTOFF_MS) - now)
  )
  // Only a first, in-flight Web quote may seed a display across the UTC
  // boundary. Its actual deadline still gates every admission and price.
  const seed = firstRead !== undefined && !!catalog.revision
  if (
    !(tick < limit) ||
    (!seed && !(tick < catalog.deadline)) ||
    !(now >= (catalog.metadataTime ?? catalog.observed) - 30_000) ||
    !(now >= flat.observedAtMs - 30_000 && now < flat.observedAtMs + PRESENCE_CUTOFF_MS)
  )
    protocol()
  const localExpiry = Math.floor(now + (catalog.deadline - tick))
  catalog.validUntil = Math.min(catalog.validUntil, localExpiry)
  return catalog
}

export function adoptedCatalogue(
  c: EmployeeCatalogue,
  saved: { models: { id: string }[]; images: readonly string[] }
) {
  const ids = new Set(saved.models.map(m => m.id))
  const chat = (m: { id: string }) => ids.has(m.id)
  const image = (id: string) => saved.images.includes(id)
  return {
    ...c,
    choices: { ...c.choices, chat: c.choices.chat.filter(chat), images: c.choices.images.filter(image) },
    models: c.models.filter(chat),
    presentation: {
      ...c.presentation,
      models: c.presentation.models.filter(chat),
      images: c.presentation.images.filter(m => image(m.id))
    },
    chatPrices: c.chatPrices && new Map([...c.chatPrices].filter(([id]) => ids.has(id))),
    imagePrices: c.imagePrices && new Map([...c.imagePrices].filter(([id]) => image(id)))
  }
}
export function catalogueTerms(c: EmployeeCatalogue) {
  const order = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  const rates = (prices?: Map<string, ModelPricing>) =>
    prices &&
    [...prices]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([id, p]) => [id, p.status, p.currency, p.rates.map(r => JSON.stringify(r)).sort()])
  return JSON.stringify([
    !!c.revision,
    c.choices.binding,
    c.choices.ceiling,
    [...c.choices.chat].sort(order),
    [...c.choices.images].sort(),
    c.models.map(({ label, vendor, ...m }) => m).sort(order),
    rates(c.chatPrices),
    rates(c.imagePrices)
  ])
}

export function sameCatalogue(a: EmployeeCatalogue, b: EmployeeCatalogue) {
  return sameBinding(a.choices.binding, b.choices.binding) && catalogueTerms(a) === catalogueTerms(b)
}
