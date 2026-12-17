import type { EmployeeView, DeviceAction, DeviceCommand } from '../../managed-desktop.ts'
import { Problem } from '../../shared.ts'
import { modelOptions } from '../../model-options.ts'
import { acceptsAction, acceptsInput } from '../../managed-desktop.ts'
import { deviceView, type Entry } from '../../ui/managed/view.ts'
import {
  readQuota,
  type ManagedClient,
  type SessionView,
  type LifecycleOptions,
  type PairingInput,
  type SessionBinding
} from './index.ts'
import { collectClientState } from './bench.ts'
import { EmployeeRoute } from './route.ts'
import { adoptedCatalogue, employeeCatalogue, sameCatalogue, stillPermitted, type EmployeeCatalogue } from './catalogue.ts'
import { isPlainObject, PRESENCE_CUTOFF_MS } from './contract.ts'
import type { Scope } from './stream/index.ts'
import { sameBinding } from './stream/models.ts'
import { contradicts, type Claims } from '../route-contract.ts'
import { observe, remember, savedModels, visibleMemory, type Remember, type SavedModels } from '../model-memory.ts'
import type { LocalStore } from '../storage.ts'
import { allowance, type Allowance } from './allowance.ts'
import { workspace } from '../files.ts'
import { admitSelection } from '../../../runtime/native-safeguards/selection.mjs'

type Ports = {
  workspaceRoots?: readonly string[]
  store?: Pick<LocalStore, 'modelMemory' | 'saveModelMemory' | 'employeeHistory' | 'last' | 'folder'>
  language?(): 'zh' | 'en'
  create(hooks: Pick<LifecycleOptions, 'engine' | 'onStatus' | 'preserveHistory'>): ManagedClient
  installation: Omit<PairingInput, 'invitation'>
  publish(view: EmployeeView): void
  choose(previous?: string): Promise<string | undefined>
  show(
    route: EmployeeRoute,
    binding: SessionBinding,
    path: string,
    model: string,
    exited: () => void
  ): Promise<void>
  hide(): void
  close(): Promise<void>
}

type Session = {
  scope: Scope
  abort: AbortController
  binding: SessionBinding
  view: SessionView
  catalogue?: EmployeeCatalogue
  claims?: Claims
  quota?: EmployeeView['quota']
  allowance?: Allowance
  history?: string
  historyConflict?: boolean
  blocked?: boolean
  folder?: string
  sequence: number
  refresh?: { sync: boolean; stop: AbortController; result: Promise<boolean> }
  expiry?: () => void
  saved?: SavedModels
  persisted?: SavedModels
  restoring?: Promise<void>
  saving?: Promise<void>
  syncing?: Promise<boolean>
  observed?: number
  metadataTime?: number
  reading?: Promise<void>
  route?: AbortController
  connection?: EmployeeRoute
  model?: string
  visible?: boolean
}
const safeLabel = (value: string) =>
  /^[\p{L}\p{M}\p{N} ’'·-]{1,100}$/u.test(value) && !/[a-z0-9-]{32}|\d{8}/i.test(value) ? value : ''

// No personal store, login, delivery ledger, usage endpoint or fallback. A
// callback from a previous binding cannot publish even for the same employee.
export class ManagedDesktop {
  readonly client: ManagedClient
  readonly #ports: Ports
  readonly #workspaceRoots: readonly string[] | undefined
  #session?: Session
  #generation = 0
  #revision = 0
  #phase = ''
  #problem: EmployeeView['problem'] = null
  #pending?: { op: DeviceCommand }
  #drain = Promise.resolve()
  #closed = false
  // Negotiation is local to this client and its one immutable origin.
  #extended = false
  #historyUnavailable = false
  #inputEpoch = 0
  constructor(ports: Ports) {
    this.#ports = ports
    this.#workspaceRoots = ports.workspaceRoots && Object.freeze([...ports.workspaceRoots])
    this.client = ports.create({
      preserveHistory: async previous => {
        try {
          await ports.store?.employeeHistory(previous.employeeId, previous)
        } catch (error) {
          this.#historyUnavailable = true
          throw error
        }
      },
      engine: { gate: () => this.#gate(), open: (view, reason) => this.#open(view, reason) },
      onStatus: () => this.#publish()
    })
  }
  get lifecycle() {
    return this.client.lifecycle
  }
  async start() {
    await this.lifecycle.start()
    this.#publish()
  }
  suspend(screenLocked = false) {
    // Drop any partially typed credential even if the phase stays signed out.
    ++this.#generation
    ++this.#inputEpoch
    this.lifecycle.suspend(screenLocked)
    this.#publish()
  }
  resume() {
    this.lifecycle.resume()
    if (this.lifecycle.status().retirement) void this.lifecycle.flushRetirement()
  }
  #publish() {
    if (!this.#closed) this.#ports.publish(this.snapshot())
  }
  snapshot(): EmployeeView {
    const status = this.lifecycle.status()
    const s = this.#session
    const active = s && this.#live(s) ? s : undefined
    const key = [status.phase, status.device?.id, status.request?.matchingCode, status.retirement?.kind].join(
      '/'
    )
    if (this.#phase !== key) {
      this.#phase = key
      ++this.#generation
    }
    // No server-supplied label crosses while locked. No personal finance
    // projection exists even during bootstrap or after a failed negotiation.
    if (status.employee) status.employee.name = active ? safeLabel(status.employee.name) : ''
    if (status.device) status.device.alias = active ? safeLabel(status.device.alias) : ''
    if (status.group) status.group.name = ''
    const now = this.lifecycle.displayTime()
    const q = active?.quota
    const catalogue = active && this.#currentCatalogue(active)
    const retained = active?.catalogue
    return {
      revision: ++this.#revision,
      generation: this.#generation,
      inputEpoch: this.#inputEpoch,
      status,
      now,
      busy: this.#pending?.op ?? null,
      canReplace: this.lifecycle.canReplace,
      quota: q && now >= q.fetchedAt && now - q.fetchedAt < 180000 ? q : null,
      ...(active?.allowance && now >= active.allowance.observedAtMs - 30000 &&
        now - active.allowance.observedAtMs < 180000 && { allowance: structuredClone(active.allowance) }),
      models: retained?.models.map(m => m.id) ?? [],
      ...(retained ? { catalog: {
        groupName: retained.presentation.groupName,
        models: catalogue ? structuredClone(catalogue.presentation.models) :
          retained.models.map(({ id, label, vendor, vendorId, route }) => ({ id, label, vendor, vendorId, route }))
      } } : {}),
      folder: !!active?.folder,
      selected: active?.model ?? active?.saved?.selected,
      routeActive: !!active?.route,
      workspace: active?.visible === true,
      problem: this.#historyUnavailable || active?.blocked || active?.historyConflict ? 'history' : this.#problem
    }
  }
  #live(s: Session) {
    return (
      !this.#closed &&
      this.#session === s &&
      !s.abort.signal.aborted &&
      sameBinding(s.binding, this.lifecycle.binding())
    )
  }
  #language() {
    return this.#ports.language?.() ?? 'zh'
  }
  #fresh(c: EmployeeCatalogue) {
    const { now, tick, limit } = this.lifecycle.catalogueClock()
    return tick < Math.min(limit, c.deadline) && now < c.validUntil &&
      now >= c.observed - 30_000 && now < c.observed + PRESENCE_CUTOFF_MS &&
      (c.metadataTime === undefined || now >= c.metadataTime - 30_000)
  }
  #currentCatalogue(s: Session) {
    const c = s.catalogue
    return c && this.#fresh(c) ? c : undefined
  }
  #withdraw(s: Session) {
    s.expiry?.()
    s.expiry = undefined
    if (!s.catalogue) return
    s.catalogue = undefined
    ++this.#generation
    s.connection?.catalogChanged()
  }
  #retire(s: Session) {
    s.visible = false
    s.model = undefined
    const connection = s.connection
    s.connection = undefined
    const route = s.route
    s.route = undefined
    if (!route) return
    route.abort()
    try {
      this.#ports.hide()
    } catch {
      /* The window may already have closed. */
    }
    const stopping = collectClientState(connection, () => this.#ports.close())
    this.#drain = Promise.allSettled([this.#drain, stopping]).then(results => {
      if (results.some(r => r.status === 'rejected')) throw Error('Workspace shutdown failed')
    })
    void this.#drain.catch(() => {})
  }
  #gate() {
    ++this.#generation
    const s = this.#session
    this.#session = undefined
    this.#problem = null
    if (s) {
      s.expiry?.()
      s.abort.abort()
      this.#retire(s)
    }
  }
  #open(view: SessionView, reason?: 'policy') {
    const previous = this.#session
    if (reason === 'policy' && previous && this.#live(previous)) {
      previous.view = view
      // Identity, security epoch and image permission changes take the
      // separate gate below. A rename alone cannot retire an active turn.
      this.#publish()
      void this.refreshViews(true)
      return
    }
    this.#gate()
    const binding = this.lifecycle.binding()
    if (!binding || this.#closed) return
    const abort = new AbortController()
    const s: Session = {
      abort,
      binding,
      view,
      sequence: 0,
      scope: {
        controller: this.lifecycle,
        signal: abort.signal,
        revalidate: async ({ code }) => {
          if (!this.#live(s)) return
          if (code === 'MANAGED_LIMIT_REACHED') await this.#quota(s)
          else await this.lifecycle.revalidate()
        }
      }
    }
    this.#session = s
    const store = this.#ports.store
    // Use only the initial signed allowance of this authenticated session.
    // Later balance updates cannot switch a mounted workspace or its owner.
    let locator: string | undefined
    const opening = this.#quota(s, value => { locator = value })
    if (store) {
      s.restoring = this.#drain.then(async () => {
        if (!this.#live(s)) return
        const key = await store.employeeHistory(binding.employeeId, undefined, {
          current: () => this.#live(s),
          locator: async () => { await opening; return locator },
          conflict: () => {
            if (!this.#live(s)) return
            s.historyConflict = true
            this.#publish()
          }
        })
        if (!this.#live(s)) return
        const [data, folder] = await Promise.all([store.modelMemory(key), store.last(key)])
        if (!this.#live(s)) return
        s.history = key
        s.persisted = s.saved = savedModels(data)
        if (folder) {
          const verified = await admitSelection(this.#workspaceRoots, folder, s.abort.signal)
            .then(path => workspace(path)).catch(() => undefined)
          if (this.#live(s) && !s.folder) s.folder = verified
        }
      }).catch(() => {
        if (this.#live(s)) {
          s.blocked = true
          this.#problem = 'history'
          this.#publish()
        }
      }).finally(() => { s.restoring = undefined })
    }
    void this.#load(s)
  }
  #save(s: Session, current: () => boolean, edit?: Remember) {
    const store = this.#ports.store
    const valid = () => this.#live(s) && current()
    const write = (s.saving ?? Promise.resolve()).then(async () => {
      if (!valid() || !s.saved || !s.catalogue) throw new Problem('catalogChanged')
      // Apply edits in order against the latest observed membership. Only
      // a successful write can make a repeated choice a local no-op.
      const prior = s.saved
      const value = edit ? remember(prior, s.catalogue.models, edit) : prior
      if (store && JSON.stringify(value) !== JSON.stringify(s.persisted)) {
        if (!s.history) throw new Problem('storage')
        await store.saveModelMemory(s.history, value, valid)
        s.persisted = value
      }
      if (!valid() || !s.catalogue) throw new Problem('catalogChanged')
      if (edit) s.saved = prior === s.saved ? value : remember(s.saved, s.catalogue.models, edit)
    })
    s.saving = write.catch(() => {})
    return write
  }
  #remember(s: Session, arg: Remember, current: () => boolean) {
    if (!s.saved || !s.catalogue || !current()) throw Error('No active catalogue')
    return this.#save(s, current, arg)
  }
  #sync(s: Session) {
    return s.syncing ??= this.#load(s, false, true)
      .finally(() => { s.syncing = undefined })
  }
  #load(s: Session, force = false, sync = false): Promise<boolean> {
    if (!this.#live(s) || s.blocked) return Promise.resolve(false)
    if (s.restoring) return s.restoring.then(() => this.#load(s, force, sync))
    if (!force && s.refresh) {
      if (sync && !s.refresh.sync) return s.refresh.result.then(() => this.#load(s, false, true))
      return s.refresh.result
    }
    const language = this.#language()
    const firstRead = !s.catalogue && !s.connection
    const sequence = ++s.sequence
    s.refresh?.stop.abort()
    const stop = new AbortController()
    const signal = AbortSignal.any([s.abort.signal, stop.signal])
    const owns = () => !signal.aborted && sequence === s.sequence && this.#live(s)
    const group = safeLabel(this.lifecycle.status().group?.name ?? s.view.groupName) || 'AG_>'
    const result = employeeCatalogue(this.client, { ...s.scope, signal, language }, {
      groupName: group,
      extended: this.#extended,
      firstRead,
      onExtension: () => {
        // Even a malformed extension prevents a later silent downgrade.
        if (owns()) this.#extended = true
      },
      onDevice: flat => {
        const now = this.lifecycle.displayTime()
        if (!owns() || flat.observedAtMs < (s.observed ?? 0) ||
            !(now >= flat.observedAtMs - 30_000 && now < flat.observedAtMs + PRESENCE_CUTOFF_MS))
          throw Error()
        s.observed = flat.observedAtMs
        // A signed restriction takes effect before waiting for the second GET.
        if (s.catalogue && !stillPermitted(s.catalogue, flat)) {
          this.#withdraw(s)
          this.#publish()
        }
      }
    })
      .then(c => {
        if (!owns()) return false
        if (c.claims && contradicts(s.claims, c.claims)) {
          this.#withdraw(s)
          throw new Problem('protocol')
        }
        if (!sameBinding(s.binding, c.choices.binding) || (!this.#fresh(c) && !(firstRead && c.revision)) ||
            c.observed < (s.observed ?? 0) || (c.metadataTime ?? 0) < (s.metadataTime ?? 0)) throw Error()
        if (s.saved && !sync) c = adoptedCatalogue(c, {
          models: s.saved.known?.map(id => ({ id })) ?? s.saved.models, images: s.saved.images
        })
        const previous = s.catalogue
        const changed = !previous || !sameCatalogue(previous, c)
        const addition = previous && sameCatalogue(previous,
          adoptedCatalogue(c, { models: previous.models, images: previous.choices.images }))
        s.expiry?.()
        s.observed = c.observed
        s.metadataTime = c.metadataTime
        s.claims = c.claims
        s.catalogue = c
        s.saved = observe(s.saved, c.models, c.choices.images)
        void this.#save(s, () => this.#live(s)).catch(() => {})
        const clock = this.lifecycle.catalogueClock()
        const remaining = Math.min(c.deadline - clock.tick, c.validUntil - clock.now, clock.limit - clock.tick)
        s.expiry = remaining <= 0 ? undefined : this.lifecycle.onCatalogueExpiry(remaining, () => {
          if (s.catalogue !== c || !this.#live(s)) return
          s.connection?.catalogChanged(true)
          this.#publish()
        })
        if (this.#problem === 'catalogue') this.#problem = null
        if (changed) {
          ++this.#generation
          // Legacy Hosts have no live directory. Preserve accepted replies even
          // there, but never reopen a removed selection or pick a replacement.
          if (!c.revision && s.model && !c.models.some(m => m.id === s.model) && !s.connection?.delivering)
            this.#retire(s)
          else s.connection?.catalogChanged(false, addition)
        } else {
          s.connection?.catalogChanged(true)
        }
        return true
      })
      .catch(() => {
        if (!owns()) return false
        this.#problem = 'catalogue'
        // A failed check cannot reopen old prices. An aged display has
        // no dispatch authority to withdraw and remains useful offline.
        if (!sync && this.#currentCatalogue(s)) this.#withdraw(s)
        return false
      })
      .finally(() => {
        if (s.sequence !== sequence) return
        s.refresh = undefined
        if (this.#live(s)) this.#publish()
      })
    s.refresh = { sync, stop, result }
    return result
  }
  refreshCatalog() {
    const s = this.#session
    if (!s || !this.#live(s)) return
    return this.#load(s)
  }
  #quota(s: Session, locate?: (id: string) => void) {
    if (!this.#live(s)) return
    if (this.lifecycle.deviceKeys) {
      s.quota = null
      return (s.reading ??= this.lifecycle.readDevice('allowance', s.abort.signal).then(result => {
        if (!this.#live(s)) return
        const value = result.ok && sameBinding(result.binding, s.binding) && allowance(result.json, s.binding)
        const now = this.lifecycle.displayTime()
        if (value && value.observedAtMs <= now + 30000 && now - value.observedAtMs < 180000 &&
            (!s.allowance || value.observedAtMs >= s.allowance.observedAtMs)) {
          s.allowance = value
          if (result.ok && isPlainObject(result.json) && typeof result.json.history_locator_v1 === 'string')
            locate?.(result.json.history_locator_v1)
        }
      }).finally(() => {
        s.reading = undefined
        if (this.#live(s)) this.#publish()
      }))
    }
    s.allowance = undefined
    if (!this.client.wire.quotaAdvertised()) {
      s.quota = null
      return
    }
    return (s.reading ??= readQuota(this.lifecycle)
      .then(result => {
        if (!this.#live(s)) return
        const now = this.lifecycle.displayTime()
        if (
          !result.ok ||
          !sameBinding(s.binding, result.value.binding) ||
          !Number.isFinite(now) ||
          result.value.observedAtMs > now + 30000 ||
          now - result.value.observedAtMs >= 180000 ||
          (s.quota && result.value.observedAtMs < s.quota.value.observedAtMs)
        ) {
          s.quota = null
          return
        }
        s.quota = {
          current: s.binding,
          value: result.value,
          fetchedAt: Math.min(now, result.value.observedAtMs)
        }
      })
      .catch(() => {
        s.quota = null
      })
      .finally(() => {
        s.reading = undefined
        if (this.#live(s)) this.#publish()
      }))
  }
  refreshViews(force = false) {
    const s = this.#session
    if (s) return Promise.all([this.#load(s, force), this.#quota(s)])
  }
  afterUsage() {
    const s = this.#session
    if (s) return this.#quota(s)
  }
  async #workspace(s: Session, model: string) {
    if (s.catalogue && !this.#currentCatalogue(s)) await this.#load(s)
    const c = this.#currentCatalogue(s)
    if (!s.folder || !c?.models.some(m => m.id === model)) return
    if (!c.revision || !modelOptions(c.models, 'tools').options.some(m => m.id === model))
      throw new Problem('model')
    if (s.route && model !== s.model) {
      // A removed selection stays visibly unselected. Only a deliberate new
      // choice can replace it, and never while the old route is delivering.
      if (c.models.some(m => m.id === s.model) || s.connection?.delivering) return
      this.#retire(s)
    }
    await this.#drain
    if (!this.#live(s) || c !== this.#currentCatalogue(s)) return
    const folder = s.folder
    await admitSelection(this.#workspaceRoots, folder, s.abort.signal)
    if (!this.#live(s) || s.folder !== folder || c !== this.#currentCatalogue(s)) return
    const route = (s.route ??= new AbortController())
    s.model = model
    // Catalogue expiry gates admission. Only session/workspace retirement
    // cancels an authenticated response that has already been accepted.
    const connection = (s.connection ??= new EmployeeRoute(
      { ...s.scope, signal: AbortSignal.any([s.abort.signal, route.signal]) },
      s.binding,
      {
        history: s.history,
        read: () => this.#live(s) && s.route === route ? this.#currentCatalogue(s) : undefined,
        retained: () => this.#live(s) && s.route === route ? s.catalogue : undefined,
        memory: () => s.saved && s.catalogue && this.#live(s) ? visibleMemory(s.saved) : undefined,
        remember: (arg, current) => this.#remember(s, arg, current),
        sync: async () => { if (!await this.#sync(s)) throw new Problem('model') },
        refresh: async () => { if (!await this.#load(s)) throw new Problem('model') },
        fresh: approved => this.#fresh(approved)
      }
    ))
    const exited = () => {
      if (this.#live(s) && s.route === route) {
        this.#retire(s)
        this.#problem = 'workspace'
        this.#publish()
      }
    }
    try {
      await this.#ports.show(connection, s.binding, s.folder, model, exited)
      if (s.saved && this.#live(s) && s.route === route)
        await this.#remember(s, { model }, () => s.route === route).catch(() => {})
      if (this.#live(s) && !route.signal.aborted) s.visible = true
    } catch {
      exited()
    }
  }
  async #run(op: DeviceCommand, task: () => unknown) {
    const pending = (this.#pending = { op })
    this.#problem = null
    this.#publish()
    try {
      await task()
    } catch {
      if (this.#pending === pending) this.#problem = 'unavailable'
    } finally {
      if (this.#pending === pending) this.#pending = undefined
      this.#publish()
    }
    return this.snapshot()
  }
  async secret(generation: number, op: Entry, value: string) {
    const snapshot = this.snapshot()
    if (
      this.#closed ||
      this.#pending ||
      snapshot.generation !== generation ||
      !acceptsInput(generation, op, value) ||
      (deviceView(snapshot.status, 'en', snapshot.now).entry !== op &&
        !(op === 'startPairing' && snapshot.canReplace))
    )
      return snapshot
    return this.#run(op, () =>
      op === 'startPairing'
        ? this.lifecycle.startPairing({ ...this.#ports.installation, invitation: value })
        : this.lifecycle[op](value)
    )
  }
  async action(generation: number, op: DeviceAction, model?: string) {
    const snapshot = this.snapshot()
    if (this.#closed || snapshot.generation !== generation || !acceptsAction(generation, op, model))
      return snapshot
    const view = deviceView(snapshot.status, 'en', snapshot.now)
    const l = this.lifecycle
    if (op === 'cancelSignIn' && this.#pending?.op === 'signIn') l.cancelSignIn()
    else if ((op === 'cancelPairing' || op === 'cancelPinReset') && view.cancel === op) l[op]()
    else if (
      ((op === 'lock' || op === 'signOut') && view.canEnd) ||
      (op === 'disconnect' && view.canDisconnect)
    )
      return this.#run(op, () => l[op]())
    else if (this.#pending) return snapshot
    else if ((op === 'requestPinReset' && view.canReset) || (op === 'flushRetirement' && view.retry))
      return this.#run(op, () => l[op]())
    else if (op === 'refresh')
      return this.#run(op, async () => {
        await l.revalidate()
        await this.refreshViews(true)
      })
    else {
      const s = this.#session
      if (!s || !this.#live(s)) return snapshot
      if (op === 'catalog') {
        await this.#sync(s)
        return this.snapshot()
      }
      if (op === 'refreshQuota') return this.#run(op, () => this.#quota(s))
      if (op === 'device') {
        this.#ports.hide()
        s.visible = false
      }
      if (op === 'choose')
        return this.#run(op, async () => {
          await s.restoring
          if (!this.#live(s) || s.blocked) return
          const path = await this.#ports.choose(s.folder)
          if (path && this.#live(s) && path !== s.folder) {
            await admitSelection(this.#workspaceRoots, path, s.abort.signal)
            if (!this.#live(s) || s.blocked) return
            if (s.history) await this.#ports.store?.folder(s.history, path)
            if (!this.#live(s)) return
            this.#retire(s)
            s.folder = path
          }
        })
      if (op === 'workspace' && model) return this.#run(op, () => this.#workspace(s, model))
    }
    this.#publish()
    return this.snapshot()
  }
  async dispose() {
    this.#closed = true
    this.lifecycle.dispose()
    const [host, storage] = await Promise.allSettled([this.#drain, this.lifecycle.storageSettled()] as const)
    if (host.status === 'rejected' || storage.status === 'rejected' || !storage.value)
      throw Error('Managed shutdown failed')
  }
}
