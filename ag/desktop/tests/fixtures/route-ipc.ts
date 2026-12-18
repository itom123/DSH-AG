import type { TestContext } from 'node:test'

// In-memory reply at the desktop account-verification boundary. The real
// gateway, request preparation, stock loop and catalogue checks still run.
const active = new WeakSet<TestContext>()
export function routeIpc(t: TestContext) {
  if (active.has(t)) return
  active.add(t)
  const connected = Object.getOwnPropertyDescriptor(process, 'connected')
  const send = Object.getOwnPropertyDescriptor(process, 'send')
  Object.defineProperty(process, 'connected', { configurable: true, value: true })
  Object.defineProperty(process, 'send', {
    configurable: true,
    value(message: { type: string; id: string }, callback?: () => void) {
      if (message.type === 'ag:verify-route')
        queueMicrotask(() => {
          for (const receive of process.listeners('message'))
            Reflect.apply(receive, process, [{ type: 'ag:done', id: message.id, verified: true }])
        })
      callback?.()
      return true
    }
  })
  t.after(() => {
    if (connected) Object.defineProperty(process, 'connected', connected)
    else Reflect.deleteProperty(process, 'connected')
    if (send) Object.defineProperty(process, 'send', send)
    else Reflect.deleteProperty(process, 'send')
    active.delete(t)
  })
}
