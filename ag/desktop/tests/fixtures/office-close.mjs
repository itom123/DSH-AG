import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Script } from 'node:vm'

// Execute only the pinned lifecycle code. No module loader, native bindings, real clocks or I/O in the fixture.
const desktop = new URL('../../', import.meta.url)
const pin = JSON.parse(readFileSync(new URL('scripts/dsh-sources.json', desktop)))
assert.equal(pin.ref, 'bb6cdc38265d7e445b9ae6e18ff025cc918a9b87')

function source(file, digest) {
  const data = readFileSync(new URL('node_modules/@deepseek-ai/' + file, desktop))
  assert.equal(createHash('sha256').update(data).digest('hex'), digest, 'Review Office lifecycle in ' + file)
  const text = data.toString()
  return (start, end) => {
    const from = text.indexOf(start)
    const to = text.indexOf(end, from + start.length)
    assert.ok(from >= 0 && to > from, start)
    return text.slice(from, to)
  }
}

const office = source(
  'dsh-client-ui-office-frame-forwarding/lib/index.js',
  '773325c2e52d89fe85247f2f00cd77a16cc91ddd0922564b229e71f08d37319f'
)
const client = source(
  'dsh-client-ui-office-frame-forwarding/lib/client.js',
  'a1b4b2f8b234bc623d1cf3e3b98ced8b90359f1ef82bf23940a1c6db602f3268'
)
const frames = source(
  'dsh-frame-forwarding/lib/index.js',
  '9e4889a365b8ea090d71f6f600a10f6203575b7756e41afdd9a1da14e82dc384'
)
const renderer = source(
  'dsh-frame-forwarding/lib/client.js',
  '8ef64520d1bfc3ec75be30bc5e7ed33fcf1de996769de425b939994abdcdf323'
)
const editor = source(
  'libreoffice-kit/lib/editor.js',
  '8092c134600fb1d79c4ea26f67d787f1161dd2a5991c15c4f2ddab05486210ec'
)

function compile(name, ...parts) {
  return new Script([...parts, name].join('\n'), { filename: name + '.js' })
}
const hostScript = compile(
  'OfficePreview',
  office('var AsyncChannel', '//#endregion'),
  office('var __runInitializers', 'export { OfficePreview')
)
const frameScript = compile(
  'FrameForwarding',
  frames('function windowBudget', 'const FRAME_FORWARDING_CAPABILITIES'),
  frames('const maxPresentationTimeoutMs', 'export { FrameForwarding')
)
const rxScript = compile(
  'FrameForwardingClientService',
  renderer('var FrameDiscardedError', 'const SIMPLE_ESCAPES'),
  renderer('function sameWindow(', 'const inject=')
)
const editorScript = compile('openDocument', editor('function encodeEditorRequest', 'export { openDocument'))
// Exercise View's own open, generation, abort, input barrier and cleanup catch, without mounting React.
const viewScript = compile(
  'OfficePreviewClient',
  client('function remoteErrorOf(', 'var FileToolbar_module_css_default'),
  client('const FILE_ADDRESS_PREFIX=', 'function isOccludedByFullscreen'),
  client('var OfficeInput=', 'function pageRectangles'),
  'OfficePreviewClient.prototype.start = function(tab, revision, onLoaded) {',
  'const connection=this.connection, inputQueue={current:new OfficeInput()}, openingGeneration={current:0},',
  'mounted={}, opening={}, playbackStopRequested={}, surface={}, playbackTask={}, viewTarget={},',
  'reloadPosition={}, partTarget={}, current={}; this.inputs.push(inputQueue.current);',
  client('const open=(0,react.useCallback)(async(retryExpired=', 'const interaction=usePreviewInteraction'),
  'return (' +
    client('()=>{const close=connection.ownView(', ',[connection,tab.signal,open,action,failRendering]') +
    ')() }'
)

const noop = () => {}
const identity = value => value
const turn = () => new Promise(resolve => setImmediate(resolve))
export async function settle() {
  await turn()
  await turn()
}

// Require every reading, including zero. Omitting a counter must fail closed.
const viewCounts = [
  'documents',
  'pendingOpens',
  'queues',
  'channels',
  'owners',
  'leases',
  'clientViews',
  'clientChannels',
  'held'
]
const pendingCounts = [
  'timers',
  'scratch',
  'channelOperations',
  'exchanges',
  'recovery',
  'deadlines',
  'input'
]

// A fixed observation window, never a wait for a possibly missing event. Freeze the view evidence
// before plugin shutdown can retry an operation or empty its registries. No checks run inside DSH catches.
export async function finish(run, { documents = 1, frames = 0, orphan = false } = {}) {
  await settle()
  const view = run.snapshot()
  run.unload()
  await settle()
  const end = run.snapshot()
  const failures = new Set()
  function check(key, actual, expected) {
    if (!isDeepStrictEqual(actual, expected)) failures.add(key)
  }
  const once = ['fulfilled']
  const each = Array(documents).fill('fulfilled')
  const editorEvents = [['edit', 'false'], 'EOF', ['exit', 0, null], ['close', 0, null]]
  for (const state of [view, end]) {
    check('dispose', state.calls.dispose, once)
    for (const op of ['editor', 'detach', 'receiver', 'document', 'scratch']) check(op, state.calls[op], each)
    for (const op of ['Office document lease', 'release', 'clientReceiver']) {
      check(op, state.calls[op], orphan ? undefined : each)
    }
    check('ownership', state.released, state.retained)
    check('opens', state.requests.length, orphan ? 0 : documents)
    check('retained', new Set(state.retained.map(([id]) => id)).size, orphan ? 0 : documents)
    check(
      'binding',
      state.retained.map(([, ...binding]) => binding),
      state.requests.map(({ sid, address, owner, path }) => [sid, JSON.stringify([address, owner]), path])
    )
    check(
      'transport',
      state.ops,
      each.flatMap(() => ['attachSurfaceTransport', 'detachSurfaceTransport'])
    )
    check('editor events', state.signals, Array(documents).fill(editorEvents))
    check('textures', state.textures, Array(frames).fill({ returns: 1 }))
    check('warnings', state.warnings, [])
    for (const key of viewCounts) check(key, state.after[key], 0)
    for (const key of pendingCounts) check(key, state.pending[key], 0)
  }
  for (const op of ['Office preview events', 'Frame-forwarding channel events', 'unload'])
    check(op, end.calls[op], once)
  check('services', end.services, {
    claimed: false,
    streams: 0,
    hostStopped: true,
    clientStopped: true,
    viewsDisposed: true,
    textureListener: false,
    forwarder: false,
    subscribers: 0
  })
  return { view, end, failures: [...failures] }
}

export function fixture(fault = '') {
  const calls = {},
    warnings = [],
    signals = [],
    textures = [],
    requests = [],
    loaded = [],
    ops = []
  const timers = new Set(),
    scratch = new Set(),
    effects = [],
    streams = new Set()
  const opening = Promise.withResolvers(),
    retained = [],
    released = []
  let serial = 0,
    receive,
    deliver,
    claimed = false
  const note = (...args) => warnings.push(args.map(a => a?.message ?? a).join(' '))
  // Record attempts before upstream catch/finally blocks can turn a rejection into an empty map.
  function observe(name, work) {
    const results = (calls[name] ??= [])
    const index = results.push('pending') - 1
    return work().then(
      value => {
        results[index] = 'fulfilled'
        return value
      },
      error => {
        results[index] = 'rejected'
        throw error
      }
    )
  }
  function watch(target, key, name = key) {
    const original = target[key].bind(target)
    target[key] = (...args) => observe(name, () => original(...args))
  }
  const env = {
    Buffer,
    Uint8Array,
    Error,
    AbortSignal,
    AbortController,
    queueMicrotask,
    randomUUID: () => 'id-' + ++serial,
    brandString: identity,
    extname: posix.extname,
    process: { platform: 'darwin', emitWarning: note },
    setTimeout(run, ms) {
      const timer = { run, ms, unref: noop }
      timers.add(timer)
      return timer
    },
    clearTimeout: timer => timers.delete(timer),
    console: { warn: note, error: (...args) => note('client ERROR', ...args) },
    Config: {},
    Remote: (...args) => (args.length === 1 ? noop : undefined),
    TypertRemoteService: class {
      constructor(ctx) {
        this.ctx = ctx
      }
    }
  }

  // Only the transport sees this in-memory peer. Record raw exit and close independently of its promise.
  function pipe(_file, args) {
    const peer = new EventEmitter()
    const events = []
    signals.push(events)
    peer.pid = 1
    peer.stdin = new EventEmitter()
    peer.stdout = new EventEmitter()
    peer.stderr = Object.assign(new EventEmitter(), { setEncoding: noop })
    peer.kill = () => {
      events.push('stop requested')
      return false
    }
    peer.on('exit', (code, signal) => events.push(['exit', code, signal]))
    peer.on('close', (code, signal) => events.push(['close', code, signal]))
    const reply = value => {
      const body = Buffer.from(JSON.stringify(value)),
        header = Buffer.alloc(8)
      header.writeUInt32BE(body.length)
      peer.stdout.emit('data', Buffer.concat([header, body]))
    }
    let first = true
    peer.stdin.write = (bytes, done) => {
      done()
      if (first) {
        first = false
        events.push([args[1], args[args.indexOf('--writable') + 1]])
        reply({
          kind: 'ready',
          protocol: 4,
          frameForwardingProtocol: 2,
          frameForwardingTransferable: true,
          documentType: 0,
          renderBackend: 'ganesh',
          width: 800,
          height: 600,
          rectangles: '0,0,800,600',
          part: 0,
          parts: [{ index: 0, name: 'Page' }]
        })
        return
      }
      const { id, op } = JSON.parse(bytes.subarray(8))
      ops.push(op)
      if (op === 'attachSurfaceTransport') receive({ type: 'connected', connectionId: 1 })
      const ok = op === 'attachSurfaceTransport' || (op === 'detachSurfaceTransport' && fault !== 'detach')
      reply({ kind: 'reply', revision: 0, id, ok, error: 'fixture detach rejected' })
    }
    peer.stdin.end = () => {
      events.push('EOF')
      if (fault === 'no-eof-close') return
      if (fault !== 'missing-exit' && fault !== 'bad-exit')
        peer.emit('exit', fault === 'exit-7' ? 7 : 0, null)
      peer.emit('close', fault === 'bad-exit' ? 7 : 0, null)
    }
    return peer
  }

  const openDocument = editorScript.runInNewContext({
    ...env,
    resolveOptions: identity,
    resolveEngine: async () => ({ backend: 'native' }),
    platformTarget: () => 'darwin-arm64',
    join: posix.join,
    tmpdir: () => '/memory',
    mkdir: noop,
    inspectDocument: noop,
    FontSnapshotState: class {
      async acquire() {
        return { faces: [] }
      }
    },
    createFontLoader: () => ({ files: [] }),
    preloadFonts: noop,
    prepareNativeFontProfile: noop,
    prepareNativeEngine: engine => ({ engine, release: noop }),
    nativeInputArgs: () => [],
    nativeEnvironment: noop,
    spawnNative: pipe,
    mkdtemp(prefix) {
      const key = prefix + ++serial
      scratch.add(key)
      return key
    },
    rm: key =>
      observe('scratch', async () => {
        if (fault === 'editor-close' || !scratch.delete(key)) throw Error('fixture scratch release failed')
      })
  })
  const FrameForwarding = frameScript.runInNewContext({
    ...env,
    totalmem: () => 2 ** 30,
    loadFrameForwardingBindings: () => ({
      createBudget: noop,
      createReceiver(_options, event) {
        receive = event
        return {
          tx: 'in-memory',
          attachSink: noop,
          setDeliverable: noop,
          close: () =>
            observe('receiver', async () => {
              if (fault === 'receiver-close') throw Error('fixture receiver close rejected')
            })
        }
      }
    })
  })
  const OfficePreview = hostScript.runInNewContext({ ...env })
  const ctx = {
    get: key => ctx[key],
    logger: { warn: note },
    inject: (_, fn) => fn(ctx),
    effect(fn, name) {
      const dispose = fn()
      if (!name) effects.push(dispose)
      return dispose
    },
    sharedTexture: {
      claim() {
        claimed = true
        return {
          capabilities: async () => ({ supported: true }),
          nativeSink: async () => ({}),
          release() {
            if (fault !== 'service') claimed = false
          }
        }
      }
    },
    desktopFrameReceiver: {},
    fs: {
      processPathFromHostPath: identity,
      processPath: target => target.targetKey,
      resolve: async path => ({ targetKey: path }),
      stat: async () => ({ type: 'file', version: 'v1' }),
      readBytes: async () => Buffer.of(1)
    },
    officeKit: {
      discoverRuntime: async () => ({ backend: 'native', nativePreview: true }),
      openDocument: options =>
        observe('editor', async () => {
          const doc = await openDocument(options)
          watch(doc, 'detachSurfaceTransport', 'detach')
          watch(doc, 'close', 'document')
          if (fault === 'defer') await opening.promise
          return doc
        })
    }
  }
  const forward = (ctx.frameForwarding = new FrameForwarding(ctx, {
    maxFrames: 3,
    maxBytes: 2 ** 24,
    requestTimeoutMs: 10000,
    maxQueuedEvents: 256
  }))
  const service = forward.forwarder
  const host = new OfficePreview(ctx, {
    maxDocumentBytes: 2 ** 26,
    maxPagePreviewBytes: 2 ** 25,
    renderBackend: 'ganesh',
    operationTimeoutMs: 30000,
    channelConnectTimeoutMs: 10000,
    orphanRetentionMs: 60000,
    frameTimeoutMs: 10000
  })
  watch(host, 'release')
  const scope = { sessionId: 'A', workspaceRoot: '/work/A' }
  function owner(id) {
    const record = host.documents.get(id)
    return [id, record?.sessionId, record?.viewKey, record?.target.targetKey]
  }
  ctx.remote = {
    frameForwarding: {
      events: s => forward.events(s),
      viewport: async () => ({ ok: true, value: { applied: true, connectionId: 1 } })
    },
    officePreview: {
      events: s => host.events(s),
      retain: (id, ...args) => {
        retained.push(owner(id))
        return host.retain(id, ...args)
      },
      open(sid, request, signal) {
        requests.push({ sid, ...request })
        return host.open({ workspaceRoot: '/work/' + sid, sessionId: sid }, request, signal)
      },
      release: id => {
        released.push(owner(id))
        return host.release(id).then(
          value => ({ ok: true, value }),
          error => ({ ok: false, error })
        )
      }
    },
    $stream({ name, open }) {
      const controller = new AbortController(),
        stream = open(controller.signal)
      streams.add(stream)
      return {
        async *[Symbol.asyncIterator]() {
          for await (const value of stream) yield { value, accept: noop }
        },
        dispose: () =>
          observe(name, async () => {
            controller.abort()
            await stream.return()
            if (fault === 'lease-close' && name === 'Office document lease')
              throw Error('fixture lease dispose rejected')
            streams.delete(stream)
          })
      }
    }
  }
  const FrameClient = rxScript.runInNewContext({ ...env })
  const frameClient = new FrameClient(ctx, {
    onFrame(fn) {
      deliver = fn
      return () => {
        deliver = undefined
      }
    }
  })
  const Client = viewScript.runInNewContext({
    ...env,
    react: { useCallback: identity },
    action: fn => fn(),
    failRendering: note,
    exitElementFullscreen: noop,
    setFailure: noop,
    setLeaseOffline: noop,
    setRenderStop: noop,
    setLoadingStage: noop,
    setInitialPaint: noop,
    setFit: noop,
    setDocument: noop
  })
  const office = new Client(ctx, frameClient)
  office.inputs = []
  const { connection, views } = office
  const connect = frameClient.connect.bind(frameClient)
  frameClient.connect = id => {
    const rx = connect(id)
    watch(rx, 'close', 'clientReceiver')
    return rx
  }
  function open(sid = 'A') {
    const controller = new AbortController()
    const tab = {
      id: 'doc-slot',
      contentId:
        'dsh-resource://file/session/' + sid + '//work/' + sid + '/' + encodeURIComponent('样例 budget.docx'),
      signal: controller.signal
    }
    const mount = {
      ownerDocument: {
        createElement: () => ({
          style: {},
          querySelector: () => null,
          remove() {
            this.parentElement = null
          }
        })
      },
      append(target) {
        target.parentElement = this
      }
    }
    const show = () => views.attach(tab.signal, mount, { tab })
    const hide = show()
    const unmount = office.start(tab, 1, value => loaded.push(value))
    return { show, hide, unmount, abort: () => controller.abort() }
  }

  function frame(rx, generation) {
    const texture = { returns: 0 }
    const frameId = textures.push(texture)
    deliver({
      metadata: {
        rx,
        generation,
        frameId,
        requestId: 'frame',
        connectionId: 1,
        revision: 0,
        width: 80,
        height: 60
      },
      frame: {},
      release() {
        if (fault !== 'texture') texture.returns++
      }
    })
  }
  function snapshot() {
    return structuredClone({
      calls,
      warnings,
      signals,
      textures,
      requests,
      loaded,
      ops,
      retained,
      released,
      after: {
        documents: host.documents.size,
        pendingOpens: host.pendingOpens.size,
        queues: host.queues.size,
        channels: service.channels.size,
        owners: forward.owners.size,
        leases: connection.leases.size,
        clientViews: connection.views.size,
        clientChannels: connection.native.size,
        held: views.getSnapshot().length
      },
      pending: {
        timers: timers.size,
        scratch: scratch.size,
        channelOperations: service.operations.size,
        exchanges: connection.pending,
        recovery: connection.recovering.size,
        deadlines: connection.operationTimeouts.size,
        input: office.inputs.reduce((sum, input) => sum + input.queue.length + Number(input.running), 0)
      },
      services: {
        claimed,
        streams: streams.size,
        hostStopped: host.stopped,
        clientStopped: connection.disposed,
        viewsDisposed: views.disposed,
        textureListener: !!deliver,
        forwarder: !!forward.forwarder,
        subscribers: host.subscribers.size + Number(!!forward.subscriber)
      }
    })
  }
  return {
    open,
    frame,
    host,
    forward,
    scope,
    connection,
    views,
    snapshot,
    resume: opening.resolve,
    dispose: () => {
      void observe('dispose', () => connection.dispose()).catch(noop)
    },
    unload: () => {
      void observe('unload', async () => {
        for (const fn of effects.toReversed()) await fn()
      }).catch(noop)
    },
    expireOrphan() {
      const orphan = [...timers].filter(t => t.ms === 60000)
      assert.equal(orphan.length, 1)
      orphan[0].run()
    }
  }
}
