import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { assets, valid } = await import(new URL('../scripts/voice-assets.mjs', import.meta.url).href)
const { patchAnimatorFile, serviced } = await import(
  new URL('../scripts/cua-native.mjs', import.meta.url).href
)
const vendor = fileURLToPath(new URL('../node_modules/@deepseek-ai/', import.meta.url))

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
      assert.ok(verified.version)
      assert.equal(verified.team, 'NAN929V4UM')
      assert.match(verified.bundle, /^[a-f0-9]{64}$/)
      await writeFile(join(target, 'cua-helper.json'), '{}')
      assert.throws(() => verifyMacHelper(folder))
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
    'windows/animator/packages.lock.json'
  ]) {
    const source = await readFile(join(animator, file))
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
