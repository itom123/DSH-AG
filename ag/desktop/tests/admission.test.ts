import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build, transform } from 'esbuild'

const script = '../scripts/workbench-ui.mjs'
const { admitOnce, continueOnce, supportEntries } = await import(script)
const native = '../src/native/admission.mjs'
const { admissionLedger, admissionView, deliveredIds, reconcileAdmissions, sameDraft, textDigest } =
  await import(native)
const recovery = '../src/native/recovery.mjs'
const { diagnostic } = await import(recovery)
const persisted = '../src/native/admission-store.mjs'
const { admissionKey, admissionRows, admissionText, persistAdmissions } = await import(persisted)
const installed = (path: string) =>
  readFile(new URL('../node_modules/@deepseek-ai/' + path, import.meta.url), 'utf8')

type Result = { ok: boolean; error?: { code: string } }
type Ledger = ReturnType<typeof admissionLedger>
type Step = 'slow' | 'drop' | 'lost' | 'gone' | 'fast' | 'refuse' | 'throw'
const DEADLINE = 40
const SLOW = 300

// The installed DSH Host, reduced to the facts admitOnce relies on (pinned
// below): caller cancellation is honoured only before admission begins,
// admission can take long, and an ordinary session admits a request ID at
// most once. A subagent continuation does not deduplicate.
function host(dedup = true) {
  const ids: string[] = [],
    texts: string[] = []
  const admitted = (id: string) => dedup && ids.includes(id)
  return {
    ids,
    texts,
    async prompt(id: string, text: string, signal: AbortSignal, admit: number) {
      signal.throwIfAborted()
      if (admitted(id)) return
      await pause(admit)
      if (admitted(id)) return
      ids.push(id)
      texts.push(text)
    }
  }
}

// The native client session and gateway transport: a failed receipt retires
// the echo, an accepted one or an Inbox echo settles it.
function chat(h: ReturnType<typeof host>, sessionId = 'A', subagent = false) {
  const settlements = new Map<string, { onAccept: () => void; onRetire: () => void }>()
  const settle = (id: string, accepted: boolean) => {
    const s = settlements.get(id)
    settlements.delete(id)
    if (accepted) s?.onAccept()
    else s?.onRetire()
  }
  const plan: Step[] = []
  const face = {
    sessionId,
    requests: [] as string[],
    signals: [] as AbortSignal[],
    getSnapshot: () => ({ subagent: subagent ? { address: { mode: 'continuable' } } : null }),
    next(...steps: Step[]) {
      plan.push(...steps)
    },
    beginSubmission(input: { onAccept: () => void; onRetire: () => void }) {
      const requestId = randomUUID()
      settlements.set(requestId, input)
      return { requestId, abandon: () => settle(requestId, false) }
    },
    async prompt(content: unknown, _mode: string, signal: AbortSignal, requestId: string): Promise<Result> {
      face.requests.push(requestId)
      face.signals.push(signal)
      const step = plan.shift() ?? 'fast'
      if (step === 'throw') throw new Error('transport closed')
      if (step === 'refuse') {
        settle(requestId, false)
        return { ok: false, error: { code: 'session/agent-busy' } }
      }
      const cancelled = new Promise<Result>(resolve => {
        const stop = () => resolve({ ok: false, error: { code: 'gateway/cancelled' } })
        if (signal.aborted) stop()
        else signal.addEventListener('abort', stop, { once: true })
      })
      const reached =
        step === 'drop'
          ? new Promise<Result>(() => {})
          : h.prompt(requestId, JSON.stringify(content), signal, step === 'slow' ? SLOW : 0).then(
              (): Result => {
                if (step === 'gone') return { ok: false, error: { code: 'gateway/carrier-lost' } }
                if (step !== 'lost') return { ok: true }
                // The Inbox echo wins, then the acknowledgement goes missing.
                settle(requestId, true)
                return { ok: false, error: { code: 'gateway/carrier-lost' } }
              },
              (): Result => ({ ok: false, error: { code: 'gateway/cancelled' } })
            )
      const result = await Promise.race([reached, cancelled])
      settle(requestId, result.ok)
      return result
    }
  }
  return face
}

// The native composer's public input face: editor revision, attachments and
// text. Writes follow SessionInput (setDraft, removeAttachment).
function composer(draft = 'hello', attachmentIds: string[] = []) {
  let snap = { draft, draftRev: 7, attachmentIds, phase: 'sending' }
  const listeners = new Set<() => void>()
  const released: string[] = []
  const input = {
    released,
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
    submit(mode: string) {
      input.submitted.push(mode)
    },
    focus() {}
  }
  return input
}

// ConversationController.sendSession around the patched call. "kept" means
// the composer keeps the draft for correction, "sent" clears it, "refused"
// is AG's explicit review before any Host call.
async function send(
  face: ReturnType<typeof chat>,
  text: string,
  ledger?: Ledger,
  options: { mode?: string; input?: ReturnType<typeof composer>; fresh?: boolean } = {}
) {
  const { mode = 'queue', input, fresh = false } = options
  const ownership = { accepted: false, retiredUnobserved: false }
  let echo = () => {}
  const acceptance = new Promise<undefined>(resolve => (echo = () => resolve(undefined)))
  const submission = face.beginSubmission({
    onAccept: () => {
      ownership.accepted = true
      echo()
    },
    onRetire: () => {
      if (!ownership.accepted) ownership.retiredUnobserved = true
    }
  })
  const content = [{ type: 'text', text }]
  const call: Promise<Result> = fresh
    ? face.prompt(content, mode, AbortSignal.timeout(DEADLINE), submission.requestId)
    : admitOnce(face, content, mode, undefined, submission, ownership, () => input, ledger, DEADLINE)
  const result = await Promise.race([call, acceptance])
  // The receipt settles the ledger even when the Inbox echo won the race.
  await call.catch(() => {})
  if (result !== undefined && !result.ok)
    return result.error?.code === 'ag/admission-unconfirmed' ? 'refused' : 'kept'
  return 'sent'
}
const landed = async (h: ReturnType<typeof host>, count: number) => {
  for (let i = 0; i < 50 && h.ids.length < count; i++) await pause(10)
  assert.equal(h.ids.length, count)
}
type Tracked = {
  requestId: string
  digest: string
  deduped: boolean
  released: boolean
  checked: boolean
  floor: number
  draft: { input?: WeakRef<object>; rev: number; attachments: string[]; text: string }
}
const records = (ledger: Ledger, id = 'A'): Tracked[] => ledger.snapshot(id).records

test('installed Host admits after its caller gives up and admits a request ID once', async () => {
  const index = await installed('dsh-api-session-controller/src/index.ts')
  const remote = index.slice(
    index.indexOf("@Remote('prompt')"),
    index.indexOf('return this.commands.prompt(request, source)')
  )
  // The abort is checked once at entry and never handed to admission.
  assert.equal(remote.match(/\bsignal\b/g)?.length, 2)
  assert.match(remote, /signal\.throwIfAborted\(\)/)
  // The durable message carries the caller's request ID (late reconciliation).
  assert.match(remote, /rpcId: request\.requestId/)
  const commands = await installed('dsh-api-session-controller/src/commands.ts')
  const admission = commands.slice(
    commands.indexOf('async prompt(request: SessionPromptRequest, source: MessageSource)'),
    commands.indexOf('private hasPromptRequest(')
  )
  const check = 'if (this.hasPromptRequest(agent.session, request.requestId)) return { accepted: true }'
  assert.ok(admission.split(check).length - 1 >= 3)
  // The last check and the commit share one synchronous step.
  const commit = admission.indexOf('agent.followup(message)')
  assert.doesNotMatch(admission.slice(admission.lastIndexOf(check, commit), commit), /\bawait\b/)
  // followup splices the Inbox and appends that event to the log at once.
  const loop = await installed('dsh-agent-loop/src/inbox.ts')
  assert.match(loop, /const event = this\.session\.append\('agent\/inbox\/spliced', splice\)/)
})

test('installed subagent continuations keep the request ID but never deduplicate it', async () => {
  const index = await installed('dsh-subagent/src/index.ts')
  const prompt = index.slice(
    index.indexOf("@Remote({ name: 'prompt'"),
    index.indexOf("@Remote({ name: 'interruptByUser'")
  )
  assert.match(prompt, /rpcId: request\.requestId/)
  assert.doesNotMatch(prompt, /hasPromptRequest|requestId\)\)/)
  assert.match(prompt, /deliverPrompt\(\s*childSessionId,\s*content,\s*\{ source, signal, delivery \}/)
  // The client routes a session with a subagent address there.
  const client = await installed('dsh-api-session-controller/src/client/sessions/session.ts')
  assert.match(client, /this\.remote\.subagents\.prompt\(\{\s*requestId: requestId \?\? randomUUID\(\)/)
})

test('a late durable acceptance plus a resend under a fresh ID is a duplicate', async () => {
  const h = host()
  const face = chat(h)
  face.next('slow')
  assert.equal(await send(face, 'hello', undefined, { fresh: true }), 'kept')
  await landed(h, 1)
  assert.equal(await send(face, 'hello', undefined, { fresh: true }), 'sent')
  assert.equal(h.texts.length, 2)
})

test('same: after a late durable acceptance the unchanged resend stays one message', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  face.next('slow')
  assert.equal(await send(face, 'hello', ledger), 'kept')
  assert.equal(records(ledger).length, 1)
  await landed(h, 1)
  assert.equal(await send(face, 'hello', ledger), 'sent')
  await pause(SLOW)
  assert.equal(h.ids.length, 1)
  assert.deepEqual(face.requests, [h.ids[0], h.ids[0]])
  assert.equal(records(ledger).length, 0)
})

test('a resend while the first admission is still running stays one message', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  face.next('slow', 'slow')
  assert.equal(await send(face, 'hello', ledger), 'kept')
  assert.equal(h.ids.length, 0)
  assert.equal(await send(face, 'hello', ledger), 'kept')
  await landed(h, 1)
  await pause(SLOW)
  assert.equal(h.ids.length, 1)
  assert.equal(await send(face, 'hello', ledger), 'sent')
  assert.equal(new Set(face.requests).size, 1)
  assert.equal(h.ids.length, 1)
})

test('edited: text, attachment or mode changes wait for explicit review while admission is unknown', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  face.next('slow')
  assert.equal(await send(face, 'Write X', ledger), 'kept')
  // F9: the user edits before the 20-second admission lands. Nothing reaches
  // the Host and the draft stays in the composer for review.
  assert.equal(await send(face, 'Write X, briefly', ledger), 'refused')
  assert.equal(await send(face, 'Write X', ledger, { mode: 'steer' }), 'refused')
  assert.deepEqual(ledger.snapshot('A').review, { mode: 'steer', kind: 'prompt' })
  assert.equal(face.requests.length, 1)
  const attachment = [
    { type: 'file', receiptId: 'r1' },
    { type: 'text', text: 'Write X' }
  ]
  const submission = face.beginSubmission({ onAccept() {}, onRetire() {} })
  const refused = await admitOnce(face, attachment, 'queue', undefined, submission, {}, undefined, ledger)
  assert.equal(refused.error.code, 'ag/admission-unconfirmed')
  assert.equal(face.requests.length, 1)
  await landed(h, 1)
  await pause(SLOW)
  assert.equal(h.ids.length, 1)
  // An explicit review accepts a separate message; the earlier ID is kept.
  ledger.release('A')
  assert.equal(ledger.snapshot('A').review, undefined)
  assert.equal(await send(face, 'Write X, briefly', ledger), 'sent')
  assert.equal(h.ids.length, 2)
  assert.notEqual(face.requests.at(-1), face.requests[0])
  assert.equal(records(ledger).length, 1)
  // Never one ID for different content: only the unchanged prompt reuses it.
  assert.equal(await send(face, 'Write X', ledger), 'sent')
  assert.equal(face.requests.at(-1), face.requests[0])
  assert.equal(h.ids.length, 2)
  assert.equal(records(ledger).length, 0)
})

test('never-delivered: a dropped prompt is resent once under its ID, also after a check', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  face.next('drop')
  assert.equal(await send(face, 'hello', ledger), 'kept')
  await pause(SLOW)
  assert.equal(h.ids.length, 0)
  assert.equal(admissionView(ledger.snapshot('A'), 'plain').held, true)
  ledger.check('A')
  assert.equal(admissionView(ledger.snapshot('A'), 'plain').held, false)
  // A changed draft still needs review after the check.
  assert.equal(await send(face, 'hello again', ledger), 'refused')
  assert.equal(await send(face, 'hello', ledger), 'sent')
  assert.equal(h.ids.length, 1)
  assert.deepEqual(face.requests, [h.ids[0], h.ids[0]])
  // Acknowledged: a later identical message is a new one.
  assert.equal(await send(face, 'hello', ledger), 'sent')
  assert.equal(h.ids.length, 2)
})

test('queued/Inbox: an Inbox acceptance before a lost receipt tracks nothing', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  face.next('lost')
  assert.equal(await send(face, 'yes', ledger), 'sent')
  assert.equal(records(ledger).length, 0)
  assert.equal(await send(face, 'yes', ledger), 'sent')
  assert.equal(h.ids.length, 2)
})

test('unrelated acknowledgements and other sessions never forget an unconfirmed prompt', async () => {
  const h = host()
  const a = chat(h, 'A'),
    b = chat(h, 'B')
  const ledger = admissionLedger()
  a.next('slow')
  b.next('drop')
  assert.equal(await send(a, 'first', ledger), 'kept')
  assert.equal(await send(b, 'other', ledger), 'kept')
  // An acknowledged prompt in another session changes nothing here.
  assert.equal(await send(chat(h, 'C'), 'third', ledger), 'sent')
  assert.equal(records(ledger, 'A').length, 1)
  assert.equal(records(ledger, 'B').length, 1)
  // After an explicit review A acknowledges a different prompt. The earlier
  // ID is still reused for the unchanged first prompt.
  ledger.release('A')
  assert.equal(await send(a, 'second', ledger), 'sent')
  assert.equal(records(ledger, 'A').length, 1)
  await landed(h, 3)
  assert.equal(await send(a, 'first', ledger), 'sent')
  assert.equal(a.requests.at(-1), a.requests[0])
  assert.deepEqual(h.texts.filter(t => t.includes('first')).length, 1)
  assert.equal(await send(b, 'other', ledger), 'sent')
  assert.equal(b.requests[1], b.requests[0])
})

test('a Host refusal is definite, a transport failure is unconfirmed', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  face.next('refuse')
  assert.equal(await send(face, 'one', ledger), 'kept')
  assert.equal(records(ledger).length, 0)
  face.next('throw')
  await assert.rejects(
    admitOnce(
      face,
      [{ type: 'text', text: 'two' }],
      'queue',
      undefined,
      face.beginSubmission({ onAccept() {}, onRetire() {} }),
      {},
      undefined,
      ledger,
      DEADLINE
    ),
    /transport closed/
  )
  assert.equal(records(ledger).length, 1)
  // A refused retry under the same ID keeps the earlier attempt tracked.
  face.next('refuse')
  assert.equal(await send(face, 'two', ledger), 'kept')
  assert.equal(records(ledger).length, 1)
  assert.equal(face.requests[2], face.requests[1])
})

test('subagent continuations never reuse an ID: every resend needs explicit review', async () => {
  const h = host(false)
  const face = chat(h, 'child', true)
  const ledger = admissionLedger()
  face.next('gone')
  assert.equal(await send(face, 'go on', ledger), 'kept')
  assert.equal(h.ids.length, 1)
  assert.equal(records(ledger, 'child')[0].deduped, false)
  assert.equal(admissionView(ledger.snapshot('child'), 'plain').resend, undefined)
  assert.equal(await send(face, 'go on', ledger), 'refused')
  assert.equal(face.requests.length, 1)
  ledger.release('child')
  assert.equal(await send(face, 'go on', ledger), 'sent')
  assert.notEqual(face.requests[1], face.requests[0])
  assert.equal(h.ids.length, 2)
})

test('Continue generating waits for explicit review while a prompt is unconfirmed', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  face.next('drop')
  assert.equal(await send(face, 'hello', ledger), 'kept')
  const calls: unknown[][] = []
  const session = {
    sessionId: 'A',
    prompt: async (...args: unknown[]) => {
      calls.push(args)
      return { ok: true }
    }
  }
  const refused = await continueOnce(session, 'queue', undefined, ledger)
  assert.equal(refused.error.code, 'ag/admission-unconfirmed')
  assert.deepEqual(ledger.snapshot('A').review, { mode: 'queue', kind: 'continue' })
  assert.equal(calls.length, 0)
  ledger.release('A')
  assert.deepEqual(await continueOnce(session, 'queue', undefined, ledger), { ok: true })
  assert.deepEqual(calls[0].slice(0, 2), [[], 'queue'])
  assert.equal((calls[0][2] as AbortSignal).aborted, false)
  assert.equal(String(continueOnce).match(/ms = 15000/)?.length, 1)
})

test('late reconciliation reads request IDs from history, Inbox insertions and the live Inbox', () => {
  const user = (rpcId: unknown) => ({ source: { kind: 'user', rpcId } })
  const seen = deliveredIds(
    [
      { type: 'event', event: { type: 'user/message', data: user('m1') } },
      { type: 'event', event: { type: 'agent/inbox/spliced', data: { inserted: [user('q1'), user(5)] } } },
      { type: 'transient', event: { type: 'assistant/live-chunk', data: {} } },
      { type: 'event', event: { type: 'user/message', data: { source: { kind: 'subagent' } } } }
    ],
    { 'next-turn': [user('t1')], 'next-step': [user('s1')] }
  )
  assert.deepEqual([...seen].sort(), ['m1', 'q1', 's1', 't1'])
  assert.equal(deliveredIds().size, 0)
})

function stream() {
  let snap = { entries: [] as unknown[], change: { kind: 'replace', entries: [] as unknown[] }, revision: 0 }
  const listeners = new Set<() => void>()
  const subscribe = (fn: () => void) => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  return {
    listeners,
    eventSource: { getSnapshot: () => snap, subscribe },
    append(entry: unknown) {
      snap = { entries: [...snap.entries, entry], change: { kind: 'append', entries: [entry] }, revision: 1 }
      for (const fn of [...listeners]) fn()
    }
  }
}
// Positive controls carry an actual durable sequence and the sent wire
// text. An ID by itself is insufficient evidence to clear an editor.
const admitted = (rpcId: string, text = 'Write X') => ({
  type: 'event',
  event: {
    type: 'user/message',
    seq: 4,
    data: { source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] }
  }
})

test('a late admission clears only the unchanged draft, also after a switch away and back', async () => {
  const h = host()
  const face = chat(h)
  const ledger = admissionLedger()
  const input = composer('Write X', ['a1'])
  face.next('slow')
  assert.equal(await send(face, 'Write X', ledger, { input }), 'kept')
  input.set({ phase: 'plain' })
  const [record] = records(ledger)
  assert.equal(record.draft.rev, 7)
  assert.equal(record.draft.text, await textDigest('Write X'))
  // Switch away: the dock unmounts, the ledger keeps holding.
  const s = stream()
  const notices: string[] = []
  const released: string[] = []
  const mount = () =>
    reconcileAdmissions({
      ledger,
      id: 'A',
      input,
      eventSource: s.eventSource,
      inbox: undefined,
      conversation: { releaseDraftAttachment: (x: string) => released.push(x) },
      notify: (x: string) => notices.push(x)
    })
  mount()()
  assert.equal(s.listeners.size, 0)
  await landed(h, 1)
  s.append(admitted(record.requestId))
  assert.equal(admissionView(ledger.snapshot('A'), 'plain').held, true)
  // Return: the dock reconciles what arrived while it was away.
  const off = mount()
  for (let i = 0; i < 20 && !notices.length; i++) await pause(5)
  off()
  assert.deepEqual(notices, ['delivered'])
  assert.deepEqual(released, ['a1'])
  assert.equal(input.state.getSnapshot().draft, '')
  assert.equal(records(ledger).length, 0)
})

test('clear: an edited, busy or attachment-losing draft is never cleared on late delivery', async () => {
  const state = composer('Write X')
  const draft = {
    input: new WeakRef(state.state),
    rev: 7,
    attachments: [],
    text: await textDigest('Write X')
  }
  const now = (next: object) => ({ ...state.state.getSnapshot(), phase: 'plain', ...next })
  assert.equal(await sameDraft(draft, state.state, now({})), true)
  assert.equal(await sameDraft(draft, state.state, now({ phase: 'sending' })), false)
  assert.equal(await sameDraft(draft, state.state, now({ draftRev: 8, draft: 'Write X!' })), false)
  // Re-typing identical words is a new edit, even when the digest matches.
  assert.equal(await sameDraft(draft, state.state, now({ draftRev: 9 })), false)
  // A rebuilt input after a session switch restores text, never attachments.
  const rebuilt = composer('Write X')
  assert.equal(
    await sameDraft(draft, rebuilt.state, { ...rebuilt.state.getSnapshot(), phase: 'plain' }),
    true
  )
  const files = { ...draft, attachments: ['a1'] }
  assert.equal(
    await sameDraft(files, rebuilt.state, { ...rebuilt.state.getSnapshot(), phase: 'plain' }),
    false
  )
  assert.equal(await sameDraft(undefined, state.state, now({})), false)

  // A draft edited after an explicit release stays as typed.
  const ledger = admissionLedger()
  const face = chat(host())
  const input = composer('Write X')
  face.next('slow')
  assert.equal(await send(face, 'Write X', ledger, { input }), 'kept')
  ledger.release('A')
  input.set({ phase: 'plain', draft: 'Something else', draftRev: 8 })
  const s = stream()
  const notices: string[] = []
  const off = reconcileAdmissions({
    ledger,
    id: 'A',
    input,
    eventSource: s.eventSource,
    inbox: undefined,
    conversation: undefined,
    notify: (x: string) => notices.push(x)
  })
  s.append(admitted(records(ledger)[0].requestId))
  for (let i = 0; i < 20 && !notices.length; i++) await pause(5)
  off()
  assert.deepEqual(notices, ['late'])
  assert.equal(input.state.getSnapshot().draft, 'Something else')
})

test('a late clear survives an Inbox republish and an unmount, never a concurrent edit', async () => {
  const run = async (between: (input: ReturnType<typeof composer>, off: () => void) => void) => {
    const ledger = admissionLedger()
    const face = chat(host())
    face.next('drop')
    const sent = composer('Write X')
    assert.equal(await send(face, 'Write X', ledger, { input: sent }), 'kept')
    // The session's input was rebuilt (switch away): only the text digest matches.
    const input = composer('Write X')
    input.set({ phase: 'plain' })
    const s = stream()
    const notices: string[] = []
    const off = reconcileAdmissions({
      ledger,
      id: 'A',
      input,
      eventSource: s.eventSource,
      inbox: undefined,
      conversation: undefined,
      notify: (x: string) => notices.push(x)
    })
    s.append(admitted(records(ledger)[0].requestId))
    between(input, off)
    for (let i = 0; i < 20 && input.state.getSnapshot().draft === 'Write X'; i++) await pause(5)
    await pause(20)
    off()
    return { draft: input.state.getSnapshot().draft, notices, left: records(ledger).length }
  }
  // The input store republishes (an Inbox row) while the digest is computed.
  assert.deepEqual(await run(input => queueMicrotask(() => input.set({}))), {
    draft: '',
    notices: ['delivered'],
    left: 0
  })
  // The dock unmounts meanwhile: the data still settles, silently.
  assert.deepEqual(await run((_, off) => off()), { draft: '', notices: [], left: 0 })
  // The user types meanwhile: the draft stays as typed.
  assert.deepEqual(
    await run(input => queueMicrotask(() => input.set({ draft: 'Write X and Y', draftRev: 99 }))),
    { draft: 'Write X and Y', notices: ['late'], left: 0 }
  )
})

test('a queued late admission settles from the live Inbox', async () => {
  const ledger = admissionLedger()
  const face = chat(host())
  face.next('drop')
  const input = composer('later')
  assert.equal(await send(face, 'later', ledger, { input }), 'kept')
  input.set({ phase: 'plain' })
  const rpcId = records(ledger)[0].requestId
  let rows: unknown[] = []
  const listeners = new Set<() => void>()
  const inbox = {
    getSnapshot: () => ({ 'next-turn': rows, 'next-step': [] }),
    subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn))
  }
  const notices: string[] = []
  const off = reconcileAdmissions({
    ledger,
    id: 'A',
    input,
    eventSource: stream().eventSource,
    inbox,
    conversation: undefined,
    notify: (x: string) => notices.push(x)
  })
  rows = [admitted(rpcId, 'later').event.data]
  for (const fn of listeners) fn()
  for (let i = 0; i < 20 && !notices.length; i++) await pause(5)
  off()
  assert.deepEqual(notices, ['received'])
  assert.equal(records(ledger).length, 0)
  assert.equal(listeners.size, 0)
})

test('review, release, dismiss and session removal are explicit and scoped', () => {
  const ledger = admissionLedger()
  let notified = 0
  const off = ledger.subscribe(() => notified++)
  const attempt = { requestId: 'r1', digest: 'd1', mode: 'queue', deduped: true }
  ledger.settle('A', attempt, 'unknown')
  const first = ledger.snapshot('A')
  assert.equal(ledger.snapshot('A'), first)
  assert.equal(Object.isFrozen(first.records[0]), true)
  assert.deepEqual(ledger.plan('B', 'd2', true, 'queue'), {})
  assert.deepEqual(ledger.plan('A', 'd1', true, 'queue'), { requestId: 'r1' })
  assert.deepEqual(ledger.plan('A', 'd2', true, 'queue'), { refuse: true })
  ledger.dismiss('A')
  assert.equal(ledger.snapshot('A').review, undefined)
  assert.equal(ledger.snapshot('A').records.length, 1)
  ledger.release('A')
  assert.deepEqual(ledger.plan('A', 'd2', true, 'queue'), {})
  assert.equal(admissionView(ledger.snapshot('A'), 'plain').held, false)
  // A release survives a failed resend of the same prompt.
  ledger.settle('A', attempt, 'unknown')
  assert.equal(ledger.snapshot('A').records[0].released, true)
  ledger.settle('A', attempt, 'refused')
  assert.equal(ledger.snapshot('A').records.length, 1)
  ledger.forget('A')
  assert.equal(ledger.snapshot('A').records.length, 0)
  ledger.forget('A')
  off()
  const count = notified
  ledger.settle('A', attempt, 'unknown')
  assert.equal(notified, count)
})

test('bounded: eight prompts per session, 64 sessions, only released ones ever evicted', () => {
  const ledger = admissionLedger()
  const put = (id: string, n: number) =>
    ledger.settle(id, { requestId: id + n, digest: id + n, mode: 'queue', deduped: true }, 'unknown')
  for (let n = 0; n < 3; n++) put('A', n)
  ledger.release('A')
  for (let n = 3; n < 10; n++) put('A', n)
  assert.deepEqual(
    records(ledger).map(r => r.requestId),
    ['A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9']
  )
  put('S0', 0)
  ledger.release('S0')
  for (let n = 1; n < 64; n++) put('S' + n, 0)
  assert.equal(records(ledger, 'A').length, 8)
  assert.equal(records(ledger, 'S0').length, 0)
  // Before: the 65th session silently evicted A's unconfirmed records, so a
  // different prompt in A went out without review. Now nothing unconfirmed
  // gives way, and a new tracked prompt is refused before the Host instead.
  assert.deepEqual(ledger.plan('S64', 'd', true, 'queue'), { refuse: true })
  assert.deepEqual(ledger.snapshot('S64').review, { mode: 'queue', kind: 'full' })
  put('S64', 0)
  assert.equal(records(ledger, 'A').length, 8)
  assert.equal(records(ledger, 'S1').length, 1)
  assert.equal(records(ledger, 'S64').length, 1)
  assert.deepEqual(ledger.plan('A', 'other', true, 'queue'), { refuse: true })
})

test('only request IDs, digests and revision numbers are kept, never text or bytes', async () => {
  const ledger = admissionLedger()
  const face = chat(host())
  face.next('drop')
  const secret = 'Account synthetic-customer-4417 password hunter2'
  const input = composer(secret, ['file-1'])
  assert.equal(await send(face, secret, ledger, { input }), 'kept')
  const [record] = records(ledger)
  const kept = JSON.stringify({ ...record, draft: { ...record.draft, input: undefined } })
  assert.doesNotMatch(kept, /hunter2|synthetic-customer-4417/)
  assert.match(record.digest, /^[0-9a-f]{64}$/)
  assert.match(record.draft.text, /^[0-9a-f]{64}$/)
  // The local diagnostic ring takes categories and counts only.
  assert.deepEqual(
    diagnostic({ admission: 'held', unconfirmed: 2, state: 'review', request: record.requestId }),
    { admission: 'held', unconfirmed: 2, state: 'review' }
  )
  assert.deepEqual(diagnostic({ admission: secret, unconfirmed: secret }), {})
})

test('an unavailable digest never retains plaintext or permits an ambiguous resend', async t => {
  t.mock.method(crypto.subtle, 'digest', async () => {
    throw new Error('WebCrypto unavailable')
  })
  const ledger = admissionLedger()
  const face = chat(host())
  face.next('drop')
  const text = 'synthetic unconfirmed message'
  const input = composer(text)
  assert.equal(await send(face, text, ledger, { input }), 'kept')
  const [record] = records(ledger)
  assert.equal(record.digest, undefined)
  assert.equal(record.draft.text, undefined)
  assert.equal(record.deduped, false)
  assert.equal(await textDigest(text), undefined)
  assert.deepEqual(ledger.plan('A', undefined, true, 'queue'), { refuse: true })
})

test('the receipt bound stays 15 seconds and still follows the caller', async () => {
  const face = chat(host())
  face.next('drop')
  const caller = new AbortController()
  const submission = face.beginSubmission({ onAccept() {}, onRetire() {} })
  const pending = admitOnce(
    face,
    [{ type: 'text', text: 'a' }],
    'queue',
    caller.signal,
    submission,
    {},
    undefined,
    admissionLedger()
  )
  for (let i = 0; i < 20 && !face.signals.length; i++) await pause(1)
  assert.equal(face.signals[0].aborted, false)
  caller.abort()
  assert.equal((await pending).error.code, 'gateway/cancelled')
  const source = String(admitOnce)
  assert.match(source, /ms = 15000\s*\)/)
  assert.match(source, /AbortSignal\.any\(\[signal, AbortSignal\.timeout\(ms\)\]\.filter\(Boolean\)\)/)
})

test('the staged conversation client shares one ledger and keeps both 15-second receipts', async () => {
  const entry = supportEntries((text: string, match: string, updated: string, count = 1) => {
    assert.equal(text.split(match).length - 1, count, match)
    return text.split(match).join(updated)
  }).find(([name]: [string]) => name === 'dsh-client-ui-conversation')
  const original = await installed('dsh-client-ui-conversation/lib/client.js')
  assert.equal(createHash('sha256').update(original).digest('hex'), entry[1])
  const staged: string = entry[2](original)
  assert.equal(staged.split('session.prompt(content,mode,signal,submission.requestId)').length, 1)
  assert.equal(staged.split('session.prompt([],mode,signal)').length, 1)
  const args =
    '(session,content,mode,signal,submission,ownership,()=>this.input.for(this.ctx.get("sessions").scope(session.sessionId)),globalThis.__agAdmissions??=('
  const call = staged.indexOf(args)
  assert.equal(staged.split(args).length, 2)
  assert.equal(staged.split('(async function admitOnce(').length, 2)
  assert.equal(staged.split('(function continueOnce(').length, 2)
  assert.equal(staged.split('(session,mode,signal,globalThis.__agAdmissions??=(').length, 2)
  assert.equal(staged.split('function admissionLedger(').length, 3)
  // The same sendSession body declares the ownership and submission it
  // passes, and the composer reader is an arrow inside that method.
  const method = staged.lastIndexOf('async sendSession(session,text,attachmentIds,mode,signal,accept){', call)
  const body = staged.lastIndexOf('const ownership={accepted:false,retiredUnobserved:false};', call)
  const begin = staged.indexOf('const submission=session.beginSubmission(', body)
  const inlined = staged.lastIndexOf('(async function admitOnce(', call)
  assert.equal(staged.split('const ownership=').length, 2)
  assert.ok(method > -1 && body > method && begin > body && inlined > begin && inlined < call)
  assert.doesNotMatch(staged.slice(method, inlined), /\bfunction\b/)
  // The empty continuation keeps its 15-second bound inside continueOnce.
  assert.match(
    String(continueOnce),
    /AbortSignal\.any\(\[signal, AbortSignal\.timeout\(ms\)\]\.filter\(Boolean\)\)/
  )
  await transform(staged, { loader: 'js', format: 'esm' })
  // Both staged copies of the ledger factory build the same working ledger.
  const factory = new Function('return (' + String(admissionLedger) + ')')()
  const copy = factory()
  copy.settle('A', { requestId: 'r', digest: 'd', mode: 'queue', deduped: true }, 'unknown')
  assert.deepEqual(copy.plan('A', 'd', true, 'queue'), { requestId: 'r' })
})

// ---- the recovery dock (src/native/recovery.jsx) on a minimal hook runtime

async function dock() {
  const out = await build({
    entryPoints: [fileURLToPath(new URL('../src/native/recovery.jsx', import.meta.url))],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'neutral',
    jsxFactory: 'h',
    jsxFragment: 'React.Fragment',
    logLevel: 'silent'
  })
  const code = out.outputFiles[0].text
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

type Node = { type: unknown; props: Record<string, unknown> & { children?: unknown[] } }
function runtime() {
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
      if (!(i in slots)) slots[i] = init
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
  let tree: Node | null = null
  let view: () => Node | null = () => null
  const render = () => {
    for (let pass = 0; pass < 20; pass++) {
      dirty = false
      cursor = 0
      tree = view()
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
const textOf = (node: unknown): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : node && typeof node === 'object' && 'props' in node
      ? ((node as Node).props.children ?? []).map(textOf).join('')
      : ''
function buttons(node: unknown, found: Node[] = []): Node[] {
  if (!node || typeof node !== 'object' || !('props' in node)) return found
  if ((node as Node).type === 'button') found.push(node as Node)
  for (const child of (node as Node).props.children ?? []) buttons(child, found)
  return found
}
const press = (tree: unknown, label: string) => {
  const button = buttons(tree).find(b => textOf(b) === label)
  assert.ok(button, label + ' in ' + buttons(tree).map(textOf).join(' | '))
  ;(button.props.onClick as () => void)()
}

// A browser-like global stage for one dock test. Unmount before restoring.
function stageDock(t: { after: (fn: () => void) => void }) {
  const stage = globalThis as Record<string, unknown>
  const saved = ['document', 'CSS', 'requestAnimationFrame', '__agAdmissions'].map(k => [k, stage[k]])
  const mounted: { unmount: () => void }[] = []
  t.after(() => {
    for (const r of mounted) r.unmount()
    for (const [k, v] of saved) stage[k as string] = v
  })
  stage.document = {
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
    hidden: false,
    activeElement: null
  }
  stage.CSS = { escape: (x: string) => x }
  stage.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0)
  const ledger = admissionLedger()
  stage.__agAdmissions = ledger
  return {
    ledger,
    runtime() {
      const r = runtime()
      mounted.push(r)
      return r
    }
  }
}

test('the recovery dock holds, resends under the same ID, reviews and reports a late delivery', async t => {
  const { recoveryControls } = await dock()
  const { ledger, runtime: fresh } = stageDock(t)
  const store = (value: unknown) => {
    const listeners = new Set<() => void>()
    return {
      value,
      getSnapshot: () => value,
      set(next: unknown) {
        value = next
        for (const fn of [...listeners]) fn()
      },
      subscribe(fn: () => void) {
        listeners.add(fn)
        return () => listeners.delete(fn)
      }
    }
  }
  const input = composer('Write X')
  input.set({ phase: 'plain' })
  const sessionState = store({
    running: false,
    pendingSubmissions: [],
    awaitingFirstTurn: false,
    openState: 'open',
    promptError: null,
    removed: false
  })
  const faces = new Map<string, ReturnType<typeof store>>()
  const session = {
    ...sessionState,
    projections: { faceOf: (key: string) => (faces.get(key) ?? faces.set(key, store(undefined)).get(key))! }
  }
  const events = stream()
  const binding = { session, eventSource: events.eventSource, sessionId: 'A' }
  const blocks = new Map<string, ReturnType<typeof store>>()
  const blockFor = (id: string) => blocks.get(id) ?? blocks.set(id, store(undefined)).get(id)!
  const connection = { state: store('connected'), generation: store({ id: 1 }), reconnect() {} }
  const scope = {
    get: () => connection,
    uiSession: { pendingInteractions: store(new Map()) },
    sessions: { binding: () => binding },
    conversation: {
      blocks: { storeFor: blockFor, set: (id: string, block: unknown) => blockFor(id).set(block) },
      releaseDraftAttachment() {}
    },
    remote: {
      session: {
        list: async () => ({ ok: true, value: { items: [{ sessionId: 'A', running: false }] } }),
        projections: async () => ({
          ok: true,
          value: { kind: 'sequenced', values: { inbox: {} }, asOfSeq: -1 }
        })
      }
    }
  }
  const health: unknown[] = []
  const r = fresh()
  const { Recovery } = recoveryControls(
    r.React,
    scope,
    { health: (x: unknown) => health.push(x) },
    () => null,
    () => input,
    () => undefined
  )
  const Monitor = () => {
    const node = Recovery({ agSession: 'A' }) as Node
    return (node.type as (p: unknown) => Node | null)(node.props)
  }
  // Nothing tracked: no dock.
  assert.equal(r.mount(Monitor), null)
  // An unconfirmed receipt: the draft is held and offers a same-ID resend.
  ledger.settle(
    'A',
    {
      requestId: 'r1',
      digest: await textDigest(JSON.stringify(['steer', admitted('r1').event.data.content])),
      mode: 'steer',
      deduped: true,
      draft: { input: new WeakRef(input.state), rev: 7, attachments: [], text: await textDigest('Write X') }
    },
    'unknown'
  )
  let tree = r.render()
  assert.equal(textOf(buttons(tree)[0]), '重新连接')
  assert.match(textOf(tree), /发送结果未确认。请先核对会话，不会自动重发。/)
  assert.deepEqual(blockFor('A').getSnapshot(), { reason: '发送结果未确认。请先核对会话，不会自动重发。' })
  assert.deepEqual(buttons(tree).map(textOf), ['重新连接', '核对会话', '原样重发', '另发新消息…'])
  press(tree, '原样重发')
  assert.deepEqual(input.submitted, ['steer'])
  // Remount (switch away and back): still held, nothing replayed.
  r.unmount()
  assert.equal(blockFor('A').getSnapshot(), undefined)
  const again = fresh()
  const remounted = recoveryControls(
    again.React,
    scope,
    { health() {} },
    () => null,
    () => input,
    () => undefined
  )
  const Again = () => {
    const node = remounted.Recovery({ agSession: 'A' }) as Node
    return (node.type as (p: unknown) => Node | null)(node.props)
  }
  tree = again.mount(Again)
  assert.ok(blockFor('A').getSnapshot())
  assert.deepEqual(input.submitted, ['steer'])
  // "Send something else" asks first, then unlocks without sending.
  press(tree, '另发新消息…')
  tree = again.render()
  assert.match(textOf(tree), /上一条消息仍可能送达/)
  press(tree, '取消')
  tree = again.render()
  assert.ok(blockFor('A').getSnapshot())
  press(tree, '另发新消息…')
  press(again.render(), '解除并编辑')
  tree = again.render()
  assert.equal(blockFor('A').getSnapshot(), undefined)
  assert.equal(records(ledger)[0].released, true)
  assert.deepEqual(input.submitted, ['steer'])
  // A different prompt refused by the seam: review, then send as new.
  ledger.settle('A', { requestId: 'r2', digest: 'd2', mode: 'queue', deduped: true }, 'unknown')
  ledger.check('A')
  assert.deepEqual(ledger.plan('A', 'd3', true, 'queue'), { refuse: true })
  tree = again.render()
  assert.equal(blockFor('A').getSnapshot(), undefined)
  press(tree, '作为新消息发送')
  assert.deepEqual(input.submitted, ['steer', 'queue'])
  assert.equal(
    records(ledger).every(x => x.released),
    true
  )
  // Late delivery of the first prompt clears its unchanged draft.
  events.append(admitted('r1'))
  for (let i = 0; i < 20 && input.state.getSnapshot().draft; i++) await pause(5)
  tree = again.render()
  assert.equal(input.state.getSnapshot().draft, '')
  assert.match(textOf(tree), /会话记录中已有之前的消息，输入框中的原文已移除。/)
  assert.deepEqual(
    records(ledger).map(x => x.requestId),
    ['r2']
  )
})

test('checking an idle session hands the draft back but keeps the review for other prompts', async t => {
  const { recoveryControls } = await dock()
  const { ledger, runtime: fresh } = stageDock(t)
  const plain = (value: unknown) => ({ getSnapshot: () => value, subscribe: () => () => {} })
  const input = composer('hello')
  input.set({ phase: 'plain' })
  // DSH keeps one block store per session (identity-stable).
  const blocks = new Map<string, unknown>()
  const listeners = new Set<() => void>()
  const blockStore = {
    getSnapshot: () => blocks.get('A'),
    subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn))
  }
  const idle = {
    running: false,
    pendingSubmissions: [],
    awaitingFirstTurn: false,
    openState: 'open',
    promptError: null,
    removed: false
  }
  const face = plain(undefined)
  const binding = {
    sessionId: 'A',
    session: { getSnapshot: () => idle, subscribe: () => () => {}, projections: { faceOf: () => face } },
    eventSource: stream().eventSource
  }
  const connection = { state: plain('connected'), generation: plain({ id: 1 }), reconnect() {} }
  const scope = {
    get: () => connection,
    uiSession: { pendingInteractions: plain(new Map()) },
    sessions: { binding: () => binding },
    conversation: {
      blocks: {
        storeFor: () => blockStore,
        set: (id: string, block: unknown) => {
          blocks.set(id, block)
          for (const fn of [...listeners]) fn()
        }
      }
    },
    remote: {
      session: {
        list: async () => ({ ok: true, value: { items: [{ sessionId: 'A', running: false }] } }),
        projections: async () => ({
          ok: true,
          value: { kind: 'sequenced', values: { inbox: {} }, asOfSeq: -1 }
        })
      }
    }
  }
  ledger.settle('A', { requestId: 'r1', digest: 'd1', mode: 'queue', deduped: true }, 'unknown')
  const r = fresh()
  const { Recovery } = recoveryControls(
    r.React,
    scope,
    { health() {} },
    () => null,
    () => input,
    () => undefined
  )
  const Monitor = () => {
    const node = Recovery({ agSession: 'A' }) as Node
    return (node.type as (p: unknown) => Node | null)(node.props)
  }
  let tree = r.mount(Monitor)
  assert.ok(blocks.get('A'))
  press(tree, '核对会话')
  for (let i = 0; i < 40 && !records(ledger)[0].checked; i++) await pause(5)
  tree = r.render()
  assert.equal(blocks.get('A'), undefined)
  assert.match(textOf(tree), /会话已空闲。原样再发会沿用原请求编号，不会重复；改写后发送需再次确认。/)
  assert.equal(records(ledger)[0].released, false)
  assert.deepEqual(ledger.plan('A', 'other', true, 'queue'), { refuse: true })
  assert.deepEqual(ledger.plan('A', 'd1', true, 'queue'), { requestId: 'r1' })
})

// A dock on a page that was just reopened: no ledger yet, its page key holds
// what the previous page left (the client-state mirror restores it first).
function reopened(t: { after: (fn: () => void) => void }, saved: Map<string, string>) {
  const stage = globalThis as Record<string, unknown>
  const keep = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const staged = stageDock(t)
  delete stage.__agAdmissions
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key)
  }
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  t.after(() => {
    if (keep) Object.defineProperty(globalThis, 'localStorage', keep)
    else delete stage.localStorage
  })
  return staged
}
function idleScope(input: ReturnType<typeof composer>, page: (request: unknown) => Promise<unknown>) {
  const plain = (value: unknown) => ({ getSnapshot: () => value, subscribe: () => () => {} })
  const blocks = new Map<string, unknown>()
  const listeners = new Set<() => void>()
  const idle = {
    running: false,
    pendingSubmissions: [],
    awaitingFirstTurn: false,
    openState: 'open',
    promptError: null,
    removed: false
  }
  const binding = {
    sessionId: 'A',
    session: {
      getSnapshot: () => idle,
      subscribe: () => () => {},
      projections: { faceOf: () => plain(undefined) }
    },
    eventSource: stream().eventSource
  }
  const connection = { state: plain('connected'), generation: plain({ id: 1 }), reconnect() {} }
  const scope = {
    get: () => connection,
    uiSession: { pendingInteractions: plain(new Map()) },
    sessions: { binding: () => binding },
    conversation: {
      blocks: {
        storeFor: () => ({
          getSnapshot: () => blocks.get('A'),
          subscribe: (fn: () => void) => (listeners.add(fn), () => listeners.delete(fn))
        }),
        set: (id: string, block: unknown) => {
          blocks.set(id, block)
          for (const fn of [...listeners]) fn()
        }
      }
    },
    remote: {
      session: {
        list: async () => ({ ok: true, value: { items: [{ sessionId: 'A', running: false }] } }),
        projections: async () => ({
          ok: true,
          value: { kind: 'sequenced', values: { inbox: {} }, asOfSeq: -1 }
        }),
        page
      }
    }
  }
  return { scope, blocks, input }
}

test('partial text never grants Continue and only the matching Host ending explains the charge', async t => {
  const { recoveryControls } = await dock()
  const r = stageDock(t).runtime()
  const input = composer('')
  input.set({ phase: 'plain' })
  const { scope } = idleScope(input, async () => assert.fail('no history request'))
  const binding = scope.sessions.binding()
  const events = stream()
  binding.eventSource = events.eventSource
  let ending: number | null = null
  binding.session.projections.faceOf = (key?: string) => ({
    getSnapshot: () => (key === 'conversationContinuation' ? ending : undefined),
    subscribe: () => () => {}
  })
  const { Recovery } = recoveryControls(
    r.React,
    scope,
    { health() {} },
    () => null,
    () => input,
    () => undefined
  )
  r.mount(() => {
    const node = Recovery({ agSession: 'A' }) as Node
    return (node.type as (p: unknown) => Node | null)(node.props)
  })
  let seq = 0
  const append = (type: string, data: unknown) => events.append({ event: { type, data, seq: ++seq } })
  const fail = (code: string, text = 'Partial') => {
    append('turn/start', {})
    append('assistant/attempt', { stream: [{ type: 'text-chunks', texts: [text] }] })
    append('turn/end', { reason: { kind: 'error', error: { code } } })
    return textOf(r.render())
  }
  const opaque = fail('PI_AI_ERROR')
  assert.match(opaque, /不会自动重发.*另发消息.*可能再次计费.*查看未完成的回复.*Partial/)
  assert.doesNotMatch(opaque, /继续生成/)
  assert.doesNotMatch(fail('PI_AI_ERROR', '   '), /另发消息|继续生成/)
  assert.doesNotMatch(fail('TRANSPORT'), /继续生成/)
  ending = seq
  assert.match(textOf(r.render()), /继续生成.*新请求.*可能再次计费/)
  assert.doesNotMatch(fail('TRANSPORT'), /继续生成/, 'projection still refers to the previous turn')
  for (const code of ['AUTH', 'QUOTA', 'INVALID_REQUEST', 'ABORTED'])
    assert.doesNotMatch(fail(code), /另发消息|继续生成/)
  assert.deepEqual(input.submitted, [])
})

test('after a restart the dock holds the restored send and Check session settles it from Host history', async t => {
  // The previous page: one unconfirmed send of the draft "Write X".
  const saved = new Map<string, string>()
  const previous = persistAdmissions(admissionLedger(), admissionRows, admissionText, {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key)
  })
  const rid = randomUUID()
  previous.settle(
    'A',
    {
      requestId: rid,
      digest: await textDigest(JSON.stringify(['queue', admitted(rid).event.data.content])),
      mode: 'queue',
      deduped: true,
      floor: 3,
      draft: { text: await textDigest('Write X'), attachments: [] }
    },
    'unknown'
  )
  assert.ok(saved.get(admissionKey))
  const { recoveryControls } = await dock()
  const { runtime: fresh } = reopened(t, saved)
  // F2 gave the composer its draft back.
  const input = composer('Write X')
  input.set({ phase: 'plain' })
  const pages: unknown[] = []
  let reachable = false
  const { scope, blocks } = idleScope(input, async request => {
    pages.push(request)
    if (!reachable) return { ok: false, error: { code: 'gateway/carrier-lost' } }
    // The admission is older than the loaded (empty) window.
    return { ok: true, value: { cursor: 40, hasMore: false, records: [admitted(rid)] } }
  })
  const r = fresh()
  const { Recovery } = recoveryControls(
    r.React,
    scope,
    { health() {} },
    () => null,
    () => input,
    () => undefined
  )
  const Monitor = () => {
    const node = Recovery({ agSession: 'A' }) as Node
    return (node.type as (p: unknown) => Node | null)(node.props)
  }
  let tree = r.mount(Monitor)
  const ledger = (globalThis as Record<string, unknown>).__agAdmissions as Ledger
  assert.equal(records(ledger)[0].requestId, rid)
  assert.ok(blocks.get('A'))
  assert.deepEqual(buttons(tree).map(textOf), ['重新连接', '核对会话', '原样重发', '另发新消息…'])
  // The history read on mount fails: nothing is concluded or sent.
  for (let i = 0; i < 40 && !pages.length; i++) await pause(5)
  tree = r.render()
  assert.equal(input.state.getSnapshot().draft, 'Write X')
  assert.deepEqual(input.submitted, [])
  assert.deepEqual((pages[0] as { address: unknown }).address, { kind: 'session', sessionId: 'A' })
  // Check session: the Host is idle and its history has the request ID.
  reachable = true
  press(tree, '核对会话')
  for (let i = 0; i < 80 && input.state.getSnapshot().draft; i++) {
    await pause(5)
    r.render()
  }
  for (let i = 0; i < 4; i++) {
    await pause(5)
    tree = r.render()
  }
  assert.equal(input.state.getSnapshot().draft, '')
  assert.match(textOf(tree), /会话记录中已有之前的消息，输入框中的原文已移除。/)
  assert.equal(records(ledger).length, 0)
  assert.equal(saved.get(admissionKey), undefined)
  assert.deepEqual(input.submitted, [])
})

test('a full ledger asks before a new tracked send and can send one prompt untracked', async t => {
  const { recoveryControls } = await dock()
  const { ledger, runtime: fresh } = stageDock(t)
  for (let n = 0; n < 64; n++)
    ledger.settle('S' + n, { requestId: 'r' + n, digest: 'd' + n, mode: 'queue', deduped: true }, 'unknown')
  assert.deepEqual(ledger.plan('A', 'd', true, 'steer'), { refuse: true })
  const input = composer('Write X')
  input.set({ phase: 'plain' })
  const { scope } = idleScope(input, async () => ({ ok: false }))
  const r = fresh()
  const { Recovery } = recoveryControls(
    r.React,
    scope,
    { health() {} },
    () => null,
    () => input,
    () => undefined
  )
  const Monitor = () => {
    const node = Recovery({ agSession: 'A' }) as Node
    return (node.type as (p: unknown) => Node | null)(node.props)
  }
  let tree = r.mount(Monitor)
  assert.match(textOf(tree), /太多会话的消息仍未确认送达/)
  assert.deepEqual(buttons(tree).map(textOf), ['不追踪，直接发送', '取消'])
  press(tree, '取消')
  tree = r.render()
  assert.equal(ledger.snapshot('A').review, undefined)
  assert.deepEqual(ledger.plan('A', 'd', true, 'steer'), { refuse: true })
  tree = r.render()
  input.submit = mode => {
    input.submitted.push(mode)
    input.set({ phase: 'sending' })
  }
  press(tree, '不追踪，直接发送')
  assert.deepEqual(input.submitted, ['steer'])
  assert.deepEqual(ledger.plan('A', 'd', true, 'steer'), { untracked: true })
  input.set({ phase: 'plain' })
  // Nothing else was evicted or released.
  assert.equal(records(ledger, 'S0')[0].released, false)
  assert.deepEqual(ledger.plan('A', 'd', true, 'steer'), { refuse: true })
})
