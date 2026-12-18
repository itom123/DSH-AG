import type {
  EngineGate,
  GateReason,
  ProtectedStore,
  SessionView
} from '../../../src/main/managed/controller.ts'
import type { HttpMethod } from '../../../src/main/managed/contract.ts'
import { FakeClock } from './clock.ts'
import { FakeServer, operationOf } from './server.ts'

export type WireRequest = {
  method: HttpMethod
  /** Exact escaped path. The transport prepends only its configured origin: no query, no re-encoding. */
  path: string
  headers: Readonly<Record<string, string>>
  /** The exact bytes that were signed. Send them unchanged (no compression or re-serialisation). */
  body: Uint8Array
  signal: AbortSignal
}
export type WireResponse = { status: number; body: Uint8Array }
/** Rejects on network failure or abort. Never follows redirects to other paths. */
export type Transport = (request: WireRequest) => Promise<WireResponse>

export type Sequence = { n: number }

type Gate = { release(): void; readonly released: boolean }
type Rule = {
  op: string
  device: string | undefined
  kind: 'drop-request' | 'drop-response' | 'hold-request' | 'hold-response'
  gate?: { promise: Promise<void>; release(): void; released: boolean }
}

export type NetLogEntry = {
  seq: number
  device: string
  op: string
  method: string
  path: string
  headers: Readonly<Record<string, string>>
  body: string
  outcome: 'response' | 'dropped' | 'offline' | 'aborted'
}

function deferred() {
  let release = () => {}
  const state = { released: false }
  const promise = new Promise<void>(resolve => {
    release = () => {
      state.released = true
      resolve()
    }
  })
  return {
    promise,
    release: () => release(),
    get released() {
      return state.released
    }
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

/** Network between devices and the simulated server. Held requests still reach the server when released. */
export class Network {
  readonly server: FakeServer
  readonly sequence: Sequence
  readonly log: NetLogEntry[] = []
  /** Devices currently without connectivity (requests never reach the server). */
  readonly offline = new Set<string>()
  #rules: Rule[] = []

  constructor(server: FakeServer, sequence: Sequence) {
    this.server = server
    this.sequence = sequence
  }

  drop(op: string, where: 'request' | 'response', device?: string): void {
    this.#rules.push({ op, device, kind: where === 'request' ? 'drop-request' : 'drop-response' })
  }

  hold(op: string, where: 'request' | 'response', device?: string): Gate {
    const gate = deferred()
    this.#rules.push({ op, device, kind: where === 'request' ? 'hold-request' : 'hold-response', gate })
    return gate
  }

  transport(device: string): Transport {
    return async (request: WireRequest): Promise<WireResponse> => {
      const op = operationOf(request.path)
      const entry: NetLogEntry = {
        seq: ++this.sequence.n,
        device,
        op,
        method: request.method,
        path: request.path,
        headers: { ...request.headers },
        body: new TextDecoder().decode(request.body),
        outcome: 'response'
      }
      this.log.push(entry)
      await Promise.resolve()
      if (this.offline.has(device)) {
        entry.outcome = 'offline'
        throw new Error('offline')
      }
      const index = this.#rules.findIndex(rule => rule.op === op && (!rule.device || rule.device === device))
      const rule = index >= 0 ? this.#rules.splice(index, 1)[0] : undefined
      if (rule?.kind === 'drop-request') {
        entry.outcome = 'dropped'
        throw new Error('request lost')
      }
      if (rule?.kind === 'hold-request') {
        const gate = rule.gate as NonNullable<Rule['gate']>
        // The client may give up; the packet still lands when released (delayed delivery).
        const delivered = gate.promise.then(() => this.server.handle(request))
        delivered.catch(() => undefined)
        try {
          return await abortable(delivered, request.signal)
        } catch (error) {
          entry.outcome = 'aborted'
          throw error
        }
      }
      const response = await this.server.handle(request)
      if (rule?.kind === 'drop-response') {
        entry.outcome = 'dropped'
        throw new Error('response lost')
      }
      if (rule?.kind === 'hold-response') {
        const gate = rule.gate as NonNullable<Rule['gate']>
        try {
          return await abortable(
            gate.promise.then(() => response),
            request.signal
          )
        } catch (error) {
          entry.outcome = 'aborted'
          throw error
        }
      }
      if (request.signal.aborted) {
        entry.outcome = 'aborted'
        throw new Error('aborted')
      }
      return response
    }
  }

  ops(device?: string): string[] {
    return this.log.filter(entry => !device || entry.device === device).map(entry => entry.op)
  }
}

export class MemoryStore implements ProtectedStore {
  value: string | null = null
  readonly writes: string[] = []
  isAvailable = true

  async available(): Promise<boolean> {
    return this.isAvailable
  }

  async read(): Promise<string | null> {
    return this.value
  }

  async write(value: string): Promise<void> {
    this.writes.push(value)
    this.value = value
  }

  async clear(): Promise<void> {
    this.writes.push('<cleared>')
    this.value = null
  }

  get record(): Record<string, any> | null {
    return this.value ? JSON.parse(this.value) : null
  }
}

export class RecordingEngine implements EngineGate {
  readonly calls: { seq: number; kind: 'gate' | 'open'; reason?: GateReason; view?: SessionView }[] = []
  isOpen = false
  readonly #sequence: Sequence

  constructor(sequence: Sequence) {
    this.#sequence = sequence
  }

  gate(reason: GateReason): void {
    this.calls.push({ seq: ++this.#sequence.n, kind: 'gate', reason })
    this.isOpen = false
  }

  open(view: SessionView): void {
    this.calls.push({ seq: ++this.#sequence.n, kind: 'open', view })
    this.isOpen = true
  }

  lastGate(): { seq: number; reason?: GateReason } | undefined {
    return [...this.calls].reverse().find(call => call.kind === 'gate')
  }
}

export type World = { clock: FakeClock; server: FakeServer; net: Network; sequence: Sequence }

export function world(): World {
  const clock = new FakeClock()
  const server = new FakeServer(clock)
  const sequence = { n: 0 }
  return { clock, server, net: new Network(server, sequence), sequence }
}
