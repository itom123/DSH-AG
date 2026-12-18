// F9 follow-up: the other ways to start a charged request while a prompt's
// receipt is unconfirmed. Slash commands (including /ag and /ag-auto, the only
// entry to the command graph) and the session library handoff must not get
// past the admission ledger, and free commands must never wait on it. Every
// Host below is a synthetic fixture; the DSH facts are read from the pinned
// install.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { setTimeout as pause } from 'node:timers/promises'
import { transform } from 'esbuild'
import { bundle, find, hooks as runtime, labels, press, textOf, type Node } from './admission-kit.ts'
import messages from '../src/en.json' with { type: 'json' }

const script = '../scripts/workbench-ui.mjs'
const { admitOnce, commandClient } = await import(script)
const approval = '../scripts/approval-ui.mjs'
const { permissionCommand } = await import(approval)
const native = '../src/native/admission.mjs'
const { admissionLedger, admissionView, commandAdmission, handoffOnce, textDigest } = await import(native)
const vendor = new URL('../node_modules/@deepseek-ai/', import.meta.url)
const installed = (path: string) => readFile(new URL(path, vendor), 'utf8')
const local = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')
const sha = (text: string) => createHash('sha256').update(text).digest('hex')

type Result = { ok: boolean; error?: { code: string } }
type Pressure = { projectedTokens?: number; pressureTokens?: number }
type Ledger = ReturnType<typeof admissionLedger>
type Step = 'slow' | 'drop' | 'gone' | 'fast' | 'refuse' | 'throw'
const DEADLINE = 40
const SLOW = 300
const unconfirmed = { requestId: 'r0', digest: 'd0', mode: 'queue', deduped: true }
type Tracked = { requestId: string; digest: string; deduped: boolean; released: boolean; draft?: unknown }
const records = (ledger: Ledger, id = 'T'): Tracked[] => ledger.snapshot(id).records
const promptKey = (text: string) => textDigest(JSON.stringify(['queue', [{ type: 'text', text }]]))

// The installed Host as admission.test.ts reduces it: an ordinary session
// admits a request ID at most once, a subagent continuation never dedupes.
function host(dedup = true) {
  const ids: string[] = [],
    texts: string[] = []
  const admitted = (id: string) => dedup && ids.includes(id)
  return {
    ids,
    texts,
    async prompt(id: string, text: string, signal: AbortSignal, admit: number) {
      signal.throwIfAborted()
      if (admitted(id)) return
      await pause(admit)
      if (admitted(id)) return
      ids.push(id)
      texts.push(text)
    }
  }
}

// The native client session over a gateway transport. A failed receipt
// retires the echo; an accepted one settles it.
function chat(h: ReturnType<typeof host>, sessionId = 'T', subagent = false) {
  const settlements = new Map<string, { onAccept?: () => void; onRetire?: () => void }>()
  const settle = (id: string, accepted: boolean) => {
    const s = settlements.get(id)
    settlements.delete(id)
    if (accepted) s?.onAccept?.()
    else s?.onRetire?.()
  }
  const plan: Step[] = []
  const face = {
    sessionId,
    requests: [] as string[],
    signals: [] as (AbortSignal | undefined)[],
    echoes: [] as string[],
    retired: [] as string[],
    getSnapshot: () => ({
      openState: 'open',
      removed: false,
      running: false,
      subagent: subagent ? { address: { mode: 'continuable' } } : null
    }),
    projections: { faceOf: () => ({ getSnapshot: (): Pressure | undefined => undefined }) },
    next(...steps: Step[]) {
      plan.push(...steps)
    },
    beginSubmission(input: { onAccept?: () => void; onRetire?: () => void }) {
      const requestId = randomUUID()
      settlements.set(requestId, input)
      face.echoes.push(requestId)
      return {
        requestId,
        abandon: () => {
          if (settlements.has(requestId)) face.retired.push(requestId)
          settle(requestId, false)
        }
      }
    },
    async prompt(content: unknown, _mode: string, signal: AbortSignal, requestId: string): Promise<Result> {
      face.requests.push(requestId)
      face.signals.push(signal)
      const step = plan.shift() ?? 'fast'
      if (step === 'throw') throw new Error('transport closed')
      if (step === 'refuse') {
        settle(requestId, false)
        return { ok: false, error: { code: 'session/agent-busy' } }
      }
      const live = signal ?? new AbortController().signal
      const cancelled = new Promise<Result>(resolve => {
        const stop = () => resolve({ ok: false, error: { code: 'gateway/cancelled' } })
        if (live.aborted) stop()
        else live.addEventListener('abort', stop, { once: true })
      })
      const reached =
        step === 'drop'
          ? new Promise<Result>(() => {})
          : h.prompt(requestId, JSON.stringify(content), live, step === 'slow' ? SLOW : 0).then(
              (): Result =>
                step === 'gone' ? { ok: false, error: { code: 'gateway/carrier-lost' } } : { ok: true },
              (): Result => ({ ok: false, error: { code: 'gateway/cancelled' } })
            )
      const result = await Promise.race([reached, cancelled])
      settle(requestId, result.ok)
      return result
    }
  }
  return face
}

const landed = async (h: ReturnType<typeof host>, count: number) => {
  for (let i = 0; i < 60 && h.ids.length < count; i++) await pause(10)
  assert.equal(h.ids.length, count)
}

// ---- 1. Where commands go in the pinned DSH 0.3.0-rc.1 install

test('installed slash commands reach the Host through commands.execute, outside session.prompt', async () => {
  // The composer hands a claimed command to its claim, never to the sink.
  const facade = await installed('dsh-client-ui-conversation/src/client/input/facade.ts')
  const begin = facade.slice(facade.indexOf('private beginSubmit('), facade.indexOf('private dead('))
  assert.match(begin, /return claim\.submit\(args, this\.deps\.actx, attachments\)/)
  assert.doesNotMatch(begin, /defaultSink|\.prompt\(/)
  // Claims and bare commands both end in the command client's execute.
  const service = await installed('dsh-client-ui-commands/src/client/service.ts')
  assert.match(
    service,
    /submit: \(args, _actx, attachments\) => this\.execute\(session, line \+ args, attachments\)/
  )
  assert.match(service, /private runDetached\([^)]*\): void \{\s*void this\.execute\(session, line\)/)
  const execute = service.slice(
    service.indexOf('private async execute('),
    service.indexOf('private notifyExecuted(')
  )
  assert.match(execute, /await this\.ctx\.remote\.commands\.execute\(session\.sessionId, line, attachments\)/)
  assert.doesNotMatch(execute, /requestId|prompt/)
  // The Host mints a fresh command ID per call: a retry cannot be deduplicated.
  const host = await installed('dsh-commands/src/index.ts')
  const run = host.slice(host.indexOf('async execute('), host.indexOf('private settleThrown('))
  assert.match(run, /const commandId = this\.mintCommandId\(\)/)
  assert.doesNotMatch(run, /requestId|rpcId/)
  // AG's command graph starts only from /ag and /ag-auto.
  const orchestra = await local('../runtime/ag-ui/orchestra.mjs')
  assert.match(orchestra, /name: automatic \? 'ag-auto' : 'ag'/)
  assert.equal(orchestra.split("type: 'ag:execute'").length, 2)
})

// Every Host command the pinned install registers, by name.
async function registered() {
  const names = new Map<string, string>()
  for (const pkg of await readdir(vendor)) {
    if (!pkg.startsWith('dsh-')) continue
    let files: string[]
    try {
      files = await readdir(new URL(pkg + '/src/', vendor), { recursive: true })
    } catch {
      continue
    }
    for (const file of files.map(f => f.replaceAll('\\', '/'))) {
      if (!file.endsWith('.ts') || /(^|\/)client\//.test(file)) continue
      const text = await installed(pkg + '/src/' + file)
      for (const m of text.matchAll(/commands\.register\(\{[\s\S]{0,400}?\bname: '([a-z-]+)'/g))
        names.set(m[1], pkg + '/src/' + file)
    }
  }
  return names
}

test('pinned commands: only handlers that start no model request run behind an unconfirmed prompt', async () => {
  const names = await registered()
  assert.deepEqual([...names.keys()].sort(), [
    'compact',
    'export',
    'feedback',
    'goal',
    'permission',
    'plan',
    'timeline'
  ])
  // No model-visible message at all.
  for (const name of ['permission', 'export', 'feedback'])
    assert.doesNotMatch(
      await installed(names.get(name)!),
      /followup\(|steer\(|createUserMessage|\.prompt\(/,
      name
    )
  // /plan steers a message only when one is given.
  const plan = await installed(names.get('plan')!)
  assert.match(
    plan,
    /if \(message !== '' \|\| attachments\.length > 0\) \{\s*agent\.steer\(createUserMessage\(/
  )
  // /goal pause, clear and show never create, edit or resume; an active goal
  // is driven by followup rounds.
  const goal = await installed(names.get('goal')!)
  const cases = (from: string, to: string) => goal.slice(goal.indexOf(from), goal.indexOf(to))
  for (const [from, to] of [
    ["case 'show':", "case 'invalid-edit':"],
    ["case 'pause':", "case 'resume':"],
    ["case 'clear':", 'default: return assertNever']
  ])
    assert.doesNotMatch(cases(from, to), /create\(|edit\(|resume\(|followup\(/, from)
  const driver = await installed('dsh-goal-round-driver/src/index.ts')
  assert.match(driver, /agent\.followup\(message\)/)
  // /timeline continues a task tree only with --continue.
  const storage = await installed('dsh-timeline/src/storage.ts')
  assert.match(storage, /const notice = request\.continue\s*\? createUserMessage\(/)
  assert.match(await installed(names.get('timeline')!), /continue: options\.includes\('--continue'\)/)
  // /compact asks the model for a summary.
  assert.match(await installed(names.get('compact')!), /ctx\.compaction\.compactNow\(/)

  const ledger = admissionLedger()
  ledger.settle('T', unconfirmed, 'unknown')
  const free = ['/permission', '/export', '/feedback', '/plan', '/goal', '/timeline']
  for (const line of free) assert.equal(commandAdmission('T', line, [], ledger), undefined, line)
  for (const line of ['/compact', '/ag', '/ag-auto'])
    assert.equal(commandAdmission('T', line, [], ledger)?.kind, 'error', line)
})

test('every renderer path that sends a prompt or a command line is accounted for', async () => {
  // Pinned DSH clients: the conversation client prompts (the two staged
  // admitOnce/continueOnce sites and its uncalled public send), the command
  // client executes typed lines (staged commandClient), the plan chip only
  // leaves plan mode, the permission picker only switches presets.
  const counts: Record<string, Record<string, number>> = {}
  for (const pkg of await readdir(vendor)) {
    if (!pkg.startsWith('dsh-client-')) continue
    let text: string
    try {
      text = await installed(pkg + '/lib/client.js')
    } catch {
      continue
    }
    const hits = {
      prompt: text.match(/\.prompt\(/g)?.length ?? 0,
      command: text.match(/\.command\(`\//g)?.length ?? 0,
      execute: text.match(/commands\.execute\(/g)?.length ?? 0,
      send: text.match(/conversation[^;]{0,40}\.send\(/g)?.length ?? 0
    }
    if (Object.values(hits).some(Boolean)) counts[pkg] = hits
  }
  assert.deepEqual(counts, {
    'dsh-client-ui-commands': { prompt: 0, command: 0, execute: 1, send: 0 },
    'dsh-client-ui-conversation': { prompt: 3, command: 0, execute: 0, send: 0 },
    'dsh-client-ui-permission-presets': { prompt: 0, command: 1, execute: 0, send: 0 },
    'dsh-client-ui-plan': { prompt: 0, command: 0, execute: 1, send: 0 }
  })
  assert.match(
    await installed('dsh-client-ui-plan/lib/client.js'),
    /commands\.execute\(sessionId,`\/plan off`,\[\]\)/
  )
  assert.match(
    await installed('dsh-client-ui-permission-presets/lib/client.js'),
    /live\.command\(`\/permission \$\{preset\}`\)/
  )
  // AG's renderer and plugins: the handoff prompts only through handoffOnce,
  // /compact waits for its ledger-aware confirmation, /permission is free.
  const found: string[] = []
  for (const dir of ['../src/', '../runtime/'])
    for (const path of await readdir(new URL(dir, import.meta.url), { recursive: true })) {
      if (!/\.(?:mjs|jsx|ts|vue)$/.test(path)) continue
      const file = path.replaceAll('\\', '/')
      const source = await local(dir + file)
      for (const m of source.matchAll(
        /\.prompt\(|\.command\([^)]{0,40}\)|commands\.execute\(|beginSubmission\(|conversation\??\.send\(/g
      ))
        found.push(file + ' ' + m[0])
    }
  assert.deepEqual(found.sort(), [
    'native/admission.mjs .prompt(',
    'native/admission.mjs beginSubmission(',
    "native/context.jsx .command('/compact')",
    "native/library.jsx .command('/permission always-ask')"
  ])
  assert.match(await local('../src/native/admission.mjs'), /export async function handoffOnce\(/)
  assert.match(
    await local('../src/native/library.jsx'),
    /await handoffOnce\(session, text, realmAdmissions\(\), confirmed, \{\s*input,\s*conversation: ctx\.conversation,\s*active: \(\) =>\s*ref\.current === r/
  )
})

// ---- 2. The command gate

test('a charged or unknown command waits for an explicit release, a free one never does', async t => {
  const stage = globalThis as Record<string, unknown>
  const saved = stage.document
  t.after(() => {
    stage.document = saved
  })
  const ledger = admissionLedger()
  const free = [
    '/permission default',
    '/permission   full-access ',
    '/export',
    '/feedback slow reply',
    '/plan',
    '/plan off',
    '/goal',
    '/goal pause',
    '/goal clear',
    '/timeline',
    '/timeline @plan.timeline.json',
    '/timeline @plan.timeline.json --copy'
  ]
  const charged = [
    '/ag Compare the two options.',
    '/ag-auto Compare the two options.',
    '/compact',
    '/plan Draft the migration',
    '/goal Ship the installer',
    '/goal edit Ship the installer',
    '/goal resume',
    '/timeline @plan.timeline.json --continue',
    '/not-a-pinned-command now'
  ]
  // Nothing unconfirmed: everything runs and no review is opened.
  for (const line of [...free, ...charged]) assert.equal(commandAdmission('T', line, [], ledger), undefined)
  assert.equal(ledger.snapshot('T').review, undefined)
  ledger.settle('T', unconfirmed, 'unknown')
  for (const line of free) assert.equal(commandAdmission('T', line, [], ledger), undefined, line)
  assert.equal(ledger.snapshot('T').review, undefined)
  for (const line of charged)
    assert.deepEqual(
      commandAdmission('T', line, [], ledger),
      {
        kind: 'error',
        text: 'An earlier message may still arrive, so the command did not run. Review it below first.'
      },
      line
    )
  assert.deepEqual(ledger.snapshot('T').review, { mode: 'queue', kind: 'command' })
  // An attachment makes a goal objective or plan message of any line.
  assert.equal(commandAdmission('T', '/plan', [{ type: 'file', receiptId: 'f1' }], ledger)?.kind, 'error')
  // Other sessions and a check of this one change nothing.
  assert.equal(commandAdmission('B', '/ag Compare the two options.', [], ledger), undefined)
  ledger.check('T')
  assert.equal(commandAdmission('T', '/ag Compare the two options.', [], ledger)?.kind, 'error')
  stage.document = { documentElement: { dataset: { agLocale: 'zh' } } }
  assert.equal(
    commandAdmission('T', '/ag Compare the two options.', [], ledger)?.text,
    '上一条消息仍可能送达，命令没有运行。请先在下方确认。'
  )
  // Explicit review: the command runs; commands never reuse or add an ID.
  ledger.release('T')
  assert.equal(commandAdmission('T', '/ag Compare the two options.', [], ledger), undefined)
  assert.equal(ledger.snapshot('T').review, undefined)
  assert.deepEqual(
    records(ledger).map(r => [r.requestId, r.released]),
    [['r0', true]]
  )
  // A later unconfirmed prompt holds charged commands again.
  ledger.settle('T', { ...unconfirmed, requestId: 'r1', digest: 'd1' }, 'unknown')
  assert.equal(commandAdmission('T', '/compact', [], ledger)?.kind, 'error')
})

const replace = (text: string, match: string, updated: string, count = 1) => {
  assert.equal(text.split(match).length - 1, count, match)
  return text.split(match).join(updated)
}

// The staged client's own execute method: only the Host remote is a fixture.
function commandRuntime(source: string) {
  const start = source.indexOf('async execute(session,line,attachments=[]){')
  const end = source.indexOf('notifyExecuted(sessionId,name,result){', start)
  assert.ok(start > -1 && end > start)
  const name = (line: string) => line.trim().split(/\s/u)[0].slice(1)
  return new Function(
    'submittedCommandName',
    'return class{constructor(remote){this.ctx={remote:{commands:remote}};this.executed=[]}' +
      source.slice(start, end) +
      'notifyExecuted(...args){this.executed.push(args)}}'
  )(name)
}

test('the staged DSH command client checks the shared ledger before commands.execute', async t => {
  const original = await installed('dsh-client-ui-commands/lib/client.js')
  assert.equal(sha(original), '9ec3e252edff9dd2555b740c69997752576389297683b40db33739f1e00c4e95')
  const staged: string = commandClient(permissionCommand(original, replace), replace)
  assert.equal(
    staged.split('async execute(session,line,attachments=[]){line=(function goalControl(').length,
    2
  )
  assert.equal(staged.split('const agHeld=(function commandAdmission(').length, 2)
  assert.equal(staged.split('function commandAdmission(').length, 2)
  assert.equal(staged.split('function admissionLedger(').length, 2)
  assert.equal(staged.split('const result=await this.ctx.remote.commands.execute(').length, 2)
  await transform(staged, { loader: 'js', format: 'esm' })

  const stage = globalThis as Record<string, unknown>
  const saved = stage.__agAdmissions
  t.after(() => {
    stage.__agAdmissions = saved
  })
  const calls: unknown[][] = []
  const remote = {
    async execute(...args: unknown[]) {
      calls.push(args)
      return { ok: true, value: { commandId: 'c' + calls.length, result: { kind: 'success' } } }
    }
  }
  const ledger = admissionLedger()
  stage.__agAdmissions = ledger
  ledger.settle('T', unconfirmed, 'unknown')
  const session = { sessionId: 'T' }
  // Stock 0.3.0-rc.1 runs a graph behind the unconfirmed prompt.
  const Stock = commandRuntime(original)
  assert.deepEqual(await new Stock(remote).execute(session, '/ag Compare the two options.'), {
    kind: 'success'
  })
  assert.equal(calls.length, 1)
  // Staged: refused before the Host, with the session's review open.
  const Staged = commandRuntime(staged)
  const client = new Staged(remote)
  const refusing = new Staged({
    execute: async () => ({ ok: true, value: { result: { kind: 'error', text: 'Refused' } } })
  })
  assert.deepEqual(await refusing.execute({ sessionId: 'U' }, '/ag denied'), {
    kind: 'error',
    text: 'Refused'
  })
  assert.equal((await client.execute(session, '/ag Compare the two options.')).kind, 'error')
  assert.equal((await client.execute(session, '/ag-auto Compare the two options.')).kind, 'error')
  assert.equal((await client.execute(session, '/compact')).kind, 'error')
  assert.equal(calls.length, 1)
  assert.deepEqual(client.executed, [])
  assert.deepEqual(ledger.snapshot('T').review, { mode: 'queue', kind: 'command' })
  // Free commands still reach the Host at once.
  assert.deepEqual(await client.execute(session, '/permission always-ask'), { kind: 'success' })
  assert.deepEqual(await client.execute(session, '/plan off'), { kind: 'success' })
  assert.deepEqual(
    calls.slice(1).map(c => c[1]),
    ['/permission always-ask', '/plan off']
  )
  // After the explicit review the graph runs once; nothing was queued for replay.
  ledger.release('T')
  assert.deepEqual(await client.execute(session, '/ag Compare the two options.'), { kind: 'success' })
  assert.deepEqual(calls.at(-1), ['T', '/ag Compare the two options.', []])
  assert.equal(calls.length, 4)
  // Before any prompt was tracked the staged client creates the shared ledger.
  delete stage.__agAdmissions
  assert.deepEqual(await client.execute({ sessionId: 'U' }, '/ag Go'), { kind: 'success' })
  assert.equal(typeof (stage.__agAdmissions as Ledger).plan, 'function')
})

// ---- 3. The session handoff

test('a handoff behind an unconfirmed prompt of the target waits for the explicit choice', async () => {
  const h = host()
  const target = chat(h)
  const ledger = admissionLedger()
  ledger.settle('T', unconfirmed, 'unknown')
  const refused = await handoffOnce(target, 'Review the summary', ledger)
  assert.equal(refused.error.code, 'ag/admission-unconfirmed')
  assert.deepEqual(target.echoes, [])
  assert.deepEqual(target.requests, [])
  // The target's own composer review is not touched.
  assert.equal(ledger.snapshot('T').review, undefined)
  // A check alone does not unlock a different message.
  ledger.check('T')
  assert.equal(
    (await handoffOnce(target, 'Review the summary', ledger)).error.code,
    'ag/admission-unconfirmed'
  )
  // The user confirms a separate message: a fresh ID, the earlier one kept.
  assert.deepEqual(await handoffOnce(target, 'Review the summary', ledger, true), { ok: true })
  assert.equal(target.requests.length, 1)
  assert.notEqual(target.requests[0], 'r0')
  assert.deepEqual(h.ids, target.requests)
  assert.deepEqual(
    records(ledger).map(r => [r.requestId, r.released]),
    [['r0', true]]
  )
})

test('an unconfirmed handoff keeps its request ID: late admission plus retry stays one message', async () => {
  const h = host()
  const target = chat(h)
  const ledger = admissionLedger()
  target.next('slow')
  const first = await handoffOnce(target, 'Review the summary', ledger, false, undefined, DEADLINE)
  assert.equal(first.error.code, 'gateway/cancelled')
  assert.equal(records(ledger).length, 1)
  assert.equal(records(ledger)[0].draft, undefined)
  // The tracked handoff also holds the target composer's other prompts.
  assert.equal(ledger.plan('T', 'other', true, 'queue').refuse, true)
  ledger.dismiss('T')
  await landed(h, 1)
  // The retry reuses the ID: the Host keeps the message it already admitted.
  assert.deepEqual(await handoffOnce(target, 'Review the summary', ledger, false, undefined, DEADLINE), {
    ok: true
  })
  await pause(SLOW)
  assert.equal(h.ids.length, 1)
  assert.deepEqual(target.requests, [h.ids[0], h.ids[0]])
  assert.equal(target.retired.at(-1), target.echoes.at(-1))
  assert.equal(records(ledger).length, 0)
  // A different handoff while one is unconfirmed is refused; never a new ID.
  target.next('gone')
  assert.equal((await handoffOnce(target, 'Second note', ledger)).error.code, 'gateway/carrier-lost')
  assert.equal((await handoffOnce(target, 'Third note', ledger)).error.code, 'ag/admission-unconfirmed')
  assert.equal(target.requests.length, 3)
})

test('a handoff identical to the target composer prompt reuses that prompt ID', async () => {
  const h = host()
  const target = chat(h)
  const ledger = admissionLedger()
  target.next('drop')
  const submission = target.beginSubmission({})
  const sent = await admitOnce(
    target,
    [{ type: 'text', text: 'Write X' }],
    'queue',
    undefined,
    submission,
    {},
    undefined,
    ledger,
    DEADLINE
  )
  assert.equal(sent.error.code, 'gateway/cancelled')
  assert.equal(records(ledger)[0].digest, await promptKey('Write X'))
  assert.deepEqual(await handoffOnce(target, 'Write X', ledger), { ok: true })
  assert.deepEqual(target.requests, [submission.requestId, submission.requestId])
  assert.equal(h.ids.length, 1)
  assert.equal(records(ledger).length, 0)
})

test('subagent targets never reuse an ID; a Host refusal is definite, a transport failure is not', async () => {
  const h = host(false)
  const child = chat(h, 'child', true)
  const ledger = admissionLedger()
  child.next('gone')
  assert.equal((await handoffOnce(child, 'go on', ledger)).error.code, 'gateway/carrier-lost')
  assert.equal(records(ledger, 'child')[0].deduped, false)
  assert.equal((await handoffOnce(child, 'go on', ledger)).error.code, 'ag/admission-unconfirmed')
  assert.equal(child.requests.length, 1)
  assert.deepEqual(await handoffOnce(child, 'go on', ledger, true), { ok: true })
  assert.notEqual(child.requests[1], child.requests[0])
  assert.equal(h.ids.length, 2)

  const target = chat(host())
  const other = admissionLedger()
  target.next('refuse')
  assert.equal((await handoffOnce(target, 'one', other)).error.code, 'session/agent-busy')
  assert.equal(records(other).length, 0)
  target.next('throw')
  await assert.rejects(handoffOnce(target, 'two', other), /transport closed/)
  assert.equal(records(other).length, 1)
  assert.equal(target.retired.at(-1), target.requests.at(-1))
})

test('the handoff receipt is bounded at 15 seconds and the ledger keeps no text', async () => {
  const target = chat(host())
  const ledger = admissionLedger()
  target.next('drop')
  const secret = 'Account 4417 password hunter2'
  assert.equal(
    (await handoffOnce(target, secret, ledger, false, undefined, DEADLINE)).error.code,
    'gateway/cancelled'
  )
  assert.equal(target.signals[0]?.aborted, true)
  assert.doesNotMatch(JSON.stringify(records(ledger)), /hunter2|4417/)
  assert.match(records(ledger)[0].digest, /^[0-9a-f]{64}$/)
  assert.match(String(handoffOnce), /ms = 15000\)/)
  assert.match(String(handoffOnce), /AbortSignal\.timeout\(ms\)/)
  // No composer resend is offered for a message that never sat in it.
  assert.equal(admissionView(ledger.snapshot('T'), 'plain').resend, undefined)
  assert.equal(admissionView(ledger.snapshot('T'), 'plain').held, true)
})

// ---- 4. The panels, on a minimal hook runtime

// The library's transfer panel (Preview) for target T, opened from S. The
// bundle exposes Preview for the test only; the shipped module is unchanged.
async function transferPanel(t: { after: (fn: () => void) => void }, target: ReturnType<typeof chat>) {
  const { sessionLibrary } = await bundle('../src/native/library.jsx', [
    'return { view, Button, Branch }',
    'return { view, Button, Branch, Preview }'
  ])
  const stage = globalThis as Record<string, unknown>
  const saved = stage.__agAdmissions
  const ledger = admissionLedger()
  stage.__agAdmissions = ledger
  const profile = {
    groups: [{ groupId: 1, group: 'Synthetic', linked: true }],
    defaultGroup: 1,
    selected: 1,
    catalogs: { 1: [{ id: 'model-a' }] }
  }
  const composer = {
    state: { getSnapshot: () => ({ phase: 'plain', draft: '', attachmentIds: [], draftRev: 1 }) }
  }
  const binding = { session: target, ctx: {} }
  const list = { byId: { S: { id: 'S' }, T: { id: 'T' } } }
  const replies: unknown[][] = [],
    opened: string[] = []
  let closed = 0
  const ctx = {
    sessions: {
      list: { getSnapshot: () => list, subscribe: () => () => {} },
      retain: () => ({ ready: Promise.resolve(binding), binding, release() {} }),
      binding: () => undefined,
      subagentAddress: () => undefined,
      refreshProjections: async () => {},
      refresh: async () => {}
    },
    uiWorkspace: { openSession: (id: string) => opened.push(id) },
    slots: { inject() {}, register() {} },
    modelDirectories: {
      directoryFor: () => ({
        load: async () => {},
        store: { getSnapshot: () => ({ current: { provider: 'ag-1', model: 'model-a' }, routable: true }) }
      })
    },
    conversation: { input: { for: () => composer } }
  }
  const api = {
    profile: async () => profile,
    unsent: async () => undefined,
    replyTo: async (...args: unknown[]) => void replies.push(args)
  }
  const r = runtime()
  const library = sessionLibrary(
    r.React,
    api,
    (value: unknown) => Promise.resolve(value),
    { Icon: () => null, useProfile: () => profile },
    ctx,
    () => null,
    () => undefined
  )
  const props = {
    item: { id: 'T', branch: false, running: false, title: 'Target' },
    source: 'S',
    onClose: () => closed++,
    back: () => {},
    names: { hint: () => '', label: () => 'Source' }
  }
  t.after(() => {
    r.unmount()
    stage.__agAdmissions = saved
  })
  let tree = r.mount(() => library.Preview(props))
  for (let i = 0; i < 40 && !textOf(tree).includes('model-a'); i++) {
    await pause(5)
    tree = r.render()
  }
  assert.match(textOf(tree), /model-a/)
  const write = (text: string) => {
    ;(find(tree, 'textarea')[0].props.onChange as (e: unknown) => void)({ target: { value: text } })
    tree = r.render()
  }
  const click = async (label: string) => {
    await press(tree, label)
    for (let i = 0; i < 40; i++) {
      tree = r.render()
      if (labels(tree).length && !find(tree, 'button').some(b => b.props.disabled === true)) break
      await pause(5)
    }
    return tree
  }
  return {
    ledger,
    replies,
    opened,
    closed: () => closed,
    write,
    click,
    tree: () => tree
  }
}

test('the handoff preview marks the target’s estimated occupancy and leaves its limit unmarked', async t => {
  const target = chat(host())
  const pressure = { projectedTokens: 22400, pressureTokens: 14567 }
  target.projections.faceOf = () => ({ getSnapshot: () => pressure })
  const panel = await transferPanel(t, target)
  assert.match(textOf(panel.tree()), /~22\.4K \/ 32\.8K tokens/)
  assert.deepEqual(target.requests, [])
})

test('the library handoff panel sends through the target ledger and asks before a separate message', async t => {
  const h = host()
  const target = chat(h)
  const panel = await transferPanel(t, target)
  panel.ledger.settle('T', unconfirmed, 'unknown')
  panel.write('Please review the summary.')
  let tree = await panel.click('确认发送')
  assert.deepEqual(target.requests, [])
  assert.match(
    textOf(tree),
    /目标会话的上一条消息仍可能送达。确认后，这次转交会成为另一条消息，可能多一次回复和计费。/
  )
  assert.deepEqual(labels(tree), ['返回会话列表', '放入目标草稿', '确认发送', '仍然转交'])
  assert.equal(panel.closed(), 0)
  assert.equal(panel.ledger.snapshot('T').review, undefined)
  tree = await panel.click('仍然转交')
  assert.equal(target.requests.length, 1)
  assert.notEqual(target.requests[0], 'r0')
  assert.equal(target.signals[0]?.aborted, false)
  assert.equal(h.ids.length, 1)
  assert.equal(panel.closed(), 1)
  assert.deepEqual(panel.replies, [['T', 'S']])
  assert.deepEqual(
    records(panel.ledger).map(r => [r.requestId, r.released]),
    [['r0', true]]
  )
})

test('the library handoff panel retries an unconfirmed receipt under the same request ID', async t => {
  const h = host()
  const target = chat(h)
  const panel = await transferPanel(t, target)
  panel.write('Please review the summary.')
  // The Host admits it, then the receipt is lost.
  target.next('gone')
  let tree = await panel.click('确认发送')
  assert.match(textOf(tree), /目标未确认收到。请检查原会话后再试。/)
  assert.equal(panel.closed(), 0)
  assert.equal(records(panel.ledger).length, 1)
  tree = await panel.click('确认发送')
  assert.equal(panel.closed(), 1)
  assert.equal(target.requests.length, 2)
  assert.equal(target.requests[1], target.requests[0])
  assert.equal(h.ids.length, 1)
  assert.equal(records(panel.ledger).length, 0)
})

// The recovery dock of one session, as admission.test.ts stages it.
async function dockFor(t: { after: (fn: () => void) => void }, phase: string) {
  const { recoveryControls } = await bundle('../src/native/recovery.jsx')
  const stage = globalThis as Record<string, unknown>
  const saved = ['document', 'CSS', 'requestAnimationFrame', '__agAdmissions'].map(k => [k, stage[k]])
  stage.document = {
    querySelector: () => null,
    addEventListener() {},
    removeEventListener() {},
    hidden: false,
    activeElement: null
  }
  stage.CSS = { escape: (x: string) => x }
  stage.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0)
  const ledger = admissionLedger()
  stage.__agAdmissions = ledger
  const plain = (value: unknown) => ({ getSnapshot: () => value, subscribe: () => () => {} })
  const submitted: string[] = []
  let focused = 0
  const editor = { draft: '/ag Compare', draftRev: 3, attachmentIds: [] as string[], phase }
  const input = {
    state: plain(editor),
    submit: (mode: string) => submitted.push(mode),
    focus: () => focused++
  }
  const blocks = new Map<string, unknown>()
  const idle = {
    running: false,
    pendingSubmissions: [],
    awaitingFirstTurn: false,
    openState: 'open',
    promptError: null,
    removed: false
  }
  const binding = {
    sessionId: 'T',
    session: {
      getSnapshot: () => idle,
      subscribe: () => () => {},
      projections: { faceOf: () => plain(undefined) }
    },
    eventSource: {
      getSnapshot: () => ({ entries: [], change: { kind: 'replace', entries: [] }, revision: 0 }),
      subscribe: () => () => {}
    }
  }
  const connection = { state: plain('connected'), generation: plain({ id: 1 }), reconnect() {} }
  const scope = {
    get: () => connection,
    uiSession: { pendingInteractions: plain(new Map()) },
    sessions: { binding: () => binding },
    conversation: {
      blocks: {
        storeFor: (id: string) => plain(blocks.get(id)),
        set: (id: string, b: unknown) => blocks.set(id, b)
      }
    }
  }
  const r = runtime()
  t.after(() => {
    r.unmount()
    for (const [k, v] of saved) stage[k as string] = v
  })
  const { Recovery } = recoveryControls(
    r.React,
    scope,
    { health() {} },
    () => null,
    () => input,
    () => undefined
  )
  const Monitor = () => {
    const node = Recovery({ agSession: 'T' }) as Node
    return (node.type as (p: unknown) => Node | null)(node.props)
  }
  return { ledger, r, Monitor, submitted, focused: () => focused, editor, input }
}

for (const change of ['arguments', 'attachment', 'command', 'retyped']) {
  test('a refused slash command needs fresh confirmation after changing ' + change, async t => {
    const { ledger, r, Monitor, submitted, editor } = await dockFor(t, 'claimed')
    ledger.settle('T', unconfirmed, 'unknown')
    ledger.check('T')
    r.mount(Monitor)
    assert.equal(commandAdmission('T', editor.draft, [], ledger).kind, 'error')
    const tree = r.render()
    if (change === 'attachment') editor.attachmentIds.push('second')
    else {
      editor.draftRev++
      if (change === 'arguments') editor.draft = '/ag changed'
      if (change === 'command') editor.draft = '/ag-auto Compare'
    }
    press(tree, '确认运行')
    press(tree, '确认运行')
    assert.deepEqual(submitted, [])
    assert.equal(records(ledger)[0].released, false)
    assert.equal(ledger.snapshot('T').review, undefined)
  })
}

for (const kind of ['storage', 'full', 'prompt']) {
  test('a ' + kind + ' confirmation cannot run an edited slash command', async t => {
    const { ledger, r, Monitor, submitted, editor, input } = await dockFor(t, 'plain')
    editor.draft = 'original'
    r.mount(Monitor)
    if (kind === 'storage') ledger.durable = async () => 'failed'
    if (kind === 'full') for (let i = 0; i < 64; i++) ledger.settle('other' + i, unconfirmed, 'unknown')
    if (kind === 'prompt') ledger.settle('T', unconfirmed, 'unknown')
    const target = chat(host())
    const result = await admitOnce(
      target,
      [{ type: 'text', text: editor.draft }],
      'queue',
      undefined,
      target.beginSubmission({}),
      {},
      () => input,
      ledger
    )
    assert.equal(result.ok, false)
    assert.equal(ledger.snapshot('T').review.kind, kind)
    const tree = r.render()
    editor.draftRev++
    editor.draft = '/ag changed'
    editor.phase = 'claimed'
    press(
      tree,
      kind === 'storage' ? '不保存记录，直接发送' : kind === 'full' ? '不追踪，直接发送' : '作为新消息发送'
    )
    assert.deepEqual(submitted, [])
    assert.deepEqual(target.requests, [])
    assert.equal(ledger.snapshot('T').review, undefined)
    if (kind === 'prompt') assert.equal(records(ledger)[0].released, false)
  })
}

test('the recovery dock reviews a refused command and runs it only after explicit confirmation', async t => {
  const { ledger, r, Monitor, submitted } = await dockFor(t, 'claimed')
  ledger.settle('T', unconfirmed, 'unknown')
  ledger.check('T')
  assert.equal(r.mount(Monitor), null)
  // A free command opens nothing.
  assert.equal(commandAdmission('T', '/permission always-ask', [], ledger), undefined)
  assert.equal(r.render(), null)
  assert.equal(commandAdmission('T', '/ag Compare', [], ledger)?.kind, 'error')
  let tree = r.render()
  assert.match(textOf(tree), /这条命令会另外发起模型请求，可能多一次回复和计费。确认后才运行。/)
  assert.deepEqual(labels(tree), ['确认运行', '取消'])
  // Cancel keeps it refused and sends nothing.
  press(tree, '取消')
  assert.equal(r.render(), null)
  assert.deepEqual(submitted, [])
  assert.equal(commandAdmission('T', '/ag Compare', [], ledger)?.kind, 'error')
  tree = r.render()
  press(tree, '确认运行')
  assert.deepEqual(submitted, ['queue'])
  assert.equal(records(ledger)[0].released, true)
  assert.equal(commandAdmission('T', '/ag Compare', [], ledger), undefined)
})

test('a consumed bare command is typed again after the review, never replayed', async t => {
  const { ledger, r, Monitor, submitted, focused } = await dockFor(t, 'plain')
  ledger.settle('T', unconfirmed, 'unknown')
  ledger.check('T')
  r.mount(Monitor)
  assert.equal(commandAdmission('T', '/compact', [], ledger)?.kind, 'error')
  press(r.render(), '确认运行')
  await pause(5)
  assert.deepEqual(submitted, [])
  assert.equal(focused(), 1)
  assert.equal(records(ledger)[0].released, true)
})

// The context dialog's own /compact button (context.jsx Form), for session T.
async function compactDialog(t: { after: (fn: () => void) => void }, pressure?: Pressure) {
  const { contextControls } = await bundle('../src/native/context.jsx', [
    '  return function Context({ agSession: id, models }) {',
    '  contextControls.Form = Form\n  return function Context({ agSession: id, models }) {'
  ])
  const stage = globalThis as Record<string, unknown>
  const saved = stage.__agAdmissions
  const ledger = admissionLedger()
  stage.__agAdmissions = ledger
  const sent: string[] = []
  const session = {
    getSnapshot: () => ({ running: false, removed: false }),
    command: async (line: string) => {
      sent.push(line)
      return { ok: true, value: { matched: true } }
    }
  }
  let closed = 0
  const r = runtime()
  const scope = { sessions: { binding: () => ({ session }) } }
  contextControls(r.React, {}, (x: unknown) => x, { Icon: () => null, useProfile: () => undefined }, scope)
  const Form = (contextControls as unknown as { Form: (p: unknown) => Node }).Form
  const props = {
    model: { id: 'model-a', context: 128000, efforts: [] },
    group: 1,
    models: { store: { getSnapshot: () => ({ current: { provider: 'ag-1', model: 'model-a' } }) } },
    tokens: 2000,
    pressure,
    initial: undefined,
    onClose: () => closed++,
    locked: false,
    id: 'T',
    session
  }
  t.after(() => {
    r.unmount()
    stage.__agAdmissions = saved
  })
  let tree = r.mount(() => Form(props))
  const click = async (label: string) => {
    await press(tree, label)
    tree = r.render()
    return tree
  }
  return { ledger, sent, closed: () => closed, click, tree: () => (tree = r.render()) }
}

test('context detail hides invalid last input even with a valid estimate', async t => {
  const dialog = await compactDialog(t, { projectedTokens: 2000, pressureTokens: -5 })
  const text = textOf(dialog.tree())
  assert.match(text, /~2,000 \/ 128,000/)
  assert.doesNotMatch(text, /上次输入/)
})

test('context detail keeps a measured zero separate from the estimate', async t => {
  const dialog = await compactDialog(t, { projectedTokens: 2000, pressureTokens: 0 })
  assert.match(textOf(dialog.tree()), /上次输入 0 tokens/)
})

test('compaction warns that the last reply’s model and group can differ from the selection', async t => {
  const dialog = await compactDialog(t)
  const tree = await dialog.click('立即压缩')
  const selection = find(tree, 'div').find(n => n.props.className === 'ag-context-model')
  assert.equal(textOf(selection), '当前所选模型 · model-a')
  assert.equal(messages['当前所选模型'], 'Currently selected model')

  const button = find(tree, 'button').find(n => textOf(n) === '确认压缩')
  const scope = find(tree, 'p').find(n => n.props.id === 'ag-compaction-scope')
  assert.ok(button && scope)
  assert.equal(button.props['aria-describedby'], scope.props.id)
  assert.equal(scope.props.role, 'status')
  const zh = textOf(scope)
  const en = messages[zh as keyof typeof messages]
  assert.match(zh, /下一条消息.*可能沿用上次回复的模型和分组/)
  assert.match(en, /may use the model and group from the last reply.*next message/)
  assert.match(zh, /摘要替代较早的上下文.*可能产生模型费用.*未保存的设置不会使用/)
  assert.match(en, /replaces older context with a summary.*may incur charges.*Unsaved changes won’t apply/)
  assert.doesNotMatch(zh + en, /model-a|ag-1/)
  assert.deepEqual(dialog.sent, [])
  await dialog.click('取消')
  assert.deepEqual(dialog.sent, [])
})

test('compacting from the context dialog behind an unconfirmed prompt needs its warned confirmation', async t => {
  const dialog = await compactDialog(t)
  dialog.ledger.settle('T', unconfirmed, 'unknown')
  let tree = await dialog.click('立即压缩')
  assert.match(textOf(tree), /上一条消息仍可能送达。确认后会另外发起压缩请求，可能多一次计费。/)
  assert.deepEqual(dialog.sent, [])
  // Cancel leaves the unconfirmed prompt held.
  tree = await dialog.click('取消')
  assert.equal(records(dialog.ledger)[0].released, false)
  await dialog.click('立即压缩')
  tree = await dialog.click('确认压缩')
  assert.deepEqual(dialog.sent, ['/compact'])
  assert.equal(dialog.closed(), 1)
  assert.equal(records(dialog.ledger)[0].released, true)
})

test('the context dialog warns before compacting when a prompt turns unconfirmed meanwhile', async t => {
  const dialog = await compactDialog(t)
  let tree = await dialog.click('立即压缩')
  assert.doesNotMatch(textOf(tree), /上一条消息仍可能送达/)
  dialog.ledger.settle('T', unconfirmed, 'unknown')
  tree = await dialog.click('确认压缩')
  assert.deepEqual(dialog.sent, [])
  assert.match(textOf(tree), /上一条消息仍可能送达。确认后会另外发起压缩请求，可能多一次计费。/)
  await dialog.click('确认压缩')
  assert.deepEqual(dialog.sent, ['/compact'])
})

test('with nothing unconfirmed the context dialog compacts exactly as before', async t => {
  const dialog = await compactDialog(t)
  const tree = await dialog.click('立即压缩')
  assert.doesNotMatch(textOf(tree), /上一条消息仍可能送达/)
  await dialog.click('确认压缩')
  assert.deepEqual(dialog.sent, ['/compact'])
  assert.deepEqual(records(dialog.ledger), [])
})

test('every new panel string has an English entry', async () => {
  for (const file of [
    '../src/native/library.jsx',
    '../src/native/recovery.jsx',
    '../src/native/context.jsx'
  ]) {
    const source = await local(file)
    for (const match of source.matchAll(/\btr\(\s*(['"])((?:\\.|(?!\1).)*?)\1/gu))
      if (/\p{Script=Han}/u.test(match[2]))
        assert.ok(Object.hasOwn(messages, match[2]), file + ': ' + match[2])
  }
})
