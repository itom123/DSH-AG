import { output as reviewRoot } from '../../scripts/runtime.mjs'
import { request, usage, revoke } from '../../src/main/client.ts'
import { execute } from '../../src/main/engine.ts'
import { checksum, saveNew, verified } from '../../src/main/files.ts'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import assert from 'node:assert/strict'

const artifact = 'ag-check.md'
const input =
  'Call draft_document exactly once. Set name to ag-check.md and body to the following short Markdown checklist. Do not add a preamble. After the tool returns, reply Done and stop.\n# Workshop\n\n- Prepare materials\n- Review notes\n- Share summary'
const sum = (rows, field) => rows.reduce((n, row) => n + row[field], 0)
const same = (n, m) => Number.isFinite(n) && Number.isFinite(m) && Math.abs(n - m) < 1e-7
const supportedOrigin = site =>
  site === 'https://api.getag.org' || /^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(site)
const shipped = join(reviewRoot, 'Windows/AG Desktop/resources/runtime')

// In this dedicated test process only. The normal app has its own step limit.
// Charge our two-request allowance before dispatch, including failed requests.
export function limitTransport(transport, site, model, report) {
  assert.ok(supportedOrigin(site))
  return async (url, init) => {
    if (url !== site + '/v1/chat/completions') {
      // Access renewal is the only other network operation allowed during the task.
      if (url === site + '/api/v1/desktop/token' && init?.method === 'POST' && init.redirect === 'error')
        return transport(url, init)
      throw Error('Unexpected endpoint')
    }
    assert.equal(init?.method, 'POST')
    assert.equal(init?.redirect, 'error')
    if (report.attempts >= 2) throw Error('Task request limit')
    const payload = JSON.parse(init.body)
    assert.ok(payload.model === model && payload.stream === true && payload.tools?.length === 1)
    assert.equal(payload.tools[0]?.function?.name, 'draft_document')
    assert.ok(!payload.n || payload.n === 1)
    const field = 'max_completion_tokens' in payload ? 'max_completion_tokens' : 'max_tokens'
    payload[field] = Math.min(Number(payload[field]) || 1024, 1024)
    ++report.attempts
    const response = await transport(url, { ...init, body: JSON.stringify(payload) })
    report.statuses.push(response.status)
    return response
  }
}
export async function retire(connection, report) {
  await connection.stop()
  const { access, refresh } = connection.session
  for (const ms of [0, 600, 1400, 3500]) {
    if (ms) await pause(ms)
    try {
      await revoke(connection.origin, refresh)
      report.revocationAccepted = true
      break
    } catch {}
  }
  assert.ok(report.revocationAccepted, 'Revoke not acknowledged')
  const previous = await fetch(connection.origin + '/v1/models', {
    headers: { Authorization: 'Bearer ' + access },
    redirect: 'error',
    signal: AbortSignal.timeout(12000)
  })
  report.retiredDeviceStatus = previous.status
  await previous.body?.cancel()
  assert.equal(report.retiredDeviceStatus, 401)
}

function agrees(rows, summary) {
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    sum(rows, 'requests') === summary.requests &&
    sum(rows, 'total_tokens') === summary.tokens &&
    same(sum(rows, 'actual_cost'), summary.cost)
  )
}
export async function limitedTask(connection, out, report) {
  assert.ok(supportedOrigin(connection.origin))
  const candidates = await connection.models()
  report.eligibleModels = candidates.length
  assert.ok(candidates.length, 'No models available')
  const model =
    candidates.find(
      m =>
        /(?:^|[-_/])(flash|mini|haiku|nano|lite)(?=[-._/]|$)/i.test(m.id) &&
        !/realtime|audio|codex|reasoning|thinking/i.test(m.id)
    ) ?? candidates[0]
  report.model = model.id
  const initial = await connection.usage()
  assert.equal(initial.requests, 0, 'Expected a new device')
  assert.ok(initial.unlimited || initial.remaining == null || initial.remaining > 0, 'No allowance')
  report.quotaKind = initial.kind
  report.requestsBefore = initial.requests
  await mkdir(out, { recursive: true })
  const worker = join(shipped, 'worker.mjs')
  const node = join(shipped, 'node.exe')
  report.shippedWorkerSha256 = checksum(await readFile(worker))
  report.startedAt = new Date().toISOString()
  report.attempts = 0
  report.statuses = []
  let result, issue
  const transport = globalThis.fetch
  try {
    globalThis.fetch = limitTransport(transport, connection.origin, model.id, report)
    result = await execute({
      connection,
      document: 'md',
      model,
      runtime: { scratch: out, node, worker },
      signal: AbortSignal.timeout(155000),
      blocks: [{ type: 'text', text: input }],
      phase: (_phase, n) => {
        report.steps = n
      },
      delta: () => {
        report.streamed = true
      }
    })
  } catch (err) {
    issue = err
  } finally {
    globalThis.fetch = transport
  }
  report.taskCompleted = !!result
  if (result?.drafts.length === 1) {
    const d = result.drafts[0]
    const parts = ['prepare materials', 'review notes', 'share summary']
    if (
      d.name === artifact &&
      parts.every(p => d.body.toLowerCase().includes(p)) &&
      d.body.length <= 320 &&
      !/https?:|[<>\u0000-\u0008]|\]\(/i.test(d.body)
    ) {
      const path = await saveNew(out, d)
      assert.equal(path, await verified(out, { ...d, saved: true }))
      assert.equal(await readFile(path, 'utf8'), d.body)
      report.file = { name: artifact, sha256: checksum(d.body), readBack: true }
    }
  }
  if (report.attempts > 0) {
    for (const wait of [0, 500, 1000, 1500, 2500, 3500, 4500]) {
      if (wait) await pause(wait)
      try {
        const raw = await request(
          connection.origin,
          '/v1/usage',
          connection.signal,
          undefined,
          await connection.access()
        )
        const s = usage(raw)
        report.ledger = {
          requests: s.requests,
          tokens: s.tokens,
          actualCost: s.cost,
          matchedByModel: agrees(raw.model_stats, s),
          matchedByDay: agrees(raw.daily_usage, s),
          modelRecorded:
            Array.isArray(raw.model_stats) && raw.model_stats.some(row => row.model === model.id),
          matchesRequestCount: s.requests === report.attempts
        }
        if (s.kind === 'balance' && initial.remaining != null && s.remaining != null)
          report.ledger.balanceDeltaMatches = same(initial.remaining - s.remaining, s.cost)
        if (report.ledger.matchesRequestCount && report.ledger.matchedByDay && report.ledger.matchedByModel)
          break
      } catch {}
    }
  }
  if (issue) throw issue
  assert.ok(report.file?.readBack && report.taskCompleted)
  assert.ok(report.ledger?.matchesRequestCount && report.ledger.matchedByDay && report.ledger.matchedByModel)
  assert.ok(report.ledger.tokens > 0 && report.ledger.actualCost >= 0)
}

// Default export runs only with the disposable service and a generated account.
export default async function local(ctx) {
  assert.match(ctx.site, /^http:\/\/127\.0\.0\.1:\d{4,5}$/)
  const { connect } = await import('./flow.mjs')
  const out = join(ctx.evidence ?? ctx.temp, 'limited-task')
  await mkdir(out, { recursive: true })
  const report = { environment: 'isolated' }
  const connection = await connect(ctx)
  try {
    await limitedTask(connection, out, report)
    const rows = (
      await ctx.call('/usage?api_key_id=' + connection.session.account.keyId, undefined, ctx.userToken)
    ).items
    report.matchedWebsite =
      rows.length === report.attempts && same(sum(rows, 'actual_cost'), report.ledger.actualCost)
    assert.ok(report.matchedWebsite)
  } finally {
    await retire(connection, report)
    await writeFile(join(out, 'task.json'), JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify(report))
  }
  // Keep the model output in the disposable workspace. Retain only the
  // completed local receipt alongside the other package checks.
  if (!ctx.evidence) {
    const evidence = join(reviewRoot, 'evidence')
    await mkdir(evidence, { recursive: true })
    await writeFile(join(evidence, 'limited-task.json'), JSON.stringify(report, null, 2) + '\n')
  }
}
