import { bounded, labEnvironment, requireClean, watchChild } from './owned-process.mjs'
import { join } from 'node:path'

// A nested lock is owned before waiting for its first byte. Only its private
// input releases it. The enclosing folder remains blocked on any failed wait.
export function lockScope(clock = globalThis) {
  const active = new Set()
  let failed = false
  function available() {
    if (failed) throw Error('Unconfirmed helper shutdown')
  }
  function track(close) {
    let pending
    const release = () =>
      (pending ??= Promise.resolve()
        .then(close)
        .then(
          value => {
            active.delete(release)
            return value
          },
          error => {
            failed = true
            throw error
          }
        ))
    active.add(release)
    return release
  }
  async function lock(spawn, file, home, source) {
    available()
    const script =
      "$ErrorActionPreference='Stop';$f=[IO.File]::Open($env:AG_LAB_LOCK,'Open','Read','Read');" +
      "[Console]::Out.WriteLine('locked');[void][Console]::In.ReadLine();$f.Close()"
    const env = { ...labEnvironment(home, source), AG_LAB_LOCK: file }
    const program = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = spawn(program, ['-NoProfile', '-NonInteractive', '-Command', script], {
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      shell: false
    })
    const { closed, live, failed: reject } = watchChild(child, 150000, clock)
    const ready = Promise.withResolvers()
    let text = ''
    const read = chunk => {
      text += String(chunk)
      if (/^locked\r?\n$/.test(text)) ready.resolve()
      else if (text.length > 8) ready.reject(Error('Unexpected lock reply'))
    }
    const release = track(async () => {
      if (!live()) throw Error('Lock exited before release')
      try {
        child.stdin.end('\n')
        return requireClean(await bounded(closed, 15000, 'Lock release timed out', clock))
      } catch (error) {
        reject(error)
        throw error
      }
    })
    child.stdin.on('error', reject)
    child.stdout.on('error', reject)
    child.stdout.on('data', read)
    try {
      await bounded(
        Promise.race([
          ready.promise,
          closed.then(() => {
            throw Error('Lock exited before ready')
          })
        ]),
        15000,
        'Lock startup timed out',
        clock
      )
      if (!live()) throw Error('Lock exited before ready')
      return release
    } catch (error) {
      await release()
      throw error
    } finally {
      child.stdout.off('data', read)
    }
  }
  async function finish() {
    const results = await Promise.allSettled(Array.from(active, release => release()))
    const failure = results.find(item => item.status === 'rejected')
    if (failure) throw failure.reason
    available()
  }
  return { track, available, lock, finish }
}
