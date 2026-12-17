import test from 'node:test'
import assert from 'node:assert/strict'
import { budget, checkSdkReview, commandPlan, nodeLimit, referenceLimit, sdkGraphBudget } from '../src/commands.ts'
import { planWorkflow, interruptWorkflow } from '../src/workflow.ts'
import { graphClock, runGraph, sdkGraphTools } from '../src/main/commands.ts'
import { Decisions } from '../src/main/decisions.ts'
import { runWorkflow } from '../src/main/workflow.ts'
import type { Connection } from '../src/main/client.ts'
import type { Options } from '../src/main/engine.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import type { Turn } from '../src/shared.ts'
import { rejects, scratch } from './fixture.ts'

const models = [
  { id: 'first', images: false, maxOutput: 512 },
  { id: 'second', images: false, maxOutput: 120000 },
  { id: 'final', images: false, maxOutput: 128 }
]
const wallet = { groupId: 1, group: 'Synthetic', linked: true }

function sdkPlan(stepLimit: 4 | 8 | 16 | 32 | undefined, separate = false) {
  return commandPlan({
    stepLimit, ...(separate ? { separate: true as const } : {}),
    nodes: ['first', 'final'].map(id => ({
      id, model: id, wallet: 1, label: id, instruction: 'task', x: 0, y: 0
    })), links: separate ? [] : [{ from: 'first', to: 'final' }]
  }, [wallet])
}

const prompt = { id: 'approve', tool: 'read', model: 'first', workdir: '.', target: 'synthetic' }
const form = { id: 'ask', model: 'first', items: [{ id: 'choice', question: 'Which?' }] }
function queue() {
  const turn = { operations: [] } as unknown as Turn
  const visible: (string | undefined)[] = []
  const decisions = new Decisions(row => visible.push(row.approval?.id ?? row.question?.id))
  return { decisions, visible, turn, tools: decisions.bind(turn, '.', 'synthetic', 'ask', () => {}) }
}

test('SDK graph confirmation uses the executable ceiling and retains review for a larger saved template', () => {
  const flow = sdkPlan(8)
  flow.stages[1].wallet = 2
  flow.stages[1].walletName = 'Other'
  const sdk = sdkGraphBudget(flow, false, true)
  assert.deepEqual(sdk.rows.map(row => [row.wallet, row.requests]), [[1, 4], [2, 4]])
  assert.equal(sdk.total, 8)
  assert.equal(sdk.requiresReview, true)
  assert.throws(() => checkSdkReview(flow, false, true), rejects('workflow'))
  assert.throws(() => checkSdkReview(flow, false, true, 16), rejects('workflow'))
  checkSdkReview(flow, false, true, 8)
  assert.throws(() => checkSdkReview(flow, true, true, 8), rejects('workflow'))
  assert.throws(() => checkSdkReview(flow, false, false, 8), rejects('workflow'))
  assert.deepEqual(sdkGraphBudget(flow, true, true).rows.map(row => row.requests), [4, 5])
  assert.equal(sdkGraphBudget(sdkPlan(undefined), false, true).requiresReview, false)
  assert.equal(budget(flow, false, true).total, 16)
  assert.equal(flow.stepLimit, 8)
})

test('SDK graph preview and per-stage limits agree for tools, chat, drafts and separate outputs', async () => {
  for (const cap of [undefined, 4, 8, 16, 32] as const)
    for (const tools of [true, false])
      for (const file of [true, false])
        for (const separate of [true, false]) {
          const { options } = fixture()
          if (tools) options.tools = queue().tools
          if (file) options.document = 'md'
          const flow = sdkPlan(cap, separate)
          const base = tools ? 4 : 1
          const expected = [base, Math.min(cap ?? Infinity, base + Number(file && !separate))]
          const seen: number[] = []
          // A saved or injected observation never becomes a new grant.
          flow.stages[0].sdkLimit = 99
          const quote = sdkGraphBudget(flow, file, tools)
          assert.equal(quote.total, expected[0] + expected[1])
          checkSdkReview(flow, file, tools, quote.total)
          await runGraph(options, flow, options.blocks, async () => {}, async stage => {
            seen.push(stage.stage!.limit)
            return { answer: 'done', drafts: [] }
          })
          assert.deepEqual(seen, expected)
          assert.deepEqual(flow.stages.map(row => row.sdkLimit), expected)
        }
  const { options } = fixture()
  const native = sdkPlan(8)
  const limits: number[] = []
  await runGraph(options, native, options.blocks, async () => {}, async stage => {
    limits.push(stage.stage!.limit)
    return { answer: 'done', drafts: [] }
  }, { images: false })
  assert.deepEqual(limits, [8, 8])
  assert.ok(native.stages.every(row => row.sdkLimit === undefined))
})

test('SDK graph decisions exclude only the waiting interval at 599 seconds, including overlapping prompts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0
  function advance(ms: number) {
    now += ms
    t.mock.timers.tick(ms)
  }
  const clock = graphClock(600_000, () => now)
  const control = graphClock(600_000, () => now)
  const { decisions, visible, tools } = queue()
  const a = sdkGraphTools(tools, clock, 'a')
  const b = sdkGraphTools(tools, clock, 'b')
  try {
    advance(599_000)
    const allow = a.decide(prompt, clock.signal)
    const answer = b.question!(form, clock.signal)
    assert.deepEqual(visible, ['approve'])
    advance(1_000)
    assert.equal(control.signal.aborted, true)
    decisions.reply({ type: 'approve', id: prompt.id, allow: false })
    assert.equal(await allow, false)
    assert.deepEqual(visible, ['approve', 'ask'])
    advance(1_000)
    assert.equal(clock.signal.aborted, false)
    decisions.reply({ type: 'answer', id: form.id })
    assert.equal(await answer, undefined)
    assert.deepEqual(visible, ['approve', 'ask', undefined])
    advance(999)
    assert.equal(clock.signal.aborted, false)
    advance(1)
    assert.equal(clock.signal.aborted, true)
    assert.equal(now, 602_000)
  } finally {
    control.close()
    clock.close()
  }
})

test('SDK graph pending decisions cannot survive withdrawal, stop or changed terms and never repeat a stage', async () => {
  for (const reason of ['terms', 'stop', 'account', 'withdraw', 'deny', 'allow']) {
    const { options, replace, stop, account } = fixture()
    const { decisions, tools, visible } = queue()
    options.tools = tools
    const flow = sdkPlan(8)
    let entered = 0
    let allowed = 0
    const run = runGraph(options, flow, options.blocks, async () => {}, async stage => {
      if (++entered === 1) {
        const local = new AbortController()
        const choice = stage.tools!.decide(prompt, AbortSignal.any([stage.signal, local.signal]))
        if (reason === 'terms') replace()
        if (reason === 'stop') stop.abort()
        if (reason === 'account') account.abort()
        if (reason === 'withdraw') local.abort()
        if (!stage.signal.aborted && !local.signal.aborted)
          decisions.reply({ type: 'approve', id: prompt.id, allow: reason !== 'deny' })
        if (await choice) allowed++
      }
      return { answer: 'ok', drafts: [] }
    })
    if (reason === 'terms') await assert.rejects(run, rejects('catalogChanged'))
    else if (reason === 'stop' || reason === 'account') await assert.rejects(run, rejects('cancelled'))
    else await run
    assert.deepEqual(visible, ['approve', undefined])
    assert.equal(allowed, Number(reason === 'allow'))
    assert.equal(entered, ['terms', 'stop', 'account'].includes(reason) ? 1 : 2)
    assert.throws(() => decisions.reply({ type: 'approve', id: prompt.id, allow: true }), rejects('invalid'))
  }
})

test('Graph file delivery retains two finished sections above the UTF-8 document budget', async () => {
  const { options } = fixture()
  options.document = 'md'
  const flow = commandPlan({
    separate: true, links: [],
    nodes: ['first', 'second'].map(id => ({
      id, model: id, wallet: 1, label: id, instruction: 'task', x: 0, y: 0
    }))
  }, [wallet])
  const result = '汉'.repeat(22000)
  assert.ok(Buffer.byteLength(result) * 2 > 128 * 1024)
  let calls = 0
  const run = () => runGraph(options, flow, options.blocks, async () => {}, async () => {
    calls++
    return { answer: result, drafts: [] }
  })
  await assert.rejects(run(), rejects('file'))
  assert.deepEqual(flow.stages.map(row => [row.state, row.result]), [['done', result], ['done', result]])
  await assert.rejects(run(), rejects('graph'))
  assert.equal(calls, 2)
})

test('Graph handoff reads a failed join and complete long text through the local store and renderer', async t => {
  const { h } = await import('vue')
  const { renderToString } = await import('vue/server-renderer')
  const { default: MarkdownText } = await import('../src/ui/MarkdownText.ts')
  const root = await scratch(t)
  const codec: CryptoStore = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => Buffer.from(text).reverse(),
    decryptStringAsync: async bytes => ({ result: Buffer.from(bytes).reverse().toString(), shouldReEncrypt: false })
  }
  const store = () => new LocalStore(root, 'https://synthetic.invalid', codec)
  const { options } = fixture()
  const flow = commandPlan({
    nodes: ['first', 'final'].map(id => ({
      id, model: id, wallet: 1, label: id, instruction: 'task', x: 0, y: 0
    })), links: [{ from: 'first', to: 'final' }]
  }, [wallet])
  const complete = 'origin-' + 'a'.repeat(239989) + '-end'
  let calls = 0
  await assert.rejects(runGraph(options, flow, options.blocks, async () => {}, async () => {
    calls++
    return { answer: complete, drafts: [] }
  }), rejects('graphInputs'))
  assert.equal(calls, 1)
  interruptWorkflow(flow, false)
  const turn: Turn = {
    id: 'turn', model: 'final', input: 'task', files: [], answer: '', phase: 'failed',
    error: 'graphInputs', steps: 1, at: 1, workflow: flow, drafts: []
  }
  await store().saveTrace('one', 'session', turn)
  const text = 'b'.repeat(131071) + '𠮷'
  const done: Turn = { ...turn, id: 'reply', workflow: undefined, error: undefined, phase: 'done', answer: text }
  await store().save('one', root, { tasks: [{ id: 'a', title: 'Synthetic', updated: 1, turns: [turn, done] }] })
  const fresh = store()
  const trace = await fresh.trace('one', 'session')
  const turns = (await fresh.history('one', root)).tasks[0].turns
  assert.equal(await fresh.trace('other', 'session'), undefined)
  assert.ok(trace?.workflow)
  const first = trace.workflow.stages[0]
  assert.equal(first.state, 'done')
  assert.equal(first.result, complete)
  assert.deepEqual(turns[0], trace)
  assert.equal(turns[1].answer, text)
  for (const body of [first.result, turns[1].answer]) {
    assert.ok(body)
    const html = await renderToString(h(MarkdownText, { text: body }))
    assert.ok(html.includes(body))
  }
})

function fixture() {
  const stop = new AbortController()
  const account = new AbortController()
  let current = true
  const connection = {
    session: { account: wallet, wallets: [] },
    signal: account.signal,
    catalogStatus: () => ({ revision: 'fixed' }),
    catalogGuard: () => () => current,
    models: async () => models
  } as unknown as Connection
  const options: Options = {
    connection, model: models[2], currentCatalog: () => current,
    runtime: { node: '', worker: '', scratch: '' },
    blocks: [{ type: 'text', text: 'task' }],
    wallet: 1, phase() {}, delta() {}, signal: stop.signal
  }
  return { options, stop, account, replace: () => { current = false } }
}

function plan(compare = false) {
  return planWorkflow(
    { mode: compare ? 'compare' : 'review', partner: 'first', alternative: 'second' },
    'task', 'final', 'composite', models.map(m => m.id)
  )
}

for (const size of [12000, 12001, 48000, 48001]) {
  test('Legacy handoff fits the exact encoded candidate / ' + size, async () => {
    const { options } = fixture()
    const flow = plan()
    const stage = flow.stages[0].label
    const prefix = '𠮷'.repeat(6001) + '"\\\n'
    const candidate = size < referenceLimit
      ? 'x'.repeat(size)
      : prefix + 'z'.repeat(size - JSON.stringify([{ stage, candidate: prefix }]).length)
    const expected = JSON.stringify([{ stage, candidate }])
    const calls: Options[] = []
    let saved = ''
    const start = () => runWorkflow(options, flow, options.blocks, async () => {
      saved = JSON.stringify(flow)
    }, async o => {
      calls.push(o)
      o.phase('responding', 1)
      return { answer: o.stage?.final ? 'final answer' : candidate, drafts: [] }
    })
    if (size > referenceLimit) {
      await assert.rejects(start(), rejects('graphInputs'))
      assert.equal(calls.length, 1)
      assert.equal(flow.stages[1].steps, 0)
    } else {
      assert.equal((await start()).answer, 'final answer')
      assert.deepEqual(calls.map(o => [o.model.id, o.model.maxOutput, o.stage?.limit]),
        [['first', 512, 1], ['final', 128, 3]])
      const block = calls[1].blocks.at(-1)
      assert.ok(block?.type === 'text')
      assert.equal(block.text.split('\n').at(-1), expected)
    }
    assert.equal(JSON.parse(saved).stages[0].result, candidate)
    assert.equal(flow.stages[0].state, 'done')
    const count = calls.length
    await assert.rejects(start(), rejects('workflow'))
    assert.equal(calls.length, count)
  })
}

test('Legacy handoff accounts for both drafts and does not bill an impossible later branch', async () => {
  for (const lengths of [[12001, 12001], [24000, 24000], [48000, 1]]) {
    const { options } = fixture()
    const flow = plan(true)
    const drafts = lengths.map((n, i) => String(i).repeat(n))
    const calls: string[] = []
    const run = runWorkflow(options, flow, options.blocks, async () => {}, async o => {
      calls.push(o.model.id)
      o.phase('thinking', 1)
      if (calls.length === 3) {
        const b = o.blocks.at(-1)
        assert.ok(b?.type === 'text')
        assert.deepEqual(JSON.parse(b.text.split('\n').at(-1)!), drafts.map((candidate, i) =>
          ({ stage: flow.stages[i].label, candidate })))
      }
      return { answer: drafts[calls.length - 1] ?? 'ok', drafts: [] }
    })
    if (lengths[0] === 12001) assert.equal((await run).answer, 'ok')
    else await assert.rejects(run, rejects('graphInputs'))
    assert.deepEqual(calls, models.slice(0, lengths[0] === 48000 ? 1 : lengths[0] === 24000 ? 2 : 3).map(m => m.id))
    assert.equal(flow.stages[0].result, drafts[0])
  }
})

for (const action of ['stop', 'logout', 'terms', 'disk'] as const) {
  test('Completed stages stay put before the next dispatch / ' + action, async () => {
    for (const graph of [false, true]) {
      const { options, stop, account, replace } = fixture()
      const flow = graph ? commandPlan({
        nodes: ['first', 'final'].map(id => ({
          id, wallet: 1, label: id, model: id, x: 0, y: 0, instruction: 'task'
        })), links: [{ from: 'first', to: 'final' }]
      }, [wallet]) : plan()
      let calls = 0
      const answer = '𠮷'.repeat(6001)
      const checkpoint = async () => {
        assert.equal(flow.stages[0].result, answer)
        if (action === 'stop') stop.abort()
        else if (action === 'logout') account.abort()
        else if (action === 'terms') replace()
        else throw Error('disk')
      }
      const stage = async () => {
        calls++
        return { answer, drafts: [] }
      }
      const run = () => graph
        ? runGraph(options, flow, options.blocks, checkpoint, stage)
        : runWorkflow(options, flow, options.blocks, checkpoint, stage)
      await assert.rejects(run(), action === 'disk' ? /disk/ :
        rejects(action === 'terms' ? 'catalogChanged' : 'cancelled'))
      interruptWorkflow(flow, action === 'stop')
      assert.equal(flow.stages[0].result, answer)
      assert.equal(flow.stages[0].state, 'done')
      await assert.rejects(run(), rejects(graph ? 'graph' : 'workflow'))
      assert.equal(calls, 1)
    }
  })
}

test('Graph handoff keeps the original aggregate trace ceiling across independent exits', async () => {
  const { options } = fixture()
  const flow = commandPlan({
    separate: true, links: [],
    nodes: Array.from({ length: 28 }, (_, n) => ({
      id: 'n' + n, model: 'first', label: 'n' + n, instruction: 'task', wallet: 1, x: n * 10, y: 0
    }))
  }, [wallet])
  let calls = 0
  const value = 'x'.repeat(240000)
  await assert.rejects(runGraph(options, flow, options.blocks, async () => {}, async () => {
    calls++
    return { answer: value, drafts: [] }
  }), rejects('limit'))
  const n = Math.floor(nodeLimit * 12000 / value.length)
  assert.equal(calls, n + 1)
  assert.equal(flow.stages.filter(s => s.result === value && s.state === 'done').length, n)
})
