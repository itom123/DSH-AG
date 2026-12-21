import test from 'node:test'
import assert from 'node:assert/strict'
import { limitTransport } from './limited-task.mjs'

const site = 'http://127.0.0.1:34127'
const url = site + '/v1/chat/completions'
const data = {
  model: 'test',
  stream: true,
  tools: [{ function: { name: 'draft_document' } }],
  max_tokens: 4096
}
function payload(extra = {}) {
  return { method: 'POST', redirect: 'error', body: JSON.stringify({ ...data, ...extra }) }
}

test('counts network failures, caps output, and refuses request number three before sending', async () => {
  const report = { attempts: 0, statuses: [] }
  const sent = []
  const guarded = limitTransport(
    async (_, opts) => {
      sent.push(JSON.parse(opts.body))
      if (sent.length === 1) throw Error('network failure')
      return { status: 200 }
    },
    site,
    'test',
    report
  )
  await assert.rejects(guarded(url, payload()), /network failure/)
  await guarded(url, payload({ max_tokens: 80 }))
  await assert.rejects(guarded(url, payload()), /limit/)
  assert.deepEqual(
    sent.map(d => d.max_tokens),
    [1024, 80]
  )
  assert.equal(report.attempts, 2)
})

test('only the selected model and endpoint may run, including simultaneous calls', async () => {
  const report = { attempts: 0, statuses: [] }
  let requests = 0
  const guarded = limitTransport(
    async () => {
      requests++
      return { status: 200 }
    },
    site,
    'test',
    report
  )
  await assert.rejects(guarded(url + '?alternate=1', payload()))
  await assert.rejects(guarded(url, payload({ n: 2 })))
  await assert.rejects(guarded(url, payload({ model: 'different' })))
  await assert.rejects(guarded(url, payload({ tools: [] })))
  assert.equal(requests, 0)
  const results = await Promise.allSettled([
    guarded(url, payload()),
    guarded(url, payload()),
    guarded(url, payload())
  ])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 2)
  assert.equal(requests, 2)
})
