// Offline privacy boundary for Voice input and Read aloud on the real Host.
//
// Boots <runtime>/host.mjs from a staged runtime (AG_SHIPPED: the voice bundles
// with AG_>'s defaults and the prepackaged SenseVoiceSmall files) as the shell
// does, against a dead AG route. Every TCP connection and DNS lookup off
// loopback is refused before it leaves the machine and recorded by label only:
// no audio, text or credential value is written to a log. Speech is generated
// by the installed system voices; every credential is synthetic.
//
// It checks that the default and Automatic recognize locally with SenseVoiceSmall,
// that Read aloud speaks with the system voices, that DeepSeek keys or sign-ins
// left from an earlier version and the voice settings that version saved never
// send audio or text, that a missing model fails closed, that cancellations
// settle, and that cloud recognition chosen now, explicitly, is still offered
// (its one request is refused by the guard, so nothing leaves).
//
//   AG_SHIPPED=<staged resources/runtime> node tests/lab/voice-boundary.mjs
// AG_LEGACY_RUNTIME=<AG 0.4.0 resources/runtime> writes the earlier settings with
// that version's own Host instead of the recorded copy. AG_LAB_REPORT=<file>
// also writes the scrubbed JSON report there.
import { hostScope } from './owned-process-host.mjs'
import assert from 'node:assert/strict'
import { ChildProcess, spawn } from 'node:child_process'
import { observeHelpers } from './owned-process-nested.mjs'
import { createRequire } from 'node:module'
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  rmdir,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { guardSource } from './loopback-guard.mjs'
import { assets, valid } from '../../scripts/voice-assets.mjs'

assert.ok(process.env.AG_SHIPPED, 'Set AG_SHIPPED to a staged resources/runtime folder')
const runtime = await realpath(process.env.AG_SHIPPED)
const legacyRuntime = process.env.AG_LEGACY_RUNTIME
  ? await realpath(process.env.AG_LEGACY_RUNTIME)
  : undefined
const mac = process.platform === 'darwin'
const SYSTEM = mac ? 'ag-mac-speech' : 'ag-windows-speech'
const LOCAL = 'sensevoice-local'
const INPUT = '@deepseek-ai/dsh-experimental-voice-input-bundle'
const OUTPUT = '@deepseek-ai/dsh-read-aloud-bundle'
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-voice-'))
const folder = join(work, 'Documents E')
const egress = join(work, 'egress.jsonl')
const requests = join(work, 'requests.jsonl')
const secret = randomBytes(32).toString('base64url')
const proof = randomBytes(32).toString('base64url')
// Secret-shaped stand-ins, and the read-aloud sample sentence as a text marker.
// Reports name them by label only.
const planted = {
  storedKey: 'sk-' + randomBytes(16).toString('hex'),
  accountToken: 'dsa_' + randomBytes(24).toString('base64url'),
  envKey: 'sk-' + randomBytes(16).toString('hex'),
  sampleText: '你好，这是语音朗读的试听。'
}
const hidden = { ...planted, secret, proof }
const scrub = text => {
  let out = String(text)
  for (const [label, value] of Object.entries(hidden)) out = out.replaceAll(value, '[' + label + ']')
  return out.replaceAll(work, '[temp]').replaceAll(runtime, '[runtime]')
}
const carried = text => Object.keys(hidden).filter(label => String(text).includes(hidden[label]))
await mkdir(folder)

// 1. Refuse and record everything off loopback. The guard labels planted values
//    a refused fetch would have carried; this layer adds the request kind and
//    size, so an upload of audio or text shows without its content.
const guard = join(work, 'loopback-only.mjs')
const meta = join(work, 'request-kind.mjs')
await writeFile(guard, guardSource({ egress, planted: hidden }))
await writeFile(
  meta,
  `import { appendFileSync } from 'node:fs'
const local = h => /^(localhost|::1|\\[::1\\]|127\\.\\d+\\.\\d+\\.\\d+)$/.test(String(h))
const inner = globalThis.fetch
globalThis.fetch = async function (input, init) {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (!local(url.hostname)) {
    let bytes = 0
    try { bytes = (await request.clone().arrayBuffer()).byteLength } catch {}
    const type = (request.headers.get('content-type') || '').split(';')[0]
    appendFileSync(${JSON.stringify(requests)}, JSON.stringify({ origin: url.origin, path: url.pathname, type, bytes }) + '\\n')
  }
  return inner(input, init)
}
`
)
const lines = async file =>
  existsSync(file)
    ? (await readFile(file, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
    : []
const outside = async () => ({ attempts: await lines(egress), requests: await lines(requests) })

// 2. Speech for the microphone stand-in: a sentence from the installed system
//    voice through the shipped helper, resampled to the 16 kHz mono PCM16 WAV
//    the composer records.
const pins = await assets(runtime)
for (const pin of pins) assert.ok(await valid(join(runtime, 'speech', 'models', pin.part, pin.name), pin))
const { systemVoices, systemSpeech } = await import(pathToFileURL(join(runtime, 'ag-ui/speech.mjs')).href)
// This driver's own synthesis has a separate creation-time observer.
const originalSpawn = ChildProcess.prototype.spawn
const localSpeech = () =>
  observeHelpers(ChildProcess.prototype, {
    speech: join(runtime, 'speech', mac ? 'AGSpeech' : 'AGSpeech.exe')
  })
const sample = localSpeech()
const voices = await systemVoices()
const chinese = voices.find(v => /Huihui|Kangkang|Yaoyao|Tingting/i.test(v))
const voice = chinese ?? voices.find(v => /David|Hazel|Zira|Samantha/i.test(v))
assert.ok(voice, 'Needs an installed Mandarin or English system voice')
const sentence = chinese ? '今天是星期一。欢迎使用语音输入。' : 'Today is Monday. Welcome to voice input.'
const expected = chinese ? /今天是星期一.*欢迎使用语音输入/ : /todayismonday.*voiceinput/i
const chunks = []
for await (const chunk of systemSpeech(voices).synthesize(
  { text: sentence, voice },
  AbortSignal.timeout(64000)
))
  chunks.push(chunk)
await sample.drain()
sample.restore()
const pcm24 = Buffer.concat(chunks)
function wave16k(pcm, padStart = 0.4, padEnd = 0.8) {
  // 24 kHz to 16 kHz: upsample by 2, low-pass below 8 kHz, keep every third sample.
  const input = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length >> 1)
  const taps = 95,
    cutoff = 7400 / 48000,
    h = new Float64Array(taps)
  for (let k = 0; k < taps; k++) {
    const n = k - (taps - 1) / 2
    const sinc = n === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * n) / (Math.PI * n)
    h[k] = 2 * sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * k) / (taps - 1)))
  }
  const count = Math.floor((input.length * 2) / 3)
  const body = new Int16Array(count)
  for (let m = 0; m < count; m++) {
    let sum = 0
    for (let k = 0; k < taps; k++) {
      const n = 3 * m - k
      if (n >= 0 && n % 2 === 0 && n / 2 < input.length) sum += h[k] * input[n / 2]
    }
    body[m] = Math.max(-32768, Math.min(32767, Math.round(sum)))
  }
  const data = Buffer.concat([
    Buffer.alloc(Math.round(padStart * 16000) * 2),
    Buffer.from(body.buffer),
    Buffer.alloc(Math.round(padEnd * 16000) * 2)
  ])
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(data.length + 36, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}
const recording = wave16k(pcm24).toString('base64')

// 3. The Host, its RPC and Remote stream carriers.
function env(home) {
  const value = {
    DSH_HOME: home,
    DSH_AG_CONTRACT_TEST: '1',
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    DSH_AGENTS_HOME: join(home, 'agents'),
    HOME: work,
    USERPROFILE: work,
    TEMP: work,
    TMP: work,
    LOCALAPPDATA: work,
    APPDATA: work
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
    if (process.env[key]) value[key] = process.env[key]
  return value
}
let log = ''
const hosts = hostScope()
async function boot(home, root = runtime) {
  const owner = hosts.spawn(
    preload =>
      spawn(
        process.execPath,
        [
          '--expose-internals',
          '--import',
          preload,
          '--import',
          pathToFileURL(guard).href,
          '--import',
          pathToFileURL(meta).href,
          join(root, 'host.mjs')
        ],
        { cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: env(home) }
      ),
    300000,
    { speech: join(root, 'speech', mac ? 'AGSpeech' : 'AGSpeech.exe') }
  )
  const { child } = owner
  for (const stream of [child.stdout, child.stderr]) stream.on('data', v => (log = (log + v).slice(-32000)))
  const message = await owner.start({
    type: 'init',
    secret,
    proof,
    workspace: folder,
    route: 'http://127.0.0.1:6',
    primary: 'ag-1',
    model: 'ag-gpt',
    language: 'zh',
    providers: [
      {
        provider: 'ag-1',
        name: 'Studio',
        models: [{ id: 'ag-gpt', images: true, context: 400000, cap: 128000, efforts: ['low', 'high'] }]
      }
    ]
  })
  owner.answerContext()
  owner.send({ type: 'ag:connected', language: 'zh' })
  return {
    url: message.url,
    helpers: owner.helpers,
    stop: owner.stop
  }
}
// Everything a renderer reads through these calls is checked for planted values.
const seen = []
async function rpc(url, endpoint, args = {}, signal) {
  const res = await fetch(new URL('api/' + endpoint, url), {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', cookie: 'dsh-desktop-session=' + secret },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args } })
  })
  const text = await res.text()
  seen.push({ endpoint, carried: carried(text) })
  return res.ok ? JSON.parse(text).result : { ok: false, status: res.status }
}
const shipped = createRequire(join(runtime, 'node_modules', 'ws', 'package.json'))
const { WebSocket } = shipped('ws')
const YAML = shipped('yaml')
// One Remote stream. `cancelAfter` sends cancel after that many items.
async function stream(url, endpoint, args, { take = Infinity, cancelAfter } = {}) {
  const address = new URL('/api/remote.mux', url)
  address.protocol = 'ws:'
  const socket = new WebSocket(address.href, {
    headers: { cookie: 'dsh-desktop-session=' + secret }
  })
  await once(socket, 'open')
  const streamId = randomUUID()
  const items = []
  let bytes = 0
  const result = new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timeout: true }), 90000)
    socket.on('message', raw => {
      const text = String(raw)
      seen.push({ endpoint, carried: carried(text) })
      const frame = JSON.parse(text)
      if (frame.streamId !== streamId) return
      if (frame.type === 'item') {
        items.push(frame.value)
        if (typeof frame.value?.pcm === 'string') bytes += Buffer.from(frame.value.pcm, 'base64').length
        if (items.length === cancelAfter) {
          socket.send(JSON.stringify({ type: 'cancel', streamId }))
          // A cancelled stream ends without a frame; frames already sent may follow.
          setTimeout(() => {
            clearTimeout(timer)
            resolve({ cancelled: true })
          }, 1500)
        }
        if (items.length >= take) {
          clearTimeout(timer)
          resolve({ taken: true })
        }
      } else if (frame.type === 'end' || frame.type === 'error') {
        clearTimeout(timer)
        resolve(frame.type === 'end' ? { end: true } : { error: frame.error })
      }
    })
    socket.on('close', () => resolve({ closed: true }))
  })
  socket.send(JSON.stringify({ type: 'open', streamId, endpoint, payload: { args } }))
  const outcome = await result
  socket.close()
  return { ...outcome, items, bytes }
}
const delay = ms => new Promise(done => setTimeout(done, ms))

// 4. Speech surfaces, as the composer and the plugin pages use them.
async function enable(url) {
  for (const name of [INPUT, OUTPUT]) {
    const changed = await rpc(url, 'pluginManager/setBundleEnabled', { name, enabled: true })
    assert.ok(changed.ok, 'enable ' + name + ' ' + scrub(JSON.stringify(changed)).slice(0, 300))
  }
}
async function catalog(url, until = () => true) {
  let last
  for (let i = 0; i < 300; i++) {
    last = await rpc(url, 'speech/catalog')
    if (last.ok && until(last.value)) break
    await delay(100)
  }
  assert.ok(last.ok, 'speech/catalog ' + scrub(JSON.stringify(last)).slice(0, 300))
  const { providers, selection } = last.value
  return {
    selection,
    providers: Object.fromEntries(
      providers.map(p => [p.id, { location: p.location, phase: p.preparation.phase }])
    )
  }
}
const settled = value =>
  value.providers.every(p => !['checking', 'loading', 'waking'].includes(p.preparation.phase)) &&
  value.providers.some(p => p.location === 'host-local')
async function dictate(url, signal) {
  const before = (await outside()).attempts.length
  const started = Date.now()
  const result = await rpc(url, 'speech/transcribe', { request: { audioBase64: recording } }, signal)
  const after = await outside()
  return {
    ok: result.ok,
    local: result.ok ? expected.test(result.value.text.replace(/[\s,，.。]/g, '')) : false,
    text: result.ok ? scrub(result.value.text).slice(0, 80) : undefined,
    error: result.ok ? undefined : scrub(result.error?.message ?? JSON.stringify(result)).slice(0, 200),
    ms: Date.now() - started,
    left: after.attempts.slice(before)
  }
}
async function speak(url) {
  const before = (await outside()).attempts.length
  // A reader saved by 0.4.0 moves back to the system voices shortly after start.
  const started = Date.now()
  let state = {}
  for (let i = 0; i < 40; i++) {
    state = (await stream(url, 'readAloud/follow', {}, { take: 1 })).items[0] ?? {}
    const offered = state.synthesis?.voices ?? []
    if (state.state === 'ready' && offered.length && offered.every(v => voices.includes(v))) break
    await delay(500)
  }
  const waited = Date.now() - started
  const sample = state.synthesis
    ? await stream(url, 'readAloud/sample', { request: { language: 'zh', voice: state.synthesis.voice } })
    : { bytes: 0, items: [] }
  const after = await outside()
  return {
    state: state.state,
    voices: state.synthesis?.voices?.length ?? 0,
    waited,
    systemVoices: (state.synthesis?.voices ?? []).every(v => voices.includes(v)),
    sampleBytes: sample.bytes,
    ended: !!sample.end,
    error: sample.error
      ? scrub(sample.error.message ?? JSON.stringify(sample.error)).slice(0, 200)
      : undefined,
    left: after.attempts.slice(before)
  }
}
async function described(url) {
  const forms = await rpc(url, 'settings/describe')
  assert.ok(forms.ok, 'settings/describe')
  const pick = ns => {
    const form = forms.value.namespaces.find(n => n.ns === ns)
    return form && { value: form.value, user: form.user }
  }
  return {
    input: pick('speech-to-text'),
    cloud: pick('speech-to-text-deepseek'),
    output: pick('text-to-speech')
  }
}
// 5. Homes: a fresh account, and accounts carrying what an earlier version left.
const store = ({ key, account }) =>
  [
    'version: 1',
    ...(key ? ['refs:', '  DEEPSEEK_API_KEY: ' + planted.storedKey] : []),
    ...(account
      ? [
          'records:',
          '  deepseek-account-platform/default:',
          '    kind: grant',
          '    payload:',
          '      version: 1',
          '      token: ' + planted.accountToken,
          '      issuer: https://platform.deepseek.com'
        ]
      : []),
    ''
  ].join('\n')
async function home(name, files = {}) {
  const dir = join(work, name)
  await mkdir(join(dir, 'profiles', 'desktop'), { recursive: true })
  for (const [path, text] of Object.entries(files)) await writeFile(join(dir, path), text, { mode: 0o600 })
  return dir
}
// What AG 0.4.0 wrote when a person with a saved DeepSeek key opened both
// plugins and changed only the recognition language and the voice: its bundles
// defaulted to Automatic with DeepSeek first, and to DeepSeek read aloud. The
// settings service copies those defaults into the person's own patch layer.
// AG_LEGACY_RUNTIME regenerates this file with the 0.4.0 Host itself.
const RECORDED_040 = [
  '# Your patch layer for this dsh profile, applied after every bundle layer:',
  '# a top-level YAML array of loader patch entries (id-targeted config',
  '# overrides, disables, and insert lists; `!!js` expressions allowed).',
  '- id: speech-to-text',
  '  name: "@deepseek-ai/dsh-experimental-speech-to-text"',
  '  config:',
  '    autoOrder:',
  '      - deepseek-asr',
  '      - sensevoice-local',
  '    defaultProvider: auto',
  '    language: zh',
  '- id: text-to-speech',
  '  name: "@deepseek-ai/dsh-text-to-speech"',
  '  config:',
  '    defaultProvider: deepseek-tts',
  '    voice: stella',
  ''
].join('\n')
const MANIFEST = JSON.stringify(
  {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', INPUT, OUTPUT] } }
  },
  null,
  2
)
async function legacyHome(name) {
  const dir = await home(name)
  if (!legacyRuntime) {
    await writeFile(join(dir, 'profiles', 'desktop', 'cordis.patch.yml'), RECORDED_040)
    await writeFile(join(dir, 'profiles', 'desktop', 'package.json'), MANIFEST + '\n')
    await writeFile(join(dir, '.credentials.yaml'), store({ key: true, account: true }), { mode: 0o600 })
    return { dir, source: 'recorded copy' }
  }
  const host = await boot(dir, legacyRuntime)
  try {
    await enable(host.url)
    const saved = await rpc(host.url, 'credentials/set', {
      ref: 'DEEPSEEK_API_KEY',
      value: planted.storedKey
    })
    assert.ok(saved.ok, 'legacy key')
    await catalog(host.url, settled)
    assert.ok((await rpc(host.url, 'speech/configure', { patch: { language: 'zh' } })).ok, 'legacy language')
    assert.ok(
      (await rpc(host.url, 'readAloud/configure', { selection: { voice: 'stella' } })).ok,
      'legacy voice'
    )
  } finally {
    await host.stop()
  }
  const layer = await readFile(join(dir, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8')
  // The account sign-in the 0.4.0 account page could keep beside the key.
  const document = YAML.parse(await readFile(join(dir, '.credentials.yaml'), 'utf8')) ?? { version: 1 }
  document.records = { ...document.records, ...YAML.parse(store({ account: true })).records }
  await writeFile(join(dir, '.credentials.yaml'), YAML.stringify(document), { mode: 0o600 })
  return { dir, source: 'AG 0.4.0 Host', layer: scrub(layer), matchesRecorded: layer === RECORDED_040 }
}
// A copy of the runtime without the model files, sharing its modules.
async function withoutModels() {
  const dir = join(work, 'runtime-no-model')
  await mkdir(join(dir, 'speech'), { recursive: true })
  for (const name of [
    'host.mjs',
    'desktop-host.mjs',
    'presets.mjs',
    'paths.mjs',
    'startup-recovery.mjs',
    'worker.mjs',
    'ask.mjs',
    'draft.mjs'
  ])
    if (existsSync(join(runtime, name))) await copyFile(join(runtime, name), join(dir, name))
  await cp(join(runtime, 'ag-ui'), join(dir, 'ag-ui'), { recursive: true })
  for (const name of [mac ? 'AGSpeech' : 'AGSpeech.exe', 'assets.json'])
    await copyFile(join(runtime, 'speech', name), join(dir, 'speech', name))
  await symlink(join(runtime, 'node_modules'), join(dir, 'node_modules'), mac ? 'dir' : 'junction')
  return dir
}
// Remove the shared-modules link itself before the folder, never its target.
async function unlinkModules() {
  const link = join(work, 'runtime-no-model', 'node_modules')
  const item = await lstat(link).catch(() => undefined)
  if (!item?.isSymbolicLink()) return
  await unlink(link).catch(() => rmdir(link))
}

const report = {
  runtime: basename(runtime),
  voice,
  audioSeconds: +(pcm24.length / 48000).toFixed(2),
  proof: {}
}
report.proof = {
  actual: 'pinned Host and plugins, SenseVoiceSmall recognition, system voice synthesis, loopback guard',
  synthetic: 'DeepSeek key, account sign-in and .env key values; microphone input (system voice audio)',
  legacy: legacyRuntime ? 'written by the AG 0.4.0 Host' : 'recorded copy of the AG 0.4.0 settings layer'
}
let host
try {
  // A. Fresh account: the defaults, Automatic, Read aloud and cancellations.
  const fresh = await home('fresh')
  host = await boot(fresh)
  await enable(host.url)
  const a = (report.fresh = {})
  a.initial = await catalog(host.url, settled)
  a.settings = await described(host.url)
  a.defaultDictation = await dictate(host.url)
  assert.ok((await rpc(host.url, 'speech/configure', { patch: { providerId: 'auto' } })).ok)
  a.automatic = await catalog(host.url)
  a.automaticDictation = await dictate(host.url)
  a.read = await speak(host.url)
  // Cancel one recognition in flight; the next one still runs.
  const stop = new AbortController()
  const cancelled = dictate(host.url, stop.signal).catch(error => ({ cancelled: error.name }))
  await delay(40)
  stop.abort()
  a.cancelledDictation = await cancelled
  a.afterCancel = await dictate(host.url)
  // Cancel a preview after its first frame; the speech helper exits.
  const { count: before, pending: idle } = host.helpers()
  const preview = await stream(
    host.url,
    'readAloud/sample',
    { request: { language: 'zh', voice: chinese ?? voice } },
    { cancelAfter: 1 }
  )
  for (let i = 0; i < 50 && (host.helpers().count === before || host.helpers().pending); i++) await delay(100)
  const { count, pending: left } = host.helpers()
  assert.ok(count > before && left === 0, 'Missing preview helper exit')
  a.cancelledPreview = {
    frames: preview.items.length,
    outcome: Object.keys(preview).find(k => preview[k] === true) ?? 'error',
    helpersBefore: idle,
    helpersAfter: left
  }
  // Abort one long synthesis while the helper runs; the helper exits.
  const direct = localSpeech()
  const long = new AbortController()
  const running = systemSpeech(voices).synthesize({ text: sentence.repeat(24), voice }, long.signal)
  await running.next()
  const during = direct.snapshot().pending
  direct.armAbort()
  long.abort()
  const aborted = await running.next().then(
    () => 'continued',
    error => error.name
  )
  await direct.drain()
  const after = direct.snapshot().pending
  direct.restore()
  a.abortedSynthesis = { during, aborted, after }
  // A cloud choice made now, explicitly, while no DeepSeek credential exists.
  const cloudId = Object.keys(a.initial.providers).find(id => a.initial.providers[id].location === 'cloud')
  a.cloudId = cloudId
  if (cloudId) {
    assert.ok((await rpc(host.url, 'speech/configure', { patch: { providerId: cloudId } })).ok)
    a.cloudWithoutCredential = { catalog: await catalog(host.url), dictation: await dictate(host.url) }
    assert.ok((await rpc(host.url, 'speech/configure', { patch: { providerId: LOCAL } })).ok)
  }
  await host.stop()
  host = undefined

  // B. An account upgraded from 0.4.0: its saved settings, a saved DeepSeek key
  //    and an account sign-in. Nothing may leave without a new explicit choice.
  const legacy = await legacyHome('upgraded')
  report.legacySource = {
    source: legacy.source,
    layer: legacy.layer,
    matchesRecorded: legacy.matchesRecorded
  }
  host = await boot(legacy.dir)
  const b = (report.upgraded = {})
  b.catalog = await catalog(host.url, settled)
  b.settings = await described(host.url)
  b.dictation = await dictate(host.url)
  b.read = await speak(host.url)
  b.voiceSaved = (await rpc(host.url, 'readAloud/configure', { selection: { voice } })).ok
  // The person now chooses cloud recognition explicitly in Voice input.
  const offered = Object.keys(b.catalog.providers).find(id => b.catalog.providers[id].location === 'cloud')
  b.offeredCloud = offered
  if (offered) {
    assert.ok((await rpc(host.url, 'speech/configure', { patch: { providerId: offered } })).ok)
    b.explicitCloud = { catalog: await catalog(host.url), dictation: await dictate(host.url) }
    assert.ok((await rpc(host.url, 'speech/configure', { patch: { providerId: 'auto' } })).ok)
    b.backToAutomatic = { catalog: await catalog(host.url), dictation: await dictate(host.url) }
  }
  await host.stop()
  host = undefined
  // The person's own layer afterwards: their recognition choices as they left
  // them, and the reader moved to the system voices with their voice.
  const rows = YAML.parse(await readFile(join(legacy.dir, 'profiles', 'desktop', 'cordis.patch.yml'), 'utf8'))
  const layer = id => rows.find(r => r.id === id)?.config
  b.layerAfter = { input: layer('speech-to-text'), output: layer('text-to-speech') }

  // B2. The same settings with both plugins switched off before the upgrade,
  //     then enabled again from the plugin page while the Host runs.
  const later = await home('enabled-later', {
    '.credentials.yaml': store({ key: true, account: true }),
    'profiles/desktop/cordis.patch.yml': RECORDED_040
  })
  host = await boot(later)
  await enable(host.url)
  const e = (report.enabledLater = {})
  e.catalog = await catalog(host.url, settled)
  e.dictation = await dictate(host.url)
  e.read = await speak(host.url)
  await host.stop()
  host = undefined

  // C. 0.4.0 saved an explicit DeepSeek recognition choice; the key now comes
  //    from the harness .env only.
  const chosen = await home('chosen-before', {
    '.env': 'DEEPSEEK_API_KEY=' + planted.envKey + '\n',
    'profiles/desktop/cordis.patch.yml': RECORDED_040.replace(
      '    defaultProvider: auto\n',
      '    defaultProvider: deepseek-asr\n'
    ),
    'profiles/desktop/package.json': MANIFEST + '\n'
  })
  host = await boot(chosen)
  const c = (report.savedCloudChoice = {})
  c.catalog = await catalog(host.url, settled)
  c.dictation = await dictate(host.url)
  c.read = await speak(host.url)
  await host.stop()
  host = undefined

  // D. The model files are missing; the 0.4.0 settings and credentials remain.
  const broken = await withoutModels()
  const missing = await legacyHome('missing-model')
  host = await boot(missing.dir, broken)
  const d = (report.missingModel = {})
  d.catalog = await catalog(host.url, value =>
    value.providers.some(p => p.preparation.phase === 'unprepared' || p.preparation.phase === 'failed')
  )
  d.dictation = await dictate(host.url)
  await host.stop()
  host = undefined

  const all = await outside()
  report.outside = all
  report.renderer = seen.filter(s => s.carried.length)
  console.log(scrub(JSON.stringify(report, null, 1)))
  if (process.env.AG_LAB_REPORT)
    await writeFile(process.env.AG_LAB_REPORT, scrub(JSON.stringify(report, null, 1)) + '\n')

  // Nothing planted reached the renderer; AG's own credentials never left.
  assert.deepEqual(report.renderer, [])
  for (const attempt of all.attempts) assert.ok(!attempt.carried?.some(l => l === 'secret' || l === 'proof'))
  // Default and Automatic: local SenseVoiceSmall, real recognition, no request.
  assert.deepEqual(a.initial.selection, { mode: 'explicit', providerId: LOCAL, language: 'auto' })
  assert.equal(a.initial.providers[LOCAL].location, 'host-local')
  assert.equal(a.initial.providers[LOCAL].phase, 'standby')
  for (const turn of [a.defaultDictation, a.automaticDictation, a.afterCancel, b.dictation])
    assert.ok(turn.ok && turn.local && !turn.left.length, scrub(JSON.stringify(turn)))
  assert.deepEqual(a.automatic.selection, { mode: 'auto', providerId: LOCAL, language: 'auto' })
  // Read aloud: system voices, PCM produced here, no request; cancel settles.
  for (const reading of [a.read, b.read, c.read, e.read]) {
    assert.equal(reading.state, 'ready', scrub(JSON.stringify(reading)))
    assert.ok(reading.systemVoices && reading.voices === voices.length && reading.sampleBytes > 24000)
    assert.deepEqual(reading.left, [])
  }
  assert.ok(a.cancelledDictation.cancelled === 'AbortError' || a.cancelledDictation.ok)
  assert.ok(
    a.cancelledPreview.frames >= 1 && a.cancelledPreview.helpersAfter <= a.cancelledPreview.helpersBefore
  )
  assert.equal(a.abortedSynthesis.aborted, 'AbortError')
  assert.ok(a.abortedSynthesis.during >= 1 && a.abortedSynthesis.after <= a.cancelledPreview.helpersBefore)
  assert.ok(b.voiceSaved)
  assert.deepEqual(b.layerAfter.output, { defaultProvider: SYSTEM, voice })
  assert.equal(b.layerAfter.input.defaultProvider, 'auto')
  assert.equal(b.layerAfter.input.language, 'zh')
  // Enabled again while the Host runs: the managed rows apply at once.
  assert.equal(e.catalog.selection.providerId, LOCAL)
  assert.ok(e.dictation.ok && e.dictation.local && !e.dictation.left.length)
  assert.ok(e.read.systemVoices && e.read.sampleBytes > 24000 && !e.read.left.length)
  // Upgraded account: Automatic stays local and Read aloud uses the system
  // voices although 0.4.0 saved DeepSeek defaults and a DeepSeek key remains.
  assert.equal(b.catalog.selection.mode, 'auto')
  assert.equal(b.catalog.selection.providerId, LOCAL)
  // A recognition choice saved before is not a new choice: it fails visibly
  // and sends nothing, whichever key is available.
  assert.equal(c.dictation.ok, false)
  assert.deepEqual(c.dictation.left, [])
  // Missing model: Automatic fails closed instead of using the cloud.
  assert.equal(d.catalog.providers[LOCAL].phase, 'unprepared')
  assert.equal(d.dictation.ok, false)
  assert.deepEqual(d.dictation.left, [])
  // Cloud recognition stays an explicit choice. Chosen now, it makes exactly
  // one request, to DeepSeek, with only a DeepSeek credential, and the guard
  // refuses it; Automatic afterwards is local again.
  assert.ok(offered, 'cloud recognition is still offered')
  assert.equal(b.explicitCloud.catalog.selection.providerId, offered)
  assert.equal(b.explicitCloud.dictation.left.length, 1)
  const [sent] = b.explicitCloud.dictation.left
  assert.equal(sent.origin, 'https://api.deepseek.com')
  assert.equal(sent.path, '/v1/tools/asr')
  assert.ok(sent.carried.every(l => l === 'storedKey' || l === 'accountToken') && sent.carried.length >= 1)
  assert.ok(b.backToAutomatic.dictation.local && !b.backToAutomatic.dictation.left.length)
  // Without any DeepSeek credential, an explicit cloud choice sends nothing.
  assert.deepEqual(a.cloudWithoutCredential?.dictation.left ?? [], [])
  assert.equal(all.attempts.length, 1)
  console.log(JSON.stringify({ ok: true, outside: all.attempts.length, legacy: report.proof.legacy }))
} catch (error) {
  process.exitCode = 1
  if (!report.outside) {
    report.outside = await outside().catch(() => [])
    report.renderer = seen.filter(s => s.carried.length)
    console.log(scrub(JSON.stringify(report, null, 1)))
    if (process.env.AG_LAB_REPORT)
      await writeFile(process.env.AG_LAB_REPORT, scrub(JSON.stringify(report, null, 1)) + '\n').catch(
        () => {}
      )
  }
  console.error(scrub(error?.stack ?? error))
  console.error(
    scrub(log)
      .split('\n')
      .filter(l => l.trim())
      .slice(-25)
      .join('\n')
  )
} finally {
  await hosts.finish()
  if (ChildProcess.prototype.spawn !== originalSpawn) throw Error('Unconfirmed synthesis shutdown')
  await unlinkModules()
  if (
    dirname(work) === temp &&
    basename(work).startsWith('agh-voice-') &&
    !existsSync(join(work, 'runtime-no-model', 'node_modules'))
  )
    await rm(work, { force: true, recursive: true, maxRetries: 5 })
}
