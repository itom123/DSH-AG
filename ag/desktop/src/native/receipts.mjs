import { inputHistory } from '../../runtime/ag-ui/held-input.mjs'

// A history window may include a fork's seed, transient rows and gaps.
// Only the session's own durable events describe its held messages.
export function ownedEvent(entry, id, inherited = 0) {
  const event = entry?.event
  if (
    !event ||
    (entry.type && entry.type !== 'event') ||
    entry.inherited ||
    event.inherited ||
    (id && entry.sessionId && entry.sessionId !== id) ||
    (id && event.sessionId && event.sessionId !== id) ||
    event.seq < inherited
  )
    return
  return event
}

export function inputWindow(entries, id, inherited) {
  const history = inputHistory(id)
  const cut = entries.findLastIndex(
    entry => ownedEvent(entry, id)?.type === 'session/end-seed' && entry.event.data?.inherited
  )
  for (let i = cut + 1; i < entries.length; i++) {
    const event = ownedEvent(entries[i], id, inherited)
    if (!event) continue
    if (
      event.type === 'agent/inbox/spliced' &&
      event.data.inserted?.some(m => m.inherited || (id && m.sessionId && m.sessionId !== id))
    )
      continue
    history.apply(event)
  }
  return history
}
