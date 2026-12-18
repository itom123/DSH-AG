// DSH owns the Read Aloud action, selection, text extraction, previews,
// playback, interrupts and UI. This provider bridges the installed system voices to PCM.
import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'

// Captured as the Host loads this module, outside any live-reload transaction.
const detached = AsyncLocalStorage.snapshot()
const mac = process.platform === 'darwin'
const system = mac ? 'macOS' : 'Windows'
const engine = fileURLToPath(new URL(mac ? '../speech/AGSpeech' : '../speech/AGSpeech.exe', import.meta.url))
const english = () => process.env.DSH_AG_UI_LANG === 'en'
const messages = {
  get unavailable() {
    return (
      system +
      (english()
        ? ' voices unavailable. Install a voice pack in system settings.'
        : ' 系统语音不可用，请在系统设置中安装语音包。')
    )
  },
  get failed() {
    return (
      system +
      (english()
        ? ' could not generate audio. Choose another installed voice.'
        : ' 未能生成音频，请选择其他已安装的声音。')
    )
  }
}
function options() {
  const env = {}
  for (const name of [
    'HOME',
    'TMPDIR',
    'LANG',
    'CFFIXED_USER_HOME',
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'CommonProgramFiles'
  ])
    if (process.env[name]) env[name] = process.env[name]
  return { windowsHide: true, env }
}
// Own both speech commands here. execFile timeouts and spawn's signal option
// would add independent cancellation paths outside this lifetime.
async function* speechOutput(exe, input, signal) {
  signal?.throwIfAborted()
  const pipe = mac ? 'pipe' : 'overlapped'
  const child = spawn(exe, input ? [] : ['--voices'], {
    ...options(),
    stdio: [input ? pipe : 'ignore', pipe, 'ignore']
  })
  let retired = false
  let exited = false
  let failed = false
  let timedOut = false
  let drain
  let finish
  const done = new Promise(resolve => (finish = resolve))
  const deadline = setTimeout(() => {
    if (retired) return
    timedOut = true
    cancel()
  }, 60000)
  function retire() {
    if (retired) return
    retired = true
    clearTimeout(deadline)
    signal?.removeEventListener('abort', cancel)
    drain = setTimeout(() => {
      failed = true
      child.stdout?.destroy()
      child.stdin?.destroy()
      finish(false)
    }, 2000)
  }
  function fail() {
    failed = true
    retire()
  }
  function cancel() {
    if (retired) return
    fail()
    if (
      process.platform === 'win32' &&
      child.exitCode === null &&
      child.signalCode === null &&
      !child.killed
    ) {
      try {
        child.kill()
      } catch {
        // Cancellation stays failed. Never retry or select another target.
      }
    }
    child.stdin?.destroy()
    child.stdout?.destroy()
  }
  child.on('error', fail)
  child.stdin?.on('error', fail)
  child.stdout?.on('error', fail)
  child.once('exit', (code, name) => {
    exited = true
    if (code !== 0 || name !== null) failed = true
    retire()
  })
  child.once('close', (code, name) => {
    retire()
    clearTimeout(drain)
    finish(
      exited &&
        !failed &&
        code === 0 &&
        name === null &&
        child.exitCode === 0 &&
        child.signalCode === null &&
        !child.killed
    )
  })
  signal?.addEventListener('abort', cancel, { once: true })
  let bytes = 0
  try {
    signal?.throwIfAborted()
    if (!child.stdout || (input && !child.stdin)) {
      fail()
      throw Error('Speech pipes unavailable')
    }
    if (input) child.stdin.end(input)
    for await (const chunk of child.stdout) {
      signal?.throwIfAborted()
      bytes += chunk.length
      if (failed || bytes > (input ? 64000000 : 65536)) throw Error('Speech output unavailable')
      yield chunk
    }
    if (!(await done) || (input && (!bytes || bytes % 2))) throw Error('Invalid speech result')
    signal?.throwIfAborted()
  } catch {
    signal?.throwIfAborted()
    throw new SpeechSynthesisError(timedOut ? 'timeout' : 'service-error', messages.failed)
  } finally {
    cancel()
    await done
  }
}

export async function systemVoices(exe = engine, signal) {
  const chunks = []
  for await (const chunk of speechOutput(exe, undefined, signal)) chunks.push(chunk)
  const stdout = Buffer.concat(chunks).toString('utf8')
  const entries = stdout.split(/\r?\n/).flatMap(line => {
    const [lang, voice, ...rest] = line.split('\t')
    if (
      !/^[a-z]{2,3}(?:-[a-z0-9]+)*$/i.test(lang) ||
      !voice ||
      rest.length ||
      voice.length > 200 ||
      /[\p{Cc}\p{Cf}]/u.test(voice)
    )
      return []
    return [{ lang, voice }]
  })
  const locale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase()
  // AG starts in Chinese. DSH's own saved voice takes precedence over
  // this first-use ordering (for example on an English Windows install).
  const rank = ({ lang }) =>
    /^zh-cn$/i.test(lang)
      ? 0
      : lang.toLowerCase() === locale
        ? 1
        : lang.split('-')[0].toLowerCase() === locale.split('-')[0]
          ? 2
          : 3
  return [...new Set(entries.sort((a, b) => rank(a) - rank(b)).map(e => e.voice))]
}

export function systemSpeech(voices, exe = engine) {
  const available = !!voices.length
  const maxCharacters = 1600
  return {
    info: {
      id: mac ? 'ag-mac-speech' : 'ag-windows-speech',
      get name() {
        return system + (english() ? ' · Local read aloud' : ' · 本地朗读')
      },
      location: 'host-local',
      audio: { encoding: 'pcm-s16le', sampleRate: 24000 },
      maxCharacters,
      voices: available ? voices : [system]
    },
    ...(available
      ? {}
      : {
          availability: {
            snapshot: () => ({ phase: 'failed', message: messages.unavailable }),
            subscribe: () => () => {}
          }
        }),
    async *synthesize({ text, voice }, signal) {
      signal.throwIfAborted()
      if (
        !available ||
        !voices.includes(voice) ||
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > maxCharacters
      )
        throw new SpeechSynthesisError('service-unavailable', messages.unavailable)
      const input = Buffer.from(voice + '\n' + text, 'utf8')
      const header = Buffer.alloc(4)
      header.writeUInt32LE(input.length)
      yield* speechOutput(exe, Buffer.concat([header, input]), signal)
    }
  }
}

export function provideSystemSpeech(ctx) {
  if ((!mac && process.platform !== 'win32') || !existsSync(engine)) return
  ctx.inject(['textToSpeech'], async scope => {
    const stop = new AbortController()
    scope.effect(() => () => stop.abort())
    const voices = await systemVoices(engine, stop.signal).catch(() => [])
    if (stop.signal.aborted) return
    const provider = systemSpeech(voices)
    scope.effect(() => scope.textToSpeech.register(provider), 'ag: installed system voices')
    keepSystemReader(scope, provider.info.id)?.catch(() => {})
  })
}

// AG 0.4.0 defaulted Read aloud to DeepSeek, and the settings service saved that
// default into the person's patch layer with their first voice. No page offers
// another reader, and managed.mjs moved the DeepSeek reader to a new id, so such
// a profile reads nothing until this points it back at the installed voices,
// once, through the profile editor the settings service writes with. Only that
// stock id moves; the installed voices, the renamed DeepSeek reader and a
// third-party reader stay as saved. The editor passes the change the row it is
// about to replace, after any write that landed first, so a reader saved since
// this check stays and nothing is written. The saved voice stays; one the system
// does not offer falls back to the first voice. The write restarts the reader
// and this scope, and enabling the plugin runs inside a live-reload transaction,
// so it starts later from outside both. A safe start composes no voice plugin,
// and its paused editor refuses every write.
const STOCK_READER = 'deepseek-tts'
export function keepSystemReader(scope, id) {
  const reader = scope.textToSpeech
  if (reader.config.defaultProvider !== STOCK_READER) return
  const editor = scope.get('configEditor')
  const entry = editor?.entries().find(row => row.options.id === reader.entryId)
  if (!entry) return
  const kept = Error('Read aloud changed before the move')
  return new Promise((resolve, reject) =>
    detached(() =>
      setTimeout(() =>
        editor
          .edit(entry, raw => {
            if (raw.defaultProvider !== STOCK_READER) throw kept
            return { ...raw, defaultProvider: id }
          })
          .then(resolve, error => (error === kept ? resolve() : reject(error)))
      )
    )
  )
}
