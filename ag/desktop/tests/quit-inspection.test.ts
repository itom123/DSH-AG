import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { scratch } from './fixture.ts'

const runtime = '../runtime/ag-ui/quit-inspection.mjs'
const { answerQuitInspection, hasActiveTasks, quitInspection, resumeRows, resumeRowsFor, resumeSettings } =
  await import(runtime)

type Agent = { id: string; status: string; inbox: { nextTurn: unknown[]; nextStep: unknown[] } }
const agent = (id: string, status = 'idle', queued = 0): Agent => ({
  id,
  status,
  inbox: { nextTurn: Array(queued).fill('message'), nextStep: [] }
})
// The shapes of the pinned 0.3.0-rc.1 registries: agents.list(), jobs.list(owner?),
// schedule.list({ active, limit }).total and terminalController.list(sessionId).
function host(
  options: {
    agents?: Agent[]
    jobs?: Record<string, string[]>
    schedules?: number
    terminals?: Record<string, string[]>
    activity?: Record<string, string[]>
    services?: string[]
  } = {}
) {
  const effects: (() => void)[] = []
  const calls: string[] = []
  const services: Record<string, unknown> = {
    agents: { list: () => options.agents ?? [] },
    jobs: {
      list: (owner?: string) => (options.jobs?.[owner ?? '*'] ?? []).map(status => ({ status }))
    },
    schedule:
      options.schedules === undefined
        ? undefined
        : {
            list: async (request: { active?: boolean; limit?: number }) => {
              calls.push('schedule:' + JSON.stringify(request))
              return { items: [], shown: 0, total: options.schedules, limit: 1, offset: 0 }
            }
          },
    terminalController: options.terminals && {
      list: (sessionId: string) => (options.terminals![sessionId] ?? []).map(state => ({ id: 't', state }))
    }
  }
  const ctx = {
    effect(setup: () => () => void) {
      effects.push(setup())
    },
    get(name: string) {
      if (options.services && !options.services.includes(name)) return undefined
      return services[name]
    },
    async waterfall(event: string, { sessionId }: { sessionId: string }, fallback: () => Promise<unknown[]>) {
      calls.push(event + ':' + sessionId)
      return [...(options.activity?.[sessionId] ?? []).map(kind => ({ kind })), ...(await fallback())]
    }
  }
  return { inspect: quitInspection(ctx), dispose: () => effects.forEach(fn => fn()), calls }
}
const idle = { activeTasks: false, scheduledTasks: false, terminals: false }

test('an idle Host reports nothing to interrupt, so the shell quits without asking', async () => {
  assert.deepEqual(
    await host({ agents: [agent('a'), agent('b')], schedules: 0, terminals: {} }).inspect(),
    idle
  )
})

test('running, queued and approval-waiting Agents and live jobs count as active work, as upstream', async () => {
  assert.equal(hasActiveTasks([agent('a', 'running')], { list: () => [] }), true)
  assert.equal(hasActiveTasks([agent('a', 'idle', 1)], { list: () => [] }), true)
  assert.equal(
    hasActiveTasks([{ ...agent('a'), inbox: { nextTurn: [], nextStep: ['tool'] } }], { list: () => [] }),
    true
  )
  for (const status of ['running', 'stopping'])
    for (const owner of ['*', 'a'])
      assert.equal(
        (await host({ agents: [agent('a')], jobs: { [owner]: [status] }, schedules: 0 }).inspect())
          .activeTasks,
        true
      )
  for (const status of ['completed', 'killed', 'failed'])
    assert.equal(
      (await host({ agents: [agent('a')], jobs: { '*': [status], a: [status] }, schedules: 0 }).inspect())
        .activeTasks,
      false
    )
})

test('every active Host schedule counts, including one whose Session is not loaded', async () => {
  const unloaded = host({ agents: [], schedules: 2 })
  assert.deepEqual(await unloaded.inspect(), { ...idle, scheduledTasks: true })
  assert.deepEqual(unloaded.calls, ['schedule:{"active":true,"limit":1}'])
  // Without the Schedule service, fall back to upstream's loaded-Session activity.
  const fallback = host({ agents: [agent('a'), agent('b')], activity: { b: ['schedule'] } })
  assert.equal((await fallback.inspect()).scheduledTasks, true)
  assert.deepEqual(fallback.calls, ['workspace/session-activity:a', 'workspace/session-activity:b'])
  assert.equal(
    (await host({ agents: [agent('a')], activity: { a: ['jobs'] } }).inspect()).scheduledTasks,
    false
  )
})

test('only terminals whose process still runs count, in any live Session', async () => {
  const live = host({
    agents: [agent('a'), agent('b')],
    schedules: 0,
    terminals: { b: ['exited', 'running'] }
  })
  assert.deepEqual(await live.inspect(), { ...idle, terminals: true })
  const ended = host({ agents: [agent('a')], schedules: 0, terminals: { a: ['exited', 'failed'] } })
  assert.equal((await ended.inspect()).terminals, false)
  // A composition without the terminal controller has no terminals.
  assert.equal((await host({ agents: [agent('a')], schedules: 0 }).inspect()).terminals, false)
})

test('a stopping Host or missing task services fail, and the answer then reports running work', async () => {
  const stopping = host({ schedules: 0 })
  stopping.dispose()
  await assert.rejects(stopping.inspect(), /stopping/)
  await assert.rejects(host({ services: ['agents'] }).inspect(), /unavailable/)
  const sent: Record<string, unknown>[] = []
  const send = async (message: Record<string, unknown>) => {
    sent.push(message)
  }
  await answerQuitInspection({ type: 'quit-inspection', requestId: 4 }, host({ schedules: 1 }).inspect, send)
  await answerQuitInspection({ type: 'quit-inspection', requestId: 5 }, stopping.inspect, send)
  await answerQuitInspection({ type: 'quit-inspection', requestId: 6 }, undefined, send)
  for (const requestId of [0, -1, 1.5, '7', undefined])
    await answerQuitInspection({ type: 'quit-inspection', requestId }, host().inspect, send)
  assert.deepEqual(sent, [
    { type: 'quit-inspection', requestId: 4, activeTasks: false, scheduledTasks: true, terminals: false },
    {
      type: 'quit-inspection',
      requestId: 5,
      activeTasks: true,
      scheduledTasks: false,
      terminals: false,
      error: 'desktop quit: Host is stopping'
    },
    {
      type: 'quit-inspection',
      requestId: 6,
      activeTasks: true,
      scheduledTasks: false,
      terminals: false,
      error: 'desktop quit: Host is unavailable'
    }
  ])
})

test('the Host answers inspections, and a restart can never resume paid Turns without a decision', async () => {
  assert.deepEqual(resumeRows, [
    { id: 'session-auto-resume', config: { policy: 'ask', unsettledPolicy: 'ask' } }
  ])
  const source = await readFile(join(import.meta.dirname, '../runtime/host.mjs'), 'utf8')
  assert.match(source, /\.\.\.permissions\('workspace', language\),\s*\.\.\.resumeRowsFor\(resume\)\s*\]/)
  // The person's limits come from the layers DSH applies below the overlay.
  assert.match(
    source,
    /resumeSettings\(composeEntries, \[\s*\.\.\.profile\.layers\.map\(layer => layer\.patches\),\s*profile\.patches,\s*homePatches\s*\]\)/
  )
  assert.match(source, /loadOptionalPatches\('dsh', join\(home, 'cordis\.patch\.yml'\)\)/)
  assert.match(source, /message\?\.type === 'quit-inspection'\)\s*void answerQuitInspection\(/)
  assert.match(source, /inspectQuit = quitInspection\(ctx\)/)
})

test('the resume row keeps only the person’s valid limits and always asks', () => {
  const ask = { policy: 'ask', unsettledPolicy: 'ask' }
  for (const missing of [undefined, null, [], 'resume', 7])
    assert.deepEqual(resumeRowsFor(missing), resumeRows)
  assert.deepEqual(
    resumeRowsFor({
      policy: 'resume',
      unsettledPolicy: 'resume',
      concurrency: 4,
      selectionLimit: 0,
      settleMs: 5000,
      onResume: 'continue',
      extra: { policy: 'resume' }
    }),
    [{ id: 'session-auto-resume', config: { concurrency: 4, selectionLimit: 0, settleMs: 5000, ...ask } }]
  )
  // Values the pinned schema rejects, or expressions, are not carried.
  for (const value of [0, -1, 1.5, '4', Number.NaN, Infinity, 2 ** 60, { __jsExpr: '4' }, null, true])
    assert.deepEqual(resumeRowsFor({ concurrency: value }), resumeRows, String(value))
  for (const value of [-1, 2.5, '3']) {
    assert.deepEqual(resumeRowsFor({ selectionLimit: value }), resumeRows, String(value))
    assert.deepEqual(resumeRowsFor({ settleMs: value }), resumeRows, String(value))
  }
  // An inherited value is not the person's.
  assert.deepEqual(resumeRowsFor(Object.create({ concurrency: 3 })), resumeRows)
  // The composed config of the bundle row, nested groups included.
  const compose = (layers: any[][]) => layers.flat().flatMap((patch: any) => patch.insert ?? [])
  assert.equal(
    resumeSettings(compose, [[{ insert: [{ id: 'other', config: { concurrency: 9 } }] }]]),
    undefined
  )
  assert.deepEqual(
    resumeSettings(compose, [
      [
        {
          insert: [
            { id: 'g', group: true, config: [{ id: 'session-auto-resume', config: { concurrency: 3 } }] }
          ]
        }
      ]
    ]),
    { concurrency: 3 }
  )
  assert.equal(
    resumeSettings(() => {
      throw Error('unreadable layer')
    }, []),
    undefined
  )
})

// The pinned source is what the row relies on: these keys, these policies.
test('the pinned auto-resume schema has the policies and limits the row assumes', async () => {
  const { default: SessionAutoResume } = (await import('@deepseek-ai/dsh-session-auto-resume')) as any
  const schema = SessionAutoResume.Config
  assert.deepEqual(Object.keys(schema.dict).sort(), [
    'concurrency',
    'policy',
    'selectionLimit',
    'settleMs',
    'unsettledPolicy'
  ])
  assert.deepEqual(schema({}), {
    policy: 'resume',
    unsettledPolicy: 'ask',
    settleMs: 60000,
    concurrency: 2,
    selectionLimit: 10
  })
  for (const policy of ['resume', 'ask', 'off']) assert.equal(schema({ policy }).policy, policy)
  assert.throws(() => schema({ policy: 'auto' }))
  assert.throws(() => schema({ concurrency: 0 }))
  // Every row the overlay can produce validates, and none continues unattended.
  for (const config of [{}, { concurrency: 1, selectionLimit: 0, settleMs: 0 }, { concurrency: 64 }]) {
    const [row] = resumeRowsFor({ ...config, policy: 'resume', unsettledPolicy: 'resume' })
    const parsed = schema(row.config)
    assert.deepEqual([parsed.policy, parsed.unsettledPolicy], ['ask', 'ask'])
    for (const [key, value] of Object.entries(config)) assert.equal(parsed[key], value, key)
  }
})

test('profile and home limits reach the running row through DSH’s own layers; a saved resume policy never does', async (t: TestContext) => {
  const { initProfile, readProfilePatches, composeEntries, loadProfileDirectory, loadOptionalPatches } =
    (await import('@deepseek-ai/dsh-app-boot')) as any
  const { PROFILE_TEMPLATES } = (await import('@deepseek-ai/dsh-official-bundles')) as any
  const { default: SessionAutoResume } = (await import('@deepseek-ai/dsh-session-auto-resume')) as any
  const { permissions } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
  const anchor = createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')
  const home = await scratch(t)
  const dir = join(home, 'profiles', 'desktop')
  initProfile(dir, [...PROFILE_TEMPLATES.web.bundles, '@deepseek-ai/dsh-session-auto-resume'])
  const write = (path: string, rows: unknown[]) => writeFile(path, JSON.stringify(rows))
  // What the Host does at launch, then what DSH and its config editor compose.
  const effective = async () => {
    const profile = loadProfileDirectory('dsh', dir, anchor)
    const homePatches = loadOptionalPatches('dsh', join(home, 'cordis.patch.yml')) ?? []
    const resume = resumeSettings(composeEntries, [
      ...profile.layers.map((layer: any) => layer.patches),
      profile.patches,
      homePatches
    ])
    const overlay = join(home, 'overlay.yml')
    await writeFile(overlay, JSON.stringify([...permissions('workspace', 'en'), ...resumeRowsFor(resume)]))
    const context = { dir, patchPath: join(dir, 'cordis.patch.yml'), installAnchor: anchor, home }
    const [below] = composeEntries([readProfilePatches('dsh', { ...context, overlayPaths: [] })]).filter(
      (entry: any) => entry.id === 'session-auto-resume'
    )
    const [row, ...more] = composeEntries([
      readProfilePatches('dsh', { ...context, overlayPaths: [overlay] })
    ]).filter((entry: any) => entry.id === 'session-auto-resume')
    assert.equal(more.length, 0)
    return { below: below.config, config: row.config, parsed: SessionAutoResume.Config(row.config) }
  }
  const ask = { policy: 'ask', unsettledPolicy: 'ask' }

  // The Settings page saved limits and an unattended policy in the profile.
  const saved = {
    policy: 'resume',
    unsettledPolicy: 'resume',
    concurrency: 4,
    selectionLimit: 3,
    settleMs: 5000
  }
  await write(join(dir, 'cordis.patch.yml'), [{ id: 'session-auto-resume', config: saved }])
  let result = await effective()
  assert.deepEqual(result.below, saved)
  assert.deepEqual(result.config, { concurrency: 4, selectionLimit: 3, settleMs: 5000, ...ask })
  assert.deepEqual(result.parsed, { concurrency: 4, selectionLimit: 3, settleMs: 5000, ...ask })

  // The home layer outranks the profile and replaces its whole config, as DSH does.
  await write(join(home, 'cordis.patch.yml'), [
    { id: 'session-auto-resume', config: { policy: 'resume', selectionLimit: 25, concurrency: '8' } }
  ])
  result = await effective()
  assert.deepEqual(result.config, { selectionLimit: 25, ...ask })
  assert.deepEqual([result.parsed.concurrency, result.parsed.settleMs], [2, 60000])

  // Nothing saved: the defaults, and still no unattended continuation.
  await write(join(home, 'cordis.patch.yml'), [])
  await write(join(dir, 'cordis.patch.yml'), [])
  result = await effective()
  assert.deepEqual(result.config, ask)
  assert.deepEqual([result.parsed.policy, result.parsed.unsettledPolicy], ['ask', 'ask'])
})
