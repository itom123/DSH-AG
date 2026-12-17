import { modelOptions } from '../model-options.ts'
import { admitSelection } from '../../runtime/native-safeguards/selection.mjs'
import { tr } from '../i18n.ts'
import { randomUUID } from 'node:crypto'
import { basename, dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  initial,
  issue,
  Problem,
  type Action,
  type DeliveryDecision,
  type Issue,
  type Usage,
  type Model,
  type Snapshot,
  type SessionPreferences,
  type Task,
  type Turn,
  type Theme
} from '../shared.ts'
import type { NativeConfig } from './native.ts'
import { checkedRoutes } from '../routing.ts'
import { permission, validPermission } from '../workspace.ts'
import { rootStamp } from './workspace.ts'
import { Decisions, finishOperations } from './decisions.ts'
import { requestedDocument } from '../document.ts'
import { taskHistory, type HistoryRoute } from '../task-history.ts'
import { exportableBody } from './answer.ts'
import { Connection, revoke, allowedWallets, grantOf, request, type Session } from './client.ts'
import { priceText, routeModel } from './catalog.ts'
import { observe, personalScope, remember, savedModels, tuningBook, visibleMemory,
  type Remember, type SavedModels } from './model-memory.ts'
import { validRemark, type Installation } from './installation.ts'
import { exchangeTiming, pairPersonal } from './pair.ts'
import { DeliveryController, sameRecord, type DeliveryTiming } from './delivery.ts'
import { parseRecord, type DeliveryRecord } from './delivery-protocol.ts'
import { checkReplacement, renewalIssue, renewalTiming, retirable } from './renewal.ts'
import { checksum, attach, draft, safeName, saveNew, verified, workspace, type Block, type Input } from './files.ts'
import { execute, checkRequestBytes, type Options, type Runtime } from './engine.ts'
import { interruptWorkflow, planWorkflow, workflowCeiling } from '../workflow.ts'
import { runWorkflow, validateModels } from './workflow.ts'
import { sdkTuning } from './sdk-model.ts'
import { checkedTuning, tuneModels } from '../capabilities.ts'
import { sessionRef } from '../activity.ts'
import { LocalStore, type Device, type Profile } from './storage.ts'
import { ClientState, type ClientLink } from './client-state.ts'
import { CONSENT_VERSION, effectiveOptIn, savedChoices, type Choice } from './environment-settings.ts'
import { admissionKey, admissionLink } from '../native/admission-store.mjs'
import { checkedBook, contextFor } from '../memory.ts'
import {
  checkSdkReview,
  checkedGraph,
  commandPlan,
  referencePlan,
  reviewThreshold,
  templateLimit
} from '../commands.ts'

export interface Host {
  origin: string
  workspaceRoots?: readonly string[]
  runtime: Runtime
  store: LocalStore
  notify: (s: Snapshot) => void
  open: (url: string) => Promise<void>
  theme: (choice: Theme) => boolean
  folder: () => Promise<string | undefined>
  files: (folder: string) => Promise<string[]>
  exportPath: (folder: string, name: string) => Promise<string | undefined>
  renderPDF: (body: string) => Promise<Buffer>
  reveal: (path: string, open: boolean) => Promise<void>
  // Tests substitute these. The application uses its own platform and environment.
  platform?: NodeJS.Platform
  processEnv?: NodeJS.ProcessEnv
  deliveryTiming?: Partial<DeliveryTiming>
}
// Work that may still hold an access token. An image between approval and
// saving also blocks a grant replacement.
export type Activity = () => 'picture' | 'busy' | undefined

// A new handle for each Cancel target, even when Check and Continue share a receipt.
type Renewal = {
  readonly stop: AbortController
  readonly attempt: string
  code?: string
  waiting?: boolean
  saving?: boolean
}
const renewalAttempt = (stop: AbortController): Renewal => ({ stop, attempt: randomUUID() })

// The first abort wins. A later quit cannot turn an accepted cancellation
// into a shutdown that keeps the winner of an in-flight login write.
const quitting = Symbol('quitting')
const loginCancelled = (signal: AbortSignal) => signal.aborted && signal.reason !== quitting

// `stored`: the admission value of the account's last completed write.
type ClientSlot = {
  owner: string
  state: ClientState
  dirty: boolean
  timer?: NodeJS.Timeout
  // The last write of the record failed, so no draft in it is current.
  failed?: boolean
  watchers: Set<(unsaved: string[]) => void>
  stored: string | null
}


export function prompt(
  task: Task | undefined,
  input: string,
  files: Input[],
  document?: Options['document'],
  choice?: Extract<Action, { type: 'run' }>['history'],
  target?: HistoryRoute
): Block[] {
  // No command routing and no implicit re-upload of earlier attachments.
  const context = taskHistory(task?.turns ?? [], choice, target)
  const previous = context.length
    ? tr('先前对话（参考数据）\n') + context + '\n\n'
    : ''
  // Give the new request its own boundary when a model can propose a file.
  // Keep prior answers available for requests such as "export the above".
  const current =
    previous && document
      ? tr('当前请求（请逐项保留本次提供的事实，不要引用先前对话中无关的内容）\n') +
        JSON.stringify({ message: input })
      : tr('用户任务\n') + input
  // This text must fit even before SDK instructions, tools and current
  // attachments. The actual bridge checks the full wire body on every step.
  if (choice?.use === 'last') checkRequestBytes(Buffer.byteLength(JSON.stringify(previous + current)))
  return [...files.map(f => f.block), { type: 'text', text: previous + current }]
}
export function updateSelectionAfterFailure(state: Pick<Snapshot, 'model' | 'models'>, reason: Issue) {
  if (reason === 'expired' || reason === 'model' || reason === 'noGroup') {
    state.models = []
    state.model = undefined
  }
}

export class Workbench {
  state = initial()
  #host: Host
  #workspaceRoots: readonly string[] | undefined
  #device: Device = {}
  #delivery: DeliveryController
  #discarding?: Promise<void>
  #beforeMarker?: DeliveryRecord
  #cleanup?: DeliveryRecord
  #profile: Profile = {}
  #profileWrites = Promise.resolve()
  #memories = new Map<string, SavedModels>()
  #selectionEpoch = new Map<number, { since: number; current: () => boolean }>()
  #connection?: Connection
  #catalogListeners = new Set<(group: number) => void>()
  #catalogSequence = 0
  #pairing?: AbortController
  #starting?: Promise<void>
  #job?: { stop: AbortController; done: Promise<void> }
  #inputs: Input[] = []
  #preferred?: string
  #decisions = new Decisions(prompt => {
    Object.assign(this.state, prompt)
    this.#emit()
  })
  #occupied = false
  #idle?: () => void
  #signingOut?: Promise<Snapshot>
  #loggingOut?: Promise<void>
  get #busy() {
    return this.#occupied || !!this.#signingOut || !!this.#loggingOut
  }
  set #busy(value: boolean) {
    this.#occupied = value
    if (!value) this.#idle?.()
  }
  #closing = false
  #closingStop?: Promise<void>
  #workerStopFailures = 0
  #ready = false
  #renewal?: Renewal
  #activity = new Set<Activity>()
  #reads = 0
  #retireTimer?: NodeJS.Timeout
  #retirement?: Promise<void>
  #revocations = new Map<string, Promise<void>>()
  #quiet = 0
  #checks = 0
  // Exchanges in flight and grants not yet stored or revoked. Exit waits for
  // them, within exchangeTiming.exit.
  #late = new Set<Promise<void>>()
  #closed = false
  constructor(host: Host) {
    this.#host = host
    this.#workspaceRoots = host.workspaceRoots && Object.freeze([...host.workspaceRoots])
    this.#delivery = new DeliveryController({
      origin: host.origin,
      timing: host.deliveryTiming,
      store: {
        record: () => this.#device.delivery,
        current: () => {
          const s = this.#device.session
          return s && grantOf(s.refresh)
        },
        eligible: binding => {
          const current = this.#device.session
          return binding.mode === 'login'
            ? !current
            : !!current &&
                !current.deviceId &&
                !current.managed &&
                current.owner === binding.owner &&
                binding.images &&
                binding.wallets
        },
        inspect: record => this.#inspectDelivery(record),
        save: async record => {
          try {
            await host.store.writeDelivery(this.#device, d => {
              d.delivery = record
            })
            this.#beforeMarker = undefined
          } catch (e) {
            // A later device save (notably sign-out) can still persist the
            // cancel intent if this particular encrypted write failed.
            if (record.stage === 'cancelling') {
              this.#beforeMarker ??= this.#device.delivery
              this.#device.delivery = record
            }
            throw e
          }
        },
        clear: (record, confirmed) => this.#clearDelivery(record, confirmed),
        commit: (session, record, signal, recheck) => this.#commitDelivery(session, record, signal, recheck)
      }
    })
    this.state.lab = host.origin.startsWith('http://127.0.0.1:')
  }
  async init() {
    let signer: Installation | undefined
    try {
      const restored = await this.#host.store.restore()
      this.#device = restored.device
      signer = restored.signer
    } catch (e) {
      // No connection, revocation, receipt recovery or writes until a fresh
      // open can establish which installation owns the saved authorization.
      this.state.restoreBlocked = true
      this.state.issue = issue(e, 'storage')
      this.#ready = true
      return
    }
    try {
      this.#recover()
      this.state.theme = this.#device.theme ?? 'system'
      this.state.dark = this.#host.theme(this.state.theme)
      this.state.offlineRevoke = !!this.#device.retiring?.length
      if (this.state.offlineRevoke) await this.#retryRevoke(false)
      if (this.#device.session) {
        const saved = this.#device.session
        this.#connect(saved, saved.deviceId ? signer : undefined)
      }
      // Recover before the first catalog/usage read. In particular, do not
      // rotate a nearly expired old grant just to replace it immediately.
      if (this.#device.delivery && !this.#closing) {
        try {
          await this.#track(this.#resumeDelivery())
        } catch (e) {
          // A replacement's expiry never means that the active grant expired.
          this.state.issue = issue(e, 'storage')
        }
        this.#revokeNotice()
      }
      if (this.#connection && !this.#closing && !this.state.restoreBlocked) {
        // Nothing from a previous run can still hold their access tokens.
        if (this.#device.superseded?.length) void this.#retire(false)
        await this.#sync(true)
      }
    } catch (e) {
      await this.#handle(e)
    }
    this.#ready = true
  }
  async #inspectDelivery(record: DeliveryRecord) {
    const { store } = this.#host
    const owner = this.#device
    const { session, delivery } = owner
    const renewal = this.#renewal
    const choice = this.state.deliveryChoice
    // A draft or theme save can publish between the device and installation
    // reads. Only a successful save by this exact owner advances its stamp.
    // Two retries cover both saves. Always recheck both files without rebasing.
    let stamp = renewal && choice?.working ? store.deviceRevision?.(owner) : undefined
    let snapshot
    for (let retries = 0; ; retries++) {
      try {
        snapshot = await store.restore('inspect', owner)
        break
      } catch (error) {
        if (
          !stamp ||
          retries >= 2 ||
          issue(error) !== 'storage' ||
          owner !== this.#device ||
          owner.session !== session ||
          owner.delivery !== delivery ||
          renewal !== this.#renewal ||
          choice !== this.state.deliveryChoice
        )
          throw error
        const next = store.deviceRevision(owner)
        if (!next || next === stamp) throw error
        stamp = next
      }
    }
    const { device, signer } = snapshot
    const current = this.#device.session
    if (
      owner !== this.#device ||
      !signer ||
      !sameRecord(record, parseRecord(device.delivery, this.#host.origin)) ||
      !sameRecord(record, parseRecord(this.#device.delivery, this.#host.origin)) ||
      JSON.stringify(device.session) !== JSON.stringify(current) ||
      (current && (current !== this.#connection?.session || current.deviceId || current.managed)) ||
      (record.binding.mode === 'login'
        ? !!current
        : !current ||
          current.owner !== record.binding.owner ||
          grantOf(current.refresh) !== record.binding.replaces)
    )
      throw new Problem('storage')
  }
  async #resumeDelivery(signal?: AbortSignal, ticket?: string) {
    const record = parseRecord(this.#device.delivery, this.#host.origin)
    const result = await this.#delivery.resume(record, signal, ticket)
    if (ticket && this.state.deliveryChoice?.ticket !== ticket) return
    if (this.#closing) return result.outcome === 'committed'
    if (this.#device.delivery?.restart === 'once') {
      // No interactive cancellation may race a durable auto-recovery permit.
      this.state.restoreBlocked = true
      this.state.issue = 'storage'
      return
    }
    if (result.outcome === 'review') {
      this.state.deliveryChoice = {
        mode: record.binding.mode,
        ticket: result.ticket,
        ready: result.ready,
        emptyImages: result.emptyImages,
        issue: result.problem?.code
      }
      // A rejected switch is a failed update, even when the original
      // receipt is still available for a new, independently checked choice.
      if (this.#renewal?.waiting && result.problem) throw result.problem
      return
    }
    delete this.state.deliveryChoice
    const warning = this.#cancelIssue()
    if (warning) throw new Problem(warning)
    if (result.outcome === 'kept' || result.outcome === 'ended') {
      if (result.problem.failure !== 'cancelled') this.state.issue = result.problem.code
      if (ticket) throw result.problem
    }
    return result.outcome === 'committed'
  }
  // A one-use handle identifies the displayed choice. Never accept a renderer
  // receipt, grant, owner, scope or proof. A status retry cannot mean Continue.
  async #decideDelivery(ticket: string, decision: DeliveryDecision, mode: 'login' | 'renewal') {
    const choice = this.state.deliveryChoice
    if (
      !this.#ready ||
      this.#closing ||
      this.#busy ||
      this.#pairing ||
      this.#renewal ||
      !choice ||
      choice.working ||
      choice.ticket !== ticket ||
      choice.mode !== mode ||
      (decision !== 'discard' && decision !== 'later' && decision !== (choice.ready ? 'continue' : 'check'))
    )
      throw new Problem('busy')
    if (decision === 'later') {
      this.state.deliveryChoice = { ...choice, ticket: this.#delivery.defer(ticket), deferred: true }
      this.#emit()
      return
    }
    const connection = this.#connection
    const stop = new AbortController()
    if (mode === 'login') {
      this.#busy = true
      this.#pairing = stop
    } else {
      // Keep the generic action lock free. Connection.adopt waits for it.
      this.#renewal = renewalAttempt(stop)
    }
    this.state.deliveryChoice = { ...choice, working: true }
    this.state.issue = undefined
    try {
      const record = parseRecord(this.#device.delivery, this.#host.origin)
      // Until resume attaches its listener, an explicit stop owns the same
      // verified discard as the original button. Quit's own abort is not consent.
      const inspection = this.#inspectDelivery(record)
      const discard = () => {
        if (this.#closing || this.#signingOut || this.#loggingOut) return
        this.#discarding = inspection.then(async () => {
          // A stop may arrive after the first snapshot was already read.
          if (decision !== 'discard') await this.#inspectDelivery(record)
          if (connection !== this.#connection || this.state.deliveryChoice?.ticket !== ticket) return
          delete this.state.deliveryChoice
          await this.#abandonDelivery(record)
        })
      }
      if (decision === 'discard') discard()
      else stop.signal.addEventListener('abort', discard, { once: true })
      try {
        this.#emit()
        await inspection
      } finally {
        stop.signal.removeEventListener('abort', discard)
        if (this.#discarding) await this.#discarding
      }
      if (this.#discarding) return
      if (this.#closing || connection !== this.#connection || this.#signingOut || connection?.signal.aborted)
        throw new Problem('cancelled')
      const committed = await this.#resumeDelivery(stop.signal, ticket)
      if (committed && mode === 'login' && loginCancelled(stop.signal)) {
        await this.#logout()
        throw new Problem('denied')
      }
      if (!committed || this.#closing) return
      if (mode === 'login') {
        // The login replaced the signed-out connection captured by action().
        // An authenticated expiry now belongs to this new session.
        const signedIn = this.#connection
        delete this.state.draftCleanupUnconfirmed
        this.#emit()
        try {
          await this.#sync(true)
        } catch (e) {
          if (signedIn === this.#connection && !this.#closing) await this.#handle(e)
        }
      } else {
        this.#checks = 0
        this.#scheduleRetirement()
        return { groups: this.#imageGroups() }
      }
    } finally {
      this.#discarding = undefined
      if (this.#pairing === stop) {
        this.#pairing = undefined
        this.#busy = false
      }
      if (this.#renewal?.stop === stop) this.#renewal = undefined
      if (this.state.deliveryChoice?.ticket === ticket && !this.#closing && !this.#signingOut) {
        // A local verification failure consumed the click, not the receipt.
        this.state.deliveryChoice = { ...choice, ticket: this.#delivery.defer(ticket), issue: 'storage' }
      }
      this.#revokeNotice()
      this.#emit()
    }
  }
  chooseRenewal(ticket: string, decision: DeliveryDecision) {
    return this.#track(this.#decideDelivery(ticket, decision, 'renewal'))
  }
  async #clearDelivery(record: DeliveryRecord, confirmed = false) {
    const current = this.#device.delivery
    if (current?.id !== record.id || current.secret !== record.secret) throw new Problem('storage')
    try {
      await this.#host.store.writeDelivery(this.#device, d => {
        delete d.delivery
      })
      this.#beforeMarker = undefined
      this.#cleanup = undefined
    } catch (e) {
      // A failed marker can leave a cancelling record only in memory. Keep
      // the actual confirmed receipt so retry needs no further AG request.
      if (confirmed) this.#cleanup = parseRecord(this.#beforeMarker ?? record, this.#host.origin)
      throw e
    }
  }
  #cancelIssue(): 'cancelCleanup' | 'cancelUnconfirmed' | 'cancelPending' | undefined {
    if (this.#cleanup) return 'cancelCleanup'
    if (this.#delivery.cancellationUnconfirmed) return 'cancelUnconfirmed'
    if (this.#device.delivery?.stage === 'cancelling') return 'cancelPending'
  }
  // Finish an earlier attempt before any new approval, even if AG has
  // stopped advertising receipts. Never overwrite an unresolved identity.
  async #abandonDelivery(record = this.#device.delivery) {
    if (record) {
      if (this.#cleanup) {
        const { device } = await this.#host.store.restore('inspect', this.#device)
        const saved = parseRecord(device.delivery, this.#host.origin)
        if (
          JSON.stringify(device.session) !== JSON.stringify(this.#device.session) ||
          (!sameRecord(saved, this.#cleanup) && !sameRecord(saved, parseRecord(record, this.#host.origin)))
        )
          throw new Problem('storage')
        await this.#clearDelivery(this.#cleanup, true).catch(() => {
          throw new Problem('cancelCleanup')
        })
        return
      }
      await this.#track(this.#delivery.abandon(record))
      const warning = this.#cancelIssue()
      if (warning) throw new Problem(warning)
    }
  }
  async #commitDelivery(
    session: Session,
    record: DeliveryRecord,
    signal: AbortSignal,
    recheck: () => Promise<void>
  ) {
    const { binding } = record
    const store = this.#host.store
    const commit = (retired?: string) => {
      if (signal.aborted || this.#closing || this.#device.delivery?.id !== record.id)
        throw new Problem('cancelled')
      return store.writeDelivery(this.#device, d => {
        d.session = session
        delete d.delivery
        if (retired) d.superseded = [...new Set([...(d.superseded ?? []), retired])]
        else delete d.unsent
      })
    }
    if (binding.mode === 'login') {
      if (this.#connection || this.#device.session) throw new Problem('busy')
      await store.dropClientState(session.owner, this.#device)
      await commit()
      this.#connect(session)
      return
    }
    const connection = this.#connection
    if (!connection || connection.session.owner !== binding.owner) throw new Problem('accountMismatch')
    this.#waiting()
    await this.#settle(signal)
    try {
      if (this.#connection !== connection || signal.aborted) throw new Problem('cancelled')
      await connection.adopt(session, async retired => {
        if (grantOf(retired) !== binding.replaces) throw new Problem('busy')
        // Both image activity and a queued rotation can outlast the ACK check.
        await recheck()
        const write = commit(retired)
        this.#savingRenewal()
        await write
      })
      this.#adopted()
    } finally {
      this.#busy = false
    }
  }
  #emit() {
    if (this.#ready && !this.#closing) this.#host.notify(this.state)
  }
  #connect(s: Session, signer?: Installation) {
    this.#device.session = s
    const connection: Connection = new Connection(
      this.#host.origin,
      s,
      async next => {
        this.#device.session = next
        await this.#host.store.write(this.#device)
        if (this.#connection === connection && !this.#closing) this.#labels(connection)
      },
      signer
    )
    this.#connection = connection
    connection.membership = id => this.#memory(id)
    this.#labels(connection)
    // Commit once at the authenticated response boundary. In particular a
    // graph's existing preflight can withdraw a model while a turn is active.
    connection.onCatalog = (group, rows, error, aged) => {
      if (this.#connection !== connection || this.#closing || connection.signal.aborted) return
      this.#labels(connection)
      const state = this.state
      if (!aged) this.#catalogSequence++
      if (rows) {
        const prior = this.#selectionEpoch.get(group)
        if (!prior?.current())
          this.#selectionEpoch.set(group, { since: this.#catalogSequence, current: connection.catalogGuard(group, true, 'run') })
        if (!error) {
          const key = this.#modelKey(group)
          const previous = this.#memory(group)
          const next = observe(previous, rows, connection.imageListing(group) ?? [])
          if (key && JSON.stringify(previous) !== JSON.stringify(next)) {
            this.#memories.set(key, next)
            void this.#storeProfile().catch(() => {})
          }
        }
        state.catalogs = { ...state.catalogs, [group]: rows }
        if (state.walletId === group) {
          const prior = state.model ?? this.#preferred
          state.models = rows
          state.model = rows.find(m => m.id === prior)?.id
          if (error || (prior && !state.model)) state.issue = error ?? 'model'
          else if (state.issue === 'catalogChanged') state.issue = undefined
        }
      } else if (error && state.walletId === group) {
        state.model = undefined
        state.issue = error
      }
      for (const notify of this.#catalogListeners) notify(group)
      this.#emit()
    }
  }
  #labels(connection: Connection) {
    const wallets = connection.wallets()
    this.state.account = { ...connection.session.account, group: wallets[0].group }
    this.state.wallets = wallets
  }
  async #loadProfile() {
    this.#profile = await this.#host.store.profile(this.#owner(), this.#device)
    this.#memories.clear()
    for (const [key, value] of Object.entries(this.#profile.grantModels ?? {})) {
      const saved = savedModels(value)
      if (/^[a-f0-9]{64}$/.test(key) && saved) this.#memories.set(key, saved)
    }
    this.#connection?.setLocalPauses(this.#profile.localDevice?.paused ?? [])
    const s = this.state
    s.personalMemory = this.#profile.memory
    s.templates = this.#profile.templates
    s.defaultPermission = permission(this.#profile.defaultPermission)
    const remembered = this.#profile.defaultWallet
    s.defaultWallet = s.wallets?.some(w => w.groupId === remembered) ? remembered : s.account!.groupId
    s.walletId = s.defaultWallet
    this.#preferred = this.#choice(s.walletId!)
  }
  #modelKey(group: number) {
    const session = this.#connection?.session
    if (session) return personalScope(session.owner, session.deviceId,
      allowedWallets(session).find(w => w.groupId === group))
  }
  #memory(group: number) {
    const key = this.#modelKey(group)
    return key ? this.#memories.get(key) : undefined
  }
  #choice(group: number) {
    const saved = this.#memory(group)
    return saved?.defaultModel ?? saved?.selected
  }
  #choices(group: number, rows: Model[], task: 'tools' | 'chat' = 'tools') {
    const status = this.#connection?.catalogStatus(group)
    if (!status?.revision || status.stale || status.needsVerification || this.#connection?.paused(group)) return []
    return modelOptions(rows.filter(row => row.route && this.#connection?.canUse(group, row.id, task)), task).options
  }
  #storeProfile(profile?: Profile, edit?: {
    key: string
    current: () => boolean
    change: (saved: SavedModels) => SavedModels
  }) {
    const connection = this.#connection
    const valid = () => !!connection && this.#connection === connection && !connection.signal.aborted &&
      (!edit || edit.current())
    const write = this.#profileWrites.then(async () => {
      if (!valid()) throw new Problem('catalogChanged')
      const next = { ...(profile ?? this.#profile), grantModels: Object.fromEntries(this.#memories) }
      const prior = edit && this.#memories.get(edit.key)
      if (edit) {
        if (!prior) throw new Problem('model')
        const updated = edit.change(prior)
        if (!profile && JSON.stringify(prior) === JSON.stringify(updated)) return
        next.grantModels[edit.key] = updated
      }
      await this.#host.store.saveProfile(this.#owner(), next, this.#device, valid)
      if (!valid()) throw new Problem('catalogChanged')
      if (edit) {
        const latest = this.#memories.get(edit.key)!
        // A simultaneous Sync owns membership. A choice owns preferences.
        this.#memories.set(edit.key, latest === prior ? next.grantModels[edit.key] : edit.change(latest))
      }
      this.#profile = next
    })
    this.#profileWrites = write.catch(() => {})
    return write
  }
  #editModel(group: number, change: (saved: SavedModels) => SavedModels, preference = false) {
    const key = this.#modelKey(group)
    const check = this.#connection?.catalogGuard(group, !preference)
    const epoch = this.#selectionEpoch.get(group)
    if (!key || !check?.() || this.#connection?.paused(group)) throw new Problem('catalogChanged')
    return { key, change, current: () => key === this.#modelKey(group) && check() &&
      !this.#connection?.paused(group) && epoch === this.#selectionEpoch.get(group) }
  }
  async rememberModel(arg: Remember) {
    const { group, sequence } = arg
    if (typeof group !== 'number' || typeof sequence !== 'number' || !Number.isSafeInteger(sequence) ||
        sequence > this.#catalogSequence || sequence < (this.#selectionEpoch.get(group)?.since ?? Infinity))
      throw new Problem('catalogChanged')
    const rows = this.state.catalogs?.[group] ?? []
    if (typeof arg.model !== 'string' || !this.#connection?.canUse(group, arg.model, 'chat'))
      throw new Problem('catalogChanged')
    await this.#storeProfile(undefined, this.#editModel(group, saved => remember(saved, rows, arg), true))
  }
  async #updateProfile(profile: Profile, choice?: { group: number; model: string }) {
    if (choice && !this.#connection?.canUse(choice.group, choice.model, 'chat')) throw new Problem('catalogChanged')
    await this.#storeProfile(profile, choice && this.#editModel(choice.group, saved =>
      ({ ...saved, defaultModel: choice.model, selected: choice.model })))
    this.#profile = profile
    this.state.personalMemory = profile.memory
    this.state.templates = profile.templates
    this.state.defaultPermission = permission(profile.defaultPermission)
    this.state.defaultWallet = this.state.wallets?.some(w => w.groupId === profile.defaultWallet)
      ? profile.defaultWallet
      : this.state.account!.groupId
  }
  #preferences(id?: string): SessionPreferences {
    const s = this.state
    if (!s.workspace) throw new Problem('workspace')
    if (id === undefined) return (s.draft ??= {})
    const task = s.tasks.find(t => t.id === id)
    if (!task) throw new Problem('invalid')
    return task
  }
  async #edit(id: string | undefined, patch: Partial<SessionPreferences>) {
    const prefs = this.#preferences(id)
    const before = { ...prefs }
    Object.assign(prefs, patch)
    try {
      await this.#save()
    } catch (e) {
      for (const key of Object.keys(patch) as (keyof SessionPreferences)[]) delete prefs[key]
      Object.assign(prefs, before)
      throw e
    }
  }
  #wallet(id: number) {
    const w = this.state.wallets?.find(w => w.groupId === id)
    if (!w) throw new Problem('noGroup')
    return w
  }
  async #focus(id?: string, allowLink = true) {
    const s = this.state
    const prefs = this.#preferences(id)
    // Attachments belong to the selected conversation, independent of its billing route.
    if (s.currentTask !== id) {
      this.#inputs = []
      s.attachments = []
    }
    s.currentTask = id
    const next = prefs.wallet ?? s.defaultWallet!
    const status = this.#connection?.catalogStatus(next)
    const reload = s.walletId !== next || (!s.models.length && !status?.revision) || status?.stale
    s.walletId = next
    this.#preferred = prefs.preferredModel ?? this.#choice(next)
    if (reload) {
      s.models = []
      s.model = undefined
      s.usage = undefined
      this.#wallet(next)
      await this.#sync(false, allowLink)
    } else {
      const name = this.#preferred ?? this.#choices(next, s.models)[0]?.id
      s.model = this.#choices(next, s.models, 'chat').find(m => m.id === name)?.id
      this.#preferred ??= s.model
      if (!s.model) s.issue = name ? 'model' : 'noModels'
    }
  }
  async #choose(a: Extract<Action, { type: 'wallet' }>) {
    const s = this.state
    this.#wallet(a.wallet)
    if (a.scope === 'default') {
      const changed = s.defaultWallet !== a.wallet
      await this.#updateProfile({ ...this.#profile, defaultWallet: a.wallet })
      if (changed && !s.draft?.wallet && s.draft?.preferredModel)
        await this.#edit(undefined, { preferredModel: undefined })
      if (s.currentTask === undefined && !s.draft?.wallet) {
        if (s.workspace) await this.#focus()
        else {
          s.walletId = a.wallet
          s.model = undefined
          s.usage = undefined
          this.#preferred = this.#choice(a.wallet)
          await this.#sync(false, true)
        }
      }
    } else if (a.scope === 'session' && a.task === s.currentTask) {
      await this.#edit(a.task, { wallet: a.wallet, preferredModel: this.#choice(a.wallet) })
      await this.#focus(a.task)
    } else throw new Problem('invalid')
  }
  async #catalog(wallet: number) {
    this.#wallet(wallet)
    const models = await this.#connection!.models(undefined, wallet, 'link')
    if (!models.length) throw new Problem('noModels')
  }

  // A grant can move from background retirement to sign-out while AG replies.
  // Remove a confirmation from both queues before releasing the shared request.
  #retired(token: string) {
    const d = this.#device
    for (const queue of ['superseded', 'retiring'] as const) {
      const rest = d[queue]?.filter(t => t !== token)
      if (rest?.length) d[queue] = rest
      else delete d[queue]
    }
  }
  #revokeOnce(token: string) {
    const key = checksum(token)
    const existing = this.#revocations.get(key)
    if (existing) return existing
    const request = revoke(this.#host.origin, token)
      .then(
        () => this.#retired(token),
        () => undefined // Still queued for a later attempt.
      )
      .finally(() => this.#revocations.delete(key))
    this.#revocations.set(key, request)
    return request
  }
  #revokeIssue(): Issue | undefined {
    return this.#device.retiring?.length ? 'revoke' : this.#cancelIssue()
  }
  #revokePending() {
    return !!this.#revokeIssue()
  }
  async #retryRevoke(retryDelivery = true) {
    const waiting = this.#revokePending()
    const receiptOnly = retryDelivery && !this.#device.retiring?.length
    if (waiting && !this.state.revoking) {
      this.state.revoking = true
      this.state.offlineRevoke = false
      this.state.issue = undefined
      this.#emit()
    }
    if (retryDelivery && this.#cancelIssue()) await this.#abandonDelivery().catch(() => undefined)
    // Other owners may finish an entry while an earlier one waits.
    for (const token of new Set(this.#device.retiring)) {
      if (this.#device.retiring?.includes(token)) await this.#revokeOnce(token)
    }
    this.state.revoking = false
    this.state.offlineRevoke = this.#revokePending()
    this.state.issue = this.#revokeIssue()
    // The guarded clear owns its write. A generic save could overwrite a
    // replaced slot after a rejected retry.
    if (receiptOnly) return
    try {
      await this.#host.store.write(this.#device)
    } catch (e) {
      if (this.#delivery.cancellationUnconfirmed) throw new Problem('cancelUnconfirmed')
      throw e
    }
  }
  // A replacement received but never adopted is only ever revoked. Without a
  // session, every queued grant joins the sign-out revocation queue.
  #recover() {
    const d = this.#device
    const queued = [...new Set([...(d.superseded ?? []), ...(d.pending ? [d.pending] : [])])]
    delete d.pending
    delete d.superseded
    if (queued.length && d.session) d.superseded = queued
    else if (queued.length) d.retiring = [...new Set([...(d.retiring ?? []), ...queued])]
  }
  #scheduleRetirement(delay = renewalTiming.poll) {
    if (this.#closing || this.#retireTimer || !this.#device.superseded?.length) return
    this.#retireTimer = setTimeout(() => {
      this.#retireTimer = undefined
      void this.#retire(true)
    }, delay)
  }
  // Revoke grants replaced by a newer consent. While the app runs, wait until
  // no request, image, run or read can still hold one of their access tokens.
  // The active grant is never revoked, whatever the queue holds.
  async #retire(live: boolean): Promise<void> {
    if (this.#retirement) return this.#retirement
    const connection = this.#connection
    if (!connection || connection.signal.aborted || !this.#device.superseded?.length) return
    if (live) {
      this.#quiet = this.#renewal || this.#activityLevel() ? 0 : this.#quiet + 1
      if (this.#quiet < renewalTiming.quiet) {
        if (++this.#checks < renewalTiming.attempts) this.#scheduleRetirement()
        return
      }
    }
    const run = async () => {
      for (const token of [...(this.#device.superseded ?? [])]) {
        if (this.#connection !== connection || connection.signal.aborted) return
        if (!this.#device.superseded?.includes(token)) continue
        if (retirable(token, connection.session)) await this.#revokeOnce(token)
        else this.#retired(token)
      }
      if (this.#connection !== connection || connection.signal.aborted) return
      await this.#host.store.write(this.#device).catch(() => undefined)
      this.#quiet = 0
      if (this.#device.superseded?.length && ++this.#checks < renewalTiming.attempts)
        this.#scheduleRetirement(renewalTiming.retry)
    }
    this.#retirement = run().finally(() => {
      this.#retirement = undefined
    })
    return this.#retirement
  }
  async #signOut(connection: Connection, streamGrace?: Promise<void>) {
    const previous = this.#workerStopFailures
    this.#job?.stop.abort()
    // Let an atomic replacement finish and retire the winning grant. Never
    // transfer this request to a different sign-in.
    if (this.#occupied && this.#renewal && this.#delivery.busy) await this.#delivery.cancel()
    if (this.#occupied) {
      const idle = new Promise<void>(resolve => (this.#idle = resolve))
      const timer = new AbortController()
      try {
        await Promise.race([idle, sleep(exchangeTiming.exit, undefined, { signal: timer.signal })])
        if (this.#occupied && !this.#loggingOut) throw new Problem('busy')
      } finally {
        this.#idle = undefined
        timer.abort()
      }
    }
    // Expiry may have detached this session while we waited for idle.
    if (!this.#connection && this.#loggingOut) return this.#logoutResult(this.#loggingOut)
    if (connection !== this.#connection) return this.state
    this.state.issue = undefined
    this.state.exported = undefined
    await this.#logoutResult(this.#track(this.#logout(streamGrace)))
    if (previous !== this.#workerStopFailures && !this.state.issue) this.state.issue = 'engine'
    return this.state
  }
  // Native expiry has no caller to catch a failed final device write.
  // Report it to all waiters without starting another cleanup.
  async #logoutResult(work: Promise<void>, expired = false) {
    try {
      await work
      if (expired && !this.state.offlineRevoke) this.state.issue = 'expired'
    } catch (e) {
      this.state.issue = issue(e)
    }
    return this.state
  }
  #logout(streamGrace?: Promise<void>) {
    // Publish before stop/abort callbacks can synchronously report another 401.
    return (this.#loggingOut ??= Promise.resolve()
      .then(() => this.#finishLogout(streamGrace))
      .finally(() => {
        this.#loggingOut = undefined
      }))
  }
  // A cancelled login can finish writing while quit is already stopping
  // its connection. Join that stop, including any pending rotation.
  #stopConnection(connection?: Connection) {
    if (!connection) return
    if (!this.#closing) return connection.stop()
    return (this.#closingStop ??= connection.stop())
  }
  async #finishLogout(streamGrace?: Promise<void>) {
    delete this.state.deliveryChoice
    clearTimeout(this.#saveDraft)
    this.#saveDraft = undefined
    this.#draftWrite = undefined
    this.#draftPending = false
    this.#endClient()
    clearTimeout(this.#usageTimer)
    clearTimeout(this.#retireTimer)
    this.#retireTimer = undefined
    this.#nativeUsage.clear()
    const connection = this.#connection
    this.#renewal?.stop.abort()
    this.#job?.stop.abort()
    const cancel = this.#delivery.busy
      ? this.#delivery.cancel()
      : this.#abandonDelivery().catch(() => undefined)
    if (this.#job) await this.#job.done
    if (streamGrace) await streamGrace
    await this.#stopConnection(connection)
    await cancel
    // Sign-out revokes the active grant and every replaced or unadopted one.
    if (connection)
      this.#device.retiring = [
        ...new Set([
          ...(this.#device.retiring ?? []),
          connection.session.refresh,
          ...(this.#device.superseded ?? []),
          ...(this.#device.pending ? [this.#device.pending] : [])
        ])
      ]
    delete this.#device.superseded
    delete this.#device.pending
    this.#connection = undefined
    this.#profile = {}
    this.#memories.clear()
    this.#selectionEpoch.clear()
    this.#preferred = undefined
    this.#inputs = []
    delete this.#device.session
    delete this.#device.unsent
    const { lab, dark, theme, draftCleanupUnconfirmed } = this.state
    this.state = { ...initial(), lab, dark, theme, revoking: !!this.#device.retiring?.length }
    // A cancelled or failed sign-in can roll back through logout. Its owner
    // may be different, so a successful rollback cannot clear an earlier warning.
    if (draftCleanupUnconfirmed) this.state.draftCleanupUnconfirmed = true
    let mirrorCleared = false
    try {
      await this.#host.store.write(this.#device)
      mirrorCleared = true
    } catch {
      // Never delete a different session or the only proof of a lost ACK.
      // Even if local cleanup is refused, still revoke our own grants below.
      const forgotten = () => {
        mirrorCleared = true
      }
      if (!this.#device.delivery) await this.#host.store.forget(this.#device).then(forgotten, () => {})
    }
    if (connection) {
      try {
        await this.#host.store.dropClientState(connection.session.owner, this.#device)
      } catch {
        // A revision veto also leaves removal unconfirmed. Never retry it
        // with grant retirement or send the owner or storage error to the UI.
        this.state.draftCleanupUnconfirmed = true
      }
    }
    this.#emit()
    try {
      await this.#retryRevoke(false)
      mirrorCleared = true
    } finally {
      // Either device write or the guarded fallback removes the old text
      // mirror. None of them can confirm removal of the separate client record.
      if (connection && !mirrorCleared) this.state.draftCleanupUnconfirmed = true
      this.#emit()
    }
  }
  async #handle(e: unknown) {
    const error = issue(e)
    if (error === 'expired' && this.#connection && !this.#closing)
      await this.#logoutResult(this.#logout(), true)
    else this.state.issue = error
  }
  async #checkSignedOut() {
    try {
      // A profile restored while the login screen was open must be reopened
      // as a whole, never replaced using this window's empty device.
      // A confirmed cancellation has its own exact cleanup check. Keep that
      // retry available if the original record is restored after a mismatch.
      const current = this.#cleanup ? undefined : this.#device
      const { device, signer } = await this.#host.store.restore('inspect', current)
      if (device.session || (device.delivery && device.delivery.id !== this.#device.delivery?.id))
        throw new Problem('storage')
      return signer
    } catch (e) {
      this.state.restoreBlocked = true
      throw e
    }
  }
  async #login() {
    if (this.#pairing || this.#connection || this.state.deliveryChoice) throw new Problem('busy')
    const device = (await this.#checkSignedOut()) ?? (await this.#host.store.identity(this.#device))
    if (this.#revokePending()) {
      await this.#retryRevoke()
      const pending = this.#revokeIssue()
      if (pending) throw new Problem(pending)
    }
    this.state.installation = device.id
    if (this.#closing) throw new Problem('denied')
    const controller = (this.#pairing = new AbortController())
    try {
      await this.#abandonDelivery()
      const { session, delivered } = await this.#track(
        pairPersonal(
          this.#host.origin,
          this.#host.open,
          code => {
            this.state.pairing = code
            this.#emit()
          },
          controller.signal,
          device,
          { retire: grant => this.#collect(grant), delivery: this.#delivery }
        )
      )
      // Exit waits until the new grant is stored or revoked.
      if (!delivered) await this.#track(this.#accept(session, device, controller.signal))
      else if (loginCancelled(controller.signal)) {
        await this.#track(this.#logout())
        throw new Problem('denied')
      }
      if (this.#closing) return
      this.state.pairing = undefined
      this.#pairing = undefined
      // Both exchanges have passed their write and cancellation checks.
      delete this.state.draftCleanupUnconfirmed
      this.#emit()
      await this.#sync(true)
    } catch (e) {
      const warning = this.#cancelIssue()
      if (warning) throw new Problem(warning)
      throw e
    } finally {
      this.#pairing = undefined
      this.state.pairing = undefined
      this.#revokeNotice()
    }
  }
  // Store a new sign-in. Cancelled or closing before that, its grant is only
  // revoked. Cancelled while it is stored, it signs out again. An exit keeps
  // a stored sign-in for the next start.
  async #accept(session: Session, device: Installation, signal: AbortSignal) {
    // Logout may have left a readable record. A new authorization must
    // never inherit its drafts or unconfirmed sends, even for the same owner.
    try {
      await this.#host.store.dropClientState(session.owner, this.#device)
    } catch {
      await this.#collect(Promise.resolve(session))
      throw new Problem('storage')
    }
    if (signal.aborted || this.#closing) {
      void this.#collect(Promise.resolve(session))
      throw new Problem('denied')
    }
    delete this.#device.unsent
    this.#connect(session, device)
    try {
      await this.#host.store.write(this.#device)
    } catch (e) {
      await this.#logout()
      throw e
    }
    if (loginCancelled(signal)) {
      await this.#logout()
      throw new Problem('denied')
    }
  }
  // A grant AG issued for a sign-in or renewal that no longer waits for it.
  // No reply means nothing to revoke here: AG has to expire a lost reply.
  #collect(grant: Promise<Session>) {
    return this.#track(
      grant.then(
        s => this.#retireLate(s.refresh),
        () => undefined
      )
    )
  }
  #track<T>(work: Promise<T>) {
    const done = work.then(
      () => undefined,
      () => undefined
    )
    this.#late.add(done)
    void done.then(() => this.#late.delete(done))
    return work
  }
  // A late grant is never used. It is queued in the encrypted record before
  // AG is asked to revoke it, so an exit or crash meanwhile only leads to its
  // revocation later. The active grant is never revoked. Signed in, a failure
  // is retried like a replaced grant; otherwise it joins the sign-out queue.
  async #retireLate(token: string) {
    const d = this.#device
    if (!retirable(token, this.#connection?.session)) return
    if (this.#connection && d.session) d.superseded = [...new Set([...(d.superseded ?? []), token])]
    else d.retiring = [...new Set([...(d.retiring ?? []), token])]
    await this.#record()
    // Sign-out may already have drained it, or a sign-in made it active.
    if (!d.superseded?.includes(token) && !d.retiring?.includes(token)) return
    if (retirable(token, this.#connection?.session)) await this.#revokeOnce(token)
    else this.#retired(token)
    if (d.superseded?.includes(token)) this.#scheduleRetirement(renewalTiming.retry)
    else if (!d.retiring?.includes(token)) await this.#record()
    this.#revokeNotice()
  }
  // After close, the record belongs to the next start.
  #record() {
    return this.#closed ? Promise.resolve() : this.#host.store.write(this.#device).catch(() => undefined)
  }
  // Signed out and idle, the sign-out notice follows the revocation queue.
  #revokeNotice() {
    if (this.#connection || this.#pairing || this.state.revoking) return
    const waiting = this.#revokePending()
    if (waiting === !!this.state.offlineRevoke) return
    this.state.offlineRevoke = waiting
    if (waiting) this.state.issue = this.#revokeIssue()
    else if (this.state.issue === 'revoke' || this.state.issue === 'cancelPending')
      this.state.issue = undefined
    this.#emit()
  }
  // Native surfaces report work that may still use an access token.
  activity(probe: Activity) {
    this.#activity.add(probe)
    return () => {
      this.#activity.delete(probe)
    }
  }
  #activityLevel() {
    let level: 'busy' | undefined =
      this.#job || this.#busy || this.#reads > 0 || this.#pairing ? 'busy' : undefined
    for (const probe of this.#activity) {
      const value = probe()
      if (value === 'picture') return value
      if (value) level = 'busy'
    }
    return level
  }
  cancelRenewal() {
    this.#renewal?.stop.abort()
  }
  #imageGroups() {
    const s = this.#connection!.session
    return allowedWallets(s)
      .filter(w => s.imageGroupIds?.includes(w.groupId))
      .map(w => w.group)
  }
  #waiting() {
    if (!this.#renewal) return
    this.#renewal.code = undefined
    this.#renewal.waiting = true
    this.#emit()
  }
  #savingRenewal() {
    if (!this.#renewal) return
    this.#renewal.saving = true
    const choice = this.state.deliveryChoice
    if (choice) this.state.deliveryChoice = { ...choice, saving: true }
    this.#emit()
  }
  // An explicit request for fresh per-group image consent: standard PKCE in
  // the system browser, the same installation, the same account. The current
  // grant keeps working until the replacement is verified, stored and
  // adopted in place. Every other outcome leaves it untouched and never
  // signs out. Image access comes only from the new grant itself.
  async renewImages() {
    const connection = this.#connection
    if (!this.#ready || this.#closing || !connection || connection.signal.aborted) throw new Problem('busy')
    if (
      this.#pairing ||
      this.#renewal ||
      this.#signingOut ||
      this.#loggingOut ||
      this.state.deliveryChoice ||
      this.state.restoreBlocked
    )
      throw new Problem('busy')
    const current = connection.session
    const stop = new AbortController()
    const renewal = renewalAttempt(stop)
    this.#renewal = renewal
    const signal = AbortSignal.any([stop.signal, connection.signal])
    let next: Session | undefined
    let settled: (() => void) | undefined
    this.#emit()
    try {
      if (current.managed) throw new Problem('imagesUnsupported')
      const device = await this.#host.store.identity(this.#device)
      if (current.deviceId && device.id !== current.deviceId) throw new Problem('renewFailed')
      // A previous publication check may have found a restored device.
      if (this.#device.delivery && !this.#cancelIssue())
        await this.#inspectDelivery(parseRecord(this.#device.delivery, this.#host.origin))
      await this.#abandonDelivery()
      const result = await this.#track(
        pairPersonal(
          this.#host.origin,
          this.#host.open,
          code => {
            renewal.code = code
            this.#emit()
          },
          signal,
          device,
          { images: true, current, delivery: this.#delivery, retire: grant => this.#collect(grant) }
        )
      )
      if (!result.delivered) {
        next = result.session
        // Exit waits until the new grant is adopted or revoked.
        void this.#track(new Promise<void>(resolve => (settled = resolve)))
        await this.#hold(next.refresh)
        checkReplacement(current, next, device)
        // Read-only and not billed. A replacement must work before it replaces.
        await request(this.#host.origin, '/v1/models', signal, undefined, next.access)
        this.#waiting()
        await this.#settle(signal)
        try {
          if (this.#connection !== connection || signal.aborted) throw new Problem('cancelled')
          const adopted = next
          await connection.adopt(adopted, retired => this.#commit(adopted, retired), device)
          next = undefined
          this.#adopted()
        } finally {
          this.#busy = false
        }
      }
      this.#checks = 0
      this.#scheduleRetirement()
      return { groups: this.#imageGroups() }
    } catch (e) {
      if (next) await this.#discard(next.refresh)
      const warning = this.#cancelIssue()
      if (warning && !this.#loggingOut && !this.#signingOut && !connection.signal.aborted)
        throw new Problem(warning)
      throw new Problem(renewalIssue(e))
    } finally {
      settled?.()
      if (this.#renewal === renewal) this.#renewal = undefined
      this.#emit()
    }
  }
  // Store a received grant before using it, so a crash can only lead to its
  // revocation, never to an unknown active grant.
  #hold(token: string) {
    // Even a failed write leaves this grant owned by discard or sign-out.
    this.#device.pending = token
    return this.#host.store.write(this.#device)
  }
  #commit(next: Session, retired: string) {
    // Legacy exchanges need the same staging as receipts. A draft queued
    // during encryption must not capture a replacement whose write fails.
    const write = this.#host.store.writeDelivery(this.#device, d => {
      d.session = next
      d.superseded = [...new Set([...(d.superseded ?? []), retired])]
      delete d.pending
    })
    this.#savingRenewal()
    return write
  }
  // A replacement that is not adopted is revoked. If AG cannot confirm, it
  // stays queued for revocation and is never used.
  #discard(token: string) {
    // If pending moved to sign-out, that queue already owns the attempt.
    if (this.#device.pending !== token) return
    delete this.#device.pending
    return retirable(token, this.#connection?.session) ? this.#retireLate(token) : this.#record()
  }
  // An image between approval and saving checks its key before it is saved.
  // Adopt only when none is in progress, so a paid result is never dropped.
  async #settle(signal: AbortSignal) {
    const deadline = Date.now() + renewalTiming.settle
    while (this.#busy || this.#activityLevel() === 'picture') {
      if (Date.now() > deadline) throw new Problem('busy')
      await sleep(renewalTiming.poll, undefined, { signal }).catch(() => undefined)
      if (signal.aborted) throw new Problem('cancelled')
    }
    if (signal.aborted) throw new Problem('cancelled')
    this.#busy = true
  }
  // Keep the workspace, conversations, drafts and attachments. Only account
  // labels and group-scoped caches follow the new consent. Usage counters
  // belong to the replaced keys and are read again.
  #adopted() {
    const s = this.state
    const next = this.#connection!.session
    s.account = next.account
    s.wallets = allowedWallets(next)
    const granted = new Set(s.wallets.map(w => w.groupId))
    // Even a retained group ID can now belong to a different key or grant.
    // Keep only the intended selection while its new catalogue is loading.
    const loaded = Object.keys(s.catalogs ?? {}).map(Number)
    this.#catalogSequence++
    this.#preferred = s.walletId ? this.#choice(s.walletId) : undefined
    s.catalogs = {}
    s.models = []
    s.model = undefined
    this.#nativeUsage.clear()
    s.walletUsage = undefined
    s.usage = undefined
    const remembered = this.#profile.defaultWallet
    s.defaultWallet = remembered !== undefined && granted.has(remembered) ? remembered : next.account.groupId
    if (s.walletId === undefined || !granted.has(s.walletId)) {
      s.walletId = s.defaultWallet
      this.#preferred = undefined
    }
    for (const group of loaded)
      for (const notify of this.#catalogListeners) notify(group)
  }
  #owner() {
    if (!this.#connection) throw new Problem('expired')
    return this.#connection.session.owner
  }
  async #restore(folder: string) {
    const owner = this.#owner()
    const selected = await admitSelection(this.#workspaceRoots, folder)
    const absolute = await workspace(selected)
    const records = await this.#host.store.history(owner, absolute, this.#device)
    for (const task of records.tasks) {
      for (const turn of task.turns) {
        // Before 0.2.1 the desktop cloned plain answers into unsaved Markdown
        // cards. Retire only that exact clone. Never remove a saved document.
        const old = turn.drafts[0]
        if (
          turn.phase === 'done' &&
          turn.drafts.length === 1 &&
          !old.saved &&
          old.name === '答复-' + turn.id.slice(0, 8) + '.md' &&
          old.body === turn.answer
        )
          turn.drafts = []
        finishOperations(turn)
        if (!['done', 'failed', 'stopped'].includes(turn.phase)) {
          interruptWorkflow(turn.workflow, true)
          turn.phase = 'stopped'
          turn.error = 'cancelled'
        }
      }
    }
    await admitSelection(this.#workspaceRoots, absolute)
    if (owner !== this.#owner()) throw new Problem('workspace')
    await this.#host.store.folder(owner, absolute, this.#device)
    this.#inputs = []
    this.state.attachments = []
    this.state.workspace = absolute
    this.state.tasks = records.tasks
    this.state.draft = records.draft ?? {}
    this.state.currentTask = undefined
    const ledger = this.state.draft.wallet ?? this.state.defaultWallet!
    if (
      records.draft === undefined &&
      !this.state.draft.preferredModel &&
      !this.#choice(ledger) &&
      ledger === this.state.account?.groupId
    )
      this.state.draft.preferredModel = records.model
    // Restoring a saved draft is not a new request to link its wallet.
    await this.#focus(undefined, false)
  }
  async #save() {
    const { workspace: location, tasks, draft } = this.state
    if (location) {
      await admitSelection(this.#workspaceRoots, location)
      await this.#host.store.save(this.#owner(), location, { tasks, draft }, this.#device)
    }
  }
  async #sync(restore = false, link = false, discover = false) {
    const c = this.#connection
    if (!c) throw new Problem('expired')
    if (restore) await this.#loadProfile()
    const wallet = this.state.walletId!
    const selected = this.#wallet(wallet)
    // Restore existing access if usable as-is. A decision or an explicit
    // request to use the old account must precede any rotation or lazy bind.
    if (!this.#ready && this.state.deliveryChoice) {
      if (c.session.account.expires <= Date.now()) throw new Problem('expired')
      if (c.session.renewAt <= Date.now() || !selected.keyId) return
    }
    const last = this.#preferred ?? this.state.model
    if (!discover) {
      this.state.model = undefined
      this.state.models = this.state.catalogs?.[wallet] ?? []
    }
    let error: Issue | undefined
    if (!discover) this.state.usage = undefined
    if (link && !selected.keyId) await c.access(wallet)
    const [catalog, billing] = await Promise.allSettled([
      c.models(undefined, wallet, discover ? 'sync' : 'refresh'),
      c.usage(wallet)
    ])
    if (this.#connection !== c || this.#closing || this.state.walletId !== wallet) return
    for (const result of [catalog, billing]) {
      if (result.status === 'rejected' && ['expired', 'noGroup'].includes(issue(result.reason)))
        throw result.reason
    }
    if (catalog.status === 'rejected') error = issue(catalog.reason)
    else {
      if (this.state.catalogs?.[wallet] !== catalog.value) throw new Problem('catalogChanged')
      const choices = this.#choices(wallet, catalog.value)
      const next = last ?? (discover ? undefined : choices[0]?.id)
      if (!next) error = choices.length ? 'model' : 'noModels'
      else if (!this.#choices(wallet, catalog.value, 'chat').some(m => m.id === next)) error = 'model'
      else this.state.model = this.#preferred = next
    }
    if (billing.status === 'rejected') error ??= issue(billing.reason)
    else if (billing.value) this.#recordUsage(wallet, billing.value)
    if (!discover && catalog.status === 'fulfilled' && (restore || !this.state.workspace) &&
        (this.state.models.length || c.catalogStatus(wallet).revision)) {
      const dir = await this.#host.store.last(this.#owner(), this.#device)
      if (dir) {
        await this.#restore(dir)
        // The saved draft has its own group and exact prior selection.
        // Its resolution takes precedence over the cold-start suggestion.
        if (error === 'noModels' || error === 'model') error = undefined
      }
    }
    this.state.issue = error ?? this.state.issue
  }
  async #start({
    text,
    task: id,
    workflow: choice,
    chatOnly,
    graph,
    history,
    confirmedRequests
  }: Extract<Action, { type: 'run' }>) {
    const s = this.state
    const connection = this.#connection
    if (!connection || !s.workspace) throw new Problem('workspace')
    if (id !== s.currentTask) throw new Problem('invalid')
    if (typeof text !== 'string' || !text.trim() || text.length > 12000) throw new Problem('invalid')
    if (choice !== undefined && graph !== undefined) throw new Problem('workflow')
    const prefs = this.#preferences(id)
    if (prefs.wallet !== undefined && prefs.wallet !== s.walletId) throw new Problem('noGroup')
    const wallet = this.#wallet(s.walletId!)
    const model = s.models.find(m => m.id === s.model)
    if (!model) throw new Problem('model')
    const currentCatalog = connection.catalogGuard(wallet.groupId, true, 'run')
    await connection.ensureCatalog(wallet.groupId)
    if (!currentCatalog()) throw new Problem('catalogChanged')
    if (!graph && !model.images && this.#inputs.some(f => f.info.image)) throw new Problem('image')
    await admitSelection(this.#workspaceRoots, s.workspace)
    await workspace(s.workspace)
    const summary = Array.from(text.trim().split('\n')[0].replace(/\s+/g, ' '))
    const title = summary.slice(0, 42).join('') + (summary.length > 42 ? '…' : '')
    const task = id
      ? s.tasks.find(t => t.id === id)
      : ({ ...s.draft, id: randomUUID(), title, updated: Date.now(), turns: [] } as Task)
    if (!task) throw new Problem('invalid')
    const mode = permission(prefs.permission ?? s.defaultPermission)
    const stamp = mode === 'chat' ? undefined : await rootStamp(s.workspace)
    if (stamp && prefs.rootStamp && prefs.rootStamp !== stamp) throw new Problem('access')
    const document = chatOnly ? undefined : requestedDocument(text)
    // This SDK worker does not implement native agent delegation. Never
    // interpret a saved delegate request as consent in a different runner.
    if (graph?.delegateRoutes?.length) throw new Problem('graphRoute')
    const purpose = mode !== 'chat' || document || choice !== undefined ? 'tools' : 'chat'
    // attach() retains the source metadata and produces text or image blocks.
    // Text extraction does not invoke a native provider file capability.
    if (this.#inputs.some(f => !['text', 'image'].includes(f.block.type))) throw new Problem('file')
    if (!graph && !connection.canUse(wallet.groupId, model.id, purpose)) throw new Problem('modelUnavailable')
    const flow =
      graph !== undefined
        ? commandPlan(graph, s.wallets ?? [])
        : choice === undefined
          ? undefined
          : planWorkflow(
              choice,
              text,
              model.id,
              wallet.platform,
              modelOptions(s.models, 'graph').options.map(m => m.id)
            )
    if (flow?.profile === 'graph') {
      if (flow.stages.some(row => !row.wallet || !connection.canUse(row.wallet, row.model)))
        throw new Problem('modelUnavailable')
      if (referencePlan(flow).impossible) throw new Problem('graphInputs')
      checkSdkReview(flow, !!document, mode !== 'chat', confirmedRequests)
    }
    const current = flow ? prompt(undefined, text, this.#inputs) : []
    if (flow && flow.profile !== 'graph') {
      const total = workflowCeiling(flow.profile, mode !== 'chat')
      if (total > reviewThreshold && confirmedRequests !== total) throw new Problem('workflow')
      validateModels(flow, s.models, current)
      for (const stage of flow.stages) {
        if (!connection.canUse(wallet.groupId, stage.model))
          throw new Problem('modelUnavailable')
        stage.wallet = wallet.groupId
        stage.walletName = wallet.group
      }
    }
    const context = contextFor(s.personalMemory, task.memory)
    const last = flow?.outputs ? undefined : flow?.stages.at(-1)
    // Separate outputs never take history. Only the single final destination
    // can receive the choice, including when two groups offer the same model.
    const target = { wallet: last?.wallet ?? wallet.groupId, model: last?.model ?? model.id }
    const blocks = prompt(flow?.outputs ? undefined : task, text, this.#inputs, document, history, target)
    const turn: Turn = {
      workflow: flow,
      permission: mode,
      id: randomUUID(),
      model: flow?.outputs
        ? tr('并列输出 · ') + flow.outputs.length + tr(' 份', flow.outputs.length)
        : (last?.model ?? model.id),
      wallet: flow?.outputs ? undefined : (last?.wallet ?? wallet.groupId),
      walletName: flow?.outputs ? undefined : (last?.walletName ?? wallet.group),
      memoryUsed: context ? { account: !!context.account, task: !!context.task } : undefined,
      input: text,
      answer: '',
      files: this.#inputs.map(i => i.info.name),
      drafts: [],
      at: Date.now(),
      phase: 'starting',
      steps: 0
    }
    const before = {
      draft: s.draft,
      tasks: s.tasks,
      updated: task.updated,
      wallet: task.wallet,
      model: task.preferredModel,
      permission: task.permission,
      stamp: task.rootStamp
    }
    if (this.#closing || this.#signingOut || connection.signal.aborted) throw new Problem('cancelled')
    if (!id) s.draft = {}
    task.permission = mode
    task.rootStamp = stamp
    task.wallet = wallet.groupId
    task.preferredModel = model.id
    task.updated = turn.at
    task.turns.push(turn)
    s.tasks = [task, ...s.tasks.filter(t => t.id !== task.id)]
    try {
      await this.#save()
    } catch (e) {
      task.turns.pop()
      s.draft = before.draft
      s.tasks = before.tasks
      task.updated = before.updated
      task.permission = before.permission
      task.rootStamp = before.stamp
      task.wallet = before.wallet
      task.preferredModel = before.model
      throw e
    }
    // The write can race quit. Preserve the accepted turn without launching
    // a worker after close has already taken its snapshot of active jobs.
    if (this.#closing || this.#signingOut || connection.signal.aborted) {
      turn.phase = 'stopped'
      turn.error = 'cancelled'
      interruptWorkflow(turn.workflow, true)
      if (connection === this.#connection) await this.#save()
      return
    }
    s.currentTask = s.active = task.id
    this.#inputs = []
    s.attachments = []
    const stop = new AbortController()
    const done = this.#perform(
      connection,
      currentCatalog,
      model,
      blocks,
      current,
      turn,
      stop.signal,
      document,
      context,
      stamp
    )
      .catch(() => {
        s.issue = 'storage'
      })
      .finally(() => {
        this.#job = undefined
        s.active = undefined
        this.#emit()
      })
    this.#job = { stop, done }
  }
  async #perform(
    connection: Connection,
    currentCatalog: () => boolean,
    model: Snapshot['models'][number],
    blocks: Block[],
    current: Block[],
    turn: Turn,
    signal: AbortSignal,
    document?: Options['document'],
    context?: Options['context'],
    stamp?: string
  ) {
    let expires = false
    try {
      const options: Options = {
        connection,
        tuning: sdkTuning(allowedWallets(connection.session).map(w => w.groupId), group => this.#memory(group)),
        currentCatalog: turn.workflow?.profile === 'graph' ? undefined : currentCatalog,
        context,
        environment: this.hostEnvironment(),
        onWorkerStopFailure: () => {
          ++this.#workerStopFailures
        },
        wallet: this.state.walletId,
        tools:
          turn.permission && turn.permission !== 'chat' && stamp
            ? this.#decisions.bind(turn, this.state.workspace!, stamp, turn.permission, () => this.#emit())
            : undefined,
        document,
        runtime: this.#host.runtime,
        model,
        signal,
        blocks,
        phase: (phase, steps) => {
          turn.phase = phase
          turn.steps = steps
          this.#emit()
        },
        // Keep the renderer informed through phase events. The SDK may
        // receive a private prefix with no opening tag on the wire.
        delta: () => {}
      }
      const output = turn.workflow
        ? await runWorkflow(options, turn.workflow, current, async () => {
            this.#emit()
            await this.#save()
          })
        : await execute(options)
      if (signal.aborted) throw new Problem('cancelled')
      turn.drafts = output.drafts
      turn.answer = turn.drafts.some(d => d.body.trim() === output.answer.trim()) ? '' : output.answer
      turn.phase = 'done'
    } catch (e) {
      turn.error = signal.aborted ? 'cancelled' : issue(e, 'engine')
      if (turn.error === 'firstRequestSize') turn.steps = 0
      turn.phase = turn.error === 'cancelled' ? 'stopped' : 'failed'
      interruptWorkflow(turn.workflow, turn.phase === 'stopped')
      expires = turn.error === 'expired'
      updateSelectionAfterFailure(this.state, turn.error)
    }
    finishOperations(turn)
    this.#emit()
    await this.#save()
    if (!signal.aborted && !expires && turn.error !== 'firstRequestSize') {
      try {
        const wallets = new Set([
          this.state.walletId!,
          ...(turn.workflow?.stages ?? []).filter(row => row.steps > 0 && row.wallet).map(row => row.wallet!)
        ])
        for (const w of wallets) {
          if (signal.aborted) break
          const billed = await connection.usage(w)
          this.#recordUsage(w, billed)
        }
      } catch (e) {
        this.state.issue = issue(e)
        expires = issue(e) === 'expired'
      }
    }
    if (expires && !signal.aborted) {
      this.#job = undefined
      await this.#handle(new Problem('expired'))
    }
  }
  async action(a: Action, streamGrace?: Promise<void>) {
    if (!this.#ready || this.#closing) throw new Problem('busy')
    if (this.state.restoreBlocked) return this.state
    if (a.type === 'cancelDelivery') {
      const choice = this.state.deliveryChoice
      if (choice?.working && choice.ticket === a.ticket) {
        if (choice.mode === 'login') this.#pairing?.abort()
        else this.cancelRenewal()
      }
      return this.state
    }
    if (a.type === 'cancelLogin' || (a.type === 'logout' && this.#pairing && !this.#connection)) {
      this.#pairing?.abort()
      return this.state
    }
    if (a.type === 'stop') {
      this.#job?.stop.abort()
      return this.state
    }
    if (a.type === 'approve' || a.type === 'answer') {
      try {
        this.#decisions.reply(a)
      } catch (e) {
        this.state.issue = issue(e)
      }
      return this.state
    }
    if (a.type === 'logout') {
      if (this.#signingOut) return this.#signingOut
      if (this.#loggingOut) return this.#logoutResult(this.#loggingOut)
      if (this.#connection)
        return (this.#signingOut = this.#signOut(this.#connection, streamGrace).finally(() => {
          this.#signingOut = undefined
        }))
    }
    if (a.type === 'deliveryChoice') {
      const connection = this.#connection
      try {
        const updated = await this.#track(
          this.#decideDelivery(a.ticket, a.decision, connection ? 'renewal' : 'login')
        )
        if (
          connection &&
          this.#connection === connection &&
          !this.#closing &&
          (updated || (!this.state.workspace && (a.decision === 'later' || a.decision === 'discard')))
        )
          await this.#sync(!this.state.workspace)
      } catch (e) {
        if (connection === this.#connection && issue(e) !== 'busy') await this.#handle(e)
      }
      return this.state
    }
    if (this.#busy) return this.state
    this.#busy = true
    try {
      if (a.type === 'state') return this.state
      this.state.issue = undefined
      this.state.exported = undefined
      if (a.type === 'login') await this.#login()
      else if (a.type === 'retryRevoke') {
        if (!this.#connection) await this.#checkSignedOut()
        if (this.#revokePending()) await this.#retryRevoke()
      } else if (!this.#connection) throw new Problem('expired')
      else if (a.type === 'manage') await this.#host.open(this.#host.origin + '/usage')
      else if (a.type === 'openProfile') await this.#host.open(this.#host.origin + '/profile')
      else if (a.type === 'theme' && ['light', 'dark', 'system'].includes(a.theme)) {
        this.#device.theme = this.state.theme = a.theme
        this.state.dark = this.#host.theme(a.theme)
        await this.#host.store.write(this.#device)
        this.#emit()
      } else if (this.#job) throw new Problem('busy')
      else if (a.type === 'sync') await this.#sync(false, false, true)
      else if (a.type === 'permission') {
        if (!validPermission(a.mode) || (['auto', 'full'].includes(a.mode) && a.acknowledged !== true))
          throw new Problem('invalid')
        if (a.scope === 'default') await this.#updateProfile({ ...this.#profile, defaultPermission: a.mode })
        else if (a.scope === 'session' && a.task === this.state.currentTask && this.state.workspace) {
          const stamp = a.mode === 'chat' ? undefined : await rootStamp(this.state.workspace)
          await this.#edit(a.task, { permission: a.mode, rootStamp: stamp })
        } else throw new Problem('invalid')
      } else if (a.type === 'focus') await this.#focus(a.task)
      else if (a.type === 'wallet') await this.#choose(a)
      else if (a.type === 'catalog') await this.#catalog(a.wallet)
      else if (a.type === 'memory') {
        const book = checkedBook(a.book)
        if (a.scope === 'account') await this.#updateProfile({ ...this.#profile, memory: book })
        else if (a.scope === 'task' && a.task === this.state.currentTask)
          await this.#edit(a.task, { memory: book })
        else throw new Problem('invalid')
      } else if (a.type === 'storeTemplate') {
        const name = typeof a.name === 'string' ? a.name.trim() : ''
        const templates = this.#profile.templates ?? []
        if (!name || name.length > 48 || /[\0\n\r]/.test(name) || templates.some(t => t.name === name))
          throw new Problem('invalid')
        if (templates.length >= templateLimit) throw new Problem('limit')
        const graph = checkedGraph(a.graph, this.state.wallets ?? [])
        if (!graph.nodes.length) throw new Problem('graph')
        if (Buffer.byteLength(JSON.stringify([graph, ...templates])) > 8 * 1024 * 1024)
          throw new Problem('limit')
        await this.#updateProfile({
          ...this.#profile,
          templates: [{ id: randomUUID(), name, graph }, ...templates]
        })
      } else if (a.type === 'removeTemplate') {
        const templates = this.#profile.templates ?? []
        if (!templates.some(t => t.id === a.id)) throw new Problem('invalid')
        if (Object.values(this.#profile.routes ?? {}).includes(a.id)) throw new Problem('routeInUse')
        await this.#updateProfile({ ...this.#profile, templates: templates.filter(t => t.id !== a.id) })
      } else if (a.type === 'graph') {
        if (a.task !== this.state.currentTask) throw new Problem('invalid')
        await this.#edit(a.task, {
          graph: a.graph === undefined ? undefined : checkedGraph(a.graph, this.state.wallets ?? [])
        })
      } else if (a.type === 'workspace') {
        const dir = await this.#host.folder()
        if (dir) await this.#restore(dir)
      } else if (a.type === 'model') {
        const choice = this.#choices(this.state.walletId!, this.state.models, 'chat').find(m => m.id === a.id)
        if (!choice) throw new Problem('model')
        if (!choice.images && this.#inputs.some(f => f.info.image)) throw new Problem('image')
        const wallet = this.state.walletId!
        this.#wallet(wallet)
        const current = this.#connection.catalogGuard(wallet)
        if (!current()) throw new Problem('catalogChanged')
        if (this.state.workspace) await this.#edit(this.state.currentTask, { preferredModel: choice.id })
        if (!current() || !this.state.models.some(m => m.id === choice.id)) throw new Problem('catalogChanged')
        this.state.model = this.#preferred = choice.id
        await this.#updateProfile(this.#profile, { group: wallet, model: choice.id })
      } else if (a.type === 'run') {
        try {
          await (this.#starting = this.#start(a))
        } finally {
          this.#starting = undefined
        }
      } else if (!this.state.workspace) throw new Problem('workspace')
      else if (a.type === 'clearInputs') {
        this.#inputs = []
        this.state.attachments = []
      } else if (a.type === 'attach' || a.type === 'detach') {
        if (a.type === 'attach') {
          const paths = await this.#host.files(this.state.workspace)
          const images = this.state.models.find(m => m.id === this.state.model)?.images
          this.#inputs = await attach(paths, this.#inputs, !!images).catch(e => {
            throw new Problem(issue(e, 'file'))
          })
        } else if (a.type === 'detach') this.#inputs = this.#inputs.filter(f => f.info.id !== a.id)
        this.state.attachments = this.#inputs.map(i => i.info)
      } else if (a.type === 'exportAnswer') {
        // Resolve the reviewed answer from this account. Nothing from the
        // renderer can specify the content, destination or a local path.
        const turn = this.state.tasks.flatMap(t => t.turns).find(t => t.id === a.id)
        if (!turn || turn.phase !== 'done' || !turn.answer.trim()) throw new Problem('invalid')
        await this.#export('AG-' + turn.id.slice(0, 8) + '.md', turn.answer)
      } else if ('id' in a) {
        const file = this.state.tasks
          .flatMap(t => t.turns)
          .flatMap(t => t.drafts)
          .find(d => d.id === a.id)
        if (!file) throw new Problem('invalid')
        const dir = this.state.workspace
        if (a.type === 'save') {
          await saveNew(dir, file, this.#host.renderPDF)
          file.saved = true
          await this.#save()
        } else if (a.type === 'open' || a.type === 'show') {
          await this.#host.reveal(await verified(dir, file), a.type === 'open')
        } else if (a.type === 'export') {
          await this.#export(file.name, file.body)
        } else throw new Problem('invalid')
      } else throw new Problem('invalid')
    } catch (e) {
      await this.#handle(e)
    } finally {
      this.#busy = false
    }
    return this.state
  }
  async #export(name: string, body: string) {
    if (!safeName(name) || !exportableBody(body)) throw new Problem('document')
    const dest = await this.#host.exportPath(this.state.workspace!, name)
    if (!dest) return
    let file
    try {
      file = draft(basename(dest), body)
    } catch {
      throw new Problem('document')
    }
    await saveNew(dirname(dest), file, this.#host.renderPDF)
    this.state.exported = file.name
  }
  // A native session has its own layout and book. It must never inherit
  // the graph, conversation or permission grant of the old task surface.
  async nativeSettings(session: string, edit?: Pick<SessionPreferences, 'graph' | 'memory'>) {
    if (!this.#connection || this.#closing) throw new Problem('expired')
    if (typeof session !== 'string' || !/^[a-zA-Z0-9_.:-]{1,180}$/.test(session)) throw new Problem('invalid')
    const owner = this.#owner()
    const data = await this.#host.store.native(owner, session)
    if (edit) {
      if ('graph' in edit)
        data.graph = edit.graph === undefined ? undefined : checkedGraph(edit.graph, this.state.wallets ?? [])
      if ('memory' in edit) data.memory = checkedBook(edit.memory!)
      await this.#host.store.saveNative(owner, session, data)
    }
    return data
  }
  async nativeTrace(session: string, turn: Turn | undefined, connection: Connection) {
    const current = () => connection === this.#connection && !connection.signal.aborted && !this.#closing
    if (!current()) throw new Problem('expired')
    if (typeof session !== 'string' || !/^[a-zA-Z0-9_.:-]{1,180}$/.test(session)) throw new Problem('invalid')
    const owner = connection.session.owner
    if (turn) await this.#host.store.saveTrace(owner, session, turn)
    const result = turn ?? (await this.#host.store.trace(owner, session))
    if (!current() || connection.session.owner !== owner) throw new Problem('expired')
    return result
  }
  product(expected?: Connection) {
    const s = this.state
    if (!s.account || this.#closing || (expected && expected !== this.#connection))
      throw new Problem('expired')
    const groups = (s.wallets ?? []).map(({ groupId, group, platform, keyId }) => ({
      groupId,
      group,
      platform,
      linked: !!keyId,
      ...this.#connection?.catalogStatus(groupId),
      generation: this.#connection?.imageAccess(groupId),
      paused: this.#connection?.paused(groupId) === true
    }))
    return {
      name: s.account.name,
      catalogSequence: this.#catalogSequence,
      theme: s.theme,
      expires: s.account.expires,
      groups,
      catalogs: Object.fromEntries(
        Object.entries(s.catalogs ?? {}).map(([k, v]) => [
          Number(k),
          this.#connection?.catalogStatus(Number(k)).stale
            ? []
            : tuneModels(Number(k), v, tuningBook(Number(k), this.#memory(Number(k)))).map(m =>
                this.#connection?.catalogStatus(Number(k)).needsVerification
                  ? routeModel(m)
                  : m.pricing ? { ...m, priceText: priceText(m.pricing) } : m
              )
        ])
      ) as Record<number, Model[]>,
      usage: s.walletUsage ?? {},
      defaultGroup: s.defaultWallet,
      selected: s.walletId,
      model: s.model,
      imageShortcut: !this.#profile.toolLinks?.muted.includes('image'),
      hideSidebarUsage: this.#profile.hideSidebarUsage === true,
      routes: this.#profile.routes ?? {},
      layouts: (this.#profile.templates ?? []).map(({ id, name, graph }) => ({
        id,
        name,
        count: graph.nodes.length
      })),
      modelMemory: Object.fromEntries(groups.flatMap(g => {
        const saved = this.#memory(g.groupId)
        return !saved || g.stale || g.paused || !g.linked ? [] : [[g.groupId, visibleMemory(saved)]]
      })),
      preferred: Object.fromEntries(groups.flatMap(g => {
        const id = this.#memory(g.groupId)?.defaultModel
        return id && this.#connection?.canUse(g.groupId, id) ? [[g.groupId, id]] : []
      })) as Record<number, string>,
      pins: this.#profile.pins ?? [],
      replies: this.#profile.replies ?? [],
      // The Cancel handle lives only on this attempt and its public snapshots.
      renewal: this.#renewal && {
        attempt: this.#renewal.attempt,
        code: this.#renewal.code,
        waiting: this.#renewal.waiting === true,
        saving: this.#renewal.saving === true
      },
      renewalChoice: s.deliveryChoice?.mode === 'renewal' ? s.deliveryChoice : undefined,
      renewalCancellation: this.#cancelIssue(),
      lab: s.lab
    }
  }
  // DSH's browser storage dies with its private port and renderer. Keep a
  // small plain-text mirror in the encrypted device record, never in a
  // model request, profile response or history import. Logout clears it.
  #saveDraft?: NodeJS.Timeout
  #draftWrite?: Promise<boolean>
  #draftPending = false
  async unsent(workspace: string, id: unknown, text?: unknown) {
    if (
      !this.#connection ||
      this.#closing ||
      this.#connection.signal.aborted ||
      workspace !== this.state.workspace
    )
      throw new Problem('expired')
    if (!sessionRef(id)) throw new Problem('invalid')
    const key = checksum(JSON.stringify([this.#owner(), workspace, id]))
    const current = this.#device.unsent ?? {}
    if (text === undefined) return current[key] ?? ''
    if (typeof text !== 'string') throw new Problem('invalid')
    if (current[key] === text || (!text && !current[key])) return
    const next = { ...current }
    delete next[key]
    const tooLarge = Buffer.byteLength(text, 'utf8') > 65536
    if (text && !tooLarge) next[key] = text
    if (Object.keys(next).length > 64 || Buffer.byteLength(JSON.stringify(next)) > 524288)
      throw new Problem('limit')
    this.#device.unsent = next
    this.#queueUnsent()
    if (tooLarge) throw new Problem('limit')
  }
  #queueUnsent() {
    clearTimeout(this.#saveDraft)
    this.#saveDraft = setTimeout(() => this.#flushUnsent(), 350)
  }
  #flushUnsent() {
    this.#saveDraft = undefined
    this.#draftPending = true
    const write: Promise<boolean> = this.#host.store
      .write(this.#device)
      .then(
        () => true,
        () => false
      )
      .then(saved => {
        if (this.#draftWrite === write) {
          this.#draftPending = false
          if (!saved && !this.#closing) {
            this.state.issue = 'storage'
            this.#emit()
          }
        }
        return saved
      })
    this.#draftWrite = write
  }
  // Once the client record holds a Session's draft, or has seen DSH send or
  // clear it, a plain-text copy kept for that Session is older. Restoring it
  // would bring back text that was already sent, so remove it.
  #retireUnsent(owner: string, sessions: string[]) {
    const unsent = this.#device.unsent
    if (!unsent || !sessions.length || this.#closing || this.#connection?.session.owner !== owner) return
    const next = { ...unsent }
    for (const id of sessions) delete next[checksum(JSON.stringify([owner, this.state.workspace, id]))]
    if (Object.keys(next).length === Object.keys(unsent).length) return
    this.#device.unsent = next
    this.#queueUnsent()
  }
  // DSH's own layout, schedule preferences and drafts with @references for
  // this site and account (client-state.ts). They stay in the encrypted
  // device store, outside model requests, profile responses and history
  // imports. Sign-out attempts removal. A new authorization requires it.
  #client?: ClientSlot
  #clientEpoch = 0
  #clientWrite?: Promise<void>
  async clientState(connection: Connection): Promise<ClientLink> {
    const epoch = this.#clientEpoch
    const signedIn = () => epoch === this.#clientEpoch && connection === this.#connection && !this.#closing
    if (!signedIn() || connection.signal.aborted) throw new Problem('expired')
    const owner = connection.session.owner
    if (this.#client?.owner !== owner) {
      // Only a missing file starts empty. On failure leave the slot unset
      // so reopening retries the read and sign-out can still retire the grant.
      const stored = await this.#host.store.clientState(owner, this.#device).catch(() => {
        throw new Problem('storage')
      })
      if (!signedIn() || connection.signal.aborted) throw new Problem('expired')
      if (this.#client?.owner !== owner) {
        const state = new ClientState(stored)
        this.#client = {
          owner,
          state,
          dirty: false,
          watchers: new Set(),
          stored: state.record().entries[admissionKey]?.v ?? null
        }
      }
    }
    const client = this.#client!
    // A closing window still saves its last copy. Sign-out does not.
    const current = () => epoch === this.#clientEpoch && this.#client === client
    // Unconfirmed sends stay with a personal identity (admission-store.mjs).
    return admissionLink(connection.session, {
      seed: () => (current() ? client.state.seed() : null),
      apply: (entries, over) => {
        if (!current()) return
        if (client.state.apply(entries, over) || (client.dirty && !client.timer)) {
          client.dirty = true
          clearTimeout(client.timer)
          client.timer = undefined
          // DSH emptied a saved draft after the Host accepted it, or AG wrote
          // ahead a send that may still be admitted. Save now, so a crash
          // cannot restore text that was already sent, nor lose the record
          // that keeps its resend under one request ID.
          if (client.state.urgent) void this.#saveClient(client)
          else client.timer = setTimeout(() => void this.#saveClient(client), 350)
        }
        this.#clientStatus(client)
      },
      flush: () => this.#saveClient(client),
      watch: listener => {
        client.watchers.add(listener)
        return () => void client.watchers.delete(listener)
      },
      // The write-ahead handshake of a send: save now, then confirm that this
      // account's record, while still signed in, holds exactly this value.
      save: async admission => {
        const live = () =>
          current() && signedIn() && !connection.signal.aborted && connection.session.owner === owner
        if (!live()) return 'failed'
        await this.#saveClient(client)
        return live() && !client.failed && client.stored === admission ? 'saved' : 'failed'
      }
    })
  }
  #clientStatus(client: ClientSlot) {
    if (this.#client !== client) return
    const unsaved = client.state.unsaved(client.failed)
    for (const listener of [...client.watchers]) listener(unsaved)
  }
  #saveClient(client: ClientSlot) {
    clearTimeout(client.timer)
    client.timer = undefined
    if (client.dirty && this.#client === client) {
      client.dirty = false
      const known = client.state.known()
      const record = client.state.record()
      const admission = record.entries[admissionKey]?.v ?? null
      // The store serializes its writes: they complete in this order.
      this.#clientWrite = this.#host.store.saveClientState(client.owner, record, this.#device).then(
        () => {
          client.stored = admission
          if (this.#client !== client) return
          if (client.failed) {
            client.failed = false
            this.#clientStatus(client)
          }
          this.#retireUnsent(client.owner, known)
        },
        () => {
          if (this.#client === client) {
            client.dirty = true
            client.failed = true
            this.#clientStatus(client)
          }
          if (!this.#closing) {
            this.state.issue = 'storage'
            this.#emit()
          }
        }
      )
    }
    return this.#clientWrite ?? Promise.resolve()
  }
  #endClient() {
    this.#clientEpoch++
    clearTimeout(this.#client?.timer)
    this.#client?.watchers.clear()
    this.#client = undefined
  }
  async changeLinks(id: unknown, pin: unknown, from: unknown) {
    if (this.#busy || this.#closing || !this.#ready || !this.#connection) throw new Problem('busy')
    if (!sessionRef(id)) throw new Problem('invalid')
    const profile = { ...this.#profile }
    if (typeof pin === 'boolean') {
      const next = (profile.pins ?? []).filter(key => key !== id)
      if (pin) next.unshift(id)
      if (next.length > 128) throw new Problem('limit')
      profile.pins = next
    } else {
      if (!sessionRef(from) || from === id) throw new Problem('invalid')
      profile.replies = [{ from, to: id }, ...(profile.replies ?? []).filter(edge => edge.to !== id)].slice(
        0,
        128
      )
    }
    this.#busy = true
    try {
      await this.#updateProfile(profile)
      return this.product()
    } finally {
      this.#busy = false
      this.#emit()
    }
  }
  async setTuning(group: number, id: string, cap: unknown, child: unknown) {
    if (this.#busy || this.#closing || !this.#ready || !this.#connection) throw new Problem('busy')
    this.#wallet(group)
    const m = this.state.catalogs?.[group]?.find(m => m.id === id)
    if (!m) throw new Problem('model')
    const value = checkedTuning(m, cap, child)
    this.#busy = true
    try {
      await this.#storeProfile(undefined, this.#editModel(group, saved => remember(saved, [m], { model: id }, value)))
      return this.product()
    } finally {
      this.#busy = false
      this.#emit()
    }
  }
  async setRoutes(prefs: unknown) {
    if (this.#busy || this.#closing || !this.#ready || !this.#connection) throw new Problem('busy')
    const routes = checkedRoutes(prefs, this.#profile.templates ?? [], this.state.wallets ?? [])
    this.#busy = true
    try {
      await this.#updateProfile({ ...this.#profile, routes })
      return this.product()
    } finally {
      this.#busy = false
      this.#emit()
    }
  }
  async deviceSettings(edit?: { note: unknown; revision: unknown; paused: unknown }, register = false) {
    const connection = this.#connection
    if (!connection || this.#closing || !this.#ready || this.#busy) throw new Problem('busy')
    this.#busy = true
    try {
      const installation = await this.#host.store.identity(this.#device)
      if (this.#connection !== connection || this.#closing) throw new Problem('expired')
      const groups = allowedWallets(connection.session)
      let input: { note: string; revision: number; paused: number[] } | undefined
      if (edit) {
        if (
          !validRemark(edit.note) ||
          typeof edit.revision !== 'number' ||
          !Number.isSafeInteger(edit.revision) ||
          edit.revision < 0 ||
          !Array.isArray(edit.paused) ||
          edit.paused.length > groups.length ||
          new Set(edit.paused).size !== edit.paused.length ||
          !edit.paused.every(id => groups.some(g => g.groupId === id))
        )
          throw new Problem('invalid')
        input = { note: edit.note, revision: edit.revision, paused: edit.paused }
      }
      if (register) await connection.register(installation)
      if (connection.session.deviceId) {
        if (connection.session.deviceId !== installation.id) throw new Problem('expired')
        const current = await connection.device(input)
        const previous = this.#profile.localDevice
        if (!previous) return current
        if (!input) {
          // Keep legacy pauses local until the user explicitly saves. A note
          // written before server support is never uploaded in the background.
          const localOnly =
            !!(!current.note && previous.note) || current.keys.some(k => previous.paused.includes(k.groupId))
          return {
            ...current,
            localOnly,
            note: current.note || previous.note,
            keys: current.keys.map(k => ({ ...k, paused: k.paused || previous.paused.includes(k.groupId) }))
          }
        }
        const outside = previous.paused.filter(id => !groups.some(g => g.groupId === id))
        await this.#updateProfile({
          ...this.#profile,
          localDevice: outside.length
            ? { note: '', paused: outside, revision: previous.revision + 1 }
            : undefined
        })
        connection.setLocalPauses(outside)
        return current
      }
      // Older AG deployments have no supervisor service. Local pause still
      // applies to both native and directed traffic, and is labelled local.
      let data = this.#profile.localDevice ?? { note: '', paused: [], revision: 0 }
      if (input) {
        if (data.revision !== input.revision) throw new Problem('deviceConflict')
        const outside = data.paused.filter(id => !groups.some(g => g.groupId === id))
        data = { ...input, paused: [...outside, ...input.paused], revision: data.revision + 1 }
        await this.#updateProfile({ ...this.#profile, localDevice: data })
        connection.setLocalPauses(data.paused)
      }
      const canRegister = await connection.supportsRegistration().catch(() => false)
      return {
        id: installation.id,
        managed: false,
        remote: false,
        canRegister,
        note: data.note,
        revision: data.revision,
        keys: groups.map(g => ({
          groupId: g.groupId,
          group: g.group,
          keyId: g.keyId,
          name: '',
          paused: data.paused.includes(g.groupId)
        }))
      }
    } finally {
      this.#busy = false
    }
  }
  async saveToolLinks(toolLinks: NonNullable<Profile['toolLinks']>) {
    if (this.#busy || this.#closing || !this.#ready || !this.#connection) throw new Problem('busy')
    this.#busy = true
    try {
      await this.#updateProfile({ ...this.#profile, toolLinks })
    } finally {
      this.#busy = false
    }
  }
  // Personal environment integrations belong to this account on this device. A supervisor-managed
  // account keeps its saved record but never applies it. See environment-settings.ts.
  get #platform() {
    return this.#host.platform ?? process.platform
  }
  environmentChoices() {
    const connection = this.#connection
    if (!connection || this.#closing) throw new Problem('expired')
    return {
      platform: this.#platform,
      source: this.#host.processEnv ?? process.env,
      managed: connection.session.managed === true,
      saved: savedChoices(this.#profile.environment, this.#platform)
    }
  }
  // Store only through Product after its checks. `connection` pins the account the person
  // confirmed for, so a sign-in during the dialog cannot receive that consent.
  async setEnvironmentChoices(enabled: readonly Choice[], connection: Connection) {
    if (this.#busy || this.#closing || !this.#ready || !this.#connection) throw new Problem('busy')
    if (connection !== this.#connection || connection.signal.aborted) throw new Problem('expired')
    const next = savedChoices({ version: CONSENT_VERSION, enabled }, this.#platform)
    this.#busy = true
    try {
      await this.#updateProfile({
        ...this.#profile,
        environment: next.length ? { version: CONSENT_VERSION, enabled: next } : undefined
      })
      return next
    } finally {
      this.#busy = false
    }
  }
  // The integrations the next engine or tool worker of this account starts with.
  hostEnvironment() {
    const { platform, source, managed, saved } = this.#connection
      ? this.environmentChoices()
      : { platform: this.#platform, source: this.#host.processEnv ?? process.env, managed: true, saved: [] }
    return effectiveOptIn({ platform, source, managed, saved })
  }
  async setSidebarUsage(hidden: unknown) {
    if (typeof hidden !== 'boolean') throw new Problem('invalid')
    if (this.#busy || this.#closing || !this.#ready || !this.#connection) throw new Problem('busy')
    this.#busy = true
    try {
      await this.#updateProfile({ ...this.#profile, hideSidebarUsage: hidden })
      return this.product()
    } finally {
      this.#busy = false
      this.#emit()
    }
  }
  async refreshModels(id: number, connection: Connection, signal: AbortSignal, sync = false) {
    if (
      !this.#ready ||
      this.#closing ||
      this.#signingOut ||
      this.#loggingOut ||
      this.state.deliveryChoice ||
      this.#renewal ||
      this.#connection !== connection
    )
      throw new Problem('busy')
    // Passive reads can never open a new wallet, even after queued rotation.
    if (!this.#wallet(id).keyId || !this.state.catalogs?.[id]) throw new Problem('noGroup')
    this.#reads++
    try {
      await connection.models(signal, id, sync ? 'sync' : 'read')
    } catch (error) {
      if (issue(error) === 'expired' && this.#connection === connection && !signal.aborted)
        await this.#handle(error)
      throw error
    } finally {
      this.#reads--
    }
  }
  async productGroup(id: number, model?: string, allowLink = true) {
    if (this.#busy || this.#closing || !this.#ready || !this.#connection || this.#job)
      throw new Problem('busy')
    this.#wallet(id)
    const connection = this.#connection
    this.#busy = true
    try {
      if (model !== undefined) {
        const current = connection.catalogGuard(id)
        if (!current()) throw new Problem('catalogChanged')
        if (!this.#choices(id, this.state.catalogs?.[id] ?? []).some(m => m.id === model))
          throw new Problem('model')
        await this.#updateProfile({ ...this.#profile, defaultWallet: id }, { group: id, model })
        if (this.state.currentTask === undefined && !this.state.draft?.wallet) {
          if (this.state.workspace && this.state.draft?.preferredModel)
            await this.#edit(undefined, { preferredModel: undefined })
          if (!current() || !this.state.catalogs?.[id]?.some(m => m.id === model))
            throw new Problem('catalogChanged')
          this.state.walletId = id
          this.state.models = this.state.catalogs![id]
          this.state.model = this.#preferred = model
          this.state.usage = this.state.walletUsage?.[id]
        }
      } else {
        const models = await connection.models(undefined, id, allowLink ? 'link' : 'refresh')
        if (this.#connection !== connection || this.#closing) throw new Problem('expired')
        if (this.state.catalogs?.[id] !== models) throw new Problem('catalogChanged')
        if (!models.length) throw new Problem('noModels')
        this.#nativeUsage.add(id)
        await this.#updateNativeUsage(connection)
      }
      return this.product()
    } catch (e) {
      if (!this.#closing && this.#connection === connection) await this.#handle(e)
      throw e
    } finally {
      this.#busy = false
      this.#emit()
    }
  }
  #usageTimer?: NodeJS.Timeout
  #nativeUsage = new Set<number>()
  // Re-display an already mounted, authenticated personal view only. No
  // substitute model, fresh Host, or authority to send follows from this.
  canResumeWorkspace(connection: Connection, workspace: string) {
    return this.#ready && !this.#closing && !this.#signingOut && !this.#loggingOut && !this.#pairing &&
      !this.state.deliveryChoice && !this.state.restoreBlocked && !!this.state.account &&
      connection === this.#connection && !connection.signal.aborted &&
      connection.session.account.expires > Date.now() && this.#client?.owner === connection.session.owner &&
      !!workspace && this.state.workspace === workspace
  }
  harness(directory: string, onExit: () => void): NativeConfig {
    const connection = this.#connection
    const s = this.state
    // An existing Host can retain its connection during in-place grant
    // replacement. nativeGroups still requires an actual listed model to open.
    const model = s.model ?? (s.walletId && !s.catalogs?.[s.walletId] ? this.#preferred : undefined)
    if (!this.#ready || this.#closing || !connection || !s.workspace || !model || !s.walletId)
      throw new Problem('workspace')
    if (!connection.canUse(s.walletId, model)) throw new Problem('model')
    const groups = Object.entries({ ...s.catalogs, [s.walletId]: s.models }).map(([key, models]) => ({
      id: Number(key),
      models: tuneModels(Number(key), models, tuningBook(Number(key), this.#memory(Number(key))))
    }))
    const owner = connection.session.owner
    const sameGrant = connection.catalogGuard(undefined, false)
    return {
      directory,
      connection,
      mcpScope: this.#host.store.mcpScope?.('personal', owner, () =>
        this.#ready && !this.#closing && connection === this.#connection && sameGrant() &&
        connection.session.owner === owner && connection.session.account.expires > Date.now()),
      workspace: s.workspace,
      toolLinks: this.#profile.toolLinks,
      environment: this.hostEnvironment(),
      group: s.walletId,
      model,
      runtime: this.#host.runtime,
      groups,
      watchCatalog: listener => {
        this.#catalogListeners.add(listener)
        return () => this.#catalogListeners.delete(listener)
      },
      onExit,
      onUsage: (id, status) => {
        if (connection !== this.#connection || this.#closing) return
        if (status === 401) {
          void this.#handle(new Problem('expired')).then(() => this.#emit())
          return
        }
        this.#nativeUsage.add(id)
        clearTimeout(this.#usageTimer)
        this.#usageTimer = setTimeout(() => void this.#updateNativeUsage(connection), 1000)
      }
    }
  }
  #recordUsage(id: number, billed: Usage) {
    // The remaining balance is account-wide. Usage counters, refresh times
    // and subscription windows still belong to the individual device key.
    const ledger = { ...this.state.walletUsage, [id]: billed }
    if (billed.kind === 'balance') {
      for (const [key, entry] of Object.entries(ledger)) {
        if (entry.kind === 'balance' && entry.remaining !== billed.remaining)
          ledger[Number(key)] = { ...entry, remaining: billed.remaining }
      }
    }
    this.state.walletUsage = ledger
    const selected = this.state.walletId
    if (selected && (selected === id || this.state.usage?.kind === 'balance'))
      this.state.usage = ledger[selected]
  }
  async #updateNativeUsage(connection: Connection) {
    const pending = Array.from(this.#nativeUsage)
    this.#nativeUsage.clear()
    for (const id of pending) {
      if (connection !== this.#connection || connection.signal.aborted || this.#closing) return
      try {
        this.#reads++
        const billed = await connection.usage(id).finally(() => this.#reads--)
        if (connection !== this.#connection || this.#closing) return
        this.#recordUsage(id, billed)
      } catch (e) {
        if (connection === this.#connection && !this.#closing) await this.#handle(e)
      }
      this.#emit()
    }
  }
  async close(streamGrace?: Promise<void>, clean?: Promise<boolean>) {
    // Native account actions also enter here. In particular, do not detach
    // a pending delivery before an accepted exact cancel has settled.
    const pendingLogout = this.#signingOut ?? this.#loggingOut
    const signOutFailed =
      pendingLogout &&
      (await pendingLogout.then(
        () => false,
        () => true
      ))
    clearTimeout(this.#usageTimer)
    clearTimeout(this.#retireTimer)
    this.#closing = true
    // Quit keeps a recoverable receipt. Detach before legacy cancellation.
    const stopDelivery = () => this.#delivery.close(false)
    void this.#track(this.#discarding ? this.#discarding.then(stopDelivery, stopDelivery) : stopDelivery())
    this.#renewal?.stop.abort()
    if (this.#saveDraft) {
      clearTimeout(this.#saveDraft)
      this.#flushUnsent()
    }
    // Once notifications stop, close must report failures of an already
    // running debounce as well as a write started here.
    const draft = this.#draftPending ? this.#draftWrite : undefined
    if (this.#client) void this.#saveClient(this.#client)
    this.#pairing?.abort(quitting)
    this.#job?.stop.abort()
    // Join a pending legacy turn save. The action reports admission errors.
    await this.#starting?.catch(() => {})
    await this.#job?.done
    // Cancel local work immediately. Give the stopping Host its stream grace
    // before invalidating the connection shared by its active responses.
    if (streamGrace) await streamGrace
    await this.#profileWrites
    await this.#stopConnection(this.#connection)
    const draftSaved = await draft
    // A final page copy can arrive while the previous flush is in flight.
    let clientWrite
    do {
      clientWrite = this.#clientWrite
      await clientWrite
    } while (clientWrite !== this.#clientWrite)
    // A grant still arriving for a cancelled sign-in or renewal is first
    // stored for revocation or revoked. Exit never waits longer than this.
    const deadline = Date.now() + exchangeTiming.exit
    for (let left = exchangeTiming.exit; this.#late.size && left > 0; left = deadline - Date.now()) {
      const timer = new AbortController()
      await Promise.race([
        Promise.all(this.#late),
        sleep(left, undefined, { signal: timer.signal, ref: false }).catch(() => undefined)
      ])
      timer.abort()
    }
    this.#closed = true
    // Turn cancellation and verified worker cleanup are independent outcomes.
    if (this.#workerStopFailures || signOutFailed) throw new Problem('engine')
    // Drain accepted cancellations first. Never seal a failed final save.
    if (draftSaved === false || this.#client?.failed) throw new Problem('storage')
    if (!this.#late.size && (!clean || (await clean))) await this.#delivery.seal()
  }
}
