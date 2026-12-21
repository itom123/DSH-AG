import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { spawn } from 'node:child_process'
import { watchChild } from './child-lifetime.ts'
import type { Runtime } from './engine.ts'
import { Problem } from '../shared.ts'
import { sessionRef } from '../activity.ts'
type Ref = Record<string, unknown>
type FileInfo = { ref: Ref; name: string; at: number; size?: number }
type History = {
  items: { role: 'user' | 'assistant'; text: string; time?: number }[]
  omitted: number
  redacted: boolean
  partial?: boolean
}
type Request = { source?: string; ref?: Ref }
const sources = ['t3', 'dsh', 'dsh-db', 'codex', 'codex-old', 'claude']

// One isolated, bounded decoder. Neither a home path, a database key nor a
// secret is accepted from a rendered page. No HTTP calls, inheritable Node
// flags, model credentials, telemetry or raw exception text.
export async function decode<T>(runtime: Runtime, home: string, request: Request, signal: AbortSignal) {
  const file = join(dirname(runtime.worker), 'ag-ui', 'history-worker.mjs')
  if (signal.aborted) throw new Problem('cancelled')
  const child = spawn(runtime.node, ['--max-old-space-size=256', '--no-warnings', file], {
    cwd: dirname(file),
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}
  })
  const lifetime = watchChild(child)
  let result: { data?: T; failure?: string } | undefined
  child.once('message', message => {
    if (!lifetime.ended.aborted) result = message as typeof result
  })
  signal.addEventListener('abort', lifetime.cancel, { once: true })
  lifetime.arm(20000)
  if (signal.aborted) lifetime.cancel()
  else lifetime.send({ home, ...request })
  const clean = await lifetime.done
  signal.removeEventListener('abort', lifetime.cancel)
  if (signal.aborted) throw new Problem('cancelled')
  if (!clean) throw new Problem('history')
  if (result?.failure === 'empty') throw new Problem('historyEmpty')
  if (result?.failure === 'changed') throw new Problem('historyChanged')
  if (result?.failure === 'large') throw new Problem('limit')
  if (!result?.data || result.failure) throw new Problem('history')
  return result.data
}

export class LocalLibrary {
  #runtime: Runtime
  #home: string
  #signal: AbortSignal
  #refs = new Map<string, Request>()
  #selected?: { key: string; source: string; history: History; expires: number }
  constructor(runtime: Runtime, home: string, signal: AbortSignal) {
    this.#runtime = runtime
    this.#home = home
    this.#signal = signal
    signal.addEventListener('abort', () => this.clear(), { once: true })
  }
  clear() {
    this.#selected = undefined
    this.#refs.clear()
  }
  async sources() {
    return decode<{ available: string[] }>(this.#runtime, this.#home, {}, this.#signal)
  }
  async list(source: unknown) {
    this.clear()
    if (typeof source !== 'string' || !sources.includes(source)) throw new Problem('invalid')
    const result = await decode<{ items: FileInfo[]; clipped: boolean }>(
      this.#runtime,
      this.#home,
      { source },
      this.#signal
    )
    return {
      clipped: result.clipped,
      items: result.items.map(({ ref, name, at, size }) => {
        const key = randomUUID()
        this.#refs.set(key, { source, ref })
        return { key, name, at, size }
      })
    }
  }
  async preview(key: unknown) {
    this.#selected = undefined
    const ref = typeof key === 'string' ? this.#refs.get(key) : undefined
    if (!ref?.source || !ref.ref || typeof key !== 'string') throw new Problem('historyChanged')
    const history = await decode<History>(this.#runtime, this.#home, ref, this.#signal)
    if (this.#signal.aborted) throw new Problem('cancelled')
    const ticket = randomUUID()
    this.#selected = { key: ticket, source: ref.source, history, expires: Date.now() + 10 * 60 * 1000 }
    return { ticket, ...history }
  }
  async import(ticket: unknown, store: (source: string, items: History['items']) => Promise<Ref>) {
    const snapshot = this.#selected
    if (!snapshot || ticket !== snapshot.key || Date.now() > snapshot.expires || this.#signal.aborted)
      throw new Problem('historyChanged')
    this.#selected = undefined
    const data = await store(snapshot.source, snapshot.history.items)
    if (!sessionRef(data.session)) throw new Problem('history')
    return { session: data.session, prior: data.prior === true }
  }
}
