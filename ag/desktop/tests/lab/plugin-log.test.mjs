// Detached output adapters. Markers are inert and never used as endpoints.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture, primary as registry, backup, name, git } from './plugin-manager.mjs'
import { ui, wire } from './plugin-wire.mjs'

const marker = 'MARKER_a4Bc6xyz1nQ9Lm7s02'
const unsafe = registry + '?' + marker
const safe = value => assert.doesNotMatch(JSON.stringify(value), /MARKER/)
const sinks = fixture()
const chunks = [
  ['fetch ' + registry, 'stdout'],
  ['?' + marker + '\n', 'stderr']
]
const requestId = 'request'

async function add(options, spec = name, variant = 'staged') {
  const { manager, trace } = fixture({ fresh: true, ...options }, variant)
  const remote = wire(manager)
  const reply = await remote.installBundle(spec, { requestId, registry: options.registry ?? registry })
  assert.equal(reply.ok, true)
  return { reply: reply.value, ...trace }
}

test('stock exposure and output-only masking with unchanged private command arguments', async () => {
  for (const url of [
    unsafe,
    registry + 'access_token/' + marker,
    registry + '%2574oken%253D' + marker,
    registry + 'api-key/' + marker,
    registry + 'sig/' + marker,
    'https://' + marker + '@127.0.0.1:1/'
  ]) {
    const opts = { registry: url, chunks, failure: 'fatal: unable to access ' + url }
    const stock = await add(opts, name, 'stock')
    const result = await add(opts)
    assert.match(JSON.stringify(stock.events), /MARKER/)
    assert.deepEqual(result.args, stock.args)
    assert.equal(result.reply.application, stock.reply.application)
    assert.equal(result.reply.failedAt, stock.reply.failedAt)
    safe([result.reply, result.events, result.operations])
  }
})

test('native registry retry and host attribution use raw Git, tarball and registry failures', async () => {
  for (const spec of [git('b'), registry + 'a.tgz', name]) {
    for (const failure of [
      'fatal: unable to access ' + unsafe,
      'ERR_PNPM_FETCH_404 token=' + marker,
      'warning ' + unsafe + '\nECONNRESET',
      'unknown API_KEY=' + marker
    ]) {
      const opts = { chunks, failure, fallback: [backup], retry: true }
      const before = await add(opts, spec, 'stock')
      const after = await add(opts, spec)
      assert.deepEqual(after.args, before.args)
      assert.equal(after.reply.application, before.reply.application)
      assert.equal(after.reply.failedAt, before.reply.failedAt)
      safe([after.reply, after.events])
    }
  }
})

test('truncation, failed probe, thrown output and ordinary progress retain native outcomes', async () => {
  for (const opts of [
    { truncated: true, failure: marker },
    { thrown: 'error ' + unsafe },
    { chunks: [[registry, 'stderr']], thrown: '?' + marker },
    { second: { kind: 'network', output: unsafe, argv: ['git', unsafe], exitCode: 1 } }
  ]) {
    const r = await add(opts, git('b'))
    assert.equal(r.reply.application, 'failed')
    if (opts.second) assert.equal(r.args.length, 0)
    safe([r.events, r.reply])
  }
  const r = await add({
    chunks: [
      ['progress\n', 'stdout'],
      ['new', 'stdout'],
      [' line', 'stdout']
    ]
  })
  const logs = r.events.filter(([key]) => key.endsWith('/install-log')).map(([, event]) => event)
  assert.equal(logs.map(x => x.text).join(''), 'progress\nnew line')
  assert.equal(logs.at(-1).exitCode, 0)
  assert.deepEqual([...logs.at(-1).argv], ['pnpm', ...r.args[0]])
})

test('older peer commands and split text stay out of the displayed run history', () => {
  const controller = new ui.PluginManagerController({})
  controller.patchInstall({ phase: 'running', requestId })
  const chunk = { requestId, jobId: 'a', argv: ['pnpm', 'add', name, '--registry=' + unsafe], cwd: '/v' }
  for (const [text, stream] of chunks) {
    controller.appendLog({ ...chunk, text, stream })
    safe(controller.getSnapshot().install.runs)
  }
  controller.appendLog({ ...chunk, text: '', exitCode: 1 })
  const { runs } = controller.getSnapshot().install
  safe(runs)
  assert.equal(runs[0].output, '…')
  assert.equal(runs[0].exitCode, 1)
})

function memoryLog() {
  return {
    writes: [],
    closed: false,
    write(text) {
      this.writes.push(String(text))
    },
    close() {
      this.closed = true
    }
  }
}

test('withhold every partial prefix, including labelled and encoded values across streams', async () => {
  for (const entry of [
    unsafe,
    'Authorization: Bearer ' + marker,
    'https://' + marker + '@127.0.0.1:1/',
    registry + '%2574oken%253D' + marker,
    'api-key=' + marker,
    'client_secret: ' + marker,
    'token ' + marker,
    'Bearer ' + marker
  ]) {
    for (let i = 1; i < entry.length; i++) {
      for (const stream of ['stdout', 'stderr']) {
        const file = memoryLog()
        const log = sinks.agLogFile(file)
        await log.write(Buffer.from(entry.slice(0, i)), 'stdout')
        assert.equal(file.writes.length, 0)
        await log.write(Buffer.from(entry.slice(i)), stream)
        await log.close()
        assert.equal(file.closed, true)
        assert.equal(file.writes.join(''), '…')
      }
    }
  }
  const file = memoryLog()
  const log = sinks.agLogFile(file)
  await log.write('开始\nsafe\n' + registry, 'stdout')
  await log.write('progress\n', 'stderr')
  await log.write('?' + marker + '\n' + 'x'.repeat(8200) + marker + '\ndone', 'stdout')
  await log.close()
  assert.equal(file.writes.join(''), '开始\nsafe\n…\n…\ndone')
})

test('Git stderr never goes to a file before classification and filtering', async () => {
  for (const [chunks, result, limit, kind] of [
    [['fatal: unable to access ' + registry, '?' + marker], {}, 256, 'network'],
    [[], { shortMessage: 'authorization: ' + marker }, 256, 'unknown'],
    [[unsafe], { timedOut: true }, 256, 'timeout'],
    [[unsafe], {}, marker.length, 'unknown'],
    [['fatal: Could not resolve host'], {}, 256, 'network'],
    [[unsafe], { failed: false }, 256, undefined]
  ]) {
    const file = memoryLog()
    const task = Object.assign(Promise.resolve({ failed: true, ...result }), {
      stderr: {
        on: (key, fn) => {
          assert.equal(key, 'data')
          for (const chunk of chunks) fn(Buffer.from(chunk))
          assert.equal(file.writes.length, 0)
        }
      }
    })
    const reply = await sinks.agGitReport(task, { outputBytes: limit, timeoutMs: 1 }, file)
    safe([reply, file.writes])
    assert.equal(reply?.kind, kind)
    if (chunks[0]?.includes('resolve')) assert.equal(reply.output, chunks[0])
    if (result.failed === false) assert.equal(file.writes.length, 0)
  }
})
