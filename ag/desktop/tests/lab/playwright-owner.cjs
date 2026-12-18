// One owner per launch. No PID lookup and no signal authority after a
// terminal event. The driver may treat a lost transport as a successful
// close. Its public close must also join this independent completion.
'use strict'

function stopDirectChild(child) {
  return !child.killed && child.exitCode === null && child.signalCode === null && child.kill('SIGKILL')
}

// Bound partial protocol frames and queued writes as well as diagnostics.
// Count bytes without consuming an extra copy or starting the readable early.
const transports = new WeakMap()
const completions = new WeakMap()
function completionFor(child) {
  const entry = completions.get(child)
  if (!entry || child.labCompletion !== entry.done) throw Error('Unowned Playwright completion')
  if (entry.failure()) throw entry.failure()
  return entry.done
}
function protocol(pipe) {
  const guard = transports.get(pipe)
  if (!guard) throw Error('Unowned Playwright protocol pipe')
  return guard
}

function ownPipes(child, { failed, exited, retire, clock = globalThis, cooperativeOnly = false }) {
  if (completions.has(child) || 'labCompletion' in child) throw Error('Reused Playwright child')
  const done = Promise.withResolvers()
  done.promise.catch(() => {}) // exit may precede the caller's explicit close
  let failure, exit, timer
  Object.defineProperty(child, 'labCompletion', { value: done.promise })
  completions.set(child, { done: done.promise, failure: () => failure })
  let retired = false
  let stopping = false
  let settled = false
  let closed = false
  let bytes = 0
  function fail(reason) {
    if (!failure) {
      failure = Error('Playwright lab: ' + reason + ' (retain scratch)')
      failed(failure)
    }
  }
  function disarm() {
    if (retired) return
    retired = true
    retire()
  }
  function finish() {
    if (settled) return
    settled = true
    clock.clearTimeout(timer)
    disarm()
    if (failure) {
      // A descendant can hold a pipe even after a successful direct exit.
      for (const stream of child.stdio) stream?.destroy()
      done.reject(failure)
    } else done.resolve(Object.freeze(exit))
  }
  function drain() {
    if (!settled && timer === undefined)
      timer = clock.setTimeout(() => {
        if (settled) return
        fail(exit ? 'pipe drain timed out' : 'direct exit unconfirmed')
        finish()
      }, 5000)
  }
  function force() {
    if (settled || retired || stopping) return done.promise
    stopping = true
    drain()
    if (cooperativeOnly) {
      fail('cooperative shutdown unconfirmed')
      return done.promise
    }
    // close is committed in a microtask, after any synchronous stop result.
    try {
      if (!stopDirectChild(child)) fail('direct stop refused')
      else fail('forced close')
    } catch {
      fail('direct stop threw')
    }
    return done.promise
  }
  if (!child.pid) {
    disarm()
    fail('missing direct launch receipt')
    drain()
  }
  child.on('error', () => {
    disarm()
    fail('child error')
    drain()
  })
  child.on('exit', (code, signal) => {
    if (exit || settled) return fail('duplicate or late exit')
    exit = { code, signal }
    disarm()
    if (child.exitCode !== code || child.signalCode !== signal || (child.killed && code === 0))
      fail('conflicting exit status')
    drain()
    if (
      !(Number.isInteger(code) && signal === null) &&
      !(code === null && typeof signal === 'string' && signal.length > 0)
    )
      fail('invalid exit')
    try {
      exited(code, signal)
    } catch {
      fail('exit notification failed')
    }
  })
  child.on('close', (code, signal) => {
    if (closed || settled) return fail('duplicate or late close')
    closed = true
    disarm()
    if (
      !exit ||
      exit.code !== code ||
      exit.signal !== signal ||
      child.exitCode !== code ||
      child.signalCode !== signal
    )
      fail('missing or contradictory exit')
    // A synchronous stop may emit both events before returning its result.
    queueMicrotask(finish)
  })
  for (const stream of child.stdio) {
    stream?.on('error', () => {
      fail('stdio error')
      void force()
    })
  }
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', chunk => {
      bytes += chunk.length
      if (bytes > 1024 * 1024) {
        fail('diagnostic limit exceeded')
        stream.destroy()
        void force()
      }
    })
  }
  const [, , , writer, reader] = child.stdio
  if (writer && reader) {
    const limit = 32 * 1024 * 1024
    let pending = 0
    function overflow() {
      fail('protocol pipe limit exceeded')
      void force()
      return false
    }
    transports.set(reader, {
      accept(buffer) {
        if (failure || settled) return false
        if (pending + buffer.length > limit) return overflow()
        const last = buffer.lastIndexOf(0)
        pending = last < 0 ? pending + buffer.length : buffer.length - last - 1
        return true
      }
    })
    transports.set(writer, {
      send(message) {
        const frame = JSON.stringify(message) + '\0'
        if (failure || retired || writer.writableLength + Buffer.byteLength(frame) > limit) {
          if (!failure) overflow()
          throw failure
        }
        writer.write(frame)
      }
    })
    reader.on('close', () => {
      if (pending) fail('truncated protocol frame')
    })
  }
  // The driver's shutdown and the public API can each finish first. Both
  // have independent deadlines and both join the same child/pipe receipt.
  async function join(request, ms = 25000) {
    let timeout
    let active = true
    const expired = new Promise((_, reject) => {
      timeout = clock.setTimeout(() => {
        if (!active) return
        fail('close timed out')
        void force()
        reject(failure)
      }, ms)
    })
    try {
      if (
        retired ||
        failure ||
        stopping ||
        settled ||
        child.exitCode !== null ||
        child.signalCode !== null ||
        child.killed
      )
        throw Error('Playwright launch ended before close')
      // Dispatch while the original handle is still live. Never leave a
      // queued request that can run after a synchronous timeout or exit.
      const [ack] = await Promise.race([Promise.all([request(), done.promise]), expired])
      if (ack === false) fail('close refused')
      if (failure) throw failure
    } catch {
      // Preserve a more specific refusal or exception. A request can fail
      // after successful exit, when there is no longer a live stop target.
      void force()
      fail('close failed')
      throw failure
    } finally {
      active = false
      clock.clearTimeout(timeout)
    }
  }
  let closing
  const close = request => (closing ??= join(request))
  return {
    join,
    done: done.promise,
    force,
    close,
    get failure() {
      return failure
    }
  }
}

module.exports = { ownPipes, completionFor, stopDirectChild, protocol }
