// Stand-in for runtime/host.mjs, for tests that drive the real AG bridge
// (src/main/native.ts openNative) over loopback. It starts no DSH Host. It
// keeps the loopback route and the per-run capability the bridge hands its
// Host in that Host's own private folder, reports ready, and exits on stop.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

process.on('message', message => {
  if (message?.type === 'init') {
    const { route, proof, primary, providers } = message
    writeFileSync(
      join(process.env.DSH_HOME, 'bridge.json'),
      JSON.stringify({ route, proof, primary, providers }),
      {
        mode: 0o600
      }
    )
    process.send({ type: 'ready', url: 'http://127.0.0.1:65534' })
  } else if (message?.type === 'stop') process.send({ type: 'stopped' }, () => process.exit(0))
})
process.on('disconnect', () => process.exit(0))
