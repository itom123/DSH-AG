import { randomBytes } from 'node:crypto'
import { DesktopUpdate } from './update.mjs'
import * as mac from './mac-update.mjs'
import { checkInstalled, laneOf, requireThat } from './protocol.mjs'
import { readManifest, requestStream } from './transport.mjs'
import { publicView } from './status.mjs'

const terminal = new Set(['stopped', 'cancelled', 'updated', 'recovery-required'])
const inactive = new Set(['idle', 'stopped', 'cancelled', 'updated'])
const quiet = a =>
  a?.activeTasks === 0 &&
  a.pendingWrites === 0 &&
  a.unsaved === false &&
  a.operations === 0 &&
  a.quitting === false &&
  a.systemShutdown === false
const pause = signal =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(Error('interrupted'))
    const abort = () => {
      clearTimeout(timer)
      reject(Error('interrupted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 1000)
    signal.addEventListener('abort', abort, { once: true })
  })

// Runs in a separate, detached Node process. The engine, native lease and
// journal remain here after Electron's IPC channel disconnects.
export class UpdateBroker {
  #native
  #policy
  #publish
  #transport
  #engine
  #offer
  #token
  #abort
  #running
  #view
  #artifact
  #handoff
  #intent
  #intentWait
  #intentResolve
  constructor({ native, policy, publish, transport = requestStream }) {
    checkInstalled(native.host)
    laneOf(native.host)
    this.#native = native
    this.#policy = policy
    this.#publish = publish
    this.#transport = transport
    this.#view = publicView({ phase: 'idle', code: 'idle' }, native.host)
  }
  get view() {
    return this.#view
  }
  async settled() {
    await this.#running
  }
  #state(value) {
    this.#view = publicView(value, this.#native.host)
    this.#publish(this.#view)
    return this.#view
  }
  async recover() {
    // Collector authenticates durable receipt against journal and current tree.
    try {
      const receipt = await this.#native.readReceipt()
      if (receipt)
        this.#state(
          terminal.has(receipt.phase) ? receipt : { phase: 'recovery-required', code: 'checkpoint' }
        )
    } catch {
      this.#state({ phase: 'recovery-required', code: 'checkpoint' })
    }
    return this.view
  }
  async check() {
    if (this.#running || !(inactive.has(this.view.phase) || this.view.phase === 'offered')) return this.view
    const abort = (this.#abort = new AbortController())
    this.#token = this.#offer = this.#intent = undefined
    this.#intentWait = new Promise(resolve => {
      this.#intentResolve = resolve
    })
    this.#engine = new DesktopUpdate({
      host: this.#native.host,
      policy: this.#policy,
      clock: () => this.#native.clock(),
      journal: this.#native.journal,
      mac
    })
    this.#running = this.#check(abort)
    try {
      await this.#running
    } finally {
      this.#running = undefined
    }
    return this.view
  }
  async #check(abort) {
    const engine = this.#engine
    let request
    try {
      // The product authorizes anonymous discovery; consent remains per offer.
      const state = engine.check('background', true)
      this.#state(state)
      if (state.phase !== 'checking') return
      request = state.request
      const response = await readManifest(state.request, abort.signal, this.#transport)
      if (abort.signal.aborted) return
      const checked = engine.checked(state.request, response)
      if (checked.phase === 'offered') {
        this.#offer = checked.offer
        this.#token = randomBytes(16).toString('hex')
      }
      this.#state({ ...checked, token: this.#token })
    } catch {
      if (!abort.signal.aborted) this.#state(engine.interrupted(request))
    }
    if (!abort.signal.aborted && this.view.phase === 'checking')
      this.#state({ phase: 'stopped', code: 'interrupted' })
  }
  parentDisconnected() {
    // Crash or transport loss cannot leave a ready broker waiting forever.
    if (!this.#intent) this.cancel()
  }
  consent(token) {
    if (this.#running || this.view.phase !== 'offered' || token !== this.#token) return this.view
    this.#token = undefined
    const state = this.#engine.confirm(this.#offer)
    this.#state(state)
    if (state.phase !== 'confirmed') return this.view
    const abort = this.#abort
    this.#running = this.#drive(abort).finally(() => {
      this.#running = undefined
    })
    return this.view
  }
  armExit(intent) {
    // Deliberate-quit intent must arrive while the authenticated parent exists.
    // The native owner independently authenticates it and proves full exit.
    this.#intent = intent
    this.#intentResolve?.(intent)
  }
  cancel() {
    if (!this.view.canCancel) return this.view
    this.#abort?.abort()
    this.#token = undefined
    return this.#state(this.#engine.cancel())
  }
  async #drive(abort) {
    const n = this.#native,
      e = this.#engine,
      target = this.#offer,
      signal = abort.signal
    let delivered = false
    const live = () => {
      if (signal.aborted) throw Error('interrupted')
    }
    try {
      let activity = await n.activity()
      live()
      while (!quiet(activity)) {
        this.#state({ phase: 'deferred', code: 'busy' })
        await pause(signal)
        activity = await n.activity()
        live()
      }
      const space = await n.reserve(target)
      live()
      const connecting = e.download(activity, space)
      this.#state(connecting)
      if (connecting.phase !== 'connecting') return
      this.#artifact = await n.openDownload(target)
      live()
      const a = this.#artifact
      requireThat(
        a && /^[0-9a-f]{32}$/.test(a.id) && a.handle && typeof a.path === 'string',
        'changed-artifact'
      )
      const stat = await a.handle.stat()
      live()
      requireThat(stat.isFile() && stat.nlink === 1 && stat.size === 0, 'changed-artifact')
      const { response, stream } = await this.#transport(connecting.request, signal, false)
      const connected = e.connected(connecting.request, response)
      this.#state(connected)
      if (connected.phase !== 'downloading') {
        stream.destroy?.()
        return
      }
      try {
        for await (const chunk of stream) {
          live()
          const progress = e.chunk(connecting.request, chunk)
          this.#state(progress)
          if (progress.phase !== 'downloading') {
            stream.destroy?.()
            return
          }
          let offset = 0
          while (offset < chunk.length) {
            live()
            const { bytesWritten } = await a.handle.write(chunk, offset, chunk.length - offset)
            requireThat(bytesWritten > 0, 'disk')
            offset += bytesWritten
          }
        }
      } finally {
        stream.destroy?.()
      }
      await a.handle.sync()
      live()
      let observed = await n.inspect(a, target)
      live()
      const ready = e.downloaded(connecting.request, observed.lease, observed.evidence)
      this.#state(ready)
      if (ready.phase !== 'ready') return
      // Download consent never closes the app. Wait for its existing QuitDecision.
      const intent =
        this.#intent ??
        (await Promise.race([
          this.#intentWait,
          new Promise((_, reject) =>
            signal.addEventListener('abort', () => reject(Error('interrupted')), { once: true })
          )
        ]))
      live()
      requireThat(
        intent?.orderly === true && intent.sessionEnding === false && intent.shutdownFailed === false,
        'exit-incomplete'
      )
      await n.armExit(intent)
      live()
      // Native adapter preserves the last pre-shutdown activity observation in
      // this parent-authenticated ticket. Unknown activity defers the upgrade.
      activity = await n.activity()
      live()
      observed = await n.inspect(a, target)
      live()
      const exitRequested = e.requestExit({ userInitiated: true, activity, ...observed })
      this.#state(exitRequested)
      if (exitRequested.phase !== 'await-exit') return
      const exit = await n.waitForDeliberateExit(signal)
      live()
      const recheck = e.afterExit(exit)
      this.#state(recheck)
      if (recheck.phase !== 'rechecking') return
      const latest = await readManifest(recheck.request, signal, this.#transport)
      live()
      observed = await n.inspect(a, target)
      live()
      const handoff = e.rechecked(recheck.request, latest, { exit, ...observed })
      this.#state(handoff)
      // claim() may have committed before reporting an uncertain result.
      if (handoff.phase === 'recovery-required') delivered = true
      if (handoff.phase !== 'delivered') return
      delivered = true
      this.#handoff = handoff.handoff
      await n.writeReceipt(this.view)
      const report = await n.install({ artifact: a, target, handoff: this.#handoff })
      const completed = e.completed(this.#handoff, report)
      this.#state(completed)
      await n.writeReceipt(this.view)
      if (completed.phase === 'restart-required') {
        const restart = await n.restart({ artifact: a, target, handoff: this.#handoff })
        this.#state(e.restarted(this.#handoff, restart))
        await n.writeReceipt(this.view)
      }
      // Only independently settled outcomes allow removal of the lease.
      if (terminal.has(this.view.phase) && this.view.phase !== 'recovery-required') delivered = false
    } catch {
      if (!signal.aborted || delivered) {
        this.#state({
          phase: delivered ? 'recovery-required' : 'stopped',
          code: delivered ? 'verify-installation' : 'verification-unavailable'
        })
        await n.writeReceipt(this.view).catch(() => {})
      }
    } finally {
      if (!delivered) {
        await n.cleanup(this.#artifact).catch(() => {})
        this.#artifact = undefined
      }
    }
  }
}
