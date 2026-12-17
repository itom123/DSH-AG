// Original deterministic wire inputs for AG's public admission exports.
// No Host emulator, deduplication, pagination, extracted code or sender policy.
import assert from 'node:assert/strict'
import { admissionLedger, textDigest } from '../src/native/admission.mjs'
import { admissionRows, admissionText, persistAdmissions } from '../src/native/admission-store.mjs'

export const ID = '00000000-0000-4000-8000-000000000001'
export const OTHER = '00000000-0000-4000-8000-000000000002'
export const ADDRESS = Object.freeze({ kind: 'session', sessionId: 'A' })
export const parts = (text: string) => [{ type: 'text', text }]

/** One explicit recorded wire event; no receipt classification occurs here. */
export function message(seq: number, text = 'Write X', requestId = ID) {
  return {
    type: 'event',
    event: {
      seq, type: 'user/message', surfaceOp: 'append', sessionId: 'A',
      data: { id: 'message-1', source: { kind: 'user', rpcId: requestId }, content: parts(text) }
    }
  }
}
export const marker = (seq: number) => ({ type: 'event', event: { seq, type: 'turn/start', data: {} } })
export const page = (cursor: number, records: unknown[], hasMore = false) =>
  ({ ok: true, value: { cursor, records, hasMore } })

export type Request = {
  address: object; throughSeq?: number; beforeSeq?: number; maxMessages: number
}
type Step = {
  request: Request
  reply: unknown | ((signal?: AbortSignal) => Promise<unknown>)
}

/** Return fixed replies only after asserting each independently specified request. */
export function wire(steps: Step[], signal?: AbortSignal | 'capture') {
  let index = 0
  const calls: Request[] = []
  const signals: (AbortSignal | undefined)[] = []
  const remote = {
    async events(request: Request, actualSignal?: AbortSignal) {
      const step = steps[index++]
      assert.ok(step, 'unexpected events call')
      assert.deepEqual(request, step.request)
      assert.equal(request.address, step.request.address, 'address identity')
      if (signal === 'capture') {
        assert.ok(actualSignal instanceof AbortSignal)
        if (signals.length) assert.equal(actualSignal, signals[0], 'one mount uses one signal')
      } else assert.equal(actualSignal, signal, 'caller cancellation forwarded unchanged')
      signals.push(actualSignal)
      calls.push(structuredClone(request))
      return typeof step.reply === 'function' ? step.reply(actualSignal) : structuredClone(step.reply)
    },
    async prompt() { assert.fail('a passive history read attempted prompt replay') },
    async page() { assert.fail('removed remote.page entry was called') }
  }
  return { remote, calls, signals, done: () => assert.equal(index, steps.length, 'missing events calls') }
}

/** In-memory Storage input; persistence decisions are made by production code. */
export function area(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial))
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key)
  }
}
export function realm(storage = area(), bridge?: object) {
  return { storage, ledger: persistAdmissions(admissionLedger(), admissionRows, admissionText, storage, bridge) }
}
export const relaunch = (storage: ReturnType<typeof area>) => realm(area(Object.fromEntries(storage.map)))

/** Seed an earlier unknown send through the real ledger, without emulating a sender. */
export async function hold(ledger: ReturnType<typeof admissionLedger>, text = 'Write X', floor = 10) {
  const attempt = {
    requestId: ID, mode: 'queue', deduped: true, floor,
    digest: await textDigest(JSON.stringify(['queue', parts(text)])),
    draft: { text: await textDigest(text), attachments: [] }
  }
  assert.match(attempt.digest, /^[a-f0-9]{64}$/)
  assert.match(attempt.draft.text, /^[a-f0-9]{64}$/)
  ledger.begin('A', attempt)
  ledger.settle('A', attempt, 'unknown')
  return attempt
}

/** Minimal editor storage and notifications; never clears or classifies a receipt. */
export function composer(draft = 'Write X') {
  let snapshot = { draft, draftRev: 7, phase: 'plain', attachmentIds: [] as string[] }
  const listeners = new Set<() => void>()
  const input = {
    state: {
      getSnapshot: () => snapshot,
      subscribe(fn: () => void) { listeners.add(fn); return () => void listeners.delete(fn) }
    },
    setDraft(text: string) {
      snapshot = { ...snapshot, draft: text, draftRev: snapshot.draftRev + 1 }
      for (const fn of [...listeners]) fn()
    },
    removeAttachment() { return false }
  }
  return input
}

/** An externally controlled async reply, without timers or scheduling policy. */
export function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

/** Prompt transport spy; every call is recorded, with no Host deduplication. */
export function sender(reply: () => Promise<{ ok: boolean; error?: { code: string } }>) {
  const calls: { content: unknown; mode: string; signal: AbortSignal; requestId: string }[] = []
  const retired: string[] = []
  const session = {
    sessionId: 'A',
    getSnapshot: () => ({ subagent: null }),
    eventSource: { getSnapshot: () => ({ entries: [marker(10)] }) },
    beginSubmission: () => ({ requestId: OTHER, abandon: () => void retired.push(OTHER) }),
    async prompt(content: unknown, mode: string, signal: AbortSignal, requestId: string) {
      calls.push({ content, mode, signal, requestId })
      return reply()
    }
  }
  return { session, calls, retired }
}

/** Restore all realm globals even when an assertion fails. Run these suites serially. */
export function stage(t: { after: (fn: () => void) => void }, values: Record<string, unknown>) {
  for (const [key, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    })
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
}
