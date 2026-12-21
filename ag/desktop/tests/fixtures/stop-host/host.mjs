// Stand-in for runtime/host.mjs in tests/host-stop.test.ts. It starts no DSH
// Host. Like a Host with a running Turn, it holds one model stream on the AG
// route it was given. The model name chooses how it meets a stop request:
//   stop-graceful  tries one more request, then ends its own stream and exits,
//                  as DSH does when shutdown disposes a running Turn;
//   stop-stubborn  ignores the stop and exits once the route cuts its stream.
// What happened is written to stop-host.json in the Host's own folder.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const record = { stream: 'open', chunks: 0 }
const save = () => writeFileSync(join(process.env.DSH_HOME, 'stop-host.json'), JSON.stringify(record))
let init
const own = new AbortController()
const request = signal =>
  fetch(init.route + '/' + init.primary + '/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + init.proof, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: init.model, messages: [{ role: 'user', content: 'Hold' }], stream: true }),
    signal
  })
async function hold() {
  try {
    const response = await request(own.signal)
    record.status = response.status
    for await (const _ of response.body) record.chunks++
    record.stream = 'finished'
  } catch (error) {
    record.stream = own.signal.aborted ? 'ended-by-host' : 'cut'
    record.endedAt = Date.now()
    record.error = String(error?.cause?.message ?? error?.message ?? error).slice(0, 120)
  }
  save()
  if (record.stopAt) setTimeout(() => process.send({ type: 'stopped' }, () => process.exit(0)), 50)
}
process.on('message', async message => {
  if (message?.type === 'init') {
    init = message
    process.send({ type: 'ready', url: 'http://127.0.0.1:65534' })
    void hold()
  } else if (message?.type === 'stop') {
    record.stopAt = Date.now()
    save()
    if (init.model !== 'stop-graceful') return
    try {
      const late = await request(AbortSignal.timeout(5000))
      record.late = late.status
      await late.body?.cancel()
    } catch (error) {
      record.late = 'failed: ' + String(error?.cause?.code ?? error?.message ?? error)
    }
    own.abort()
  }
})
