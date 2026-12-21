import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { routes, compactGuide, descriptions, describedLocale, stageDescriptions } = await import(
  new URL('../scripts/plugin-guides.mjs', import.meta.url).href
)
const { configuration, voiceDefaults, assets, valid } = await import(
  new URL('../scripts/voice-assets.mjs', import.meta.url).href
)
const { localVoiceStrings } = await import(new URL('../scripts/voice-copy.mjs', import.meta.url).href)
const { patchAnimatorFile, serviced } = await import(
  new URL('../scripts/cua-native.mjs', import.meta.url).href
)
const vendor = fileURLToPath(new URL('../node_modules/@deepseek-ai/', import.meta.url))

test('all compact official guides keep the original non-image documentation in both languages', async () => {
  assert.equal(Object.keys(routes).length, 14)
  for (const key of Object.keys(routes)) {
    for (const [index, file] of ['DETAIL.zh.md', 'DETAIL.md'].entries()) {
      const source = await readFile(join(vendor, 'dsh-' + key, 'docs', file), 'utf8')
      const guide = compactGuide(key, index, source)
      assert.ok(guide.startsWith(routes[key][index] + '\n'))
      assert.equal(
        guide.split('\n').slice(1).join('\n').trim(),
        source.split('\n').slice(1).join('\n').trim()
      )
      assert.equal(
        compactGuide(key, index, '![preview](preview.svg)\n\n# Heading\n\nKeep ![image](other.svg)').trim(),
        routes[key][index] + '\n\n# Heading\n\nKeep ![image](other.svg)'
      )
      assert.throws(() => compactGuide(key, index, 'New instructions\n' + source), /Review changed/)
    }
  }
})

test('the auto-resume card lists interrupted sessions for a choice instead of promising to continue them', async () => {
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'ag-plugin-locale-'))
  try {
    for (const key of Object.keys(descriptions)) {
      const locale = join('node_modules', '@deepseek-ai', 'dsh-' + key, 'locale')
      await cp(join(vendor, 'dsh-' + key, 'locale'), join(temp, locale), { recursive: true })
      for (const language of ['zh', 'en']) {
        const source = await readFile(join(vendor, 'dsh-' + key, 'locale', language + '.json'), 'utf8')
        const [upstream, local] = descriptions[key][language]
        const before = JSON.parse(source)
        const after = JSON.parse(describedLocale(key, language, source))
        assert.equal(before.meta.description, upstream)
        assert.deepEqual(after, { ...before, meta: { ...before.meta, description: local } })
        assert.throws(() => describedLocale(key, language, describedLocale(key, language, source)), /Review/)
      }
    }
    await stageDescriptions(fileURLToPath(new URL('..', import.meta.url)), temp)
    for (const key of Object.keys(descriptions))
      for (const language of ['zh', 'en']) {
        const file = join(temp, 'node_modules', '@deepseek-ai', 'dsh-' + key, 'locale', language + '.json')
        assert.equal(
          JSON.parse(await readFile(file, 'utf8')).meta.description,
          descriptions[key][language][1]
        )
      }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
  const [zh, en] = [descriptions['session-auto-resume'].zh[1], descriptions['session-auto-resume'].en[1]]
  assert.match(en, /a card at the top right lists .* and you choose which ones to continue/)
  assert.match(zh, /右上角的卡片会列出.*由你选择要继续哪些/)
  assert.doesNotMatch(en + zh, /quitting does not stop|退出并不会终止|first asks|会先弹出/)
})

test('voice bundles choose local defaults, keep explicit cloud choices and fail on upstream changes', async () => {
  for (const [kind, client] of [
    ['input', 'dsh-experimental-client-ui-voice-input'],
    ['output', 'dsh-client-ui-read-aloud']
  ]) {
    const source = await readFile(join(vendor, configuration[kind].bundle, 'cordis.patch.yml'))
    const staged = voiceDefaults(kind, source)
    assert.throws(() => voiceDefaults(kind, Buffer.concat([source, Buffer.from('\n')])), /Review upstream/)
    const bundle = await readFile(join(vendor, client, 'lib/client.js'), 'utf8')
    const copy = localVoiceStrings(kind, bundle)
    assert.throws(() => localVoiceStrings(kind, bundle + '\n'), /Review/)
    if (kind === 'input') {
      assert.match(staged, /defaultProvider: sensevoice-local/)
      assert.match(staged, /autoOrder: \[sensevoice-local\]/)
      assert.match(staged, /DSH_AG_SPEECH_ROOT/)
      assert.match(staged, /deepseek/)
      assert.match(copy, /识别模型已随应用安装/)
      assert.match(copy, /The model is included/)
    } else {
      const mac = process.platform === 'darwin'
      assert.match(staged, mac ? /defaultProvider: ag-mac-speech/ : /defaultProvider: ag-windows-speech/)
      assert.match(copy, mac ? /使用 macOS 已安装的声音/ : /使用 Windows 已安装的声音/)
      assert.doesNotMatch(staged, mac ? /ag-windows-speech/ : /ag-mac-speech/)
      assert.match(copy, /Read replies locally/)
    }
  }
})

test('offline speech catalog pins the three production files, checks length and bytes on disk', async () => {
  const pins = await assets()
  assert.deepEqual(
    pins.map((pin: { name: string }) => pin.name),
    ['model.int8.onnx', 'tokens.txt', 'silero_vad.onnx']
  )
  assert.equal(
    pins.reduce((sum: number, pin: { bytes: number }) => sum + pin.bytes, 0),
    241357257
  )
  for (const pin of pins) {
    assert.match(pin.url, /^https:\/\/huggingface\.co\/.+\/resolve\/[a-f0-9]{40}\//)
    assert.match(pin.sha256, /^[a-f0-9]{64}$/)
  }
  const temp = await mkdtemp(join(await realpath(tmpdir()), 'ag-speech-assets-'))
  try {
    const path = join(temp, 'test.txt')
    const pin = { bytes: 3, sha256: createHash('sha256').update('abc').digest('hex') }
    assert.equal(await valid(path, pin), false)
    for (const input of ['ab', 'abcd', 'xyz', 'abc']) {
      await writeFile(path, input)
      assert.equal(await valid(path, pin), input === 'abc')
    }
  } finally {
    await rm(temp, { recursive: true })
  }
})

test('native computer-use staging pins and services the supported assemblies without altering the executable', async () => {
  if (process.platform === 'darwin') {
    // Inspect the actual vendor-signed bundle. Do not start Computer Use.
    const { verifyMacHelper } = await import(new URL('../scripts/mac-resources.mjs', import.meta.url).href)
    const folder = await mkdtemp(join(await realpath(tmpdir()), 'ag-cu-helper-'))
    try {
      const target = join(folder, 'node_modules/@deepseek-ai/dsh-cua-macos')
      await cp(await realpath(join(vendor, 'dsh-cua-macos')), target, {
        recursive: true,
        verbatimSymlinks: true
      })
      const verified = verifyMacHelper(folder)
      assert.equal(verified.version, '0.3.0-rc.3')
      assert.equal(verified.team, 'NAN929V4UM')
      assert.match(verified.bundle, /^[a-f0-9]{64}$/)
      await writeFile(join(target, 'cua-helper.json'), '{}')
      assert.throws(() => verifyMacHelper(folder), /Review the updated upstream/)
    } finally {
      await rm(folder, { recursive: true })
    }
    return
  }
  const animator = join(vendor, 'dsh-cua-animations', 'native')
  for (const file of [
    'build.mjs',
    'windows/Directory.Build.props',
    'windows/WindowBorder.targets',
    'windows/animator/CuaAnimator.csproj',
    'windows/animator/packages.lock.json',
    'cua-helper.json'
  ]) {
    const source = await readFile(
      file === 'cua-helper.json'
        ? join(vendor, 'dsh-cua-windows', 'native', 'bin', 'win-x64', file)
        : join(animator, file)
    )
    assert.throws(() => patchAnimatorFile(file, Buffer.concat([source, Buffer.from(' ')])), /Review updated/)
    const output = patchAnimatorFile(file, source)
    if (file.endsWith('.csproj')) assert.ok(output.includes('System.Text.Json" Version="11.0.1"'))
    else if (file.endsWith('lock.json')) {
      const entries = JSON.parse(output).dependencies['.NETFramework,Version=v4.8']
      assert.equal(Object.keys(serviced).length, 4)
      for (const name of Object.keys(serviced)) {
        assert.equal(entries[name].resolved, '11.0.1')
        assert.equal(entries[name].contentHash, serviced[name].nuget)
        assert.match(serviced[name].sha256, /^[0-9a-f]{64}$/)
      }
    } else assert.equal(output, source.toString('utf8'))
  }
})
