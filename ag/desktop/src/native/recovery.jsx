import { tr } from '../i18n.ts'
import { bounded, diagnostic, interruptedText, references } from './recovery.mjs'
import { ownedEvent } from './receipts.mjs'

// DSH owns sending, failed sends, Continue and the connection state. AG adds
// Stop while a question or approval is open, the partial text of a reply that
// failed after it started, and a content-free diagnostic sample.
export function recoveryControls(React, scope, api, Icon, inputFor, useRun) {
  const { createElement: h, useEffect, useLayoutEffect, useSyncExternalStore, useRef } = React
  const connection = scope.get('connection')
  const interactions = scope.uiSession.pendingInteractions
  const ref = references()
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
    const run = useRun(id)
    const partial = useSource(eventSource, view => {
      const last = view?.entries.findLast(row =>
        ['turn/start', 'turn/end'].includes(ownedEvent(row, id, view.inheritedEventCount)?.type)
      )?.event
      return last?.type === 'turn/end' && last.data.reason.kind !== 'completed'
        ? interruptedText(view.entries)
        : ''
    })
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
            submissions: state.pendingSubmissions.map(x => ref(x.requestId)),
            generation: connection.generation.getSnapshot()?.id,
            connection: connected,
            open: state.openState,
            phase,
            state: pending ? 'waiting' : state.running ? 'running' : partial ? 'failed' : 'idle',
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
    }, [id, connected, state, phase, pending, run, input, eventSource, partial])
    if (!partial || state.running) return null
    return (
      <div className="ag-recovery">
        <details>
          <summary>{tr('查看未完成的回复')}</summary>
          <pre tabIndex={0} dir="auto">
            {partial}
          </pre>
        </details>
      </div>
    )
  }
  function Recovery({ agSession: id }) {
    const binding = scope.sessions.binding(id)
    return binding ? <Monitor key={id} id={id} binding={binding} /> : null
  }
  return { Pending, Recovery }
}
