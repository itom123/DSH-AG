// Stage-only changes to the pinned rc.1 modules. A captured id is not evidence
// that the person still wants this recording or fragment sent to that service.
import { createHash } from 'node:crypto'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Inlined into each service. The Loader commits its volatile references before
// this notification. Compare again at dispatch, including during activation.
// Revoking the old signal also closes the A -> B -> A window.
function watchChoice(ctx, read) {
  let value = read()
  let lifetime = new AbortController()
  function current() {
    const next = read()
    if (next !== value && !lifetime.signal.aborted) {
      const old = lifetime
      value = next
      lifetime = new AbortController()
      old.abort()
    }
    return lifetime.signal
  }
  ctx.on('loader/volatile-update', () => {
    current()
  })
  ctx.effect(() => () => lifetime.abort())
  return current
}

function replace(source, from, to, count = 1) {
  const parts = source.split(from)
  if (parts.length !== count + 1) throw Error('Review media choice anchor')
  return parts.join(to)
}

// The recording spans two separate calls. Carry a non-secret, non-persistent
// selection revision through catalog/follow and both transcribe codecs. The
// embedded client has its own generated copy of the same schemas.
function speechCodecs(source, client = false) {
  const str = client ? 'zod.z.string()' : 'z.string()'
  const field = client ? '"agChoice":' : "'agChoice': "
  const add = field + str + '.readonly().optional(),'
  const provider = (client ? '"providerId":' : "'providerId': ") + str + '.readonly().describe('
  const audio = client ? '"audioBase64":zod.z.string()' : "'audioBase64': z.string()"
  const type = client ? '`string`' : '"string"'
  const property = '"agChoice":{"type":' + type + '},'
  for (const key of [provider, audio]) source = replace(source, key, add + key, 2)
  const quote = client ? '`' : '"'
  for (const key of [
    '"providerId":{"type":' + type + ',"description":' + quote + 'Provider that a recording',
    '"audioBase64":{"type":'
  ])
    source = replace(source, key, property + key, 2)
  return source
}

export function voiceChoiceClient(source) {
  const id = 'providerId:active.selection.providerId'
  return replace(speechCodecs(source, true), id, id + ',agChoice:active.selection.agChoice')
}

function speechRegistry(source) {
  // A fresh instance (including after a restart) cannot accept an old capture.
  const init = 'this.config = config;'
  source = 'import { randomUUID as agRevision } from "node:crypto";\n' + source
  source = replace(
    source,
    init,
    init +
      `
    const current = (${watchChoice})(ctx, () => {
      const id = config.defaultProvider.get();
      return this.providers.get(id)?.lifetime.signal ?? id;
    });
    let last, revision;
    this.agChoice = () => {
      const signal = current();
      if (signal !== last) { last = signal; revision = agRevision(); }
      return { revision, signal, providerId: config.defaultProvider.get() };
    };`
  )
  source = replace(
    source,
    'selection: this.selection()',
    'selection: { ...this.selection(), agChoice: this.agChoice().revision }'
  )
  source = replace(
    source,
    'audio: request.audio,',
    'audio: request.audio, agChoice: request.providerId === provider.info.id ? request.agChoice : undefined,'
  )
  const combined = 'const combined = AbortSignal.any([signal, registration.lifetime.signal]);'
  source = replace(
    source,
    combined,
    `const cloud = spec.provider.info.location === "cloud";
    const choice = this.agChoice();
    const combined = AbortSignal.any([signal, registration.lifetime.signal, ...(cloud ? [choice.signal] : [])]);`
  )
  const dispatch = 'return spec.provider.transcribe({'
  source = replace(
    source,
    dispatch,
    `if (cloud) {
        const live = this.agChoice();
        if (spec.agChoice !== live.revision || live.providerId !== spec.provider.info.id)
          throw new Error("Recognition choice changed. Start a new recording.");
      }
      ${dispatch}`
  )
  return source
}

function cloudSpeech(source) {
  // Authorization may settle after a switch, even if the resolver ignores
  // cancellation. Only the deployment named by the AG notice may receive audio.
  const attempt = 'const outcome = await attemptTranscription({'
  source = replace(
    source,
    attempt,
    `const choice = ctx.speechToText.agChoice();
    signal.throwIfAborted();
    authorization.revoked?.throwIfAborted();
    if (choice.providerId !== options.providerId || authorization.endpoint !== "https://api.deepseek.com/v1/tools/asr")
      throw new Error("Cloud recognition endpoint unavailable");
    ${attempt}`
  )
  // A remote diagnostic can echo content. Keep the status but never log it.
  const logs = source.split('\n').filter(line => line.includes('console.error(LOG_TAG,'))
  if (logs.length !== 2) throw Error('Review cloud speech diagnostics')
  for (const line of logs) source = replace(source, line, '')
  source = replace(source, '`Cloud recognition failed: ${outcome.diagnostic}`', '"Cloud recognition failed"')
  source = replace(
    source,
    '`The DeepSeek API key was rejected (${outcome.diagnostic})`',
    '"The DeepSeek API key was rejected"'
  )
  source = replace(
    source,
    '`The DeepSeek account sign-in was rejected (${outcome.diagnostic})`',
    '"The DeepSeek account sign-in was rejected"'
  )
  return source
}

function cotController(source) {
  const init = 'this.config = config;'
  source = replace(
    source,
    init,
    init +
      `
      this.agChoice = (${watchChoice})(ctx, () => JSON.stringify([config.provider.get(), config.targetLanguage.get()]));`
  )
  const start = 'async translate(request, signal) {'
  source = replace(
    source,
    start,
    start +
      `
      const caller = signal;
      const choice = this.agChoice();
      signal = AbortSignal.any([caller, choice]);
      const agCheck = () => {
        if (this.agChoice() !== choice) throw new Error("Translation choice changed");
        signal.throwIfAborted();
      };
      const send = async spec => {
        agCheck();
        if (!this.ctx.translator.agDisclosed(spec.provider)) throw new Error("Translation endpoint unavailable");
        const text = await this.ctx.translator.translate({ ...spec, agCheck }, signal);
        agCheck();
        return text;
      };`
  )
  for (const arg of ['spec', 'this.resolveSelected(spec)'])
    source = replace(source, `this.ctx.translator.translate(${arg}, signal)`, `send(${arg})`)
  const failure = 'catch (_error) {\n\t\t\t\tsignal.throwIfAborted();'
  return replace(source, failure, failure.replace('signal.', 'caller.'))
}

// Check the effective URL, including protocol, port, path and any query.
// These are the two routes named in the AG consent dialog. Managed AG
// withdraws both paid model owners. Never run a paid request without its
// native audit log. Other translator consumers keep their own config and log.
function disclosed(provider, config) {
  if (provider === 'bing') return config.bingEndpoint === 'https://edge.microsoft.com/translate/translatetext'
  if (provider === 'google')
    return config.googleEndpoint === 'https://translate.googleapis.com/translate_a/single'
  return false
}

function translator(source) {
  // Keep Session admission, historic cache reads and cancellation. Expanded
  // reasoning and new translations stay in the disclosure's memory only.
  source = replace(
    source,
    'run(id, identity, signal, operation) {',
    'run(id, identity, signal, operation, readOnly) {'
  )
  const append = 'const append = (type, data) => {'
  source = replace(
    source,
    append,
    'if (readOnly) return await operation({ request: live, result: live }); ' + append
  )
  const end = '\n\t\t});\n\t\tconst task = Promise.resolve().then(() => {'
  const anonymous = '(spec.provider === "bing" || spec.provider === "google")'
  source = replace(source, end, end.replace('});', '}, !!spec.agCheck && ' + anonymous + ');'))
  const dispatch = 'const { url, init } = requestFor(spec, config);'
  source = replace(
    source,
    dispatch,
    `if (spec.agCheck) {
        spec.agCheck();
        if (!agDisclosed(spec.provider, config)) throw new Error("Translation endpoint unavailable");
      }
      ${dispatch}`
  )
  const service = 'var Translator = class extends Service {'
  return replace(
    source,
    service,
    'const agDisclosed = ' +
      disclosed +
      ';\n' +
      service +
      `
    agDisclosed(provider) { return agDisclosed(provider, this.config); }`
  )
}

function cotClient(source) {
  // Recreating an already expanded fragment on a settings change would send
  // the same text to the new provider. Hold it for the existing Retry action.
  const ref = 'const translation=(0,react.useRef)(void 0);'
  source = replace(
    source,
    ref,
    ref +
      'const agKey=JSON.stringify([preferences.provider,preferences.targetLanguage,targetLanguage]);' +
      'const agAccepted=(0,react.useRef)(agKey);'
  )
  const mount = 'translation.current=controller;'
  source = replace(
    source,
    mount,
    'if(agAccepted.current!==agKey){agAccepted.current=null;controller.failed=true}' + mount
  )
  source = replace(
    source,
    'preferences.provider,targetLanguage,maxTextChars,translate]',
    'agKey,maxTextChars,translate]',
    2
  )
  const retry = '()=>{translation.current?.retry()},[]'
  return replace(source, retry, '()=>{agAccepted.current=agKey;translation.current?.retry()},[agKey]')
}

const api = 'dsh-experimental-api-speech-to-text/lib/'
const cot = 'dsh-experimental-client-ui-cot-translation/lib/'
const patches = {
  'dsh-experimental-speech-to-text/lib/index.js': [
    'dd096dc7d1fd34e9a8fc6de311a696643f12178d660b48889157793fd18338b9',
    speechRegistry
  ],
  [api + 'index.js']: [
    '3c50a96b2719e9e06b32b696f3eb4847ba51b5b6654b9fcea04f498d9813858b',
    source =>
      replace(
        source,
        'this.ctx.speechToText.resolve({',
        'this.ctx.speechToText.resolve({ agChoice: request.agChoice,'
      )
  ],
  [api + 'typert.host.js']: [
    '4de7fcc652ffa7464dbeee18edb4594cfc4b7a73b2c31647ef4f0a56b8072ef7',
    source => {
      for (const name of ['SpeechSelection', 'TranscriptionRequest']) {
        const header = 'export interface ' + name + ' {'
        source = replace(source, header, header + '\\n    readonly agChoice?: string;')
      }
      return speechCodecs(source)
    }
  ],
  [api + 'typert.remote-client.js']: [
    '0721184dfe957dd8b9db2b0e4ed399ba87439637324712e6637a79fe06e057bb',
    speechCodecs
  ],
  'dsh-speech-to-text-deepseek/lib/index.js': [
    'fdb34a77387080adc0e832a34b69a92d5634df35fd5a092a5f38c24efb8bf977',
    cloudSpeech
  ],
  [cot + 'index.js']: [
    '28dc0b0769a6b4f7e7a324a59d728a24c569a2f0d0c5c01ef2a9b5ecb304142d',
    source =>
      replace(
        cotController(source),
        'await this.ctx.translator.availableProviders(signal)',
        '(await this.ctx.translator.availableProviders(signal)).filter(p => this.ctx.translator.agDisclosed(p))'
      )
  ],
  [cot + 'client.js']: ['0e7a4737149d586c43a086343463a088d28079a6955dcf0d3eac36404cf51e57', cotClient],
  'dsh-experimental-translator/lib/index.js': [
    '0a0b82ef0d3d7c951872e9d46e215ff52e0756b2bbfb8298c2fe7bf5db286efd',
    translator
  ]
}

export const mediaFiles = Object.freeze(Object.keys(patches))

export function mediaChoice(path, source) {
  const [hash, patch] = patches[path]
  if (createHash('sha256').update(source).digest('hex') !== hash)
    throw Error('Review media choice input: ' + path)
  return patch(source)
}

export async function stageMediaChoice(source, target) {
  for (const path of mediaFiles) {
    const file = join(target, path)
    if (
      (await realpath(file)) !== file ||
      (await realpath(join(source, path))) === file ||
      (await stat(file)).nlink !== 1
    )
      throw Error('Unexpected media choice target')
    const original = await readFile(join(source, path), 'utf8')
    const next = mediaChoice(path, original)
    const current = await readFile(file, 'utf8')
    if (current === next) continue
    if (current !== original) throw Error('Unexpected staged media module: ' + path)
    await writeFile(file, next)
  }
}
