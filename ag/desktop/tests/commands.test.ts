import test from 'node:test'
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readdir } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { grant, rejects, scratch, site } from './fixture.ts'
import { Connection, allowedWallets, nonce, parseSession } from '../src/main/client.ts'
import { commandBlocks, runGraph } from '../src/main/commands.ts'
import {
  arrange,
  canLink,
  checkedGraph,
  commandPlan,
  nodeLimit,
  ordered,
  terminals
} from '../src/commands.ts'
import { interruptWorkflow } from '../src/workflow.ts'
import type { CommandGraph, CommandNode } from '../src/shared.ts'

function ticket() {
  const id = nonce()
  return {
    ...grant(100, 7, id),
    group_platform: 'openai',
    wallets: [
      {
        group_id: 2,
        group_name: 'Studio',
        group_platform: 'anthropic',
        access_token: 'agd1.' + id + '.' + nonce()
      }
    ]
  }
}
function node(id: string, wallet = 1): CommandNode {
  return { id, x: 220, y: 15, model: 'shared', label: id, wallet, instruction: 'RULE_' + id }
}
function example(): CommandGraph {
  return {
    nodes: [node('FINAL', 2), node('B', 2), node('A'), node('CHECK')],
    links: [
      { from: 'CHECK', to: 'FINAL' },
      { from: 'A', to: 'CHECK' },
      { from: 'B', to: 'FINAL' }
    ]
  }
}

test('validates wallet tokens and identities, including same-id routes and permission changes', async t => {
  const issued = ticket(),
    s = parseSession(issued)
  const secondary = issued.wallets[0]
  for (const wallets of [
    [secondary, secondary],
    [{ ...secondary, access_token: issued.access_token }],
    [{ ...secondary, group_id: 1 }],
    [{ ...secondary, key_id: 7 }],
    [{ ...secondary, access_token: ticket().wallets[0].access_token }],
    [{ ...secondary, group_platform: 'bad value' }]
  ])
    assert.throws(() => parseSession({ ...issued, wallets }), rejects('protocol'))
  const labels = allowedWallets(s)
  assert.deepEqual(
    labels.map(w => w.groupId),
    [1, 2]
  )
  assert.doesNotMatch(JSON.stringify(labels), /access|refresh|agd1\./)
  let linked = 0,
    refreshed = 0
  const origin = await site(t, async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const pay = JSON.parse(raw)
    if (pay.grant_type === 'wallet') {
      linked++
      assert.equal(pay.access_token, secondary.access_token)
      assert.equal(pay.group_id, 2)
      assert.equal(pay.refresh_token, undefined)
      res.end(JSON.stringify({ group_id: 2, key_id: 71 }))
    } else {
      refreshed++
      res.end(JSON.stringify({ ...issued, wallets: [{ ...secondary, key_id: 73 }] }))
    }
  })
  const connection = new Connection(origin, s, async () => {})
  t.after(() => connection.stop())
  await assert.rejects(connection.access(777), rejects('noGroup'))
  const access = await Promise.all([connection.access(2), connection.access(1), connection.access(2)])
  assert.deepEqual(access, [secondary.access_token, issued.access_token, secondary.access_token])
  assert.equal(linked, 1)
  connection.session.renewAt = 0
  await assert.rejects(connection.access(2), rejects('protocol'))
  assert.equal(refreshed, 1)
  assert.equal(s.wallets![0].keyId, 71)
})
test('flow validation keeps user coordinates, permits fan-in and parallel branches, rejects ambiguity', () => {
  const wallets = allowedWallets(parseSession(ticket()))
  const g = example()
  assert.equal(terminals(g)[0].id, 'FINAL')
  assert.equal(canLink(g, 'FINAL', 'A'), false)
  assert.equal(canLink(g, 'A', 'B'), true)
  assert.equal(canLink(g, 'A', 'CHECK'), false)
  assert.equal(canLink(g, 'missing', 'A'), false)
  assert.equal(canLink(g, 'B', 'B'), false)
  assert.deepEqual(
    ordered(g).map(r => r.map(n => n.id)),
    [['B', 'A'], ['CHECK'], ['FINAL']]
  )
  const saved = checkedGraph(g, wallets)
  arrange(g)
  assert.equal(saved.nodes[0].x, 220)
  assert.ok(g.nodes[0].x > g.nodes[3].x && g.nodes[1].y !== g.nodes[2].y)
  const flow = commandPlan(g, wallets)
  assert.deepEqual(
    flow.stages.map(n => n.wallet),
    [2, 1, 1, 2]
  )
  assert.equal(flow.profile, 'graph')
  const stage = flow.stages[2]
  assert.throws(() => commandBlocks(stage, flow.stages, []), rejects('partial'))
  for (const n of flow.stages.slice(0, 2)) {
    n.state = 'done'
    n.result = 'answer-' + n.label
  }
  const blocks = JSON.stringify(commandBlocks(stage, flow.stages, []))
  assert.match(blocks, /answer-A/)
  assert.doesNotMatch(blocks, /answer-B/)
  for (const invalid of [
    { ...g, links: [...g.links, { from: 'FINAL', to: 'A' }] },
    { ...g, links: [] },
    { ...g, links: g.links.slice(1) },
    { ...g, links: [...g.links, g.links[1]] },
    { ...g, nodes: [...g.nodes, node('A')] },
    { ...g, links: [{ from: 'missing', to: 'B' }] },
    { nodes: [], links: [] },
    { nodes: Array.from({ length: nodeLimit + 1 }, (_, i) => node(String(i))), links: [] },
    { nodes: [{ ...node('x'), x: Number.NaN }], links: [] }
  ])
    assert.throws(() => commandPlan(invalid, wallets), rejects('graph'))
  assert.throws(() => commandPlan(g, wallets.slice(0, 1)), rejects('noGroup'))
  assert.throws(
    () => commandPlan({ nodes: [{ ...node('x'), model: '' }], links: [] }, wallets),
    rejects('model')
  )
})

for (const mode of ['ok', 'missing', 'revoked', 'cancel', 'separate', 'pdf'] as const)
  test('native SDK over scoped command graph / ' + mode, { timeout: 60000 }, async t => {
    const s = parseSession(ticket()),
      root = resolve(import.meta.dirname, '..'),
      dir = await scratch(t)
    const separate = mode === 'separate' || mode === 'pdf'
    const flow = commandPlan(
      separate
        ? {
            separate: true,
            nodes: [node('B', 2), node('CHECK'), node('A')],
            links: [{ from: 'A', to: 'CHECK' }]
          }
        : example(),
      allowedWallets(s)
    )
    const calls: { step: string; wallet: number; content: string }[] = []
    const ctl = new AbortController()
    let peak = 0,
      active = 0,
      passes = 0
    const origin = await site(t, async (req, res) => {
      if (req.url === '/api/v1/desktop/token') {
        res.end('{"key_id":71,"group_id":2}')
        return
      }
      const w =
        req.headers.authorization === 'Bearer ' + s.access
          ? 1
          : req.headers.authorization === 'Bearer ' + s.wallets![0].access
            ? 2
            : 0
      assert.ok(w > 0)
      if (req.url === '/v1/models') {
        if (mode === 'revoked' && passes) {
          res.writeHead(403).end('{"reason":"DESKTOP_GROUP_DENIED"}')
          return
        }
        res.end(JSON.stringify({ data: mode === 'missing' && w === 1 ? [] : [{ id: 'shared' }] }))
        return
      }
      let raw = ''
      for await (const c of req) raw += c
      const data = JSON.parse(raw)
      const step = raw.match(/RULE_(A|B|FINAL|CHECK)\b/)?.[1] ?? ''
      assert.ok(step)
      assert.equal(data.model, 'shared')
      assert.equal(data.tools?.length ?? 0, 0)
      assert.equal(
        raw.includes(s.access) || raw.includes(s.refresh) || raw.includes(s.wallets![0].access),
        false
      )
      calls.push({ step, wallet: w, content: raw })
      active++
      peak = Math.max(active, peak)
      if (mode === 'cancel') ctl.abort()
      if (['A', 'B'].includes(step)) {
        const start = Date.now()
        while (calls.length < 2 && mode !== 'cancel' && Date.now() - start < 5000) await delay(20)
        await delay(80)
      }
      active--
      const frame = (delta: unknown, finish: string | null) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-graph',
          created: 10000,
          model: 'shared',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason: finish }]
        }) +
        '\n\n'
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(
        frame({ role: 'assistant', content: 'ANSWER_' + step }, null) + frame({}, 'stop') + 'data: [DONE]\n\n'
      )
    })
    const conn = new Connection(origin, s, async () => {})
    t.after(() => conn.stop())
    const work = runGraph(
      {
        connection: conn,
        model: { id: 'shared', images: false },
        document: mode === 'pdf' ? 'pdf' : undefined,
        signal: ctl.signal,
        blocks: [{ type: 'text', text: 'PAST_DIALOGUE\nREQUEST' }],
        phase: () => {},
        delta: () => {},
        context: {
          account: { instructions: 'ACCOUNT_SCOPE', notes: [] },
          task: { instructions: 'TASK_SCOPE', notes: ['REFERENCE'] }
        },
        runtime: {
          scratch: dir,
          node: process.env.AG_TEST_NODE || join(root, 'node_modules/node-win-x64/bin/node.exe'),
          worker: process.env.AG_TEST_WORKER || join(root, 'runtime/worker.mjs')
        }
      },
      flow,
      [{ type: 'text', text: 'REQUEST' }],
      async () => {
        passes++
      }
    )
    if (separate) {
      const out = await work
      assert.equal(calls.length, 3)
      assert.equal(peak, 2)
      assert.deepEqual(flow.outputs, ['B', 'CHECK'])
      assert.ok(calls.every(c => !c.content.includes('PAST_DIALOGUE')))
      assert.ok(!calls.find(c => c.step === 'CHECK')!.content.includes('ANSWER_B'))
      assert.ok(calls.find(c => c.step === 'CHECK')!.content.includes('ANSWER_A'))
      assert.ok(flow.stages.filter(r => r.id !== 'A').every(r => r.result === undefined))
      const combined = '## 1 · B\n\nANSWER_B\n\n## 2 · CHECK\n\nANSWER_CHECK'
      if (mode === 'pdf') {
        assert.equal(out.answer, '')
        assert.equal(out.drafts.length, 1)
        assert.match(out.drafts[0].name, /\.pdf$/)
        assert.equal(out.drafts[0].body, combined)
      } else {
        assert.equal(out.answer, combined)
        assert.deepEqual(out.drafts, [])
      }
    } else if (mode === 'ok') {
      const out = await work
      assert.equal(out.answer, 'ANSWER_FINAL')
      assert.equal(calls.length, 4)
      assert.equal(peak, 2)
      assert.equal(passes, 2)
      assert.deepEqual(calls.map(c => c.wallet).sort(), [1, 1, 2, 2])
      for (const c of calls) {
        assert.equal(c.wallet, ['A', 'CHECK'].includes(c.step) ? 1 : 2)
        assert.equal(c.content.includes('PAST_DIALOGUE'), c.step === 'FINAL')
        assert.equal(c.content.includes('ANSWER_A'), c.step === 'CHECK')
        assert.equal(c.content.includes('ANSWER_CHECK'), c.step === 'FINAL')
        assert.equal(c.content.includes('ANSWER_B'), c.step === 'FINAL')
        for (const word of ['TASK_SCOPE', 'ACCOUNT_SCOPE', 'REFERENCE']) assert.ok(c.content.includes(word))
      }
      assert.ok(flow.stages.every(row => row.state === 'done' && row.steps === 1))
    } else {
      await assert.rejects(
        work,
        rejects(mode === 'missing' ? 'model' : mode === 'cancel' ? 'cancelled' : 'noGroup')
      )
      interruptWorkflow(flow, mode === 'cancel')
      assert.ok(flow.stages.every(row => !['active', 'waiting'].includes(row.state)))
      if (mode === 'missing') assert.equal(calls.length, 0)
      if (mode === 'revoked') assert.equal(calls.length, 2)
      if (mode === 'cancel') assert.ok(calls.length <= 2)
    }
    assert.deepEqual(await readdir(dir), [])
  })
