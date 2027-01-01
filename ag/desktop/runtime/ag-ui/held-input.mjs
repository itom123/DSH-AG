// DSH claims before assembly, returns unopened claims at the
// head on error, then publishes turn/end. Only the synchronous inserted
// notification is early enough to withdraw a returned ID before another wake.
// Keep this module browser-safe. Only instructions.mjs owns the record writer.
const agents = new WeakMap()
const refusal = 'plugin:ag/held-input-v1'
const delivery = 'plugin:ag/schedule-v1'
const repeated = 'plugin:ag/repeat-v1'
export const repeatWait = 30000

const personal = m => m.source?.kind === 'user' || m.source?.kind === 'retry'
const scheduled = m => m.source?.kind === 'schedule'
const queued = agent => [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
// Pinned ReactLoopInbox projection. An opened step no longer has pending claims.
const claimed = agent => agent.inbox.readState().claim.pending

function remove(agent, message, state) {
  if (!agent.inbox.remove(message.id)) return
  state.retire.delete(message.id)
  if (message.source.kind === 'user' && message.source.rpcId)
    agent.ctx.get('fileUploads')?.retirePrompt(agent, message.source.rpcId)
}

// Send once, pay once. DSH's client gives every Send a new request ID, also
// when the reply to the previous one was lost, so the Host cannot recognise a
// second copy of a message it already accepted. While the first copy is still
// queued or being answered, an identical message leaves the queue before any
// model request and comes back as an editable draft. Sending it once more is
// the confirmation. A repeat after the answer, such as a second "continue",
// is an ordinary message.
const prompt = m => m.source?.kind === 'user' && m.content.length > 0
const copyOf = m => JSON.stringify(m.content)

function withhold(agent, state, message) {
  if (!prompt(message) || state.seen.has(message.id)) return false
  state.seen.add(message.id)
  const copy = copyOf(message)
  if (state.confirm === copy) {
    state.confirm = undefined
    return false
  }
  const first = [...queued(agent), ...claimed(agent), ...state.working.messages].find(
    m => m.id !== message.id && prompt(m) && copyOf(m) === copy
  )
  if (!first) return false
  // Without the record nobody could see why the message disappeared. Leave it.
  try {
    state.record(repeated, { id: message.id, of: first.id })
  } catch {
    agent.ctx.logger.warn('AG_> Could not record a repeated message')
    return false
  }
  state.confirm = copy
  state.retire.add(message.id)
  remove(agent, message, state)
  return true
}

function watch(agent, append) {
  let state = agents.get(agent)
  if (state) return state
  state = {
    record: (type, data) => append(agent.session, type, { sessionId: agent.id, ...data }),
    retire: new Set(),
    deferred: new Set(),
    wakes: new Set(),
    admissions: new Map(),
    orphans: new Set(),
    cleared: new Set(),
    seen: new Set(),
    working: { turn: undefined, messages: [] },
    confirm: undefined
  }
  agents.set(agent, state)
  agent.ctx.on('agent/inbox/inserted', ({ agent: owner, message }) => {
    if (owner !== agent) return
    if (state.retire.has(message.id)) return remove(agent, message, state)
    if (withhold(agent, state, message)) return
    // Only the insertion immediately followed by the idle -> running
    // transition woke the driver. Edits and plain appends do not wake it.
    if (agent.status === 'idle') state.wakes.clear()
    if (!personal(message)) return
    pruneOrphans(agent, state)
    // A queue submission can wake a previous one-shot instead of being
    // claimed itself. Track this insertion, never sweep existing queued work.
    const head = agent.inbox.nextTurn[0]
    if (
      (agent.status === 'idle' && head && scheduled(head)) ||
      state.sleeping ||
      (!state.signal?.aborted && claimed(agent).some(scheduled))
    )
      state.wakes.add(message)
    state.wake?.()
  })
  agent.ctx.on('agent/inbox/discarded', ({ agent: owner, message }) => {
    if (owner !== agent) return
    state.wakes.delete(message)
    if (!agent.inbox.claimDiscarded || !scheduled(message)) return
    // An idle agent has no active controller to abort. The pinned factory
    // ends the lifetime before clearing its inbox on teardown.
    if (agent.status === 'idle' && agent.lifetimeSignal.aborted && state.deferred.has(message.id)) {
      agent.inbox.append('next-turn', message)
      return
    }
    // clear() runs synchronously before the disposed abort. A waiting
    // relay can own the claim while its scheduled reminder is still queued.
    state.cleared.add(message)
    queueMicrotask(() => state.cleared.delete(message))
  })
  agent.ctx.on('agent/status', ({ agent: owner, status }) => {
    if (owner === agent && status === 'idle') {
      state.seen = new Set(queued(agent).map(m => m.id))
      state.working = { turn: undefined, messages: [] }
      state.confirm = undefined
      state.wakes.clear()
      state.recovery = undefined
    }
  })
  return state
}

// Write before returnClaims, including before any await in an abort handler.
// A prefix ending at the record or at the return must be safe to restore.
// The only prompt copies remain in the driver's own splices.
function retire(agent, state, turn, action, batch, wakes = []) {
  const ids = batch.filter(m => personal(m) || (action === 'stop' && scheduled(m))).map(m => m.id)
  const pending = wakes.filter(m => queued(agent).includes(m))
  if (!ids.length && !pending.length) return
  for (const id of ids) state.retire.add(id)
  for (const m of pending) state.retire.add(m.id)
  state.record(refusal, { turn, action, ids, queued: pending.map(m => m.id) })
  for (const m of pending) remove(agent, m, state)
}

function observeClaim(agent, turn, state) {
  // The public claimed event lacks the signal. Use the same pinned controller
  // as preStep, before the asynchronous systemPrompt.assemble boundary.
  const signal = agent.phase.abort.signal
  if (state.signal === signal) return
  state.signal = signal
  const cancel = () => {
    const batch = claimed(agent)
    if (signal.reason.kind === 'disposed') {
      // Ready-agent disposal clears the inbox before aborting. Restore only
      // unopened reminders, without waking this retiring agent.
      if (agent.inbox.claimDiscarded)
        agent.inbox.splice('next-turn', 0, 0, [...batch.filter(scheduled), ...state.cleared])
    } else if (batch.length) {
      const reminder = queued(agent).find(m => scheduled(m) && m.id === state.recovery)
      retire(agent, state, turn, 'stop', batch, reminder ? [reminder, ...state.wakes] : [...state.wakes])
    }
  }
  // EventTarget rethrows listener exceptions outside the driver. A failed
  // journal write must not take down other agents or undo a live refusal.
  const stop = () => {
    try {
      cancel()
    } catch {
      agent.ctx.logger.warn('AG_> Could not persist inbox cancellation')
    }
  }
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
}

function pause(state, signal) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      state.wake = undefined
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, repeatWait)
    state.wake = done
    if (signal.aborted) return done()
    signal.addEventListener('abort', done, { once: true })
  })
}

// Never release a scheduled proposal before its owning transaction reports
// the receipt for this exact target and message. DSH enqueues *before* flush.
// A missing receipt after a failed write is not another due occurrence.
function acknowledged(schedule, agent, id) {
  return schedule?.runtime
    ?.tasks()
    .some(task => task.lastDelivery?.targetSessionId === agent.id && task.lastDelivery.messageId === id)
}

async function admitted(admission, signal) {
  signal.throwIfAborted()
  let stop
  const canceled = new Promise(resolve => {
    stop = resolve
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    const ok = await Promise.race([admission, canceled])
    signal.throwIfAborted()
    return ok
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

function admitReminder(ctx, agent, state, message) {
  const { id } = message
  const schedule = ctx.get('schedule', false)
  const settled = schedule?.operation?.settled
  state.record(delivery, { id, phase: 'pending' })
  const confirm = async () => {
    if (schedule) {
      if (!settled) return false
      await settled
      return acknowledged(schedule, agent, id)
    }
    // Standalone ScheduleRuntime embeddings have no ScheduleService FIFO
    // or task catalog. Require a positive flush of the exact Session too.
    return (await ctx.get('sessions').flush(agent.session)) === true
  }
  const admission = Promise.resolve()
    .then(confirm)
    .then(ok => {
      if (!ok) throw Error('Unconfirmed reminder')
      state.record(delivery, { id, phase: 'accepted' })
      state.admissions.delete(id)
      return true
    })
    .catch(() => {
      state.orphans.add(id)
      return false
    })
  state.admissions.set(id, admission)
  agent.followup(message)
}

function pruneOrphans(agent, state) {
  for (const id of state.orphans) {
    if (queued(agent).some(m => m.id === id) && !agent.inbox.remove(id)) {
      state.retire.add(id)
      continue
    }
    if (!claimed(agent).some(m => m.id === id)) {
      state.orphans.delete(id)
      state.admissions.delete(id)
    }
  }
}

// ScheduleRuntime searches only nextTurn/nextStep. Give *that caller alone*
// a view of unopened reminders so a manual wake crossing the delivery floor
// cannot admit a second occurrence. Queue editing still sees real queues.
function scheduleView(ctx, agent, state) {
  pruneOrphans(agent, state)
  const inbox = agent.inbox
  if (queued(agent).some(m => state.retire.has(m.id))) throw Error('AG_> Inbox cancellation unconfirmed')
  let recovered
  return Object.create(agent, {
    inbox: {
      value: Object.create(inbox, {
        nextTurn: { get: () => [...inbox.nextTurn, ...claimed(agent).filter(scheduled)] },
        remove: {
          value(id) {
            if (!inbox.remove(id)) throw Error('AG_> Reminder is no longer pending')
            recovered = id
            return true
          }
        }
      })
    },
    whenIdle: { value: () => agent.whenIdle() },
    followup: {
      value(message) {
        if (message.id !== recovered) return admitReminder(ctx, agent, state, message)
        state.recovery = message.id
        agent.followup(message)
      }
    }
  })
}

export function installInput(ctx, append) {
  const options = { global: true, prepend: true }
  ctx.on('agent/created', ({ agent }) => withdrawPrevious(ctx, agent, watch(agent, append)), options)
  ctx.on(
    'agent/inbox/claimed',
    ({ agent, message, turn }) => {
      const state = watch(agent, append)
      if (state.working.turn !== turn) state.working = { turn, messages: [] }
      state.working.messages.push(message)
      observeClaim(agent, turn, state)
    },
    options
  )
  ctx.on(
    'schedule/resolve-agent',
    async (id, next) => {
      const agent = await next()
      if (agent.id !== id) throw Error('AG_> Schedule target changed')
      return scheduleView(ctx, agent, watch(agent, append))
    },
    options
  )
}

export async function checkInput({ agent, turn, messages = [], signal }, check, notice) {
  const state = agents.get(agent)
  const reminder = messages.some(scheduled)
  if (state) {
    for (const m of messages) {
      if (state.retire.has(m.id)) throw Error('AG_> Canceled')
      const admission = state.admissions.get(m.id)
      if (!admission) continue
      if (!(await admitted(admission, signal))) {
        retire(agent, state, turn, 'hold', messages, [...state.wakes])
        throw Error('AG_> Reminder delivery unconfirmed')
      }
      state.admissions.delete(m.id)
    }
  }
  let held = await check()
  signal?.throwIfAborted()
  if (!state || !messages.length) {
    if (held) throw notice(held, reminder)
    return
  }

  const pending = queued(agent)
  const live = new Set([...pending, ...messages].map(m => m.id))
  for (const id of state.deferred) if (!live.has(id)) state.deferred.delete(id)
  const waiting = reminder || pending.some(scheduled)
  const repeat = waiting && messages.every(m => !personal(m) && state.deferred.has(m.id))
  const automatic = state.recovery && live.has(state.recovery)

  // DSH requeues the reminder at the tail. An unopened relay or injected
  // context may stay in front forever. Keep one cancellable check alive
  // instead of publishing another error and triggering another idle scan.
  if (held && repeat && (automatic || (!state.wakes.size && !pending.some(personal)))) {
    state.sleeping = true
    try {
      while (held) {
        if (state.wakes.size) {
          retire(agent, state, turn, 'hold', messages, [...state.wakes])
          state.wakes.clear()
        }
        await pause(state, signal)
        signal.throwIfAborted()
        held = await check()
        signal.throwIfAborted()
      }
    } finally {
      state.sleeping = false
    }
  }

  for (const m of messages) {
    if (held && waiting && !personal(m)) state.deferred.add(m.id)
    else state.deferred.delete(m.id)
  }
  if (held) {
    retire(agent, state, turn, 'hold', messages, reminder ? [...state.wakes] : [])
    throw notice(held, waiting)
  }
  state.recovery = undefined
  state.wakes.clear()
}

// Reconstruct only DSH's inbox identity transitions. Matching error text,
// prompt text, old fork events and unrelated turn failures have no authority.
// Read in pages on the host. The renderer folds its already loaded entries.
export function inputHistory(sessionId) {
  const queues = { 'next-turn': [], 'next-step': [] }
  const retired = new Map()
  const offers = new Set()
  const review = new Set()
  let turn
  let batch = []
  function apply(event) {
    if (!event) return
    const { type, seq, data } = event
    if (type === 'session/end-seed' && data.inherited) {
      retired.clear()
      offers.clear()
      review.clear()
      turn = undefined
      batch = []
    } else if (type === 'turn/start') {
      turn = data.turn
      batch = []
    } else if (type === 'step/start' || type === 'turn/end') {
      if (type === 'turn/end') {
        // A legacy failure or an unmarked interruption is not proof of
        // refusal. Leave it editable in DSH and ask for a manual review.
        for (const m of batch) if (personal(m)) review.add(m.id)
        turn = undefined
      }
      batch = []
    } else if (type === 'agent/inbox/spliced') {
      const { target, start, removedCount = 0, inserted, outcome } = data
      const queue = queues[target]
      if (!queue || !Array.isArray(inserted)) return
      const removed = queue.splice(start, removedCount, ...inserted)
      if (!outcome) batch.push(...removed)
      else if (outcome === 'canceled')
        for (const m of removed) {
          const entry = retired.get(m.id)
          if (
            entry &&
            entry.message.source.kind === m.source.kind &&
            entry.message.source.rpcId === m.source.rpcId
          )
            entry.canceled = true
        }
    } else if (type === 'user/message') {
      retired.delete(data.id)
      offers.delete(data.id)
      review.delete(data.id)
    } else if (event.ignorable === true && data && (!sessionId || data.sessionId === sessionId)) {
      if (type === delivery) {
        if (data.phase === 'pending') offers.add(data.id)
        if (data.phase === 'accepted') offers.delete(data.id)
      }
      if (type === repeated) {
        const message = [...queues['next-turn'], ...queues['next-step']].find(
          item => item.id === data.id && prompt(item)
        )
        if (message)
          retired.set(message.id, { message, seq, turn, index: 0, action: 'repeat', canceled: false })
        return
      }
      if (
        type !== refusal ||
        !Number.isSafeInteger(turn) ||
        data.turn !== turn ||
        !['hold', 'stop'].includes(data.action) ||
        !batch.length ||
        !Array.isArray(data.ids) ||
        !Array.isArray(data.queued)
      )
        return
      const rejected = batch.filter(m => personal(m) || (data.action === 'stop' && scheduled(m)))
      if (rejected.length !== data.ids.length || rejected.some((m, i) => m.id !== data.ids[i])) return
      const pending = [...queues['next-turn'], ...queues['next-step']]
      if (data.queued.length && ![...batch, ...pending].some(scheduled)) return
      for (const id of data.queued) {
        const m = pending.find(
          item => item.id === id && (personal(item) || (data.action === 'stop' && scheduled(item)))
        )
        if (!m) return
        rejected.push(m)
      }
      rejected.forEach((message, index) => {
        retired.set(message.id, { message, seq, turn, index, action: data.action, canceled: false })
      })
    }
  }
  return { apply, retired, offers, review }
}

async function withdrawPrevious(ctx, agent, state) {
  const pending = queued(agent).filter(m => personal(m) || scheduled(m))
  if (!pending.length) return
  const { session } = agent
  const history = inputHistory(agent.id)
  const end = session.seq
  for (let start = 0; start < end; start += 128) {
    const events = await session.readEvents(start, Math.min(start + 128, end))
    for (const event of events) history.apply(event)
  }
  for (const message of pending) {
    if (!queued(agent).includes(message)) continue
    const { id } = message
    if (scheduled(message) && history.offers.has(id)) {
      if (acknowledged(ctx.get('schedule', false), agent, id))
        state.record(delivery, { id, phase: 'accepted' })
      else state.orphans.add(id)
    }
    if (!history.retired.has(id) && !state.orphans.has(id)) continue
    // Even if remove returns false on this restore too, the same ID cannot
    // enter a step. A new explicit send owns a new DSH identity.
    state.retire.add(id)
    remove(agent, message, state)
  }
}
