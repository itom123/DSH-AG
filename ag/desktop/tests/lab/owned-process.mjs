// Lab-only observers. Deadlines report failure. They never dispatch a signal,
// re-acquire a child, or infer completion from a status field or a closed pipe.
import { completionFor } from './playwright-owner.cjs'

export function running(child) {
  return child.exitCode === null && child.signalCode === null && !child.killed
}

export function bounded(promise, ms, message, clock = globalThis) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = clock.setTimeout(() => reject(Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clock.clearTimeout(timer))
}

export function requireClean(result) {
  if (result?.code !== 0 || result.signal !== null) throw Error('Unexpected child exit')
  return result
}

const claimed = new WeakSet()
function observe(child, pipes, ms, clock) {
  if (!running(child) || claimed.has(child)) throw Error('Expected a fresh live child')
  claimed.add(child)
  let exit,
    timer,
    drained = false,
    finished = false
  const { promise, resolve, reject } = Promise.withResolvers()
  // Startup and user actions can still be pending when an error arrives.
  promise.catch(() => {})
  const finish = error => {
    if (finished) return
    finished = true
    clock.clearTimeout(timer)
    child.off('exit', ended)
    child.off('close', closed)
    child.off('error', failed)
    if (error) reject(error)
    else resolve(exit)
  }
  const failed = error => finish(error || Error('Child error'))
  const ended = (code, signal) => {
    if (finished) return
    if (
      exit ||
      (child.killed && code === 0) ||
      child.exitCode !== code ||
      child.signalCode !== signal ||
      !(
        (Number.isInteger(code) && signal === null) ||
        (code === null && typeof signal === 'string' && signal)
      )
    )
      return failed(Error('Missing or conflicting child exit'))
    exit = { code, signal }
    if (!pipes) return finish()
    clock.clearTimeout(timer)
    timer = clock.setTimeout(() => {
      if (!drained) failed(Error('Child did not close its pipes'))
    }, 5000)
  }
  const closed = (code, signal) => {
    if (
      drained ||
      !exit ||
      exit.code !== code ||
      exit.signal !== signal ||
      child.exitCode !== code ||
      child.signalCode !== signal ||
      (child.killed && code === 0)
    )
      return failed(Error('Missing or conflicting child exit'))
    drained = true
    clock.clearTimeout(timer)
    queueMicrotask(() => finish())
  }
  // A second late IPC error should not become an uncaught exception. This
  // listener holds no authority and captures no per-run state.
  child.on('error', lateError)
  child.on('error', failed)
  child.on('exit', ended)
  child.on('close', closed)
  if (ms !== undefined)
    timer = clock.setTimeout(() => {
      if (!exit) failed(Error('Lab child timed out after ' + ms + ' ms'))
    }, ms)
  return { promise, failed, live: () => !finished && !exit && running(child) }
}

function lateError() {}

export function childExit(child) {
  return observe(child, false, undefined, globalThis).promise
}

export function watchChild(child, ms, clock = globalThis) {
  const observation = observe(child, true, ms, clock)
  return { ...observation, closed: observation.promise }
}

export async function waitChild(child, ms, clock = globalThis) {
  return requireClean(await watchChild(child, ms, clock).closed)
}

// Bind the object before firstWindow(), a dialog, or an identity exchange.
// Replacing app.process() must not redirect a later shutdown.
const launches = new WeakMap()
const receipts = new WeakMap()
export function watchElectron(app, journal, mode) {
  if (launches.has(app)) throw Error('Already watching this launch')
  const child = app.process()
  const completion = completionFor(child)
  const observation = observe(child, true, undefined, globalThis)
  // Both the independent event observer and the launcher's own stream,
  // protocol and exit accounting must agree on this very same creation.
  const promise = Promise.all([observation.promise, completion]).then(([exit, receipt]) => {
    if (
      app.process() !== child ||
      completionFor(child) !== completion ||
      exit.code !== receipt.code ||
      exit.signal !== receipt.signal
    )
      throw Error('Conflicting Electron completion')
    return Object.freeze(exit)
  })
  promise.catch(observation.failed)
  const launch = { child, ...observation, promise, mode }
  journal?.bind(result => {
    if (receipts.get(result) !== launch) return false
    receipts.delete(result)
    return true
  })
  launches.set(app, launch)
  return launch
}

export async function mainProcess(app) {
  const owner = launches.get(app) ?? watchElectron(app)
  const { child } = owner
  owner.verified = false
  try {
    if (
      !owner.live() ||
      !child.pid ||
      child.pid !== (await app.evaluate(() => process.pid)) ||
      !owner.live() ||
      app.process() !== child
    )
      throw Error('Expected a direct Electron main process')
    owner.verified = true
    return child
  } catch (error) {
    owner.failed(error)
    throw error
  }
}

// An injection is an explicit test action, never a timeout fallback. Only
// the pinned direct main can be consumed. A refused request is final too.
export async function crashMain(app, child, ms = 15000, clock = globalThis) {
  const owner = launches.get(app)
  if (!owner?.verified || owner.used || !owner.live() || owner.child !== child || app.process() !== child)
    throw Error('Unverified main or already consumed before crash')
  owner.used = true
  try {
    if (!child.kill('SIGKILL')) throw Error('Main refused crash injection')
    const result = await bounded(owner.promise, ms, 'Main did not exit after crash injection', clock)
    if (result.signal !== 'SIGKILL' || result.code !== null) throw Error('Expected exact abnormal main exit')
    return result
  } catch (error) {
    owner.failed(error)
    throw error
  }
}

const closing = new WeakMap()
// The guarded application close issues one explicit app.quit() on both
// platforms. A window close can leave the workbench running in the tray.
async function quitScreen(app, owner) {
  const ready = await app.evaluate(({ app }) => app.testScreenQuit())
  if (ready !== true || !owner.live() || app.process() !== owner.child)
    throw Error('Screen quit not acknowledged')
  if ((await app.close()) === false) throw Error('Screen close refused')
  return true
}

export function closeElectron(app, ms = 30000, clock = globalThis) {
  if (!closing.has(app)) closing.set(app, shutdown(app, ms, clock))
  return closing.get(app)
}

async function shutdown(app, ms, clock) {
  const owner = launches.get(app) ?? watchElectron(app)
  if (owner.used) throw Error('Main already consumed')
  owner.used = true
  try {
    if (!owner.live() || owner.child !== app.process()) throw Error('Main lost before shutdown')
    const request =
      owner.mode === 'screen'
        ? quitScreen(app, owner)
        : app.evaluate(({ app, BrowserWindow, dialog }) => {
            const answer = box => {
              const index = box.buttons?.findIndex(label => ['退出 AG_>', 'Quit AG_>'].includes(label))
              return index >= 0 ? index : (box.cancelId ?? -1)
            }
            const probe = app.lifecycleProbe
            if (probe) for (const box of probe.boxes) if (!box.done) probe.answer(box.seq, answer(box))
            dialog.showMessageBox = async (...args) => ({ response: answer(args.at(-1)) })
            const win = BrowserWindow.getAllWindows()[0]
            if (process.platform === 'darwin' || !win) app.quit()
            else win.close()
            return true
          })
    const [ack, result] = await bounded(
      Promise.all([request, owner.promise]),
      ms,
      'Electron shutdown unconfirmed',
      clock
    )
    if (ack !== true) throw Error('Electron close request unconfirmed')
    if (owner.child !== app.process()) throw Error('Electron owner changed during shutdown')
    completionFor(owner.child)
    requireClean(result)
    receipts.set(result, owner)
    return Object.freeze(result)
  } catch (error) {
    owner.failed(error)
    throw error
  }
}

// Request closure before disconnecting the disposable fixture's clients.
// A callback error, missing callback or deadline cannot authorize cleanup.
export async function closeFixture(server, clock = globalThis) {
  const completion = Promise.withResolvers()
  completion.promise.catch(() => {})
  server.close(error => (error ? completion.reject(error) : completion.resolve()))
  server.closeAllConnections()
  return bounded(completion.promise, 5000, 'Fixture shutdown unconfirmed', clock)
}

// Install the barrier before entering Playwright. A rejected launch, even
// before returning an app, leaves the profile unavailable for reuse or removal.
export function electronProfile(clock = globalThis) {
  let current
  return {
    async launch(create, screen) {
      if (current) throw Error('Previous Electron launch unresolved')
      const slot = (current = {})
      const app = await create()
      slot.owner = watchElectron(app, screen?.proof, screen && (screen.dev ? 'dev' : 'screen'))
      slot.screen = screen
      if (slot.closing) throw Error('Electron launch retired during startup')
      slot.app = app
      screen?.started()
      return app
    },
    close() {
      const slot = current
      if (!slot) return
      return (slot.closing ??= Promise.resolve()
        .then(async () => {
          const { owner, app } = slot
          if (!owner?.live() || owner.child !== app.process()) throw Error('Electron launch unconfirmed')
          // A dev launch joins the same exit and drain receipts as an ordinary
          // close, then records them with its fixture.
          if (slot.screen?.tier === 'dev') {
            const [ack, result] = await bounded(
              Promise.all([app.close(), owner.promise]),
              35000,
              'Electron close unconfirmed',
              clock
            )
            if (ack === false || owner.child !== app.process())
              throw Error('Electron close refused or replaced')
            completionFor(owner.child)
            requireClean(result)
            slot.screen.record({ code: result.code, signal: result.signal, drained: true })
            current = undefined
            return
          }
          if (slot.screen) {
            const result = await closeElectron(app, 35000, clock)
            const { proof, prelogin, network, record } = slot.screen
            const hosts = proof.confirm(result, prelogin ? [] : undefined)
            if (hosts !== (prelogin ? 0 : 1) || process.exitCode) throw Error('Screen shutdown unconfirmed')
            const summary = network.confirm()
            completionFor(owner.child)
            record({ code: result.code, signal: result.signal, drained: true, hosts }, summary)
            current = undefined
            return
          }
          const [ack, result] = await bounded(
            Promise.all([app.close(), owner.promise]),
            35000,
            'Electron close unconfirmed',
            clock
          )
          if (ack === false || owner.child !== app.process())
            throw Error('Electron close refused or replaced')
          completionFor(owner.child)
          requireClean(result)
          current = undefined
        })
        .catch(error => {
          slot.owner?.failed(error)
          throw error
        }))
    }
  }
}

// Explicit environment for nested commands. Never import personal choices,
// login-shell flags, loaders, or a real home from the parent.
export function labEnvironment(home, source = process.env) {
  const env = {
    HOME: home,
    USERPROFILE: home,
    CFFIXED_USER_HOME: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    AG_DESKTOP_HOST_ENV: ''
  }
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'SYSTEMDRIVE', 'PATHEXT', 'LANG'])
    if (source[key]) env[key] = source[key]
  return env
}
