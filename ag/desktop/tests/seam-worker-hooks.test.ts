import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'

const workerSource = await readFile(new URL('../runtime/worker.mjs', import.meta.url), 'utf8')

const fakeRuntime = `
let buffer = ''
let sequence = 0
let pendingApproval
function send(value) { process.stdout.write(JSON.stringify(value) + '\\n') }
function event(type, data = {}) {
  return { type, data, seq: sequence, time: 1 }
}
function finish(sessionId, messageId) {
  const rows = [
    event('agent/inbox/spliced', { inserted: [{ id: messageId, role: 'user', content: [{ type: 'text', text: 'fixture prompt' }] }] }),
    event('turn/start', { turn: 1 }),
    event('step/start', { turn: 1, step: 1 }),
    event('user/message', { turn: 1, step: 1, message: { id: messageId, role: 'user', content: [{ type: 'text', text: 'fixture prompt' }] } }),
    event('assistant/message', { turn: 1, step: 1, message: { id: 'assistant-fixture', role: 'assistant', content: [{ type: 'text', text: 'fixture answer' }] } }),
    event('step/end', { turn: 1, step: 1 }),
    event('turn/end', { turn: 1, reason: { kind: 'completed' } })
  ]
  for (const row of rows) {
    row.seq = sequence++
    send({ jsonrpc: '2.0', method: 'session.event', params: { sessionId, event: row } })
  }
  send({ jsonrpc: '2.0', method: 'session.status', params: { sessionId, status: 'idle' } })
}
function request(message) {
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { serverInfo: { name: 'fixture-runtime', version: 'rc.1-fixture' } } })
    return
  }
  if (message.method === 'session/query') {
    const sessionId = message.params.sessionId
    const messageId = 'message-fixture'
    pendingApproval = { id: 'approval-fixture', queryId: message.id, sessionId, messageId }
    send({
      jsonrpc: '2.0',
      id: pendingApproval.id,
      method: 'approval/request',
      params: { sessionId, toolName: 'fixture-provider', callId: 'call-fixture', reason: 'Synthetic provider request' }
    })
    return
  }
  if (message.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: message.id, result: {} })
    return
  }
  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'fixture method not found' } })
}
function response(message) {
  if (!pendingApproval || message.id !== pendingApproval.id) return
  const current = pendingApproval
  pendingApproval = undefined
  if (message.result?.outcome !== 'allowed-once') {
    send({ jsonrpc: '2.0', id: current.queryId, error: { code: -32000, message: 'fixture approval denied' } })
    return
  }
  send({ jsonrpc: '2.0', id: current.queryId, result: { kind: 'prompt', messageId: current.messageId } })
  finish(current.sessionId, current.messageId)
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  buffer += chunk
  for (;;) {
    const at = buffer.indexOf('\\n')
    if (at < 0) break
    const line = buffer.slice(0, at).trim()
    buffer = buffer.slice(at + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (message.method) request(message)
    else if (message.id) response(message)
  }
})
process.stdin.on('end', () => process.exit(0))
`

test('worker SDK hooks expose approval requests and preserve the consumed event sequence', async t => {
  assert.match(workerSource, /new DeepSeekHarness\(\{[\s\S]*onUserQuestion:/)
  assert.match(workerSource, /engine\.client\.start\(\)/)
  assert.match(workerSource, /engine\.client\.onRequest\(tools \? approval/)
  assert.match(workerSource, /session\.run\(blocks, \{[\s\S]*onNotification\(/)
  const root = await mkdtemp(join(tmpdir(), 'ag-seam-worker-'))
  const script = join(root, 'fake-runtime.mjs')
  await writeFile(script, fakeRuntime, { flag: 'wx' })

  const requests: { method: string; params: Record<string, unknown> }[] = []
  const harness = new DeepSeekHarness({
    dshBin: script,
    dshHome: join(root, 'home'),
    cwd: root,
    processCwd: root,
    env: { NODE_ENV: 'test' },
    provider: 'ag-gateway',
    model: 'fixture-model',
    approvalRequests: true,
    initializeTimeoutMs: 3000,
    requestTimeoutMs: 3000,
    shutdownTimeoutMs: 1000,
    disposeEofGraceMs: 300,
    disposeGraceMs: 300
  })
  t.after(async () => {
    await harness.close()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })

  // These are the two low-level hooks runtime/worker.mjs uses: start before
  // installing the handler, then session.run with an event observer.
  assert.equal(typeof harness.client.start, 'function')
  assert.equal(typeof harness.client.onRequest, 'function')
  assert.equal(typeof harness.session, 'function')
  assert.equal(typeof harness.run, 'function')
  harness.client.start()
  harness.client.onRequest(async (method, params) => {
    requests.push({ method, params })
    assert.equal(method, 'approval/request')
    assert.equal(params.toolName, 'fixture-provider')
    return { outcome: 'allowed-once' }
  })

  const observed: string[] = []
  const result = await harness.run('fixture prompt', {
    sessionId: 'session-fixture',
    onNotification(notification) {
      if (notification.method === 'session.event') {
        const event = notification.params.event
        if (event && typeof event === 'object' && 'type' in event) observed.push(String(event.type))
      }
    }
  })
  assert.deepEqual(
    requests.map(request => request.method),
    ['approval/request']
  )
  assert.deepEqual(
    result.events.map(event => event.type),
    [
      'agent/inbox/spliced',
      'turn/start',
      'step/start',
      'user/message',
      'assistant/message',
      'step/end',
      'turn/end'
    ]
  )
  assert.deepEqual(
    observed,
    result.events.map(event => event.type)
  )
  assert.equal(result.finalResponse, 'fixture answer')
  assert.equal(result.finishReason, 'completed')
})
