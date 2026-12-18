import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { requireNativeOperation, requireNativeAction, requireNativeImage } from '../src/native-core.ts'
const load = (path: string) => import(path)
const { includeRuntimeAsset, retireRuntimeAssets } = await load('../scripts/runtime-assets.mjs')
const { verifyGraphRetirement, verifyGraphRuntime } = await load('../scripts/parity/runtime-inputs.mjs')
const { loadGateway, context, group } = await load('./fixtures/native-core.mjs')
const emitMessage = (message: Record<string, unknown>) =>
  Reflect.apply(process.emit, process, ['message', message])
async function collect(stream: AsyncIterable<unknown>) {
  const values: unknown[] = []
  for await (const value of stream) values.push(value)
  return values
}

const { gateway, employeeDispatch } = await loadGateway()
const read = (name: string) => readFileSync(new URL('../' + name, import.meta.url), 'utf8')

test('retired operations and legacy graph/workflow submission are refused; discovery stays available', () => {
  for (const operation of [
    'save',
    'template',
    'removeTemplate',
    'setRoutes',
    'trace',
    'session',
    'stop',
    'memory'
  ])
    assert.throws(() => requireNativeOperation(operation))
  for (const operation of [
    'tools',
    'localSources',
    'localSessions',
    'localPreview',
    'localImport',
    'forkSaved',
    'profile',
    'rememberModel'
  ])
    assert.doesNotThrow(() => requireNativeOperation(operation))
  for (const action of [
    { type: 'graph' },
    { type: 'storeTemplate' },
    { type: 'removeTemplate' },
    { type: 'run', graph: {} },
    { type: 'run', workflow: { profile: 'graph' } }
  ])
    assert.throws(() => requireNativeAction(action))
  assert.doesNotThrow(() => requireNativeAction({ type: 'run' }))
})

test('only native chat/subagent image calls pass the main-process boundary', () => {
  for (const requester of ['chat', 'subagent']) assert.doesNotThrow(() => requireNativeImage({ requester }))
  for (const requester of ['graph', 'graph-child', undefined])
    assert.throws(() => requireNativeImage({ requester }))
  for (const field of ['graphSession', 'graphCommand', 'graphStage'])
    assert.throws(() => requireNativeImage({ requester: 'chat', [field]: 'stale' }))
})

test('staging removes only the retired runtime asset, preserving unrelated files and history bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ag-native-core-'))
  try {
    mkdirSync(join(dir, 'ag-ui'))
    const history = Buffer.from('{"graph":{"nodes":[{"id":"saved"}]},"history":["keep"]}')
    writeFileSync(join(dir, 'history.json'), history)
    writeFileSync(join(dir, 'ag-ui', 'orchestra.mjs'), 'retired')
    writeFileSync(join(dir, 'ag-ui', 'gateway.mjs'), 'current')
    retireRuntimeAssets(dir)
    retireRuntimeAssets(dir)
    assert.equal(existsSync(join(dir, 'ag-ui', 'orchestra.mjs')), false)
    assert.equal(readFileSync(join(dir, 'ag-ui', 'gateway.mjs'), 'utf8'), 'current')
    assert.deepEqual(readFileSync(join(dir, 'history.json')), history)
    assert.equal(includeRuntimeAsset('C:\\fixture\\ag-ui\\orchestra.mjs'), false)
    assert.equal(includeRuntimeAsset('/fixture/dsh-subagents/graph.mjs'), true)
  } finally {
    assert.ok(
      resolve(dir).startsWith(resolve(tmpdir()) + '\\') || resolve(dir).startsWith(resolve(tmpdir()) + '/')
    )
    rmSync(dir, { recursive: true, force: true })
  }
})

test('gateway retains AG catalog and local discovery ports without session/context/subagent overrides', () => {
  const f = context()
  try {
    gateway('http://127.0.0.1:9099', [group()], 'workspace', 'en', { skills: ['fixture'] }, true).apply(f.ctx)
    assert.equal(f.records.get('ag-1').baseURL, 'http://127.0.0.1:9099/ag-1/v1')
    assert.equal(f.records.get('ag-1').models[0].contextWindow, 32768)
    assert.deepEqual(f.ctx.fixture.discovery, { links: { skills: ['fixture'] }, paused: true })
    for (const event of [
      'system-prompt/assemble',
      'subagent/start',
      'subagent/end',
      'agent/turn-stopping',
      'approval/request'
    ])
      assert.equal(f.handlers.has(event), false, event)
    assert.equal(f.handlers.has('session/event'), true)
    assert.equal(f.handlers.has('llm-pi-ai/request-headers'), true)
    const session = { id: 'native' }
    const event = { type: 'native-fixture' }
    f.handlers.get('session/event')[0](session, event)
    assert.deepEqual(f.ctx.fixture.observed, [{ session, event }])
  } finally {
    f.dispose()
  }
})

test('ordinary route admission refuses missing models and preserves native stream results', async () => {
  const f = context()
  try {
    gateway('http://127.0.0.1:9099', [group()], 'workspace').apply(f.ctx)
    const admit = f.handlers.get('llm/stream').at(-1)
    const next = () => ({ native: true })
    assert.throws(() => admit({ provider: 'ag-1', model: 'unknown', sessionId: 's' }, next))
    assert.deepEqual(admit({ provider: 'ag-1', model: 'model-a', sessionId: 's' }, next), { native: true })
  } finally {
    f.dispose()
  }
})

test('retired IPC cannot start activations; native local import still works', async () => {
  const f = context()
  try {
    gateway('http://127.0.0.1:9099', [group()], 'workspace').apply(f.ctx)
    for (const type of ['ag:stage', 'ag:combine', 'ag:execute', 'ag:context', 'ag:policy'])
      emitMessage({ type, id: 'stale', session: 's' })
    assert.equal(f.ctx.fixture.imports.length, 0)
    emitMessage({ type: 'ag:import', id: 'fixture', source: 'local', items: [{ text: 'history' }] })
    await Promise.resolve()
    await Promise.resolve()
    assert.deepEqual(f.ctx.fixture.imports, [
      { workspace: 'workspace', source: 'local', items: [{ text: 'history' }] }
    ])
  } finally {
    f.dispose()
  }
})

test('employee lazy dispatch signs only the AG endpoint, once, and rejects withdrawn admission', async () => {
  const endpoint = 'http://127.0.0.1:9099/v1/chat/completions'
  const dispatch = employeeDispatch(
    'http://127.0.0.1:9099',
    (kind: string, data: unknown[]) => kind + ':' + data.join(':')
  )
  const calls: { input: string; init: RequestInit }[] = []
  const target = {
    fetch: async (input: string, init: RequestInit) => {
      calls.push({ input, init })
      return 'native'
    }
  }
  const off = dispatch.install(target)
  try {
    const admission = { group: 1, version: 7, stage: '-', model: 'model-a', current: () => true }
    const output = dispatch.stream(admission, async function* () {
      yield await target.fetch(endpoint, { method: 'POST' })
    })
    assert.deepEqual(await collect(output), ['native'])
    const header = new Headers(calls[0].init.headers).get('x-ag-dispatch')
    assert.ok(header)
    assert.match(header, /^1\.-\.dispatch:1:7:1:-:model-a$/)
    const withdrawn = dispatch.stream({ ...admission, current: () => false }, async function* () {
      yield await target.fetch(endpoint, { method: 'POST' })
    })
    await assert.rejects(() => collect(withdrawn), /MANAGED_MODEL_UNAVAILABLE/)
    assert.equal(calls.length, 1)
  } finally {
    off()
  }
})

test('production source omits retired registration and bridges, retaining discovery entry points', () => {
  for (const name of [
    'src/native/composer.jsx',
    'src/native/identity.mjs',
    'src/native/studio.mjs',
    'src/ui/App.vue'
  ])
    assert.doesNotMatch(read(name), /CommandCanvas|RunNetwork|ag-director|ag-steps|指挥/)
  assert.doesNotMatch(read('runtime/host.mjs'), /orchestra|\.\.\.permissions\(/)
  assert.doesNotMatch(
    read('runtime/ag-ui/gateway.mjs'),
    /commands\.register|system-prompt\/assemble|subagents\.startActivation|child\.model\.select|ag:execute|ag:stage|ag:combine/
  )
  assert.doesNotMatch(read('src/main/product.ts'), /runGraph|async #run\(|ag:execute|ag:context/)
  assert.match(
    read('src/main/native.ts'),
    /req\.headers\['x-ag-graph-stage'\] !== undefined\) return reject\(res, 403\)/
  )
  assert.match(read('src/main/harness.ts'), /localSources/)
  assert.match(read('src/main/harness.ts'), /localImport/)
  assert.match(read('runtime/ag-ui/tools.mjs'), /includeDefaultRoots: false/)
  assert.match(
    read('scripts/preset-defaults.mjs'),
    /assert\.equal\(sha256, pin, 'Staged preset differs from the pinned original '/
  )
})

test('route verification preserves the native request object and sends no context or prompt', async () => {
  const f = context()
  const priorSend = Object.getOwnPropertyDescriptor(process, 'send')
  const priorConnected = Object.getOwnPropertyDescriptor(process, 'connected')
  const sent: Record<string, unknown>[] = []
  try {
    Object.defineProperty(process, 'connected', { value: true, writable: true, configurable: true })
    Object.defineProperty(process, 'send', {
      value: (message: Record<string, unknown>) => {
        sent.push(message)
        if (message.type === 'ag:verify-route')
          queueMicrotask(() => emitMessage({ type: 'ag:done', id: message.id, verified: true }))
      },
      writable: true,
      configurable: true
    })
    gateway('http://127.0.0.1:9099', [group()], 'workspace').apply(f.ctx)
    emitMessage({ type: 'ag:connected' })
    const session = { id: 'native' }
    const native = { provider: 'ag-1', model: 'model-a', messages: [{ text: 'private prompt' }] }
    const result = await f.handlers.get('agent/request')[0](
      { agent: { session }, signal: new AbortController().signal },
      () => native
    )
    assert.equal(result, native)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].type, 'ag:verify-route')
    assert.deepEqual(Object.keys(sent[0]).sort(), ['id', 'provider', 'session', 'type', 'verifyOnly'])
  } finally {
    f.dispose()
    if (priorSend) Object.defineProperty(process, 'send', priorSend)
    else Reflect.deleteProperty(process, 'send')
    if (priorConnected) Object.defineProperty(process, 'connected', priorConnected)
    else Reflect.deleteProperty(process, 'connected')
  }
})

test('lazy native adapter dispatch cannot reuse an admission after route withdrawal', async () => {
  const f = context()
  try {
    gateway('http://127.0.0.1:9099', [group()], 'workspace').apply(f.ctx)
    const session = { id: 'native' }
    f.sessions.set(session.id, session)
    const options = {
      provider: 'ag-1',
      model: 'model-a',
      sessionId: session.id,
      signal: new AbortController().signal
    }
    const headers = f.handlers.get('llm-pi-ai/request-headers')[0]
    let dispatched = false
    const stream = f.handlers.get('llm/stream').at(-1)(options, async function* () {
      headers({ ...options, baseURL: 'http://127.0.0.1:9099/ag-1/v1' }, new Headers(), () => new Headers())
      dispatched = true
      yield 'native'
    })
    emitMessage({ type: 'ag:route', id: 'withdrawal', route: group({ models: [] }) })
    await assert.rejects(() => collect(stream), /could not be verified|无法确认/)
    assert.equal(dispatched, false)
  } finally {
    f.dispose()
  }
})

test('native summary limit failure is a local refusal before any adapter call', () => {
  const f = context()
  try {
    gateway('http://127.0.0.1:9099', [group()], 'workspace').apply(f.ctx)
    let dispatched = false
    assert.throws(() =>
      f.handlers.get('llm/stream').at(-1)(
        { provider: 'ag-1', model: 'model-a', purpose: 'compaction', maxTokens: 8193 },
        () => {
          dispatched = true
        }
      )
    )
    assert.equal(dispatched, false)
  } finally {
    f.dispose()
  }
})

test('native plugin and connector management transforms are no longer installed', () => {
  assert.doesNotMatch(read('scripts/ui-copy.mjs'), /pluginInstallHost|connectorAccount\(source/)
  assert.doesNotMatch(
    read('scripts/workbench-ui.mjs'),
    /pluginState\(source|recommendationState\(source|connectorTab\(source/
  )
  assert.match(read('scripts/workbench-ui.mjs'), /openConnectors:page/)
  assert.match(read('src/native/tools.jsx'), /scope.remote.pluginManager/)
})

test('package retirement verifier rejects Graph dispatch and UI while retaining DSH subagents', () => {
  assert.doesNotThrow(() =>
    verifyGraphRetirement('native.subagents.startActivation();', 'native.session.command();')
  )
  for (const marker of ['ag:execute', 'ag:stage', 'ag:combine', 'ag:progress', 'ag:context'])
    assert.throws(() => verifyGraphRetirement('type: "' + marker + '"', 'native.subagents'))
  assert.throws(() =>
    verifyGraphRetirement('native.subagents', 'save: (id, graph) => request("save", {id,graph})')
  )
  const host = read('runtime/host.mjs'),
    gateway = read('runtime/ag-ui/gateway.mjs')
  assert.doesNotThrow(() => verifyGraphRuntime(host, gateway, 'native subagents and Mermaid graph'))
  assert.throws(() => verifyGraphRuntime(host, gateway, 'ag-director'))
  assert.throws(() => verifyGraphRuntime(host.replaceAll('gateway', 'orchestra'), gateway, 'native'))
})
