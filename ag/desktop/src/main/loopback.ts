import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type Server } from 'node:net'

// A custom Windows ephemeral range can include ports such as 10080 which
// browsers and Fetch reject before connecting. Use the dynamic/private range
// for our own HTTP listeners. Advertise an address only after a real bind.
// https://fetch.spec.whatwg.org/#port-blocking
// https://www.iana.org/assignments/service-names-port-numbers/
export async function listenLocal(server: Server, signal?: AbortSignal): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    const port = randomInt(49152, 65536)
    try {
      server.listen({ port, host: '127.0.0.1', exclusive: true })
      await once(server, 'listening', { signal })
      return port
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (attempt >= 7 || (code !== 'EADDRINUSE' && code !== 'EACCES')) throw e
    }
  }
}

// DSH takes a port number, not a pre-bound socket. Probe just before
// booting its own listener, then release it. Only the running webserver's
// confirmed origin can be published. A raced bind fails the launch.
export async function availableWebPort(): Promise<number> {
  const probe = createServer(socket => socket.destroy())
  try {
    return await listenLocal(probe)
  } finally {
    if (probe.listening)
      await new Promise<void>((resolve, reject) => probe.close(err => (err ? reject(err) : resolve())))
  }
}
