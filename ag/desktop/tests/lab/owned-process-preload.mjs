// Disposable Host only. Never import this preload in the test driver.
import { ChildProcess } from 'node:child_process'
import { isMainThread } from 'node:worker_threads'
import { observeHelpers } from './owned-process-nested.mjs'

if (isMainThread) {
  const { launch, policy } = JSON.parse(new URL(import.meta.url).searchParams.get('lab'))
  if (!launch || !process.connected) throw Error('Missing lab IPC')
  const send = process.send.bind(process)
  let lost = false
  const pending = new Set()
  const helpers = observeHelpers(ChildProcess.prototype, policy, state => {
    if (!process.connected) {
      lost = true
      return
    }
    const delivery = {}
    pending.add(delivery)
    const accepted = send({ type: 'lab:helpers', launch, ...state }, error => {
      if (!pending.delete(delivery) || error) lost = true
    })
    if (accepted !== true) lost = true
  })
  process.send = (message, ...args) => {
    if (message?.type === 'stopped') {
      const state = helpers.seal()
      message = {
        ...message,
        helpers: { launch, ...state, clean: !lost && pending.size === 0 && state.clean }
      }
    }
    return send(message, ...args)
  }
}
