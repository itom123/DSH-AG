// Read-only verification of shipped speech, computer use and plugin assets.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { root, packageTarget } from './runtime.mjs'
import { readJson, digest, windows as personalWindows } from './native-evidence.mjs'
import { assets, valid, configuration, voiceDefaults } from './voice-assets.mjs'
import { localVoiceStrings } from './voice-copy.mjs'
import { mediaFiles, mediaChoice } from './media-choice.mjs'
import { serviced, dependencyNotices, patchAnimatorFile } from './cua-native.mjs'
import { routes, compactGuide, descriptions, describedLocale } from './plugin-guides.mjs'

const vendor = 'node_modules/@deepseek-ai'
const upstream = join(root, vendor)
const source = path => readFileSync(join(upstream, path), 'utf8')
const binaryPath = path => {
  assert.equal(realpathSync(path), path)
  return digest(path)
}

export function managedWindows() {
  const { output } = packageTarget(['--managed'])
  const windows = join(output, 'Windows', 'AG Desktop Managed')
  for (const path of [output, windows, join(windows, 'resources'), join(windows, 'resources/runtime')])
    assert.equal(realpathSync(path), path, 'Unexpected managed output path')
  return windows
}

export async function verifyBundles(employee = false) {
  assert.equal(typeof employee, 'boolean')
  const windows = employee ? managedWindows() : personalWindows
  const runtime = join(windows, 'resources', 'runtime')
  const staged = join(runtime, vendor)
  const text = path => readFileSync(join(staged, path), 'utf8')
  const licenses = join(windows, 'licenses')
  const files = {}
  for (const name of readdirSync(join(root, 'notices'))) {
    files[name] = binaryPath(join(licenses, name))
    assert.equal(files[name], digest(join(root, 'notices', name)), name)
  }
  for (const [name, [, hash]] of Object.entries(dependencyNotices)) {
    files[name] = binaryPath(join(licenses, name))
    assert.equal(files[name], hash, name)
  }
  for (const name of [
    'ComputerUse-NOTICE',
    'Speech-NOTICE',
    'WindowsAPICodePack-LICENSE',
    'json-everything-OSMFEULA',
    'FunASR-LICENSE',
    'Silero-LICENSE',
    'sherpa-onnx-LICENSE',
    'ONNX-Runtime-LICENSE'
  ])
    assert.ok(files[name + '.txt'])
  const pins = await assets()
  assert.deepEqual(await assets(runtime), pins)
  assert.deepEqual(readJson(join(runtime, 'speech/assets.json')), pins)
  for (const pin of pins)
    assert.ok(await valid(join(runtime, 'speech/models', pin.part, pin.name), pin), pin.name)
  assert.equal(readFileSync(join(runtime, 'speech/AGSpeech.exe')).subarray(0, 2).toString(), 'MZ')
  for (const [kind, client] of Object.entries({
    input: 'dsh-experimental-client-ui-voice-input',
    output: 'dsh-client-ui-read-aloud'
  })) {
    const path = configuration[kind].bundle + '/cordis.patch.yml'
    assert.equal(text(path), voiceDefaults(kind, readFileSync(join(upstream, path))))
    const strings = client + '/lib/client.js'
    assert.ok(text(strings) === localVoiceStrings(kind, source(strings)), client)
  }
  for (const path of mediaFiles) assert.ok(text(path) === mediaChoice(path, source(path)), path)
  for (const name of Object.keys(routes))
    for (const [index, file] of ['DETAIL.zh.md', 'DETAIL.md'].entries()) {
      const path = 'dsh-' + name + '/docs/' + file
      assert.equal(text(path), compactGuide(name, index, source(path)), path)
    }
  for (const name of Object.keys(descriptions))
    for (const language of ['zh', 'en']) {
      const path = 'dsh-' + name + '/locale/' + language + '.json'
      assert.equal(text(path), describedLocale(name, language, source(path)), path)
    }
  const manifest = readJson(join(runtime, 'ag-computer-use.json'))
  const folder = 'dsh-cua-windows/native/bin/win-x64'
  const animation = 'dsh-cua-animations/native/bin/win32-x64'
  const file = join(folder, 'cua-helper.json')
  const original = JSON.parse(patchAnimatorFile('cua-helper.json', readFileSync(join(upstream, file))))
  assert.deepEqual(manifest.upstream, original)
  const helper = readJson(join(staged, file))
  assert.equal(helper.upstreamManifestSHA256, digest(join(upstream, file)))
  assert.equal(helper.sha256, original.sha256)
  assert.equal(helper.files[original.executable], original.sha256)
  const built = readJson(join(staged, animation, 'dsh-cua-animator.json'))
  assert.equal(built.sha256, manifest.animator['dsh-cua-animator.exe'])
  assert.equal(manifest.serviced, '11.0.1')
  for (const [section, map] of [
    [folder, helper.files],
    [animation, manifest.animator]
  ]) {
    for (const [path, hash] of Object.entries(map)) {
      assert.ok(!path.includes('..') && /^[a-zA-Z0-9_./-]+$/.test(path) && !path.startsWith('/'))
      assert.equal(binaryPath(join(staged, section, path)), hash, path)
    }
    for (const [name, pin] of Object.entries(serviced)) assert.equal(map[name + '.dll'], pin.sha256, name)
    assert.ok(!readdirSync(join(staged, section)).some(entry => /\.(?:log|pdb|dmp)$/i.test(entry)))
  }
  for (const [name, hash] of Object.entries(original.files)) {
    if (name.endsWith('.pdb')) assert.ok(!existsSync(join(staged, folder, name)))
    else if (name.endsWith('.exe.config'))
      assert.equal(text(join(folder, name)).split('newVersion="11.0.0.1"').length, 5)
    else if (!Object.hasOwn(serviced, name.slice(0, -4))) assert.equal(helper.files[name], hash, name)
  }
  return {
    localSpeechBytes: pins.reduce((sum, p) => sum + p.bytes, 0),
    speechFiles: pins.map(({ name, sha256 }) => ({ name, sha256 })),
    guides: Object.keys(routes).length,
    windowsHelper: helper.sha256,
    windowsAnimator: built.sha256,
    serviced: manifest.serviced,
    notices: files
  }
}
