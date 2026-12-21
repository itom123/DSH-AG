// Reader-specific handshake and lifetime. The shared owner is already
// installed at spawn and is the sole sender and exit/close observer.
import { bounded } from './owned-process.mjs'

export function observeReaderHost(direct, clock = globalThis) {
  let stopping,
    expired = false,
    ready = false
  const timer = clock.setTimeout(() => {
    if (stopping || !direct.live()) return
    expired = true
    stop().catch(() => {}) // The outer scope joins this same rejection.
  }, 300000)
  function stop() {
    if (!stopping) {
      clock.clearTimeout(timer)
      stopping = direct.stop().then(() => {
        if (expired || !ready) throw Error('Reader Host startup or lifetime unconfirmed')
      })
    }
    return stopping
  }
  async function start(init) {
    const message = await direct.start(init, 'ready', 60000)
    if (
      stopping ||
      !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(message.url) ||
      new URL(message.url).origin !== message.url
    )
      throw Error('Reader Host failed to boot')
    direct.answerContext()
    await bounded(
      direct.send({ type: 'ag:connected', language: 'zh' }),
      5000,
      'Reader Host handshake deadline',
      clock
    )
    if (stopping || !direct.live()) throw Error('Reader Host lost during handshake')
    ready = true
    return message
  }
  return { start, stop }
}
