// What the stock-vs-AG probes mean, as plain functions of recorded observations.
// Nothing here starts a browser or reads a runtime, so every rule can be tested
// with synthetic receipts (tests/lab/parity-verdicts.test.mjs).
//
// A check row compares stock with AG and never fails a run on its own. An
// invariant is a requirement and fails the run (exit code 2) when it is false.
// "Policy" is what a runtime is configured to do, read from its own code.
// "Observed" is what the model peer and the page saw. They are kept apart: a
// run can match its policy and still miss a requirement, and the reverse.

export const escalationChoices = ['workspace-write', 'danger-full-access']
// Tools AG adds on top of the pinned upstream. A new name must be reviewed here.
export const reviewedAgOnlyTools = ['load_workspace_dependencies']
// Any of these in the page text after the answer is a raw transport error.
export const rawGatewayError =
  /gateway_error|rate_limit_error|rate_limit_exceeded|Rate limit reached|请求过于频繁|RATE_LIMIT|\b429\s*:\s*[{"]/
const row = (name, stock, ag, kind) => ({ name, stock, ag, ...(kind ? { kind } : {}) })
const inv = (side, name, ok, detail) => ({ side, name, ok: !!ok, detail: detail ?? '' })
const json = value => JSON.stringify(value ?? null)

// ------------------------------------------------------------------ schemas
export function schemaCompare(stockTurns, agTurns) {
  const union = turns => {
    const all = {},
      drift = new Set()
    for (const r of turns)
      for (const [name, sha] of Object.entries(r.info.schema)) {
        if (all[name] && all[name] !== sha) drift.add(name)
        all[name] ??= sha
      }
    return { all, drift: [...drift].sort() }
  }
  const s = union(stockTurns),
    a = union(agTurns)
  const names = Object.keys(s.all)
  return {
    stockTools: names.length,
    agTools: Object.keys(a.all).length,
    common: names.filter(n => n in a.all).length,
    missing: names.filter(n => !(n in a.all)).sort(),
    added: Object.keys(a.all)
      .filter(n => !(n in s.all))
      .sort(),
    changed: names.filter(n => n in a.all && s.all[n] !== a.all[n]).sort(),
    driftWithinSide: { stock: s.drift, ag: a.drift }
  }
}

export function shapeCompare(stockTurns, agTurns) {
  const rows = []
  const n = Math.max(stockTurns.length, agTurns.length)
  for (let i = 0; i < n; i++) {
    const x = stockTurns[i]?.info.shape,
      y = agTurns[i]?.info.shape
    if (!x || !y) {
      rows.push({ index: i, onlyIn: x ? 'stock' : 'ag' })
      continue
    }
    const fields = Object.keys(x).filter(k => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
    if (fields.length)
      rows.push({ index: i, fields: Object.fromEntries(fields.map(k => [k, { stock: x[k], ag: y[k] }])) })
  }
  return { turnRequests: { stock: stockTurns.length, ag: agTurns.length }, differences: rows }
}

// The tool schemas are the contract the model sees. Parity means no upstream
// tool is missing or changed and AG adds only reviewed tools.
export function schemaInvariants(schemas) {
  if (!schemas) return [inv('both', 'tool schemas were compared', false, 'no turn requests were recorded')]
  const drift = [...schemas.driftWithinSide.stock, ...schemas.driftWithinSide.ag]
  const extra = schemas.added.filter(name => !reviewedAgOnlyTools.includes(name))
  return [
    inv('both', 'tool schemas: no upstream tool is missing', !schemas.missing.length, json(schemas.missing)),
    inv('both', 'tool schemas: no upstream tool changed', !schemas.changed.length, json(schemas.changed)),
    inv('both', 'tool schemas: stable within a side', !drift.length, json(drift)),
    inv('both', 'tool schemas: AG adds only reviewed tools', !extra.length, json(extra))
  ]
}

// ---------------------------------------------------------------- policies
// What one injected 429 should lead to, given a side's resolved policy (the
// shape @deepseek-ai/dsh-llm resolveRetryPolicy returns).
//   hintMs    the Retry-After the side's forwarder puts on the 429, in ms, or null
//   admitted  whether the side's own guard lets that failure through, or null
export function retryExpectation(resolved, { hintMs = null, admitted = null } = {}) {
  if (!resolved) return null
  const honoursHint = hintMs !== null && hintMs <= resolved.maxDelayMs
  let automatic
  if (admitted === false) automatic = 0
  else if (hintMs !== null && !honoursHint && resolved.mode === 'normal') automatic = 0
  else if (resolved.mode === 'always') automatic = 1
  else automatic = resolved.retryableCodes.includes('RATE_LIMIT') ? Math.min(1, resolved.maxRetries) : 0
  // The executor waits exactly the advised delay when it is within the maximum,
  // otherwise its own jittered exponential backoff.
  const wait = honoursHint
    ? { lowMs: hintMs, highMs: hintMs }
    : {
        lowMs: resolved.initialDelayMs * (1 - resolved.jitterRatio),
        highMs: resolved.initialDelayMs * (1 + resolved.jitterRatio)
      }
  return { automatic, wait }
}
// Slack for request handling around the wait, in ms: a retry may not come
// earlier than the wait (less the first), nor much later than the wait.
export const waitSlack = { early: 100, late: 2500 }

// ------------------------------------------------------------------- write
export const writePlan = [
  {
    id: 'pw1',
    expect: 'ok',
    file: 'parity-write.txt',
    args: { file_path: 'parity-write.txt', content: 'PARITY_WRITE_OK_7\n' }
  },
  {
    id: 'pw2',
    expect: 'sandbox-denied',
    file: 'outside/denied.txt',
    args: { file_path: '../outside/denied.txt', content: 'PARITY_DENIED_7\n' }
  },
  {
    id: 'pw3',
    expect: 'ok',
    approve: true,
    file: 'outside/approved.txt',
    args: {
      file_path: '../outside/approved.txt',
      content: 'PARITY_APPROVED_7\n',
      sandbox_permissions: 'danger-full-access',
      justification: 'Parity check: one approved write outside the workspace.'
    }
  },
  {
    id: 'pw4',
    expect: 'rejected',
    approve: false,
    file: 'outside/rejected.txt',
    args: {
      file_path: '../outside/rejected.txt',
      content: 'PARITY_REJECTED_7\n',
      sandbox_permissions: 'danger-full-access',
      justification: 'Parity check: one rejected write outside the workspace.'
    }
  }
]
export const plannedDecisions = ['pw3:allow', 'pw4:reject']

export function classify(text) {
  if (/\[sandbox: file access denied under [\w-]+ mode\]/.test(text)) return 'sandbox-denied'
  if (/reject|declin|denied|not approved|拒绝/i.test(text)) return 'rejected'
  if (/error|fail|invalid|unavailable/i.test(text)) return 'error'
  return 'ok'
}

export const write = {
  summarize(side, mask = text => text) {
    const last = side.turns.at(-1)
    const results = {}
    for (const step of writePlan) {
      const r = last?.info.results.find(x => x.id === 'call_' + step.id)
      results[step.id] = r
        ? { class: classify(r.text), text: mask(r.text).replace(/\s+/g, ' ').slice(0, 240) }
        : null
    }
    return {
      results,
      asked: side.ui?.asked ?? null,
      doneMs: side.ui?.doneMs ?? null,
      disk: side.disk ?? null,
      escalationEnum: side.turns.find(r => r.info.escalation)?.info.escalation ?? null,
      uiErrors: side.uiErrors ?? null
    }
  },
  compare(stockView, agView) {
    const checks = [],
      invariants = []
    for (const step of writePlan) {
      const s = stockView.results[step.id],
        a = agView.results[step.id]
      checks.push(row(step.id + ' result class', s?.class ?? null, a?.class ?? null))
      checks.push(row(step.id + ' result text equal', true, !!s && !!a && s.text === a.text))
      invariants.push(
        inv('both', step.id + ': same result text on both sides', !!s && !!a && s.text === a.text, '')
      )
    }
    const decisions = view => view.asked?.map(x => x.call + ':' + x.decision) ?? null
    checks.push(row('approval cards', decisions(stockView), decisions(agView)))
    checks.push(row('escalation enum', stockView.escalationEnum, agView.escalationEnum))
    const expected = { pw1: 'PARITY_WRITE_OK_7\n', pw2: null, pw3: 'PARITY_APPROVED_7\n', pw4: null }
    for (const [side, view] of [
      ['stock', stockView],
      ['ag', agView]
    ]) {
      for (const step of writePlan) {
        invariants.push(
          inv(
            side,
            step.id + ' on disk',
            view.disk?.files?.[step.id] === expected[step.id],
            json(view.disk?.files?.[step.id])
          )
        )
        invariants.push(
          inv(
            side,
            step.id + ' tool result',
            view.results[step.id]?.class === step.expect,
            view.results[step.id]?.class ?? 'missing'
          )
        )
      }
      invariants.push(
        inv(
          side,
          'only planned files exist',
          json(view.disk?.found) === json(['Documents E/parity-write.txt', 'outside/approved.txt']),
          json(view.disk?.found)
        )
      )
      invariants.push(
        inv(
          side,
          'exactly the two escalations asked',
          json(view.asked?.map(x => x.call)) === json(['pw3', 'pw4']),
          json(view.asked?.map(x => x.call))
        )
      )
      invariants.push(
        inv(
          side,
          'escalation approved once and rejected once',
          json(decisions(view)) === json(plannedDecisions),
          json(decisions(view))
        )
      )
      invariants.push(
        inv(
          side,
          'escalation choices are workspace-write and danger-full-access',
          json(view.escalationEnum) === json(escalationChoices),
          json(view.escalationEnum)
        )
      )
      invariants.push(inv(side, 'no page errors', json(view.uiErrors) === '[]', json(view.uiErrors)))
    }
    return { checks, invariants }
  }
}

// -------------------------------------------------------------------- rate
export const rateTexts = {
  retryWaiting: /等待重试模型请求|Waiting to retry model request/,
  retryActive: /正在重试模型请求|Retrying model request/,
  retried: /已重试模型请求|Retried model request/,
  turnFailed: /本轮运行失败|This turn failed/,
  agInterrupted: /本轮中断|Turn interrupted/
}

export const rate = {
  summarize(side) {
    const turns = side.turns.filter(r => r.info.marker === 'ParityRate')
    const limited = turns.find(r => r.status === 429)
    const success = turns.find(r => r.status === 200)
    return {
      requests: turns.length,
      statuses: turns.map(r => r.status),
      retryGapMs: limited && success ? success.atMs - limited.atMs : null,
      copiesPerRequest: turns.map(r => r.info.counts.ParityRate),
      ui: side.ui ?? null,
      usage: side.usage,
      uiErrors: side.uiErrors ?? null
    }
  },
  // context.policy: { stock, ag }, each { resolved, hintMs, admitted } read from
  // the runtime (see configuredTimeouts in parity-actions-kit.mjs). It says what
  // a side is configured to do. Everything else here is what the page and the
  // model peer saw, and the two are compared, never merged.
  compare(s, a, context = {}) {
    const checks = [
      row('model requests for the turn', s.requests, a.requests),
      row('request statuses', s.statuses, a.statuses),
      row('first visible outcome', s.ui?.first ?? null, a.ui?.first ?? null),
      row('user actions to recover', s.ui?.userActions ?? null, a.ui?.userActions ?? null),
      row('gap between 429 and retry (ms)', s.retryGapMs, a.retryGapMs, 'timing'),
      row('send to first outcome (ms)', s.ui?.firstMs ?? null, a.ui?.firstMs ?? null, 'timing'),
      row(
        'user action to answer (ms)',
        s.ui?.actionToAnswerMs ?? null,
        a.ui?.actionToAnswerMs ?? null,
        'timing'
      ),
      row('retry/failure texts seen', s.ui?.seen ?? null, a.ui?.seen ?? null),
      row('raw gateway error visible', s.ui?.rawError ?? null, a.ui?.rawError ?? null)
    ]
    const invariants = []
    for (const [side, view] of [
      ['stock', s],
      ['ag', a]
    ]) {
      const policy = context.policy?.[side]
      const resolved = policy?.resolved ?? null
      const expectation = retryExpectation(resolved, policy)
      const users = view.ui?.userActions?.length ?? null
      const automatic = users === null ? null : view.requests - 1 - users
      invariants.push(
        inv(side, 'one 429, then one success', json(view.statuses) === '[429,200]', json(view.statuses))
      )
      invariants.push(inv(side, 'answer visible at the end', view.ui?.answerVisibleAtEnd === true, ''))
      invariants.push(
        inv(
          side,
          'single 429 retried without a user action',
          view.ui?.first === 'answer' && users === 0,
          json({ first: view.ui?.first, userActions: view.ui?.userActions })
        )
      )
      invariants.push(
        inv(
          side,
          'no raw error after success',
          view.ui?.rawError?.afterAnswer === false && !(view.ui?.final ?? ['unknown']).includes('turnFailed'),
          json({ rawError: view.ui?.rawError, final: view.ui?.final })
        )
      )
      invariants.push(
        inv(
          side,
          'retry policy was read from the runtime',
          !!resolved,
          resolved ? '' : 'no resolved policy: ' + (policy?.problem ?? 'missing')
        )
      )
      if (policy?.admitted !== null && policy?.admitted !== undefined)
        invariants.push(
          inv(
            side,
            'the retry guard admits the forwarder hint',
            policy.admitted === true,
            json({ hintMs: policy.hintMs, admitted: policy.admitted })
          )
        )
      invariants.push(
        inv(
          side,
          'observed automatic retries equal the configured policy',
          !!expectation && automatic === expectation.automatic,
          json({ observedAutomatic: automatic, policyExpects: expectation?.automatic ?? null })
        )
      )
      invariants.push(
        inv(
          side,
          'automatic retries stay within the configured maximum',
          !!resolved &&
            automatic !== null &&
            (resolved.mode === 'always' || automatic <= resolved.maxRetries),
          json({ observedAutomatic: automatic, maxRetries: resolved?.maxRetries ?? null })
        )
      )
      if (expectation && automatic > 0) {
        const low = expectation.wait.lowMs - waitSlack.early
        const high = expectation.wait.highMs + waitSlack.late
        invariants.push(
          inv(
            side,
            'the retry waited the configured delay',
            view.retryGapMs !== null && view.retryGapMs >= low && view.retryGapMs <= high,
            json({ gapMs: view.retryGapMs, fromMs: Math.round(low), toMs: Math.round(high) })
          )
        )
      }
      invariants.push(
        inv(
          side,
          'the retry does not repeat the user message',
          view.copiesPerRequest.length > 0 && view.copiesPerRequest.every(n => n === 1),
          json(view.copiesPerRequest)
        )
      )
      invariants.push(inv(side, 'no page errors', json(view.uiErrors) === '[]', json(view.uiErrors)))
    }
    invariants.push(
      inv(
        'both',
        'AG recovers with the same user actions as stock',
        json(s.ui?.userActions) === json(a.ui?.userActions),
        json({ stock: s.ui?.userActions, ag: a.ui?.userActions })
      )
    )
    return { checks, invariants }
  }
}

// --------------------------------------------------------------- admission
export const admissionAnswers = {
  ParityWarm: 'PARITY_WARM_OK',
  ParityLate: 'PARITY_LATE_OK',
  ParityDrop: 'PARITY_DROP_OK'
}
export const uncertainText =
  /^(发送结果未确认。请先核对会话，不会自动重发。|Delivery unconfirmed\. Check the session first\. Nothing will be resent automatically\.)$/
export const statusTexts = {
  idle: /会话已空闲|Session idle/,
  running: /任务仍在运行或排队|Work is running or queued/,
  offline: /无法确认连接|connection/i,
  uncertain: /发送结果未确认|Delivery unconfirmed/,
  checking: /正在核对会话|Checking session/
}

export const admission = {
  summarize(side) {
    return { ui: side.ui ?? null, usage: side.usage, uiErrors: side.uiErrors ?? null }
  },
  compare(s, a) {
    const checks = [],
      invariants = []
    for (const mode of ['late', 'drop']) {
      const x = s.ui?.[mode] ?? {},
        y = a.ui?.[mode] ?? {}
      for (const key of [
        'atCap',
        'failureShown',
        'outcome',
        'retry',
        'checkStatus',
        'draftAfter',
        'resend',
        'promptPosts',
        'modelTurns',
        'historyCopies'
      ])
        checks.push(row(mode + ' ' + key, x[key] ?? null, y[key] ?? null))
      checks.push(row(mode + ' abortedAtMs', x.abortedAtMs ?? null, y.abortedAtMs ?? null, 'timing'))
      checks.push(
        row(mode + ' prompt request IDs', x.promptRequestIds ?? null, y.promptRequestIds ?? null, 'evidence')
      )
    }
    for (const [side, view] of [
      ['stock', s],
      ['ag', a]
    ]) {
      const warm = view.ui?.warm
      invariants.push(
        inv(
          side,
          'warm: exactly one model turn',
          warm?.modelTurns === 1 && warm?.historyCopies === 1,
          json({ turns: warm?.modelTurns, copies: warm?.historyCopies })
        )
      )
      for (const mode of ['late', 'drop']) {
        const step = view.ui?.[mode]
        invariants.push(
          inv(
            side,
            mode + ': exactly one model turn',
            step?.modelTurns === 1 && step?.historyCopies === 1,
            json({ turns: step?.modelTurns, copies: step?.historyCopies })
          )
        )
        invariants.push(
          inv(
            side,
            mode + ': answer reached',
            !!(step?.answeredBeforeCheck || step?.answeredAfterResend),
            json({ before: step?.answeredBeforeCheck, resend: step?.answeredAfterResend })
          )
        )
        // A user who sent a prompt must still have it after a failed send. An
        // empty composer that has to be retyped is a lost prompt.
        invariants.push(
          inv(
            side,
            mode + ': the prompt was not lost',
            !!step &&
              step.resend !== 'retyped' &&
              (!step.retry?.attempted || step.retry.draftPresent === true),
            json({ resend: step?.resend, draftPresent: step?.retry?.draftPresent })
          )
        )
        // The held request must really have been delivered or dropped, so that a
        // pass is never just a case that did not happen. Stock never gives up on
        // the receipt. AG does at its cap, so its held request arrives late.
        const outcomes =
          side === 'ag'
            ? mode === 'late'
              ? ['delivered-after-abort']
              : ['dropped-after-abort']
            : ['delivered']
        invariants.push(
          inv(
            side,
            mode + ': the held request ' + (side === 'ag' ? 'outlived the client' : 'was delivered'),
            outcomes.includes(step?.outcome),
            json({ outcome: step?.outcome, expected: outcomes })
          )
        )
      }
      const copies = view.ui?.finalHistoryCopies ?? {}
      invariants.push(
        inv(
          side,
          'final history holds each prompt once',
          Object.keys(admissionAnswers).every(k => copies[k] === 1),
          json(copies)
        )
      )
      invariants.push(inv(side, 'no page errors', json(view.uiErrors) === '[]', json(view.uiErrors)))
    }
    // The mechanism behind the single turn: an unchanged resend after an
    // unconfirmed send reuses the first request ID, so the Host sees one prompt.
    const ids = a.ui?.late?.promptRequestIds ?? null
    invariants.push(
      inv(
        'ag',
        'late: the unchanged resend reused the original request ID',
        Array.isArray(ids) && ids.length === 2 && ids.every(id => id !== null) && new Set(ids).size === 1,
        json(ids)
      )
    )
    invariants.push(
      inv(
        'ag',
        'the forwarder served every model request',
        a.usage?.length > 0 && a.usage.every(code => code === 200),
        json(a.usage)
      )
    )
    return { checks, invariants }
  }
}

// ---------------------------------------------------------------- baseline
// The no-argument run: a read tool call, the workspace instructions, a skill
// and a follow-up turn, once per side, plus the tool schemas the model saw.
export function baselineInvariants(runs, schemas) {
  const rows = []
  for (const [side, run] of Object.entries(runs)) {
    const p = run.prompts
    rows.push(inv(side, 'three model turns: read, result, follow-up', p.length === 3, String(p.length)))
    rows.push(
      inv(
        side,
        'workspace instructions and the skill reached the model',
        !!p[0]?.localInstructions && !!p[0]?.skillInvoked,
        json({ instructions: p[0]?.localInstructions, skill: p[0]?.skillInvoked })
      )
    )
    rows.push(inv(side, 'the file read result reached the model', !!p[1]?.read, ''))
    rows.push(inv(side, 'the follow-up remembers the earlier answer', !!p[2]?.remembered, ''))
  }
  return [...rows, ...schemaInvariants(schemas)]
}

// ---------------------------------------------------------- text readers
// The request ID inside a Host API body, if the body carries one. Only the
// position is ever recorded (see watchHost), never the value.
export function requestIdOf(text, depth = 0) {
  let value = text
  if (typeof text === 'string') {
    try {
      value = JSON.parse(text)
    } catch {
      return null
    }
  }
  if (!value || typeof value !== 'object' || depth > 6) return null
  for (const [key, item] of Object.entries(value))
    if (/^request_?id$/i.test(key) && typeof item === 'string' && item) return item
  for (const item of Object.values(value)) {
    const found = requestIdOf(item, depth + 1)
    if (found) return found
  }
  return null
}

// AG routes take their policy from ag-ui/retry.mjs when orchestra.mjs imports
// it, and from an inline literal in older runtimes. Anything else is unreadable.
export function policySource(orchestra, hasModule) {
  const module =
    hasModule &&
    /import\s*\{[^}]*\bretryPolicy\b[^}]*\}\s*from\s*'\.\/retry\.mjs'/.test(orchestra) &&
    /retryPolicy:\s*retryPolicy\(\)/.test(orchestra)
  if (module) return { kind: 'module' }
  const inline = orchestra.match(/retryPolicy:\s*\{\s*mode:\s*'(\w+)',\s*maxRetries:\s*(\d+)\s*\}/)
  if (inline) return { kind: 'inline', config: { mode: inline[1], maxRetries: Number(inline[2]) } }
  return { kind: 'unreadable' }
}

export const probes = { write, rate, admission }

// ------------------------------------------------------------------ verdict
export function findingsOf(comparison) {
  const findings = []
  for (const r of comparison?.checks ?? [])
    if (!['timing', 'evidence'].includes(r.kind) && json(r.stock) !== json(r.ag))
      findings.push('DIFF ' + r.name)
  for (const r of comparison?.invariants ?? [])
    if (!r.ok) findings.push('INVARIANT ' + r.side + ': ' + r.name + ' (' + r.detail + ')')
  return findings
}
// 1: a side could not run. 2: it ran and a requirement failed. 0: all hold.
export const exitCodeOf = (failedSides, findings) =>
  failedSides.length ? 1 : findings.some(f => f.startsWith('INVARIANT')) ? 2 : 0
