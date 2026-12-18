import { isEffort, type Tuning, type TuningBook } from '../capabilities.ts'
import { modelPolicy } from '../model-policy.ts'
import { Problem, type Effort, type Model, type Wallet } from '../shared.ts'
import { checksum } from './files.ts'

type Display = Pick<Model, 'id' | 'label' | 'vendor' | 'vendorId'>
type Choice = Tuning & { id: string; effort?: Effort | null }
export type ModelMemory = {
  models: Display[]
  preferences: Choice[]
  favourites?: string[]
  selected?: string
  category?: string
}
export type SavedModels = ModelMemory & { images: string[]; known?: string[]; defaultModel?: string }
export type Remember = Record<string, unknown>

// LocalStore already partitions by deployment and account. A grant can
// replace the key in the same group. Neither a token nor a pairing code
// participates in this index. Never send this index to a renderer.
export function personalScope(owner: string, device: string | undefined, wallet?: Wallet) {
  if (!wallet?.keyId || !owner) return
  return checksum(
    JSON.stringify(['model-v1', 'personal', owner, device, wallet.groupId, wallet.keyId, wallet.platform])
  )
}
const text = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 255 && !/[\p{Cc}\p{Cf}]/u.test(v)
function display({ id, label, vendor, vendorId }: Display): Display {
  return {
    id,
    ...(text(label) && { label }),
    ...(text(vendor) && { vendor }),
    ...(text(vendorId) && { vendorId })
  }
}
export function savedModels(value: unknown): SavedModels | undefined {
  const v = value as SavedModels | undefined
  if (
    !v ||
    !Array.isArray(v.models) ||
    !Array.isArray(v.preferences) ||
    !Array.isArray(v.images) ||
    v.models.length > 4096 ||
    v.preferences.length > 4096 ||
    v.images.length > 4096
  )
    return
  const preferences = v.preferences
    .filter(p => text(p?.id))
    .map(({ id, cap, childEffort, effort }) => ({
      id,
      ...(Number.isSafeInteger(cap) && cap! >= 8192 && { cap }),
      ...(isEffort(childEffort) && { childEffort }),
      ...((effort === null || isEffort(effort)) && { effort })
    }))
  return {
    preferences,
    ...(Array.isArray(v.favourites) && {
      favourites: [...new Set(v.favourites.filter(text))].slice(0, 4096)
    }),
    ...(text(v.selected) && { selected: v.selected }),
    ...(text(v.defaultModel) && { defaultModel: v.defaultModel }),
    ...(text(v.category) && { category: v.category }),
    models: v.models.filter(m => text(m?.id)).map(display),
    ...(Array.isArray(v.known) && { known: v.known.filter(text).slice(0, 4096) }),
    images: v.images.filter(text)
  }
}
export function observe(saved: SavedModels | undefined, rows: readonly Model[], images: readonly string[]) {
  const known = [...new Set([...rows.map(m => m.id), ...(saved?.known ?? [])])].slice(0, 4096)
  return {
    ...saved,
    models: rows.map(display),
    known,
    images: [...images],
    preferences: saved?.preferences ?? []
  }
}
export function visibleMemory({
  images: _images,
  known: _known,
  defaultModel: _defaultModel,
  ...view
}: SavedModels) {
  const ids = new Set(view.models.filter(m => !modelPolicy(m.id).hidden).map(m => m.id))
  return structuredClone({ ...view, favourites: (view.favourites ?? []).filter(id => ids.has(id)) })
}
export function tuningBook(group: number, saved?: SavedModels): TuningBook {
  return Object.fromEntries((saved?.preferences ?? []).map(p => [group + '/' + p.id, p]))
}
export function remember(saved: SavedModels, rows: readonly Model[], input: Remember, tuning?: Tuning) {
  const m = rows.find(row => row.id === input.model)
  if (!m || modelPolicy(m.id).hidden) throw new Problem('model')
  if ('favourite' in input) {
    if (typeof input.favourite !== 'boolean' || 'effort' in input || 'category' in input || tuning)
      throw new Problem('invalid')
    const favourites = new Set(saved.favourites)
    if (input.favourite) favourites.add(m.id)
    else favourites.delete(m.id)
    if (favourites.size > 4096) throw new Problem('limit')
    return { ...saved, favourites: [...favourites] }
  }
  const { effort, category } = input
  if (effort !== undefined && effort !== null && (!isEffort(effort) || !m.efforts?.includes(effort)))
    throw new Problem('model')
  if (category !== undefined && category !== null && (!text(category) || m.vendorId !== category))
    throw new Problem('model')
  const next = structuredClone(saved)
  if (!tuning) next.selected = m.id
  if (category === null) delete next.category
  else if (text(category)) next.category = category
  if (tuning || effort !== undefined) {
    let pref = next.preferences.find(p => p.id === m.id)
    if (!pref) {
      if (next.preferences.length >= 4096) throw new Problem('limit')
      next.preferences.push((pref = { id: m.id }))
    }
    if (tuning) {
      delete pref.cap
      delete pref.childEffort
      Object.assign(pref, tuning)
    }
    if (effort === null || isEffort(effort)) pref.effort = effort
  }
  return next
}
