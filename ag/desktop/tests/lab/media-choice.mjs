// Standalone, in memory. node tests/lab/media-choice.mjs [offline @deepseek-ai directory]
// Only staged code runs in the VM. No Host, Typert connection, devices, disk store or network.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { mediaChoice, mediaFiles } from '../../scripts/media-choice.mjs'
import { localVoiceStrings } from '../../scripts/voice-copy.mjs'

const vendor = process.argv[2] ?? join(import.meta.dirname, '../../node_modules/@deepseek-ai')
const read = path => readFileSync(join(vendor, path), 'utf8')
const load = path => import(pathToFileURL(join(vendor, path)))
const { default: z } = await load('schemastery/lib/index.mjs')
const { deadline, timeoutOf } = await load('dsh-timeout/lib/index.js')
const input = localVoiceStrings('input', read('dsh-experimental-client-ui-voice-input/lib/client.js'))
assert.ok(input.includes('agChoice:active.selection.agChoice'))
const staged = new Map()
for (const path of mediaFiles) {
  const src = read(path)
  assert.throws(() => mediaChoice(path, src + '\n'), /Review/)
  staged.set(path, mediaChoice(path, src))
}

// Supply only the imports these cases need. Keep compiled class bodies, including
// the asynchronous queue, storage admission, config reads and request builder.
class Service {
  constructor(ctx) {
    this.ctx = ctx
  }
}
function service(name, result, extra = {}) {
  const code = staged.get('dsh-experimental-' + name + '/lib/index.js')
  const body = code.replace(/^(import|export) .*$/gm, '')
  return runInNewContext(
    body + '\n' + result,
    {
      Service,
      TypertRemoteService: Service,
      RemoteError: Error,
      Remote: fn => fn,
      z,
      agRevision: randomUUID,
      createHash,
      addAbortListener,
      deadline,
      timeoutOf,
      URL,
      URLSearchParams,
      Buffer,
      AbortController,
      AbortSignal,
      Symbol,
      ...extra
    },
    { timeout: 250 }
  )
}
function context() {
  const listeners = []
  return {
    fiber: {},
    effect: init => {
      init()
    },
    inject() {},
    on(event, fn) {
      if (event === 'loader/volatile-update') listeners.push(fn)
    },
    notify() {
      for (const fn of listeners) fn()
    },
    get(key) {
      return this[key]
    }
  }
}
const signal = AbortSignal.timeout(3000)
const Speech = service('speech-to-text', 'SpeechToText')
const voice = context()
let selected = 'cloud'
const registry = new Speech(voice, {
  defaultProvider: { get: () => selected },
  autoOrder: ['local'],
  language: { get: () => 'auto' }
})
const heard = []
for (const [id, location] of [
  ['cloud', 'cloud'],
  ['local', 'host-local']
]) {
  registry.register({
    info: { id, location, languages: ['auto'] },
    transcribe() {
      heard.push(id)
    }
  })
}
const capture = () => registry.resolve({ ...registry.snapshot().selection, audio: Buffer.alloc(0) })
const old = capture()
await registry.transcribe(old, signal)
const pending = registry.transcribe(old, signal)
selected = 'local'
voice.notify()
await assert.rejects(pending)
await assert.rejects(registry.transcribe(old, signal))
await registry.transcribe(capture(), signal)
selected = 'cloud'
voice.notify()
await assert.rejects(registry.transcribe(old, signal))
await registry.transcribe(capture(), signal)
assert.deepEqual(heard, ['cloud', 'local', 'cloud'])

const calls = []
const { Translator, TranslationError } = service('translator', '({ Translator, TranslationError })', {
  async fetch(url) {
    calls.push(url.host)
    return Response.json(
      url.host === 'edge.microsoft.com' ? [{ translations: [{ text: 'ok' }] }] : [[['ok']]]
    )
  }
})
const Cot = service('client-ui-cot-translation', 'CotTranslationController', { TranslationError })
const ctx = context()
const gate = Promise.withResolvers()
const entered = Promise.withResolvers()
const session = {}
ctx.sessions = { get: () => session }
ctx.sessionPersistence = {
  identity: {},
  stat: async () => ({}),
  async open() {
    entered.resolve()
    await gate.promise
    return { read: async () => ({ events: [] }), async [Symbol.asyncDispose]() {} }
  }
}
const config = Translator.Config({})
ctx.translator = new Translator(ctx, config)
let provider = 'bing'
const cot = new Cot(ctx, { provider: { get: () => provider }, targetLanguage: { get: () => 'auto' } })
const send = () => cot.translate({ provider, sessionId: 'test', targetLanguage: 'zh', text: 'test' }, signal)
const crossing = send()
await Promise.race([entered.promise, crossing.then(() => assert.fail('Expected storage admission'))])
provider = 'google'
ctx.notify()
provider = 'bing'
ctx.notify()
gate.resolve()
await assert.rejects(crossing)
assert.equal(calls.length, 0)
assert.equal(await send(), 'ok')
config.bingEndpoint = 'https://unlisted.invalid/'
await assert.rejects(send())
provider = 'google'
ctx.notify()
assert.equal(await send(), 'ok')
assert.deepEqual(calls, ['edge.microsoft.com', 'translate.googleapis.com'])
console.log('PASS media choices, revocation and disclosed destinations')
