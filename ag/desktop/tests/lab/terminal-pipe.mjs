// node-pty's Windows socket can close before its native process exits.
// This fixture deliberately tests a narrower surface: byte routing to a
// direct pipe child. No native console, resize semantics or TTY assertion.
import { EventEmitter } from 'node:events'
import { identifier } from './terminal-owner.mjs'

export function pipeTerminal(child, blocked, clock = globalThis) {
  const events = new EventEmitter()
  const subscribe = type => fn => {
    events.on(type, fn)
    return { dispose: () => events.off(type, fn) }
  }
  let exit, drain, backpressure, release
  const lease = clock.setTimeout(() => {
    if (!closed) failed('recorder lifetime unconfirmed')
  }, 11 * 60000)
  function disarm() {
    clock.clearTimeout(lease)
    clock.clearTimeout(release)
    clock.clearTimeout(drain)
    clock.clearTimeout(backpressure)
  }
  let closed = false
  let bytes = 0
  const failed = kind => {
    if (closed) return blocked(kind)
    closed = true
    disarm()
    for (const pipe of child.stdio) pipe?.destroy()
    try {
      blocked(kind)
    } finally {
      // A stream failure is never a successful terminal exit.
      events.emit('exit', { exitCode: undefined })
    }
  }
  child.on('error', () => failed('recorder child error'))
  for (const pipe of child.stdio) pipe?.on('error', () => failed('recorder stream error'))
  child.on('exit', (code, signal) => {
    if (closed || exit) return failed('duplicate recorder exit')
    exit = { exitCode: code, signal }
    drain = clock.setTimeout(() => {
      if (!closed) failed('recorder pipe timeout')
    }, 2000)
  })
  child.on('close', (code, signal) => {
    if (
      closed ||
      !exit ||
      exit.exitCode !== code ||
      exit.signal !== signal ||
      !Number.isInteger(code) ||
      signal !== null ||
      backpressure !== undefined
    )
      return failed('unconfirmed recorder exit')
    closed = true
    disarm()
    events.emit('exit', exit)
  })
  child.stdout.on('data', chunk => {
    bytes += chunk.length
    if (bytes > 65536) return failed('recorder output limit')
    if (!closed) events.emit('data', chunk.toString('utf8'))
  })
  child.stdin.on('drain', () => {
    clock.clearTimeout(backpressure)
    backpressure = undefined
  })
  return {
    requested() {
      if (closed || release !== undefined) return
      release = clock.setTimeout(() => {
        if (!closed) failed('recorder release unconfirmed')
      }, 5000)
    },
    onData: subscribe('data'),
    onExit: subscribe('exit'),
    pause: () => child.stdout.pause(),
    resume: () => child.stdout.resume(),
    resize() {},
    write(data) {
      if (closed || exit || backpressure !== undefined || Buffer.byteLength(data) > 4096)
        return failed('unexpected recorder input')
      if (!child.stdin.write(data))
        backpressure = clock.setTimeout(() => {
          if (!closed && backpressure !== undefined) failed('recorder input timeout')
        }, 2000)
    }
  }
}

// Injected streams, monotonic clock, marker and journal allow inert tests
// without evaluating the recorder entrypoint or touching a real pipe.
export function runRecorder({ input, output, write, release, finish, clock, start }) {
  const deadline = clock.now() + 10 * 60000
  const prompt = '\r\nlab> '
  let ended = false
  let poll, blocked
  let total = 0
  function end(reason, nonce) {
    if (ended) return
    ended = true
    clock.clearInterval(poll)
    clock.clearTimeout(blocked)
    try {
      write({ type: 'exit', reason, nonce })
    } catch {
      return finish(74)
    }
    finish(reason === 'release' ? 0 : 1)
  }
  function echo(data) {
    if (!output.write(data)) {
      input.pause()
      blocked = clock.setTimeout(() => {
        if (blocked !== undefined) end('output timeout')
      }, 2000)
    }
  }
  output.on('drain', () => {
    if (ended || blocked === undefined) return
    clock.clearTimeout(blocked)
    blocked = undefined
    input.resume()
  })
  for (const [name, stream] of [
    ['stdin', input],
    ['stdout', output]
  ])
    for (const event of ['error', 'close', 'end']) stream.on(event, () => end(name + ' ' + event))
  input.on('data', chunk => {
    if (ended) return
    total += chunk.length
    if (total > 8192 || blocked !== undefined) return end('input limit')
    try {
      const bytes = Buffer.from(chunk)
      write({ type: 'input', hex: bytes.toString('hex'), text: bytes.toString('latin1') })
      let text = ''
      for (const b of bytes)
        text +=
          b === 13
            ? prompt
            : b >= 32 && b < 127
              ? String.fromCharCode(b)
              : '^' + String.fromCharCode(b < 32 ? b + 64 : 63)
      echo(text)
    } catch {
      end('input failed')
    }
  })
  try {
    write(start)
    echo('AG lab terminal (synthetic pipe fixture)' + prompt)
    poll = clock.setInterval(() => {
      if (ended) return
      if (clock.now() >= deadline) return end('lease expired')
      try {
        const nonce = release()
        if (nonce !== undefined) {
          if (!identifier(nonce) || blocked !== undefined) return end('invalid release')
          end('release', nonce)
        }
      } catch {
        end('release read failed')
      }
    }, 40)
  } catch {
    end('recorder startup failed')
  }
  return end
}
