// Electron main process owns one updater across account/workspace mounts.
import { fork } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { releaseInputs } from './release-inputs.mjs'
import { validateInputs } from './inputs.mjs'
import { disabledView, publicView } from './status.mjs'

const events = new EventEmitter()
let child,
  view = disabledView(),
  configured = false,
  sequence = 0
const pending = new Map()
function publish(next) {
  view = publicView(next)
  events.emit('view', view)
}
function send(op, extra = {}) {
  if (!child?.connected) return Promise.resolve(view)
  const id = ++sequence
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      pending.delete(id)
      publish({ phase: 'recovery-required', code: 'broker-unavailable' })
      resolve(view)
    }, 45000)
    pending.set(id, next => {
      clearTimeout(timer)
      resolve(next)
    })
    child.send({ id, op, ...extra }, error => {
      if (error) {
        const finish = pending.get(id)
        pending.delete(id)
        publish({ phase: 'recovery-required', code: 'broker-unavailable' })
        finish?.(view)
      }
    })
  })
}
export function configureUpdates({ app, base, edition, review = false }) {
  if (configured) return
  configured = true
  if (review || !app.isPackaged || !releaseInputs.enabled) return
  const runtime = {
    edition,
    version: app.getVersion(),
    parentPid: process.pid,
    executable: process.execPath,
    appPath: app.getAppPath(),
    dataRoot: app.getPath('userData')
  }
  try {
    validateInputs(releaseInputs, { ...runtime, platform: process.platform, arch: process.arch })
    // A plain Node executable cannot load inside Electron's ASAR. The build
    // pins the external bundled broker digest into each Electron entry.
    const brokerPath = join(process.resourcesPath, 'ag-updater', 'update-broker.mjs')
    const expected = typeof __AG_UPDATE_BROKER_SHA256__ === 'string' ? __AG_UPDATE_BROKER_SHA256__ : ''
    if (
      !/^[0-9a-f]{64}$/.test(expected) ||
      createHash('sha256').update(readFileSync(brokerPath)).digest('hex') !== expected
    )
      throw Error('broker-integrity')
    child = fork(brokerPath, [], {
      execPath: join(process.resourcesPath, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'),
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      // Do not inherit Node injection hooks, credentials or account environment.
      env: Object.fromEntries(
        ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LANG']
          .filter(k => process.env[k])
          .map(k => [k, process.env[k]])
      ),
      execArgv: []
    })
    child.on('message', message => {
      if (!message || typeof message !== 'object' || !message.view) return
      publish(message.view)
      const resolve = pending.get(message.id)
      pending.delete(message.id)
      resolve?.(view)
    })
    const lost = () => {
      publish({ phase: 'recovery-required', code: 'broker-unavailable' })
      for (const resolve of pending.values()) resolve(view)
      pending.clear()
    }
    child.on('error', lost)
    child.on('exit', lost)
    child.unref()
    void send('boot', { runtime })
  } catch {
    publish({ phase: 'disabled', code: 'release-inputs-required' })
  }
}
export const applicationUpdates = {
  read: () => view,
  watch(fn) {
    events.on('view', fn)
    return () => events.off('view', fn)
  },
  request(op, token) {
    if (op === 'read' && token === undefined) return Promise.resolve(view)
    if (
      !['check', 'consent', 'cancel'].includes(op) ||
      (op === 'consent' ? typeof token !== 'string' || !/^[0-9a-f]{32}$/.test(token) : token !== undefined)
    )
      return Promise.reject(Error('Denied'))
    return send(op, op === 'consent' ? { token } : {})
  }
}
// Call only inside existing accepted full-quit paths. Never on hide-to-tray.
export function updateExitIntent(intent) {
  if (child?.connected) child.send({ op: 'exit-intent', intent }, () => {})
}
