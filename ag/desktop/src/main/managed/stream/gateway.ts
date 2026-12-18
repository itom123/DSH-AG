import {
  exactCode,
  GENERIC_ERROR_CODE,
  isManagedErrorCode,
  REVALIDATE,
  statusFallback,
  type ManagedErrorCode
} from './errors.ts'
import { sameBinding, type ManagedBinding } from './models.ts'
import { Refusal } from './reply.ts'
import { readStrictJson } from './strict-json.ts'

// Structural subset of ManagedLifecycle. No tokens, personal client, signing or
// transport in the relay. A successful grant belongs to its issuing session.
type Operation = 'chat' | 'images' | 'models'
type Grant = {
  ok: true
  response: Response
  signal: AbortSignal
  isCurrent(): boolean
  release(): void
}
export interface ManagedController {
  binding(): ManagedBinding | null
  status(): { phase: string; images: boolean }
  gateway(
    op: Operation,
    request: {
      signal: AbortSignal
      accept: 'text/event-stream' | 'application/json'
      language?: 'zh' | 'en'
      canDispatch?: () => boolean
      body?: Uint8Array
    }
  ): Promise<Grant | { ok: false; code: string; status: number }>
}

export interface Scope {
  language?: 'zh' | 'en'
  canDispatch?: () => boolean
  controller: ManagedController
  /** Abort synchronously when this engine, its policy, or its loopback proof is retired. */
  signal: AbortSignal
  /** Recheck on the device channel. A gateway error is never authority to wipe credentials. */
  revalidate(hint: { code: ManagedErrorCode; source: 'response' | 'stream' }): void | Promise<void>
  idleTimeoutMs?: number
}

export type Result<T> = { ok: true; value: T } | { ok: false; code: ManagedErrorCode | 'CANCELLED' }
export type Flow = {
  signal: AbortSignal
  check(): void
  read(): Promise<Uint8Array | undefined>
}

export function current(scope: Scope, binding: ManagedBinding, op: Operation): boolean {
  try {
    const status = scope.controller.status()
    return (
      status.phase === 'active' &&
      (op !== 'images' || status.images === true) &&
      sameBinding(binding, scope.controller.binding()) &&
      !scope.signal.aborted
    )
  } catch {
    return false
  }
}

// Discard the entire body on overflow. A byte cap alone does not bound a list
// of tiny chunks, so grow a single buffer and retain no upstream views.
export async function readBody(flow: Flow, cap = 32 << 20) {
  let bytes = new Uint8Array(Math.min(cap, 8192))
  let used = 0
  for (;;) {
    const part = await flow.read()
    if (part === undefined) break
    if (used + part.length > cap) throw new Refusal()
    if (used + part.length > bytes.length) {
      const larger = new Uint8Array(Math.min(cap, Math.max(used + part.length, bytes.length * 2)))
      larger.set(bytes)
      bytes = larger
    }
    bytes.set(part, used)
    used += part.length
  }
  return bytes.subarray(0, used)
}

function release(grant: Grant, reader?: ReadableStreamDefaultReader<Uint8Array>) {
  try {
    const stopped = reader ? reader.cancel() : grant.response.body?.cancel()
    void stopped?.catch(() => {})
  } catch {
    /* A cancelled or already locked body has no bytes to forward. */
  } finally {
    try {
      grant.release()
    } catch {
      /* Never forward port failures. */
    }
  }
}

// A caller may cancel during refresh or proof, before a grant even exists.
// Transfer ownership of a late response straight to the disposer.
function acquire(scope: Scope, op: Operation, body: Uint8Array | undefined, signal: AbortSignal) {
  const pending = scope.controller.gateway(op, {
    accept: op === 'chat' ? 'text/event-stream' : 'application/json',
    ...(op === 'models' && scope.language ? { language: scope.language } : {}),
    ...(scope.canDispatch ? { canDispatch: scope.canDispatch } : {}),
    signal,
    ...(body === undefined ? {} : { body })
  })
  return new Promise<Awaited<typeof pending>>((resolve, reject) => {
    const onAbort = () => reject(new Refusal())
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    pending.then(
      answer => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) {
          if (answer.ok) release(answer)
        } else resolve(answer)
      },
      () => {
        signal.removeEventListener('abort', onAbort)
        reject(new Refusal())
      }
    )
  })
}

export async function run<T>(
  scope: Scope,
  binding: ManagedBinding,
  op: Operation,
  body: Uint8Array | undefined,
  caller: AbortSignal | undefined,
  consume: (flow: Flow) => Promise<T>
): Promise<Result<T>> {
  const peer = caller ? AbortSignal.any([scope.signal, caller]) : scope.signal
  const idle = new AbortController()
  const upstream = AbortSignal.any([peer, idle.signal])
  // Only model streams use the DSH 300 s watchdog. Keep image, directory,
  // signing and device-control deadlines independent and unchanged.
  const timer = setTimeout(() => idle.abort(), scope.idleTimeoutMs ?? (op === 'chat' ? 310_000 : 130_000))
  let grant: Grant | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let active = upstream
  let source: 'response' | 'stream' = 'response'
  const stale = () => {
    try {
      return (
        peer.aborted ||
        !current(scope, binding, op) ||
        (!!grant && !idle.signal.aborted && (grant.signal.aborted || !grant.isCurrent()))
      )
    } catch {
      return true
    }
  }
  const check = () => {
    if (active.aborted || stale()) throw new Refusal()
  }
  const stop = () => {
    void reader?.cancel().catch(() => {})
  }
  try {
    check()
    const answer = await acquire(scope, op, body, upstream)
    if (!answer.ok) {
      if (answer.code === 'CANCELLED') return { ok: false, code: 'CANCELLED' }
      throw new Refusal(isManagedErrorCode(answer.code) ? answer.code : statusFallback(answer.status))
    }
    grant = answer
    active = AbortSignal.any([upstream, grant.signal])
    check()
    const { response } = grant
    if (response.redirected || !response.body) throw new Refusal(statusFallback(response.status))
    reader = response.body.getReader()
    active.addEventListener('abort', stop, { once: true })
    timer.refresh()
    const flow: Flow = {
      signal: active,
      check,
      async read() {
        check()
        const step = await reader!.read()
        check()
        if (step.done) return undefined
        if (step.value.length) timer.refresh()
        return step.value
      }
    }
    // The proof port normally maps non-200 responses before issuing a grant.
    // Also handle bounded HTTP error bodies from an injected gateway.
    if (response.status !== 200) {
      let code = statusFallback(response.status)
      const bytes = await readBody(flow, 16 << 10)
      const parsed = readStrictJson(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 16 << 10, 8)
      if (parsed.ok) code = exactCode(parsed.value, response.status)
      else if (parsed.reason !== 'json_invalid') code = GENERIC_ERROR_CODE
      throw new Refusal(code)
    }
    const media = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (media !== (op === 'chat' ? 'text/event-stream' : 'application/json')) throw new Refusal()
    if (op === 'chat') source = 'stream'
    const value = await consume(flow)
    check()
    return { ok: true, value }
  } catch (error) {
    if (stale()) return { ok: false, code: 'CANCELLED' }
    const code = error instanceof Refusal ? error.code : GENERIC_ERROR_CODE
    if (REVALIDATE.has(code)) {
      queueMicrotask(() => {
        if (peer.aborted || !current(scope, binding, op)) return
        try {
          void Promise.resolve(scope.revalidate({ code, source })).catch(() => {})
        } catch {}
      })
    }
    return { ok: false, code }
  } finally {
    clearTimeout(timer)
    active.removeEventListener('abort', stop)
    if (grant) release(grant, reader)
  }
}
