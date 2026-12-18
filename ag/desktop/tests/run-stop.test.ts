import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { compile, computed, h, ref, shallowRef, watch } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { language, setLanguage, tr } from '../src/i18n.ts'

const source = (name: string) => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')

function requests() {
  const calls: {
    args: unknown[]
    resolve: (reply?: unknown) => void
    reject: (error: Error) => void
  }[] = []
  const send = (...args: unknown[]) => new Promise((resolve, reject) => calls.push({ args, resolve, reject }))
  return { calls, send }
}

// Exercise Studio's actual editor callbacks with only the run bridge and render seat.
function studio(phase?: 'done' | 'failed' | 'stopped') {
  const { calls, send } = requests()
  const traces = requests()
  let render!: () => any
  let publish!: (event: object) => void
  let closed = 0
  const studioSource = source('native/studio.mjs')
  const code = studioSource.slice(studioSource.indexOf('export function editor')).replace('export ', '')
  const editor = runInNewContext(code + '\neditor', {
    computed,
    ref,
    shallowRef,
    RunNetwork: {},
    h: (_: unknown, props: object) => props,
    mount: (_node: unknown, _css: unknown, draw: typeof render) => {
      render = draw
      return () => {}
    }
  })
  const summary = { session: 's', command: 'a', done: phase !== undefined, phase }
  const dispose = editor(null, '', {
    mode: 'run',
    id: 's',
    settings: {},
    trace: { summary, flow: { stages: [{ id: 'first', steps: 2 }] } },
    api: {
      stop: send,
      trace: (...args: unknown[]) => {
        assert.equal(typeof publish, 'function')
        return traces.send(...args)
      },
      onRun: (receive: typeof publish) => {
        publish = receive
        return () => {}
      }
    },
    read: (request: Promise<unknown>) => request,
    close: () => closed++
  })
  async function reply(index: number, value: unknown) {
    // Let the VM attach to the host promise, then deliver its result to the awaiting editor.
    await Promise.resolve()
    const trace = traces.calls[index]
    if (value instanceof Error) trace.reject(value)
    else trace.resolve(value)
    await Promise.resolve()
  }
  return { calls, render, publish, summary, dispose, closed: () => closed, traces: traces.calls, reply }
}

test('Studio stops only the displayed command, with one explicit retry and no bridge text', async () => {
  const s = studio()
  const stop = s.render().onStop
  await stop('other')
  const first = stop('a')
  await stop('a')
  assert.deepEqual(
    s.calls.map(c => c.args),
    [['s', 'a']]
  )
  s.publish({ ...s.summary, session: 'other', done: true })
  assert.equal(s.render().stopState, 'pending')
  s.calls[0].reject(Error('private detail'))
  await first
  assert.equal(s.render().stopState, 'failed')
  assert.doesNotMatch(JSON.stringify(s.render()), /private detail/)
  assert.equal(s.calls.length, 1)
  const retry = stop('a')
  assert.equal(s.render().stopState, 'pending')
  s.calls[1].resolve()
  await retry
  assert.equal(s.closed(), 0)
  assert.equal(s.render().stopState, 'pending')
  assert.equal(s.render().running, true)
  assert.equal(s.traces.length, 2)
  await s.reply(1, { summary: { ...s.summary, done: true, phase: 'stopped' } })
  assert.equal(s.render().turn.phase, 'stopped')
  assert.equal(s.render().running, false)
  s.dispose()
})

for (const phase of ['done', 'failed', 'stopped']) {
  test('Studio keeps the real ' + phase + ' event when Stop settles late', async () => {
    const s = studio()
    const pending = s.render().onStop('a')
    s.publish({ ...s.summary, done: true, phase, rows: [{ id: 'first', steps: 3 }] })
    if (phase === 'failed') s.calls[0].reject(Error('late'))
    else s.calls[0].resolve()
    await pending
    assert.equal(s.closed(), 0)
    assert.equal(s.render().running, false)
    assert.equal(s.render().turn.phase, phase)
    assert.equal(s.render().turn.steps, 3)
    assert.equal(s.render().stopState, undefined)
    s.dispose()
  })
}

test('a failed graph keeps the host explanation and partial results when a shorter saved trace arrives', async () => {
  const s = studio()
  s.publish({ ...s.summary, done: true, phase: 'failed', error: 'Check tools and usage' })
  await s.reply(1, {
    summary: { ...s.summary, done: true, phase: 'failed', error: 'failed' },
    answer: 'partial'
  })
  assert.equal(s.render().hostIssue, 'Check tools and usage')
  assert.equal(s.render().turn.answer, 'partial')
  assert.equal(s.closed(), 0)
  assert.equal(s.calls.length, 0)
  s.dispose()
})

test('a successor cannot receive a stale Studio Stop or its failure', async () => {
  const s = studio()
  const pending = s.render().onStop('a')
  s.publish({ ...s.summary, command: 'b' })
  assert.equal(s.closed(), 1)
  s.calls[0].reject(Error('late'))
  await pending
  assert.equal(s.render().stopState, 'disabled')
  await s.render().onStop('a')
  assert.equal(s.calls.length, 1)
  s.dispose()
})

test('a dismissed Studio map cannot close its replacement on acknowledgement', async () => {
  const s = studio()
  const pending = s.render().onStop('a')
  s.dispose()
  s.calls[0].resolve()
  await pending
  assert.equal(s.closed(), 0)
})

for (const phase of ['done', 'failed', 'stopped']) {
  test('Studio reconciles a missed ' + phase + ' publication after subscribing', async () => {
    const s = studio()
    assert.deepEqual(
      s.traces.map(c => c.args),
      [['s', true]]
    )
    const answer = phase === 'done' ? 'saved result' : ''
    await s.reply(0, {
      summary: { ...s.summary, done: true, phase, rows: [{ id: 'first', steps: 4 }] },
      flow: { stages: [{ id: 'first', steps: 4, state: phase }] },
      answer
    })
    const map = s.render()
    assert.equal(map.running, false)
    assert.equal(map.turn.phase, phase)
    assert.equal(map.turn.steps, 4)
    assert.equal(map.turn.answer, answer)
    assert.equal(map.flow.stages[0].state, phase)
    await map.onStop('a')
    assert.equal(s.calls.length, 0)
    assert.equal(s.traces.length, 1)
    assert.equal(s.closed(), 0)
    s.dispose()
  })
}

test('Studio dismisses superseded or unverifiable active traces without claiming completion', async () => {
  for (const result of [
    { summary: { session: 's', command: 'b', done: false } },
    { summary: { session: 's', command: 'b', done: true, phase: 'done' }, answer: 'other' },
    { summary: { session: 'other', command: 'a', done: true, phase: 'done' }, answer: 'other' },
    { summary: { session: 's', command: 'a', done: true } },
    undefined,
    Error('unavailable')
  ]) {
    const s = studio()
    const stop = s.render().onStop
    await s.reply(0, result)
    assert.equal(s.closed(), 1)
    assert.equal(s.render().turn.id, 'a')
    assert.equal(s.render().turn.answer, '')
    assert.notEqual(s.render().turn.phase, 'done')
    await stop('a')
    assert.equal(s.calls.length, 0)
    s.dispose()
  }
})

test('a missed terminal result beats a pending Studio Stop acknowledgement', async () => {
  const s = studio()
  const pending = s.render().onStop('a')
  await s.reply(0, { summary: { ...s.summary, done: true, phase: 'failed' } })
  s.calls[0].resolve()
  await pending
  assert.equal(s.render().turn.phase, 'failed')
  assert.equal(s.render().stopState, undefined)
  assert.equal(s.closed(), 0)
  s.dispose()
})

test('new Studio publications win over late reads, including a successor’s answer', async () => {
  const s = studio()
  s.publish({ ...s.summary, rows: [{ id: 'first', steps: 3 }] })
  await s.reply(0, { summary: s.summary })
  assert.equal(s.render().turn.steps, 3)
  s.publish({ ...s.summary, done: true, phase: 'stopped', rows: [{ id: 'first', steps: 4 }] })
  await s.reply(1, {
    summary: { ...s.summary, command: 'b', done: true, phase: 'done' },
    flow: { stages: [{ id: 'other', steps: 9 }] },
    answer: 'other'
  })
  assert.equal(s.render().turn.phase, 'stopped')
  assert.equal(s.render().turn.steps, 4)
  assert.equal(s.render().turn.answer, '')
  assert.equal(s.closed(), 0)
  s.dispose()
})

test('Studio skips terminal history and ignores a reconciliation reply after disposal', async () => {
  const history = studio('done')
  assert.equal(history.traces.length, 0)
  history.dispose()
  const s = studio()
  s.dispose()
  await s.reply(0, { summary: { ...s.summary, command: 'b' } })
  assert.equal(s.closed(), 0)
})

const snapshot = (id: string, phase = 'thinking', issue?: string) => ({
  active: 's',
  tasks: [{ id: 's', turns: [{ id, phase, workflow: {} }] }],
  issue
})

function standalone() {
  const app = source('ui/App.vue')
  const code = app.slice(app.indexOf('const task = computed'), app.indexOf('const booksOpen'))
  const { outputText } = ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2022 } })
  const state = ref(snapshot('a', 'thinking', 'storage'))
  const { calls, send } = requests()
  const run = runInNewContext(outputText + '\n({stopRun, executionId, inspectionStop, activeRunId})', {
    computed,
    ref,
    shallowRef,
    watch,
    state,
    selected: ref('s'),
    busy: ref(false),
    window: { ag: { send } },
    apply: (next: typeof state.value) => (state.value = next)
  })
  run.executionId.value = 'a'
  return { ...run, calls, state }
}

test('standalone Stop waits for terminal progress across acknowledgement and reopening', async () => {
  const s = standalone()
  const pending = s.stopRun('a')
  s.calls[0].resolve(snapshot('a', 'thinking', 'storage'))
  await pending
  s.executionId.value = undefined
  assert.equal(s.inspectionStop.value, undefined)
  s.executionId.value = 'a'
  assert.equal(s.inspectionStop.value, 'pending')
  await s.stopRun('a')
  assert.equal(s.calls.length, 1)
  s.state.value = snapshot('a', 'done')
  assert.equal(s.activeRunId.value, undefined)
  assert.equal(s.inspectionStop.value, undefined)
})

test('standalone Stop isolates new errors, retries and late replies by turn', async () => {
  const s = standalone()
  const first = s.stopRun('a')
  s.calls[0].resolve(snapshot('a', 'thinking', 'service'))
  await first
  assert.equal(s.inspectionStop.value, 'failed')
  const retry = s.stopRun('a')
  s.state.value = snapshot('b')
  assert.equal(s.inspectionStop.value, undefined)
  await s.stopRun('a')
  s.executionId.value = 'b'
  const latest = s.stopRun('b')
  assert.equal(s.calls.length, 3)
  s.calls[1].resolve(snapshot('a', 'stopped'))
  await retry
  assert.equal(s.activeRunId.value, 'b')
  assert.equal(s.inspectionStop.value, 'pending')
  s.calls[2].reject(Error('private detail'))
  await latest
  assert.equal(s.inspectionStop.value, 'failed')
})

test('a late standalone rejection cannot replace terminal progress during save', async () => {
  const s = standalone()
  const pending = s.stopRun('a')
  s.state.value = snapshot('a', 'stopped')
  s.calls[0].reject(Error('late'))
  await pending
  assert.equal(s.activeRunId.value, undefined)
  assert.equal(s.inspectionStop.value, undefined)
  await s.stopRun('a')
  assert.equal(s.calls.length, 1)
})

test('VI-00192 announces pending and failed stops in both languages and keeps actual counts', async t => {
  const previous = language()
  t.after(() => setLanguage(previous))
  const map = source('ui/RunNetwork.vue')
  const render = compile(map.slice(map.indexOf('<footer>'), map.indexOf('</footer>') + 9))
  const components = { Square: () => h('svg') }
  const draw = (stopping: boolean) => {
    const setup = () => ({
      tr,
      turn: { steps: 7 },
      running: true,
      stopping,
      stopDisabled: stopping,
      stopFailed: !stopping,
      runIssue: undefined,
      requestStop: () => {}
    })
    return renderToString(h({ setup, render, components }))
  }
  for (const locale of ['en', 'zh']) {
    setLanguage(locale)
    const pending = await draw(true)
    assert.match(pending, /aria-busy="true"/)
    assert.match(pending, /aria-disabled="true"/)
    assert.ok(pending.includes(locale === 'en' ? 'Stopping' : '停止中'))
    assert.doesNotMatch(pending, /role="alert"/)
    const failed = await draw(false)
    assert.match(failed, /role="alert"/)
    assert.match(failed, /aria-describedby="run-stop-error"/)
    assert.ok(failed.includes(locale === 'en' ? 'Retry stop' : '重试停止'))
    assert.ok(failed.includes(locale === 'en' ? '7 model requests' : '7 次模型请求'))
  }
})
