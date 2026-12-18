// Build-time defaults and assets for the two optional official voice bundles.
// See media-choice.mjs for staged dispatch checks. The person's preferences
// and the installed npm sources stay untouched.
import { adaptVoiceCopy } from './voice-copy.mjs'
import { windowsOffline } from './build-pnpm.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { access, copyFile, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const desktop = resolve(import.meta.dirname, '..')
const cache = join(desktop, '.tmp-build', 'voice-local')
const upstream = 'node_modules/@deepseek-ai'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
export const configuration = {
  input: {
    bundle: 'dsh-experimental-voice-input-bundle',
    pin: '92477c3645409eb6ae68639ad5320b2fbcacaf8b404b0528448490ba484f89c9'
  },
  output: {
    bundle: 'dsh-read-aloud-bundle',
    pin: '6c6618571fc3a7ac13feb504a5718a87afaefdec3c6059f47f3bdafd55b7eb86'
  }
}
export function voiceDefaults(key, content) {
  if (digest(content) !== configuration[key].pin) throw Error('Review upstream voice bundle changes: ' + key)
  const original = content.toString('utf8')
  if (key === 'output')
    return original.replace(
      'defaultProvider: deepseek-tts',
      process.platform === 'darwin' ? 'defaultProvider: ag-mac-speech' : 'defaultProvider: ag-windows-speech'
    )
  // Auto is deliberately local-only. A user must explicitly select a
  // cloud provider and configure its own service before speech goes out.
  return original
    .replace('defaultProvider: auto', 'defaultProvider: sensevoice-local')
    .replace('[deepseek-asr, sensevoice-local]', '[sensevoice-local]')
    .replace(
      "dataRoot: !!js dshHomePath('speech-to-text', 'sensevoice')",
      "dataRoot: !!js process.env.DSH_AG_SPEECH_ROOT ?? dshHomePath('speech-to-text', 'sensevoice')"
    )
}
export async function assets(root = desktop) {
  const bytes = await readFile(
    join(root, upstream, 'dsh-experimental-speech-to-text-sensevoice/runtime/assets.json')
  )
  if (digest(bytes) !== 'd46d8e9dd0493725535997100bd2c1389fd3d0ddc5d2e2aefa5495a996d3f5d5')
    throw Error('Review updated SenseVoice assets')
  const { models, tokens, vad } = JSON.parse(bytes)
  return [models.int8, tokens, vad].map(asset => ({
    ...asset,
    part: asset === vad ? 'silero' : 'sensevoice-onnx'
  }))
}
export async function valid(path, pin) {
  try {
    const item = await stat(path)
    if (!item.isFile() || item.size !== pin.bytes || (await realpath(path)) !== path) return false
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path)) hash.update(chunk)
    return hash.digest('hex') === pin.sha256
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}
async function prepare(pin) {
  await mkdir(cache, { recursive: true })
  if ((await realpath(cache)) !== cache) throw Error('Unexpected voice cache')
  const file = join(cache, pin.name)
  if (await valid(file, pin)) return file
  if (windowsOffline()) throw Error('Missing or invalid offline speech asset: ' + pin.name)
  for (const origin of ['https://hf-mirror.com', 'https://huggingface.co']) {
    const url = new URL(pin.url)
    if (url.origin !== 'https://huggingface.co') throw Error('Expected pinned model source')
    const part = file + '.' + randomUUID() + '.part'
    try {
      const res = await fetch(origin + url.pathname, { signal: AbortSignal.timeout(300000) })
      if (!res.ok || !res.body || !res.url.startsWith('https://')) throw Error('Voice asset unavailable')
      let bytes = 0
      await pipeline(
        Readable.fromWeb(res.body),
        async function* bounded(input) {
          for await (const chunk of input) {
            bytes += chunk.length
            if (bytes > pin.bytes) throw Error('Voice asset size exceeded')
            yield chunk
          }
        },
        createWriteStream(part, { flags: 'wx' })
      )
      if (!(await valid(part, pin))) throw Error('Invalid voice model')
      await rename(part, file)
      return file
    } catch {
      console.warn('Pinned speech resource unavailable from', origin, pin.name)
    } finally {
      await rm(part, { force: true })
    }
  }
  throw Error('Verified voice asset required before packaging: ' + pin.name)
}
export async function windowsSpeech(target) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('Expected Windows x64')
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  const assembly = join(
    process.env.SystemRoot,
    'Microsoft.Net/assembly/GAC_MSIL/System.Speech/v4.0_4.0.0.0__31bf3856ad364e35/System.Speech.dll'
  )
  await access(assembly)
  const exe = join(target, 'AGSpeech.exe')
  const source = join(desktop, 'scripts', 'WindowsSpeech.cs')
  execFileSync(
    compiler,
    [
      '/nologo',
      '/target:exe',
      '/platform:x64',
      '/optimize+',
      '/warnaserror+',
      '/r:' + assembly,
      '/out:' + exe,
      source
    ],
    { windowsHide: true, stdio: 'inherit', timeout: 40000 }
  )
  return exe
}
export async function prepareSpeech(target) {
  await mkdir(target, { recursive: true })
  if ((await realpath(target)) !== target) throw Error('Unexpected voice output path')
  const entries = await assets()
  for (const pin of entries) {
    const dir = join(target, 'models', pin.part)
    await mkdir(dir, { recursive: true })
    if ((await realpath(dir)) !== dir) throw Error('Unexpected voice model directory')
    const file = join(dir, pin.name)
    if (!(await valid(file, pin))) {
      await copyFile(await prepare(pin), file)
      if (!(await valid(file, pin))) throw Error('Voice copy verification failed')
    }
  }
  if (process.platform === 'darwin') {
    if (process.arch !== 'arm64') throw Error('Expected Apple silicon')
    execFileSync(
      '/usr/bin/xcrun',
      [
        'swiftc',
        '-swift-version',
        '5',
        '-target',
        'arm64-apple-macos14.0',
        '-O',
        join(desktop, 'scripts/MacSpeech.swift'),
        '-o',
        join(target, 'AGSpeech')
      ],
      { stdio: 'inherit', timeout: 150000 }
    )
  } else await windowsSpeech(target)
  await writeFile(join(target, 'assets.json'), JSON.stringify(entries, null, 2) + '\n')
  console.log(
    'Verified offline recognition and compiled system speech helper',
    entries.map(p => p.name).join(', ')
  )
}
export async function stageVoice(target) {
  await prepareSpeech(join(target, 'speech'))
  for (const [key, bundle] of Object.entries(configuration)) {
    await adaptVoiceCopy(join(desktop, upstream), join(target, upstream), key, bundle.bundle)
    const relative = join(upstream, bundle.bundle, 'cordis.patch.yml')
    const original = await readFile(join(desktop, relative))
    const updated = voiceDefaults(key, original)
    const file = join(target, relative)
    const existing = await readFile(file)
    if (existing.toString('utf8') === updated) continue
    if (!existing.equals(original) || (await realpath(file)) !== file)
      throw Error('Unexpected staged voice bundle')
    await writeFile(file, updated)
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await prepareSpeech(join(desktop, '.tmp-build', 'speech'))
