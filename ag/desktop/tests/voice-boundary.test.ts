import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'

const load = (specifier: string) => import(specifier)
const managed = await load('../runtime/ag-ui/managed.mjs')
const { systemSpeech, keepSystemReader } = await load('../runtime/ag-ui/speech.mjs')
const { CLOUD_RECOGNIZER, CLOUD_READER } = managed
const LOCAL = 'sensevoice-local'
const SYSTEM = systemSpeech([]).info.id
const row = (id: string) => managed.managedRows.find((r: { id: string }) => r.id === id)

test('managed rows move both DeepSeek speech services to new ids and leave choices alone', () => {
  assert.deepEqual(row('speech-to-text-deepseek'), {
    id: 'speech-to-text-deepseek',
    config: { providerId: CLOUD_RECOGNIZER }
  })
  assert.deepEqual(row('text-to-speech-deepseek'), {
    id: 'text-to-speech-deepseek',
    config: { providerId: CLOUD_READER }
  })
  for (const id of ['speech-to-text-deepseek', 'text-to-speech-deepseek'])
    assert.ok(Object.isFrozen(row(id)) && Object.isFrozen(row(id).config), id)
  // AG 0.4.0 saved the stock ids. A patch row replaces an entry's whole
  // config, so no row may target the entries that hold the person's choices.
  assert.notEqual(CLOUD_RECOGNIZER, 'deepseek-asr')
  assert.notEqual(CLOUD_READER, 'deepseek-tts')
  for (const id of ['speech-to-text', 'text-to-speech']) assert.equal(row(id), undefined)
  assert.equal(systemSpeech([]).info.location, 'host-local')
})

// What the settings service copied into the person's patch layer under AG
// 0.4.0 (tests/lab/voice-boundary.mjs writes it with the 0.4.0 Host), over the
// defaults AG stages now.
const saved = {
  input: { defaultProvider: 'auto', autoOrder: ['deepseek-asr', LOCAL], language: 'zh' },
  output: { defaultProvider: 'deepseek-tts', voice: 'stella' }
}
const staged = {
  input: { defaultProvider: LOCAL, autoOrder: [LOCAL] },
  output: { defaultProvider: SYSTEM }
}
const audio = Buffer.from('RIFF')

// The pinned speech services run in-process with the person's layer applied.
// The DeepSeek plugins register under the id their config names; stand-ins
// record whether a provider was asked. The lab runs the real loader and Host.
async function compose(t: TestContext, input: object, output: object, ids: { asr: string; tts: string }) {
  const { Context } = await load('@deepseek-ai/cordis')
  const ctx = new Context()
  const fibers: { await(): Promise<unknown>; dispose(): unknown }[] = []
  for (const [name, config] of [
    ['@deepseek-ai/dsh-experimental-speech-to-text', input],
    ['@deepseek-ai/dsh-text-to-speech', output]
  ] as const) {
    const module = await load(name)
    const fiber = ctx.plugin(module.default ?? module, config)
    fibers.push(fiber)
    await fiber.await()
  }
  const c: any = await new Promise(done =>
    fibers.push(ctx.plugin({ name: 'probe', inject: ['speechToText', 'textToSpeech'], apply: done }))
  )
  t.after(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose()
  })
  const asked: string[] = []
  const phase = (value: string) => ({ snapshot: () => ({ phase: value }), subscribe: () => () => {} })
  c.speechToText.register({
    info: { id: ids.asr, name: 'DeepSeek', location: 'cloud', languages: ['auto'] },
    preparation: phase('ready'),
    transcribe: async () => (asked.push('cloud recognition'), { text: 'cloud' })
  })
  c.speechToText.register({
    info: { id: LOCAL, name: 'SenseVoiceSmall', location: 'host-local', languages: ['auto', 'zh'] },
    preparation: phase('standby'),
    transcribe: async () => (asked.push('local recognition'), { text: 'local' })
  })
  const reader = (id: string, location: string, voices: string[], label: string) => ({
    info: {
      id,
      name: id,
      location,
      audio: { encoding: 'pcm-s16le', sampleRate: 24000 },
      maxCharacters: 1600,
      voices
    },
    async *synthesize() {
      asked.push(label)
      yield Buffer.alloc(2)
    }
  })
  c.textToSpeech.register(reader(ids.tts, 'cloud', ['stella', 'tide'], 'cloud synthesis'))
  c.textToSpeech.register(reader(SYSTEM, 'host-local', ['Lab Voice'], 'system synthesis'))
  const dictate = async () =>
    (await c.speechToText.transcribe(c.speechToText.resolve({ audio }), AbortSignal.timeout(5000))).text
  const read = async () => {
    const spec = c.textToSpeech.resolve({ text: 'Hello' })
    for await (const _ of c.textToSpeech.synthesize(spec, AbortSignal.timeout(5000)));
    return spec.provider.info.id + ' / ' + spec.voice
  }
  return { c, asked, dictate, read }
}
const stock = { asr: 'deepseek-asr', tts: 'deepseek-tts' }
const renamed = () => ({
  asr: row('speech-to-text-deepseek').config.providerId,
  tts: row('text-to-speech-deepseek').config.providerId
})

test('without the managed rows, 0.4.0 settings route Automatic and Read aloud to DeepSeek', async t => {
  const { c, asked, dictate, read } = await compose(
    t,
    { ...staged.input, ...saved.input },
    { ...staged.output, ...saved.output },
    stock
  )
  assert.deepEqual(c.speechToText.selection(), { mode: 'auto', providerId: 'deepseek-asr', language: 'zh' })
  assert.equal(await dictate(), 'cloud')
  assert.equal(await read(), 'deepseek-tts / stella')
  assert.deepEqual(asked, ['cloud recognition', 'cloud synthesis'])
})

test('with the managed rows, the same settings stay local and saved cloud choices send nothing', async t => {
  const input = { ...staged.input, ...saved.input }
  const output = { ...staged.output, ...saved.output }
  const upgraded = await compose(t, input, output, renamed())
  assert.deepEqual(upgraded.c.speechToText.selection(), { mode: 'auto', providerId: LOCAL, language: 'zh' })
  assert.equal(await upgraded.dictate(), 'local')
  // The saved reader no longer resolves, so nothing reads until it moves back.
  assert.throws(() => upgraded.c.textToSpeech.resolve({ text: 'Hello' }), /unavailable: deepseek-tts/)
  assert.deepEqual(upgraded.asked, ['local recognition'])

  const chosen = await compose(t, { ...input, defaultProvider: 'deepseek-asr' }, output, renamed())
  assert.throws(() => chosen.c.speechToText.resolve({ audio }), /unavailable: deepseek-asr/)
  assert.deepEqual(chosen.asked, [])

  // A choice made now, in Voice input, is the explicit opt-in that remains.
  const explicit = await compose(t, { ...input, defaultProvider: CLOUD_RECOGNIZER }, output, renamed())
  assert.equal(await explicit.dictate(), 'cloud')
  assert.deepEqual(explicit.asked, ['cloud recognition'])

  // The reader the person never chose moves back to the installed voices; the
  // saved voice stays in the row, and the first system voice reads meanwhile.
  const moved = await compose(t, input, { ...output, defaultProvider: SYSTEM }, renamed())
  assert.equal(await moved.read(), SYSTEM + ' / Lab Voice')
  assert.deepEqual(moved.asked, ['system synthesis'])
})

// The pinned profile editor hands a change the raw config it is about to
// replace, read after any write that landed first, and writes nothing when the
// change throws. This stand-in keeps that contract; tests/lab/reader-migration.mjs
// runs the real editor in the Host.
function profile(stored: object) {
  const entry = { options: { id: 'text-to-speech' } }
  const writes: object[] = []
  const editor = {
    entries: () => [{ options: { id: 'other' } }, entry],
    async edit(target: typeof entry, change: (raw: object) => object) {
      assert.equal(target, entry)
      writes.push(change(structuredClone(stored)))
    }
  }
  const scope = (defaultProvider: string, configEditor: object | null = editor) => ({
    textToSpeech: { config: { defaultProvider }, entryId: 'text-to-speech' },
    get: (name: string) => (name === 'configEditor' ? configEditor : undefined)
  })
  return { scope, writes }
}

test('only the stock DeepSeek reader 0.4.0 saved moves to the installed voices, keeping the rest of its row', async () => {
  const legacy = profile({ ...saved.output, note: 'kept' })
  await keepSystemReader(legacy.scope('deepseek-tts'), SYSTEM)
  assert.deepEqual(legacy.writes, [{ defaultProvider: SYSTEM, voice: 'stella', note: 'kept' }])
  // A reader chosen deliberately is never edited: the installed voices, the
  // renamed DeepSeek reader chosen now, a third-party reader, other spellings.
  for (const chosen of [SYSTEM, CLOUD_READER, 'lab-custom-reader', 'DeepSeek-TTS', ' deepseek-tts']) {
    const kept = profile({ defaultProvider: chosen, voice: 'stella' })
    assert.equal(keepSystemReader(kept.scope(chosen), SYSTEM), undefined, chosen)
    assert.deepEqual(kept.writes, [], chosen)
  }
  // Without the profile editor nothing is written.
  assert.equal(keepSystemReader(legacy.scope('deepseek-tts', null), SYSTEM), undefined)
  assert.equal(legacy.writes.length, 1)
})

test('the move rechecks the row it replaces: a reader saved after the decision wins, a new voice stays', async () => {
  // Read aloud still ran with the stock id when the move was decided; by the
  // time the editor runs the change, another reader had been saved.
  for (const chosen of ['lab-custom-reader', CLOUD_READER, SYSTEM]) {
    const raced = profile({ defaultProvider: chosen, voice: 'Lab Voice' })
    await keepSystemReader(raced.scope('deepseek-tts'), SYSTEM)
    assert.deepEqual(raced.writes, [], chosen)
  }
  const voiced = profile({ defaultProvider: 'deepseek-tts', voice: 'Lab Voice' })
  await keepSystemReader(voiced.scope('deepseek-tts'), SYSTEM)
  assert.deepEqual(voiced.writes, [{ defaultProvider: SYSTEM, voice: 'Lab Voice' }])
  // The paused editor of a safe start refuses before reading: reported, nothing written.
  const paused = {
    entries: () => [{ options: { id: 'text-to-speech' } }],
    edit: async () => {
      throw Object.assign(Error('Plugins are paused'), { code: 'AG_PLUGINS_PAUSED' })
    }
  }
  await assert.rejects(keepSystemReader(profile({}).scope('deepseek-tts', paused), SYSTEM), {
    code: 'AG_PLUGINS_PAUSED'
  })
})
