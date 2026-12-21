// Offline lab: which Read aloud settings the real Host moves to the system
// voices, and which it leaves as saved.
//
// Boots <runtime>/host.mjs from a copy of a staged runtime (AG_SHIPPED) as the
// shell does, against a dead AG route. Every TCP connection and DNS lookup off
// loopback is refused before it leaves the machine and recorded by label only.
// The copy replaces the system speech helper with an empty placeholder, so no
// installed voice is listed and no audio is made: the system reader registers
// as unavailable, under its usual id. Routing, the profile editor, the Settings
// service and the plugin manager are the pinned DSH services. Every credential
// and secret is synthetic, and every profile is fresh.
//
// It checks that the stock DeepSeek reader AG 0.4.0 saved moves once, keeping
// the voice and the rest of the file, while DeepSeek credentials remain and
// nothing leaves; that the stock id written as an expression, which the move
// leaves alone, reads nothing and sends nothing; that a reader chosen
// deliberately stays as saved: the renamed DeepSeek reader, and a third-party
// plugin's reader with a secret in its own row; that a reader saved after the
// move was decided, before the editor ran it, wins without a removed field
// coming back (a lab hook lands the person's save at that instant); that
// enabling the plugins while the Host runs and switching Read aloud off and on
// again follow the same rules; and that a safe start writes nothing, the next
// normal start moving the stock reader.
//
//   AG_SHIPPED=<staged resources/runtime> node tests/lab/reader-migration.mjs
// AG_LAB_REPORT=<file> also writes the scrubbed JSON report there.
import { hostScope } from './owned-process-host.mjs'
import { observeReaderHost } from './reader-host.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises'
import { copyFileSync, existsSync } from 'node:fs'
import { randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { guardSource } from './loopback-guard.mjs'

assert.ok(process.env.AG_SHIPPED, 'Set AG_SHIPPED to a staged resources/runtime folder')
const shipped = await realpath(process.env.AG_SHIPPED)
const mac = process.platform === 'darwin'
const SYSTEM = mac ? 'ag-mac-speech' : 'ag-windows-speech'
const PLACEHOLDER = mac ? 'macOS' : 'Windows'
const CLOUD_READER = 'ag-deepseek-tts'
const CUSTOM = 'lab-custom-reader'
const CUSTOM_VOICES = ['Lab Voice A', 'Lab Voice B']
const INPUT = '@deepseek-ai/dsh-experimental-voice-input-bundle'
const OUTPUT = '@deepseek-ai/dsh-read-aloud-bundle'
// A reader that was going to move has moved well within this; one that stays
// is watched this long after Read aloud reports it.
const MOVE = 30000
const QUIET = 6000
const temp = await realpath(tmpdir())
const work = await mkdtemp(join(temp, 'agh-reader-'))
const original = await lstat(work, { bigint: true })
const folder = join(work, 'Documents E')
const egress = join(work, 'egress.jsonl')
const secret = randomBytes(32).toString('base64url')
const proof = randomBytes(32).toString('base64url')
const planted = {
  storedKey: 'sk-' + randomBytes(16).toString('hex'),
  accountToken: 'dsa_' + randomBytes(24).toString('base64url'),
  envKey: 'sk-' + randomBytes(16).toString('hex'),
  customSecret: 'lab_' + randomBytes(24).toString('base64url'),
  removedSecret: 'lab_' + randomBytes(24).toString('base64url')
}
const hidden = { ...planted, secret, proof }
const scrub = text => {
  let out = String(text)
  for (const [label, value] of Object.entries(hidden)) out = out.replaceAll(value, '[' + label + ']')
  return out.replaceAll(work, '[temp]').replaceAll(shipped, '[runtime]')
}
const carried = text => Object.keys(hidden).filter(label => String(text).includes(hidden[label]))
const delay = ms => new Promise(done => setTimeout(done, ms))
await mkdir(folder)

// 1. A runtime copy that shares the staged modules, with the speech helper
//    replaced by an empty placeholder and no recognition model files.
const runtime = join(work, 'runtime')
await mkdir(join(runtime, 'speech'), { recursive: true })
for (const item of await readdir(shipped, { withFileTypes: true }))
  if (item.isFile()) copyFileSync(join(shipped, item.name), join(runtime, item.name))
await cp(join(shipped, 'ag-ui'), join(runtime, 'ag-ui'), { recursive: true })
copyFileSync(join(shipped, 'speech', 'assets.json'), join(runtime, 'speech', 'assets.json'))
await writeFile(join(runtime, 'speech', mac ? 'AGSpeech' : 'AGSpeech.exe'), '')
const shared = await realpath(join(shipped, 'node_modules'))
const link = join(runtime, 'node_modules')
await symlink(shared, link, mac ? 'dir' : 'junction')
const originalLink = await lstat(link, { bigint: true })
async function removeScratch() {
  const current = await lstat(work, { bigint: true })
  const entry = await lstat(link, { bigint: true })
  if (
    owner ||
    !current.isDirectory() ||
    original.dev !== current.dev ||
    original.ino !== current.ino ||
    dirname(work) !== temp ||
    !/^agh-reader-[\w-]{6}$/.test(basename(work)) ||
    (await realpath(work)) !== work ||
    (await realpath(runtime)) !== runtime ||
    !entry.isSymbolicLink() ||
    originalLink.dev !== entry.dev ||
    originalLink.ino !== entry.ino ||
    (await realpath(link)) !== shared
  )
    throw Error('Reader scratch ownership unconfirmed')
  await unlink(link)
  await rm(work, { recursive: true, maxRetries: 5 })
}
const modules = createRequire(join(shipped, 'node_modules', 'ws', 'package.json'))
const { WebSocket } = modules('ws')
const YAML = modules('yaml')

// 2. A third-party reader, and the hook that lands a person's save in a text
//    editor at the instant the Host asks the profile editor to move the reader.
const readerModule = join(work, 'lab-reader.mjs')
await writeFile(
  readerModule,
  `import { appendFileSync } from 'node:fs'
export const name = ${JSON.stringify(CUSTOM)}
export const inject = ['textToSpeech']
export function apply(ctx, config) {
  ctx.effect(
    () =>
      ctx.textToSpeech.register({
        info: {
          id: ${JSON.stringify(CUSTOM)},
          name: 'Lab reader',
          location: 'host-local',
          audio: { encoding: 'pcm-s16le', sampleRate: 24000 },
          maxCharacters: 1600,
          voices: ${JSON.stringify(CUSTOM_VOICES)}
        },
        async *synthesize({ text, voice }, signal) {
          signal.throwIfAborted()
          appendFileSync(config.log, JSON.stringify({ voice, characters: text.length }) + '\\n')
          yield Buffer.alloc(4800)
        }
      }),
    'lab: third-party reader'
  )
}
`
)
const saveModule = join(work, 'lab-save.mjs')
await writeFile(
  saveModule,
  `import { copyFileSync, existsSync, renameSync, writeFileSync } from 'node:fs'
export const name = 'lab-native-save'
export const inject = ['configEditor']
export function apply(ctx, config) {
  const proto = Object.getPrototypeOf(ctx.get('configEditor'))
  const edit = proto.edit
  proto.edit = function (entry, change) {
    if (!existsSync(config.marker) && entry?.options?.id === 'text-to-speech') {
      const temp = config.patch + '.lab-save'
      copyFileSync(config.from, temp)
      renameSync(temp, config.patch)
      writeFileSync(config.marker, JSON.stringify({ editor: proto.constructor?.name }) + '\\n')
    }
    return edit.call(this, entry, change)
  }
  ctx.effect(() => () => {
    if (proto.edit !== edit) proto.edit = edit
  })
}
`
)

// 3. The Host, its RPC and Remote stream carriers.
const guard = join(work, 'loopback-only.mjs')
await writeFile(guard, guardSource({ egress, planted: hidden }))
const lines = async file =>
  existsSync(file)
    ? (await readFile(file, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .map(l => JSON.parse(l))
    : []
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
let owner
const hosts = hostScope()
async function boot(home, recovery) {
  if (owner) throw Error('Previous Reader Host shutdown unconfirmed')
  const direct = hosts.spawn(
    preload =>
      spawn(
        process.execPath,
        [
          '--expose-internals',
          '--import',
          preload,
          '--import',
          pathToFileURL(guard).href,
          join(runtime, 'host.mjs')
        ],
        { cwd: home, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: env(home) }
      ),
    undefined, // The Reader owns its cooperative lifetime deadline.
    { placeholder: join(runtime, 'speech', mac ? 'AGSpeech' : 'AGSpeech.exe') }
  )
  const { child } = direct
  const launch = observeReaderHost(direct)
  owner = launch
  for (const stream of [child.stdout, child.stderr]) stream.resume()
  const message = await launch.start({
    type: 'init',
    secret,
    proof,
    workspace: folder,
    route: 'http://127.0.0.1:6',
    primary: 'ag-1',
    model: 'ag-gpt',
    language: 'zh',
    ...(recovery ? { recovery } : {}),
    providers: [
      {
        provider: 'ag-1',
        name: 'Studio',
        models: [{ id: 'ag-gpt', images: true, context: 400000, cap: 128000, efforts: ['low', 'high'] }]
      }
    ]
  })
  return {
    url: message.url,
    ready: { safe: message.safe === true, plugins: message.plugins ?? 0 },
    async stop() {
      await launch.stop()
      if (owner === launch) owner = undefined
    }
  }
}
// Everything a renderer reads through these calls is checked for planted values.
const seen = []
async function rpc(url, endpoint, args = {}) {
  const res = await fetch(new URL('api/' + endpoint, url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'dsh-desktop-session=' + secret },
    body: JSON.stringify({ type: 'client-request', rpcId: randomUUID(), method: endpoint, payload: { args } })
  })
  const text = await res.text()
  seen.push({ endpoint, carried: carried(text) })
  return res.ok ? JSON.parse(text).result : { ok: false, status: res.status }
}
async function stream(url, endpoint, args, take = Infinity) {
  const address = new URL('/api/remote.mux', url)
  address.protocol = 'ws:'
  const socket = new WebSocket(address.href, { headers: { cookie: 'dsh-desktop-session=' + secret } })
  await once(socket, 'open')
  const streamId = randomUUID()
  const items = []
  let bytes = 0
  const result = new Promise(resolve => {
    const timer = setTimeout(() => resolve({ timeout: true }), 30000)
    socket.on('message', raw => {
      const text = String(raw)
      seen.push({ endpoint, carried: carried(text) })
      const frame = JSON.parse(text)
      if (frame.streamId !== streamId) return
      if (frame.type === 'item') {
        items.push(frame.value)
        if (typeof frame.value?.pcm === 'string') bytes += Buffer.from(frame.value.pcm, 'base64').length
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
async function until(check, ms, step = 100) {
  const started = Date.now()
  for (;;) {
    if (await check()) return Date.now() - started
    if (Date.now() - started >= ms) return undefined
    await delay(step)
  }
}
// What Read aloud reports, once its state matches or after a while.
async function reader(url, want = () => true) {
  let last = {}
  await until(
    async () => {
      const read = await stream(url, 'readAloud/follow', {}, 1)
      last = read.items[0] ?? {
        error: scrub(read.error?.message ?? JSON.stringify(read.error ?? {})).slice(0, 160)
      }
      return last.state !== undefined && want(last)
    },
    20000,
    250
  )
  return {
    state: last.state,
    voices: last.synthesis?.voices,
    voice: last.synthesis?.voice,
    error: last.error
  }
}
const voiced = list => state => JSON.stringify(state.synthesis?.voices) === JSON.stringify(list)
// The preview a person starts from the Read aloud page.
async function sample(url, voice) {
  const read = await stream(url, 'readAloud/sample', { request: { language: 'zh', voice } })
  return {
    bytes: read.bytes,
    end: !!read.end,
    error: read.error && scrub(read.error.message ?? JSON.stringify(read.error)).slice(0, 160)
  }
}
async function setBundle(url, name, enabled) {
  const changed = await rpc(url, 'pluginManager/setBundleEnabled', { name, enabled })
  assert.ok(
    changed.ok,
    (enabled ? 'enable ' : 'disable ') + name + ' ' + scrub(JSON.stringify(changed)).slice(0, 300)
  )
}

// 4. Profiles: what AG 0.4.0 wrote, and readers chosen in other ways.
const store = [
  'version: 1',
  'refs:',
  '  DEEPSEEK_API_KEY: ' + planted.storedKey,
  'records:',
  '  deepseek-account-platform/default:',
  '    kind: grant',
  '    payload:',
  '      version: 1',
  '      token: ' + planted.accountToken,
  '      issuer: https://platform.deepseek.com',
  ''
].join('\n')
// The 0.4.0 settings service copied the stock defaults into the person's layer
// at their first change (tests/lab/voice-boundary.mjs regenerates this with
// the 0.4.0 Host).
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
const STOCK_ROW = '    defaultProvider: deepseek-tts\n    voice: stella\n'
const withReader = (text, row) => {
  assert.equal(text.split(STOCK_ROW).length, 2)
  return text.replace(STOCK_ROW, row)
}
const MANIFEST =
  JSON.stringify(
    {
      name: 'dsh-profile-desktop',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', INPUT, OUTPUT] } }
    },
    null,
    2
  ) + '\n'
const patchOf = dir => join(dir, 'profiles', 'desktop', 'cordis.patch.yml')
async function home(name, layer, { manifest = true } = {}) {
  const dir = join(work, name)
  await mkdir(join(dir, 'profiles', 'desktop'), { recursive: true })
  await writeFile(patchOf(dir), layer)
  if (manifest) await writeFile(join(dir, 'profiles', 'desktop', 'package.json'), MANIFEST)
  await writeFile(join(dir, '.credentials.yaml'), store, { mode: 0o600 })
  await writeFile(join(dir, '.env'), 'DEEPSEEK_API_KEY=' + planted.envKey + '\n', { mode: 0o600 })
  return dir
}
const insert = rows => YAML.stringify([{ insert: rows }])
const customRow = name => ({
  id: CUSTOM,
  name: pathToFileURL(readerModule).href,
  config: { log: join(work, name + '-reader.jsonl'), token: planted.customSecret }
})
// The profile editor replaces the file by rename, which Windows can briefly refuse to a reader.
async function layerText(dir) {
  for (let i = 0; ; i++)
    try {
      return await readFile(patchOf(dir), 'utf8')
    } catch (error) {
      if (i > 40 || !['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) throw error
      await delay(50)
    }
}
const rowsOf = text => YAML.parse(text)
const config = (text, id) => rowsOf(text).find(row => row.id === id)?.config
const moved = dir => async () => config(await layerText(dir), 'text-to-speech')?.defaultProvider === SYSTEM
const changed = (dir, before) => async () => (await layerText(dir)) !== before
// Rows other than the reader's, compared as parsed.
const others = text => rowsOf(text).filter(row => row.id !== 'text-to-speech')

const report = {
  runtime: basename(shipped),
  proof: {
    actual:
      'pinned Host, loader, profile editor, Settings, plugin manager and speech plugins; AG runtime from AG_SHIPPED; loopback guard',
    synthetic:
      'DeepSeek key, sign-in and .env key; third-party reader plugin and its secret; empty system speech helper (no voices, no audio)',
    legacy:
      'recorded copy of the AG 0.4.0 settings layer (byte-identical to what the 0.4.0 Host wrote in voice-boundary14)',
    hook: 'lab-native-save writes the person’s saved profile file when the Host first asks the profile editor to change Read aloud, then lets that edit run'
  }
}
const checks = {}
let host
try {
  // A. Started with the stock reader 0.4.0 saved, DeepSeek credentials kept.
  {
    const dir = await home('legacy', RECORDED_040)
    host = await boot(dir)
    const r = (report.legacy = { ready: host.ready })
    r.movedAfterMs = await until(moved(dir), MOVE)
    r.reader = await reader(host.url, voiced([PLACEHOLDER]))
    r.recognition = (await rpc(host.url, 'speech/catalog')).value?.selection
    // A reading after the move asks only the system reader, which has no voice here.
    r.sample = await sample(host.url, 'stella')
    await host.stop()
    host = undefined
    const after = await layerText(dir)
    r.after = {
      reader: config(after, 'text-to-speech'),
      sameOtherRows: JSON.stringify(others(after)) === JSON.stringify(others(RECORDED_040))
    }
    r.sameTextExceptReader =
      after === RECORDED_040.replace('defaultProvider: deepseek-tts', 'defaultProvider: ' + SYSTEM)
    checks['stock reader moves at start'] = r.movedAfterMs !== undefined
    checks['stock reader keeps voice and the rest of the file'] =
      JSON.stringify(r.after.reader) === JSON.stringify({ defaultProvider: SYSTEM, voice: 'stella' }) &&
      r.after.sameOtherRows
    checks['moved reader is the system reader'] = r.reader.voices?.join() === PLACEHOLDER
    // Recognition is untouched: 0.4.0's Automatic order still resolves to no cloud provider.
    checks['recognition is not routed to the cloud'] = !/deepseek/.test(String(r.recognition?.providerId))
  }

  // A2. The stock id written as an expression, which no version wrote: the
  //     move leaves it alone, and a reading then fails here and sends nothing
  //     although DeepSeek credentials remain.
  {
    const layer = withReader(RECORDED_040, `    defaultProvider: !!js "'deepseek-tts'"\n    voice: stella\n`)
    const dir = await home('expression', layer)
    host = await boot(dir)
    const r = (report.expression = { ready: host.ready })
    r.reader = await reader(host.url)
    r.quiet = (await until(changed(dir, layer), QUIET)) === undefined
    r.sample = await sample(host.url, 'stella')
    await host.stop()
    host = undefined
    checks['stock id written as an expression is left alone'] = r.quiet && (await layerText(dir)) === layer
    checks['a reading of a reader left on the stock id produces nothing'] =
      r.sample.bytes === 0 && !!r.sample.error
  }

  // B. The renamed DeepSeek reader, which only a person editing the profile
  //    now can choose.
  {
    const layer = withReader(RECORDED_040, `    defaultProvider: ${CLOUD_READER}\n    voice: stella\n`)
    const dir = await home('explicit-cloud', layer)
    host = await boot(dir)
    const r = (report.explicitCloud = { ready: host.ready })
    r.reader = await reader(host.url)
    r.quiet = (await until(changed(dir, layer), QUIET)) === undefined
    r.after = config(await layerText(dir), 'text-to-speech')
    await host.stop()
    host = undefined
    checks['renamed DeepSeek reader chosen now stays'] = r.quiet && (await layerText(dir)) === layer
  }

  // C. A third-party plugin's reader, with a secret in that plugin's own row.
  {
    const layer =
      withReader(RECORDED_040, `    defaultProvider: ${CUSTOM}\n    voice: Lab Voice B\n`) +
      insert([customRow('custom')])
    const dir = await home('custom', layer)
    host = await boot(dir)
    const r = (report.custom = { ready: host.ready })
    r.reader = await reader(host.url, voiced(CUSTOM_VOICES))
    r.quiet = (await until(changed(dir, layer), QUIET)) === undefined
    r.sample = await sample(host.url, 'Lab Voice B')
    await host.stop()
    host = undefined
    r.synthesized = (await lines(join(work, 'custom-reader.jsonl'))).length
    checks['third-party reader stays at start'] = r.quiet && (await layerText(dir)) === layer
    checks['third-party reader loads and reads'] =
      r.ready.plugins === 0 &&
      r.reader.voices?.join() === CUSTOM_VOICES.join() &&
      r.sample.bytes > 0 &&
      r.synthesized >= 1
  }

  // D. The stock reader at start, but the person saves a third-party reader,
  //    and drops a field, after the Host decided to move it and before the
  //    profile editor runs the move.
  {
    const dir = join(work, 'race')
    const marker = join(work, 'race-saved.json')
    const rows = insert([
      customRow('race'),
      {
        id: 'lab-native-save',
        name: pathToFileURL(saveModule).href,
        config: { patch: patchOf(dir), from: join(work, 'race-save.yml'), marker }
      }
    ])
    const layer = withReader(RECORDED_040, STOCK_ROW + '    labToken: ' + planted.removedSecret + '\n') + rows
    const save = withReader(RECORDED_040, `    defaultProvider: ${CUSTOM}\n    voice: Lab Voice A\n`) + rows
    await writeFile(join(work, 'race-save.yml'), save)
    await home('race', layer)
    host = await boot(dir)
    const r = (report.race = { ready: host.ready })
    r.savedAfterMs = await until(async () => existsSync(marker), MOVE)
    r.quiet = (await until(changed(dir, save), QUIET)) === undefined
    r.reader = await reader(host.url)
    await host.stop()
    host = undefined
    const after = await layerText(dir)
    r.hook = r.savedAfterMs === undefined ? undefined : JSON.parse(await readFile(marker, 'utf8'))
    r.after = {
      reader: config(after, 'text-to-speech'),
      removedFieldBack: after.includes(planted.removedSecret)
    }
    checks['save landed between the decision and the edit'] =
      r.savedAfterMs !== undefined && r.hook?.editor === 'ConfigEditor'
    checks['reader saved after the decision wins'] = r.quiet && after === save
    checks['a removed field does not come back'] = !r.after.removedFieldBack
  }

  // E. Plugins off at start, a third-party reader saved; enabled while the
  //    Host runs, then Read aloud switched off and on again.
  {
    const layer =
      withReader(RECORDED_040, `    defaultProvider: ${CUSTOM}\n    voice: Lab Voice B\n`) +
      insert([customRow('toggle')])
    const dir = await home('toggle-custom', layer, { manifest: false })
    host = await boot(dir)
    const r = (report.toggleCustom = { ready: host.ready })
    for (const name of [INPUT, OUTPUT]) await setBundle(host.url, name, true)
    r.enabled = await reader(host.url, voiced(CUSTOM_VOICES))
    r.quietAfterEnable = (await until(changed(dir, layer), QUIET)) === undefined
    await setBundle(host.url, OUTPUT, false)
    await setBundle(host.url, OUTPUT, true)
    r.reenabled = await reader(host.url, voiced(CUSTOM_VOICES))
    r.quietAfterReenable = (await until(changed(dir, layer), QUIET)) === undefined
    await host.stop()
    host = undefined
    checks['third-party reader stays when enabled while running'] = r.quietAfterEnable
    checks['third-party reader stays after off and on'] =
      r.quietAfterReenable && (await layerText(dir)) === layer
  }

  // F. The stock reader 0.4.0 saved, plugins off at start; enabled while the
  //    Host runs, then Read aloud switched off and on again.
  {
    const dir = await home('toggle-legacy', RECORDED_040, { manifest: false })
    host = await boot(dir)
    const r = (report.toggleLegacy = { ready: host.ready })
    for (const name of [INPUT, OUTPUT]) await setBundle(host.url, name, true)
    r.movedAfterMs = await until(moved(dir), MOVE)
    const first = await layerText(dir)
    await setBundle(host.url, OUTPUT, false)
    await setBundle(host.url, OUTPUT, true)
    r.reenabled = await reader(host.url, voiced([PLACEHOLDER]))
    r.quietAfterReenable = (await until(changed(dir, first), QUIET)) === undefined
    await host.stop()
    host = undefined
    checks['stock reader moves when enabled while running'] = r.movedAfterMs !== undefined
    checks['nothing more is written after off and on'] =
      r.quietAfterReenable && r.reenabled.voices?.join() === PLACEHOLDER
  }

  // G. A safe start with the stock reader saved, then a normal start.
  {
    const dir = await home('safe', RECORDED_040)
    host = await boot(dir, 'safe')
    const r = (report.safe = { ready: host.ready })
    r.reader = await reader(host.url, () => true)
    r.quiet = (await until(changed(dir, RECORDED_040), QUIET)) === undefined
    await host.stop()
    host = undefined
    r.unchangedAfterSafe = (await layerText(dir)) === RECORDED_040
    host = await boot(dir)
    r.normal = { ready: host.ready, movedAfterMs: await until(moved(dir), MOVE) }
    await host.stop()
    host = undefined
    checks['safe start writes nothing'] = r.ready.safe && r.quiet && r.unchangedAfterSafe
    checks['next normal start moves the stock reader'] = r.normal.movedAfterMs !== undefined
  }

  report.outside = await lines(egress)
  report.renderer = seen.filter(s => s.carried.length)
  checks['nothing left the machine'] = report.outside.length === 0
  checks['no planted value reached the renderer'] = report.renderer.length === 0
  report.checks = checks
  const failed = Object.keys(checks).filter(name => !checks[name])
  assert.deepEqual(failed, [], 'failed checks')
  await hosts.finish()
  await removeScratch()
  report.shutdown = { stopped: true, exit: 0, scratchRemoved: true }
  const receipt = scrub(JSON.stringify(report, null, 1))
  if (process.env.AG_LAB_REPORT) await writeFile(process.env.AG_LAB_REPORT, receipt + '\n', { flag: 'wx' })
  console.log(receipt)
  console.log(JSON.stringify({ ok: true, checks: Object.keys(checks).length }))
} catch (error) {
  process.exitCode = 1
  // boot() may have failed before returning a Host. Join the same launch's
  // stop, even on initialization failure. Never unlink or sweep on failure.
  try {
    if (owner) await owner.stop()
    else await hosts.finish()
  } catch {
    console.error('Reader Host shutdown unconfirmed. Runtime and module link retained.')
  }
  console.error(
    'Reader migration failed',
    error?.name,
    error?.stack?.match(/reader-(?:migration|host)\.mjs:\d+/)?.[0] ?? 'setup'
  )
  console.error(
    'Failed checks',
    Object.keys(checks).filter(name => !checks[name])
  )
}
