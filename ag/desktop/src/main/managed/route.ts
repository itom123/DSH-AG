import { Problem } from '../../shared.ts'
import { imagePriceText } from '../catalog.ts'
import { acceptsImage, activeRoute } from '../route-contract.ts'
import { imageRequestBody, type ImageRequest, type SessionBinding } from './index.ts'
import { adoptedCatalogue, catalogueTerms, type EmployeeCatalogue } from './catalogue.ts'
import type { ModelMemory, Remember } from '../model-memory.ts'
import { createManagedStream, managedRetryPolicy, refuse, type Scope } from './stream/index.ts'
import { sameBinding } from './stream/models.ts'
import { current } from './stream/gateway.ts'
import { managedChatHandler } from './stream/http.ts'

export type ImageQuote = Readonly<{ model: string; size: string; priceText?: string }>
type Source = {
  history?: string
  read(): EmployeeCatalogue | undefined
  refresh(): Promise<void>
  sync?(): Promise<void>
  retained?(): EmployeeCatalogue | undefined
  memory?(): ModelMemory | undefined
  remember?(arg: Remember, current: () => boolean): Promise<void>
  fresh(snapshot: EmployeeCatalogue): boolean
}

// The Host keeps one local listener per workspace. Its accepted responses live
// for the session, while each new admission sees the latest complete snapshot.
export class EmployeeRoute {
  readonly employeeRoute = true
  readonly policy = managedRetryPolicy
  readonly signal: AbortSignal
  readonly groupId: number
  readonly #scope: Scope
  readonly #binding: SessionBinding
  readonly #source: Source
  readonly #watchers = new Set<(version: number) => void>()
  readonly #quotes = new WeakMap<ImageQuote, { version: number; catalog: EmployeeCatalogue; terms: string }>()
  #version = 1
  #selectionSince = 1
  #authority = 1
  #verification = 0
  #verifying?: Promise<void>
  #pending = 0

  constructor(scope: Scope, binding: SessionBinding, source: Source) {
    this.#scope = scope
    this.signal = scope.signal
    this.#binding = binding
    this.groupId = binding.groupId
    this.#source = source
    this.check()
    this.signal.addEventListener('abort', () => this.#watchers.clear(), { once: true })
  }
  /** Session and workspace authority for delivery. New work also needs a live catalogue. */
  check(op: 'chat' | 'images' = 'chat'): void {
    if (!current(this.#scope, this.#binding, op)) throw new Problem('expired')
  }
  #read() {
    if (!current(this.#scope, this.#binding, 'chat')) return
    const value = this.#source.read()
    return value && sameBinding(value.choices.binding, this.#binding) ? value : undefined
  }
  get group() {
    return this.#read()?.presentation.groupName ?? 'AG_>'
  }
  get rows() {
    return structuredClone(this.#read()?.models ?? [])
  }
  get presentation() {
    return structuredClone(this.#read()?.presentation ?? null)
  }
  get catalogVersion() {
    return this.#version
  }
  history(binding: SessionBinding) {
    this.check()
    if (!sameBinding(binding, this.#binding)) throw new Problem('expired')
    return this.#source.history
  }
  /** Pending consent keeps its original deadline. A confirmed run may
   * verify unchanged terms on demand, never across a failed verification. */
  reviewGuard(scope: 'review' | 'run' = 'review'): () => boolean {
    const snapshot = this.#read()
    if (!snapshot) return () => false
    const original = { ...snapshot }
    const terms = catalogueTerms(snapshot)
    const authority = this.#authority
    const verification = this.#verification
    let valid = true
    return () => {
      if (!valid) return false
      const live = this.#read()
      valid = !!live && authority === this.#authority && verification === this.#verification &&
        catalogueTerms(adoptedCatalogue(live, { models: original.models, images: original.choices.images })) === terms &&
        this.#source.fresh(scope === 'run' && original.revision ? live : original)
      return valid
    }
  }
  /** One snapshot for the visible profile. Never use this projection for Host providers. */
  profile() {
    this.check()
    const catalog = this.#read()
    const retained = this.#source.retained?.()
    const presentation = catalog ? structuredClone(catalog.presentation) : null
    const labels = new Map(presentation?.models.map(m => [m.id, m.priceText] as const))
    const models = structuredClone(catalog?.models ?? retained?.models ?? []).map(m => {
      const priceText = labels.get(m.id)
      return priceText ? { ...m, priceText } : m
    })
    return {
      catalogSequence: this.#version,
      modelMemory: { [this.groupId]: this.#source.memory?.() },
      groups: [{
        groupId: this.groupId,
        group: presentation?.groupName ?? retained?.presentation.groupName ?? 'AG_>',
        linked: true,
        revision: (catalog ?? retained)?.revision,
        routeRevision: String(this.#authority),
        validUntil: (catalog ?? retained)?.validUntil ?? 0,
        needsVerification: !catalog && !!retained,
        stale: !catalog && !retained,
        paused: false,
        generation: current(this.#scope, this.#binding, 'images') ? [...((catalog ?? retained)?.choices.images ?? [])] : []
      }],
      catalogs: { [this.groupId]: models },
      presentation
    }
  }
  get delivering() {
    return this.#pending > 0
  }
  watchCatalog(fn: (version: number) => void) {
    this.check()
    this.#watchers.add(fn)
    return () => { this.#watchers.delete(fn) }
  }
  catalogChanged(renewal = false, addition = false) {
    if (this.signal.aborted) return
    // Renewing identical terms extends the displayed deadline. A review
    // remains bound to its own original deadline and cannot be extended.
    const version = renewal ? this.#version : ++this.#version
    if (!renewal && !addition) {
      this.#authority++
      this.#selectionSince = version
    }
    for (const notify of this.#watchers) {
      try {
        notify(version)
      } catch {
        // A detached observer cannot undo a withdrawal or block another window.
      }
    }
  }
  async refreshCatalog() {
    if (arguments.length !== 0) throw new Problem('invalid')
    this.check()
    await this.#source.refresh()
    if (!this.#read()) throw new Problem('model')
  }
  get needsVerification() {
    return !this.#read() && !!this.#source.retained?.()
  }
  get routeRevision() {
    return String(this.#authority)
  }
  verifyCatalog(): Promise<void> {
    if (this.#verifying) return this.#verifying
    const authority = this.#authority
    const pending = (async () => {
      try {
        await this.refreshCatalog()
      } catch (error) {
        // Retire the old run once for this shared verification. A later
        // manual Sync cannot revive it, or retire a replacement authority.
        if (authority === this.#authority) this.#verification++
        throw error
      }
      if (authority !== this.#authority) throw new Problem('catalogChanged')
    })().finally(() => {
      if (this.#verifying === pending) this.#verifying = undefined
    })
    this.#verifying = pending
    return pending
  }
  async syncCatalog() {
    this.check()
    if (!this.#source.sync) return this.refreshCatalog()
    await this.#source.sync()
    this.check()
  }
  async rememberModel(arg: Remember) {
    const current = () => typeof arg.sequence === 'number' && Number.isSafeInteger(arg.sequence) &&
      arg.sequence >= this.#selectionSince && arg.sequence <= this.#version && this.groupId === arg.group &&
      !this.signal.aborted && !!(this.#read() ?? this.#source.retained?.())
    this.check()
    if (!current() || !this.#source.remember) throw new Problem('catalogChanged')
    await this.#source.remember(arg, current)
    if (!current()) throw new Problem('catalogChanged')
  }
  wallets() {
    this.check()
    return [{ groupId: this.groupId, group: this.group }]
  }
  #modelCatalog(signal: AbortSignal, group?: number) {
    this.check()
    if (signal.aborted || group !== this.groupId) throw new Problem('model')
    return this.#read()
  }
  // Graph approval already refreshed the catalogue. If it expired since
  // the last review check, stop without renewing or reading the profile.
  reviewedModels(signal: AbortSignal, group?: number) {
    const catalog = this.#modelCatalog(signal, group)
    if (!catalog) throw new Problem('catalogChanged')
    return structuredClone(catalog.models)
  }
  async models(signal: AbortSignal, group?: number) {
    if (!this.#modelCatalog(signal, group)) await this.refreshCatalog()
    if (signal.aborted || !this.#read()) throw new Problem('cancelled')
    return this.rows
  }
  handler(
    port: number,
    proof: string,
    signal: AbortSignal,
    claim: (fields: string[] | undefined, model: string) => (() => boolean) | undefined,
    purpose: 'tools' | 'chat' = 'tools'
  ) {
    // Main chooses the context when constructing this listener. No request,
    // renderer field, model capability or saved preference can opt into chat.
    if (purpose !== 'tools' && purpose !== 'chat') throw new Problem('invalid')
    this.check()
    const scope = { ...this.#scope, signal: AbortSignal.any([signal, this.signal]) }
    return managedChatHandler(scope, async fields => {
      const authorityBefore = this.#authority
      const verificationBefore = this.#verification
      if (!this.#read()) {
        const retained = this.#source.retained?.()
        if (!retained?.models.length || !sameBinding(retained.choices.binding, this.#binding)) return
        const terms = catalogueTerms(retained)
        await this.verifyCatalog()
        const renewed = this.#read()
        // Compare complete adopted terms as well as the owner's authority
        // notification. A retained snapshot grants no dispatch by itself.
        if (!renewed || catalogueTerms(renewed) !== terms) return
      }
      if (authorityBefore !== this.#authority || verificationBefore !== this.#verification || scope.signal.aborted) return
      const catalog = this.#read()
      if (!catalog) return
      const authority = this.#authority
      const canDispatch = () => authority === this.#authority &&
        verificationBefore === this.#verification && !!this.#read()
      const stream = createManagedStream({ ...scope, canDispatch }, catalog.choices, model => {
        const row = catalog.models.find(m => m.id === model)
        const route = catalog.choices.routes?.get(model)
        // prepare() has already validated the exact bytes against this route,
        // including tools, control fields and tool-bearing history. Ordinary
        // tool-free chat needs chat authority, not an affirmative tool grant.
        if (!row?.route || route?.kind !== 'chat' || !activeRoute(route) ||
            (purpose === 'tools' && !row.route.tools)) return
        const dispatch = claim(fields, model)
        return dispatch && (() => this.#read()?.choices.routes?.get(model)?.revision === route.revision && dispatch())
      }, purpose === 'chat')
      return async (bytes, res, caller) => {
        if (!canDispatch()) {
          refuse(res, 'MANAGED_MODEL_UNAVAILABLE')
          return { ok: false, code: 'MANAGED_MODEL_UNAVAILABLE' } as const
        }
        ++this.#pending
        try {
          return await stream.chat(bytes, res, caller)
        } finally {
          --this.#pending
        }
      }
    }, port, proof)
  }
  imageAccess(group: number) {
    if (group !== this.groupId || !current(this.#scope, this.#binding, 'images')) return
    const catalog = this.#read()
    const images = catalog?.choices.images.filter(id => {
      const route = catalog.choices.routes?.get(id)
      return route && activeRoute(route)
    })
    return images?.length ? [...images] : undefined
  }
  #imageReview(model: string, size: string) {
    const catalog = this.#read()
    if (!catalog?.choices.images.includes(model) || !current(this.#scope, this.#binding, 'images') ||
        !acceptsImage(catalog.choices.routes?.get(model), size)) return
    // The returned image can be billed at a different tier. Bind the complete
    // typed disclosure by value, independently of its label and server revision.
    const price = catalog.imagePrices?.get(model)
    const priceText = imagePriceText(price, size === '1024x1024' ? '1K' : '2K')
    const terms = JSON.stringify([
      catalog.choices.binding, !!catalog.revision, catalog.choices.routes?.get(model)?.facts, model, size, price, priceText
    ])
    return { catalog, terms, priceText }
  }
  /** Keep this exact object in main across the approval dialog. Never accept a renderer quote. */
  imageQuote(model: string, size: string): ImageQuote {
    if (!['1024x1024', '1536x1024', '1024x1536'].includes(size)) throw new Problem('imageDenied')
    const review = this.#imageReview(model, size)
    if (!review) throw new Problem('imageDenied')
    const quote = Object.freeze({ model, size, priceText: review.priceText })
    this.#quotes.set(quote, { version: this.#authority, catalog: { ...review.catalog }, terms: review.terms })
    return quote
  }
  async image(
    request: ImageRequest,
    signal: AbortSignal,
    quote: ImageQuote,
    operation?: { review?: () => boolean; submitted: () => void }
  ) {
    const approved = this.#quotes.get(quote)
    this.#quotes.delete(quote)
    if (!approved) throw new Problem('imageDenied')
    const { model, size, prompt, quality } = request
    if (quote.model !== model || quote.size !== size || quality !== undefined)
      throw new Problem('imageDenied')
    // The image dialog can follow a catalogue renewal. Its own newer
    // deadline never extends the original graph approval.
    const valid = () => approved.version === this.#authority &&
      this.#imageReview(model, size)?.terms === approved.terms && (operation?.review?.() ?? true) &&
      this.#source.fresh(approved.catalog)
    if (signal.aborted) throw new Problem('cancelled')
    if (!valid()) throw new Problem('catalogChanged')
    // After explicit revalidation, use the live minute ticket for the same
    // reviewed facts. Never let a renewed ticket extend the review itself.
    const live = this.#read()
    if (!live) throw new Problem('catalogChanged')
    let submitted = false
    const canDispatch = () => {
      if (submitted || signal.aborted || !valid() ||
          this.#read()?.choices.routes?.get(model)?.revision !== live.choices.routes?.get(model)?.revision) return false
      submitted = true
      operation?.submitted()
      return true
    }
    const stream = createManagedStream({ ...this.#scope, canDispatch }, live.choices)
    ++this.#pending
    try {
      const result = await stream.image(imageRequestBody({ model, size, prompt }), signal)
      // Once sent, a price or catalogue change must not discard a paid result.
      if (signal.aborted || !current(this.#scope, this.#binding, 'images')) throw new Problem('cancelled')
      if (!submitted && !valid()) throw new Problem('catalogChanged')
      if (!result.ok) throw new Problem(result.code === 'CANCELLED' ? 'cancelled' : 'imageNotSaved')
      if (!submitted) throw new Problem('imageNotSaved')
      return result.value
    } finally {
      --this.#pending
    }
  }
}
