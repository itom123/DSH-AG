import { execute } from '../../src/main/engine.ts'
import { revoke } from '../../src/main/client.ts'
import { saveNew, verified } from '../../src/main/files.ts'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { connect } from './flow.mjs'
import assert from 'node:assert/strict'
export default async function run(context) {
  const { site, userToken, call, alias, root, temp } = context
  const connection = await connect(context)
  const s = connection.session
  const model = (await connection.models()).find(m => m.id === alias)
  assert.ok(model)
  const desktop = join(root, '..', 'desktop')
  let deltas = 0,
    stepCount = 0
  const result = await execute({
    runtime: {
      scratch: temp,
      worker: join(desktop, 'runtime', 'worker.mjs'),
      node: join(desktop, 'node_modules', 'node-win-x64', 'bin', 'node.exe')
    },
    connection,
    document: 'md',
    model,
    signal: AbortSignal.timeout(135000),
    blocks: [
      {
        type: 'text',
        text: 'Create a Markdown file named review.md using the draft_document tool exactly once. It should have a heading Meeting and three short bullet points: prepare drawings, email the team, reserve a room. Once the draft is ready say Done.'
      }
    ],
    phase: (phase, n) => {
      console.log('step', n, phase)
      stepCount = n
    },
    delta: () => {
      deltas++
    }
  })
  console.log('Streamed parts', deltas, 'files', result.drafts.length)
  assert.ok(result.drafts.length > 0)
  const d = result.drafts[0]
  const path = await saveNew(temp, d)
  assert.equal(await verified(temp, { ...d, saved: true }), path)
  assert.equal(await readFile(path, 'utf8'), d.body)
  let rows = [],
    usage
  for (let i = 0; i < 8; i++) {
    await new Promise(r => setTimeout(r, 1000))
    rows = (await call('/usage?api_key_id=' + s.account.keyId, undefined, userToken)).items
    usage = await connection.usage()
    if (rows.length === stepCount && usage.requests === stepCount) break
  }
  console.log(
    'Post usage',
    usage,
    'Site rows',
    rows.map(r => ({ model: r.model, cost: r.actual_cost }))
  )
  await revoke(site, s.refresh)
  const check = await fetch(site + '/v1/models', { headers: { Authorization: 'Bearer ' + s.access } })
  console.log('revoked', check.status)
  assert.equal(check.status, 401)
  assert.ok(deltas > 0 && stepCount >= 2)
  assert.ok(Math.abs(rows.reduce((sum, r) => sum + r.actual_cost, 0) - usage.cost) < 1e-8)
  assert.equal(usage.requests, stepCount)
  assert.equal(rows.length, stepCount)
}
