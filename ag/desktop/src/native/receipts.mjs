import { inputHistory } from '../../runtime/ag-ui/held-input.mjs'

// A history window may include a fork's seed, transient rows and gaps.
// Use the same owned, durable events for the receipt and the editable copy.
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

// An insertion proves that the session owns this request ID. Only the same
// message in user/message proves a history entry, and even that precedes
// building the model request. A cancellation must remove its actual position.
export function receiptState(entries, id, receipt, inherited = 0) {
  const { requestId, messageId, seq } = receipt
  let target, position
  let state = receipt.state ?? 'received'
  const matches = m =>
    m?.source?.rpcId === requestId &&
    m.source.kind === receipt.source &&
    (!messageId || m.id === messageId) &&
    !m.inherited &&
    (!id || !m.sessionId || m.sessionId === id)
  for (const row of entries) {
    const event = ownedEvent(row, id, inherited)
    if (!event || event.seq < seq) continue
    const data = event.data
    if (event.type === 'session/end-seed' && data?.inherited) return 'received'
    if (event.type === 'user/message' && matches(data)) return 'recorded'
    if (event.type !== 'agent/inbox/spliced') continue
    const { start, removedCount = 0, inserted = [] } = data
    if (target === data.target && position >= start) {
      if (position < start + removedCount) {
        if (data.outcome === 'canceled') state = 'withdrawn'
        position = undefined
      } else position += inserted.length - removedCount
    }
    const index = inserted.findIndex(matches)
    if (index >= 0) {
      target = data.target
      position = start + index
    }
  }
  return state
}

// Derive the visible status from the current window, including prepends.
// The held-draft slot owns a proven hold even after Edit/Remove dismisses it.
// A different turn's interruption or a manual cancellation still belongs to
// the recovery slot. Never infer a refusal from an error or prompt string.
export function recoveryNotice(view, id, feedback) {
  if (!view || (view.sessionId && view.sessionId !== id)) return ''
  const { entries, inheritedEventCount } = view
  const receipt = typeof feedback === 'object' ? feedback : undefined
  if (!receipt) return feedback
  const state =
    receipt.kind === 'received' ? receiptState(entries, id, receipt, inheritedEventCount) : receipt.kind
  if (receipt.messageId && state === 'withdrawn') {
    const held = inputWindow(entries, id, inheritedEventCount).retired.get(receipt.messageId)
    if (
      held?.action === 'hold' &&
      held.message.source.kind === 'user' &&
      held.message.source.rpcId === receipt.requestId &&
      held.canceled
    )
      return ''
  }
  if (state === 'recorded') return receipt.cleared ? 'delivered' : 'late'
  // An early queue acknowledgement unlocks the editor silently. The DSH
  // queue already displays the pending input.
  return state === 'received' ? '' : state
}

export function heldTurn(view, id, end) {
  if (!end || !view || (view.sessionId && view.sessionId !== id)) return false
  const { entries, inheritedEventCount } = view
  const start = entries.findLast(
    row =>
      ['turn/start', 'step/start', 'turn/end'].includes(ownedEvent(row, id, inheritedEventCount)?.type) &&
      row.event.seq < end.seq
  )?.event
  if (!start || start.type === 'turn/end' || start.data.turn !== end.data.turn) return false
  const history = inputWindow(entries, id, inheritedEventCount)
  for (const row of history.retired.values())
    if (
      row.action === 'hold' &&
      row.message.source.kind === 'user' &&
      row.turn === end.data.turn &&
      row.seq > start.seq &&
      row.seq < end.seq
    )
      return true
  return false
}
