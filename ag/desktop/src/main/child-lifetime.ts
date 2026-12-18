import type { ChildProcess } from 'node:child_process'

// Bind at spawn, before sending anything. IPC can disconnect before exit, and
// inherited pipes can delay close long after exit. Neither proves a clean end.
export function watchChild(child: ChildProcess, ipc = true) {
  const ended = new AbortController()
  let failed = false
  let writes = 0
  let exited = false
  let finished = false
  let deadline: NodeJS.Timeout | undefined
  let drain: NodeJS.Timeout | undefined
  let complete!: (clean: boolean) => void
  const done = new Promise<boolean>(resolve => (complete = resolve))
  const running = () =>
    child.exitCode === null && child.signalCode === null && !child.killed && (!ipc || child.connected)
  const live = () => !ended.signal.aborted && !failed && running()

  function finish(clean: boolean) {
    if (finished) return
    finished = true
    clearTimeout(drain)
    complete(clean)
  }
  function retire() {
    if (ended.signal.aborted) return
    clearTimeout(deadline)
    // Observation only. A queued deadline must also see the retired state.
    drain = setTimeout(() => finish(false), 2000)
    ended.abort()
  }
  function fail() {
    const disconnect = ipc && live()
    failed = true
    retire()
    // After a failed IPC write, release only our channel. Both engines
    // handle EOF cooperatively, and a channel error never warrants a signal.
    if (disconnect && running()) {
      try {
        child.disconnect()
      } catch {
        // The transport is unavailable. Keep observing for exit.
      }
    }
  }
  function cancel() {
    if (ended.signal.aborted || failed) return
    failed = true
    // The only escalation is through the original Windows child object. Never
    // reopen a target. On macOS keep shutdown cooperative (no POSIX signals).
    try {
      if (running()) {
        if (process.platform === 'win32') child.kill()
        else if (ipc) child.disconnect()
      }
    } catch {
      // A refused or throwing stop stays failed even if exit later reports zero.
    }
    retire()
  }
  function arm(ms: number, expire?: () => void) {
    if (!live()) return fail()
    if (deadline) return
    deadline = setTimeout(() => {
      if (ended.signal.aborted) return
      expire?.()
      cancel()
    }, ms)
  }
  function send(message: object, sent?: () => void) {
    if (!ipc || !live()) return fail()
    ++writes
    let pending = true
    try {
      child.send(message, error => {
        if (!pending || finished) return
        pending = false
        --writes
        if (error) fail()
        else sent?.()
      })
    } catch {
      fail()
    }
  }

  // A child can report another error after a failed send or a refused stop.
  child.on('error', fail)
  if (ipc) child.once('disconnect', retire)
  child.once('exit', (code, signal) => {
    exited = true
    if (code !== 0 || signal !== null) failed = true
    retire()
  })
  child.once('close', (code, signal) => {
    retire()
    finish(
      exited &&
        !failed &&
        writes === 0 &&
        code === 0 &&
        signal === null &&
        child.exitCode === 0 &&
        child.signalCode === null &&
        !child.killed
    )
  })
  return {
    live,
    send,
    arm,
    cancel,
    retire,
    fail,
    ended: ended.signal,
    done,
    get exited() {
      return exited
    }
  }
}

export type ChildLifetime = ReturnType<typeof watchChild>

// Request once. A send callback confirms transport only. The Host must also
// acknowledge its own shutdown before disconnecting and exit cleanly.
export function watchHost(child: ChildProcess) {
  const lifetime = watchChild(child)
  let requested = false
  let sent = false
  let stopped = false
  const receive = (message: unknown) => {
    if ((message as { type?: unknown } | null)?.type !== 'stopped') return
    if (!requested || stopped || !lifetime.live()) return lifetime.fail()
    stopped = true
    lifetime.retire()
  }
  child.on('message', receive)
  const done = lifetime.done.then(clean => {
    child.off('message', receive)
    return clean && sent && stopped
  })
  function stop() {
    if (requested) return done
    // A reply may arrive inside send, before its transport callback.
    requested = true
    if (lifetime.live()) {
      lifetime.arm(12000)
      lifetime.send({ type: 'stop' }, () => (sent = true))
    } else lifetime.fail()
    return done
  }
  return { lifetime, stop }
}
