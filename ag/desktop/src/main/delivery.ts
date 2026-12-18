import { randomBytes, randomUUID } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { Problem, issue, type Issue } from '../shared.ts'
import { prefix, request, type Session } from './client.ts'
import {
  DeliveryProblem,
  checkAuthorization,
  checkBinding,
  checkScope,
  controlBody,
  deliveredSession,
  deriveProofs,
  newIdentity,
  parseCancel,
  parseReceipt,
  parseRecord,
  prepareBody,
  refreshedSession,
  sameProfile,
  type Authorization,
  type DeliveryBinding,
  type DeliveryFailure,
  type DeliveryIdentity,
  type DeliveryReason,
  type DeliveryReceipt,
  type DeliveryRecord
} from './delivery-protocol.ts'
import { deliveryPost, type DeliveryEndpoint, type DeliveryReply } from './delivery-transport.ts'

// Client side of personal delivery receipts v1. Order is fixed by the contract:
//  1. the old session stays untouched; identity, binding and PKCE tuple are
//     durably saved before prepare;
//  2. the receipt profile is verified against the binding, then grant ID and
//     profile (from which every initial proof derives) are saved before ACK;
//  3. only an active ACK, or the existing refresh operation with the initial
//     refresh proof, yields a session; it is validated against the derived
//     proofs and handed to commit, the single durable switch;
//  4. any other end is an exact cancel or a kept record, never a legacy
//     fallback, never a model call and never a change to the old session.

// Durable, atomic and encrypted. Each call either takes full effect or throws
// with nothing changed. commit stores the session as the active one and
// removes the record in the same write. current returns the grant ID of the
// stored active session, if any; record the stored attempt, if any. There is
// one slot: an unresolved record is resumed or abandoned, never overwritten.
export type DeliveryStore = {
  save(record: DeliveryRecord): Promise<void>
  commit(
    session: Session,
    record: DeliveryRecord,
    signal: AbortSignal,
    recheck: () => Promise<void>
  ): Promise<void>
  clear(record: DeliveryRecord, cancellationConfirmed?: boolean): Promise<void>
  current(): string | undefined
  eligible?(binding: DeliveryBinding): boolean
  inspect?(record: DeliveryRecord): Promise<void>
  record(): unknown
}
export type DeliveryTiming = {
  // Per request, as client.request.
  request: number
  // Prepare and cancel attempts.
  attempts: number
  // ACK attempts: publication may take a while to complete.
  acks: number
  // First retry pause; doubles, at most 8 s.
  backoff: number
  // Local budget for ACK retries, below the 300 s server deadline.
  window: number
}
export const deliveryTiming: Readonly<DeliveryTiming> = Object.freeze({
  request: 15000,
  attempts: 3,
  acks: 6,
  backoff: 500,
  window: 285000
})
const pauseFor = (timing: DeliveryTiming, attempt: number) => Math.min(timing.backoff * 2 ** attempt, 8000)
export type DeliveryOptions = {
  origin: string
  store: DeliveryStore
  timing?: Partial<DeliveryTiming>
  // Tests only.
  now?: () => number
  clock?: () => number
  random?: (size: number) => Buffer
}
export type DeliveryResult =
  | { outcome: 'committed'; session: Session }
  // No authority to ACK. A failed status can only be checked again or discarded.
  | { outcome: 'review'; ticket: string; ready: boolean; emptyImages: boolean; problem?: DeliveryProblem }
  // An earlier run already stored this grant; the record was removed.
  | { outcome: 'stored' }
  // No session. The record is gone and nothing was switched.
  | { outcome: 'ended'; problem: DeliveryProblem }
  // Unresolved. The record remains for a later resume or abandon.
  | { outcome: 'kept'; problem: DeliveryProblem }
// Pending means cancellation is durable locally. Unconfirmed means neither
// the encrypted store nor AG has confirmed it.
export type CancelOutcome = 'cancelled' | 'pending' | 'unconfirmed' | 'committed' | 'idle'
export type Authorize = (signal: AbortSignal) => Promise<Authorization>

// What follows a failure: an exact cancel, clearing a record AG already
// closed, or keeping the record because the outcome is unknown.
type Next = 'cancel' | 'clear' | 'keep'
class Halt extends Error {
  readonly failure: DeliveryFailure
  readonly next: Next
  constructor(failure: DeliveryFailure, next: Next) {
    super(failure)
    this.failure = failure
    this.next = next
  }
}
type Run = {
  identity: DeliveryIdentity
  binding: DeliveryBinding
  // The last record known to be durable.
  record?: DeliveryRecord
  stop: AbortController
  cancelled: boolean
  closed: boolean
  // A prepare may have reached AG.
  sent: boolean
  started?: number
  refreshed: boolean
  committing?: Promise<void>
  cancellation?: Promise<CancelOutcome>
  detach?: () => void
}

// Both sides are canonical parseRecord results. Compare the whole local
// attempt, including its stage, approval, scope, predecessor and receipt.
export function sameRecord(a: DeliveryRecord, b: DeliveryRecord) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function refusal(reason: DeliveryReason): Halt {
  switch (reason) {
    case 'DESKTOP_DELIVERY_CANCELLED':
      return new Halt('cancelled', 'clear')
    case 'DESKTOP_DELIVERY_EXPIRED':
      return new Halt('expired', 'clear')
    case 'DESKTOP_DELIVERY_UNAVAILABLE':
      return new Halt('unavailable', 'keep')
    case 'DESKTOP_DELIVERY_LIMIT':
    case 'DESKTOP_LIMIT':
      return new Halt('rate', 'cancel')
    case 'DESKTOP_APPROVAL_REQUIRED':
      return new Halt('approval', 'cancel')
    case 'DESKTOP_ASSIGNMENT_CHANGED':
      return new Halt('assignmentChanged', 'cancel')
    case 'DESKTOP_EXPIRED':
      return new Halt('expired', 'cancel')
    case 'DESKTOP_GROUP_DENIED':
      return new Halt('group', 'cancel')
    case 'DESKTOP_DEVICE_LIMIT':
      return new Halt('limit', 'cancel')
    default:
      return new Halt('protocol', 'cancel')
  }
}
// No answer: keep the record and settle by status at the next resume.
function unsettled(reply: DeliveryReply): Halt {
  if (reply.kind === 'refused') return new Halt('unavailable', 'keep')
  return new Halt(reply.kind === 'uncertain' && reply.cause === 'timeout' ? 'timeout' : 'offline', 'keep')
}
const lostRefresh: Issue[] = [
  'expired',
  'noGroup',
  'deviceLimit',
  'deviceApproval',
  'keyPaused',
  'modelForbidden'
]

export class DeliveryController {
  readonly origin: string
  #store: DeliveryStore
  #timing: DeliveryTiming
  #now: () => number
  #clock: () => number
  #random: (size: number) => Buffer
  #run?: Run
  #writes: Promise<unknown> = Promise.resolve()
  #unsavedCancel?: DeliveryRecord
  #trusted?: DeliveryRecord
  #review?: { ticket: string; record: DeliveryRecord; receipt?: DeliveryReceipt }
  #shutdown = new AbortController()
  #quitting = new AbortController()
  #quitTransport = new AbortController()
  #quitDeadline?: Promise<void>

  constructor(options: DeliveryOptions) {
    if (!/^https?:\/\/[^/?#\s]+$/.test(options.origin)) throw new DeliveryProblem('protocol')
    this.origin = options.origin
    this.#store = options.store
    this.#timing = { ...deliveryTiming, ...options.timing }
    this.#now = options.now ?? Date.now
    this.#clock = options.clock ?? (() => performance.now())
    this.#random = options.random ?? randomBytes
  }

  get busy() {
    return this.#run !== undefined
  }

  get cancelling() {
    return this.#run?.cancellation !== undefined
  }

  get cancellationUnconfirmed() {
    return this.#unsavedCancel !== undefined
  }

  // A fresh exchange, after selectExchange chose delivery-v1. authorize runs
  // the browser PKCE approval and returns its tuple. Resolves only after
  // commit stored the validated session; rejects with a DeliveryProblem, or
  // with authorize's own Problem if nothing was sent yet.
  async start(binding: DeliveryBinding, authorize: Authorize, signal?: AbortSignal): Promise<Session> {
    const checked = checkBinding(binding)
    // Overwriting a stored attempt would lose the only way to cancel it.
    if (this.#unsavedCancel || this.#store.record() !== undefined)
      throw new DeliveryProblem('busy', false, checked.mode)
    const run = this.#open(newIdentity(this.#random), checked, signal)
    try {
      const pkce = checkAuthorization(await authorize(run.stop.signal))
      this.#live(run)
      await this.#save(run, {
        v: 1,
        origin: this.origin,
        id: run.identity.id,
        secret: run.identity.secret,
        binding: checked,
        stage: 'preparing',
        restart: 'review',
        created: this.#now(),
        pkce
      })
      this.#live(run)
      this.#trusted = run.record
      const session = await this.#drive(run, await this.#prepare(run))
      // A fresh identity cannot already be stored.
      if (!session) throw new Halt('protocol', 'cancel')
      return session
    } catch (e) {
      throw await this.#settle(run, e)
    } finally {
      this.#close(run)
    }
  }

  // A status lookup can rule out a terminal receipt without activating it.
  // Never treat a legacy record or an unsealed interruption as consent.
  async resume(saved: unknown, signal?: AbortSignal, ticket?: string): Promise<DeliveryResult> {
    let record = parseRecord(saved, this.origin)
    const review = this.#review
    if (
      !sameRecord(record, parseRecord(this.#store.record(), this.origin)) ||
      (ticket !== undefined && (!review || ticket !== review.ticket || !sameRecord(review.record, record)))
    )
      throw new DeliveryProblem('conflict')
    const once = record.restart === 'once'
    const run = this.#open(
      { id: record.id, secret: record.secret },
      record.binding,
      once ? undefined : signal,
      record
    )
    this.#review = undefined
    const prior = review && sameRecord(review.record, record) ? review.receipt : undefined
    const approved = ticket !== undefined && !!prior
    const inspect = !approved && !once && !(this.#trusted && sameRecord(this.#trusted, record))
    try {
      if (record.stage === 'cancelling' || this.#unsavedCancel?.id === record.id) {
        const outcome = await this.#cancel(run)
        if (outcome === 'pending' || outcome === 'unconfirmed') {
          const failure = outcome === 'pending' ? 'offline' : 'cancelUnconfirmed'
          return { outcome: 'kept', problem: new DeliveryProblem(failure, true, record.binding.mode) }
        }
        return { outcome: 'ended', problem: new DeliveryProblem('cancelled', false, record.binding.mode) }
      }
      if (record.grant !== undefined && this.#store.current() === record.grant) {
        await this.#forget(run)
        return { outcome: 'stored' }
      }
      // Consume the clean-quit permission before any request. A failed
      // consumption must not expose a cancellable flow with 'once' on disk.
      if (record.restart !== 'review') {
        try {
          await this.#save(run, { ...record, restart: 'review' })
          record = run.record!
          if (once && signal && !run.closed) this.#listen(run, signal)
        } catch (error) {
          if (error instanceof Halt && error.failure === 'storage') {
            if (approved) return this.#offer(record, prior, new DeliveryProblem('storage', true))
            if (once) return { outcome: 'kept', problem: new DeliveryProblem('storage', true) }
            // An unstamped legacy attempt is still safe to inspect or discard.
          } else throw error
        }
      }
      this.#live(run)
      this.#current(run)
      // A renewed decision must first match the reviewed status. In
      // particular, a preparing record has no durable profile to compare.
      if (once) this.#trusted = run.record
      const reply = await this.#post(run, 'status', controlBody(run.identity))
      this.#live(run)
      if (ticket) await this.#recheck(run)
      if (reply.kind === 'refused' && reply.reason === 'DESKTOP_DELIVERY_UNKNOWN')
        // Without a known receipt, an exact cancel also stops a delayed prepare.
        throw new Halt('expired', record.grant === undefined ? 'cancel' : 'clear')
      if (reply.kind === 'refused') throw refusal(reply.reason)
      if (reply.kind !== 'ok') throw unsettled(reply)
      const receipt = parseReceipt(reply.data, record.id, 'status')
      if (inspect || prior) {
        this.#verify(run, receipt)
        if (
          prior &&
          (prior.grant_id !== receipt.grant_id ||
            prior.ack_deadline !== receipt.ack_deadline ||
            (prior.grant_expires > 0 && prior.grant_expires !== receipt.grant_expires) ||
            !sameProfile(prior.profile, receipt.profile))
        )
          throw new Halt('protocol', 'cancel')
        if (receipt.phase === 'active' && (!receipt.runtime_available || !receipt.initial_refresh_usable))
          throw new Halt('lost', 'cancel')
        if (inspect) return this.#offer(record, receipt)
      }
      const session = await this.#drive(run, receipt, approved)
      return session ? { outcome: 'committed', session } : { outcome: 'stored' }
    } catch (e) {
      const problem = await this.#settle(run, e)
      if (
        (inspect || approved) &&
        !run.cancelled &&
        !run.closed &&
        run.record &&
        run.record.stage !== 'cancelling' &&
        problem instanceof DeliveryProblem &&
        problem.kept &&
        ['offline', 'timeout', 'unavailable', 'storage'].includes(problem.failure)
      )
        return this.#offer(run.record, prior, problem)
      return problem instanceof DeliveryProblem && problem.kept
        ? { outcome: 'kept', problem }
        : {
            outcome: 'ended',
            problem:
              problem instanceof DeliveryProblem
                ? problem
                : new DeliveryProblem('protocol', false, record.binding.mode)
          }
    } finally {
      this.#close(run)
    }
  }

  #offer(record: DeliveryRecord, receipt?: DeliveryReceipt, problem?: DeliveryProblem): DeliveryResult {
    this.#trusted = undefined
    const ticket = randomUUID()
    this.#review = { ticket, record, receipt }
    return {
      outcome: 'review',
      ticket,
      ready: !!receipt,
      emptyImages: receipt?.profile.image_group_ids.length === 0,
      problem
    }
  }

  defer(ticket: string) {
    const review = this.#review
    if (this.busy || !review || review.ticket !== ticket || this.#shutdown.signal.aborted)
      throw new DeliveryProblem('conflict')
    return (review.ticket = randomUUID())
  }

  // Exact cancel of the running attempt. It is sent at once, independent of
  // any delayed prepare or ACK, whose late answers are then ignored. A commit
  // already under way wins: the result is then 'committed'.
  cancel(): Promise<CancelOutcome> {
    const run = this.#run
    return run && !run.closed && run.record?.restart !== 'once' ? this.#cancel(run) : Promise.resolve('idle')
  }

  // Exact cancel of a stored record without completing it, e.g. on sign-out.
  async abandon(saved: unknown): Promise<'cancelled' | 'pending' | 'unconfirmed'> {
    const record = parseRecord(saved, this.origin)
    if (record.restart === 'once' || !sameRecord(record, parseRecord(this.#store.record(), this.origin)))
      throw new DeliveryProblem('conflict')
    if (this.#shutdown.signal.aborted || this.#quitTransport.signal.aborted) return 'pending'
    const run = this.#open({ id: record.id, secret: record.secret }, record.binding, undefined, record)
    try {
      const outcome = await this.#cancel(run)
      if (outcome === 'idle') return 'pending'
      return outcome === 'pending' || outcome === 'unconfirmed' ? outcome : 'cancelled'
    } finally {
      this.#close(run)
    }
  }

  // Start before any already accepted discard finishes its disk inspection.
  // The in-flight request may finish; no transport retry starts after Quit.
  beginQuit() {
    if (!this.#quitDeadline) {
      this.#quitting.abort()
      const deadline = AbortSignal.timeout(this.#timing.request)
      this.#quitDeadline = new Promise(resolve => {
        deadline.addEventListener(
          'abort',
          () => {
            this.#quitTransport.abort()
            resolve()
          },
          { once: true }
        )
      })
    }
    return this.#quitDeadline
  }

  // Ordinary Quit never issues a cancel. Give an already accepted Stop one
  // request window to confirm or leave its durable cancelling marker.
  async close(seal = true) {
    const deadline = this.beginQuit()
    const drain = this.#drain(seal)
    await Promise.race([drain, deadline])
  }
  async #drain(seal: boolean) {
    this.#shutdown.abort()
    const run = this.#run
    if (run) {
      // Workbench next aborts its shared legacy pairing/renewal signals.
      // Shutdown must not turn that abort into a durable user cancellation.
      run.detach?.()
      run.closed = true
      run.stop.abort()
    }
    // A cancel accepted before quit owns its result. A normal quit alone
    // leaves the approved handoff recoverable, including a lost ACK.
    await run?.cancellation
    await this.#writes
    if (this.#quitTransport.signal.aborted) return
    const marker = this.#unsavedCancel
    if (marker) {
      try {
        const current = parseRecord(this.#store.record(), this.origin)
        if (current.id !== marker.id || current.secret !== marker.secret) return
        await this.#store.save(structuredClone(marker))
        this.#unsavedCancel = undefined
      } catch {
        // The last durable approval still requires review at next start.
      }
    } else if (seal) await this.seal()
  }
  async seal() {
    if (this.#shutdown.signal.aborted && this.#trusted && !this.#unsavedCancel) {
      // No new cancel can begin after shutdown. Only seal the exact, still
      // eligible handoff from this process, never a deferred or refused one.
      try {
        const saved = parseRecord(this.#store.record(), this.origin)
        if (saved.restart !== 'review' || !sameRecord(saved, this.#trusted)) return
        this.#current(saved)
        await this.#store.inspect?.(saved)
        await this.#store.save({ ...saved, restart: 'once' })
      } catch {
        // A failed seal or an abrupt exit leaves review mandatory.
      }
    }
  }

  // A stored record may already have reached AG, so it counts as sent.
  #open(
    identity: DeliveryIdentity,
    binding: DeliveryBinding,
    signal?: AbortSignal,
    record?: DeliveryRecord
  ): Run {
    if (this.#run || this.#shutdown.signal.aborted) throw new DeliveryProblem('busy')
    const run: Run = {
      identity,
      binding,
      record,
      stop: new AbortController(),
      cancelled: false,
      closed: false,
      sent: record !== undefined,
      refreshed: false
    }
    this.#run = run
    if (signal) this.#listen(run, signal)
    return run
  }
  #listen(run: Run, signal: AbortSignal) {
    const abort = () => void this.#cancel(run)
    if (signal.aborted) abort()
    else {
      signal.addEventListener('abort', abort, { once: true })
      run.detach = () => signal.removeEventListener('abort', abort)
    }
  }
  #close(run: Run) {
    run.detach?.()
    if (this.#run === run) this.#run = undefined
  }
  #live(run: Run) {
    if (run.closed) throw new Halt('cancelled', 'keep')
    if (run.cancelled) throw new Halt('cancelled', 'cancel')
  }
  // Binding of the stored active session: none for a login, the replaced
  // grant for a renewal. Anything else means another change won.
  #current(run: Pick<Run, 'binding'>) {
    const current = this.#store.current()
    if (
      (run.binding.mode === 'login' ? current !== undefined : current !== run.binding.replaces) ||
      this.#store.eligible?.(run.binding) === false
    )
      throw new Halt('conflict', 'cancel')
  }
  #post(run: Run, endpoint: DeliveryEndpoint, body: Record<string, string>) {
    return deliveryPost(this.origin, endpoint, body, run.stop.signal, this.#timing.request)
  }
  async #pause(run: Run, attempt: number) {
    await sleep(pauseFor(this.#timing, attempt), undefined, { signal: run.stop.signal }).catch(
      () => undefined
    )
    this.#live(run)
  }

  // Writes are serialized. Once a cancel began, only a 'cancelling' record may
  // be written, so a late step can never revive the attempt on disk.
  async #save(run: Run, record: DeliveryRecord) {
    const job = this.#writes.then(async () => {
      if (
        this.#quitTransport.signal.aborted ||
        ((run.cancelled || run.closed) && record.stage !== 'cancelling')
      )
        throw new Halt('cancelled', 'cancel')
      await this.#store.save(structuredClone(record))
      run.record = parseRecord(record, this.origin)
      if (this.#trusted?.id === record.id) this.#trusted = run.record
    })
    this.#writes = job.catch(() => undefined)
    try {
      await job
    } catch (e) {
      throw e instanceof Halt ? e : new Halt('storage', 'cancel')
    }
  }
  async #forget(run: Run, cancellationConfirmed = false) {
    this.#trusted = undefined
    const job = this.#writes.then(async () => {
      const record = run.record
      if (!record || this.#quitTransport.signal.aborted) return
      await this.#store.clear(structuredClone(record), cancellationConfirmed)
      run.record = undefined
    })
    this.#writes = job.catch(() => undefined)
    await job
  }

  async #prepare(run: Run): Promise<DeliveryReceipt> {
    const body = prepareBody(run.identity, run.record!.pkce!)
    for (let attempt = 0; ; attempt++) {
      this.#live(run)
      run.sent = true
      run.started ??= this.#clock()
      const reply = await this.#post(run, 'prepare', body)
      this.#live(run)
      if (reply.kind === 'ok') return parseReceipt(reply.data, run.identity.id, 'prepare')
      // Identical retries return the same receipt.
      if (reply.kind === 'refused' && reply.reason !== 'DESKTOP_DELIVERY_UNAVAILABLE')
        throw refusal(reply.reason)
      if (attempt + 1 >= this.#timing.attempts) break
      await this.#pause(run, attempt)
    }
    // Lost answers: the receipt may exist all the same.
    const reply = await this.#post(run, 'status', controlBody(run.identity))
    this.#live(run)
    if (reply.kind === 'ok') return parseReceipt(reply.data, run.identity.id, 'status')
    if (reply.kind === 'refused' && reply.reason === 'DESKTOP_DELIVERY_UNKNOWN')
      throw new Halt('offline', 'cancel')
    if (reply.kind === 'refused' && reply.reason !== 'DESKTOP_DELIVERY_UNAVAILABLE')
      throw refusal(reply.reason)
    throw unsettled(reply)
  }

  // First sight of a receipt: check scope and binding, then save what derives
  // the initial proofs. Later receipts must repeat the same immutable values.
  #verify(run: Run, receipt: DeliveryReceipt) {
    if (receipt.phase === 'cancelled') throw new Halt('cancelled', 'clear')
    if (receipt.phase === 'expired') throw new Halt('expired', 'clear')
    const record = run.record!
    checkScope(receipt.profile, run.binding)
    if (receipt.grant_id === run.binding.replaces) throw new Halt('conflict', 'cancel')
    if (record.grant !== undefined) {
      if (
        receipt.grant_id !== record.grant ||
        receipt.ack_deadline !== record.deadline ||
        !sameProfile(receipt.profile, record.profile!)
      )
        throw new Halt('protocol', 'cancel')
      return
    }
    // Nothing may be allocated before this save, so a first receipt is pending.
    if (receipt.phase !== 'pending') throw new Halt('protocol', 'cancel')
  }

  async #bind(run: Run, receipt: DeliveryReceipt) {
    this.#verify(run, receipt)
    const record = run.record!
    if (record.grant !== undefined) return
    this.#current(run)
    await this.#save(run, {
      v: 1,
      origin: this.origin,
      id: run.identity.id,
      secret: run.identity.secret,
      binding: run.binding,
      stage: 'prepared',
      restart: 'review',
      created: record.created,
      grant: receipt.grant_id,
      profile: receipt.profile,
      deadline: receipt.ack_deadline
    })
  }

  async #recheck(run: Run) {
    try {
      await this.#store.inspect?.(run.record!)
    } catch {
      this.#trusted = undefined
      throw new Halt('storage', 'keep')
    }
    this.#live(run)
    this.#current(run)
  }
  async #drive(run: Run, receipt: DeliveryReceipt, reviewed = false): Promise<Session | undefined> {
    await this.#bind(run, receipt)
    this.#live(run)
    if (reviewed) this.#trusted = run.record
    const active = await this.#ack(run)
    if (reviewed) await this.#recheck(run)
    if (receipt.grant_expires > 0 && active.grant_expires !== receipt.grant_expires)
      throw new Halt('protocol', 'cancel')
    const record = run.record!
    // Redis loss or incomplete publication: fail closed and cancel exactly.
    if (!active.runtime_available) throw new Halt('unavailable', 'cancel')
    if (active.session)
      return this.#commit(
        run,
        deliveredSession(active, run.identity, record.grant!, record.profile!, this.#now())
      )
    // Only a successful active ACK with no session and the initial refresh
    // still usable establishes that initial access has expired.
    if (active.initial_refresh_usable) {
      const session = await this.#refresh(run, active)
      if (reviewed) await this.#recheck(run)
      return this.#commit(run, session)
    }
    // Rotated already. Keep a newer stored session; never replay the initial proof.
    if (this.#store.current() === record.grant) {
      await this.#forget(run)
      return undefined
    }
    throw new Halt('lost', 'cancel')
  }

  // Idempotent: an ACK never rotates tokens or allocates a second root key.
  async #ack(run: Run): Promise<DeliveryReceipt> {
    const body = controlBody(run.identity)
    run.started ??= this.#clock()
    for (let attempt = 0; ; attempt++) {
      this.#live(run)
      this.#current(run)
      const reply = await this.#post(run, 'ack', body)
      this.#live(run)
      if (reply.kind === 'ok') {
        const receipt = parseReceipt(reply.data, run.identity.id, 'ack')
        await this.#bind(run, receipt)
        if (receipt.phase === 'active') return receipt
        // Pending or activating: publication incomplete, the same ACK resumes it.
      } else if (reply.kind === 'refused') {
        if (reply.reason === 'DESKTOP_DELIVERY_EXPIRED') return this.#settled(run)
        if (reply.reason === 'DESKTOP_DELIVERY_UNKNOWN') throw new Halt('expired', 'clear')
        if (reply.reason !== 'DESKTOP_DELIVERY_UNAVAILABLE') throw refusal(reply.reason)
      }
      if (attempt + 1 >= this.#timing.acks || this.#clock() - run.started > this.#timing.window)
        return this.#settled(run)
      await this.#pause(run, attempt)
    }
  }
  // After the ACK budget or past the deadline, status decides. Only an active
  // receipt continues; one that is still pending or activating is cancelled.
  async #settled(run: Run): Promise<DeliveryReceipt> {
    const reply = await this.#post(run, 'status', controlBody(run.identity))
    this.#live(run)
    if (reply.kind === 'refused' && reply.reason === 'DESKTOP_DELIVERY_UNKNOWN')
      throw new Halt('expired', 'clear')
    if (reply.kind === 'refused' && reply.reason !== 'DESKTOP_DELIVERY_UNAVAILABLE')
      throw refusal(reply.reason)
    if (reply.kind !== 'ok') throw unsettled(reply)
    const receipt = parseReceipt(reply.data, run.identity.id, 'status')
    await this.#bind(run, receipt)
    if (receipt.phase !== 'active') throw new Halt('unavailable', 'cancel')
    // A 410 concerns the receipt. Status always omits the session, even
    // with fresh access. After a 410 or exhausted retries, keep usable
    // proofs for another idempotent ACK.
    if (receipt.initial_refresh_usable) throw new Halt('offline', 'keep')
    return receipt
  }

  // The existing refresh_token operation with the durably known initial proof.
  // At most once per run: an unanswered refresh may have rotated the grant,
  // and repeating the proof would trip replay protection.
  async #refresh(run: Run, receipt: DeliveryReceipt): Promise<Session> {
    if (run.refreshed) throw new Halt('offline', 'keep')
    run.refreshed = true
    this.#current(run)
    const record = run.record!
    const { refresh } = deriveProofs(run.identity.secret, record.grant!, record.profile!)
    let data: Record<string, unknown>
    try {
      data = await request(this.origin, prefix + 'token', run.stop.signal, {
        grant_type: 'refresh_token',
        refresh_token: refresh
      })
    } catch (e) {
      this.#live(run)
      const code = issue(e)
      if (lostRefresh.includes(code)) throw new Halt('lost', 'cancel')
      throw new Halt(code === 'timeout' ? 'timeout' : 'offline', 'keep')
    }
    this.#live(run)
    return refreshedSession(data, record.grant!, record.profile!, receipt.grant_expires, this.#now())
  }

  // The single durable switch. If it fails nothing changed and the delivered
  // grant is cancelled; the old session stays as it was.
  async #commit(run: Run, session: Session): Promise<Session> {
    this.#live(run)
    this.#current(run)
    const record = run.record!
    const job = this.#writes.then(() =>
      this.#store.commit(session, structuredClone(record), run.stop.signal, () => this.#recheck(run))
    )
    this.#writes = job.catch(() => undefined)
    run.committing = job
    try {
      await job
    } catch (e) {
      // An inspection failure must never trigger a marker or clear over a
      // different slot. Propagate the original keep decision.
      if (e instanceof Halt) throw e
      // A write failure, or the switch refused (e.g. Connection.adopt).
      throw new Halt(issue(e, 'storage') === 'storage' ? 'storage' : 'conflict', 'cancel')
    }
    run.record = undefined
    this.#trusted = undefined
    return session
  }

  #cancel(run: Run): Promise<CancelOutcome> {
    if (run.cancellation) return run.cancellation
    if (run.closed || this.#shutdown.signal.aborted) return Promise.resolve('idle')
    this.#trusted = undefined
    this.#review = undefined
    run.cancelled = true
    run.stop.abort()
    return (run.cancellation = this.#cancelNow(run))
  }
  async #cancelNow(run: Run): Promise<CancelOutcome> {
    if (run.committing) {
      try {
        await run.committing
        return 'committed'
      } catch (error) {
        // A stop can interrupt the image wait before its final inspection.
        // Verify ownership before writing even a cancellation in that case.
        if (error instanceof Halt && error.failure === 'storage') return 'unconfirmed'
        try {
          await this.#store.inspect?.(run.record!)
        } catch {
          return 'unconfirmed'
        }
      }
    }
    // A stale prepared record may accompany a newer, already rotated
    // session. A failed local clear or a later attempt to abandon the
    // record must never revoke that active grant.
    if (run.record?.grant !== undefined && run.record.grant === this.#store.current()) {
      try {
        await this.#forget(run)
        return 'committed'
      } catch {
        return 'pending'
      }
    }
    if (!run.sent || !run.record) {
      await this.#forget(run).catch(() => undefined)
      return 'cancelled'
    }
    // Send immediately, but join the actual save result (the write queue
    // itself recovers from errors). Retry immediately and once more after
    // the transport budget. No retry may run behind a successful clear.
    const marker: DeliveryRecord = { ...run.record, stage: 'cancelling' }
    delete marker.pkce
    delete marker.restart
    const [saved, confirmed] = await Promise.all([
      (run.record.stage === 'cancelling' && !this.#unsavedCancel) || this.#markCancel(run, marker, 2),
      this.#sendCancel(run)
    ])
    if (
      !saved &&
      (!confirmed || this.#quitTransport.signal.aborted) &&
      !(await this.#markCancel(run, marker, 1))
    ) {
      this.#unsavedCancel = marker
      return 'unconfirmed'
    }
    this.#unsavedCancel = undefined
    if (!confirmed || this.#quitTransport.signal.aborted) return 'pending'
    // AG closed it. A failed clear can only find a terminal receipt later.
    await this.#forget(run, true).catch(() => undefined)
    return 'cancelled'
  }
  async #markCancel(run: Run, marker: DeliveryRecord, attempts: number) {
    for (let i = 0; i < attempts && !this.#quitTransport.signal.aborted; i++) {
      try {
        await this.#save(run, marker)
        return true
      } catch {
        // A failed save leaves the previous encrypted record in place.
      }
    }
    return false
  }
  async #sendCancel(run: Run) {
    const body = controlBody(run.identity)
    const { attempts, request } = this.#timing
    // The accepted Stop owns a transport budget separate from both the
    // ordinary run abort and application shutdown, including retry pauses.
    const pauses = Array.from({ length: attempts - 1 }, (_, i) => pauseFor(this.#timing, i))
    const signal = AbortSignal.any([
      this.#quitTransport.signal,
      AbortSignal.timeout(attempts * request + pauses.reduce((total, delay) => total + delay, 0))
    ])
    const backoff = AbortSignal.any([signal, this.#quitting.signal])
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt) {
        await sleep(pauses[attempt - 1], undefined, { signal: backoff }).catch(() => undefined)
        if (backoff.aborted) break
      }
      if (signal.aborted) break
      const reply = await deliveryPost(this.origin, 'cancel', body, signal, request)
      if (reply.kind === 'ok') {
        try {
          parseCancel(reply.data, run.identity.id)
        } catch {
          continue
        }
        return true
      }
      if (reply.kind === 'refused') {
        // UNKNOWN for this exact identity: another secret owns the ID, so this
        // attempt can never be prepared. Expired and cancelled are terminal.
        if (
          reply.reason === 'DESKTOP_DELIVERY_UNKNOWN' ||
          reply.reason === 'DESKTOP_DELIVERY_EXPIRED' ||
          reply.reason === 'DESKTOP_DELIVERY_CANCELLED'
        )
          return true
        if (reply.reason !== 'DESKTOP_DELIVERY_UNAVAILABLE' && reply.reason !== 'DESKTOP_DELIVERY_LIMIT')
          break
      }
    }
    return false
  }

  async #settle(run: Run, error: unknown): Promise<Problem> {
    let failure: DeliveryFailure
    let next: Next
    if (run.closed && !run.cancelled) {
      failure = 'cancelled'
      next = 'keep'
    } else if (run.cancelled) {
      failure = 'cancelled'
      next = 'cancel'
    } else if (error instanceof Halt) {
      failure = error.failure
      next = error.next
    } else if (error instanceof DeliveryProblem) {
      failure = error.failure
      next = 'cancel'
    } else if (!run.sent && error instanceof Problem) {
      // Before any prepare: keep the authorization step's own meaning.
      await this.#forget(run).catch(() => undefined)
      return error
    } else {
      const code = issue(error, 'protocol')
      failure =
        code === 'denied' || code === 'cancelled'
          ? 'cancelled'
          : code === 'timeout' || code === 'offline' || code === 'storage'
            ? code
            : 'protocol'
      next = 'cancel'
    }
    if (!run.sent) {
      await this.#forget(run).catch(() => undefined)
      return new DeliveryProblem(failure, false, run.binding.mode)
    }
    if (next === 'keep') return new DeliveryProblem(failure, run.record !== undefined, run.binding.mode)
    if (next === 'clear') {
      const kept = await this.#forget(run, failure === 'cancelled').then(
        () => false,
        () => true
      )
      return new DeliveryProblem(failure, kept, run.binding.mode)
    }
    const outcome = await this.#cancel(run)
    if (outcome === 'unconfirmed') return new DeliveryProblem('cancelUnconfirmed', true, run.binding.mode)
    return new DeliveryProblem(failure, outcome === 'pending', run.binding.mode)
  }
}
