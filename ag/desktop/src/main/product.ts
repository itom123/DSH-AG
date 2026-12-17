import { tr, language, onLanguageChange } from '../i18n.ts'
import { modelPolicy } from '../model-policy.ts'
import { modelOptions } from '../model-options.ts'
import { chooseLanguage, languageState } from './language.ts'
import type { ChildProcess } from 'node:child_process'
import { generatePicture, type ImageHost } from './images.ts'
import { LocalLibrary } from './library.ts'
import { randomUUID } from 'node:crypto'
import { budget, checkedDelegates, commandPlan, reviewThreshold } from '../commands.ts'
import { recordActivity, sessionRef } from '../activity.ts'
import { contextSize, tokenNumber } from '../capabilities.ts'
import { stepAudit } from '../graph-audit.ts'
import { graphScope, delegatedModels } from '../graph-access.ts'
import { automaticPlan } from '../routing.ts'
import { interruptWorkflow, selectProfile } from '../workflow.ts'
import { contextFor } from '../memory.ts'
import {
  issue,
  issues,
  Problem,
  type Action,
  type CommandGraph,
  type MemoryBook,
  type Model,
  type Wallet,
  type WorkflowTrace,
  type Turn
} from '../shared.ts'
import { allowedWallets, object, QuoteConflict } from './client.ts'
import { changeChoice, environmentStatus, type Choice, type Outcome } from './environment-settings.ts'
import { runGraph, type graphClock, type GraphOptions } from './commands.ts'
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
  session: ['id', 'policy'],
  trace: ['id', 'full'],
  stop: ['id', 'command'],
  unsent: ['id', 'text'],
  save: ['id', 'graph']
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
  'stop',
  // Pin the account and register sign-out before a simultaneous quit can
  // dispose this view. Workbench serializes against its pending writes.
  'logout',
  'profile',
  'refreshModels',
  'verifyModels',
  'offline',
  'session',
  'forkSaved',
  'trace',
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
type Running = {
  stop: AbortController
  flow: WorkflowTrace
  command: string
  input: string
  clock?: ReturnType<typeof graphClock>
  reviewed?: () => void
  prepare?: () => Promise<void>
}
type Progress = (
  n: number,
  delegates: number,
  models: unknown,
  audit: unknown,
  stageId: unknown,
  actors: unknown
) => void
type Flight = {
  finish: (result?: Message) => void
  stage?: {
    owner: Running
    progress: Progress
    review: (group: number, model?: string) => void
    submitted: () => void
  }
}

// Keep the quote supplied by the current profile. A missing disclosure
// (including a legacy image listing) says nothing about the amount charged.
export const reviewRate = (text?: string) => text || tr('暂无费率')

function graphRates(
  flow: WorkflowTrace,
  ceiling: ReturnType<typeof budget>,
  catalogs: Record<number, Model[]>,
  pageNotice = '',
  delegates: { wallet: number; model: string; group: string }[] = []
) {
  const pages: string[] = []
  const limits = new Map(ceiling.rows.map(row => [row.wallet, row]))
  const assignments = [
    ...flow.stages.map(({ wallet, model, effort }) => ({ wallet, model, effort, delegate: false })),
    ...delegates.map(({ wallet, model }) => ({ wallet, model, effort: undefined, delegate: true }))
  ]
  for (const { wallet, group } of delegates) {
    // These ceilings overlap. A child consumes its own step's allowance,
    // never a new per-route budget. Restricted steps cannot delegate.
    const eligible = flow.stages.filter(s => !s.inputOnly || s.wallet === wallet).length
    limits.set(wallet, { wallet, name: group, requests: eligible * (ceiling.total / flow.stages.length) })
  }
  const groups = [...limits.values()]
  const numbered = new Set(groups.map(r => r.name)).size !== groups.length
  let page = '',
    preview = '',
    count = 0,
    rows = 0
  for (const [index, group] of groups.entries()) {
    // Number the entire list on a collision. A real name could itself
    // start with another group's ordinal. Never display account or key IDs.
    const prefix = numbered ? '#' + (index + 1) + ' · ' : ''
    const title = prefix + group.name + tr(' · 最多 ') + group.requests + tr(' 次', group.requests)
    const seen = new Set<string>()
    for (const stage of assignments) {
      if (stage.wallet !== group.wallet) continue
      const key = JSON.stringify([stage.model, stage.effort, stage.delegate])
      if (seen.has(key)) continue
      const model = catalogs[group.wallet]?.find(m => m.id === stage.model)
      if (!model) throw new Problem('model')
      const line = [
        stage.delegate ? (language() === 'en' ? 'Subagents' : '子智能体') : undefined,
        stage.model,
        stage.effort,
        tokenNumber(contextSize(model)) + ' tokens',
        reviewRate(model.priceText)
      ]
        .filter(Boolean)
        .join(' · ')
      // Pack whole assignments, repeating the group ceiling on continuation
      // pages. IDs and decimal strings are never shortened or recomputed.
      const next = page + (seen.size ? '\n' : (page ? '\n\n' : '') + title + '\n') + line
      // Keep the employee quota visible on every detail page, within the
      // same page budget. Compact reviews already include it on the summary.
      const full = next + pageNotice
      if (page && (rows === 8 || full.length > 820 || full.split('\n').length > 12)) {
        pages.push(page + pageNotice)
        page = title + '\n' + line
        rows = 0
      } else page = next
      seen.add(key)
      count++
      rows++
      if (count <= 2 && page.length <= 340 && !pages.length) preview = page
    }
  }
  if (!pages.length) return { detail: page, pages }
  pages.push(page + pageNotice)
  const detail =
    (preview ? preview + '\n\n' : '') +
    tr('模型分配总数 · ') +
    count +
    tr('。选择“查看全部分配”可逐页查看分组、请求上限、模型和费率。')
  return { detail, pages }
}

type GraphReview = {
  summary: string
  pages: string[]
  signal: AbortSignal
  check: () => void
  checkPolicy: () => Promise<void>
}
export type GraphDialog = {
  type: 'question' | 'info'
  message: string
  detail: string
  buttons: string[]
  defaultId: 0
  cancelId: 0
  signal: AbortSignal
}

// Detail dialogs are read-only. Only an explicit Run once on the summary
// can approve the captured graph, even when a button index is reused.
export async function confirmGraph(review: GraphReview, show: (dialog: GraphDialog) => Promise<number>) {
  const { pages, signal } = review
  let page = -1
  signal.throwIfAborted()
  review.check()
  for (;;) {
    const summary = page < 0
    const choices: { label: string; target: number | 'run' | 'cancel' }[] = [
      { label: tr('取消'), target: 'cancel' }
    ]
    if (summary) {
      if (pages.length) choices.push({ label: tr('查看全部分配'), target: 0 })
      choices.push({ label: tr('运行一次'), target: 'run' })
    } else {
      choices.push({ label: tr('返回摘要'), target: -1 })
      if (page > 0) choices.push({ label: tr('上一页'), target: page - 1 })
      if (page + 1 < pages.length) choices.push({ label: tr('下一页'), target: page + 1 })
    }
    const response = await show({
      type: summary ? 'question' : 'info',
      message: summary
        ? tr('运行这张指挥画布？')
        : tr('分组、模型和费率') + ' · ' + (page + 1) + ' / ' + pages.length,
      detail: summary ? review.summary : pages[page],
      buttons: choices.map(c => c.label),
      defaultId: 0,
      cancelId: 0,
      signal
    })
    const target = choices[response]?.target
    signal.throwIfAborted()
    if (target === undefined || target === 'cancel') return false
    review.check()
    await review.checkPolicy()
    signal.throwIfAborted()
    review.check()
    if (target === 'run') return summary
    page = target
  }
}

// Replay the same compact, non-content events as the live progress strip.
const traceRows = (flow: WorkflowTrace) =>
  flow.stages.map(
    ({ id, state, steps, delegates, delegateModels, audit, effort, tokens, context, sessionId, agents }) => ({
      effort,
      tokens,
      context,
      sessionId,
      agents,
      id,
      state,
      steps,
      delegates,
      delegateModels,
      audit
    })
  )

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
  #confirm: (review: GraphReview) => Promise<boolean>
  #dialogs: ToolDialogs
  #proc?: ChildProcess
  #detach: () => void
  #life = new AbortController()
  #active = new Map<string, Running>()
  #owner: string | EmployeeRoute
  #employeeVersion?: number
  // Keep only the current ID per executed session, and a bounded number
  // of unsaved snapshots. Eviction must never reveal an older disk record.
  #latest = new Map<string, string>()
  #unsaved = new Map<string, Turn>()
  #flights = new Map<string, Flight>()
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
    confirm: (review: GraphReview) => Promise<boolean>,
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
    lifetime.addEventListener(
      'abort',
      () => {
        this.#latest.clear()
        this.#unsaved.clear()
      },
      { once: true }
    )
    this.#workspace = bench
    this.#host = host
    this.#send = send
    this.#archive = archive
    this.#confirm = confirm
    this.#dialogs = dialogs
    const detachLanguage = onLanguageChange(() => {
      this.#send('ag:language', languageState())
      this.#post({ type: 'ag:language', language: language() })
      this.resume()
    })
    this.#life.signal.addEventListener('abort', detachLanguage, { once: true })
    this.#detach = host.attachChannel({
      reviewGraph: 'employeeRoute' in connection
        ? undefined
        : (id, group, model) => {
            const stage = this.#flights.get(id)?.stage
            if (!stage) throw new Problem('graphRoute')
            stage.review(group, model)
          },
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
        : bench.activity(() =>
            this.#picture ? 'picture' : this.#active.size || host.busy ? 'busy' : undefined
          )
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
    return this.#active.size > 0 || !!this.#picture
  }
  dispose = () => {
    this.#unwatch()
    this.#life.abort()
    this.#detach()
    for (const active of this.#active.values()) active.stop.abort()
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
  #trace(session: string, turn?: Turn) {
    return 'employee' in this.#workspace
      ? this.#workspace.nativeTrace(session, turn)
      : this.#bench.nativeTrace(session, turn, this.#personal)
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
  #call(data: Message, signal: AbortSignal, stage?: Flight['stage']): Promise<Message> {
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      let unbind: (() => void) | undefined
      let reviewExpired = false
      const abort = () => {
        this.#post({ type: 'ag:cancel', id })
        finish()
      }
      const finish = (result?: Message) => {
        signal.removeEventListener('abort', abort)
        unbind?.()
        this.#flights.delete(id)
        if (signal.aborted) {
          const publish = data.type === 'ag:route' || data.type === 'ag:employee-catalog'
          reject(new Problem(publish && signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled'))
        } else if (!result || result.error) {
          const code = reviewExpired ? 'catalogChanged' : String(result?.error)
          reject(new Problem(Object.hasOwn(issues, code) ? (code as keyof typeof issues) : 'engine'))
        } else resolve(result)
      }
      if (!this.#proc?.connected || signal.aborted) return finish()
      if (stage && 'employee' in this.#workspace) {
        const catalog = this.#host.employeeCatalog
        if (!catalog || !Array.isArray(data.permittedModels)) return finish({ error: 'catalogChanged' })
        const permitted = new Set(data.permittedModels)
        unbind = catalog.bindStage(id, model => {
          if (signal.aborted || !permitted.has(model) || reviewExpired) return false
          reviewExpired = !this.#reviewStage(data.session, data.command, id, stage)
          return !reviewExpired
        })
      }
      this.#flights.set(id, { finish, stage })
      signal.addEventListener('abort', abort, { once: true })
      try {
        this.#proc.send({ ...data, id }, error => {
          if (error) finish()
        })
      } catch (error) {
        if (!unbind) throw error
        finish()
      }
    })
  }
  // This closure is checked again after the asynchronous device challenge.
  // A later command in the same session cannot inherit a retired flight.
  #reviewStage(session: unknown, command: unknown, id: unknown, stage: Flight['stage']) {
    if (!stage || !this.#connected() || this.#flights.get(String(id))?.stage !== stage) return false
    const owner = this.#active.get(String(session))
    if (!owner?.reviewed || owner !== stage.owner || owner.command !== command || owner.stop.signal.aborted)
      return false
    try {
      owner.reviewed()
      return true
    } catch {
      return false
    }
  }
  #receive(data: Message) {
    if ('employee' in this.#workspace && !this.#connected()) return false
    const id = String(data.id)
    if (data.type === 'ag:result') this.#flights.get(id)?.finish(data)
    else if (data.type === 'ag:progress' && typeof data.n === 'number')
      this.#flights
        .get(id)
        ?.stage?.progress(data.n, Number(data.delegates), data.models, data.audit, data.stageId, data.actors)
    else if (data.type === 'ag:review-usage') {
      const { session, tokens } = data
      if (
        !this.#life.signal.aborted &&
        !this.#config.connection.signal.aborted &&
        sessionRef(session) &&
        (tokens === null || (typeof tokens === 'number' && Number.isSafeInteger(tokens) && tokens > 0))
      )
        this.#send('ag:review-usage', { session, tokens })
    } else if (data.type === 'ag:stage-review' && 'employee' in this.#workspace) {
      // A long-running node can request another model step after tools or a
      // native approval. The original signed deadline still applies to it.
      const stage = this.#flights.get(String(data.stage))?.stage
      const valid = this.#reviewStage(data.session, data.command, data.stage, stage)
      this.#post({ type: 'ag:done', id, valid })
    } else if (data.type === 'ag:context') {
      void this.#prepareContext(data).then(
        result => this.#post({ type: 'ag:book', id, ...result }),
        () => this.#post({ type: 'ag:book', id, error: 'catalogChanged' })
      )
    } else if (data.type === 'ag:generate') {
      if ('employee' in this.#workspace && !this.#host.employeeCatalog?.image(data.model)) {
        this.#post({ type: 'ag:done', id, submitted: false, error: issues.catalogChanged })
        return true
      }
      if (this.#picture) {
        this.#post({ type: 'ag:done', id, error: issues.busy })
        return true
      }
      const stop = new AbortController()
      const graph = this.#active.get(String(data.graphSession))
      const owner = graph && graph.command === data.graphCommand ? graph : undefined
      const stage = this.#flights.get(String(data.graphStage))?.stage
      if (
        ((data.requester === 'graph' || data.requester === 'graph-child') && !owner) ||
        ((data.graphSession !== undefined ||
          data.graphCommand !== undefined ||
          data.graphStage !== undefined) &&
          (!owner || stage?.owner !== owner))
      ) {
        this.#post({ type: 'ag:done', id, error: issues.cancelled, submitted: false })
        return true
      }
      this.#picture = { id, stop }
      let submitted = false,
        mayHaveBeenBilled = false,
        withdrawn = false
      const prepare = owner?.prepare?.() ?? this.#verify(Number(data.group))
      void prepare.then(() => {
        stop.signal.throwIfAborted()
        owner?.reviewed?.()
        return generatePicture(
        this.#config,
        this.#dialogs.images,
        data,
        AbortSignal.any([stop.signal, this.#life.signal, ...(owner ? [owner.stop.signal] : [])]),
        {
          graphReview: owner && 'employee' in this.#workspace
            ? () => this.#reviewStage(data.graphSession, data.graphCommand, data.graphStage, stage)
            : undefined,
          valid: async (signal, delivery) => {
            const checkOwner = () => {
              if ('employee' in this.#workspace) return
              if (!this.#connected()) throw new Problem('expired')
              if (
                owner &&
                (this.#active.get(String(data.graphSession)) !== owner ||
                  this.#flights.get(String(data.graphStage))?.stage !== stage)
              )
                throw new Problem('changed')
              if (!submitted) stage?.review(Number(data.group))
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
            if (!delivery) owner?.reviewed?.()
            return valid === 'permission' || valid === true ? valid : false
          },
          submitted: () => {
            // Last synchronous action before the image POST. Later delivery
            // reviews keep their own custody checks for work already sent.
            if (!submitted && stage) {
              // EmployeeRoute already checked the signed quote and bound
              // stage at its own dispatch point before this notification.
              if (!('employee' in this.#workspace)) {
                if (this.#flights.get(String(data.graphStage))?.stage !== stage) throw new Problem('changed')
                stage.review(Number(data.group))
              }
              stage.submitted()
            }
            submitted = true
          },
          review: pending => owner?.clock?.wait('image-' + id, pending),
          failed: uncertain => {
            mayHaveBeenBilled = uncertain
          },
          withdrawn: () => {
            withdrawn = true
          }
        }
        )
      }).then(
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
    } else if (data.type === 'ag:execute') {
      void this.#run(id, String(data.session), data).then(
        answer =>
          this.#post(
            this.#connected()
              ? { type: 'ag:done', id, answer }
              : { type: 'ag:done', id, error: issues.expired }
          ),
        e => this.#post({
          type: 'ag:done',
          id,
          // The command transcript outlives both this quote and a later sync.
          error: e instanceof QuoteConflict
            ? tr('执行图已停止。无法确认费率，下一次请求未发出。')
            : issues[issue(e)]
        })
      )
    } else if (data.type === 'ag:waiting') {
      const active = this.#active.get(String(data.session))
      if (active?.command === id && typeof data.key === 'string' && typeof data.pending === 'boolean')
        active.clock?.wait(data.key, data.pending)
    } else if (data.type === 'ag:interrupt') {
      if (this.#picture?.id === id) this.#picture.stop.abort()
      const active = this.#active.get(String(data.session))
      if (active?.command === id) active.stop.abort()
    } else return false
    return true
  }
  #progress(session: string, active: Running, done = false, error?: string) {
    const rows = traceRows(active.flow)
    return { session, command: active.command, rows, done, error }
  }
  async #run(command: string, session: string, data: Message) {
    this.#current()
    if (this.#active.has(session)) throw new Problem('busy')
    if (typeof data.text !== 'string' || !data.text.trim() || data.text.length > 64000)
      throw new Problem('invalid')
    const stop = new AbortController()
    const { connection, runtime } = this.#config
    const host = this.#proc
    const employee = 'employeeRoute' in connection
    const sameGrant = employee ? undefined : connection.catalogGuard(undefined, false)
    const signal = AbortSignal.any([this.#life.signal, connection.signal, stop.signal])
    const active: Running = { command, input: data.text.trim(), stop, flow: { profile: 'graph', stages: [] } }
    this.#active.set(session, active)
    const checkRun = () => {
      signal.throwIfAborted()
      if (
        !host?.connected ||
        this.#proc !== host ||
        this.#active.get(session) !== active ||
        this.#config.connection !== connection ||
        !this.#connected()
      )
        throw new Problem('expired')
      // The employee route owns its binding. Personal token rotation can
      // replace the Session without changing the grant.
      if (employee) connection.check()
      else if (!sameGrant?.()) throw new Problem('catalogChanged')
    }
    let stopped = false,
      policyTimedOut = false,
      failed: string | undefined,
      timer: NodeJS.Timeout | undefined,
      answer = ''
    const started = Date.now()
    const report = () => {
      timer = undefined
      if (this.#connected()) this.#send('ag:run', this.#progress(session, active))
    }
    try {
      let graph: CommandGraph | undefined,
        matched = ''
      if (data.automatic === true) {
        const origin = String(data.provider ?? '')
        if (!/^ag-[1-9]\d*$/.test(origin)) throw new Problem('noGroup')
        const group = Number(origin.slice(3))
        const profile = this.#current()
        if (!profile.groups.some(g => g.groupId === group && g.linked)) throw new Problem('noGroup')
        if (!employee && connection.paused(group)) throw new Problem('keyPaused')
        // An explicit mapping resolves from the saved template alone. Let
        // whole-plan admission check its wallets before any catalogue read.
        const mapped = !('employee' in profile) && profile.routes[selectProfile('auto', data.text)]
        if (!mapped && !profile.catalogs[group]) {
          await this.#connect(group)
          checkRun()
          if (!employee && connection.paused(group)) throw new Problem('keyPaused')
        }
        const resolved = automaticPlan(
          data.text,
          profile.routes,
          this.#workspace.state.templates ?? [],
          group,
          String(data.model),
          this.#current().catalogs[group] ?? [],
          data.images === true
        )
        graph = resolved.graph
        matched = tr('自动匹配 · ') + resolved.label + ' · ' + resolved.source
      } else graph = (await this.#workspace.nativeSettings(session)).graph
      checkRun()
      if (!graph) throw new Problem('graph')
      const wallets: Wallet[] = employee
        ? connection.wallets()
        : connection.wallets?.() ?? allowedWallets(connection.session)
      const flow = (active.flow = commandPlan(graph, wallets))
      const requested = checkedDelegates(graph.delegateRoutes, wallets)
      if (requested.length && (employee || flow.stages.every(s => s.inputOnly)))
        throw new Problem('graphRoute')
      const scope = graphScope(graph, data.preset, data.presets)
      const allowed = delegatedModels(graph, flow)
      flow.access = scope.access
      flow.groupDelegation = graph.groupDelegation === true
      const capacity = Number(data.capacity)
      if ((flow.stages.length > 1 || scope.changed || flow.outputs || requested.length) &&
          (data.depth === 0 || capacity < 1))
        throw new Problem('graphDepth')
      // Check the complete plan before even loading a missing catalogue.
      // A later group may already be paused or missing its linked key.
      const assigned = [...new Set([...flow.stages.map(row => row.wallet!), ...requested.map(r => r.wallet)])]
      const linked = () => {
        const profile = this.#current()
        for (const id of assigned) {
          const group = profile.groups.find(g => g.groupId === id)
          if (!group?.linked) throw new Problem('noGroup')
          if (employee ? id !== connection.groupId : !wallets.some(w => w.groupId === id && w.keyId))
            throw new Problem('noGroup')
        }
        return profile
      }
      const scopes = employee ? [] : assigned.map(id => connection.catalogGuard(id, false))
      const checkGroups = () => {
        checkRun()
        if (scopes.some(valid => !valid())) throw new Problem('catalogChanged')
        if (!employee && assigned.some(id => connection.paused(id))) throw new Problem('keyPaused')
      }
      checkGroups()
      let profile = linked()
      for (const id of assigned) {
        if (profile.groups.some(g => g.groupId === id && g.needsVerification)) {
          await this.#verify(id)
          checkGroups()
          profile = linked()
        }
        const missing = requested.some(r => r.wallet === id && !profile.catalogs[id]?.some(m => m.id === r.model)) ||
          flow.stages.some(
          row => row.wallet === id && !profile.catalogs[id]?.some(m => m.id === row.model)
        )
        if (!missing) continue
        await this.#connect(id)
        checkGroups()
        profile = linked()
      }
      const { catalogs, groups } = profile
      const delegates = requested.map(({ wallet, model }) => {
        const group = groups.find(g => g.groupId === wallet && g.linked)
        const choice = modelOptions(catalogs[wallet], 'graph').options.find(m => m.id === model)
        if (!group || !choice?.route?.tools || group.stale || group.needsVerification) throw new Problem('graphRoute')
        if (data.images === true && !modelOptions([choice], 'vision').options.length) throw new Problem('image')
        return { wallet, model, group: group.group }
      })
      const routes = delegates.map(({ wallet, model }) => ({ provider: 'ag-' + wallet, model }))
      for (const row of flow.stages) {
        const wallet = groups.find(g => g.groupId === row.wallet && g.linked)
        if (!wallet?.revision || wallet.stale || wallet.needsVerification) throw new Problem('model')
        const selected = modelOptions(catalogs[wallet.groupId], 'graph').options.find(m => m.id === row.model)
        if (!selected?.route?.tools) throw new Problem('model')
        if (data.images === true && !selected.images) throw new Problem('image')
        row.walletName = wallet.group
      }
      const ceiling = budget(flow, false, true)
      let approval = employee ? connection.reviewGuard() : undefined
      const guards = employee ? [] : assigned.map(id => connection.catalogGuard(id, true, 'run'))
      // Used synchronously at the dispatch boundary. Do not load a profile
      // or renew a catalogue from this callback.
      const reviewed = () => {
        checkGroups()
        if (employee && (!approval?.() || !this.#host.employeeCatalog?.admitted()))
          throw new Problem('catalogChanged')
        if (guards.some(valid => !valid())) throw new Problem('catalogChanged')
      }
      if (employee) active.reviewed = reviewed
      if (
        employee ||
        scope.changed ||
        routes.length ||
        graph.groupDelegation ||
        matched ||
        ceiling.total > reviewThreshold ||
        ceiling.rows.length > 1
      ) {
        const plan = graph
        const quotes = employee ? [] : assigned.map(id => connection.catalogGuard(id, true, 'review'))
        const disclosure = employee
          ? language() === 'en'
            ? '\n\nEach step receives the task and attachments. Requests use your shared employee quota.'
            : '\n\n任务和附件会提供给每个节点。调用将使用你的员工共享额度。'
          : tr('\n\n任务和附件会提供给每个节点。调用按账户实际用量结算。')
        const { detail, pages } = graphRates(flow, ceiling, catalogs, employee ? disclosure : '', delegates)
        const delegation = !routes.length ? '' : language() === 'en'
          ? '\nSubagents may send task content to the listed routes in any step with tools. Group limits overlap and share each step’s budget.'
          : '\n允许子智能体在可使用工具的步骤中向列出的分组和模型发送任务内容。分组上限可重叠，共享每步请求额度。'
        const excerpt = Array.from(data.text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim())
          .slice(0, 96)
          .join('')
        const summary =
          tr('任务 · ') +
          excerpt +
          (data.text.length > excerpt.length ? '…' : '') +
          '\n\n' +
          (matched ? matched + '\n' : '') +
          scope.summary +
          delegation +
          '\n\n' +
          plan.nodes.length +
          tr(' 个步骤，全图最多发起 ') +
          ceiling.total +
          tr(' 次模型请求。\n') +
          detail +
          disclosure
        const check = () => {
          reviewed()
          if (quotes.some(valid => !valid())) throw new Problem('catalogChanged')
          // The employee assignment and original signed rows are bound by
          // reviewed(). An additive Host update may still await its ACK.
          if (!employee) linked()
        }
        // Navigation reads the existing local Host policy only. Keep the
        // original parent permission and do not adopt a replacement preset.
        const checkPolicy = async () => {
          const timeout = AbortSignal.timeout(8000)
          const waiting = AbortSignal.any([signal, timeout])
          const reply = await this.#call({
            type: 'ag:policy', session, ...(routes.length && { permittedRoutes: routes })
          }, waiting).catch(error => {
            // AbortSignal.any keeps the first cause even when Stop and the
            // deadline both fire before this continuation can run.
            if (timeout.aborted && waiting.reason === timeout.reason) {
              policyTimedOut = true
              throw new Problem('timeout')
            }
            throw error
          })
          const policy = object(reply.policy)
          if (routes.length && policy.routesAllowed !== true) throw new Problem('graphRoute')
          if (
            typeof policy.preset !== 'string' ||
            policy.preset !== data.preset ||
            graphScope(plan, policy.preset, policy.presets).preset !== scope.preset
          )
            throw new Problem('graphAccess')
          if (policy.depth === 0 || !(Number(policy.capacity) >= 1)) throw new Problem('graphDepth')
        }
        if (!(await this.#confirm({ summary, pages, signal, check, checkPolicy })))
          throw new Problem('cancelled')
        check()
        if (employee) {
          await connection.refreshCatalog()
          check()
          // No reapproval after a gap: the original guard and signed Host
          // acknowledgement must still be live at this synchronous handoff.
          approval = connection.reviewGuard('run')
        }
      }
      signal.throwIfAborted()
      reviewed()
      active.prepare = async () => {
        checkGroups()
        for (const group of assigned) {
          await this.#verify(group)
          checkGroups()
        }
        reviewed()
      }
      const model = catalogs[flow.stages[0].wallet!]?.find(m => m.id === flow.stages[0].model)
      if (!model) throw new Problem('model')
      report()
      const blocks = [{ type: 'text' as const, text: data.text.trim() }]
      const options: GraphOptions = {
        connection,
        runtime,
        model,
        signal,
        blocks,
        delta: () => {},
        phase: () => {
          timer ??= setTimeout(report, 65)
        }
      }
      const result = await runGraph(
        options,
        flow,
        blocks,
        async () => {},
        async stage => {
          reviewed()
          const models = allowed(stage.wallet, stage.model.id)
          const permittedRoutes = stage.stage!.inputOnly ? [] : routes
          // Stop can detach this flight before the image result returns.
          // Count each POST at submission and merge later model snapshots.
          let modelRequests = 0,
            imageRequests = 0
          const reportRequests = () => stage.phase('thinking', modelRequests + imageRequests)
          const step = await this.#call(
            {
              type: 'ag:stage',
              command,
              session,
              provider: 'ag-' + stage.wallet,
              model: stage.model.id,
              effort: stage.stage!.row?.effort,
              label: stage.stageLabel,
              brief: stage.stage!.brief,
              limit: stage.stage!.limit,
              blocks: stage.blocks,
              final: stage.stage!.final,
              permittedModels: models,
              ...(permittedRoutes.length && { permittedRoutes }),
              parentPreset: data.preset,
              preset: scope.preset,
              inputOnly: stage.stage!.inputOnly === true
            },
            stage.signal,
            {
              owner: active,
              review: (group, model) => {
                if (stage.signal.aborted) throw new Problem('cancelled')
                const own = stage.wallet === group && (model === undefined || models.includes(model))
                if (!own && !(model !== undefined &&
                    permittedRoutes.some(r => r.provider === 'ag-' + group && r.model === model)))
                  throw new Problem('graphRoute')
                reviewed()
              },
              submitted: () => {
                imageRequests++
                reportRequests()
              },
              progress: (n, delegates, used, audit, stageId, actors) => {
                recordActivity(stage.stage!.row!, 'ag-' + stage.wallet, models, stageId, actors, permittedRoutes)
                stage.stage!.delegated?.(
                  delegates,
                  Array.isArray(used) ? used.filter(m => models.includes(m)) : undefined,
                  stepAudit(audit)
                )
                modelRequests = n
                reportRequests()
              }
            }
          )
          if (typeof step.answer !== 'string' || !step.answer.trim()) throw new Problem('partial')
          return { answer: step.answer, drafts: [] }
        },
        {
          images: data.images === true,
          tunedCatalogs: catalogs,
          reviewed,
          prepare: active.prepare,
          // prepare has already checked the assigned groups. A pending
          // discovery must not delay a stage or withdraw its live quote.
          verifiedRows: !employee && connection.membership
            ? group => {
                reviewed()
                return this.#current().catalogs[group] ?? []
              }
            : undefined,
          parallel: capacity === 1 ? 1 : 2,
          // Both separate outputs and a final fork use one local replay.
          // An ambiguous acknowledgement must never trigger a resend.
          replay:
            flow.outputs || scope.changed
              ? async (answer, signal) => {
                  checkRun()
                  const reply = await this.#call({ type: 'ag:combine', session, command, answer }, signal)
                  if (reply.answer !== answer.trim()) throw new Problem('partial')
                }
              : undefined,
          clock: clock => {
            active.clock = clock
          }
        }
      )
      answer = result.answer
      return answer
    } catch (error) {
      const code = policyTimedOut ? 'timeout' : signal.aborted ? 'cancelled' : issue(error)
      stopped = code === 'cancelled'
      // The transcript owns the historical reason. Only the affected
      // group's live Sync control should offer to check the current rate.
      failed = code === 'protocol' && error instanceof QuoteConflict ? 'failed' : issues[code]
      if (signal.aborted) throw new Problem(code)
      throw error
    } finally {
      clearTimeout(timer)
      if (failed) interruptWorkflow(active.flow, stopped)
      const phase = failed ? (stopped ? 'stopped' : 'failed') : 'done'
      let storageError: string | undefined
      if (this.#connected() && active.flow.stages.some(row => row.steps > 0)) {
        const turn: Turn = {
          id: command,
          input: '',
          model: active.flow.stages.at(-1)!.model,
          phase,
          answer,
          at: started,
          files: [],
          drafts: [],
          steps: active.flow.stages.reduce((n, row) => n + row.steps, 0),
          workflow: active.flow
        }
        // One immutable most recent run, independent from edited layouts.
        // No transcript is exported to the user's workspace.
        this.#latest.set(session, command)
        this.#unsaved.delete(session)
        try {
          await this.#trace(session, turn)
        } catch (error) {
          if (this.#connected() && issue(error, 'storage') === 'storage') {
            storageError = issues.storage
            if (this.#unsaved.size >= 4) this.#unsaved.delete(this.#unsaved.keys().next().value!)
            this.#unsaved.set(session, turn)
          }
        }
      }
      this.#active.delete(session)
      if (this.#connected())
        this.#send('ag:run', {
          ...this.#progress(session, active, true, failed ?? storageError),
          phase,
          storageError
        })
    }
  }
  async #prepareContext(data: Message): Promise<Message> {
    const sid = data.session
    const group = typeof data.provider === 'string' && /^ag-[1-9]\d*$/.test(data.provider)
      ? Number(data.provider.slice(3)) : undefined
    const verifyOnly = data.verifyOnly === true
    // Both native stores accept the same 180-character session id. The
    // narrower activity receipt format is not a model admission rule.
    if (typeof sid !== 'string' || !/^[a-zA-Z0-9_.:-]{1,180}$/.test(sid) ||
      !this.#connected() || (verifyOnly && !Number.isSafeInteger(group)))
      return { error: 'access' }
    const active = this.#active.get(sid)
    let context
    if (!verifyOnly) {
      try {
        const settings = await this.#workspace.nativeSettings(sid)
        context = contextFor(this.#workspace.state.personalMemory, settings.memory)
      } catch (error) {
        return { error: !this.#connected() || ['expired', 'access', 'noGroup', 'keyPaused'].includes(issue(error))
          ? 'access' : 'memory' }
      }
    }
    try {
      if (!this.#connected() || active !== this.#active.get(sid)) throw new Problem('catalogChanged')
      if (active?.prepare) await active.prepare()
      else if (group !== undefined) await this.#verify(group)
      if (!this.#connected() || active !== this.#active.get(sid)) throw new Problem('catalogChanged')
      // An acknowledgement is not a new permit. Native submission still
      // checks the original route, model, quote, device and attempt budget.
      if (verifyOnly) {
        const { connection } = this.#config
        if ('employeeRoute' in connection) {
          if (group !== connection.groupId || !this.#host.employeeCatalog?.admitted())
            throw new Problem('catalogChanged')
        } else if (group === undefined || connection.paused(group)) throw new Problem('keyPaused')
        else if (!connection.catalogGuard(group)()) throw new Problem('catalogChanged')
        return { verified: true }
      }
      return { context }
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
    const loading: Promise<void> = Promise.resolve().then(async () => {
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
    }).finally(() => {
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
    const granted = new Set(this.#current().groups.filter(g => g.linked).map(g => g.groupId))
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
    // Stop remains available even while the Host is removing a stale route.
    if (operation === 'stop') {
      if (!('employeeRoute' in connection)) this.#current()
      const active = this.#active.get(id)
      if (active && (arg.command === undefined || active.command === arg.command)) active.stop.abort()
      return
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
      case 'setRoutes':
        return this.#bench.setRoutes(arg.routes)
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
        if (!wallet?.linked || wallet.paused || wallet.stale || modelPolicy(model).hidden ||
          !wallet.revision || wallet.needsVerification ||
          !modelOptions(rows, 'tools').options.some(m => m.id === model && m.route?.tools))
          throw new Problem('model')
        await this.#call(
          { type: 'ag:default', provider: 'ag-' + group, model },
          AbortSignal.any([this.#life.signal, AbortSignal.timeout(15000)])
        )
        if (!valid()) throw new Problem('catalogChanged')
        return await this.#bench.productGroup(group, model)
      }
      case 'trace': {
        // A disk read may race an entire run, its failed save, or logout.
        // Prefer the active run and never present a different command as latest.
        const stored =
          this.#active.has(id) || this.#unsaved.has(id)
            ? undefined
            : await this.#trace(id)
        if (!this.#connected()) throw new Problem('expired')
        const active = this.#active.get(id)
        if (active)
          return {
            summary: this.#progress(id, active),
            ...(arg.full === true ? { flow: active.flow, input: active.input } : {})
          }
        const unsaved = this.#unsaved.get(id)
        const turn = unsaved ?? stored
        if (this.#latest.has(id) && this.#latest.get(id) !== turn?.id) throw new Problem('storage')
        if (!turn?.workflow) return
        const summary = {
          session: id,
          done: true,
          command: turn.id,
          phase: turn.phase,
          storageError: unsaved ? issues.storage : undefined,
          error: turn.phase === 'done' ? undefined : turn.phase,
          rows: traceRows(turn.workflow)
        }
        const result = arg.full === true ? { summary, flow: turn.workflow, answer: turn.answer } : { summary }
        return unsaved ? structuredClone(result) : result
      }
      case 'session': {
        const prefs = await this.#workspace.nativeSettings(id)
        const active = this.#active.get(id)
        const policy =
          arg.policy === true
            ? await this.#call(
                { type: 'ag:policy', session: id },
                AbortSignal.any([this.#life.signal, AbortSignal.timeout(8000)])
              )
            : undefined
        return {
          ...prefs,
          policy: policy?.policy,
          personal: this.#workspace.state.personalMemory,
          templates: this.#workspace.state.templates ?? [],
          running: active ? this.#progress(id, active) : undefined
        }
      }
      case 'memory': {
        const book = arg.book as MemoryBook
        if (arg.account === true) await this.#action({ type: 'memory', scope: 'account', book })
        else await this.#bench.nativeSettings(id, { memory: book })
        this.#post({ type: 'ag:changed' })
        return
      }
      case 'save': {
        if (this.#active.has(id)) throw new Problem('busy')
        await this.#workspace.nativeSettings(id, { graph: arg.graph as CommandGraph | undefined })
        return
      }
      case 'template':
        await this.#action({
          type: 'storeTemplate',
          name: String(arg.name),
          graph: arg.graph as CommandGraph
        })
        return this.#bench.state.templates
      case 'removeTemplate':
        await this.#action({ type: 'removeTemplate', id })
        return this.#bench.state.templates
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
