import { modelOptions } from './model-options.ts'
import type { CommandGraph, Model, Wallet } from './shared.ts'

export type ModelRoute = { provider: string; model: string }
export type DiagramRoute = ModelRoute & { group: string }
type Choices = { enabled: boolean; allowedModels: ModelRoute[]; defaultModel?: ModelRoute }
type Snapshot = {
  status: string
  writable: boolean
  revision?: number
  value?: Choices
}
// DSH's ConfigFormController supplies the authoritative host revision. The
// AG panel has no preferences file and never sets the plugin's default route.
type ModelForm = {
  getSnapshot: () => Snapshot
  subscribe: (changed: () => void) => () => void
  mutate: (
    ops: { op: 'set'; path: string[]; value: boolean | ModelRoute[] }[],
    revision: number
  ) => Promise<boolean>
}
const pair = (r: ModelRoute) => ({ provider: r.provider, model: r.model })
export const routeKey = (r: ModelRoute) => JSON.stringify([r.provider, r.model])
const clean = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && !/[\u0000-\u001f\u007f]/.test(s)
const valid = (r: ModelRoute) => !!r && clean(r.provider) && clean(r.model)
const exact = (value?: Choices) =>
  value &&
  typeof value.enabled === 'boolean' &&
  Array.isArray(value.allowedModels) &&
  value.allowedModels.every(valid) &&
  new Set(value.allowedModels.map(routeKey)).size === value.allowedModels.length &&
  (value.defaultModel === undefined || valid(value.defaultModel))
    ? {
        enabled: value.enabled,
        allowedModels: value.allowedModels.map(pair),
        defaultModel: value.defaultModel && pair(value.defaultModel)
      }
    : undefined

type Group = Wallet & { linked?: boolean; paused?: boolean; stale?: boolean }

// An explicit selection may refer to a group that has no top-level step.
// Merely opening this list must never connect or bind a wallet.
export function delegateOptions(
  groups: Group[],
  catalogs: Record<number, Model[]>,
  locale: 'en' | 'zh' = 'en'
) {
  return groups.flatMap(({ groupId: wallet, group, linked, paused, stale }) => {
    if (!Number.isSafeInteger(wallet) || wallet <= 0 || !linked || paused || stale) return []
    return modelOptions(catalogs[wallet], 'graph', undefined, locale).options.map(
      ({ id: model, name, vendor, vendorId, detail }) => ({
        wallet,
        provider: 'ag-' + wallet,
        group,
        model,
        name,
        vendor,
        ...(vendorId && { vendorId }),
        ...(detail && { detail })
      })
    )
  })
}

// Restored templates are untrusted. Do not offer disconnected or retired
// routes, or enable a group with no second model the child can switch to.
export function diagramRoutes(
  graph: CommandGraph,
  groups: Group[],
  catalogs: Record<number, Model[]>
): DiagramRoute[] {
  const ready = new Map<number, { group: string; ids: Set<string>; models: Set<string> }>()
  for (const { groupId, group, linked, paused, stale } of groups) {
    if (
      linked === false ||
      paused ||
      stale ||
      !Number.isSafeInteger(groupId) ||
      groupId <= 0 ||
      !catalogs[groupId]?.length
    )
      continue
    const ids = new Set(modelOptions(catalogs[groupId], 'graph').options.map(m => m.id))
    ready.set(groupId, { group, ids, models: new Set() })
  }
  for (const { wallet, model } of graph.nodes) {
    const bucket = ready.get(wallet)
    if (bucket?.ids.has(model) && clean(model)) bucket.models.add(model)
  }
  return [...ready].flatMap(([id, { group, models }]) =>
    models.size < 2 ? [] : [...models].map(model => ({ provider: 'ag-' + id, group, model }))
  )
}
export function additions(current: Choices, selected: ModelRoute[]) {
  const pending = new Map(selected.map(r => [routeKey(r), pair(r)]))
  const dormant = !current.enabled && current.allowedModels.some(r => !pending.has(routeKey(r)))
  for (const r of current.allowedModels) pending.delete(routeKey(r))
  return { dormant, routes: [...pending.values()] }
}

export function modelAdapter(form: ModelForm) {
  let busy = false
  let undo: { revision: number; before: Choices } | undefined
  const listeners = new Set<() => void>()
  function read() {
    const snapshot = form.getSnapshot()
    const value =
      snapshot.status === 'ready' && Number.isSafeInteger(snapshot.revision)
        ? exact(snapshot.value)
        : undefined
    return {
      value,
      revision: snapshot.revision,
      writable: !!value && snapshot.writable,
      busy,
      canUndo: !!value && !!undo && undo.revision === snapshot.revision
    }
  }
  function changed() {
    if (undo && !read().canUndo) undo = undefined
    for (const notify of listeners) notify()
  }
  const unsubscribe = form.subscribe(changed)
  async function apply(revision: number, selected?: ModelRoute[]) {
    const now = read()
    if (busy || !now.writable || !now.value || revision !== now.revision) return false
    const before = now.value
    let desired: Choices
    if (selected) {
      if (!selected.length || !selected.every(r => valid(r) && /^ag-[1-9]\d*$/.test(r.provider))) return false
      const { dormant, routes } = additions(before, selected)
      if (dormant || (before.enabled && !routes.length)) return false
      desired = { ...before, enabled: true, allowedModels: [...before.allowedModels, ...routes] }
    } else {
      if (!now.canUndo || !undo) return false
      desired = undo.before
    }
    busy = true
    try {
      changed()
      const ok = await form.mutate(
        [
          { op: 'set', path: ['enabled'], value: desired.enabled },
          { op: 'set', path: ['allowedModels'], value: desired.allowedModels.map(pair) }
        ],
        revision
      )
      const result = read()
      if (
        !ok ||
        result.revision === undefined ||
        result.revision === revision ||
        JSON.stringify(result.value) !== JSON.stringify(desired)
      )
        return false
      undo = selected ? { revision: result.revision, before } : undefined
      return true
    } catch {
      return false
    } finally {
      busy = false
      changed()
    }
  }
  return {
    read,
    watch: (cb: () => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    apply,
    dispose: () => {
      unsubscribe()
      listeners.clear()
      undo = undefined
    }
  }
}
export type ModelPermissions = ReturnType<typeof modelAdapter>
