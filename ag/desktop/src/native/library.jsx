import { tr } from '../i18n.ts'
import { sessionRef } from '../activity.ts'
import { localRecords } from './local.jsx'
import { threadTree, lastText, mainThread, titleOf, threadNames, handoffText, ownerOf } from './threads.ts'
import { sessionRoute } from './session-route.ts'
import { effortName } from '../thinking.ts'
import { contextSize, pressureValue } from '../capabilities.ts'
import { contextEstimate } from './context.jsx'
import { handoffOnce, realmAdmissions } from './admission.mjs'
import { bounded } from './recovery.mjs'

// Session.command only acknowledges a match. Require exactly one new invocation
// in this binding's contiguous journal, up to the Host's post-command read.
function forkSucceeded(before, entries, through) {
  const last = before.at(-1)
  if (entries[before.length - 1] !== last || entries.at(-1)?.event.seq !== through) return false
  let commandId, done
  let seq = last.event.seq
  for (let i = before.length; i < entries.length; i++) {
    const { type, event } = entries[i]
    if (type !== 'event' || event.seq !== ++seq) return false
    const data = event.data
    if (event.type === 'command/run') {
      if (
        commandId ||
        data.name !== 'permission' ||
        data.args !== ' always-ask' ||
        data.source.kind !== 'user'
      )
        return false
      commandId = data.commandId
      if (typeof commandId !== 'string' || !commandId.trim()) return false
    } else if (event.type === 'command/done') {
      if (
        !commandId ||
        done ||
        data.commandId !== commandId ||
        data.kind !== 'success' ||
        event.seq !== through
      )
        return false
      done = true
    }
  }
  if (!done) return false
  if (
    before.some(
      ({ event }) =>
        (event.type === 'command/run' || event.type === 'command/done') && event.data.commandId === commandId
    )
  )
    return false
  // A no-op switch needn't write either knob. Reject any visible contradiction.
  const approval = entries.findLast(({ event }) => event.type === 'approval/policy')
  const sandbox = entries.findLast(({ event }) => event.type === 'sandbox/mode')
  return (
    (!approval || approval.event.data.policy === 'ask') &&
    (!sandbox || sandbox.event.data.mode === 'danger-full-access') &&
    commandId
  )
}

// The follow and control streams can trail the RPC. Observe the existing
// binding until both catch up, without repeating the command or the read.
async function forkReadback(ctx, binding, permissions, floor, signal) {
  // DSH derives permissions.currentValue from sandbox + approval. The preset
  // event alone can survive a failed approval write.
  const read = await ctx.remote.session.projections({ sessionId: binding.sessionId }, signal)
  signal.throwIfAborted()
  const cut = read.value
  if (
    read.ok !== true ||
    cut?.kind !== 'sequenced' ||
    cut.values?.permissions?.currentValue !== 'always-ask' ||
    !Number.isSafeInteger(cut.asOfSeq) ||
    cut.asOfSeq < floor + 2
  )
    throw Error()
  const source = binding.eventSource
  const caughtUp = () =>
    source.getSnapshot().entries.at(-1)?.event.seq >= cut.asOfSeq &&
    permissions.getSnapshot()?.currentValue === 'always-ask'
  if (!caughtUp()) {
    let resume
    const ready = new Promise(resolve => {
      resume = resolve
    })
    const observe = () => {
      if (caughtUp()) resume()
    }
    const stopEvents = source.subscribe(observe)
    let stopPermissions
    try {
      stopPermissions = permissions.subscribe(observe)
      signal.addEventListener('abort', resume, { once: true })
      await ready
      signal.throwIfAborted()
    } finally {
      stopEvents()
      stopPermissions?.()
      signal.removeEventListener('abort', resume)
    }
  }
  return cut.asOfSeq
}

export function sessionLibrary(React, api, read, parts, ctx, Tooltip, useRun) {
  const { createElement: h, useCallback, useState, useEffect, useRef, useSyncExternalStore, useMemo } = React
  const { Icon, useProfile } = parts
  const { sessions, uiWorkspace } = ctx
  const state = () => sessions.list.getSnapshot()
  const useList = () =>
    useSyncExternalStore(
      useCallback(cb => sessions.list.subscribe(cb), []),
      state
    )
  const listeners = new Set()
  let request
  const present = (id, error = '', page) => {
    request = { id, error, ...page }
    for (const l of listeners) l()
  }
  const subscribe = fn => {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  const active = () => mainThread(state())
  const generation = () => ctx.get?.('connection')?.generation?.getSnapshot()
  // One library per account's native view. Keep only published copy IDs in
  // this connection generation, across dialog closes. A reminder says
  // nothing about later permission choices and is never a save receipt.
  const forkWarnings = new WeakMap()
  function forkWarning(id) {
    const row = state().byId[id]
    if (!row || row.id !== id || row.origin === 'subagent') return
    return forkWarnings.get(ctx.get?.('connection')?.generation?.getSnapshot())?.get(id)
  }
  const forkMessage = () =>
    tr(
      '创建此分叉时，AG 未能确认已保存「每次询问」。分叉可能沿用原权限。发送消息、转交或运行工具前，请核对这份副本的权限。无法确认时，请先不要使用它。'
    )
  async function holdOwner(root, signal) {
    if (!root) throw Error('unavailable')
    const owner = sessions.retain(root, { source: 'controllerOperation', signal })
    // DSH uses the signal to cancel the initial wait only. Release the
    // retained event connection ourselves on unmount, cancellation or error.
    const release = () => owner.release()
    signal.addEventListener('abort', release, { once: true })
    try {
      const { session } = await owner.ready
      signal.throwIfAborted()
      const snap = session.getSnapshot()
      if (snap.openState !== 'open' || snap.removed) throw Error('unavailable')
    } catch (e) {
      signal.removeEventListener('abort', release)
      if (!signal.aborted) release()
      throw e
    }
  }
  function target(id) {
    const entry = state().byId[id]
    if (!entry) throw Error(tr('找不到此会话。请刷新列表或检查它是否已归档。'))
    const address = sessions.subagentAddress(id)
    if (!address && entry.origin === 'subagent') throw Error(tr('子会话尚未载入，请刷新父会话。'))
    return address ?? id
  }
  async function open(id, close, parent, review) {
    if (!state().byId[id] && parent) await sessions.refreshProjections(parent)
    if (!state().byId[id]) await sessions.refresh()
    const next = target(id)
    const notice = review && next === id && forkWarning(id)
    if (notice) return review({ id, notice })
    uiWorkspace.openSession(next)
    close?.()
  }
  async function view(id, parent, review) {
    const owner = request
    try {
      await open(id, undefined, parent, review)
    } catch (e) {
      // The parent is only a projection refresh hint. The open failed.
      if (request === owner) present(undefined, e.message)
    }
  }
  async function loadBranch(id) {
    const parents = new Set()
    let at = id
    while (at && !parents.has(at) && parents.size < 32) {
      parents.add(at)
      const item = state().byId[at]
      at = item?.origin === 'subagent' ? item.parentId : undefined
    }
    for (const item of [...parents].reverse()) await sessions.refreshProjections(item)
  }
  function excerpt(id) {
    return lastText(sessions.binding(id)?.eventSource.getSnapshot().entries ?? [])
  }
  function seededDraftMirror() {
    // Status reports synchronously. Only a seeded page skips nonempty plain writes.
    let seeded = false
    try {
      const stop = api.draftStatus?.(status => {
        seeded = status?.active === true
      })
      if (typeof stop === 'function') stop()
      return seeded
    } catch {
      return false
    }
  }
  function Preview({ item, source, sourceView, sourceGeneration, onClose, back, names }) {
    const [note, write] = useState(''),
      [quote, edit] = useState(''),
      [placed, markPlaced] = useState(false),
      [busy, wait] = useState(false),
      [error, fail] = useState('')
    const [info, set] = useState()
    // The target may still admit an earlier prompt, or too many sessions are
    // unconfirmed to track this one: a separate or untracked handoff needs the
    // user's explicit choice in this panel, as does a failed save. Each
    // choice answers only the refusal it was shown for.
    const [held, showReview] = useState()
    const warning = useRef()
    const review = choice => {
      warning.current = choice
      showReview(choice)
    }
    const lock = useRef(false)
    const ref = useRef(null)
    const progress = useRun(item.id)
    const p = useProfile()
    const sameSource = () =>
      !!source &&
      active() === sourceView &&
      generation() === sourceGeneration &&
      state().byId[source]?.id === source
    const suggested = sameSource() ? excerpt(source) : ''
    function checkReady(binding) {
      const snap = binding.session.getSnapshot()
      if (
        snap.openState !== 'open' ||
        snap.removed ||
        snap.running ||
        (snap.subagent && snap.subagent.address.mode !== 'continuable')
      )
        throw Error(tr('目标会话尚未就绪或只读。'))
    }
    async function prepare(binding) {
      checkReady(binding)
      const models = ctx.modelDirectories.directoryFor(item.id)
      await models.load()
      const dir = models.store.getSnapshot(),
        sel = dir.current
      const profile = await read(api.profile())
      const route = sessionRoute(profile, sel)
      if (
        !route ||
        !sel ||
        dir.routable === false ||
        route.issue ||
        route.model !== sel.model ||
        !profile.groups.some(g => g.groupId === route.group && g.linked)
      )
        throw Error(tr('请先打开目标会话，确认授权分组和模型。'))
      const model = profile.catalogs[route.group]?.find(m => m.id === sel.model)
      const pressure = binding.session.projections.faceOf('contextPressure').getSnapshot()
      return {
        selection: sel,
        name: route.name,
        model,
        tokens: pressureValue(pressure),
        window: contextSize(model)
      }
    }
    useEffect(() => {
      const controller = new AbortController()
      let r
      void (async () => {
        try {
          if (item.branch) await holdOwner(ownerOf(state(), item.id), controller.signal)
          r = sessions.retain(target(item.id), {
            source: 'controllerOperation',
            facets: { conversation: true },
            signal: controller.signal
          })
          const binding = await r.ready
          const result = await prepare(binding)
          if (!controller.signal.aborted) {
            ref.current = r
            set(result)
          }
        } catch {
          if (!controller.signal.aborted) fail(tr('目标不可用。请先打开目标会话，确认分组、模型和权限。'))
        }
      })()
      return () => {
        ref.current = null
        controller.abort()
        r?.release()
      }
    }, [item.id])
    const invalid =
      busy ||
      placed ||
      !info ||
      !p ||
      (!!error && !ref.current) ||
      (!note.trim() && !quote.trim()) ||
      note.length + quote.length > 24000 ||
      item.running ||
      (progress && !progress.done)
    async function deliver(draft, choice) {
      if (invalid || lock.current || (choice && warning.current !== choice)) return
      const owner = request
      const r = ref.current
      const ownsPreview = () => request === owner && ref.current === r
      const confirmed = choice?.reason ?? false
      lock.current = true
      wait(true)
      fail('')
      review(undefined)
      try {
        const text = handoffText(note, quote)
        // Only the fallback store limits the final plain copy, including localized quote framing.
        if (draft && new TextEncoder().encode(text).byteLength > 65536 && !seededDraftMirror())
          throw Error(tr('草稿超过 65,536 字节。请缩短消息或引用后再保存。'))
        const binding = r?.binding
        const session = binding?.session
        const sameSessions = () =>
          sameSource() &&
          source !== item.id &&
          state().byId[item.id]?.id === item.id &&
          r.binding === binding &&
          binding.session === session &&
          session?.sessionId === item.id
        const check = () => {
          if (!binding || !ownsPreview() || !sameSessions())
            throw Error(tr('会话已切换。请返回会话列表，核对来源和目标后再转交。'))
        }
        check()
        const prior = draft ? undefined : (choice?.records ?? realmAdmissions().snapshot(item.id).records)
        const latest = await prepare(binding)
        check()
        if (
          latest.selection.provider !== info.selection.provider ||
          latest.selection.model !== info.selection.model ||
          latest.selection.reasoningEffort !== info.selection.reasoningEffort
        ) {
          set(latest)
          throw Error(tr('目标模型已变更，请核对后重新发送。'))
        }
        const input = ctx.conversation.input.for(binding.ctx)
        const snapshot = input.state.getSnapshot()
        if (draft) {
          const saved = await read(api.unsent(item.id))
          check()
          if (sessions.binding(item.id) !== binding) throw Error(tr('目标会话尚未就绪或只读。'))
          checkReady(binding)
          const now = input.state.getSnapshot()
          if (
            saved ||
            now.phase !== 'plain' ||
            now.draft ||
            now.attachmentIds?.length ||
            now.occurrences?.length ||
            now.draftRev !== snapshot.draftRev
          )
            throw Error(tr('目标已有草稿，已保留。请先处理原草稿。'))
          input.setDraft(text)
          try {
            input.persistDraft?.()
            await read(api.unsent(item.id, text))
          } catch {
            // The device-wide limits can still refuse a valid note. Never roll back a live editor.
            if (!ownsPreview()) return
            markPlaced(true)
            fail(tr('文字已放入目标输入框，未发送。本机副本可能未保存。请先核对目标草稿，避免重复转交。'))
            wait(false)
            return
          }
        } else {
          if (session.getSnapshot().running || session.getSnapshot().removed || snapshot.phase !== 'plain')
            throw Error(tr('目标正在执行或等待确认，请稍后重试。'))
          // Plain prompt, never a slash command. Native policy, route, billing,
          // audit and delegated-session handling remain in the target Session.
          // The target's admission ledger applies as in its composer, also for
          // records restored from an earlier page or launch: an unchanged retry
          // keeps its request ID, anything else behind an unconfirmed prompt
          // waits for the explicit choice below, and nothing is resent
          // automatically (admission.mjs handoffOnce).
          const result = await handoffOnce(session, text, realmAdmissions(), confirmed, {
            input,
            conversation: ctx.conversation,
            active: () =>
              ref.current === r &&
              request === owner &&
              sameSessions() &&
              !session.getSnapshot().removed &&
              !session.getSnapshot().running &&
              input.state.getSnapshot().phase === 'plain',
            prior,
            separate: choice?.separate
          })
          if (!result?.ok && !ownsPreview()) return
          if (result?.error?.code === 'ag/admission-unsaved') {
            review({ reason: 'storage', records: prior, separate: confirmed === 'unconfirmed' })
            throw Error(
              tr(
                '这条消息还没有发出：本机加密存储没能保存它的发送记录。可以稍后重试；也可以不保存记录直接发送这一条，若应用随后意外退出，重开后不会提醒它可能已送达，再发可能多一次回复和计费。'
              )
            )
          }
          if (result?.error?.code === 'ag/admission-cancelled') check()
          if (
            result?.error?.code === 'ag/admission-pending' ||
            result?.error?.code === 'ag/admission-cancelled'
          )
            throw Error(tr('目标正在执行或等待确认，请稍后重试。'))
          if (result?.error?.code === 'ag/admission-unconfirmed') {
            review({ reason: 'unconfirmed', records: realmAdmissions().snapshot(item.id).records })
            throw Error(
              tr('目标会话的上一条消息仍可能送达。确认后，这次转交会成为另一条消息，可能多一次回复和计费。')
            )
          }
          if (result?.error?.code === 'ag/admission-full') {
            review({ reason: 'full', records: prior })
            throw Error(
              tr(
                '太多会话的消息仍未确认送达，暂时无法再追踪新的发送。请先到这些会话核对；也可以不追踪直接发送这一条，若它的回执也丢失，再发可能多一次回复和计费。'
              )
            )
          }
          if (!result?.ok) throw Error(tr('目标未确认收到。请检查原会话后再试。'))
          // A dismissed preview still owns its accepted reply edge, never a later dialog.
          if (generation() === sourceGeneration) {
            try {
              await read(api.replyTo(item.id, source))
            } catch {
              // The shortcut is optional. Its failure must not unlock another submission.
            }
          }
        }
        // An accepted prompt must not be submitted twice if navigation fails.
        if (!ownsPreview() || !sameSessions()) return
        onClose()
        if (!request && sameSource()) void view(item.id)
      } catch (e) {
        if (!ownsPreview()) return
        fail(e.message)
        lock.current = false
        wait(false)
      }
    }
    return (
      <section className="ag-transfer">
        <button type="button" disabled={busy} onClick={back}>
          <Icon name="back" />
          {tr('返回会话列表')}
        </button>
        <div className="ag-connection">
          <span title={names.hint(state().byId[source])}>{names.label(state().byId[source])}</span>
          <Icon name="send" />
          <strong title={names.hint(state().byId[item.id])}>{titleOf(item)}</strong>
        </div>
        {info && (
          <div className="ag-target-meta">
            {info.name} · {info.selection.model} ·{' '}
            {effortName(info.selection.reasoningEffort ?? info.model?.defaultEffort)} ·{' '}
            {contextEstimate(info.tokens, info.window)} tokens
          </div>
        )}
        <label>
          {tr('转交内容')}
          <textarea
            rows={4}
            value={note}
            readOnly={placed}
            disabled={busy}
            onChange={e => {
              review(undefined)
              write(e.target.value)
            }}
            maxLength={24000}
            placeholder={tr('写下要交给目标会话的任务，或请它复核一段回答。')}
          />
        </label>
        {quote ? (
          <label>
            {tr('引用的回答')}
            <textarea
              rows={4}
              value={quote}
              readOnly={placed}
              disabled={busy}
              onChange={e => {
                review(undefined)
                edit(e.target.value)
              }}
              maxLength={24000}
            />
          </label>
        ) : suggested ? (
          <button
            type="button"
            className="ag-add-quote"
            disabled={busy || placed}
            onClick={() => {
              review(undefined)
              edit(suggested)
            }}
          >
            {tr('引用上一条回答')}
          </button>
        ) : null}
        <p>
          {tr('只转交上方文字。直接发送会按目标会话的分组、模型与权限执行，可能产生费用。草稿不会发起请求。')}
        </p>
        {item.branch && <p className="ag-route-note">{tr('子会话回复可能唤醒上级，产生额外请求。')}</p>}
        {forkWarning(item.id) && <p role="alert">{forkMessage()}</p>}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={!!invalid} onClick={() => deliver(true)}>
            {tr('放入目标草稿')}
          </button>
          <button type="button" className="ag-apply" disabled={!!invalid} onClick={() => deliver(false)}>
            {tr('确认发送')}
          </button>
          {held && (
            <button type="button" disabled={!!invalid} onClick={() => deliver(false, held)}>
              {held.reason === 'storage'
                ? tr('不保存记录，直接发送')
                : held.reason === 'full'
                  ? tr('不追踪，直接发送')
                  : tr('仍然转交')}
            </button>
          )}
        </footer>
      </section>
    )
  }
  const Local = localRecords(React, api, read, Icon, sessions, open)
  function Menu({ initial, close }) {
    const p = useProfile(),
      list = useList(),
      dialog = useRef(null)
    const source = initial.id ?? mainThread(list)
    const [mode, switchTo] = useState('all'),
      [query, search] = useState(''),
      [busy, wait] = useState(false),
      [error, fail] = useState(initial.error)
    const [to, select] = useState(),
      [max, more] = useState(80)
    function choose(id) {
      // An explicit composer source can differ from the main view. Freeze both
      // when selecting a destination so a refresh cannot relabel an edited quote.
      select(id && { id, source, view: mainThread(list), generation: generation() })
    }
    const [pending, loading] = useState(false)
    const lock = useRef(false)
    function forkChoice(row) {
      if (!row) return
      return { row, initial, view: active(), generation: ctx.get('connection')?.generation.getSnapshot() }
    }
    const [choice, showFork] = useState(() => forkChoice(initial.fork))
    const fork = choice?.row
    const currentFork = useRef(choice)
    function confirm(next) {
      currentFork.current = next
      showFork(next)
    }
    function createFork(choice) {
      if (
        !choice ||
        lock.current ||
        !dialog.current?.open ||
        currentFork.current !== choice ||
        request !== choice.initial
      )
        return
      // A retry gets its own callback, even when the same row is still selected.
      confirm({ ...choice })
      return action(() => clone(choice))
    }
    const [review, showReview] = useState(initial.review)
    const currentReview = useRef(initial.review)
    const cancelReview = useRef(null)
    const sameFork = review && forkWarning(review.id) === review.notice
    function reviewFork(choice) {
      currentReview.current = choice
      showReview(choice)
    }
    function inspectFork(choice) {
      if (!dialog.current?.open || currentReview.current !== choice) return
      reviewFork()
      const { id, notice } = choice
      if (forkWarning(id) !== notice || target(id) !== id) throw Error(tr('会话已切换，请重试。'))
      return open(id, close)
    }
    const names = useMemo(() => threadNames(list), [list])
    const rows = useMemo(
      () =>
        threadTree(
          list,
          p?.pins ?? [],
          query,
          mode === 'branch' ? source : undefined,
          mode === 'children',
          names
        ),
      [list, query, mode, p?.pins, source, names]
    )
    const entries = useMemo(
      () => threadTree(list, p?.pins ?? [], '', undefined, false, names),
      [list, p?.pins, names]
    )
    const destination = entries.find(r => r.id === to?.id)
    const reply = p?.replies?.find(edge => edge.to === source)
    const returnTo = entries.find(r => r.id === reply?.from)
    const progress = useRun(source)
    const live = progress && !progress.done
    function reset() {
      reviewFork()
      choose()
      confirm()
      fail('')
    }
    async function action(fn) {
      if (lock.current) return
      lock.current = true
      wait(true)
      fail('')
      try {
        await fn()
      } catch (e) {
        fail(e.message)
      } finally {
        lock.current = false
        wait(false)
      }
    }
    async function refresh() {
      loading(true)
      try {
        await sessions.refresh()
        if (source) await loadBranch(source)
      } catch {
        fail(previous => previous || tr('会话列表暂时无法更新。可以稍后重试。'))
      } finally {
        loading(false)
      }
    }
    useEffect(() => {
      const el = dialog.current
      el.showModal()
      void refresh()
      return () => el.close()
    }, [])
    useEffect(() => {
      if (review && !busy) cancelReview.current?.focus()
    }, [review, busy])
    async function clone({ row, view: previousView, generation }) {
      const previous = state().byId
      const entry = previous[row.id]
      if (
        entry?.id !== row.id ||
        (entry.origin === 'subagent') !== row.branch ||
        active() !== previousView ||
        ctx.get('connection')?.generation.getSnapshot() !== generation
      ) {
        confirm()
        throw Error(tr('会话已切换，请重试。'))
      }
      if (live || row.running || entry.running) throw Error(tr('请等待当前任务结束再分叉。'))
      let id, created
      const fresh = child =>
        sessionRef(child) && child !== row.id && child !== source && !Object.hasOwn(previous, child)
      const unconfirmed = child => {
        confirm()
        if (generation && typeof generation === 'object' && child === created && fresh(child)) {
          if (!forkWarnings.has(generation)) forkWarnings.set(generation, new Map())
          forkWarnings.get(generation).set(child, Symbol())
        }
        return Error(forkMessage())
      }
      try {
        // DSH can publish the child and then fail workspace attachment or rename.
        const onCreated = child => {
          created = child
        }
        id = await uiWorkspace.forkSession(row.id, row.branch ? onCreated : undefined, {
          allowMigration: false
        })
      } catch {
        if (created) throw unconfirmed(created)
        throw Error(tr('还没有可分叉的完整轮次，或记录暂时无法读取。'))
      }
      if (row.branch) {
        let saved = false
        try {
          if (id !== created || !fresh(id)) throw Error()
          const signal = AbortSignal.timeout(15000)
          await sessions.using(id, { source: 'controllerOperation', signal }, async ref => {
            const binding = ref.binding
            const { session, eventSource } = binding
            const permissions = session.projections.faceOf('permissions')
            const check = () => {
              signal.throwIfAborted()
              const snap = session.getSnapshot()
              const connection = ctx.get('connection')
              if (
                !dialog.current?.open ||
                active() !== previousView ||
                !generation ||
                connection?.state.getSnapshot() !== 'connected' ||
                connection.generation.getSnapshot() !== generation ||
                sessions.binding(id) !== binding ||
                binding.session !== session ||
                binding.eventSource !== eventSource ||
                ref.sessionId !== id ||
                binding.sessionId !== id ||
                session.sessionId !== id ||
                snap.sessionId !== id ||
                snap.openState !== 'open' ||
                snap.running ||
                snap.removed ||
                snap.subagent ||
                state().byId[id]?.id !== id ||
                target(id) !== id
              )
                throw Error()
            }
            const before = eventSource.getSnapshot().entries
            const last = before.at(-1)
            if (last?.type !== 'event' || !Number.isSafeInteger(last.event.seq) || last.event.seq < 0)
              throw Error()
            const verify = through => {
              check()
              if (permissions.getSnapshot()?.currentValue !== 'always-ask') throw Error()
              const command = forkSucceeded(before, eventSource.getSnapshot().entries, through)
              if (!command) throw Error()
              return command
            }
            const receipt = await bounded(async limit => {
              check()
              if (eventSource.getSnapshot().entries !== before) throw Error()
              const result = await session.command('/permission always-ask')
              if (result?.ok !== true || result.value?.matched !== true) throw Error()
              check()
              const through = await forkReadback(ctx, binding, permissions, last.event.seq, limit)
              const command = verify(through)
              const reply = await read(api.forkSaved(id, command, through))
              if (
                reply?.saved !== true ||
                reply.session !== id ||
                reply.command !== command ||
                reply.through !== through
              )
                throw Error()
              return reply
            }, signal)
            if (verify(receipt.through) !== receipt.command) throw Error()
            saved = true
            await open(id, close)
          })
        } catch {
          if (saved) {
            confirm()
            throw Error(tr('已创建分叉，但无法打开。请刷新列表后重试。'))
          }
          throw unconfirmed(id)
        }
        return
      }
      await open(id, close)
    }
    const back = () => {
      if (!busy) reset()
    }
    const allowed = row => row.id !== source && !!source && !row.running && !row.readonly && !live
    const page =
      mode === 'local'
        ? tr('导入本机记录')
        : fork
          ? tr('分叉会话')
          : destination
            ? tr('转交消息')
            : tr('会话与子任务')
    return (
      <dialog
        ref={dialog}
        className="ag-group-popover ag-library"
        aria-label={review ? tr('核对分叉权限') : tr('会话与子任务')}
        aria-describedby={review ? 'ag-fork-warning' : undefined}
        onCancel={e => {
          e.preventDefault()
          if (busy) return
          if (to || fork || review) back()
          else close()
        }}
      >
        <header>
          <h2>{review ? tr('核对分叉权限') : page}</h2>
          <button type="button" aria-label={tr('关闭')} disabled={busy} onClick={close}>
            <Icon name="close" />
          </button>
        </header>
        {error && <p role="alert">{error}</p>}
        {review ? (
          <section className="ag-fork">
            {sameFork && <h3>{names.label(list.byId[review.id])}</h3>}
            <p id="ag-fork-warning" role="alert">
              {sameFork ? forkMessage() : tr('会话已切换，请重试。')}
            </p>
            <footer>
              <button type="button" ref={cancelReview} disabled={busy} onClick={back}>
                {tr('取消')}
              </button>
              <button
                type="button"
                disabled={busy || !sameFork}
                onClick={() => action(() => inspectFork(review))}
              >
                {tr('打开并核对')}
              </button>
            </footer>
          </section>
        ) : mode === 'local' ? (
          <Local close={close} exit={() => switchTo('all')} />
        ) : destination ? (
          <Preview
            key={destination.id}
            names={names}
            item={destination}
            source={to.source}
            sourceView={to.view}
            sourceGeneration={to.generation}
            onClose={close}
            back={back}
          />
        ) : fork ? (
          <section className="ag-fork">
            <h3 title={names.hint(list.byId[fork.id])}>{names.label(fork)}</h3>
            <p>{tr('从最近完成的一轮创建独立会话。原会话不变，不会发起模型请求。')}</p>
            {fork.branch && <p>{tr('AG 将尝试为分叉设置「每次询问」。请在发送前核对权限、分组和模型。')}</p>}
            <footer>
              <button type="button" disabled={busy} onClick={back}>
                {tr('取消')}
              </button>
              <button type="button" className="ag-apply" disabled={busy} onClick={() => createFork(choice)}>
                {tr('创建分叉')}
              </button>
            </footer>
          </section>
        ) : (
          <>
            <nav aria-label={tr('会话与子任务')}>
              <div className="ag-library-tabs" role="group" aria-label={tr('筛选会话')}>
                {[
                  ['all', tr('全部')],
                  ['branch', tr('本次任务')],
                  ['children', tr('子智能体')]
                ].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={mode === key}
                    disabled={key === 'branch' && !source}
                    onClick={() => {
                      switchTo(key)
                      more(80)
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" className="ag-local-open" onClick={() => switchTo('local')}>
                <Icon name="inbox" />
                {tr('本机记录')}
              </button>
              <button
                type="button"
                title={tr('刷新会话')}
                aria-label={tr('刷新会话')}
                disabled={busy || pending}
                onClick={refresh}
              >
                <Icon name="refresh" />
              </button>
            </nav>
            <input
              type="search"
              value={query}
              placeholder={tr('筛选会话、步骤或工作目录')}
              aria-label={tr('筛选会话')}
              onChange={e => {
                search(e.target.value)
                more(80)
              }}
            />
            {returnTo && allowed(returnTo) && (
              <button className="ag-reply" type="button" onClick={() => choose(returnTo.id)}>
                <Icon name="back" />
                {tr('回复')} <span>{titleOf(returnTo)}</span>
              </button>
            )}
            <div className="ag-library-rows" aria-busy={pending}>
              {!rows.length && (
                <p className="ag-empty" role="status">
                  {pending ? tr('正在读取…') : tr('没有匹配的会话。')}
                </p>
              )}
              {rows.slice(0, max).map(row => {
                const pinned = p?.pins?.includes(row.id)
                const parent = row.parent ? list.byId[row.parent] : undefined
                const label = titleOf(row)
                const active = row.id === source
                const title = row.branch
                  ? tr('子智能体', 1)
                  : row.origin === 'side'
                    ? tr('侧边对话')
                    : tr('会话')
                const meta = [
                  forkWarning(row.id) ? tr('请核对权限') : undefined,
                  active ? tr('当前') : undefined,
                  title,
                  row.running ? tr('执行中') : row.readonly ? tr('只读') : undefined,
                  parent ? names.label(parent) : row.cwd?.split(/[\\/]/).pop()
                ]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <div
                    className="ag-thread"
                    data-child={row.branch || undefined}
                    key={row.id}
                    aria-current={active ? 'page' : undefined}
                    style={{ '--depth': Math.min(4, row.depth) }}
                  >
                    <button
                      type="button"
                      className="ag-thread-open"
                      title={names.hint(list.byId[row.id], false) + ' · ' + meta}
                      disabled={busy}
                      onClick={() => action(() => open(row.id, close, row.parent, reviewFork))}
                    >
                      <Icon name={row.branch ? 'graph' : 'sessions'} />
                      <span>
                        <strong>{label}</strong>
                        <span>{meta}</span>
                      </span>
                    </button>
                    <div className="ag-thread-actions" role="group" aria-label={label}>
                      {[
                        [
                          pinned ? 'unpin' : 'pin',
                          pinned ? tr('取消固定') : tr('固定到左栏'),
                          () => action(() => read(api.pin(row.id, !pinned))),
                          false
                        ],
                        [
                          'fork',
                          tr('分叉会话'),
                          () => confirm(forkChoice(row)),
                          row.running || row.blank || live
                        ],
                        ['send', tr('从当前会话转交'), () => choose(row.id), !allowed(row)]
                      ].map(([icon, hint, onClick, off]) => (
                        <button
                          key={icon}
                          type="button"
                          disabled={busy || !!off}
                          title={hint}
                          aria-label={hint + ' · ' + label}
                          onClick={onClick}
                        >
                          <Icon name={icon} />
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
              {rows.length > max && (
                <button className="ag-more" onClick={() => more(n => n + 80)}>
                  {tr('显示更多')}
                </button>
              )}
            </div>
            <footer>
              <span>
                {rows.length} {tr('个会话', rows.length)}
              </span>
              <span>{tr('打开、固定和分叉不会调用模型。')}</span>
            </footer>
          </>
        )}
      </dialog>
    )
  }
  // Native DSH can wake the creator on settlement of a user follow-up.
  // A fork has a separate history, so the decision belongs before sending.
  function Branch({ agSession: id }) {
    const list = useList()
    const row = list.byId[id]
    const names = useMemo(
      () => (row?.origin === 'subagent' ? threadNames(list) : undefined),
      [list, row?.origin]
    )
    const root = row?.origin === 'subagent' ? ownerOf(list, id) : undefined
    const [owner, setOwner] = useState(),
      [retry, bump] = useState(0)
    useEffect(() => {
      if (!root) return
      const controller = new AbortController()
      setOwner(undefined)
      void holdOwner(root, controller.signal).then(
        () => {
          if (!controller.signal.aborted) setOwner(root)
        },
        () => {
          if (!controller.signal.aborted) setOwner(false)
        }
      )
      return () => controller.abort()
    }, [id, root, retry])
    if (!row || row.origin !== 'subagent') return null
    const parent = list.byId[row.parentId]
    const child = names?.children.get(id)
    const readOnly = child?.mode && child.mode !== 'continuable'
    const unavailable = !root || owner === false
    const hint = unavailable
      ? tr('未能连接上级。请重试或分叉单聊。')
      : root !== owner
        ? tr('正在恢复上级会话…')
        : readOnly
          ? tr('只读子会话。可分叉后继续。')
          : tr('回复可能唤醒上级，产生额外请求。')
    const label = tr('上级会话')
    const separate = tr('分叉单聊')
    return (
      <div className="ag-branch" data-ready={owner === root && !!owner ? 'true' : 'false'}>
        {parent && (
          <Tooltip side="top" delayMs={320} portal label={label + ' · ' + names.label(parent)}>
            <button type="button" aria-label={label} onClick={() => view(parent.id, parent.parentId)}>
              <Icon name="back" size={14} />
              <span>{label}</span>
            </button>
          </Tooltip>
        )}
        <span>{hint}</span>
        {unavailable && root && (
          <button type="button" onClick={() => bump(n => n + 1)}>
            {tr('重试')}
          </button>
        )}
        <Tooltip side="top" delayMs={320} portal label={tr('创建独立分叉，后续回复不自动传回上级。')}>
          <button
            type="button"
            aria-label={separate}
            onClick={() => present(id, '', { fork: { ...row, branch: true } })}
            disabled={row.running || row.blank}
          >
            <Icon name="fork" size={14} />
            <span>{separate}</span>
          </button>
        </Tooltip>
      </div>
    )
  }
  function Footer({ wide }) {
    const list = useList(),
      p = useProfile(),
      cmd = useSyncExternalStore(subscribe, () => request)
    const pins = p?.pins ?? []
    const names = useMemo(() => (pins.length ? threadNames(list) : undefined), [list, pins.length])
    const visible = pins
      .map(id => list.byId[id])
      .filter(row => row && names?.children.get(row.id)?.mode !== 'external')
    const current = mainThread(list)
    function close() {
      request = undefined
      for (const fn of listeners) fn()
    }
    return (
      <div className={'ag-shelf' + (wide ? '' : ' rail')}>
        {wide && visible.length > 0 && (
          <div className="ag-pins">
            {visible.map(row => (
              <button
                type="button"
                key={row.id}
                aria-current={current === row.id ? 'page' : undefined}
                title={names.hint(row)}
                aria-label={names.hint(row)}
                onClick={() => view(row.id, row.parentId, review => present(active(), '', { review }))}
              >
                <Icon name="pin" size={14} />
                <span>{names.label(row)}</span>
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          aria-label={tr('会话与子任务')}
          title={tr('会话与子任务')}
          onClick={() => present()}
        >
          <Icon name="sessions" size={18} />
          {wide && <span>{tr('会话与子任务')}</span>}
        </button>
        {cmd && <Menu initial={cmd} close={close} />}
      </div>
    )
  }
  function Button({ id }) {
    return (
      <Tooltip portal delayMs={340} side="bottom" label={tr('子任务与转交')}>
        <button type="button" aria-label={tr('子任务与转交')} onClick={() => present(id)}>
          <Icon name="sessions" />
        </button>
      </Tooltip>
    )
  }
  ctx.slots.inject('sidebar.footer.action', () =>
    ctx.slots.register({ name: 'sidebar.footer.action', id: 'ag-threads', order: 20 }, Footer)
  )
  return { view, Button, Branch }
}
