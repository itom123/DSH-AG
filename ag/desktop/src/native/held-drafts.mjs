import { englishUI, tr } from '../i18n.ts'
import { inputWindow } from './receipts.mjs'

// A later reminder, failed check or unrelated submission does not resolve
// a draft. Only a verified cancellation and a user-authored original qualify.
export function heldDrafts(entries, inbox, sessionId, inherited) {
  return reviewInput(entries, inbox, sessionId, inherited).drafts
}

function reviewInput(entries, inbox, sessionId, inherited) {
  if (!inbox) return { drafts: [] }
  const history = inputWindow(entries, sessionId, inherited)
  const pending = new Set([...(inbox['next-turn'] ?? []), ...(inbox['next-step'] ?? [])].map(m => m.id))
  const drafts = [...history.retired.values()].flatMap(({ action, canceled, message, seq, index, turn }) => {
    if (
      !['hold', 'repeat'].includes(action) ||
      !canceled ||
      message.source.kind !== 'user' ||
      pending.has(message.id)
    )
      return []
    const text = message.content
      .filter(part => part.type === 'text')
      .map(part => part.text)
      .join('')
    const attachments = message.content.some(part => part.type !== 'text')
    return [
      {
        seq,
        index,
        turn,
        messageId: message.id,
        requestId: message.source.rpcId,
        text,
        attachments,
        reason: action
      }
    ]
  })
  const review = [...pending].some(id => history.review.has(id) || history.retired.has(id))
  return { drafts, review }
}

// Preserve the existing numeric client mirror format for one batch. A zero
// header (a refusal cannot precede its claim) introduces seq/index pairs.
function positions(key) {
  const value = JSON.parse(localStorage.getItem(key))
  if (!Array.isArray(value) || !value.every(n => Number.isSafeInteger(n) && n >= 0)) return []
  if (value[0]) return value.slice(1).map(index => [value[0], index])
  const pairs = []
  for (let i = 1; i + 1 < value.length; i += 2) pairs.push([value[i], value[i + 1]])
  return pairs
}

function dismissed(list, seq, index) {
  return list.some(([s, i]) => s === seq && i === index)
}

// DSH keeps these for its own reference placeholders and strips them from text.
const reserved = /[\uE100-\uE11D\uFFFC]/u

// Only explicit edits enter the regular composer. Its Send action owns all
// admission checks and the fresh request ID. Never reuse an upload receipt.
export function editHeld(input, draft) {
  const state = input?.state.getSnapshot()
  if (
    !draft.text ||
    state?.phase !== 'plain' ||
    state.draft ||
    state.claim ||
    state.attachmentIds?.length ||
    state.occurrences?.length ||
    !input.canInsertReferences()
  )
    return false
  if (reserved.test(draft.text)) return false
  input.setDraft(draft.text)
  if (input.state.getSnapshot().draft !== draft.text) return false
  input.focus()
  return true
}

// The account's existing encrypted mirror keeps only dismissed positions.
// The text already belongs to DSH's session log. No second prompt store.
export function heldDraftControls(React, scope, inputFor) {
  const { createElement: h, useCallback, useState, useSyncExternalStore } = React
  function useSource(source) {
    return useSyncExternalStore(
      useCallback(fn => source?.subscribe(fn) ?? (() => {}), [source]),
      () => source?.getSnapshot()
    )
  }
  function Drafts({ binding }) {
    const { sessionId: id, eventSource, session } = binding
    const key = 'ag.held-input.' + id
    const [hidden, setHidden] = useState(() => {
      try {
        return positions(key)
      } catch {}
      return []
    })
    const source = session.projections?.faceOf('inbox')
    const events = useSource(eventSource)
    const inbox = useSource(source)
    const state = useSource(session)
    // Editing a withdrawn item never submits. A waiting reminder may own
    // the driver for a long time. Keep the draft accessible during it.
    const available = s =>
      s.openState === 'open' && !s.removed && !s.awaitingFirstTurn && !s.pendingSubmissions?.length
    if (!available(state) || (events.sessionId && events.sessionId !== id)) return null
    const { drafts, review } = reviewInput(events.entries, inbox, id, events.inheritedEventCount)
    let owner
    try {
      owner = globalThis.localStorage
    } catch {}
    const editor = drafts.length ? inputFor(id) : undefined
    const controls = drafts.map(draft => {
      const { seq, index, text, attachments, reason } = draft
      if (dismissed(hidden, seq, index)) return null
      let used = false
      const act = edit => {
        if (used || scope.sessions.binding(id) !== binding) return
        const view = eventSource.getSnapshot()
        const input = inputFor(id)
        try {
          if (owner !== globalThis.localStorage) return
        } catch {
          return
        }
        if (
          input?.state !== editor?.state ||
          (view.sessionId && view.sessionId !== id) ||
          !available(session.getSnapshot()) ||
          !heldDrafts(view.entries, source.getSnapshot(), id, view.inheritedEventCount).some(
            d =>
              d.seq === seq &&
              d.index === index &&
              d.turn === draft.turn &&
              d.messageId === draft.messageId &&
              d.requestId === draft.requestId &&
              d.text === text &&
              d.attachments === attachments
          )
        )
          return
        let latest
        try {
          latest = positions(key)
        } catch {
          input?.notify('error', tr('未能保存移除状态。重新打开会话时可能再次显示草稿，但不会自动发送。'))
          return
        }
        if (dismissed(latest, seq, index)) return
        used = true
        if (edit && !editHeld(input, draft)) {
          used = false
          const message = reserved.test(text)
            ? englishUI()
              ? 'The editor cannot preserve a character in this message. Review the original and rewrite it before sending.'
              : '输入框无法保留这条消息中的特殊字符。请查看原文并改写后再发送。'
            : tr('已保留当前草稿。请先处理输入框中的内容，再编辑暂停的消息。')
          input?.notify('error', message)
          return
        }
        if (scope.sessions.binding(id) !== binding) return
        const next = [...latest, [seq, index]].slice(-255)
        setHidden(next)
        try {
          const value = next.every(([s]) => s === seq)
            ? [seq, ...next.map(([, i]) => i)]
            : [0, ...next.flat()]
          owner.setItem(key, JSON.stringify(value))
          globalThis.__AG_PRODUCT__?.draftSettled?.()
        } catch {
          input?.notify('error', tr('未能保存移除状态。重新打开会话时可能再次显示草稿，但不会自动发送。'))
        }
      }
      return h(
        'div',
        { key: seq + '-' + index, className: 'ag-held-draft', 'data-ag-held-input': '' },
        h(
          'div',
          { role: 'status' },
          reason === 'repeat'
            ? tr(
                '这条消息与正在处理的消息相同，没有再次发送，也不会重复计费。如需再发一次，请编辑草稿并发送。'
              )
            : tr('会话已接收消息，未发给模型。消息已移出队列，仍保留在会话记录中。'),
          reason !== 'repeat' && text && tr(' 解决全局指令问题后，请编辑草稿并手动发送。'),
          attachments && tr(' 请重新添加附件。')
        ),
        text &&
          h(
            'details',
            null,
            h('summary', null, tr('查看暂停的消息')),
            h('pre', { dir: 'auto', tabIndex: 0 }, text)
          ),
        text && h('button', { type: 'button', onClick: () => act(true) }, tr('编辑草稿')),
        h('button', { type: 'button', onClick: () => act(false) }, tr('移除草稿'))
      )
    })
    if (review && !state.running)
      controls.unshift(
        h(
          'div',
          { key: 'review', role: 'status', className: 'ag-held-draft' },
          tr('仍有消息在队列中。再次发送前，请先核对队列和会话记录。')
        )
      )
    return controls
  }
  return function HeldDrafts({ agSession: id }) {
    const binding = scope.sessions.binding(id)
    return binding ? h(Drafts, { key: id, binding }) : null
  }
}
