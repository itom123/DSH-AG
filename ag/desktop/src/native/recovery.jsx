import { tr } from '../i18n.ts'
import { bounded, checkSession, diagnostic, interruptedText, references } from './recovery.mjs'
import {
  admissionView,
  admittedSince,
  draftInput,
  realmAdmissions,
  reconcileAdmissions
} from './admission.mjs'
import { heldTurn, ownedEvent, receiptState, recoveryNotice } from './receipts.mjs'
import { holdComposer } from './session-route.ts'

function interruptionLabel(ended, continuation) {
  // pi-ai can report an in-band refusal and a dropped stream identically,
  // even after visible text. Never infer retry eligibility from that text.
  if (ended?.failed && ended.end.data.reason.error?.code === 'PI_AI_ERROR' && ended.text.trim())
    return tr(
      '本轮中断，不会自动重发主请求。请核对结果和用量。如需补充，可另发消息说明还缺什么，可能再次计费。'
    )
  if (ended?.failed && continuation != null && continuation === ended.end.seq)
    return tr('本轮中断，不会自动重发主请求。请核对结果和用量。「继续生成」会发起新请求，可能再次计费。')
  return tr('本轮中断，不会自动重发主请求。请核对已有结果。')
}

export function recoveryControls(React, scope, api, Icon, inputFor, useRun) {
  const { createElement: h, useEffect, useLayoutEffect, useState, useSyncExternalStore, useRef } = React
  const connection = scope.get('connection')
  const interactions = scope.uiSession.pendingInteractions
  const ref = references()
  // Shared with the staged DSH send and command paths (scripts/workbench-ui.mjs
  // admitOnce, commandClient) and AG's other panels. It outlives this dock
  // across session switches and remounts, and its records outlive the page
  // through the account's client state.
  const ledger = realmAdmissions()
  const watchLedger = fn => ledger.subscribe(fn)
  function useSource(source, select = value => value) {
    return useSyncExternalStore(
      React.useCallback(fn => source?.subscribe(fn) ?? (() => {}), [source]),
      () => select(source?.getSnapshot())
    )
  }
  const pendingFor = id => interactions.getSnapshot().get(id)
  function usePending(id) {
    return useSource(interactions, map => map.get(id))
  }
  function focus(id) {
    const root = document.querySelector('[data-conversation-session="' + CSS.escape(id) + '"]')
    if (!root) return
    const request = pendingFor(id)
    if (!request) {
      inputFor(id)?.focus()
      return
    }
    const select = () => {
      if (request !== pendingFor(id)) return
      const control = root.querySelector(
        '[data-question-key] :is(textarea,[role="radio"],[role="checkbox"]):enabled'
      )
      control?.focus({ preventScroll: true })
    }
    const collapsed = root.querySelector('[data-question-key] header button[aria-expanded="false"]:enabled')
    if (!collapsed) return select()
    collapsed.click()
    requestAnimationFrame(select)
  }
  // DSH can hide and reveal the same request across header remounts. Keep
  // its in-flight Stop and feedback with that object, never the session ID.
  const stops = new WeakMap()
  const stopListeners = new Set()
  function watchStops(refresh) {
    stopListeners.add(refresh)
    return () => stopListeners.delete(refresh)
  }
  function publishStop(request, state) {
    if (state) stops.set(request, state)
    else stops.delete(request)
    for (const refresh of stopListeners) refresh()
  }
  // Outside the overlaid composer. Escape deliberately does not stop a turn
  // while DSH owns a pending interaction, and the normal Stop button is inert.
  function Pending({ id, graph }) {
    const current = usePending(id)
    const session = scope.sessions.binding(id)?.session
    const running = useSource(session, s => s?.running)
    const connected = useSource(connection.state)
    const readStop = () => {
      const state = stops.get(current)
      return state?.session === session ? state : undefined
    }
    const state = useSyncExternalStore(watchStops, readStop)
    const busy = state?.status === 'busy'
    const failed = state?.status === 'failed'
    const active = useRef()
    useLayoutEffect(() => {
      active.current = running && !graph ? current : undefined
      return () => {
        active.current = undefined
      }
    }, [current, running, graph])
    const previous = useRef()
    useEffect(() => {
      const restore = previous.current && !current
      previous.current = current
      if (!restore) return
      const frame = requestAnimationFrame(() => {
        if (document.activeElement === document.body && !document.querySelector('dialog[open]')) focus(id)
      })
      return () => cancelAnimationFrame(frame)
    }, [current, id])
    if (!current || current.review || (!running && !graph)) return null
    const live = () =>
      current === pendingFor(id) &&
      !current.review &&
      session === scope.sessions.binding(id)?.session &&
      session?.getSnapshot().running
    async function stop() {
      // Claim synchronously, even for two clicks before the busy render.
      if (active.current !== current || busy || readStop() !== state || !live()) return
      const attempt = { session, status: 'busy' }
      publishStop(current, attempt)
      let unconfirmed
      try {
        // bounded defers dispatch by a microtask. Cancel addresses a session,
        // so check the projection again before calling it.
        unconfirmed = await bounded(async () => {
          if (!live()) return false
          const result = await session.cancel()
          return !result?.ok
        })
      } catch {
        unconfirmed = true
      }
      if (readStop() === attempt)
        publishStop(current, unconfirmed && live() ? { session, status: 'failed' } : undefined)
    }
    return (
      <>
        {(failed || connected !== 'connected') && (
          <button type="button" onClick={() => connection.reconnect()}>
            {tr('重新连接')}
          </button>
        )}
        {current.kind === 'question' && (
          <button type="button" onClick={() => focus(id)} aria-label={tr('定位到当前问题')}>
            {tr('回答')}
          </button>
        )}
        {!graph && (
          <button type="button" disabled={busy} onClick={stop} aria-label={tr('停止当前回合')}>
            <Icon name="stop" />
            {failed ? tr('停止未确认') : tr('停止')}
          </button>
        )}
      </>
    )
  }
  function Monitor({ id, binding }) {
    const { session, eventSource } = binding
    const input = inputFor(id)
    const state = useSource(session)
    const phase = useSource(input?.state, s => s?.phase)
    const pending = usePending(id)
    const connected = useSource(connection.state)
    // The Host's own manual-retry eligibility drives native Continue generating.
    const continuation = useSource(session.projections?.faceOf('conversationContinuation'))
    // Sends whose receipt is unconfirmed. The ledger, not this dock, owns
    // them, so a session switch or remount neither clears nor replays them.
    const tracked = useSyncExternalStore(watchLedger, () => ledger.snapshot(id))
    const admission = admissionView(tracked, phase)
    useLayoutEffect(
      () =>
        ledger.bindEditor(
          id,
          input?.state,
          () => scope.sessions.binding(id) === binding && inputFor(id)?.state === input?.state
        ),
      [id, binding, input]
    )
    const inbox = session.projections?.faceOf('inbox')
    const run = useRun(id)
    const [interruption, setEnded] = useState()
    const [feedback, setNotice] = useState('')
    const held = useSource(eventSource, view => heldTurn(view, id, interruption?.end))
    const ended = !held && interruption?.binding === binding ? interruption : undefined
    const notice = useSource(eventSource, view =>
      feedback?.binding && feedback.binding !== binding ? '' : recoveryNotice(view, id, feedback)
    )
    const [uncertain, hold] = useState(false)
    // "Send something else" asks for an explicit review before unlocking.
    const [confirming, confirm] = useState(false)
    // Each "Check session" also reads the Host's history for tracked IDs.
    const [sweep, setSweep] = useState(0)
    const attempt = useRef()
    const delivery = useRef()
    const submitting = ['sending', 'submitting', 'adjudicating'].includes(phase)
    useLayoutEffect(() => {
      delivery.current = submitting ? ref({}) : undefined
      if (submitting) setNotice(value => (typeof value === 'object' ? '' : value))
    }, [submitting])
    const working =
      state.running || submitting || state.pendingSubmissions.length > 0 || state.awaitingFirstTurn
    useEffect(() => {
      function observe(first = false) {
        const win = eventSource.getSnapshot()
        if (win.sessionId && win.sessionId !== id) return
        const rows = first ? win.entries : (win.change?.entries ?? (win.change?.entry && [win.change.entry]))
        if (!rows || (win.change?.kind === 'prepend' && !first)) return
        const edge = type =>
          rows.findLast(row => ownedEvent(row, id, win.inheritedEventCount)?.type === type)?.event
        const start = edge('turn/start')
        const last = edge('turn/end')
        if (start) {
          setNotice(value => {
            if (value?.kind !== 'received') return ''
            const previous = win.entries.filter(row => row.event?.seq < start.seq)
            return receiptState(previous, id, value, win.inheritedEventCount) === 'received' ? value : ''
          })
        }
        if (start && (!last || start.seq > last.seq)) setEnded(undefined)
        else if (last) {
          setNotice(value => (['running', 'waiting'].includes(value) ? '' : value))
          const failed = last.data.reason.kind !== 'completed'
          setEnded(
            failed
              ? {
                  binding,
                  end: last,
                  failed: last.data.reason.kind === 'error',
                  text: interruptedText(eventSource.getSnapshot().entries)
                }
              : undefined
          )
        }
      }
      observe(true)
      const off = eventSource.subscribe(() => observe())
      return () => {
        off()
        attempt.current?.abort()
      }
    }, [id, binding, eventSource])
    // Late admission: the tracked ID appears in history or the Inbox, also
    // while this session was out of view, or before a restart. Beyond the
    // loaded window the Host's own history pages after the record's floor are
    // read (passive, bounded). An unchanged draft is cleared.
    useEffect(() => {
      const remote = scope.remote?.session
      const address = () => {
        const child = session.getSnapshot().subagent
        return child ? { kind: 'subagent', ...child.address } : { kind: 'session', sessionId: id }
      }
      return reconcileAdmissions({
        ledger,
        id,
        input,
        eventSource,
        inbox,
        conversation: scope.conversation,
        current: () =>
          scope.sessions.binding(id) === binding &&
          inputFor(id)?.state === input?.state &&
          !session.getSnapshot().removed,
        notify: (value, requestId, proof) => {
          // An older record cannot settle another send's untracked failure.
          hold(previous => (previous === true ? false : previous))
          // A tracked prompt admitted while this composer is still sending:
          // before any release that send can only be the unchanged resend
          // under the same request ID, so nothing arrived late. Show nothing,
          // as after an ordinary send.
          const own = ['sending', 'submitting', 'adjudicating'].includes(input?.state.getSnapshot().phase)
          setNotice(own ? '' : proof ? { kind: value, requestId, binding, ...proof } : value)
        },
        history:
          typeof remote?.page === 'function'
            ? (wanted, floor, signal) =>
                bounded(limit => admittedSince(remote, address(), floor, wanted, limit), signal)
            : undefined
      })
    }, [id, binding, input, eventSource, inbox, sweep])
    useEffect(() => {
      if (state.removed) ledger.forget(id)
    }, [state.removed, id])
    useEffect(() => {
      if (connected !== 'connected' && (working || pending)) {
        hold(true)
        setNotice('')
      }
    }, [connected, working, pending])
    // A send error already present when this dock mounts is old: the ledger
    // still holds that send, or it was settled meanwhile (for example by its
    // late admission). Re-holding would block a settled session on return.
    const mountedError = useRef(state.promptError)
    const trackedFailure = useSyncExternalStore(watchLedger, () =>
      ledger.promptFailures?.get(state.promptError?.error)
    )
    useLayoutEffect(() => {
      if (state.promptError === mountedError.current) return
      if (state.promptError?.op === 'send' && state.promptError.error.code?.startsWith('gateway/')) {
        // A late gateway result for a tracked send cannot create a second,
        // anonymous lock. The exact request may already have reconciled.
        if (trackedFailure?.id === id) {
          hold(false)
          return
        }
        setNotice('')
        confirm(false)
        // Tracked sends are held by the ledger, which survives remounts.
        if (!ledger.snapshot(id).records.length) hold(state.promptError)
      }
    }, [state.promptError, trackedFailure, id])
    useEffect(() => {
      if (!admission.held) confirm(false)
    }, [admission.held])
    const message = tr('发送结果未确认。请先核对会话，不会自动重发。')
    const unsettled = !!uncertain || admission.held
    const reviewing = !!admission.review || confirming === tracked.records
    useLayoutEffect(() => {
      if (unsettled && !pending) return holdComposer(scope.conversation.blocks, id, message)
    }, [unsettled, pending, id, message])
    const status =
      notice ||
      (unsettled
        ? 'uncertain'
        : reviewing
          ? 'review'
          : pending
            ? 'waiting'
            : ended?.failed
              ? 'failed'
              : working
                ? 'running'
                : 'idle')
    const ledgerState = reviewing
      ? 'review'
      : admission.held
        ? 'held'
        : !admission.tracked
          ? 'none'
          : tracked.records.every(record => record.released)
            ? 'released'
            : 'checked'
    // Snapshot at most four times per second. Only immutable categories,
    // booleans and local reference numbers leave the renderer.
    useEffect(() => {
      let timer
      const record = () => {
        timer = undefined
        const root = document.querySelector('[data-conversation-session="' + CSS.escape(id) + '"]')
        const card = root?.querySelector('[data-question-key],[data-approval-key]')
        const field = card?.querySelector('textarea')
        const question = pending?.snapshot?.()
        const active = document.activeElement
        const win = eventSource.getSnapshot()
        const event =
          win.change.entries?.at(-1)?.event ?? win.change.entry?.event ?? win.entries.at(-1)?.event
        api.health(
          diagnostic({
            session: ref(id),
            request: ref(pending?.key),
            command: ref(run?.command),
            delivery: delivery.current,
            submissions: state.pendingSubmissions.map(x => ref(x.requestId)),
            generation: connection.generation.getSnapshot()?.id,
            connection: connected,
            open: state.openState,
            phase,
            state: status,
            running: state.running,
            pending: pending?.review ? 'review' : (pending?.kind ?? 'none'),
            questions: pending?.questions?.length,
            index: card
              ? Number(card.querySelector('section')?.getAttribute('aria-labelledby')?.split('-').at(-1))
              : undefined,
            channel: question?.channel,
            waiting: question?.waitState,
            answerable: pending?.answerable,
            focus:
              field && active === field
                ? 'answer'
                : card?.contains(active)
                  ? 'action'
                  : active?.isContentEditable
                    ? 'editor'
                    : 'elsewhere',
            locked: field?.disabled,
            modal: !!document.querySelector('dialog[open]'),
            inert: !!card?.closest('[inert]'),
            blocked: !!scope.conversation.blocks.storeFor(id).getSnapshot(),
            hasDraft: !!input?.state.getSnapshot().draft,
            visible: !document.hidden,
            graph: run ? (run.done ? (run.error ? 'failed' : 'done') : 'active') : 'none',
            admission: ledgerState,
            unconfirmed: tracked.records.length,
            revision: win.revision,
            event: event?.type,
            seq: event?.seq,
            lastEventMs: event?.time
          })
        )
      }
      const queue = () => {
        timer ??= setTimeout(record, 250)
      }
      const releases = [
        eventSource.subscribe(queue),
        pending?.subscribe?.(queue),
        input?.state.subscribe(queue)
      ]
      for (const key of ['focusin', 'visibilitychange', 'input']) document.addEventListener(key, queue)
      queue()
      return () => {
        clearTimeout(timer)
        for (const off of releases) off?.()
        for (const key of ['focusin', 'visibilitychange', 'input']) document.removeEventListener(key, queue)
      }
    }, [id, connected, state, status, phase, pending, run, input, eventSource, ledgerState, tracked])
    async function verify() {
      if (attempt.current) return
      const active = (attempt.current = new AbortController())
      setNotice('checking')
      try {
        const result = await bounded(signal => checkSession(scope, binding, signal), active.signal)
        if (active.signal.aborted) return
        const busy = ['sending', 'submitting', 'adjudicating'].includes(input?.state.getSnapshot().phase)
        if (result === 'idle' && !busy) {
          hold(false)
          // Hand the draft back. An unchanged resend reuses the tracked ID,
          // a different message still asks for review.
          ledger.check(id)
        }
        setNotice(result === 'idle' && busy ? 'running' : result)
      } catch {
        if (!active.signal.aborted) setNotice('offline')
      } finally {
        attempt.current = undefined
        // Admissions outside the loaded window settle from the Host's history.
        if (!active.signal.aborted && ledger.snapshot(id).records.length) setSweep(n => n + 1)
      }
    }
    // Same request ID and delivery mode as the unconfirmed prompt: the Host
    // keeps at most one of them. Never offered for an edited draft.
    const retry = admission.resend
    const draft = input?.state.getSnapshot()
    const edited =
      !!input && draftInput(retry?.draft) === input.state && draft?.draftRev !== retry?.draft?.rev
    const canResend = admission.held && retry && !edited && connected === 'connected'
    function resend() {
      const now = input?.state.getSnapshot()
      if (
        !canResend ||
        ledger.snapshot(id) !== tracked ||
        ledger.pending(id) ||
        now?.phase !== 'plain' ||
        now.draftRev !== draft.draftRev ||
        now.draft.trimStart().startsWith('/')
      )
        return
      hold(false)
      setNotice('')
      input.submit(retry.mode, 'click')
    }
    // Explicit review: the earlier prompt may still arrive, and the user
    // accepts a separate message (or turn). Only the reviewed editor revision
    // can be submitted. "Continue generating" is chosen again natively. A
    // full ledger sends this one prompt untracked; a storage failure permits
    // this prompt once without confirmation of the device write. A refused
    // command still claimed in the composer runs unchanged; a bare command
    // line was consumed and is typed again.
    function proceed() {
      const review = admission.review
      // A stale click cannot approve a newer warning for the same session.
      const current = ledger.snapshot(id)
      if (current.review !== review || ledger.pending(id) || (!review && confirming !== current.records))
        return
      if (review && review.kind !== 'continue' && !ledger.reviewMatches(id, input)) {
        ledger.dismiss(id)
        return
      }
      const revoke = ledger.release(id)
      hold(false)
      confirm(false)
      setNotice('')
      if (
        review?.kind === 'prompt' ||
        review?.kind === 'full' ||
        review?.kind === 'storage' ||
        (review?.kind === 'command' && input?.state.getSnapshot().phase === 'claimed')
      ) {
        try {
          input?.submit(review.mode, 'click')
        } finally {
          // DSH may reject a submit before it ever reaches admitOnce (e.g.
          // an upload failed). Never carry its exception to another attempt.
          if (revoke) {
            const busy = () =>
              ['sending', 'submitting', 'adjudicating'].includes(input?.state.getSnapshot().phase)
            if (!busy()) revoke()
            else {
              const off = input.state.subscribe(() => {
                if (busy()) return
                off()
                revoke()
              })
            }
          }
        }
      } else if (!review || review.kind === 'command') requestAnimationFrame(() => input?.focus())
    }
    function cancel() {
      ledger.dismiss(id)
      confirm(false)
    }
    // A refused send still needs its review while DSH owns an interaction.
    if (
      (pending && !admission.review) ||
      (!unsettled && !reviewing && !notice && !ended?.failed && !ended?.text && state.openState !== 'error')
    )
      return null
    const safeResend = tracked.records.some(record => record.deduped && !record.released)
    const label =
      notice === 'checking'
        ? tr('正在核对会话…')
        : admission.review?.kind === 'continue'
          ? tr('上一条消息仍可能送达。继续生成会另起一轮，可能多一次回复和计费。确认后请再点「继续生成」。')
          : admission.review?.kind === 'full'
            ? tr(
                '太多会话的消息仍未确认送达，暂时无法再追踪新的发送。请先到这些会话核对；也可以不追踪直接发送这一条，若它的回执也丢失，再发可能多一次回复和计费。'
              )
            : admission.review?.kind === 'storage'
              ? tr(
                  '这条消息还没有发出：本机加密存储没能保存它的发送记录。可以稍后重试；也可以不保存记录直接发送这一条，若应用随后意外退出，重开后不会提醒它可能已送达，再发可能多一次回复和计费。'
                )
              : reviewing
                ? admission.review?.kind === 'command'
                  ? tr(
                      '上一条消息仍可能送达。这条命令会另外发起模型请求，可能多一次回复和计费。确认后才运行。'
                    )
                  : tr('上一条消息仍可能送达。确认后，这次发送会成为另一条消息，可能多一次回复和计费。')
                : ({
                    offline: tr('无法确认连接。请检查工作区连接后重试。'),
                    running: tr('任务仍在运行或排队。请等待完成或停止当前任务。'),
                    waiting: tr('请先处理待回答的问题或审批。'),
                    idle: safeResend
                      ? tr('会话已空闲。原样再发会沿用原请求编号，不会重复；改写后发送需再次确认。')
                      : tr('会话已空闲。核对历史和工具结果后可手动发送。'),
                    delivered: tr('会话记录中已有之前的消息，输入框中的原文已移除。'),
                    withdrawn: tr('会话已接收上一条消息。消息在发送给模型前已移出队列。'),
                    unverified: tr('无法核实上一条消息的回执。请核对会话后再发送。'),
                    late: tr('会话记录中已有之前的消息。')
                  }[notice] ?? (unsettled ? message : interruptionLabel(ended, continuation)))
    return (
      <div className="ag-recovery" data-ag-admission={unsettled || reviewing ? id : undefined}>
        <div role="status">{label}</div>
        {reviewing ? (
          <>
            {/* May add a second reply and charge: never styled like Cancel. */}
            <button type="button" onClick={proceed} data-ag-tone="danger">
              {admission.review?.kind === 'continue'
                ? tr('确认')
                : admission.review?.kind === 'full'
                  ? tr('不追踪，直接发送')
                  : admission.review?.kind === 'command'
                    ? tr('确认运行')
                    : admission.review?.kind === 'storage'
                      ? tr('不保存记录，直接发送')
                      : admission.review
                        ? tr('作为新消息发送')
                        : tr('解除并编辑')}
            </button>
            <button type="button" onClick={cancel}>
              {tr('取消')}
            </button>
          </>
        ) : (
          <>
            {(notice === 'offline' || unsettled) && (
              <button
                type="button"
                onClick={() => {
                  connection.reconnect()
                  setNotice('offline')
                }}
                disabled={notice === 'checking'}
              >
                {tr('重新连接')}
              </button>
            )}
            <button
              type="button"
              disabled={notice === 'checking'}
              onClick={verify}
              data-ag-tone={unsettled ? 'primary' : undefined}
            >
              <Icon name="refresh" />
              {tr('核对会话')}
            </button>
            {canResend && (
              <button
                type="button"
                disabled={notice === 'checking'}
                onClick={resend}
                title={tr('沿用原请求编号，至多留下一条消息。')}
              >
                {tr('原样重发')}
              </button>
            )}
            {admission.held && (
              <button type="button" disabled={notice === 'checking'} onClick={() => confirm(tracked.records)}>
                {tr('另发新消息…')}
              </button>
            )}
          </>
        )}
        {ended?.text && (
          <details>
            <summary>{tr('查看未完成的回复')}</summary>
            <pre tabIndex={0} dir="auto">
              {ended.text}
            </pre>
          </details>
        )}
      </div>
    )
  }
  function Recovery({ agSession: id }) {
    const binding = scope.sessions.binding(id)
    return binding ? <Monitor key={id} id={id} binding={binding} /> : null
  }
  return { Pending, Recovery, usePending }
}
