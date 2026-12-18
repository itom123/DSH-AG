import { releaseInputs } from './release-inputs.mjs'
import { createNativeHost } from './native-host.mjs'
import { validateInputs, nativeContext } from './inputs.mjs'
import { UpdateBroker } from './broker.mjs'
import { publicView } from './status.mjs'

let broker,
  booted = false,
  disconnected = false,
  timer
const send = message => {
  if (process.connected) process.send(message, () => {})
}
process.on('message', async message => {
  try {
    if (!booted) {
      if (message?.op !== 'boot') return
      booted = true
      const runtime = message.runtime
      const { policy } = validateInputs(releaseInputs, {
        ...runtime,
        platform: process.platform,
        arch: process.arch
      })
      const native = await createNativeHost(nativeContext(releaseInputs, runtime, process.platform))
      // Native must authenticate compiled inputs, caller and current installation.
      if (
        native.host.version !== releaseInputs.version ||
        native.host.build !== releaseInputs.build ||
        native.host.installId !== releaseInputs.installId ||
        native.host.edition !== releaseInputs.edition ||
        native.host.platform !== process.platform ||
        native.host.arch !== process.arch
      )
        throw Error('bootstrap')
      broker = new UpdateBroker({ native, policy, publish: view => send({ view }) })
      await broker.recover()
      if (disconnected) {
        broker.parentDisconnected()
        return
      }
      send({ id: message.id, view: broker.view })
      await broker.check()
      timer = setInterval(() => void broker.check(), 60 * 60 * 1000)
      return
    }
    if (!broker) throw Error('broker')
    let view = broker.view
    if (message.op === 'check') view = await broker.check()
    else if (message.op === 'consent') view = broker.consent(message.token)
    else if (message.op === 'cancel') view = broker.cancel()
    else if (message.op === 'exit-intent') broker.armExit(message.intent)
    else if (message.op !== 'read') throw Error('operation')
    send({ id: message.id, view })
  } catch {
    send({ id: message?.id, view: publicView({ phase: 'disabled', code: 'native-broker-required' }) })
  }
})
process.on('disconnect', () => {
  disconnected = true
  clearInterval(timer)
  broker?.parentDisconnected()
  // Never infer orderly exit here. Active work retains its native barrier;
  // idle/offered work has no reason to outlive the application.
  if (
    !broker ||
    ![
      'confirmed',
      'deferred',
      'connecting',
      'downloading',
      'ready',
      'await-exit',
      'rechecking',
      'delivered',
      'restart-required'
    ].includes(broker.view.phase)
  )
    process.exitCode = 0
})
// Native watcher promises may have no JS handle. Retain the detached process
// until a terminal state, but bound idle lifetime when the parent disappears.
const keepAlive = setInterval(() => {
  if (
    disconnected &&
    (!broker ||
      ['idle', 'offered', 'disabled', 'stopped', 'cancelled', 'updated', 'recovery-required'].includes(
        broker.view.phase
      ))
  ) {
    // Keep the loop alive until final receipt/cleanup promises have settled.
    void (broker?.settled() ?? Promise.resolve()).finally(() => {
      clearInterval(keepAlive)
      clearInterval(timer)
    })
  }
}, 1000)
