// Standalone soak. A real worker and official SDK handle every stage.
// All endpoints are loopback fixtures. Only summaries are kept as evidence.
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { grant, site, scratch } from '../fixture.ts'
import { Connection, nonce, parseSession, allowedWallets } from '../../src/main/client.ts'
import { commandPlan, arrange } from '../../src/commands.ts'
import { runGraph } from '../../src/main/commands.ts'
import { root, output } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'

test('bounded real Harness SDK fan-out over local AG protocol fixture', { timeout: 240000 }, async t => {
  const group = nonce(),
    primary = grant(1, 95, group)
  const session = parseSession({
    ...primary,
    group_platform: 'openai',
    wallets: Array.from({ length: 7 }, (_, i) => ({
      group_id: i + 2,
      group_name: 'Wallet ' + (i + 2),
      group_platform: ['anthropic', 'composite', 'openai'][i % 3],
      access_token: 'agd1.' + group + '.' + nonce()
    }))
  })
  const credentials = [session.access, ...session.wallets.map(w => w.access)]
  const wallets = allowedWallets(session)
  const scratchDir = await scratch(t)
  const modelFor = w => ['model-a', 'model-b', 'model-c'][w % 3]
  const graph = { nodes: [], links: [] }
  for (let n = 0; n < 64; n++) {
    const id = String(n).padStart(2, '0'),
      w = 1 + (n % 8)
    graph.nodes.push({
      id,
      label: 'Stage ' + id,
      instruction: 'SCOPE_' + id,
      wallet: w,
      model: modelFor(w),
      x: 0,
      y: 0
    })
    if (n === 63) {
      for (let k = 56; k < 63; k++) graph.links.push({ from: String(k), to: id })
    } else if (n >= 8) {
      const rank = Math.floor(n / 8)
      for (let i = 0; i < 4; i++)
        graph.links.push({ from: String((rank - 1) * 8 + ((n + i) % 8)).padStart(2, '0'), to: id })
      if (rank >= 3)
        graph.links.push({ from: String((rank - 3) * 8 + ((n + 2) % 8)).padStart(2, '0'), to: id })
    }
  }
  arrange(graph)
  const plan = commandPlan(graph, wallets)
  assert.equal(plan.outputs, undefined)
  let peak = 0,
    requests = 0,
    received = 0,
    checked = 0,
    ledger = 0,
    paired = 0,
    folders = 0,
    history = 0
  const flights = new Set(),
    completed = new Set(),
    totals = new Map()
  const failures = []
  const origin = await site(t, async (req, res) => {
    try {
      let raw = ''
      for await (const chunk of req) raw += chunk
      if (req.url === '/api/v1/desktop/token') {
        const data = JSON.parse(raw),
          w = data.group_id
        assert.ok(w >= 2 && w <= 8 && credentials[w - 1] === data.access_token)
        assert.equal(data.grant_type, 'wallet')
        ++paired
        res.end(JSON.stringify({ group_id: w, key_id: w + 200 }))
        return
      }
      const wallet = credentials.findIndex(k => req.headers.authorization === 'Bearer ' + k) + 1
      assert.ok(wallet > 0)
      if (req.url === '/v1/models') {
        ledger++
        res.end(JSON.stringify({ data: [{ id: modelFor(wallet) }] }))
        return
      }
      assert.equal(req.url, '/v1/chat/completions')
      const job = JSON.parse(raw)
      assert.equal(job.model, modelFor(wallet))
      assert.equal(job.tools?.length ?? 0, 0)
      assert.ok(!credentials.some(k => raw.includes(k)) && !raw.includes(session.refresh))
      assert.ok(
        ['GLOBAL_RULE', 'SCOPED_RULE', 'TASK_REFERENCE', 'GLOBAL_REFERENCE', 'USER_TASK'].every(marker =>
          raw.includes(marker)
        )
      )
      const roles = Array.from(raw.matchAll(/SCOPE_(\d{2})/g), m => m[1])
      assert.equal(roles.length, 1)
      const [id] = roles,
        stage = plan.stages.find(n => n.id === id)
      assert.ok(!completed.has(id) && !flights.has(wallet))
      assert.equal(stage.wallet, wallet)
      if (raw.includes('SESSION_HISTORY')) history++
      assert.equal(raw.includes('SESSION_HISTORY'), id === '63')
      const expected = stage.from.slice().sort()
      const references = Array.from(raw.matchAll(/REPLY_(\d{2})/g), m => m[1]).sort()
      assert.deepEqual(references, expected)
      for (const k of expected) assert.ok(completed.has(k))
      received += expected.length
      flights.add(wallet)
      peak = Math.max(peak, flights.size)
      assert.ok(peak <= 2)
      requests++
      totals.set(wallet, (totals.get(wallet) ?? 0) + 1)
      if (requests <= 2) {
        const start = Date.now()
        while (requests < 2 && Date.now() - start < 5000) await delay(12)
      }
      await delay(15)
      const frame = (delta, finish) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-fixture',
          created: 10000,
          model: modelFor(wallet),
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason: finish }]
        }) +
        '\n\n'
      flights.delete(wallet)
      completed.add(id)
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(
        frame({ role: 'assistant', content: 'REPLY_' + id }, null) + frame({}, 'stop') + 'data: [DONE]\n\n'
      )
    } catch (e) {
      failures.push(e)
      res.writeHead(500).end('{}')
    }
  })
  const connection = new Connection(origin, session, async () => {})
  t.after(() => connection.stop())
  const runtime = {
    scratch: scratchDir,
    node: process.env.AG_TEST_NODE || join(root, 'node_modules/node-win-x64/bin/node.exe'),
    worker: process.env.AG_TEST_WORKER || join(root, 'runtime/worker.mjs')
  }
  const start = performance.now()
  const out = await runGraph(
    {
      connection,
      model: { id: 'model-b', images: false },
      signal: AbortSignal.timeout(210000),
      runtime,
      context: {
        account: { instructions: 'GLOBAL_RULE', notes: ['GLOBAL_REFERENCE'] },
        task: { instructions: 'SCOPED_RULE', notes: ['TASK_REFERENCE'] }
      },
      phase() {},
      delta() {},
      blocks: [{ type: 'text', text: 'USER_TASK SESSION_HISTORY' }]
    },
    plan,
    [{ type: 'text', text: 'USER_TASK' }],
    async () => {
      assert.equal((await readdir(scratchDir)).length, 0)
      checked++
      if (checked % 8 === 0) console.log('Verified SDK stages', requests)
    }
  ).catch(e => {
    throw failures[0] ?? e
  })
  folders = (await readdir(scratchDir)).length
  assert.equal(out.answer, 'REPLY_63')
  assert.equal(out.drafts.length, 0)
  assert.equal(completed.size, 64)
  assert.equal(requests, 64)
  assert.equal(paired, 7)
  assert.equal(peak, 2)
  assert.equal(ledger, 72)
  assert.equal(history, 1)
  assert.equal(folders, 0)
  assert.equal(received, graph.links.length)
  assert.ok(wallets.every(w => totals.get(w.groupId) === 8))
  assert.ok(plan.stages.every(n => n.state === 'done' && n.steps === 1))
  const result = {
    environment: 'official-sdk-local-sse-fixture',
    packaged: !!process.env.AG_TEST_WORKER,
    worker: await hash(runtime.worker),
    at: new Date().toISOString(),
    wallMs: Math.round(performance.now() - start),
    requests,
    models: 3,
    wallets: 8,
    routes: wallets.map(w => totals.get(w.groupId)),
    peak,
    historyRecipients: history,
    memoryVerified: requests,
    comparedEdges: received,
    checkedBatches: checked,
    catalogChecks: ledger,
    drafts: out.drafts.length,
    remainingScratch: folders,
    external: 0
  }
  await mkdir(join(output, 'evidence'), { recursive: true })
  await writeFile(
    join(output, 'evidence', result.packaged ? 'sdk-packaged.json' : 'sdk-local.json'),
    JSON.stringify(result, null, 2) + '\n'
  )
  console.log('Real SDK over local streams', JSON.stringify(result))
})
