// DSH's editable text and live chip/attachment handles belong to the native
// session. Only mirror a plain unsent draft across isolated browser origins.
type DraftState = {
  draft: string
  draftRev: number
  phase: string
  attachmentIds?: readonly string[]
  occurrences?: readonly unknown[]
}
type Input = {
  state: { getSnapshot: () => DraftState; subscribe: (fn: () => void) => () => void }
  setDraft: (text: string) => void
  persistDraft?: () => void
}
// The page's draft mirror (client-state.ts). While it is active it keeps
// DSH's complete draft, @references and quotes included, and names the
// Sessions whose drafts it could not keep. The plain-text record then only
// holds drafts written before the mirror existed, and its failures are not
// reported: they would contradict what the mirror saved.
type Mirror = {
  id: string
  status?: (listener: (status: { active: boolean; unsaved: string[] }) => void) => unknown
  settled?: () => void
}
export function resumeDraft(
  input: Input,
  read: () => Promise<string>,
  write: (text: string) => Promise<unknown>,
  warn: () => void,
  mirror?: Mirror
) {
  let stopped = false,
    initializing = true,
    previous: string | undefined
  let warned = false,
    active = false,
    missing = false,
    sending = false,
    // The composer went away while a send owned its draft.
    leaving = false
  const alert = () => {
    if (!stopped && !leaving && !warned && !active) {
      warned = true
      warn()
    }
  }
  // Warn each time this Session's draft stops being saved, never otherwise.
  const unwatch = mirror?.status?.(status => {
    if (stopped) return
    active = status?.active === true
    const now = active && Array.isArray(status.unsaved) && status.unsaved.includes(mirror.id)
    if (now && !missing) warn()
    missing = now
  })
  const initial = input.state.getSnapshot()
  const plain = (s: DraftState) => s.phase === 'plain' && !s.attachmentIds?.length && !s.occurrences?.length
  const busy = (s: DraftState) =>
    s.phase === 'sending' || s.phase === 'submitting' || s.phase === 'adjudicating'
  function change() {
    if (stopped || initializing) return
    const state = input.state.getSnapshot()
    if (busy(state)) {
      sending = true
      return
    }
    // The Host accepted or refused the message. DSH has now emptied or kept
    // the draft, so the mirror reads it at once instead of at its next poll.
    if (sending) {
      sending = false
      mirror?.settled?.()
    }
    const value = plain(state) ? state.draft : ''
    if (value !== previous) {
      previous = value
      void write(value).catch(alert)
    }
    if (leaving) stop()
  }
  const unsubscribe = input.state.subscribe(change)
  function stop() {
    stopped = true
    unsubscribe()
  }
  void read()
    .then(saved => {
      if (stopped) return
      previous = saved
      const state = input.state.getSnapshot()
      if (
        !leaving &&
        saved &&
        plain(initial) &&
        plain(state) &&
        !initial.draft &&
        !state.draft &&
        state.draftRev === initial.draftRev
      ) {
        input.setDraft(saved)
        input.persistDraft?.()
      }
      initializing = false
      change()
    })
    .catch(() => {
      initializing = false
      alert()
      if (leaving) change()
    })
  return () => {
    if (typeof unwatch === 'function') unwatch()
    change()
    if (stopped) return
    // The Session was left between Enter and the Host's answer. Its send
    // settles after this composer is gone: keep following it until then, read
    // the settled draft at once as a composer that stayed would, then stop.
    if (busy(input.state.getSnapshot())) {
      sending = leaving = true
      return
    }
    stop()
  }
}

type SessionRows = Record<string, { retainedBy?: { draft?: number } } | undefined>
type SessionList = {
  getSnapshot: () => { byId?: SessionRows } | undefined
  subscribe: (fn: () => void) => () => void
}
// DSH holds a Session while its draft has browser-owned attachments and marks
// those Sessions when the page unloads. AG closes its page without unload, so
// report them. The restore then shows DSH's own "attachments unavailable" notice.
export function watchDraftHolds(
  list: SessionList | undefined,
  report: ((ids: string[]) => unknown) | undefined
) {
  if (!list || typeof report !== 'function') return () => {}
  let last: string | undefined
  const sync = () => {
    const ids = Object.entries(list.getSnapshot()?.byId ?? {})
      .filter(([, row]) => (row?.retainedBy?.draft ?? 0) > 0)
      .map(([id]) => id)
      .sort()
    const key = ids.join('\n')
    if (key === last) return
    last = key
    try {
      report(ids)
    } catch {
      last = undefined
    }
  }
  sync()
  return list.subscribe(sync)
}
