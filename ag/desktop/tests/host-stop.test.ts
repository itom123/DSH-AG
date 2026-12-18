// Quitting with a running Turn: the shell asks the Host to stop before the AG
// route closes, as upstream's shell does, so DSH ends the Turn itself rather
// than failing it on a cut model stream (TRANSPORT). The real bridge
// (openNative) runs between a stub Host (tests/fixtures/stop-host) that holds
// one stream and a loopback stand-in for the AG gateway. No DSH Host, account
// or network starts.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { hostStreamGrace, openNative } from '../src/main/native.ts'
import { Connection } from '../src/main/client.ts'
import { scratch, session, site } from './fixture.ts'

type Gateway = { at: number; closed?: number }
type Outcome = {
  stream: string
  status?: number
  chunks: number
  stopAt?: number
  endedAt?: number
  error?: string
  late?: number | string
}

async function holdAndStop(t: TestContext, model: 'stop-graceful' | 'stop-stubborn') {
  const calls: Gateway[] = []
  const origin = await site(t, async (req: IncomingMessage, res: ServerResponse) => {
    for await (const _ of req);
    const call: Gateway = { at: Date.now() }
    calls.push(call)
    res.on('close', () => (call.closed = Date.now()))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    // One delta, then the generation runs on until somebody closes the stream.
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'c1',
          object: 'chat.completion.chunk',
          created: 1,
          model,
          choices: [{ index: 0, delta: { role: 'assistant', content: 'Working' }, finish_reason: null }]
        }) +
        '\n\n'
    )
  })
  const connection = new Connection(origin, session(), async () => {})
  const directory = await scratch(t)
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const usage: number[] = []
  const win = await openNative({
    runtime: {
      node: process.execPath,
      worker: fileURLToPath(new URL('./fixtures/stop-host/worker.mjs', import.meta.url)),
      scratch: directory
    },
    directory,
    connection,
    workspace,
    groups: [{ id: 1, models: [{ id: model, images: false, context: 32768 }] }],
    group: 1,
    model,
    onUsage: (_id, status) => usage.push(status),
    onExit: () => {}
  })
  try {
    for (let i = 0; i < 200 && !calls.length; i++) await delay(25)
    assert.equal(calls.length, 1, 'the Host holds one stream')
    await delay(100)
    assert.equal(win.busy, true)
    const closing = Date.now()
    await win.close()
    const outcome = JSON.parse(await readFile(join(win.directory, 'stop-host.json'), 'utf8')) as Outcome
    return { outcome, calls, closing, finished: Date.now(), usage }
  } finally {
    await win.close()
    await connection.stop()
  }
}

test('quitting lets the Host end its own Turn and starts no new request', async t => {
  const { outcome, calls, closing } = await holdAndStop(t, 'stop-graceful')
  assert.equal(outcome.status, 200)
  assert.ok(outcome.chunks > 0)
  // Two processes' clocks: allow a few milliseconds of calibration skew.
  assert.ok(outcome.stopAt && outcome.stopAt >= closing - 50, JSON.stringify({ outcome, closing }))
  // The Host was told first and ended its stream itself; the route did not cut it.
  assert.equal(outcome.stream, 'ended-by-host', JSON.stringify(outcome))
  // A request made after the stop reaches no model.
  assert.equal(outcome.late, 403)
  assert.equal(calls.length, 1)
  // The generation stopped with the Host's stream.
  assert.ok(calls[0].closed && outcome.endedAt, JSON.stringify({ outcome, calls }))
  assert.ok(calls[0].closed - outcome.stopAt < hostStreamGrace, JSON.stringify({ outcome, calls }))
})

test('a stream the stopping Host keeps open is cut after the grace period', async t => {
  const { outcome, calls, closing, finished } = await holdAndStop(t, 'stop-stubborn')
  assert.equal(outcome.stream, 'cut', JSON.stringify(outcome))
  assert.ok(outcome.stopAt && outcome.endedAt)
  const held = outcome.endedAt - outcome.stopAt
  assert.ok(held >= hostStreamGrace - 100 && held < hostStreamGrace + 1500, String(held))
  assert.equal(calls.length, 1)
  assert.ok(calls[0].closed && calls[0].closed - outcome.stopAt < hostStreamGrace + 1500)
  assert.ok(finished - closing < hostStreamGrace + 5000)
})
