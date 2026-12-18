import { requireNativeOperation, requireNativeImage } from '../native-core.ts'
import { tr, language, onLanguageChange } from '../i18n.ts'
import { modelPolicy } from '../model-policy.ts'
import { modelOptions } from '../model-options.ts'
import { chooseLanguage, languageState } from './language.ts'
import type { ChildProcess } from 'node:child_process'
import { generatePicture, type ImageHost } from './images.ts'
import { LocalLibrary } from './library.ts'
import { randomUUID } from 'node:crypto'
import { sessionRef } from '../activity.ts'
import { issue, issues, Problem, type Action } from '../shared.ts'
import { object } from './client.ts'
import { changeChoice, environmentStatus, type Choice, type Outcome } from './environment-settings.ts'
import { employeeOperations, type EmployeeBench } from './managed/bench.ts'
import type { EmployeeRoute } from './managed/route.ts'
import type { HostConfig, NativeWindow } from './native.ts'
import type { Workbench } from './workbench.ts'

type Message = Record<string, unknown>
const employeeFields: Record<string, string[]> = {
  language: ['code'],
  profile: ['reconcile'],
  refreshModels: [],
  verifyModels: [],
  rememberModel: ['group', 'model', 'sequence', 'effort', 'category', 'favourite'],
  unsent: ['id', 'text']
}
export type ToolReview = {
  kind: 'skill' | 'mcp' | 'instructions'
  name: string
  target: string
  endpoint?: string
  parameters?: number
  model?: boolean
} & Omit<import('./instruction-review.ts').InstructionReview, 'name' | 'target'>
// Global AGENTS.md links share the saved tool preferences and consent path.
const instructionOps = ['enableInstruction', 'disableInstruction', 'unlinkInstruction']
const changeOps = ['removeRoot', 'mute', 'unmute', 'enable', 'disable', 'unlink', ...instructionOps]
// Run outside the write queue: reads, and a renewal that waits for the browser.
const unqueued = [
  // Pin the account and register sign-out before a simultaneous quit can
  // dispose this view. Workbench serializes against its pending writes.
  'logout',
  'profile',
  'refreshModels',
  'verifyModels',
  'offline',
  'forkSaved',
  'language',
  'unsent',
  'renewImages',
  'chooseRenewal',
  'cancelRenewal',
  'environment'
]
type ToolDialogs = {
  images: ImageHost
  choose: (kind: 'skill' | 'mcp') => Promise<string | undefined>
  approve: (rows: ToolReview[]) => Promise<boolean>
  // Personal environment integrations. `activated` is true once per real input event in this view;
  // `confirm` is the native dialog, Cancel by default. Neither is reachable from the page.
  environment: {
    activated: () => boolean
    confirm: (choice: Choice) => Promise<boolean>
  }
}
// Keep the quote supplied by the current profile. A missing disclosure
// (including a legacy image listing) says nothing about the amount charged.
export const reviewRate = (text?: string) => text || tr('暂无费率')

export type GraphDialog = {
  type: 'question' | 'info'
  message: string
  detail: string
  buttons: string[]
  defaultId: 0
  cancelId: 0
  signal: AbortSignal
}

// One connection between the owner-checked Electron view and its private
// Desktop host. Neither surface gets a bearer, raw IPC or a choice of URL.
// The host receives instruction text on demand, never the account store.
export class Product {
  #config: HostConfig
  #local?: LocalLibrary
  #workspace: Workbench | EmployeeBench
  #host: NativeWindow
  #send: (channel: string, data: unknown) => void
  #archive: () => void
  #dialogs: ToolDialogs
  #proc?: ChildProcess
  #detach: () => void
  #life = new AbortController()
  #owner: string | EmployeeRoute
  #employeeVersion?: number
  #flights = new Map<string, { finish: (result?: Message) => void }>()
  #picture?: { id: string; stop: AbortController }
  #write = Promise.resolve()
  #group = new Map<number, Promise<void>>()
  #discovery = new Set<Promise<void>>()
  #publication = new Map<number, Promise<void>>()
  #refreshing?: Promise<void>
  #unwatch: () => void
  constructor(
    config: HostConfig,
    home: string,
    bench: Workbench | EmployeeBench,
    host: NativeWindow,
    send: (channel: string, data: unknown) => void,
    archive: () => void,
    _retiredConfirmation: unknown,
    dialogs: ToolDialogs
  ) {
    this.#config = config
    const { connection } = config
    const lifetime = AbortSignal.any([this.#life.signal, connection.signal])
    if ('employeeRoute' in connection) {
      if (!('employee' in bench) || connection.groupId !== config.group || lifetime.aborted)
        throw new Problem('expired')
      this.#owner = connection
      if (host.employeeCatalog?.current() !== false) this.#employeeVersion = connection.catalogVersion
    } else {
      if ('employee' in bench) throw new Problem('invalid')
      this.#owner = connection.session.owner
      this.#local = new LocalLibrary(config.runtime, home, lifetime)
    }
    this.#workspace = bench
    this.#host = host
    this.#send = send
    this.#archive = archive
    this.#dialogs = dialogs
    const detachLanguage = onLanguageChange(() => {
      this.#send('ag:language', languageState())
      this.#post({ type: 'ag:language', language: language() })
      this.resume()
    })
    this.#life.signal.addEventListener('abort', detachLanguage, { once: true })
    this.#detach = host.attachChannel({
      attach: proc => {
        this.#proc = proc
        this.#post({ type: 'ag:connected', language: language() })
        return message => this.#receive(object(message))
      }
    })
    // Anything here may still hold an access token of the current grant.
    this.#unwatch =
      'employee' in bench
        ? () => {}
        : bench.activity(() => (this.#picture ? 'picture' : host.busy ? 'busy' : undefined))
    const changed = (id: number) => {
      if (lifetime.aborted) return
      if (!('employeeRoute' in connection) && connection.catalogStatus?.(id).needsVerification) {
        this.publish()
        return
      }
      if ('employeeRoute' in connection) {
        if (id !== connection.groupId) return
        if (connection.catalogVersion === this.#employeeVersion) {
          // An identical signed observation can renew the visible deadline.
          // Do not replace DSH's provider or invalidate a running turn. If
          // the original ACK is pending, it will publish the latest profile.
          if (host.employeeCatalog?.current()) this.publish()
          return
        }
        this.#employeeVersion = connection.catalogVersion
      }
      // A restriction revokes admission synchronously. A signed addition
      // cannot release any new ID until its own exact Host acknowledgement.
      const published = this.#publishGroup(id)
      this.#publication.set(id, published)
      void published.catch(() => {
        if ('employeeRoute' in connection && this.#publication.get(id) === published && this.#connected())
          config.onExit()
      })
    }
    const detachCatalog = config.watchCatalog?.(changed)
    if (detachCatalog) lifetime.addEventListener('abort', detachCatalog, { once: true })
    // A refresh can land between Host init and Product mounting its sole watcher.
    if ('employeeRoute' in connection && this.#employeeVersion !== connection.catalogVersion)
      changed(connection.groupId)
  }
  get signal() {
    return this.#life.signal
  }
  get busy() {
    return !!this.#picture
  }
  dispose = () => {
    this.#unwatch()
    this.#life.abort()
    this.#detach()
    for (const flight of this.#flights.values()) flight.finish()
    this.#proc = undefined
  }
  #connected() {
    const { connection } = this.#config
    return (
      !this.#life.signal.aborted &&
      !connection.signal.aborted &&
      this.#owner === ('employeeRoute' in connection ? connection : connection.session.owner)
    )
  }
  get #bench() {
    if ('employee' in this.#workspace) throw new Problem('invalid')
    return this.#workspace
  }
  get #personal() {
    const { connection } = this.#config
    if ('employeeRoute' in connection) throw new Problem('invalid')
    return connection
  }
  get #library() {
    if (!this.#local) throw new Problem('invalid')
    return this.#local
  }
  #current() {
    if (!this.#connected()) throw new Problem('expired')
    if ('employee' in this.#workspace) {
      const { connection } = this.#config
      if (
        !('employeeRoute' in connection) ||
        this.#employeeVersion !== connection.catalogVersion ||
        this.#host.employeeCatalog?.current() === false
      )
        throw new Problem('catalogChanged')
      return this.#workspace.product()
    }
    return this.#bench.product(this.#personal)
  }
  publish() {
    if (this.#connected() && ('employee' in this.#workspace || this.#bench.state.account))
      this.#send('ag:profile', this.#current())
  }
  #post(data: Message) {
    if ('employee' in this.#workspace && !this.#connected()) return
    if (this.#proc?.connected) this.#proc.send(data, () => {})
  }
  #call(data: Message, signal: AbortSignal): Promise<Message> {
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.#post({ type: 'ag:cancel', id })
        finish()
      }
      const finish = (result?: Message) => {
        signal.removeEventListener('abort', abort)
        this.#flights.delete(id)
        if (signal.aborted) {
          const publish = data.type === 'ag:route' || data.type === 'ag:employee-catalog'
          reject(new Problem(publish && signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled'))
        } else if (!result || result.error) {
          const code = String(result?.error)
          reject(new Problem(Object.hasOwn(issues, code) ? (code as keyof typeof issues) : 'engine'))
        } else resolve(result)
      }
      if (!this.#proc?.connected || signal.aborted) return finish()
      this.#flights.set(id, { finish })
      signal.addEventListener('abort', abort, { once: true })
      try {
        this.#proc.send({ ...data, id }, error => {
          if (error) finish()
        })
      } catch (error) {
        finish()
      }
    })
  }
  #receive(data: Message) {
    if ('employee' in this.#workspace && !this.#connected()) return false
    const id = String(data.id)
    if (data.type === 'ag:result') this.#flights.get(id)?.finish(data)
    else if (data.type === 'ag:review-usage') {
      const { session, tokens } = data
      if (
        !this.#life.signal.aborted &&
        !this.#config.connection.signal.aborted &&
        sessionRef(session) &&
        (tokens === null || (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens > 0))
      )
        this.#send('ag:review-usage', { session, tokens })
    } else if (data.type === 'ag:verify-route') {
      void this.#verifyRequest(data).then(
        result => this.#post({ type: 'ag:done', id, ...result }),
        () => this.#post({ type: 'ag:done', id, error: 'catalogChanged' })
      )
    } else if (data.type === 'ag:generate') {
      try {
        requireNativeImage(data)
      } catch {
        this.#post({ type: 'ag:done', id, error: issues.invalid, submitted: false })
        return true
      }
      if ('employee' in this.#workspace && !this.#host.employeeCatalog?.image(data.model)) {
        this.#post({ type: 'ag:done', id, submitted: false, error: issues.catalogChanged })
        return true
      }
      if (this.#picture) {
        this.#post({ type: 'ag:done', id, error: issues.busy })
        return true
      }
      const stop = new AbortController()
      this.#picture = { id, stop }
      let submitted = false,
        mayHaveBeenBilled = false,
        withdrawn = false
      const prepare = this.#verify(Number(data.group))
      void prepare
        .then(() => {
          stop.signal.throwIfAborted()
          return generatePicture(
            this.#config,
            this.#dialogs.images,
            data,
            AbortSignal.any([stop.signal, this.#life.signal, this.#config.connection.signal]),
            {
              valid: async (signal, delivery) => {
                const checkOwner = () => {
                  if ('employee' in this.#workspace) return
                  if (!this.#connected()) throw new Problem('expired')
                }
                checkOwner()
                const { valid } = await this.#call(
                  {
                    type: 'ag:image-review',
                    request: id,
                    ...(delivery === true && submitted ? { delivery: true } : {})
                  },
                  signal
                )
                checkOwner()
                return valid === 'permission' || valid === true ? valid : false
              },
              submitted: () => {
                // Last synchronous action before the image POST. Later delivery
                // reviews keep their own custody checks for work already sent.
                submitted = true
              },
              failed: uncertain => {
                mayHaveBeenBilled = uncertain
              },
              withdrawn: () => {
                withdrawn = true
              }
            }
          )
        })
        .then(
          picture => this.#post({ type: 'ag:done', id, picture, submitted }),
          e => {
            // Sent ahead of the tool result on the same channel.
            if (withdrawn) this.#withdrawImages(Number(data.group))
            this.#post({
              type: 'ag:done',
              id,
              submitted,
              mayHaveBeenBilled,
              error:
                !submitted && issue(e) === 'cancelled'
                  ? tr('已取消生成，没有发送图片请求。')
                  : submitted && 'employee' in this.#workspace
                    ? language() === 'en'
                      ? 'No image was saved. Check your shared usage before sending again.'
                      : '未保存图片。请先查看共享用量，再决定是否重新发送。'
                    : issues[issue(e)]
            })
          }
        )
        .finally(() => {
          this.#picture = undefined
        })
    } else if (data.type === 'ag:interrupt') {
      if (this.#picture?.id === id) this.#picture.stop.abort()
    } else return false
    return true
  }
  async #verifyRequest(data: Message): Promise<Message> {
    const sid = data.session
    const group =
      typeof data.provider === 'string' && /^ag-[1-9]\d*$/.test(data.provider)
        ? Number(data.provider.slice(3))
        : undefined
    if (
      typeof sid !== 'string' ||
      !/^[a-zA-Z0-9_.:-]{1,180}$/.test(sid) ||
      !this.#connected() ||
      group === undefined ||
      !Number.isSafeInteger(group)
    )
      return { error: 'access' }
    try {
      await this.#verify(group)
      if (!this.#connected()) throw new Problem('catalogChanged')
      const { connection } = this.#config
      if ('employeeRoute' in connection) {
        if (group !== connection.groupId || !this.#host.employeeCatalog?.admitted())
          throw new Problem('catalogChanged')
      } else if (group === undefined || connection.paused(group)) throw new Problem('keyPaused')
      else if (!connection.catalogGuard(group)()) throw new Problem('catalogChanged')
      return { verified: true }
    } catch (error) {
      const code = issue(error, 'catalogChanged')
      if (!this.#connected() || ['access', 'expired', 'noGroup', 'keyPaused'].includes(code))
        return { error: 'access' }
      if (code === 'quota' || code === 'usageLimit') return { error: 'quota' }
      if (code === 'timeout' || code === 'offline') return { error: code }
      return { error: 'catalogChanged' }
    }
  }
  async #publishGroup(id: number) {
    const { connection } = this.#config
    if ('employeeRoute' in connection) {
      const catalog = this.#host.employeeCatalog
      if (!catalog || id !== connection.groupId || !this.#connected()) throw new Problem('noGroup')
      const version = connection.catalogVersion
      const update = catalog.prepare()
      const signal = AbortSignal.any([this.signal, connection.signal, AbortSignal.timeout(15000)])
      const reply = await this.#call(update.message, signal)
      if (signal.aborted || !this.#connected() || version !== connection.catalogVersion)
        throw new Problem('catalogChanged')
      update.accept(reply)
      this.publish()
      return
    }
    const models = this.#current().catalogs[id] ?? []
    const route = this.#host.updateGroup({ id, models })
    await this.#call(
      { type: 'ag:route', route },
      AbortSignal.any([this.#life.signal, this.#config.connection.signal, AbortSignal.timeout(15000)])
    )
  }
  async #verify(group: number) {
    const { connection } = this.#config
    if ('employeeRoute' in connection) {
      if (group !== connection.groupId) throw new Problem('noGroup')
      if (connection.needsVerification) await connection.verifyCatalog()
    } else if (connection.catalogStatus?.(group).needsVerification) {
      const unchanged = connection.catalogGuard(group, true, 'run')
      await this.#connect(group, 'verify')
      if (!unchanged()) throw new Problem('catalogChanged')
    }
  }
  #connect(group: number, mode: 'linked' | 'explicit' | 'passive' | 'verify' = 'linked'): Promise<void> {
    if ('employee' in this.#workspace) throw new Problem('model')
    const current = this.#current()
    const g = current.groups.find(g => g.groupId === group)
    if (!g || (!g.linked && mode !== 'explicit')) throw new Problem('noGroup')
    const existing = this.#group.get(group)
    if (existing && mode !== 'explicit') {
      if (mode !== 'passive' || this.#discovery.has(existing)) return existing
      const same = this.#personal.catalogGuard(group, false)
      return existing.then(() => {
        if (!same() || !this.#connected()) throw new Problem('catalogChanged')
        return this.#connect(group, mode)
      })
    }
    const loading = (async () => {
      if (mode === 'passive' || mode === 'verify')
        await this.#bench.refreshModels(group, this.#personal, this.#life.signal, mode === 'passive')
      else await this.#bench.productGroup(group, undefined, mode === 'explicit' && !g.linked)
      await (this.#publication.get(group) ?? this.#publishGroup(group))
      this.publish()
    })().finally(() => {
      if (this.#group.get(group) === loading) this.#group.delete(group)
      this.#discovery.delete(loading)
    })
    if (mode === 'passive') this.#discovery.add(loading)
    this.#group.set(group, loading)
    return loading
  }
  #refresh(group?: number) {
    if (group !== undefined) return this.#connect(group, 'passive')
    if (this.#refreshing) return this.#refreshing
    const profile = this.#current()
    const groups = profile.groups.filter(g => g.linked && profile.catalogs[g.groupId])
    const checks = groups.map(g => this.#personal.catalogGuard(g.groupId, false))
    const loading: Promise<void> = Promise.resolve()
      .then(async () => {
        let failure: unknown
        for (const [i, g] of groups.entries()) {
          if (!checks[i]() || !this.#connected() || this.#refreshing !== loading) break
          try {
            await this.#connect(g.groupId, 'passive')
          } catch (error) {
            failure ??= error
          }
        }
        if (failure) throw failure
      })
      .finally(() => {
        if (this.#refreshing === loading) this.#refreshing = undefined
      })
    this.#refreshing = loading
    return loading
  }
  #invalidate() {
    this.#group.clear()
    this.#refreshing = undefined
    this.#personal.invalidateCatalogs()
  }
  resume() {
    if (!this.#connected()) return
    void this.request('verifyModels')
  }
  // AG withdrew this group's image permission (images.ts forgot that listing).
  // Republish the group's route with its chat models as they are, without a
  // network request: the Host and the window stop offering the stale listing.
  // A running turn, chat and other groups continue; a refresh reloads AG's.
  #withdrawImages(group: number) {
    try {
      const models = this.#current().catalogs[group]
      if (!models?.length) return
      const route = this.#host.updateGroup({ id: group, models })
      void this.#call(
        { type: 'ag:route', route },
        AbortSignal.any([this.#life.signal, AbortSignal.timeout(15000)])
      )
        .catch(() => {})
        .finally(() => this.publish())
    } catch {
      // Signed out or the group left the grant: nothing is offered anyway.
    }
  }
  // After a replacement grant: reload groups the old grant had loaded, and
  // drop native routes for groups the new consent left out. Newly granted
  // groups are linked only when the user selects them.
  async #afterRenewal(before: number[]) {
    this.#group.clear()
    this.#refreshing = undefined
    const granted = new Set(
      this.#current()
        .groups.filter(g => g.linked)
        .map(g => g.groupId)
    )
    for (const id of before) {
      try {
        if (granted.has(id)) await this.#connect(id)
        else await this.#publication.get(id)
      } catch {
        // The group stays listed as not loaded and can be reloaded later.
      }
    }
    this.publish()
  }
  async #action(action: Action) {
    const state = await this.#bench.action(action)
    if (state.issue) throw new Problem(state.issue)
    this.publish()
  }
  async #tools(arg: Message) {
    const request = (action: Message) => {
      this.#current()
      return this.#call(
        { type: 'ag:tools', action },
        AbortSignal.any([this.#life.signal, this.#config.connection.signal, AbortSignal.timeout(45000)])
      )
    }
    const op = arg.op
    const id = arg.id
    const notes = instructionOps.includes(String(op))
    // The account's in-app AGENTS.md text, so a linked file never sends it twice.
    const known = () => {
      const book = this.#bench.state.personalMemory
      return book?.enabled && book.instructions ? [book.instructions] : []
    }
    if (op === 'instructions') return (await request({ op, known: known() })).instructions
    if (op === 'list' || op === 'poll' || op === 'restart') {
      if (op === 'restart' && typeof id !== 'string') throw new Problem('invalid')
      return (await request({ op, id })).tools
    }
    const change: Message = { op }
    if (op === 'addRoot') {
      const kind = arg.kind
      if (kind !== 'skill' && kind !== 'mcp') throw new Problem('invalid')
      const path = await this.#dialogs.choose(kind)
      if (!path) return (await request({ op: 'poll' })).tools
      change.kind = kind
      change.path = path
    } else if (op === 'enable' && Array.isArray(arg.ids)) {
      if (
        !arg.ids.length ||
        arg.ids.length > 256 ||
        !arg.ids.every(id => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id))
      )
        throw new Problem('invalid')
      change.ids = arg.ids
    } else {
      if (!changeOps.includes(String(op)) || typeof id !== 'string' || id.length > 100)
        throw new Problem('invalid')
      change.id = id
    }
    const { next, review } = await request({ op: 'plan', change, ...(notes ? { known: known() } : {}) })
    if (
      !next ||
      ((op === 'enable' || op === 'enableInstruction') && (!Array.isArray(review) || !review.length)) ||
      (notes && Array.isArray(review) && review.some(row => row?.kind !== 'instructions'))
    )
      throw new Problem('invalid')
    if (Array.isArray(review) && !(await this.#dialogs.approve(review)))
      return notes
        ? (await request({ op: 'instructions', known: known() })).instructions
        : (await request({ op: 'poll' })).tools
    this.#current()
    const prefs = next as import('./storage.ts').ToolPreferences
    await this.#bench.saveToolLinks(prefs)
    this.#config.toolLinks = prefs
    const updated = await request({
      op: 'commit',
      prefs,
      ...(notes ? { scope: 'instructions', known: known() } : {})
    })
    this.publish()
    return notes ? updated.instructions : updated.tools
  }
  #environment(outcome?: Outcome) {
    return {
      ...environmentStatus({ ...this.#bench.environmentChoices(), engine: this.#host.environment }),
      ...(outcome ? { outcome } : {})
    }
  }
  async #setEnvironment(arg: Message) {
    const connection = this.#personal
    const outcome = await changeChoice({
      ...this.#bench.environmentChoices(),
      choice: arg.choice,
      enabled: arg.enabled,
      activated: this.#dialogs.environment.activated,
      confirm: async choice => {
        const allowed = await this.#dialogs.environment.confirm(choice)
        this.#current()
        return allowed
      },
      save: enabled => this.#bench.setEnvironmentChoices(enabled, connection)
    })
    return this.#environment(outcome)
  }
  async #process(operation: string, arg: Message) {
    requireNativeOperation(operation)
    const id = arg.id as string
    const { connection } = this.#config
    if (operation === 'rememberModel') {
      if (!this.#connected() || Object.keys(arg).some(key => !employeeFields.rememberModel.includes(key)))
        throw new Problem('invalid')
      if ('employeeRoute' in connection) {
        await connection.rememberModel(arg)
        // A choice can land while a manual discovery is being acknowledged.
        // Save that choice immediately and publish only the complete profile.
        await this.#publication.get(connection.groupId)
      } else await this.#bench.rememberModel(arg)
      this.publish()
      return this.#current()
    }
    if (operation === 'verifyModels') {
      if ('employeeRoute' in connection) await this.#publication.get(connection.groupId)
      const profile = this.#current()
      for (const group of profile.groups) {
        if (arg.group !== undefined && group.groupId !== arg.group) continue
        if (group.linked && !group.paused && (group.needsVerification || group.stale)) {
          if (group.needsVerification) await this.#verify(group.groupId)
          else if ('employeeRoute' in connection) await connection.refreshCatalog()
          else await this.#connect(group.groupId, 'verify')
        }
      }
      return this.#current()
    }
    if ('employeeRoute' in connection) {
      if (!this.#connected()) throw new Problem('expired')
      if (operation === 'unsent') return ''
      if (operation === 'refreshModels') await connection.syncCatalog()
      if (operation === 'refreshModels' || operation === 'profile') {
        await this.#publication.get(connection.groupId)
        const profile = this.#current()
        return arg.reconcile === true ? { profile, changed: issues.catalogChanged } : profile
      }
    }
    if (operation === 'unsent') {
      if (this.#life.signal.aborted || this.#config.connection.signal.aborted) throw new Problem('expired')
      return this.#bench.unsent(this.#config.workspace, id, arg.text)
    }
    const current = this.#current()
    switch (operation) {
      case 'language':
        return arg.code === undefined ? languageState() : chooseLanguage(arg.code)
      case 'tools':
        return this.#tools(arg)
      case 'environment':
        return this.#environment()
      case 'setEnvironment':
        return this.#setEnvironment(arg)
      case 'profile':
        return arg.reconcile === true ? { profile: current, changed: issues.catalogChanged } : current
      case 'theme':
        if (arg.theme !== 'light' && arg.theme !== 'dark' && arg.theme !== 'system')
          throw new Problem('invalid')
        if (current.theme !== arg.theme) await this.#action({ type: 'theme', theme: arg.theme })
        return this.#current().theme
      case 'localSources':
        return { ...(await this.#library.sources()), workspace: this.#config.workspace }
      case 'localSessions':
        return this.#library.list(arg.source)
      case 'localPreview':
        return this.#library.preview(arg.key)
      case 'localClear':
        return this.#library.clear()
      case 'forkSaved': {
        const { command, through } = arg
        if (
          !sessionRef(id) ||
          !sessionRef(command) ||
          typeof through !== 'number' ||
          !Number.isSafeInteger(through) ||
          through < 1
        )
          throw new Problem('invalid')
        const host = this.#proc
        const signal = AbortSignal.any([
          this.#life.signal,
          this.#config.connection.signal,
          AbortSignal.timeout(15000)
        ])
        const receipt = await this.#call({ type: 'ag:fork-saved', session: id, command, through }, signal)
        if (signal.aborted || !this.#connected() || this.#proc !== host) throw new Problem('expired')
        if (
          receipt.saved !== true ||
          receipt.session !== id ||
          receipt.command !== command ||
          receipt.through !== through
        )
          throw new Problem('storage')
        return { saved: true, session: id, command, through }
      }
      case 'localImport':
        if (this.busy) throw new Problem('busy')
        return this.#library.import(arg.ticket, (source, items) =>
          this.#call(
            { type: 'ag:import', source, items },
            AbortSignal.any([this.#life.signal, this.#config.connection.signal, AbortSignal.timeout(50000)])
          )
        )
      case 'pin':
      case 'reply': {
        const profile = await this.#bench.changeLinks(
          arg.id,
          operation === 'pin' ? arg.pin : undefined,
          operation === 'reply' ? arg.from : undefined
        )
        this.publish()
        return profile
      }
      case 'tuning': {
        const group = Number(arg.group),
          model = String(arg.model)
        if (this.busy || this.#group.has(group)) throw new Problem('busy')
        const before = current.catalogs[group]?.find(m => m.id === model)
        if (!before || !current.groups.some(g => g.groupId === group && g.linked)) throw new Problem('model')
        const valid = this.#personal.catalogGuard(group)
        await this.#bench.setTuning(group, model, arg.cap, arg.child)
        try {
          if (!valid()) throw new Problem('catalogChanged')
          await this.#publishGroup(group)
        } catch (error) {
          if (valid()) {
            await this.#bench.setTuning(group, model, before.cap, before.childEffort)
            await this.#publishGroup(group).catch(() => {})
          }
          throw error
        }
        this.publish()
        return this.#current()
      }
      case 'device':
      case 'setDevice': {
        const result = await this.#bench.deviceSettings(
          operation === 'device' ? undefined : { note: arg.note, paused: arg.paused, revision: arg.revision }
        )
        this.publish()
        return result
      }
      case 'registerDevice': {
        const result = await this.#bench.deviceSettings(undefined, true)
        this.resume()
        return result
      }
      case 'sidebarUsage':
        return this.#bench.setSidebarUsage(arg.hidden)
      case 'connect':
        await this.#connect(Number(arg.group), 'explicit')
        return this.#current()
      case 'offline':
        this.#invalidate()
        return
      case 'refreshModels':
        await this.#refresh(arg.group === undefined ? undefined : Number(arg.group))
        return this.#current()
      case 'chooseRenewal':
      case 'renewImages': {
        if ('employee' in current) throw new Problem('invalid')
        // Groups and image choices come only from the original browser approval.
        const before = Object.keys(current.catalogs).map(Number)
        let result
        if (operation === 'chooseRenewal') {
          const { ticket, decision } = arg
          if (
            typeof ticket !== 'string' ||
            ticket !== current.renewalChoice?.ticket ||
            (decision !== 'continue' &&
              decision !== 'check' &&
              decision !== 'discard' &&
              decision !== 'later') ||
            !this.#dialogs.environment.activated()
          )
            throw new Problem('invalid')
          result = await this.#bench.chooseRenewal(ticket, decision)
          if (!result) return { profile: this.#current() }
        } else result = await this.#bench.renewImages()
        const refresh = this.#write.then(() => this.#afterRenewal(before))
        this.#write = refresh.catch(() => {})
        await refresh
        return { ...result, profile: this.#current() }
      }
      case 'cancelRenewal':
        if ('employee' in current) throw new Problem('invalid')
        // A delayed profile can still show Cancel for the previous decision.
        // Refresh that view and require a new click. Keep a matching stop synchronous.
        if (typeof arg.attempt !== 'string' || arg.attempt !== current.renewal?.attempt) {
          this.publish()
          throw new Problem('invalid')
        }
        this.#bench.cancelRenewal()
        return
      case 'retryCancellation':
        if ('employee' in current) throw new Problem('invalid')
        if (!current.renewalCancellation || current.renewal) throw new Problem('busy')
        await this.#bench.action({ type: 'retryRevoke' })
        this.publish()
        return
      case 'default': {
        const group = Number(arg.group),
          model = String(arg.model)
        const valid = this.#personal.catalogGuard(group)
        const wallet = current.groups.find(g => g.groupId === group)
        const rows = current.catalogs[group] ?? []
        if (
          !wallet?.linked ||
          wallet.paused ||
          wallet.stale ||
          modelPolicy(model).hidden ||
          !(wallet.revision ? modelOptions(rows, 'tools').options : rows).some(m => m.id === model)
        )
          throw new Problem('model')
        await this.#call(
          { type: 'ag:default', provider: 'ag-' + group, model },
          AbortSignal.any([this.#life.signal, AbortSignal.timeout(15000)])
        )
        if (!valid()) throw new Problem('catalogChanged')
        return await this.#bench.productGroup(group, model)
      }
      case 'manage':
      case 'openProfile':
        return this.#action({ type: operation })
      case 'archive':
        if (this.busy) throw new Problem('busy')
        this.#archive()
        return
      case 'logout':
        return this.#action({ type: 'logout' })
      default:
        throw new Problem('invalid')
    }
  }
  request = async (operation: string, ...args: [value?: unknown]) => {
    try {
      const [value] = args
      const arg = object(value)
      const employee = 'employee' in this.#workspace
      if (employee) {
        // Deny before doing any personal catalogue lookup, including queued
        // selection guards. Refresh takes no group, route or optional payload.
        const fields = employeeFields[operation]
        if (
          !employeeOperations.has(operation) ||
          !fields ||
          args.length > 1 ||
          (operation === 'refreshModels' && args.length !== 0) ||
          (operation === 'verifyModels' && args.length !== 0) ||
          (value !== undefined && value !== arg) ||
          Object.keys(arg).some(key => !fields.includes(key))
        )
          throw new Problem('invalid')
      }
      const selection = operation === 'default' || operation === 'tuning'
      if (selection) await this.#verify(Number(arg.group))
      const valid =
        selection || operation === 'connect'
          ? this.#personal.catalogGuard(Number(arg.group), selection)
          : undefined
      if (selection && valid && !valid()) throw new Problem('catalogChanged')
      const run = async () => {
        if (valid && !valid()) throw new Problem('catalogChanged')
        const result = await this.#process(operation, arg)
        if (employee && !this.#connected()) throw new Problem('expired')
        return result
      }
      if (unqueued.includes(operation)) return { result: await run() }
      const next = this.#write.then(run)
      this.#write = next.then(
        () => {},
        () => {}
      )
      return { result: await next }
    } catch (e) {
      return { error: issues[issue(e)] }
    }
  }
}
