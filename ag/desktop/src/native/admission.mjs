import { admissionRows, admissionText, persistAdmissions } from './admission-store.mjs'
import { ownedEvent, receiptState } from './receipts.mjs'

// One prompt, one model turn (review F9). The DSH Host keeps admitting a
// prompt after AG's 15-second receipt bound and deduplicates an ordinary
// session's prompts by request ID across its whole durable log, also after a
// restart (dsh-api-session-controller commands.ts hasPromptRequest). A
// subagent continuation is not deduplicated. A send whose receipt is
// unconfirmed stays tracked here until its own request ID appears in that
// session's durable history or Inbox, an identical resend under that ID is
// acknowledged, or the user explicitly chooses to send something different.
//
// One ledger per renderer realm, keyed by session. A native view hosts exactly
// one account and one Host connection. A reload, a workspace switch or a
// restart starts a new realm: persistAdmissions (admission-store.mjs) restores
// the records from one allowlisted page key that the client-state mirror keeps
// per site and account, so they outlive the page. Each record holds the
// request ID, a SHA-256 digest of the exact prompt and its delivery mode, a
// digest of the composer text, the last durable seq the client held when the
// prompt went out, composer revision numbers and a weak handle to the composer
// it came from. Never message text or attachment data, and nothing is logged.
// An attempt is written ahead, before the prompt leaves, so a page that closes
// before its receipt still knows about it. Unconfirmed records are never
// evicted to make room: a new tracked send is refused instead.
//
// admissionLedger ships verbatim in the staged DSH conversation and command
// clients (scripts/workbench-ui.mjs). It must not close over module values.
export function admissionLedger(limits = { sessions: 64, records: 8 }) {
  const sessions = new Map()
  const views = new Map()
  const listeners = new Set()
  const durable = new Set()
  const editors = new Map()
  // A capacity exception skips persistence, not session mutual exclusion.
  const untracked = new Map()
  const none = Object.freeze({ records: Object.freeze([]), review: undefined })
  const save = () => {
    for (const listener of [...durable])
      try {
        listener()
      } catch {}
  }
  const blank = () => ({
    records: [],
    review: undefined,
    flight: new Map(),
    reviewDigest: undefined,
    reviewDraft: undefined,
    exception: undefined
  })
  const holds = entry => entry.flight.size > 0 || entry.records.some(record => !record.released)
  const used = entry => entry.records.length > 0 || entry.flight.size > 0
  const prune = id => {
    const entry = sessions.get(id)
    if (entry && !used(entry) && !entry.review && !entry.exception) sessions.delete(id)
  }
  const publish = id => {
    prune(id)
    const entry = sessions.get(id)
    if (entry && (entry.records.length || entry.review))
      views.set(
        id,
        Object.freeze({
          records: Object.freeze(entry.records.map(record => Object.freeze({ ...record }))),
          review: entry.review
        })
      )
    else views.delete(id)
    for (const listener of [...listeners]) listener()
    save()
  }
  // A session whose records are all released gives way to a new one, least
  // recently used first. One that may still be admitted never does.
  const tracked = () => [...sessions.values()].filter(used).length
  const evictable = keep => {
    for (const [key, entry] of sessions) if (key !== keep && used(entry) && !holds(entry)) return key
  }
  const room = id => {
    const entry = sessions.get(id)
    return (entry && used(entry)) || tracked() < limits.sessions || evictable(id) !== undefined
  }
  const touch = id => {
    const entry = sessions.get(id) ?? blank()
    sessions.delete(id)
    sessions.set(id, entry)
    return entry
  }
  const trim = id => {
    const entry = sessions.get(id)
    const extra = [...entry.flight.keys()].filter(key => !entry.records.some(r => r.requestId === key))
    // Released records go first, oldest first. An unconfirmed one stays.
    while (entry.records.length + extra.length > limits.records) {
      const index = entry.records.findIndex(record => record.released && !entry.flight.has(record.requestId))
      if (index < 0) break
      entry.records.splice(index, 1)
    }
    for (let victim; tracked() > limits.sessions && (victim = evictable(id)) !== undefined;) {
      sessions.delete(victim)
      views.delete(victim)
    }
  }
  const lowest = (...values) => {
    const known = values.filter(value => Number.isSafeInteger(value))
    return known.length && !known.includes(-1) ? Math.min(...known) : -1
  }
  return {
    unreadable: false,
    // The command endpoint has no draft revision. Keep the current binding
    // only while its dock is mounted. A replacement must review again.
    bindEditor(id, state, current) {
      const editor = { state, current, token: {} }
      editors.set(id, editor)
      return () => {
        if (editors.get(id) === editor) editors.delete(id)
      }
    },
    commandDraft(id, line) {
      const editor = editors.get(id)
      const now = editor?.state?.getSnapshot()
      if (!now || !editor.current()) return
      // A detached command already consumed its token. Confirmation can
      // return focus, but must never submit a later claim in its place.
      if (now.phase !== 'claimed' && now.phase !== 'submitting') return { bare: true }
      const text = now.draft.trimStart()
      const claim = now.claim
      // DSH argsAfter also accepts a bare token or a single tab/newline
      // after the localized spelling. The endpoint uses the catalog name.
      const base = claim?.token?.trimEnd()
      if (claim && (!base || !text.startsWith(base))) return
      const canonical = claim ? '/' + claim.name + ' ' + text.slice(base.length).replace(/^\s/u, '') : text
      if (canonical !== line) return
      return {
        editor: editor.token,
        input: new WeakRef(editor.state),
        rev: now.draftRev,
        attachments: [...(now.attachmentIds ?? [])],
        name: claim?.name,
        token: claim?.token
      }
    },
    promptException(id) {
      const entry = sessions.get(id)
      return !!entry?.exception || ['storage', 'full'].includes(entry?.review?.kind)
    },
    revokeException(id) {
      const entry = sessions.get(id)
      if (!entry?.exception) return
      entry.exception = undefined
      prune(id)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    // Any change to what must survive the realm (records and attempts).
    watch(listener) {
      durable.add(listener)
      return () => durable.delete(listener)
    },
    // Stable until this session's records change (useSyncExternalStore).
    snapshot: id => views.get(id) ?? none,
    // Whether a new tracked send of this session fits without displacing an
    // unconfirmed one elsewhere. Read-only: a handoff asks before it sends.
    room: id => room(id),
    pending(id, requestId) {
      if (untracked.has(id)) return requestId === undefined || untracked.get(id) === requestId
      const flight = sessions.get(id)?.flight
      return requestId === undefined ? !!flight?.size : !!flight?.has(requestId)
    },
    // Before a send: reuse the ID of an identical unconfirmed prompt where the
    // Host deduplicates, refuse anything else (another prompt, or a native
    // "Continue generating") while an unconfirmed prompt has no explicit
    // release, refuse a new tracked prompt that has no room, otherwise mint a
    // fresh ID.
    plan(id, digest, deduped, mode, kind = 'prompt', reviewDraft) {
      if (this.unreadable) return { refuse: true }
      let entry = sessions.get(id)
      if (this.pending(id)) return { refuse: true }
      // An exception applies only to the reviewed prompt. Consume it even if
      // a different submission reaches the ledger first.
      const approved = entry?.exception
      if (approved) {
        this.revokeException(id)
        entry = sessions.get(id)
      }
      const exception =
        kind === 'prompt' &&
        approved &&
        digest !== undefined &&
        approved.mode === mode &&
        approved.digest === digest
          ? approved.kind
          : undefined
      const same =
        deduped && digest !== undefined && entry?.records.find(r => r.deduped && r.digest === digest)
      if (entry && !same && entry.records.some(record => !record.released)) {
        entry.reviewDraft = reviewDraft
        entry.review = Object.freeze({ mode, kind })
        publish(id)
        return { refuse: true }
      }
      if (!same && exception === 'full') return { untracked: true }
      if (kind === 'prompt' && !same && !room(id)) {
        const full = entry ?? (sessions.set(id, blank()), sessions.get(id))
        full.reviewDigest = digest
        full.reviewDraft = reviewDraft
        full.review = Object.freeze({ mode, kind: 'full' })
        publish(id)
        return { refuse: true }
      }
      if (entry?.review) {
        entry.review = undefined
        publish(id)
      }
      // The user chose to send this one prompt without the account store's
      // confirmation (unsaved below). It is still tracked in this realm.
      const unsaved = exception === 'storage'
      return { ...(same ? { requestId: same.requestId } : {}), ...(unsaved ? { unsaved } : {}) }
    },
    // Synchronously before the prompt leaves: the attempt outlives a page or
    // app that closes before its receipt. It holds nothing until then.
    begin(id, attempt, volatile = false) {
      if (volatile) {
        untracked.set(id, attempt.requestId)
        return
      }
      const entry = touch(id)
      entry.flight.set(attempt.requestId, { ...attempt, at: Date.now() })
      trim(id)
      save()
    },
    // The account's encrypted store did not confirm the attempt before the
    // prompt was to leave (an unavailable vault, a closing page, a malformed
    // answer). Nothing left: drop the attempt and let the user review it.
    unsaved(id, requestId, mode, reviewDraft) {
      const entry = touch(id)
      entry.reviewDraft = reviewDraft
      entry.reviewDigest = entry.flight.get(requestId)?.digest
      entry.flight.delete(requestId)
      entry.review = Object.freeze({ mode, kind: 'storage' })
      publish(id)
    },
    // After a send. A definite Host refusal leaves an earlier attempt of the
    // same ID as it was: that attempt may still be in admission.
    settle(id, attempt, outcome) {
      const { requestId, digest, mode, deduped, draft } = attempt
      if (untracked.get(id) === requestId) {
        untracked.delete(id)
        return
      }
      const entry = sessions.get(id)
      const flown = entry?.flight.get(requestId)
      entry?.flight.delete(requestId)
      if (outcome === 'admitted') {
        if (!entry) return
        entry.records = entry.records.filter(record => record.requestId !== requestId)
        entry.review = undefined
        publish(id)
        return
      }
      if (outcome !== 'unknown') {
        if (flown) {
          prune(id)
          save()
          // A queued receipt may have arrived during a refused handoff.
          // Wake reconciliation without replacing an unchanged warning.
          for (const listener of [...listeners]) listener()
        }
        return
      }
      const current = touch(id)
      const prior = current.records.find(record => record.requestId === requestId)
      current.records = current.records.filter(record => record !== prior)
      current.records.push({
        requestId,
        digest,
        mode,
        deduped,
        // The composer at the receipt, else the prompt's own words.
        draft: draft ?? flown?.draft ?? prior?.draft,
        released: flown ? false : (prior?.released ?? false),
        checked: false,
        at: Date.now(),
        floor: lowest(prior?.floor, flown?.floor, attempt.floor)
      })
      current.review = undefined
      trim(id)
      publish(id)
    },
    // Request IDs now visible in the session's history or Inbox.
    observe(id, seen) {
      const entry = sessions.get(id)
      const found = entry?.records.filter(record => seen.has(record.requestId)) ?? []
      if (!found.length) return []
      entry.records = entry.records.filter(record => !found.includes(record))
      if (!entry.records.some(record => !record.released)) entry.review = undefined
      publish(id)
      return found.map(record => Object.freeze({ ...record }))
    },
    // "Check session" found the Host idle and history current: hand the
    // composer back. A different message still needs explicit review.
    check(id) {
      const entry = sessions.get(id)
      if (!entry?.records.some(record => !record.released && !record.checked)) return
      for (const record of entry.records) record.checked = true
      publish(id)
    },
    // Explicit review: the user accepts that the earlier prompt may still
    // arrive. Identical content keeps reusing its ID where that is safe. For a
    // full ledger, the next prompt of this session goes out untracked.
    release(id, composer = true) {
      const entry = sessions.get(id)
      if (!entry) return
      // A compaction or handoff cannot grant the composer a storage exception.
      const review = entry.review
      if (composer && (review?.kind === 'storage' || review?.kind === 'full')) {
        const once = { ...review, digest: entry.reviewDigest }
        entry.exception = once
        entry.review = undefined
        publish(id)
        return () => {
          if (entry.exception !== once) return
          entry.exception = undefined
          prune(id)
        }
      }
      for (const record of entry.records) record.released = true
      entry.review = undefined
      publish(id)
    },
    // A command goes through a different sender and never reaches the
    // prompt digest check. Verify the editor before dispatching any exception.
    reviewMatches(id, input) {
      const entry = sessions.get(id)
      const draft = entry?.reviewDraft
      const now = input?.state.getSnapshot()
      const editor = editors.get(id)
      if (!now || (editor && (editor.state !== input.state || !editor.current()))) return false
      if (entry?.review?.kind === 'command') {
        if (draft?.bare) return now.phase === 'plain'
        if (
          now.phase !== 'claimed' ||
          !editor ||
          draft?.editor !== editor.token ||
          draft.name !== now.claim?.name ||
          draft.token !== now.claim?.token
        )
          return false
      } else if (now.phase !== 'plain' || now.claim) return false
      if (!draft) return !now.draft.trimStart().startsWith('/')
      const ids = now.attachmentIds ?? []
      return (
        draft.input?.deref() === input.state &&
        draft.rev === now.draftRev &&
        draft.attachments.length === ids.length &&
        draft.attachments.every((item, index) => item === ids[index])
      )
    },
    dismiss(id) {
      const entry = sessions.get(id)
      if (!entry?.review) return
      entry.review = undefined
      publish(id)
    },
    forget(id) {
      untracked.delete(id)
      if (!sessions.delete(id)) return
      publish(id)
    },
    // Records an earlier realm of this site and account left behind, already
    // validated (admission-store.mjs). Nothing here sends: they hold the
    // composer and gate other prompts exactly as before the restart. A restored
    // draft is known by its text digest only and never has attachments.
    restore(saved) {
      const touched = []
      for (const [id, rows] of saved) {
        const entry = sessions.get(id) ?? blank()
        if (!sessions.has(id)) sessions.set(id, entry)
        for (const row of rows) {
          if (entry.records.some(r => r.requestId === row.requestId) || entry.flight.has(row.requestId))
            continue
          entry.records.push({
            requestId: row.requestId,
            digest: row.digest,
            mode: row.mode,
            deduped: row.deduped,
            draft: row.draft === undefined ? undefined : { text: row.draft, attachments: [] },
            released: row.released,
            checked: row.checked,
            at: row.at,
            floor: row.floor
          })
        }
        touched.push(id)
      }
      for (const id of touched) if (sessions.has(id)) trim(id)
      for (const id of touched) publish(id)
    },
    // What persistAdmissions keeps: records, and attempts still waiting for a
    // receipt as unconfirmed ones. No composer handle, revision or attachment.
    export() {
      const out = []
      for (const [id, entry] of sessions) {
        const rows = entry.records.map(record => {
          // A retry can have the same wire text but different outer spaces.
          // Write the current draft and renew the hold before dispatch.
          const flight = entry.flight.get(record.requestId)
          const draft = flight?.draft ?? record.draft
          return {
            requestId: record.requestId,
            digest: record.digest,
            mode: record.mode,
            deduped: !!record.deduped,
            released: !!record.released && !flight,
            checked: !!record.checked && !flight,
            at: flight?.at ?? record.at,
            floor: lowest(record.floor, flight?.floor),
            draft: draft?.attachments?.length ? undefined : draft?.text
          }
        })
        for (const [requestId, attempt] of entry.flight)
          if (!entry.records.some(record => record.requestId === requestId))
            rows.push({
              requestId,
              digest: attempt.digest,
              mode: attempt.mode,
              deduped: !!attempt.deduped,
              released: false,
              checked: false,
              at: attempt.at,
              floor: Number.isSafeInteger(attempt.floor) ? attempt.floor : -1,
              draft: attempt.draft?.attachments?.length ? undefined : attempt.draft?.text
            })
        // Within the stored grammar (64 x 8). plan() keeps the ledger there;
        // should it ever not be, released rows and sessions go first, so the
        // page key stays valid instead of being refused as a whole.
        const cap = Math.min(limits.records, 8)
        if (rows.length)
          out.push([
            id,
            rows.length > cap
              ? [...rows.filter(row => row.released), ...rows.filter(row => !row.released)].slice(-cap)
              : rows
          ])
      }
      const order = [...out.filter(([, rows]) => rows.every(row => row.released))]
      for (const pair of out) if (!order.includes(pair)) order.push(pair)
      return order.length > Math.min(limits.sessions, 64) ? order.slice(-Math.min(limits.sessions, 64)) : out
    }
  }
}

// Mirror admitOnce. Without a digest we cannot prove two drafts are identical.
export async function textDigest(text) {
  try {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return undefined
  }
}

// Slash commands. A claimed or bare command line goes to the Host's
// commands.execute (dsh-client-ui-commands), never session.prompt, so
// admitOnce does not see /ag, /ag-auto or the Host's own commands. The Host
// mints a new command ID on every call and cannot deduplicate a retry. While a
// prompt of the session is unconfirmed, a line that can start a model request
// waits for the same explicit review as a different prompt. Nothing is resent
// and no ID is reused. Lines whose pinned 0.3.0-rc.1 handler never starts one
// pass at once, so switching permissions, leaving plan mode or pausing a goal
// is never held. Unknown commands count as charged. Returns the composer's
// refusal, or undefined to run. Ships verbatim in the staged DSH command
// client (scripts/workbench-ui.mjs commandClient): no module values.
export function commandAdmission(sessionId, line, attachments, ledger) {
  const [token = '', ...words] = String(line).trim().split(/\s+/u)
  const name = token.slice(1)
  const rest = words.join(' ')
  const free =
    !attachments?.length &&
    (name === 'permission' ||
      name === 'export' ||
      name === 'feedback' ||
      (name === 'plan' && (rest === '' || rest === 'off')) ||
      (name === 'goal' && (rest === '' || rest === 'pause' || rest === 'clear')) ||
      (name === 'timeline' && !words.includes('--continue')))
  const zh = globalThis.document?.documentElement?.dataset?.agLocale === 'zh'
  if (ledger.unreadable && !free)
    return {
      kind: 'error',
      text: zh
        ? '无法读取发送记录。命令没有运行，请重新打开工作台。'
        : 'Send history is unavailable. The command did not run. Reopen the workbench.'
    }
  // A prompt exception must not cross into the separately staged sender,
  // even if DSH adjudicates a formerly plain slash line as a command.
  if (ledger.promptException(sessionId)) {
    ledger.revokeException(sessionId)
    return {
      kind: 'error',
      text: zh
        ? '这次确认仅适用于原消息。请取消确认后重新输入命令。'
        : 'This confirmation only covers the original message. Cancel it and enter the command again.'
    }
  }
  if (free) return undefined
  const draft = ledger.commandDraft(sessionId, line)
  if (!ledger.plan(sessionId, undefined, false, 'queue', 'command', draft).refuse) return undefined
  if (ledger.pending(sessionId))
    return {
      kind: 'error',
      text: zh
        ? '上一条消息仍在发送中，命令没有运行。请稍后重试。'
        : 'A message is still being sent. The command did not run. Try again later.'
    }
  return {
    kind: 'error',
    text: zh
      ? '上一条消息仍可能送达，命令没有运行。请先在下方确认。'
      : 'An earlier message may still arrive, so the command did not run. Review it below first.'
  }
}

// Session handoff (library.jsx) prompts another session outside its composer.
// It is held to the target session's ledger exactly like that session's own
// composer (admitOnce): the attempt is written ahead before the prompt leaves,
// with the target's last durable seq, so a handoff cut off by a close or
// restart is still tracked and settles from the Host's history later. While a
// prompt there is unconfirmed, only an identical handoff reuses its request ID,
// and only where the Host deduplicates (never a subagent continuation).
// Anything else is refused before the Host ('ag/admission-unconfirmed') until
// the user confirms a separate message, which releases that session's earlier
// prompt as the composer's own review does. A new tracked send that would
// displace another session's unconfirmed one is refused ('ag/admission-full')
// until the user confirms sending it untracked. `confirmed` names the refusal
// the user answered. Only an explicit 'storage' answers a failed write.
// The panel discards that choice on edit or submission. A refusal leaves
// the target's review and composer alone. When an identical handoff is admitted under the
// ID of the target's composer prompt, that composer's unchanged draft is
// cleared as for a late admission, so it cannot be sent again under a new ID.
// The receipt is bounded at 15 seconds; no text is kept.
export async function handoffOnce(session, text, ledger, confirmed = false, target, ms = 15000) {
  const id = session.sessionId
  const revision = target?.input?.state.getSnapshot().draftRev
  const prior = target?.prior ?? ledger.snapshot(id).records
  const content = [{ type: 'text', text }]
  const key = await textDigest(JSON.stringify(['queue', content]))
  let deduped = false
  try {
    deduped = !!key && session.getSnapshot().subagent == null
  } catch {}
  let floor = -1
  try {
    const entries = session.eventSource.getSnapshot().entries
    for (let i = entries.length - 1; i >= 0 && floor < 0; i--)
      if (entries[i]?.type === 'event' && Number.isSafeInteger(entries[i].event?.seq))
        floor = entries[i].event.seq
  } catch {}
  const refused = code => ({
    ok: false,
    error: {
      code,
      message: {
        'ag/admission-full': 'Too many sessions have unconfirmed prompts to track another one.',
        'ag/admission-pending': 'A prompt is already being sent.',
        'ag/admission-unsaved': 'This handoff could not be recorded on this device.',
        'ag/admission-cancelled': 'The target is no longer available.',
        'ag/admission-unconfirmed': 'An earlier prompt may still be admitted.'
      }[code]
    }
  })
  // Reserve the target before waiting for the write, so another sender
  // cannot enter while the receipt or storage acknowledgement is pending.
  if (ledger.unreadable) return refused('ag/admission-cancelled')
  if (ledger.pending(id)) return refused('ag/admission-pending')
  const { records } = ledger.snapshot(id)
  const same =
    deduped && key !== undefined ? records.find(record => record.deduped && record.digest === key) : undefined
  // A late delivery during target preparation or hashing wins the race.
  // Never reinterpret an identical retry as consent for a new request.
  const retry = deduped && prior.find(r => r.deduped && r.digest === key)
  if ((!key && prior.length) || (retry && retry.requestId !== same?.requestId))
    return refused('ag/admission-cancelled')
  if (confirmed && prior !== records) return refused('ag/admission-cancelled')
  if (target?.active?.() === false) return refused('ag/admission-cancelled')
  const copy = same?.draft && target?.input ? draftCopy(id) : undefined
  const open = records.some(record => !record.released)
  const accepts = reason => confirmed === true || confirmed === reason
  const separate = accepts('unconfirmed') || (confirmed === 'storage' && target?.separate === true)
  if (!same && open && !separate) return refused('ag/admission-unconfirmed')
  const tracked = !!same || ledger.room(id)
  if (!tracked && !accepts('full')) return refused('ag/admission-full')
  const echo = session.beginSubmission({ mode: 'queue', text, attachments: [] })
  // The fresh echo would never match the earlier ID. Retire it now.
  if (same) echo.abandon()
  const attempt = {
    requestId: same ? same.requestId : echo.requestId,
    digest: key,
    mode: 'queue',
    deduped,
    floor,
    draft: same?.draft
  }
  ledger.begin(id, attempt, !tracked)
  const settle = outcome => ledger.settle(id, attempt, outcome)
  const abandon = code => {
    if (!same) echo.abandon()
    settle('refused')
    return refused(code)
  }
  const saved =
    tracked && confirmed !== 'storage' && typeof ledger.durable === 'function'
      ? await ledger.durable()
      : undefined
  if (
    !ledger.pending(id, attempt.requestId) ||
    target?.active?.() === false ||
    (confirmed && ledger.snapshot(id).records !== records)
  )
    return abandon('ag/admission-cancelled')
  if (saved === 'failed') return abandon('ag/admission-unsaved')
  // No release while a failed write, cancellation or lost target can still
  // prevent the explicitly approved separate handoff from leaving.
  if (!same && open) ledger.release(id, false)
  let result
  try {
    result = await session.prompt(content, 'queue', AbortSignal.timeout(ms), attempt.requestId)
  } catch (error) {
    echo.abandon()
    settle('unknown')
    throw error
  }
  const code = result?.ok ? undefined : result?.error?.code
  if (tracked && typeof code === 'string' && code.startsWith('gateway/'))
    (ledger.promptFailures ??= new WeakMap()).set(result.error, { id, requestId: attempt.requestId })
  if (result?.ok && same?.draft && target?.input) {
    try {
      const cleared = await clearDelivered(same, target.input, target.conversation, revision, copy, text)
      if (!cleared && busyDraft(target.input)) {
        settle('unknown')
        return result
      }
    } catch {
      // Preserve the original record for reconciliation on the next mount.
      settle('unknown')
      return result
    }
  }
  settle(
    result?.ok ? 'admitted' : typeof code !== 'string' || code.startsWith('gateway/') ? 'unknown' : 'refused'
  )
  return result
}

// The Host counts the first appearance of each user/retry message in
// this session, excluding a fork's inherited prefix. Keep the evidence
// with the ID until reconciliation checks this particular record's floor.
function receipts(entries = [], inbox, sessionId, inherited = 0) {
  const seen = new Map()
  const messages = new Set()
  const cut = entries.findLastIndex(
    row => ownedEvent(row, sessionId)?.type === 'session/end-seed' && row.event.data?.inherited
  )
  const add = (message, event, original = true) => {
    const source = message?.source
    const id = source?.rpcId
    if (typeof id !== 'string' || !['user', 'retry'].includes(source.kind)) return
    if (message.id && messages.has(message.id)) return
    if (message.id) messages.add(message.id)
    if (
      !original ||
      message.inherited ||
      (sessionId && message.sessionId && message.sessionId !== sessionId) ||
      (event && event.seq < inherited) ||
      seen.has(id)
    )
      return
    const parts = message.content
    const text =
      parts?.length === 1 && parts[0]?.type === 'text' && typeof parts[0].text === 'string'
        ? parts[0].text
        : undefined
    seen.set(id, {
      seq: event?.seq,
      live: !event,
      text,
      requestId: id,
      messageId: message.id,
      source: source.kind
    })
  }
  for (const [index, entry] of entries.entries()) {
    const event = ownedEvent(entry, sessionId)
    const original = index > cut
    if (event?.type === 'user/message') add(event.data, event, original)
    else if (event?.type === 'agent/inbox/spliced')
      for (const message of event.data?.inserted ?? []) add(message, event, original)
  }
  for (const target of ['next-turn', 'next-step']) for (const message of inbox?.[target] ?? []) add(message)
  return seen
}

export function deliveredIds(entries = [], inbox) {
  return new Set(receipts(entries, inbox).keys())
}

// Retain the simple query for callers that have a single session window.
export function withdrawn(entries, requestId, sessionId) {
  const receipt = receipts(entries, undefined, sessionId).get(requestId)
  return !!receipt && receiptState(entries, sessionId, receipt) === 'withdrawn'
}

// Tracked request IDs the Host admitted after `floor`, the last durable seq
// the client held when the prompt went out, for admissions outside the
// loaded window. Reads the Host's own message-aligned history pages
// (session.events, cold-safe and passive) backwards from one pinned log end.
// `complete`: every event after the floor was read.
export async function admittedSince(remote, address, floor, wanted, signal, pages = 8, size = 100) {
  const found = new Set()
  const evidence = new Map()
  const sessionId = address.sessionId ?? address.childSessionId
  // Pages arrive newest first. A cancellation may be on a newer page
  // than the return it removes. Keep only the relevant rows for this read.
  let newer = []
  let beforeSeq, throughSeq
  for (let n = 0; n < pages; n++) {
    signal?.throwIfAborted()
    const result = await remote.events(
      {
        address,
        ...(throughSeq === undefined ? {} : { throughSeq }),
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
        maxMessages: size
      },
      signal
    )
    const page = result?.ok ? result.value : undefined
    if (!page || !Array.isArray(page.records) || (page.sessionId && page.sessionId !== sessionId))
      return { found, evidence, complete: false }
    throughSeq ??= page.cursor
    newer = page.records
      .filter(row => ['agent/inbox/spliced', 'user/message', 'session/end-seed'].includes(row.event?.type))
      .concat(newer)
    for (const [id, receipt] of receipts(page.records, undefined, sessionId, page.inheritedEventCount)) {
      if (!wanted.has(id) || !Number.isSafeInteger(receipt.seq) || receipt.seq <= floor) continue
      found.add(id)
      evidence.set(id, {
        ...receipt,
        sessionId,
        state: receiptState(newer, sessionId, receipt, page.inheritedEventCount)
      })
    }
    if (found.size === wanted.size) return { found, evidence, complete: true }
    const first = page.records.find(record => Number.isSafeInteger(record?.event?.seq))?.event.seq
    const inherited = page.records.some(
      row => row.event?.type === 'session/end-seed' && row.event.data?.inherited
    )
    if (inherited || !page.hasMore || (first !== undefined && first <= floor + 1))
      return { found, evidence, complete: true }
    if (first === undefined || (beforeSeq !== undefined && first >= beforeSeq)) break
    beforeSeq = first
  }
  return { found, evidence, complete: false }
}

const busyDraft = input =>
  ['adjudicating', 'submitting', 'sending'].includes(input?.state.getSnapshot().phase)
const matchesText = (raw, wire) => raw === wire || raw.trim() === wire
const sameIds = (a = [], b = []) => a.length === b.length && a.every((x, i) => x === b[i])

// The composer a record's draft came from, if it is still alive. The ledger
// holds it weakly, so a closed session's input and attachments can be freed.
export const draftInput = draft =>
  typeof draft?.input?.deref === 'function' ? draft.input.deref() : undefined

// Whether the composer still holds exactly the draft whose prompt went out:
// the same editor revision and attachments, or (after the session's input
// was rebuilt, or the page restarted) the same text with no attachments.
export async function sameDraft(draft, store, now) {
  if (!draft || !now || now.phase !== 'plain' || now.claim || !sameIds(now.attachmentIds, draft.attachments))
    return false
  if (store && draftInput(draft) === store) return now.draftRev === draft.rev
  if (now.occurrences?.length) return false
  if (typeof draft.text !== 'string') return false
  const digest = await textDigest(now.draft)
  if (!digest) throw Error('Draft comparison unavailable')
  return digest === draft.text
}

// A late history result or identical handoff can reach an unmounted target
// whose normal DSH writer is no longer bound. Only clear a plain saved copy
// if it is still byte-for-byte the one we saw before waiting. A mounted writer
// has already changed it. Preserve view state and never rewrite a rich draft.
function draftCopy(id) {
  let storage
  try {
    storage = globalThis.localStorage
  } catch (error) {
    if (globalThis.__AG_PRODUCT__) throw error
    return
  }
  const key = 'dsh.conversation.' + id
  const raw = storage?.getItem(key)
  if (raw == null) return
  try {
    const value = JSON.parse(raw)
    const draft = value?.draft
    if (
      !draft ||
      typeof draft.text !== 'string' ||
      !draft.text ||
      !Array.isArray(draft.references) ||
      draft.references.length ||
      Object.keys(draft).some(k => k !== 'text' && k !== 'references')
    )
      return false
    return {
      unchanged(text) {
        return text === draft.text && storage.getItem(key) === raw
      },
      clear(text) {
        if (!this.unchanged(text)) return
        draft.text = ''
        storage.setItem(key, JSON.stringify(value))
      }
    }
  } catch {
    return false
  }
}

// The prompt of `record` was admitted. When the composer still holds exactly
// its draft, clear it the way DSH clears an accepted message, with its
// attachments released like a removed chip. An edited draft is never touched.
// Returns whether it was cleared.
export async function clearDelivered(
  record,
  input,
  conversation,
  revision,
  copy,
  wire,
  current = () => true
) {
  const store = input?.state
  const now = store?.getSnapshot()
  // Missing storage is different from a rich or unreadable saved draft.
  // A command token can still be restoring while the editor says plain.
  if (copy === false) return false
  if (revision !== undefined && now?.draftRev !== revision) return false
  const unchanged = await sameDraft(record.draft, store, now)
  if (unchanged && wire !== undefined && !record.draft.attachments?.length && !matchesText(now.draft, wire))
    return false
  // Compare and clear: the store republishes on Inbox changes too, so
  // compare the draft's revision and attachments, not the snapshot.
  const after = store?.getSnapshot()
  const cleared =
    unchanged &&
    current() &&
    after.phase === 'plain' &&
    !after.claim &&
    after.draft === now.draft &&
    after.draftRev === now.draftRev &&
    sameIds(after.attachmentIds, now.attachmentIds) &&
    (!copy || copy.unchanged(now.draft))
  if (cleared) {
    for (const attachment of now.attachmentIds)
      if (input.removeAttachment(attachment)) conversation?.releaseDraftAttachment?.(attachment)
    input.setDraft('')
    if (store.getSnapshot().draft !== '') throw Error('Draft was not cleared')
    copy?.clear(now.draft)
    try {
      globalThis.__AG_PRODUCT__?.draftSettled?.()
    } catch {}
  }
  return cleared
}

// Follow one session while it has tracked sends. A late admission settles
// its record and clears the composer's unchanged draft (clearDelivered), even
// if this dock unmounts meanwhile. `history` reads the Host's durable history
// after a floor, for admissions outside the loaded window (admittedSince).
export function reconcileAdmissions({
  ledger,
  id,
  input,
  eventSource,
  inbox,
  conversation,
  notify,
  history,
  current: bound = () => true
}) {
  let active = true,
    scanning = false
  const owner = globalThis.__agAdmissions
  const current = () => {
    try {
      const session = eventSource.getSnapshot().sessionId
      return (!session || session === id) && owner === globalThis.__agAdmissions && bound()
    } catch {
      return false
    }
  }
  // After a restart we can compare only the draft digest. Pin the revision
  // at mount too, before an asynchronous history lookup can race an edit.
  const revision = input?.state.getSnapshot().draftRev
  const restored = new Map(ledger.snapshot(id).records.map(record => [record.requestId, record.draft]))
  // Keep the ID in the persisted ledger until the matching draft has been
  // checked. DSH enters sending before nextPaint, serialisation and hashing.
  // A receipt arriving then must not give that same retry a fresh ID.
  const seenHere = new Map()
  const comparing = new Set()
  const tidy = async record => {
    const requestId = record.requestId
    const receipt = seenHere.get(requestId)
    const expected = restored.get(requestId) === record.draft ? revision : undefined
    comparing.add(requestId)
    let cleared
    try {
      const copy = draftCopy(id)
      const rev = expected ?? input?.state.getSnapshot().draftRev
      // On restart the draft and wire digests are independent fields.
      // Validate the actual message, then bind the raw editor text to it
      // as well. A forged or stale draft digest alone cannot clear input.
      if (record.draft && !record.draft.attachments?.length) {
        const text = receipt.text
        if (text === undefined || !record.digest) return
        const wire = await textDigest(JSON.stringify([record.mode, [{ type: 'text', text }]]))
        if (wire !== record.digest) return
      }
      if (!current() || ledger.pending(id, requestId) || busyDraft(input)) return
      if (
        !ledger.snapshot(id).records.some(row => row.requestId === requestId && row.draft === record.draft)
      ) {
        // A same-ID retry can finish while the original wire is checked.
        // Compare its new revision after releasing the old comparison lock.
        if (active) queueMicrotask(resume)
        return
      }
      cleared = await clearDelivered(record, input, conversation, rev, copy, receipt.text, current)
    } catch {
      // A disposed input cannot prove that its saved copy was cleared.
      return
    } finally {
      comparing.delete(requestId)
    }
    // A submission can also start while a restored draft is being hashed.
    if (!current() || (!cleared && (busyDraft(input) || ledger.pending(id, requestId)))) return
    // An interrupted retry may have published a different editor revision
    // under the same ID while the digest was running.
    const latest = ledger.snapshot(id).records.find(row => row.requestId === requestId)
    if (latest && latest.draft !== record.draft) {
      if (active) resume()
      return
    }
    seenHere.delete(requestId)
    restored.delete(requestId)
    if (!ledger.observe(id, new Set([requestId])).length || !active || !current()) return
    // The queue and history can advance while the editor is being hashed.
    // Carry identity only across renders. The recovery slot never needs text.
    const view = eventSource.getSnapshot()
    const state = receiptState(view.entries, id, receipt, view.inheritedEventCount)
    notify(state === 'recorded' ? (cleared ? 'delivered' : 'late') : state, requestId, {
      messageId: receipt.messageId,
      source: receipt.source,
      seq: receipt.seq,
      cleared
    })
  }
  const resume = () => {
    if (!current() || !seenHere.size || busyDraft(input)) return
    const { records } = ledger.snapshot(id)
    for (const requestId of seenHere.keys()) {
      const record = records.find(row => row.requestId === requestId)
      if (!record) seenHere.delete(requestId)
      else if (!comparing.has(requestId) && !ledger.pending(id, requestId)) void tidy(record)
    }
  }
  const settle = seen => {
    for (const record of ledger.snapshot(id).records) {
      const receipt = seen.get(record.requestId)
      if (!receipt || (receipt.sessionId && receipt.sessionId !== id)) continue
      // Only this editor's live attempt can use an unsequenced Inbox row.
      // After a restart wait for the durable insertion or history instead.
      if (receipt.live) {
        if (!input?.state || draftInput(record.draft) !== input.state) continue
      } else if (!Number.isSafeInteger(receipt.seq) || receipt.seq <= (record.floor ?? -1)) continue
      seenHere.set(record.requestId, receipt)
    }
    resume()
  }
  const scan = () => {
    if (scanning || !active || !current() || !ledger.snapshot(id).records.length) return
    scanning = true
    try {
      const view = eventSource.getSnapshot()
      if (view.sessionId && view.sessionId !== id) return
      settle(receipts(view.entries, inbox?.getSnapshot(), id, view.inheritedEventCount))
    } finally {
      scanning = false
    }
  }
  const offs = [
    eventSource.subscribe(() => {
      if (eventSource.getSnapshot().change?.kind !== 'settle-assistant') scan()
    }),
    inbox?.subscribe(scan),
    input?.state.subscribe?.(resume),
    // A record can be settled after its admission already arrived.
    ledger.subscribe(scan)
  ]
  scan()
  // Once per mount: records the loaded window cannot settle, read back from
  // the Host after the earliest floor. Passive reads only.
  const deep = new AbortController()
  const records = ledger.snapshot(id).records
  if (history && records.length)
    void Promise.resolve()
      .then(
        () =>
          active &&
          current() &&
          history(
            new Set(records.map(record => record.requestId)),
            Math.min(...records.map(record => (Number.isSafeInteger(record.floor) ? record.floor : -1))),
            deep.signal
          )
      )
      .then(
        result => {
          if (!active || !current() || !result?.found?.size) return
          if (result.evidence) settle(result.evidence)
          else notify('unverified')
        },
        () => {}
      )
  return () => {
    active = false
    deep.abort()
    for (const off of offs) off?.()
  }
}

// What the recovery dock offers for one session's tracked sends.
export function admissionView(snapshot, phase) {
  const open = snapshot.records.filter(record => !record.released)
  const latest = open.at(-1)
  return {
    tracked: snapshot.records.length > 0,
    held: open.some(record => !record.checked),
    review: snapshot.review,
    // Same-ID resend: only where the Host deduplicates and the composer is
    // a plain draft (never a claimed command). A handoff never sat in this
    // composer, so its record has no draft to resend from here.
    resend: latest?.deduped && latest.draft && phase === 'plain' ? latest : undefined
  }
}

// The realm's one ledger for AG's own panels (recovery dock, context dialog,
// session handoff): the same object the staged DSH clients create
// (scripts/workbench-ui.mjs realmLedger), whichever runs first, restored from
// the page key before its first use and saved to it on every change.
export const realmAdmissions = () =>
  (globalThis.__agAdmissions ??= persistAdmissions(admissionLedger(), admissionRows, admissionText))
