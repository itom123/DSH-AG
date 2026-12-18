// DSH Desktop keeps a few client preferences in its page's localStorage and
// reads them synchronously while it boots. AG serves that page from a new
// loopback port in an in-memory partition, so the page's storage is gone after
// every launch, sign-in or workspace switch, and a persistent partition would
// not help because the origin includes the port. Restore only the entries
// listed here, exactly as DSH wrote them, before DSH reads them, and keep them in
// the encrypted device store of this site and account. Every other key, cookie,
// credential, cache and browser database stays with the in-memory page. AG's
// own admission key (unconfirmed sends, ../native/admission-store.mjs) rides
// along: IDs, digests and positions only, never evicted for space.

import { admissionKey, admissionRows, admissionState } from '../native/admission-store.mjs'

export const clientStateChannel = 'ag:client-state'
export const clientLimits = { entry: 256 * 1024, total: 2 * 1024 * 1024, count: 512 }

export type ClientKind = 'draft' | 'held' | 'layout' | 'schedule' | 'admission'
export type ClientEntry = { v: string; at: number }
export type ClientRecord = { seq: number; entries: Record<string, ClientEntry> }
// The write-ahead handshake of unconfirmed sends (admission-store.mjs): what
// the account's encrypted record holds for the admission key once saved.
export type ClientSaved = 'saved' | 'withheld' | 'failed'
export type ClientLink = {
  seed: () => Record<string, string> | null
  // entries: the page's allowlisted set. over: draft keys too large to keep.
  apply: (entries: unknown, over?: unknown) => void
  flush: () => Promise<void>
  // Sessions whose current draft is not in the saved record, after every change.
  watch: (listener: (unsaved: string[]) => void) => () => void
  // Save now: 'saved' once this account's record holds exactly `admission`
  // (null: no admission key); 'withheld' for an identity that keeps none.
  save?: (admission: string | null) => Promise<ClientSaved>
}
// What the composer is told: whether this page's entries are kept for the
// account, and which Sessions' drafts would be lost when the window closes.
export type DraftStatus = { active: boolean; unsaved: string[] }

// The same grammar as sessionRef in ../activity.ts. Kept local so the preload
// bundle does not import the model catalog.
const sessionId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/
const draftPrefix = 'dsh.conversation.'
const heldPrefix = 'dsh.composer-draft-attachments-unloaded.'
// Which terminal a right-sidebar terminal page shows, keyed by the JSON pair
// [Session, page address]. A page restored with its layout but without this
// record counts as new and starts a shell by itself; with it, DSH reports
// that the terminal is gone, as after any Host restart.
const terminalPrefix = 'dsh.terminal.binding.v1.'
const fixed = new Map<string, ClientKind>([
  ['dsh.layout.widths', 'layout'],
  ['dsh.workspace.view.v5', 'layout'],
  ['dsh.sessionPanel.pinned', 'layout'],
  ['dsh.sessionPanel.sectionOrder', 'layout'],
  ['dsh.conversation.contentWidth', 'layout'],
  ['dsh.schedule.recent-time-zones.v1', 'schedule'],
  [admissionKey, 'admission']
])
const scoped: [string, ClientKind][] = [
  ['ag.held-input.', 'layout'],
  [draftPrefix, 'draft'],
  [heldPrefix, 'held'],
  ['dsh.sidebar-right.v1.', 'layout'],
  ['dsh.schedule.task-tab.v1.', 'schedule']
]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const strings = (value: unknown, count: number, length: number) =>
  Array.isArray(value) &&
  value.length <= count &&
  value.every(item => typeof item === 'string' && item.length <= length)
const width = (value: unknown) =>
  value === null || value === undefined || (typeof value === 'number' && Number.isFinite(value))

// UTF-8 length without allocating a copy of large drafts on every check.
export function utf8Length(text: string) {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes++
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code < 0xdc00 && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += 3
  }
  return bytes
}
// A UTF-16 code unit is at most three UTF-8 bytes.
const fits = (text: string) => text.length * 3 <= clientLimits.entry || utf8Length(text) <= clientLimits.entry

// Only the exact key DSH writes: its prefix and JSON.stringify([Session, page]).
function terminalPage(key: string) {
  try {
    const page: unknown = JSON.parse(key.slice(terminalPrefix.length))
    return (
      Array.isArray(page) &&
      page.length === 2 &&
      typeof page[0] === 'string' &&
      sessionId.test(page[0]) &&
      typeof page[1] === 'string' &&
      page[1].length <= 512 &&
      /^sidebar:\/\/[^\p{Cc}]+$/u.test(page[1]) &&
      key === terminalPrefix + JSON.stringify(page)
    )
  } catch {
    return false
  }
}

export function clientKey(key: unknown): ClientKind | undefined {
  if (typeof key !== 'string') return
  const exact = fixed.get(key)
  if (exact) return exact
  for (const [prefix, kind] of scoped)
    if (key.startsWith(prefix) && sessionId.test(key.slice(prefix.length))) return kind
  if (key.startsWith(terminalPrefix) && terminalPage(key)) return 'layout'
}

function blankDraft(draft: unknown) {
  if (draft === undefined || draft === '') return true
  return (
    isRecord(draft) &&
    draft.text === '' &&
    Array.isArray(draft.references) &&
    !draft.references.length &&
    !(Array.isArray(draft.quotes) && draft.quotes.length) &&
    draft.command === undefined
  )
}

// The value to keep for an allowlisted key, or undefined to leave it out.
// DSH validates and repairs its own records when it reads them again.
export function clientValue(key: string, value: unknown): string | undefined {
  return inspect(key, value)?.v
}
// Entries that hold composer content: a draft's text, @references, quotes or
// command. Only these are reported as unsaved or saved at once when cleared.
const composed = new WeakSet<ClientEntry>()
function inspect(key: string, value: unknown): { v: string; content: boolean } | undefined {
  const kind = clientKey(key)
  if (!kind || typeof value !== 'string' || !fits(value)) return
  if (kind === 'held') return value === '1' ? { v: value, content: false } : undefined
  if (kind === 'admission') {
    const kept = admissionState(value)
    return kept === undefined ? undefined : { v: kept, content: false }
  }
  if (key === 'dsh.conversation.contentWidth') {
    const pixels = Number(value)
    return value.trim() && Number.isFinite(pixels) && pixels > 0 && pixels < 1e5
      ? { v: value, content: false }
      : undefined
  }
  let data: unknown
  try {
    data = JSON.parse(value)
  } catch {
    return
  }
  let valid: boolean
  if (kind === 'draft') {
    // One Session's Conversation store: composer draft (text, @references,
    // quotes and a command token), the selected view and a pending jump.
    valid =
      isRecord(data) &&
      Object.keys(data).every(name => name === 'draft' || name === 'view' || name === 'viewRequest') &&
      (data.draft === undefined ||
        typeof data.draft === 'string' ||
        (isRecord(data.draft) &&
          typeof data.draft.text === 'string' &&
          Array.isArray(data.draft.references))) &&
      (data.view == null || typeof data.view === 'string') &&
      (data.viewRequest == null || isRecord(data.viewRequest))
    if (!valid || !isRecord(data)) return
    const content = !blankDraft(data.draft)
    // Sent or cleared drafts are stored by DSH as empty ones: keep nothing.
    if (!content && data.view == null && data.viewRequest == null) return
    return { v: value, content }
  } else if (key.startsWith('ag.held-input.')) {
    // Last held turn's end sequence and dismissed positions, never its contents.
    valid =
      Array.isArray(data) &&
      data.length >= 2 &&
      data.length <= 512 &&
      data.every(n => Number.isSafeInteger(n) && n >= 0)
  } else if (key.startsWith('dsh.sidebar-right.v1.')) {
    const owner = key.slice('dsh.sidebar-right.v1.'.length)
    valid =
      isRecord(data) &&
      isRecord(data.bySession) &&
      Object.keys(data.bySession).length === 1 &&
      isRecord(data.bySession[owner])
  } else if (key.startsWith(terminalPrefix)) {
    // The terminal's id, as DSH reads it back.
    valid = typeof data === 'string' && /^[\w-]{1,128}$/u.test(data)
  } else if (key === 'dsh.layout.widths')
    valid = isRecord(data) && width(data.sidebar) && width(data.rightbar)
  else if (key === 'dsh.sessionPanel.pinned') valid = typeof data === 'boolean'
  else if (key === 'dsh.sessionPanel.sectionOrder') valid = strings(data, 64, 200)
  else if (key === 'dsh.schedule.recent-time-zones.v1') valid = strings(data, 16, 64)
  else valid = isRecord(data)
  return valid ? { v: value, content: false } : undefined
}
function entry(key: string, value: unknown, at: number) {
  const checked = inspect(key, value)
  if (!checked) return
  const made = { v: checked.v, at }
  if (checked.content) composed.add(made)
  return made
}

// Session layouts and task tabs go first, then drafts, then the marks behind
// DSH's "attachments unavailable" notice, oldest change first. The six
// window-wide preferences and AG's admission key are always kept.
function rank(key: string) {
  if (fixed.has(key)) return 0
  const kind = clientKey(key)
  return kind === 'held' ? 1 : kind === 'draft' ? 2 : 3
}
// The bytes an entry adds to the saved record, where each value is a JSON
// string inside JSON, so the limit holds for what is actually encrypted.
const sizes = new WeakMap<ClientEntry, number>()
function bytes(key: string, entry: ClientEntry) {
  let size = sizes.get(entry)
  if (size === undefined) {
    size = utf8Length(JSON.stringify(key)) + utf8Length(JSON.stringify(entry.v)) + 32
    sizes.set(entry, size)
  }
  return size
}
function cap(entries: Map<string, ClientEntry>) {
  const kept = new Map(entries)
  let total = 0
  for (const [key, entry] of entries) total += bytes(key, entry)
  if (kept.size <= clientLimits.count && total <= clientLimits.total) return kept
  const order = [...entries].sort(([a, x], [b, y]) => rank(b) - rank(a) || x.at - y.at)
  for (const [key, entry] of order) {
    if (kept.size <= clientLimits.count && total <= clientLimits.total) break
    if (!rank(key)) continue
    kept.delete(key)
    total -= bytes(key, entry)
  }
  return kept
}
const draftSession = (key: string) => key.slice(draftPrefix.length)
// Unconfirmed sends in an admission entry, as session and request ID.
function unconfirmed(entry: ClientEntry | undefined) {
  const ids = new Set<string>()
  for (const [session, rows] of (entry && admissionRows(entry.v)) || [])
    for (const row of rows) if (!row.released) ids.add(session + '\n' + row.requestId)
  return ids
}

// An encrypted record has a stronger contract than untrusted page input.
// Validate before key rotation or seeding. Older layout keys may be ignored,
// but silently dropping a malformed admission value can duplicate a send.
export function validClientRecord(data: unknown): data is ClientRecord {
  if (!isRecord(data) || !isRecord(data.entries)) return false
  const seq = data.seq
  if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) return false
  return Object.entries(data.entries).every(
    ([key, item]) =>
      isRecord(item) &&
      typeof item.at === 'number' &&
      Number.isSafeInteger(item.at) &&
      item.at >= 0 &&
      item.at <= seq &&
      typeof item.v === 'string' &&
      (key !== admissionKey || clientValue(key, item.v) !== undefined)
  )
}

// One account's entries in the main process. The page reports its complete
// current set, so DSH's own removals and empty drafts remove saved values.
export class ClientState {
  #seq = 0
  #live = new Map<string, ClientEntry>()
  #kept = new Map<string, ClientEntry>()
  #over: string[] = []
  #urgent = false
  #known = new Set<string>()
  constructor(stored?: unknown) {
    if (!isRecord(stored) || !isRecord(stored.entries)) return
    for (const [key, value] of Object.entries(stored.entries)) {
      if (!isRecord(value) || !Number.isSafeInteger(value.at) || (value.at as number) < 0) continue
      const restored = entry(key, value.v, value.at as number)
      if (!restored) continue
      this.#live.set(key, restored)
      this.#seq = Math.max(this.#seq, restored.at)
    }
    if (Number.isSafeInteger(stored.seq)) this.#seq = Math.max(this.#seq, stored.seq as number)
    this.#kept = cap(this.#live)
    this.#learn()
  }
  seed() {
    return Object.fromEntries(Array.from(this.#kept, ([key, entry]) => [key, entry.v]))
  }
  // Returns whether the saved subset changed. over lists draft keys whose
  // values were too large to send: they are reported, never truncated.
  apply(entries: unknown, over?: unknown) {
    if (!isRecord(entries)) return false
    const next = new Map<string, ClientEntry>()
    for (const key of Object.keys(entries).slice(0, 4096)) {
      // An unchanged value was checked when it was first reported.
      const old = this.#live.get(key)
      if (old && old.v === entries[key]) {
        next.set(key, old)
        continue
      }
      const made = entry(key, entries[key], this.#seq + 1)
      if (!made) continue
      this.#seq = made.at
      next.set(key, made)
    }
    const large = new Set(
      (Array.isArray(over) ? over.slice(0, 512) : []).filter(
        (key): key is string => clientKey(key) === 'draft' && !next.has(key)
      )
    )
    this.#over = [...large].map(draftSession)
    // DSH empties a draft only once the Host has accepted it, and removes the
    // attachment mark once its notice is shown. If the saved copy still holds
    // either, a crash before the next save would bring it back.
    this.#urgent = [...this.#kept].some(([key, old]) => {
      if (large.has(key)) return false
      const now = next.get(key)
      return composed.has(old) ? !now || !composed.has(now) : clientKey(key) === 'held' && !now
    })
    // The opposite case for AG's admission key: a send that may still be
    // admitted, written ahead before its prompt left. Until the saved copy
    // holds it, a crash would restore the draft without it, and sending that
    // draft again would mint a new request ID. Only a new unconfirmed request
    // ID is urgent; a settled or released one may wait for the debounce.
    const before = this.#kept.get(admissionKey)
    const after = next.get(admissionKey)
    if (!this.#urgent && after && after !== before) {
      const saved = unconfirmed(before)
      this.#urgent = [...unconfirmed(after)].some(id => !saved.has(id))
    }
    this.#live = next
    const kept = cap(next)
    const changed =
      kept.size !== this.#kept.size || [...kept].some(([key, entry]) => this.#kept.get(key) !== entry)
    this.#kept = kept
    this.#learn()
    return changed
  }
  // Whether the last report cleared a saved draft or attachment mark, or
  // added an unconfirmed send to AG's admission key.
  get urgent() {
    return this.#urgent
  }
  // Sessions whose current draft is not kept: larger than one entry may be,
  // or left out by the record limits. With all, every Session with a draft,
  // for when the record itself could not be written.
  unsaved(all = false) {
    const ids = new Set(this.#over)
    for (const [key, entry] of this.#live)
      if (composed.has(entry) && (all || this.#kept.get(key) !== entry)) ids.add(draftSession(key))
    return [...ids].sort()
  }
  // Sessions whose draft this record has held. Their plain-text copies from
  // before this record existed are older and can only bring back stale text.
  known() {
    return [...this.#known]
  }
  #learn() {
    for (const [key, entry] of this.#kept) if (composed.has(entry)) this.#known.add(draftSession(key))
  }
  record(): ClientRecord {
    return { seq: this.#seq, entries: Object.fromEntries(this.#kept) }
  }
}

type StorageArea = {
  readonly length: number
  key(index: number): string | null
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

// The page's handle on its mirror. inactive: nothing was restored, so
// nothing is saved and the plain-text draft record stays in charge.
export type DraftMirror = {
  readonly active: boolean
  holds(ids: unknown): void
  // Read DSH's entries again once a send has settled, without waiting.
  settle(): void
  save(timeout?: number): Promise<ClientSave>
  // Calls listener now and whenever the status changes. Returns the remover.
  status(listener: unknown): () => void
}
const inactive: DraftMirror = {
  active: false,
  holds() {},
  settle() {},
  save: async () => ({ state: 'failed', value: null }),
  status(listener) {
    if (typeof listener === 'function') listener({ active: false, unsaved: [] })
    return () => {}
  }
}
const unchanged = (a: Record<string, string>, b: Record<string, string>) => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}
export type ClientSave = { state: ClientSaved; value: string | null }

// Preload side. It runs before the page's scripts: restore missing entries,
// then report the current allowlisted set whenever it changes or the main
// process asks for a last copy. Sessions whose drafts hold attachments are
// reported as DSH's own unload mark. DSH writes that mark only on pagehide,
// which a closed WebContents does not fire, and shows its notice on restore.
// save() is the page's write-ahead handshake: report now and learn whether the
// account's record holds the admission key exactly as the page holds it.
export function mirrorClientState(io: {
  storage: StorageArea
  seed: () => unknown
  send: (message: unknown) => void
  listen: (receive: (message: unknown) => void) => void
  watch: (capture: () => void) => void
  defer?: (run: () => void) => void
}): DraftMirror {
  let holds: string[] = []
  let last: { entries: Record<string, string>; over: string[] } | undefined
  let unsaved: string[] = []
  const listeners = new Set<(status: DraftStatus) => void>()
  let seed: unknown
  try {
    seed = io.seed()
  } catch {
    seed = null
  }
  // Without the account's entries, a report would erase them.
  if (!isRecord(seed)) return inactive
  try {
    for (const [key, value] of Object.entries(seed))
      if (clientKey(key) && typeof value === 'string' && io.storage.getItem(key) === null)
        io.storage.setItem(key, value)
  } catch {
    return inactive
  }
  function read() {
    const entries: Record<string, string> = {}
    // Drafts too large to keep are named by key only. Their text stays here.
    const over: string[] = []
    try {
      for (let index = 0; index < io.storage.length; index++) {
        const key = io.storage.key(index)
        if (key === null || !clientKey(key)) continue
        const value = io.storage.getItem(key)
        if (value === null) continue
        if (fits(value)) entries[key] = value
        else if (clientKey(key) === 'draft') over.push(key)
      }
    } catch {
      return
    }
    for (const id of holds) entries[heldPrefix + id] ??= '1'
    return { entries, over }
  }
  function capture(ack?: number) {
    const now = read()
    if (ack === undefined) {
      if (!now) return
      if (last && unchanged(last.entries, now.entries) && last.over.join('\n') === now.over.join('\n')) return
    }
    if (now) last = now
    io.send(now ? { type: 'state', entries: now.entries, over: now.over, ack } : { type: 'state', ack })
  }
  function tell(listener: (status: DraftStatus) => void) {
    try {
      listener({ active: true, unsaved: [...unsaved] })
    } catch {
      // A composer that went away cannot stop the others from hearing.
    }
  }
  const saves = new Map<number, (state: unknown) => void>()
  // A reload can still receive an answer destined for the previous document.
  let serial = crypto.getRandomValues(new Uint32Array(1))[0]
  io.listen(message => {
    if (!isRecord(message)) return
    if (message.type === 'collect' && Number.isSafeInteger(message.id)) capture(message.id as number)
    else if (message.type === 'saved' && Number.isSafeInteger(message.id))
      saves.get(message.id as number)?.(message.state)
    else if (message.type === 'status' && strings(message.unsaved, 8192, 160)) {
      const next = (message.unsaved as string[]).filter(id => sessionId.test(id))
      if (next.join('\n') === unsaved.join('\n')) return
      unsaved = next
      for (const listener of [...listeners]) tell(listener)
    }
  })
  io.watch(() => capture())
  capture()
  const defer = io.defer ?? (run => void setTimeout(run, 0))
  function save(timeout = 4000) {
    return new Promise<ClientSave>(resolve => {
      const now = read()
      const value = now?.entries[admissionKey] ?? null
      const id = ++serial
      const done = (state?: unknown) => {
        clearTimeout(timer)
        saves.delete(id)
        resolve({ state: state === 'saved' || state === 'withheld' ? state : 'failed', value })
      }
      const timer = setTimeout(done, timeout)
      if (!now) return done()
      saves.set(id, done)
      last = now
      try {
        io.send({ type: 'state', ...now, save: id })
      } catch {
        done()
      }
    })
  }
  return {
    active: true,
    save,
    holds(ids) {
      holds = Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === 'string' && sessionId.test(id)).slice(0, 512)
        : []
      capture()
    },
    // DSH stores the emptied draft right after it notifies subscribers.
    settle: () => defer(() => capture()),
    status(listener) {
      if (typeof listener !== 'function') return () => {}
      const call = listener as (status: DraftStatus) => void
      listeners.add(call)
      tell(call)
      return () => void listeners.delete(call)
    }
  }
}

// The plain-text draft record predates the mirror. While the mirror keeps
// DSH's own drafts, that record is only read for copies made before it and
// cleared, never written. It then cannot warn about its 64 KiB limit for a
// draft that was saved, or bring back text that DSH has already sent.
export function unsentRequest<T>(
  mirror: DraftMirror,
  request: (operation: string, arg: { id: unknown; text: unknown }) => Promise<T>,
  id: unknown,
  text: unknown
): Promise<T | { result: undefined }> {
  if (mirror.active && typeof text === 'string' && text !== '') return Promise.resolve({ result: undefined })
  return request('unsent', { id, text })
}

type SyncEvent = { returnValue: unknown; sender: unknown }
type Ipc<E> = {
  on(channel: string, listener: (event: E, message: unknown) => void): unknown
  off(channel: string, listener: (event: E, message: unknown) => void): unknown
}
type Contents = {
  send(channel: string, ...args: unknown[]): void
  isDestroyed(): boolean
  isCrashed(): boolean
}

// Main side for one native page. The first document load receives the saved
// entries. Later loads of the same partition already hold them. A page that was
// never seeded is ignored, so it cannot replace the saved set with nothing.
export class ClientMirror<E extends SyncEvent = SyncEvent> {
  #link: ClientLink
  #contents: Contents
  #accept: (event: E) => boolean
  #ipc: Ipc<E>
  #seeded = false
  #closed = false
  #serial = 0
  #waiting = new Map<number, () => void>()
  #told = ''
  #unwatch: () => void
  constructor(link: ClientLink, contents: Contents, accept: (event: E) => boolean, ipc: Ipc<E>) {
    this.#link = link
    this.#contents = contents
    this.#accept = accept
    this.#ipc = ipc
    ipc.on(clientStateChannel, this.#receive)
    this.#unwatch = link.watch(unsaved => this.#tell(unsaved))
  }
  // Only this page hears which of its Sessions' drafts are not saved.
  #tell(unsaved: string[]) {
    const key = unsaved.join('\n')
    if (this.#closed || !this.#seeded || key === this.#told) return
    this.#told = key
    try {
      if (!this.#contents.isDestroyed()) this.#contents.send(clientStateChannel, { type: 'status', unsaved })
    } catch {
      // A page that is going away no longer shows notices.
    }
  }
  #receive = (event: E, message: unknown) => {
    // Each page has one mirror, and only that mirror answers it.
    if (event.sender !== this.#contents) return
    const allowed = !this.#closed && this.#accept(event)
    if (isRecord(message) && message.type === 'seed') {
      // Always answer: an unanswered synchronous message blocks the page.
      let reply: Record<string, string> | null = null
      if (allowed) {
        reply = this.#seeded ? {} : this.#link.seed()
        if (reply) this.#seeded = true
      }
      event.returnValue = reply
      return
    }
    const save =
      isRecord(message) && message.type === 'state' && Number.isSafeInteger(message.save)
        ? (message.save as number)
        : undefined
    if (!allowed || !this.#seeded || !isRecord(message) || message.type !== 'state') {
      if (save !== undefined) this.#saved(save, 'failed')
      return
    }
    if ('entries' in message) this.#link.apply(message.entries, message.over)
    if (typeof message.ack === 'number') this.#waiting.get(message.ack)?.()
    if (save === undefined) return
    // The write-ahead handshake: answer once the account's record holds the
    // admission value this very report carried. Anything else fails closed.
    const entries = message.entries
    const value = isRecord(entries) ? entries[admissionKey] : undefined
    if (!isRecord(entries) || (value !== undefined && typeof value !== 'string') || !this.#link.save)
      return this.#saved(save, 'failed')
    this.#link.save(value ?? null).then(
      state => {
        // The originating frame can disappear while the store is writing.
        try {
          if (!this.#closed && this.#accept(event)) return this.#saved(save, state)
        } catch {}
        this.#saved(save, 'failed')
      },
      () => this.#saved(save, 'failed')
    )
  }
  #saved(id: number, state: ClientSaved) {
    try {
      if (!this.#contents.isDestroyed()) this.#contents.send(clientStateChannel, { type: 'saved', id, state })
    } catch {}
  }
  // Ask the page for its latest entries before it closes. Then stop listening.
  async collect(timeout = 1000) {
    if (!this.#closed && this.#seeded) {
      const id = ++this.#serial
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer)
          this.#waiting.delete(id)
          resolve()
        }
        const timer = setTimeout(done, timeout)
        this.#waiting.set(id, done)
        const page = this.#contents
        try {
          if (page.isDestroyed() || page.isCrashed()) done()
          else page.send(clientStateChannel, { type: 'collect', id })
        } catch {
          done()
        }
      })
    }
    this.dispose()
  }
  flush() {
    return this.#link.flush()
  }
  dispose() {
    if (this.#closed) return
    this.#closed = true
    this.#ipc.off(clientStateChannel, this.#receive)
    this.#unwatch()
    for (const done of [...this.#waiting.values()]) done()
  }
}
