// Unconfirmed sends outlive the page (review F9). The admission ledger
// (admission.mjs) lives in one renderer realm. A reload, a workspace switch,
// a new window of the same account or a restart starts another one, while the
// Host may already have admitted the prompt and the client-state mirror (F2)
// hands its draft back to the composer. persistAdmissions keeps the ledger in
// one allowlisted page key. The preload mirror (src/main/client-state.ts)
// stores that key with DSH's drafts and layouts in the encrypted store of this
// site and account, restores it before the page's scripts run, never evicts
// it for space and erases it on sign-out or a new authorization.
//
// The key holds request IDs (DSH randomUUID submissions), SHA-256 digests of
// the prompt and of the composer text, the delivery mode, three flags, a time
// and the last durable seq known when the prompt went out. Never text,
// attachment names or bytes, tool data, credentials or balances.
// admissionRows is the only grammar either side accepts, admissionText its
// only spelling.

export const admissionKey = 'ag.admissions.v1'

// Parse and check the persisted form. Shipped verbatim in the staged DSH
// conversation and command clients: it must not close over module values.
export function admissionRows(text) {
  if (typeof text !== 'string' || text.length > 262144) return
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return
  }
  const exactly = (value, keys) =>
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key))
  if (!exactly(data, ['v', 'sessions']) || data.v !== 1 || !Array.isArray(data.sessions)) return
  if (!data.sessions.length || data.sessions.length > 64) return
  const sessionId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
  const hex = /^[0-9a-f]{64}$/
  const fields = ['id', 'digest', 'mode', 'deduped', 'released', 'checked', 'at', 'floor', 'draft']
  const sessions = new Set()
  const out = []
  for (const pair of data.sessions) {
    if (!Array.isArray(pair) || pair.length !== 2) return
    const [id, rows] = pair
    if (typeof id !== 'string' || !sessionId.test(id) || sessions.has(id)) return
    sessions.add(id)
    if (!Array.isArray(rows) || !rows.length || rows.length > 8) return
    const requests = new Set()
    const records = []
    for (const row of rows) {
      if (!exactly(row, fields)) return
      const { id: requestId, digest, mode, deduped, released, checked, at, floor, draft } = row
      if (typeof requestId !== 'string' || !uuid.test(requestId) || requests.has(requestId)) return
      requests.add(requestId)
      if (digest !== null && (typeof digest !== 'string' || !hex.test(digest))) return
      if (draft !== null && (typeof draft !== 'string' || !hex.test(draft))) return
      if (mode !== 'queue' && mode !== 'steer') return
      if (![deduped, released, checked].every(flag => typeof flag === 'boolean')) return
      // Only a prompt with a digest can ever share its request ID.
      if (deduped && digest === null) return
      if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(floor) || floor < -1) return
      records.push({
        requestId,
        digest: digest ?? undefined,
        mode,
        deduped,
        released,
        checked,
        at,
        floor,
        draft: draft ?? undefined
      })
    }
    out.push([id, records])
  }
  return out
}

// The one spelling of ledger.export() rows, or null when nothing is tracked.
// Shipped verbatim in the staged DSH conversation and command clients.
export function admissionText(sessions) {
  if (!sessions.length) return null
  return JSON.stringify({
    v: 1,
    sessions: sessions.map(([id, rows]) => [
      id,
      rows.map(row => ({
        id: row.requestId,
        digest: row.digest ?? null,
        mode: row.mode,
        deduped: row.deduped,
        released: row.released,
        checked: row.checked,
        at: row.at,
        floor: row.floor,
        draft: row.draft ?? null
      }))
    ])
  })
}

// Main process and preload (src/main/client-state.ts): keep a value only in
// exactly the form the page writes.
export function admissionState(text) {
  const rows = admissionRows(text)
  return rows && admissionText(rows) === text ? text : undefined
}

// Restore the realm's ledger from the page key, then mirror every change to
// it synchronously, so an attempt is stored before its prompt leaves. Without
// page storage the ledger still works for this realm. Shipped verbatim in the
// staged DSH conversation and command clients. No module values here.
//
// The account may already hold the draft. Polling or a fire-and-forget
// capture alone can restore that draft without its attempt after a crash.
// admitOnce and handoffOnce await ledger.durable(): the preload reports the
// page key now and the main process answers once the account's record holds
// exactly that value. 'saved'; 'withheld' (an identity that keeps no
// unconfirmed sends: nothing written, no wait); 'none' (no AG preload, no
// account mirror); otherwise 'failed': a page key that does not hold what this
// realm tracks, an unavailable vault, a closing page, a malformed, foreign or
// late answer.
export function persistAdmissions(ledger, rows, text, storage, bridge, wait = 4000) {
  const key = 'ag.admissions.v1'
  let area
  let last = null
  try {
    area = storage ?? globalThis.localStorage
    last = area?.getItem(key) ?? null
    const saved = rows(last)
    if (saved) ledger.restore(saved)
  } catch {
    // An unreadable seed may hide pending sends. Never publish an empty
    // replacement during this page's lifetime. Reopening retries the read.
    ledger.unreadable = !!(storage || bridge || globalThis.__AG_PRODUCT__)
    ledger.durable = async () => (ledger.unreadable ? 'failed' : 'none')
    return ledger
  }
  const write = () => {
    try {
      const value = text(ledger.export())
      if (value === last) return
      if (value === null) area?.removeItem(key)
      else area?.setItem(key, value)
      last = value
    } catch {
      return
    }
    try {
      ;(bridge ?? globalThis.__AG_PRODUCT__)?.draftSettled?.()
    } catch {}
  }
  ledger.watch(write)
  // An unreadable or foreign value is replaced by what this realm tracks.
  write()
  ledger.durable = async () => {
    let want, saved
    try {
      saved = (bridge ?? globalThis.__AG_PRODUCT__)?.admissionSaved
      want = text(ledger.export())
    } catch {
      return 'failed'
    }
    if (typeof saved !== 'function') return bridge || globalThis.__AG_PRODUCT__ ? 'failed' : 'none'
    if (want !== last) return 'failed'
    let timer
    try {
      const reply = await Promise.race([saved(), new Promise(resolve => (timer = setTimeout(resolve, wait)))])
      if (reply?.state === 'withheld') return 'withheld'
      return reply?.state === 'saved' && reply.value === want ? 'saved' : 'failed'
    } catch {
      return 'failed'
    } finally {
      clearTimeout(timer)
    }
  }
  return ledger
}

// The Session fields of a personal grant (src/main/client.ts parseSession).
const personalFields = [
  'deviceId',
  'managed',
  'owner',
  'account',
  'access',
  'refresh',
  'renewAt',
  'wallets',
  'imageGroupIds'
]
// Unconfirmed sends belong to the personal identity that made them. A managed
// grant, and any identity with fields a personal grant does not have (a
// future managed edition), neither receives nor keeps them.
export function personalIdentity(session) {
  return (
    !!session &&
    typeof session === 'object' &&
    (session.managed === false || session.managed === undefined) &&
    typeof session.owner === 'string' &&
    Object.keys(session).every(key => personalFields.includes(key))
  )
}
// The client-state link of one account with the admission key withheld in
// both directions unless the identity is personal. A stored value then
// disappears at the next save instead of reaching the other identity. The
// rest of the link (oversized draft keys, unsaved-draft status) passes
// through unchanged.
export function admissionLink(session, link) {
  if (personalIdentity(session)) return link
  const withhold = entries => {
    if (!entries || typeof entries !== 'object' || !Object.hasOwn(entries, admissionKey)) return entries
    const rest = { ...entries }
    delete rest[admissionKey]
    return rest
  }
  return {
    seed: () => withhold(link.seed()),
    apply: (entries, over) => link.apply(withhold(entries), over),
    flush: () => link.flush(),
    watch: listener => link.watch(listener),
    // The write-ahead handshake: nothing is written and nothing waits.
    save: async () => 'withheld'
  }
}
