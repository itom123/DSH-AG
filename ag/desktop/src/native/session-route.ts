import { modelOptions } from '../model-options.ts'

// DSH deliberately retains a saved selection when its provider leaves the
// directory. A native <select> can then paint option 0 while its state still
// points at an unavailable provider. Only propose routes in the new grant.
type Group = { groupId: number; group: string; linked: boolean }
type Profile = {
  groups: Group[]
  defaultGroup: number
  selected: number
  model?: string
  preferred?: Record<number, string>
  modelMemory?: Record<number, { selected?: string }>
  catalogs: Record<number, { id: string }[]>
}
type Selection = { provider: string; model: string; reasoningEffort?: string }
export function suggested(profile: Profile, group: number, model?: string) {
  const list = modelOptions(profile.catalogs[group], 'tools').options
  const remembered = profile.modelMemory?.[group]?.selected
  if (!model && remembered) return list.some(m => m.id === remembered) ? remembered : ''
  return (
    [model, profile.preferred?.[group], profile.selected === group ? profile.model : undefined].find(id =>
      list.some(m => m.id === id)
    ) ??
    list[0]?.id ??
    ''
  )
}
export function sessionRoute(profile: Profile, current?: Selection | null) {
  const authorized = current && profile.groups.find(g => 'ag-' + g.groupId === current.provider)
  const target =
    authorized ||
    profile.groups.find(g => g.groupId === profile.defaultGroup) ||
    profile.groups.find(g => g.groupId === profile.selected) ||
    profile.groups[0]
  if (!target) return
  const group = target.groupId
  const known = profile.catalogs[group]
  const prior = authorized ? current?.model : undefined
  const issue =
    current && !authorized
      ? 'group'
      : authorized && !authorized.linked
        ? 'connect'
        : prior && known && !known.some(m => m.id === prior)
          ? 'model'
          : undefined
  // Preserve the exact granted route in a saved session. Suggestions are
  // offered only in an explicit picker, never sent as replacements.
  const model = prior && !issue ? prior : known ? suggested(profile, group) : (prior ?? '')
  return { group, model, name: target.group, issue }
}
type Block = { readonly reason: string }
type Blocks = {
  storeFor(id: string): {
    getSnapshot(): Block | undefined
    subscribe(notify: () => void): () => void
  }
  set(id: string, block: Block | undefined): void
}

// DSH's public per-session ComposerBlocks contract disables submission and
// keeps the model selector and draft mounted. Other extensions (e.g. a
// read-only shared session) have priority. Never clear another owner's lock.
export function holdComposer(blocks: Blocks, id: string, reason: string) {
  const state = blocks.storeFor(id)
  const own = { reason }
  const acquire = () => {
    if (state.getSnapshot() === undefined) blocks.set(id, own)
  }
  const off = state.subscribe(acquire)
  acquire()
  return () => {
    off()
    if (state.getSnapshot() === own && blocks.storeFor(id) === state) blocks.set(id, undefined)
  }
}

type Directory = {
  current: Selection | null
  pending?: Selection | null
  status: string
  routable: boolean | null
}
type ModelStore = {
  getSnapshot(): Directory
  subscribe(cb: () => void): () => void
}

// select() can report success for a superseded request. The next-turn
// projection, including the absence of an explicit effort, is authoritative.
export function applied(directory: Directory, target: Selection) {
  return (
    directory.status === 'ready' &&
    !directory.pending &&
    directory.routable === true &&
    directory.current?.provider === target.provider &&
    directory.current.model === target.model &&
    directory.current.reasoningEffort === target.reasoningEffort
  )
}

// The RPC can resolve before the Host publishes its session projection.
// Subscribe only to this particular selection. Never save preferences from
// a newer selection even when it happens to have the same model ID.
export function projected(
  models: { generation?: number; disposed?: boolean; store: ModelStore },
  generation: number | undefined,
  target: Selection
): Promise<boolean> {
  const result = () => {
    const state = models.store.getSnapshot()
    if (models.disposed || models.generation !== generation || state.status === 'error') return false
    if (applied(state, target)) return true
    if (generation === undefined || (state.routable === false && state.status === 'ready')) return false
  }
  const immediate = result()
  if (immediate !== undefined) return Promise.resolve(immediate)
  return new Promise(resolve => {
    let unsubscribe: (() => void) | undefined
    const finish = (ok: boolean) => {
      clearTimeout(timer)
      unsubscribe?.()
      resolve(ok)
    }
    const check = () => {
      const value = result()
      if (value !== undefined) finish(value)
    }
    const timer = setTimeout(() => finish(false), 8000)
    unsubscribe = models.store.subscribe(check)
    check()
  })
}

// A projection and the RPC acknowledgement may arrive in either order.
// Hold DSH's own submit path synchronously, even before the next React render.
// Loading can temporarily retain the OLD current value alongside a pending one.
export function watchSelection(store: ModelStore, blocks: Blocks, id: string, reason: string) {
  let target: Selection | undefined
  let release: (() => void) | undefined
  function sync() {
    const state = store.getSnapshot()
    if (state.pending) target = state.pending
    if (state.status === 'error' || (target && applied(state, target))) target = undefined
    if (target || state.status !== 'ready' || state.routable === null) {
      release ??= holdComposer(blocks, id, reason)
    } else if (release) {
      const unlock = release
      release = undefined
      unlock()
    }
  }
  const off = store.subscribe(sync)
  sync()
  return () => {
    off()
    release?.()
  }
}

type Input = {
  phase: string
  draft: string
  attachmentIds: unknown[]
  occurrences: unknown[]
  queue: unknown[]
}
// A fresh empty composer after narrowing consent may adopt the sole group
// explicitly chosen at sign-in. No rerouting of an actual thread, claimed
// command, queued turn, unfinished draft, child, or a removed model.
export function blankDefault(
  profile: Profile,
  route: ReturnType<typeof sessionRoute>,
  directory: { status: string; routable: boolean | null; current: Selection | null; pending: unknown },
  session: { blank: boolean; running?: boolean; parentSessionId?: string } | undefined,
  input: Input | undefined,
  child: boolean
) {
  if (
    !route ||
    route.issue !== 'group' ||
    !route.model ||
    profile.groups.length !== 1 ||
    !profile.groups[0].linked ||
    route.group !== profile.selected ||
    route.model !== profile.model ||
    route.group !== profile.defaultGroup ||
    directory.status !== 'ready' ||
    directory.routable !== false ||
    directory.pending ||
    !directory.current ||
    !/^ag-[1-9]\d*$/.test(directory.current.provider) ||
    session?.blank !== true ||
    session.running ||
    session.parentSessionId ||
    child ||
    input?.phase !== 'plain' ||
    input.draft !== '' ||
    input.attachmentIds?.length !== 0 ||
    input.occurrences?.length !== 0 ||
    input.queue?.length !== 0
  )
    return
  return { provider: 'ag-' + route.group, model: route.model }
}
