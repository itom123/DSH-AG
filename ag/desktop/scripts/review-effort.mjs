// A readable, offline comparison between UI metadata, the shipped adapter,
// and the pinned gateway. Never infer supported models from the test account.
import assert from 'node:assert/strict'
import { contextBudget } from '../src/capabilities.ts'
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
const hash = f => createHash('sha256').update(readFileSync(f)).digest('hex')
const key = ({ id, requested }) => JSON.stringify([id, requested])

export function effortReview(root, version, wire, service) {
  const base = resolve(root, '../AG-Desktop-site-check/group-language/desktop-' + version.replaceAll('.', ''))
  const source = join(base, 'transport/gateway-effort.json')
  assert.equal(realpathSync(source), source)
  const raw = readFileSync(source, 'utf8')
  assert.ok(
    raw.length < 900000 &&
      !/(?:\bBearer\s+|[?&](?:code|state)=|"(?:password|secret|refresh_?token|access_?token|api_?key|client_?secret)"\s*:|[/\\]Users[/\\]|\/private\/tmp\/)/i.test(
        raw
      )
  )
  const report = JSON.parse(raw)
  const server = JSON.parse(readFileSync(join(base, 'source-check.json'), 'utf8'))
  assert.equal(report.source, service.runs[0].site)
  assert.equal(report.serverSHA256, server.serverWindowsDigest)
  assert.equal(report.scriptSHA256, hash(join(import.meta.dirname, '../tests/lab/gateway-effort.mjs')))
  assert.equal(report.seedSHA256, hash(join(root, '../../.tmp-ag-lab/co06/seed-efforts.exe')))
  assert.equal(report.version, version)
  assert.equal(report.adapterSHA256, wire.adapterSHA256)
  assert.equal(report.mode, 'isolated')
  assert.equal(report.remoteRequests, 0)
  assert.equal(report.runs.length, 6)
  const runs = new Map()
  let forwarded = 0,
    denied = 0,
    adjusted = 0
  for (const r of report.runs) {
    const tag = r.effortCase + '/' + r.platform
    const requests = new Map()
    assert.ok(!runs.has(tag) && r.revoked && r.ledger.matched && r.ledger.tokens > 0)
    let total = 0
    for (const row of r.checks) {
      assert.ok(!requests.has(key(row)))
      requests.set(key(row), row)
      const claude = row.id.startsWith('claude-')
      assert.equal(row.expected, row.upstream)
      assert.equal(row.status, row.denied ? 403 : 200)
      if (row.denied) {
        assert.equal(row.target, null)
        assert.equal(row.upstream, null)
        assert.equal(row.output, null)
        denied++
      } else {
        assert.equal(row.target, claude ? 'anthropic' : 'openai')
        assert.equal(row.output, Math.max(8192, (row.budget ?? 0) + 1000))
        total++
        forwarded++
        if (row.requested && row.requested !== row.upstream) adjusted++
      }
    }
    assert.equal(total, r.ledger.requests)
    runs.set(tag, requests)
  }
  const take = (tag, id, requested) => {
    const bucket = runs.get(tag)
    const ref = key({ id, requested })
    const row = bucket.get(ref)
    assert.ok(row && bucket.delete(ref), tag + ' ' + ref)
    return row
  }
  const models = []
  for (const m of [
    ...wire.proof.filter(m => m.source === 'index'),
    { id: 'jev-alias', levels: [], ...contextBudget(), source: 'unknown' }
  ]) {
    const single = m.id.startsWith('claude-') ? 'anthropic' : 'openai'
    const levels = [null, ...m.levels].map(e => {
      const row = take('normal/' + single, m.id, e)
      assert.deepEqual(row, take('normal/composite', m.id, e))
      assert.ok(!row.denied)
      if (e) assert.equal(e, row.upstream)
      return {
        request: e,
        upstream: row.upstream,
        output: row.output,
        budget: row.budget,
        thinking: row.thinking
      }
    })
    const policy = ['gpt-6.3-astra', 'claude-haiku-5-5'].includes(m.id)
      ? ['low', 'medium', 'high', 'max'].map(e => {
          const capped = take('policy/' + single, m.id, e),
            blocked = take('policy/composite', m.id, e)
          const over = ['high', 'max'].includes(e)
          assert.ok(!capped.denied && blocked.denied === over)
          assert.equal(capped.upstream, over ? 'medium' : e)
          assert.equal(blocked.upstream, over ? null : e)
          return [e, capped.upstream, blocked.upstream]
        })
      : undefined
    models.push({
      id: m.id,
      source: m.source,
      window: m.window,
      compact: m.compact,
      output: m.output,
      levels,
      policy
    })
  }
  assert.ok([...runs.values()].every(m => !m.size))
  assert.deepEqual([forwarded, denied, adjusted], [802, 4, 4])
  return {
    raw,
    data: {
      version,
      models,
      forwarded,
      denied,
      adjusted,
      indexed: wire.indexed,
      adapter: wire.received,
      site: report.source.slice(0, 8)
    }
  }
}
