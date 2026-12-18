import { bounded, requireClean, watchChild } from './owned-process.mjs'
import { nestedImport } from './owned-process-nested.mjs'

// A scope belongs to one disposable profile group. Install the owner inside
// spawn(), before the caller can fail setting up output or sending init.
// Only an accepted outcome releases this slot. Failure is sticky.
export function hostScope(clock = globalThis) {
  let current
  return {
    spawn(create, ms, policy) {
      if (current) throw Error('Previous Host shutdown unconfirmed')
      current = {
        stop: async () => {
          throw Error('Host creation unconfirmed')
        }
      }
      const nested = policy && nestedImport(policy)
      const owner = own(create(nested?.url), ms, clock, nested?.launch, () => {
        if (current === owner) current = undefined
      })
      current = owner
      return owner
    },
    async finish() {
      if (current) await current.stop()
    }
  }
}

function own(child, ms, clock, launch, release) {
  const { closed, live, failed } = watchChild(child, ms, clock)
  const ready = Promise.withResolvers()
  let initialized = false,
    started,
    message,
    disconnected = false,
    stopping,
    requested = false,
    stopped = false
  let failure,
    sent = false,
    expected,
    context = false
  const deliveries = new Set()
  let count = 0,
    pending = 0,
    subscriber
  const invalidate = error => {
    failure ??= error
    failed(failure)
  }
  const receive = value => {
    if (disconnected || !live()) return invalidate(Error('Late Host reply'))
    if (value?.type === 'lab:helpers') {
      if (
        !launch ||
        value.launch !== launch ||
        stopped ||
        !(
          (value.count === count + 1 && value.pending === pending + 1) ||
          (value.count === count && pending > 0 && value.pending === pending - 1)
        )
      )
        return invalidate(Error('Unmatched helper event'))
      count = value.count
      pending = value.pending
      return
    }
    if (value?.type === 'stopped') {
      if (stopped) return invalidate(Error('Duplicate Host stopped'))
      if (!requested || !message) return invalidate(Error('Premature Host stopped'))
      if (!child.connected) return invalidate(Error('Late Host stopped'))
      if (
        launch &&
        (value.helpers?.launch !== launch ||
          value.helpers.clean !== true ||
          value.helpers.count !== count ||
          value.helpers.pending !== 0 ||
          pending !== 0)
      )
        return invalidate(Error('Nested helper shutdown unconfirmed'))
      stopped = true
      return
    }
    if (!message && !['ready', 'failed', 'boot-failure'].includes(value?.type)) {
      ready.resolve()
      failure ??= Error('Unexpected first Host reply')
      return
    }
    if (context && value?.type === 'ag:context' && !requested) {
      try {
        send({ type: 'ag:done', id: value.id })
      } catch (error) {
        invalidate(error)
      }
    }
    if (['ready', 'failed', 'boot-failure'].includes(value?.type)) {
      if (!started || message || requested) return invalidate(Error('Unexpected Host startup reply'))
      message = value
      ready.resolve(value)
    } else if (!requested && !stopped && subscriber) {
      try {
        subscriber(value)
      } catch (error) {
        invalidate(error)
      }
    }
  }
  const disconnect = () => {
    if (disconnected || deliveries.size || child.connected || (!stopped && expected !== 'exit'))
      return invalidate(Error('Unexpected Host disconnect'))
    disconnected = true
  }
  child.on('message', receive)
  child.on('disconnect', disconnect)
  const checkClose = () => {
    if (!disconnected || deliveries.size) failure ??= Error('Incomplete IPC at close')
  }
  const checkExit = () => {
    if (!disconnected) failure ??= Error('Host exited before IPC disconnect')
  }
  child.once('exit', checkExit)
  child.once('close', checkClose)
  const detach = () => {
    subscriber = undefined
    child.off('exit', checkExit)
    child.off('close', checkClose)
    child.off('message', receive)
    child.off('disconnect', disconnect)
  }
  closed.then(detach, detach)
  const answerContext = () => {
    context = true
  }
  const listen = callback => {
    if (!live() || subscriber) throw Error('Invalid Host subscription')
    subscriber = callback
  }
  const send = value => {
    if (
      (failure && value.type !== 'stop') ||
      !live() ||
      requested ||
      disconnected ||
      !child.connected ||
      stopped
    )
      throw Error('Host IPC unavailable')
    const delivery = Promise.withResolvers()
    // Notification callers need not await the callback. Shutdown still
    // accounts for each write separately, including init and context replies.
    delivery.promise.catch(() => {})
    deliveries.add(delivery)
    if (value.type === 'stop') requested = true
    try {
      const accepted = child.send(value, error => {
        if (!deliveries.delete(delivery) || disconnected || !child.connected || !live() || error) {
          const problem = Error('Late or failed Host delivery', { cause: error })
          delivery.reject(problem)
          return invalidate(problem)
        }
        if (value.type === 'stop') sent = true
        delivery.resolve()
      })
      if (accepted !== true) throw Error('Host IPC refused')
      return delivery.promise
    } catch (error) {
      invalidate(error)
      throw error
    }
  }
  async function start(init, outcome = 'ready', timeout = Math.min(ms ?? 60000, 60000)) {
    if (started || init?.type !== 'init' || !['ready', 'exit', 'failed'].includes(outcome))
      throw Error('Invalid Host initialization')
    started = true
    expected = outcome
    const delivery = send(init)
    const [result] = await bounded(
      Promise.race([
        Promise.all([ready.promise, delivery]),
        closed.then(() => {
          if (failure || deliveries.size) throw Error('Incomplete Host startup delivery')
          return [message]
        })
      ]),
      timeout,
      'Host startup timed out',
      clock
    )
    if (failure || (result?.type ?? 'exit') !== outcome || (outcome === 'ready' && !live()))
      throw Error('Unexpected Host startup outcome')
    initialized = true
    return result
  }
  async function shutdown() {
    // A reported failure waits for the same cooperative stop as a ready
    // Host. Only a caller that explicitly expected failure may reuse it.
    try {
      if (live() && !stopped && !disconnected && child.connected && message?.type !== 'boot-failure')
        send({ type: 'stop' })
      const result = await bounded(closed, 15000, 'Host shutdown unconfirmed', clock)
      if (failure) throw failure
      if (!initialized || deliveries.size || (message?.type ?? 'exit') !== expected || !disconnected)
        throw Error('Host shutdown unconfirmed')
      if (expected === 'exit') {
        if (requested || stopped || result.code !== 7 || result.signal !== null)
          throw Error('Unexpected startup exit')
      } else {
        if (!requested || !sent || !stopped) throw Error('Host stop unconfirmed')
        requireClean(result)
      }
      release()
      return result
    } catch (error) {
      invalidate(error)
      throw error
    } finally {
      deliveries.clear()
      detach()
    }
  }
  const stop = () => (stopping ??= shutdown())
  return {
    child,
    start,
    send(value) {
      // Only start() and stop() may issue the two control writes.
      if (value?.type === 'init' || value?.type === 'stop') throw Error('Reserved Host request')
      return send(value)
    },
    stop,
    closed,
    live,
    answerContext,
    listen,
    helpers: () => ({ count, pending })
  }
}
