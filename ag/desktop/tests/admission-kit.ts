// Shared fixtures for the F9 cross-entry tests (admission-join.test.ts): the
// installed DSH Host's request-ID check and history pages taken verbatim from
// the pinned install, a native client face over that Host, page realms that
// restore the ledger the way the staged DSH clients do, and a minimal hook
// runtime for AG's panels. Everything else is synthetic and offline.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build, type Plugin } from 'esbuild'
import { isAppendSurfaceEvent, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

const script = '../scripts/workbench-ui.mjs'
const ui = await import(script)
const native = '../src/native/admission.mjs'
const ledgers = await import(native)
export type Ledger = ReturnType<typeof ledgers.admissionLedger>
export type Result = { ok: boolean; error?: { code: string } }

// ---- the installed Host, verbatim

const lib = await readFile(
  new URL('../node_modules/@deepseek-ai/dsh-api-session-controller/lib/index.js', import.meta.url),
  'utf8'
)
const take = (start: string, end: string) => {
  const i = lib.indexOf(start)
  const j = lib.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, start)
  return lib.slice(i, j)
}
export type LogEvent = { seq: number; type: string; surfaceOp?: string; data: Record<string, unknown> }
type Page = { cursor: number; records: { type: string; event: LogEvent }[]; hasMore: boolean }
export const installed = new Function(
  'SessionLogOffset',
  'SessionSeq',
  'isAppendSurfaceEvent',
  'RemoteError',
  [
    take('const MESSAGE_TYPES$1 = new Set(', '\n'),
    take('function paginate(events', '\n/**'),
    take('function entryFor(event)', '\n/**'),
    take('function pageRecords(events)', '\n//#endregion'),
    take('function history(observation, request) {', '\n}\n') + '\n}',
    'return { history, hasPromptRequest: function ' +
      take('hasPromptRequest(session, requestId) {', '\n\tasync requireModel(') +
      ' }'
  ].join('\n')
)(SessionLogOffset, SessionSeq, isAppendSurfaceEvent, RemoteError) as {
  history: (
    observation: { cursor: number; events: LogEvent[] },
    request: { throughSeq?: number; beforeSeq?: number; maxMessages: number }
  ) => Page
  hasPromptRequest: (
    this: { promptReceipts: WeakMap<object, unknown> },
    session: object,
    id: string
  ) => boolean
}

// One session's durable log and the Host process that admits into it. A
// restart keeps the log and empties the receipt cache, as a new Host process
// does. A subagent continuation does not check the request ID.
export function durable(subagent = false) {
  const events: LogEvent[] = []
  const session = {
    get seq() {
      return events.length
    },
    inheritedEventCount: 0,
    snapshotEvents: (offset: number) => events.slice(offset)
  }
  let process = { promptReceipts: new WeakMap<object, unknown>() }
  const append = (type: string, data: Record<string, unknown> = {}, surface = false) =>
    events.push({ seq: events.length, type, ...(surface ? { surfaceOp: 'append' } : {}), data })
  const remote = {
    calls: 0,
    addresses: [] as unknown[],
    async page(request: { address: unknown; throughSeq?: number; beforeSeq?: number; maxMessages: number }) {
      remote.calls++
      remote.addresses.push(request.address)
      return {
        ok: true,
        value: structuredClone(installed.history({ cursor: events.length - 1, events }, request))
      }
    }
  }
  return {
    events,
    remote,
    restart() {
      process = { promptReceipts: new WeakMap() }
    },
    knows: (id: string) => installed.hasPromptRequest.call(process, session, id),
    // SessionCommands.prompt: check the ID, then commit one message.
    admit(id: string, text: string, mode = 'queue') {
      if (!subagent && installed.hasPromptRequest.call(process, session, id)) return false
      const message = {
        id: randomUUID(),
        source: { kind: 'user', rpcId: id },
        content: [{ type: 'text', text }]
      }
      if (mode === 'queue') append('agent/inbox/spliced', { inserted: [message] })
      append('user/message', message, true)
      return true
    },
    turn(tools = 0) {
      append('turn/start', {})
      for (let n = 0; n < tools; n++) append('tool/call', { n })
      append('assistant/message', { id: randomUUID() }, true)
      append('turn/end', { reason: { kind: 'completed' } })
    },
    texts: () =>
      events.filter(e => e.type === 'user/message').map(e => (e.data.content as { text: string }[])[0].text)
  }
}
export type Durable = ReturnType<typeof durable>

// The native client session over that Host. A number: the Host admits after
// that many ms, so past the caller's receipt bound the receipt is lost.
// 'lost': it never admits. 'hang': release() makes the Host admit; the
// receipt itself is lost. 'cut': the transport fails at once, nothing admitted.
// 'gone': admitted, then the receipt fails at once. 'throw': the transport
// throws before anything is sent.
export type Step = 'ok' | 'lost' | 'hang' | 'cut' | 'gone' | 'refuse' | 'throw' | number
export const BOUND = 40
export function chat(h: Durable, sessionId = 'A', options: { subagent?: boolean; window?: number } = {}) {
  const plan: Step[] = []
  const held: (() => void)[] = []
  const face = {
    sessionId,
    requests: [] as string[],
    echoes: [] as string[],
    retired: [] as string[],
    // The page key at the moment each prompt leaves.
    stored: [] as (string | null)[],
    storage: undefined as undefined | { getItem: (key: string) => string | null },
    next: (...steps: Step[]) => void plan.push(...steps),
    release: () => held.splice(0).forEach(fn => fn()),
    getSnapshot: () => ({
      openState: 'open',
      removed: false,
      running: false,
      subagent: options.subagent
        ? { address: { parentSessionId: 'P', childSessionId: sessionId, mode: 'continuable' } }
        : null
    }),
    projections: { faceOf: () => ({ getSnapshot: () => undefined }) },
    eventSource: {
      getSnapshot: () => ({
        entries: h.events.slice(-(options.window ?? 1e9)).map(event => ({ type: 'event', event }))
      })
    },
    beginSubmission() {
      const requestId = randomUUID()
      face.echoes.push(requestId)
      return { requestId, abandon: () => void face.retired.push(requestId) }
    },
    async prompt(content: { text?: string }[], mode: string, signal: AbortSignal, requestId: string) {
      face.requests.push(requestId)
      face.stored.push(face.storage?.getItem('ag.admissions.v1') ?? null)
      const text = content.find(part => part.text)?.text ?? ''
      const step = plan.shift() ?? 'ok'
      if (step === 'throw') throw new Error('transport closed')
      if (step === 'refuse') return { ok: false, error: { code: 'session/agent-busy' } }
      if (step === 'cut') return { ok: false, error: { code: 'gateway/carrier-lost' } }
      if (step === 'gone') {
        h.admit(requestId, text, mode)
        return { ok: false, error: { code: 'gateway/carrier-lost' } }
      }
      if (step === 'ok') {
        h.admit(requestId, text, mode)
        return { ok: true }
      }
      const cancelled = new Promise<Result>(resolve => {
        const stop = () => resolve({ ok: false, error: { code: 'gateway/cancelled' } })
        if (signal.aborted) stop()
        else signal.addEventListener('abort', stop, { once: true })
      })
      if (step === 'hang') held.push(() => h.admit(requestId, text, mode))
      if (typeof step !== 'number') return cancelled
      const admitted = new Promise<Result>(resolve =>
        setTimeout(() => {
          h.admit(requestId, text, mode)
          resolve({ ok: true })
        }, step)
      )
      return Promise.race([admitted, cancelled])
    }
  }
  return face
}
export type Face = ReturnType<typeof chat>

export function composer(draft = 'hello', attachmentIds: string[] = []) {
  let snap = { draft, draftRev: 7, attachmentIds, phase: 'plain' }
  const listeners = new Set<() => void>()
  const input = {
    submitted: [] as string[],
    state: {
      getSnapshot: () => snap,
      subscribe(fn: () => void) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    },
    set(next: Partial<typeof snap>) {
      snap = { ...snap, ...next }
      for (const fn of [...listeners]) fn()
    },
    setDraft(text: string) {
      input.set({ draft: text, draftRev: snap.draftRev + 1 })
    },
    removeAttachment(id: string) {
      if (!snap.attachmentIds.includes(id)) return false
      input.set({ attachmentIds: snap.attachmentIds.filter(x => x !== id) })
      return true
    },
    submit: (mode: string) => void input.submitted.push(mode),
    focus() {}
  }
  return input
}
export type Composer = ReturnType<typeof composer>

// A composer send through the staged admitOnce.
export async function send(face: Face, text: string, ledger: Ledger, input?: Composer, mode = 'queue') {
  const result: Result = await ui.admitOnce(
    face,
    [{ type: 'text', text }],
    mode,
    undefined,
    face.beginSubmission(),
    {},
    () => input,
    ledger,
    BOUND
  )
  return result.ok ? 'sent' : result.error?.code === 'ag/admission-unconfirmed' ? 'refused' : 'kept'
}

export function area(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key)
  }
}
export type Area = ReturnType<typeof area>

// One renderer realm built from the exact expression the staged DSH clients
// ship (realmLedger), over its page storage and the preload's read-now hook.
export function realm(storage: Area = area()) {
  const settled: number[] = []
  const scope: Record<string, unknown> = {
    localStorage: storage,
    __AG_PRODUCT__: {
      draftSettled: () => void settled.push(Date.now()),
      admissionSaved: async () => ({ state: 'saved', value: storage.getItem('ag.admissions.v1') })
    }
  }
  const ledger = new Function('globalThis', 'return ' + ui.realmLedger())(scope) as Ledger
  return { storage, ledger, scope, settled }
}
// The client-state mirror hands the next realm what the closing page held.
export const relaunch = (storage: Area) => realm(area(Object.fromEntries(storage.map)))

export type Tracked = {
  requestId: string
  digest?: string
  deduped: boolean
  released: boolean
  checked: boolean
  at: number
  floor: number
  draft?: { input?: WeakRef<object>; rev?: number; attachments: string[]; text?: string }
}
export const records = (ledger: Ledger, id = 'A'): Tracked[] => ledger.snapshot(id).records
export const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
export async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 100 && !check(); i++) await pause(5)
  assert.ok(check(), label)
}

// ---- AG's panels on a minimal hook runtime

export type Node = { type: unknown; props: Record<string, unknown> & { children?: unknown[] } }
export function hooks() {
  const slots: unknown[] = []
  let cursor = 0,
    dirty = false
  const queued: [number, () => unknown][] = []
  const cleanups = new Map<number, () => void>()
  const same = (a?: unknown[], b?: unknown[]) =>
    !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i])
  const effect = (fn: () => unknown, deps?: unknown[]) => {
    const i = cursor++
    const prior = slots[i] as unknown[] | undefined
    if (prior && same(prior, deps)) return
    slots[i] = deps
    queued.push([i, fn])
  }
  const React = {
    Fragment: 'fragment',
    createElement(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) {
      return { type, props: { ...props, children: children.flat() } }
    },
    useState(init: unknown) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? (init as () => unknown)() : init
      const set = (value: unknown) => {
        const next = typeof value === 'function' ? (value as (x: unknown) => unknown)(slots[i]) : value
        if (next !== slots[i]) {
          slots[i] = next
          dirty = true
        }
      }
      return [slots[i], set]
    },
    useRef(init?: unknown) {
      const i = cursor++
      slots[i] ??= { current: init }
      return slots[i]
    },
    useCallback(fn: unknown, deps: unknown[]) {
      const i = cursor++
      const prior = slots[i] as [unknown, unknown[]] | undefined
      if (prior && same(prior[1], deps)) return prior[0]
      slots[i] = [fn, deps]
      return fn
    },
    useMemo(fn: () => unknown, deps: unknown[]) {
      const i = cursor++
      const prior = slots[i] as [unknown, unknown[]] | undefined
      if (prior && same(prior[1], deps)) return prior[0]
      const value = fn()
      slots[i] = [value, deps]
      return value
    },
    useSyncExternalStore(subscribe: (fn: () => void) => () => void, get: () => unknown) {
      const i = cursor++
      const prior = slots[i] as [unknown, () => void] | undefined
      if (prior?.[0] !== subscribe) {
        prior?.[1]()
        slots[i] = [subscribe, subscribe(() => (dirty = true))]
      }
      return get()
    },
    useEffect: effect,
    useLayoutEffect: effect
  }
  let view: () => Node | null = () => null
  const attach = (node: unknown) => {
    if (!node || typeof node !== 'object' || !('props' in node)) return
    const ref = (node as Node).props.ref as { current?: unknown } | undefined
    if (ref && typeof ref === 'object' && ref.current == null) ref.current = { showModal() {}, close() {} }
    for (const child of (node as Node).props.children ?? []) attach(child)
  }
  const render = () => {
    for (let pass = 0; pass < 20; pass++) {
      dirty = false
      cursor = 0
      const tree = view()
      attach(tree)
      for (const [i, fn] of queued.splice(0)) {
        cleanups.get(i)?.()
        const cleanup = fn()
        if (typeof cleanup === 'function') cleanups.set(i, cleanup as () => void)
        else cleanups.delete(i)
      }
      if (!dirty) return tree
    }
    throw new Error('render loop')
  }
  return {
    React,
    mount(component: () => Node | null) {
      view = component
      return render()
    },
    render,
    unmount() {
      for (const cleanup of cleanups.values()) cleanup()
      cleanups.clear()
      for (const slot of slots) if (Array.isArray(slot) && typeof slot[1] === 'function') slot[1]()
    }
  }
}
export const textOf = (node: unknown): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : node && typeof node === 'object' && 'props' in node
      ? ((node as Node).props.children ?? []).map(textOf).join('')
      : ''
export function find(node: unknown, type: string, found: Node[] = []): Node[] {
  if (!node || typeof node !== 'object' || !('props' in node)) return found
  if ((node as Node).type === type) found.push(node as Node)
  for (const child of (node as Node).props.children ?? []) find(child, type, found)
  return found
}
export const labels = (tree: unknown) => find(tree, 'button').map(textOf)
export const press = (tree: unknown, label: string) => {
  const button = find(tree, 'button').find(b => textOf(b) === label)
  assert.ok(button, label + ' in ' + labels(tree).join(' | '))
  assert.notEqual(button.props.disabled, true, label + ' is disabled')
  return (button.props.onClick as () => unknown)()
}

// Bundle one shipped renderer module. A seam edits only the entry, in memory,
// to reach an internal panel; the shipped file is never changed.
export async function bundle(entry: string, seam?: [string, string]) {
  const path = fileURLToPath(new URL(entry, import.meta.url))
  const name = (file: string) => file.split(/[\\/]/).pop()
  const plugins: Plugin[] = []
  if (seam)
    plugins.push({
      name: 'expose',
      setup(b) {
        b.onLoad({ filter: /\.jsx$/ }, async args => {
          const text = await readFile(args.path, 'utf8')
          if (name(args.path) !== name(path)) return { contents: text, loader: 'jsx' }
          assert.equal(text.split(seam[0]).length, 2, seam[0])
          return { contents: text.replace(seam[0], seam[1]), loader: 'jsx' }
        })
      }
    })
  const out = await build({
    entryPoints: [path],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    jsxFactory: 'h',
    jsxFragment: 'React.Fragment',
    logLevel: 'silent',
    plugins
  })
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'))
}

// Swap realm globals for one test and restore them afterwards, last swap
// first, so two swaps of the same global within a test never leak.
const restorers = new WeakMap<object, (() => void)[]>()
export function stage(t: { after: (fn: () => void) => void }, values: Record<string, unknown>) {
  const scope = globalThis as Record<string, unknown>
  let stack = restorers.get(t)
  if (!stack) {
    const created: (() => void)[] = []
    restorers.set(t, (stack = created))
    t.after(() => {
      for (const restore of created.reverse()) restore()
    })
  }
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(scope, key)
    stack.push(() => {
      if (descriptor) Object.defineProperty(scope, key, descriptor)
      else delete scope[key]
    })
    Object.defineProperty(scope, key, { value, configurable: true, writable: true })
  }
}
