import assert from 'node:assert/strict'
import test from 'node:test'
import { browserFace, original, wire } from './plugin-wire.mjs'

const envelope = options => ['ag-source-v1', options]
const ok = answer => {
  assert.equal(answer.ok, true, answer.error?.message)
  return answer.value
}
test('stock controls retain public fields, arity and strict tool schemas', async () => {
  const url = 'http://127.0.0.1:1/a/'
  const common = { registry: url, requestId: 'r', approvedBuilds: ['build-job'] }
  const args = {
    inspect: ['widget', { registry: url }],
    installBundle: [
      'widget',
      { ...common, enabled: false, saveExact: true, expected: { name: 'widget', version: '2.0.0' } }
    ],
    listVersions: ['widget', { registry: null }],
    updateBundle: ['widget', '2.0.0', { ...common, spec: 'github:org/repo#' + 'a'.repeat(40) }]
  }
  for (const [method, values] of Object.entries(args)) {
    const id = 'pluginManager/' + method
    assert.ok(browserFace.has(id))
    const tool = original.get(id).input({ strict: true })
    const fields = Object.fromEntries(original.get(id).parameters.map((p, i) => [p.wire, values[i]]))
    assert.deepEqual(tool.create().parse(fields), fields)
    assert.equal(tool.create().safeParse({ ...fields, options: envelope(fields.options) }).success, false)
    assert.equal(
      tool.create().safeParse({ ...fields, options: { ...fields.options, agGit: true } }).success,
      false
    )
    const receiver = { [method]: (...v) => ({ options: v[values.length - 1], length: v.length }) }
    const remote = wire(receiver)
    assert.equal((await remote[method](...values.slice(0, -1), envelope(fields.options))).ok, false)
    const sent = { ...fields.options, agApproval: {}, agSourceBound: 'update', agGit: true }
    const result = ok(await remote[method](...values.slice(0, -1), sent))
    assert.deepEqual(result.options, fields.options)
    assert.equal(result.length, values.length + Number(['inspect', 'listVersions'].includes(method)))
    assert.equal(ok(await remote[method](...values.slice(0, -1), undefined)).options, undefined)
    await assert.rejects(remote[method](...values.slice(0, -1)), /expected/)
  }
})
