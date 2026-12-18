// Non-production, one transaction per instance. A trusted host-side broker
// lives beyond application exit. No IPC, fetch, filesystem or process calls.
// Only serialisable status fields cross to UI. Capabilities stay in the host.
import { createHash } from 'node:crypto'
import {
  Refused,
  checkInstalled,
  checkTime,
  decide,
  hex,
  laneOf,
  makeRequest,
  positive,
  requireResponse,
  requireThat,
  sameRelease,
  signedManifest
} from './protocol.mjs'
import {
  verifyWindowsPackage,
  verifyWindowsRestart,
  windowsDisposition,
  windowsPlan
} from './windows-update.mjs'

const freeze = Object.freeze
const clone = structuredClone
const macPlan = freeze({ mode: 'system-pkg', requiresAuthorization: true })
const locked = ['delivered', 'restart-required', 'recovery-required', 'updated']
const interactive = s =>
  s?.activeTasks === 0 &&
  s.pendingWrites === 0 &&
  s.unsaved === false &&
  s.operations === 0 &&
  s.quitting === false &&
  s.systemShutdown === false
const exited = s =>
  s?.normalExit === true &&
  s.trayExited === true &&
  s.allProcessesEnded === true &&
  s.writesFlushed === true &&
  s.shutdownFailed === false &&
  s.sessionEnding === false

// Amounts must be measured/reserved locally, including expanded bytes,
// working files and rollback space. Do not extrapolate from compressed size.
function disk(space, target, downloaded) {
  requireThat(
    positive(space?.stageBytes) &&
      positive(space.rollbackBytes) &&
      positive(space.stageFree) &&
      typeof space.sharedVolume === 'boolean',
    'disk'
  )
  const extra = downloaded ? 0 : target.size
  const need = space.stageBytes + space.rollbackBytes + (space.sharedVolume ? extra : 0)
  requireThat(
    positive(need) &&
      space.stageFree >= need &&
      (downloaded || space.sharedVolume || (positive(space.downloadFree) && space.downloadFree >= extra)),
    'disk'
  )
}

function matchLease(lease, id, target) {
  requireThat(
    lease?.id === id &&
      hex(id, 32) &&
      lease.private === true &&
      lease.noReplace === true &&
      lease.held === true &&
      lease.bytes === target.size &&
      lease.sha256 === target.sha256,
    'changed-artifact'
  )
}

export class DesktopUpdate {
  #host
  #origin
  #keys
  #lane
  #clock
  #journal
  #platform
  #phase = 'idle'
  #request
  #target
  #approved
  #hash
  #received = 0
  #lease
  #evidence
  #handoff

  constructor({ host, policy, clock, journal, mac }) {
    this.#host = clone(host)
    this.#lane = laneOf(this.#host)
    this.#keys = new Map(policy.keys)
    this.#origin = policy.origin
    this.#clock = clock
    this.#journal = journal
    this.#platform =
      host.platform === 'win32'
        ? { package: verifyWindowsPackage, restart: verifyWindowsRestart, plan: windowsPlan }
        : { package: mac?.verifyMacPackage, restart: mac?.verifyMacRestart, plan: macPlan }
  }

  get phase() {
    return this.#phase
  }

  #state(phase, code = phase, extra) {
    this.#phase = phase
    return freeze({ phase, code, ...extra })
  }

  #ignore() {
    return freeze({ phase: this.#phase, code: 'not-applicable' })
  }

  #stop(code, phase = 'stopped') {
    this.#hash = this.#request = this.#target = this.#evidence = this.#lease = this.#handoff = undefined
    this.#approved = undefined
    return this.#state(phase, code)
  }

  #guard(fn) {
    try {
      return fn()
    } catch (error) {
      const code = error instanceof Refused ? error.message : 'verification-unavailable'
      return this.#stop(code, locked.includes(this.#phase) ? 'recovery-required' : 'stopped')
    }
  }

  #get(phase, artifact) {
    this.#request = makeRequest(this.#origin, this.#lane, artifact)
    return this.#state(phase, phase, { request: this.#request })
  }

  check(reason, optIn = false) {
    if (this.#phase !== 'idle') return this.#ignore()
    if (reason !== 'manual' && !(reason === 'background' && optIn === true))
      return this.#state('idle', 'not-requested')
    return this.#guard(() => {
      checkInstalled(this.#host)
      requireThat(positive(this.#clock()), 'untrusted-clock')
      return this.#get('checking')
    })
  }

  // The journal must be durable, rollback-resistant, single-writer and
  // atomic. A missing checkpoint, write error or competing writer stops us.
  #read(response) {
    requireResponse(this.#request, response, true)
    this.#request = undefined
    const m = signedManifest(response.body, this.#keys, this.#lane, this.#clock())
    const last = this.#journal.read(this.#lane.route)
    const decision = decide(this.#host, m, last)
    requireThat(this.#journal.compareExchange(last, decision.record) === true, 'checkpoint')
    return { ...decision, target: m.payload }
  }

  checked(request, response) {
    if (this.#phase !== 'checking' || request !== this.#request) return this.#ignore()
    return this.#guard(() => {
      const { code, target, record } = this.#read(response)
      if (code !== 'available') return this.#stop(code)
      this.#approved = record
      this.#target = target
      return this.#state('offered', code, { offer: target })
    })
  }

  // Do not prompt for a quit or download if a concurrent check has already
  // recorded a superseding publication. The broker still refreshes online
  // after full exit and atomically claims the newest permitted document.
  #checkOffer() {
    checkTime(this.#target, this.#clock())
    const last = this.#journal.read(this.#lane.route)
    requireThat(
      last?.route === this.#lane.route &&
        last.serial === this.#approved.serial &&
        last.digest === this.#approved.digest &&
        last.through === this.#approved.through,
      'superseded'
    )
  }

  // Confirmation applies to a single, exact, immutable offer. A background
  // check never confirms, downloads, closes windows or installs by itself.
  confirm(offer) {
    if (this.#phase !== 'offered' || offer !== this.#target) return this.#ignore()
    return this.#guard(() => {
      this.#checkOffer()
      return this.#state('confirmed')
    })
  }

  download(activity, space) {
    if (!['confirmed', 'deferred'].includes(this.#phase)) return this.#ignore()
    if (!interactive(activity)) return this.#state('deferred', 'busy')
    return this.#guard(() => {
      this.#checkOffer()
      disk(space, this.#target, false)
      return this.#get('connecting', this.#target)
    })
  }

  connected(request, response) {
    if (this.#phase !== 'connecting' || request !== this.#request) return this.#ignore()
    return this.#guard(() => {
      requireResponse(request, response)
      this.#hash = createHash('sha256')
      return this.#state('downloading')
    })
  }

  chunk(request, bytes) {
    if (this.#phase !== 'downloading' || request !== this.#request) return this.#ignore()
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > this.#target.size - this.#received)
      return this.#stop('size')
    this.#hash.update(bytes)
    this.#received += bytes.byteLength
    return this.#state('downloading', 'downloading', { received: this.#received, total: this.#target.size })
  }

  #verify(lease, evidence) {
    matchLease(lease, this.#lease, this.#target)
    const input = { host: this.#host, target: this.#target, evidence }
    const result = this.#platform.package?.(input)
    requireThat(result?.ok === true && result.code === 'package-verified', 'package-unverified')
  }

  downloaded(request, lease, evidence) {
    if (this.#phase !== 'downloading' || request !== this.#request) return this.#ignore()
    return this.#guard(() => {
      requireThat(this.#received === this.#target.size, 'size')
      requireThat(this.#hash.digest('hex') === this.#target.sha256, 'sha256')
      this.#hash = this.#request = undefined
      this.#lease = lease?.id
      this.#verify(lease, evidence)
      return this.#state('ready', 'await-user-exit')
    })
  }

  // A deliberate normal quit is distinct from hiding to tray, a timer,
  // accepting the download, an OS shutdown or a failed host shutdown.
  requestExit(input) {
    if (this.#phase !== 'ready') return this.#ignore()
    const { userInitiated, activity, space, lease, evidence } = input ?? {}
    if (userInitiated !== true || !interactive(activity))
      return this.#state('ready', userInitiated === true ? 'busy' : 'await-user-exit')
    return this.#guard(() => {
      this.#checkOffer()
      disk(space, this.#target, true)
      this.#verify(lease, evidence)
      return this.#state('await-exit')
    })
  }

  afterExit(observation) {
    if (this.#phase !== 'await-exit') return this.#ignore()
    if (!exited(observation)) return this.#stop('exit-incomplete')
    return this.#guard(() => this.#get('rechecking'))
  }

  // The broker may consume the immutable plan immediately and exactly once
  // while holding the lease and exit barrier. There is no path/command input.
  rechecked(request, response, input) {
    if (this.#phase !== 'rechecking' || request !== this.#request) return this.#ignore()
    return this.#guard(() => {
      const { exit, space, lease, evidence } = input ?? {}
      const { code, target, record } = this.#read(response)
      if (code !== 'available') return this.#stop(code)
      requireThat(sameRelease(target, this.#target), 'offer-changed')
      requireThat(exited(exit), 'exit-incomplete')
      disk(space, target, true)
      this.#target = target
      this.#evidence = clone(evidence)
      // Never reuse a previously observed successful restart.
      delete this.#evidence.restart
      this.#verify(lease, this.#evidence)
      checkTime(target, this.#clock())
      const handoff = freeze({ leaseId: this.#lease, sha256: target.sha256, plan: this.#platform.plan })
      this.#phase = 'delivered'
      requireThat(this.#journal.claim(record, handoff) === true, 'handoff-unavailable')
      this.#handoff = handoff
      return this.#state('delivered', 'native-confirmation', { handoff })
    })
  }

  cancel() {
    if (['idle', 'stopped', 'cancelled', 'updated', 'recovery-required'].includes(this.#phase))
      return this.#ignore()
    if (locked.includes(this.#phase)) return this.#state(this.#phase, 'native-owner')
    return this.#stop('cancelled', 'cancelled')
  }

  interrupted(request) {
    if (!this.#request || request !== this.#request) return this.#ignore()
    return this.#stop('interrupted')
  }

  #settle(outcome) {
    requireThat(this.#journal.finish(this.#handoff, outcome) === true, 'checkpoint')
    return this.#stop(outcome, outcome === 'updated' || outcome === 'cancelled' ? outcome : 'stopped')
  }

  completed(handoff, report) {
    if (this.#phase !== 'delivered' || handoff !== this.#handoff) return this.#ignore()
    return this.#guard(() => {
      // The local broker must correlate the observed process with the
      // distinct per-attempt lease, even on a retry of the exact same EXE.
      requireThat(report?.leaseId === this.#lease, 'unbound-completion')
      const disposition =
        this.#host.platform === 'win32'
          ? windowsDisposition({ host: this.#host, target: this.#target, report })
          : report?.pkgSha256 === this.#target.sha256 &&
              report.authorization === 'granted' &&
              report.installer === 'completed'
            ? 'restart-required'
            : 'uncertain'
      if (disposition === 'uncertain') return this.#stop('verify-installation', 'recovery-required')
      if (disposition !== 'restart-required') return this.#settle(disposition)
      return this.#state('restart-required')
    })
  }

  restarted(handoff, restart) {
    if (this.#phase !== 'restart-required' || handoff !== this.#handoff) return this.#ignore()
    return this.#guard(() => {
      requireThat(restart?.leaseId === this.#lease, 'unbound-restart')
      const input = { host: this.#host, target: this.#target, evidence: { ...this.#evidence, restart } }
      const result = this.#platform.restart?.(input)
      requireThat(result?.ok === true && result.code === 'restart-verified', 'restart-unverified')
      return this.#settle('updated')
    })
  }
}
