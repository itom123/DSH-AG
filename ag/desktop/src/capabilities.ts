import index from './model-index.json' with { type: 'json' }
import { Problem, type Model, type Effort } from './shared.ts'

export const effortLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const fallbackWindow = 32768
export const thresholdRatio = 0.8
export type Tuning = { cap?: number; childEffort?: Effort }
export type TuningBook = Record<string, Tuning>
export function isEffort(v: unknown): v is Effort {
  return typeof v === 'string' && (effortLevels as readonly string[]).includes(v)
}
function effort(input: unknown) {
  const value =
    typeof input === 'object' && input
      ? ((input as Record<string, unknown>).effort ?? (input as Record<string, unknown>).id)
      : input
  return value === 'none' ? 'off' : isEffort(value) ? value : undefined
}
const size = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 100000000
export function capabilities(id: string, row: Record<string, unknown>): Partial<Model> {
  const hint = Object.hasOwn(index, id) ? index[id as keyof typeof index] : undefined
  const api = size(row.context_window)
    ? row.context_window
    : size(row.max_context_window)
      ? row.max_context_window
      : undefined
  const context = api ?? (size(hint?.[0]) ? hint[0] : undefined)
  const offered = row.supported_reasoning_levels ?? row.reasoning_efforts ?? row.supported_reasoning_efforts
  const declared = offered !== undefined || row.supports_reasoning === false
  const list =
    row.supports_reasoning === false
      ? []
      : Array.isArray(offered)
        ? offered
        : declared
          ? []
          : (hint?.slice(1) ?? [])
  const levels = new Set(list.map(effort))
  const defaultEffort = effort(row.default_reasoning_level ?? row.default_reasoning_effort)
  // In pi-ai the presence of an off wire value also changes what an unset
  // call sends. Only permit it when the service explicitly says it is default.
  const efforts = effortLevels.filter(
    level => levels.has(level) && (level !== 'off' || defaultEffort === 'off')
  )
  return {
    context,
    ...(size(row.max_output_tokens) ? { maxOutput: row.max_output_tokens } : {}),
    ...(context && !api ? { contextSource: 'reference' as const } : {}),
    ...(efforts.some(x => x !== 'off')
      ? {
          efforts,
          ...(!declared ? { effortSource: 'reference' as const } : {}),
          ...(defaultEffort && efforts.includes(defaultEffort) ? { defaultEffort } : {})
        }
      : {})
  }
}
export function contextSize(model?: Model) {
  const full = model?.context ?? fallbackWindow
  return model?.cap && size(model.cap) ? Math.min(model.cap, full) : full
}

// The context card offers only values derived from the model's reported or
// referenced maximum. Keep these choices stable so a selection cannot widen a
// route or introduce a model-specific arbitrary number.
export function contextPresets(model?: Model) {
  const full = model?.context ?? fallbackWindow
  const values = new Set<number>()
  for (const ratio of [0.75, 0.5, 0.25]) {
    const value = Math.floor(full * ratio)
    if (value >= 8192 && value < full && Number.isSafeInteger(value)) values.add(value)
  }
  return [...values]
}
// Mirrors the locked adapter's unconfigured route default for display.
// The actual call fits the input and may be limited further by the service.
const nativeDefault = 128000
function outputLimit(model: Model | undefined, window: number) {
  return Math.max(1, Math.min(size(model?.maxOutput) ? model.maxOutput : nativeDefault, window - 4096))
}
export function contextBudget(model?: Model, group?: readonly Model[]) {
  const window = contextSize(model)
  const output = outputLimit(model, window)
  let adaptive = !size(model?.maxOutput)
  if (!adaptive && output > Math.floor(window * thresholdRatio)) {
    let shared = output
    let smallest = model!.maxOutput!
    for (const other of group ?? []) {
      if (other.id === model!.id) continue
      if (!size(other.maxOutput)) {
        smallest = 0
        break
      }
      const w = contextSize(other)
      const n = outputLimit(other, w)
      if (n <= Math.floor(w * thresholdRatio)) continue
      smallest = Math.min(smallest, other.maxOutput)
      shared = Math.max(shared, n)
    }
    const fallback = shared <= smallest ? shared : nativeDefault
    adaptive = output === Math.min(fallback, window - 4096)
  }
  const compact = Math.floor(Math.min(window * thresholdRatio, window - (adaptive ? 0 : output)))
  return { window, output, compact, ...(adaptive ? { adaptive: true } : {}) }
}
export function pressureValue(value: unknown) {
  const v = value as { projectedTokens?: number; pressureTokens?: number; contextWindow?: number } | undefined
  const tokens = v?.projectedTokens ?? v?.pressureTokens
  return typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0 ? Math.round(tokens) : undefined
}
export function tokenNumber(n: number | undefined) {
  if (n === undefined) return '—'
  if (n < 1000) return String(n)
  const unit = n < 1e6 ? 1000 : 1e6
  return String(Math.round((n * 10) / unit) / 10) + (unit === 1000 ? 'K' : 'M')
}
export function allowedEffort(model: Model, value: unknown) {
  return value === undefined || (isEffort(value) && !!model.efforts?.includes(value))
}
export function checkedTuning(model: Model, cap: unknown, child: unknown): Tuning {
  if (cap != null && (!size(cap) || cap < 8192 || cap > (model.context ?? fallbackWindow)))
    throw new Problem('invalid')
  if (child != null && !allowedEffort(model, child)) throw new Problem('model')
  return {
    ...(typeof cap === 'number' && cap !== (model.context ?? fallbackWindow) ? { cap } : {}),
    ...(isEffort(child) ? { childEffort: child } : {})
  }
}
export function tuneModels(group: number, rows: Model[], book?: TuningBook) {
  if (!book) return rows
  return rows.map(m => {
    const pref = book[group + '/' + m.id]
    if (!pref) return m
    const max = m.context ?? fallbackWindow
    return {
      ...m,
      ...(size(pref.cap) && pref.cap >= 8192 && pref.cap < max ? { cap: pref.cap } : {}),
      ...(pref.childEffort && allowedEffort(m, pref.childEffort) ? { childEffort: pref.childEffort } : {})
    }
  })
}
