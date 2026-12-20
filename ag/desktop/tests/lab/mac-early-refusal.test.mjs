// Only evaluate the branches before setup. No entry point, launcher or cleanup is loaded.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Script } from 'node:vm'
import { screenArgs, screenChecks, screenFrames } from '../../scripts/qa-screens.mjs'
import { toolChecks } from '../../scripts/qa-tools.mjs'

const source = file => readFileSync(new URL(file + '.mjs', import.meta.url), 'utf8')
function guard(text, after, before) {
  const start = text.indexOf(after)
  const end = text.indexOf(before)
  assert.ok(start >= 0 && end >= start + after.length, 'Missing or reordered setup boundary')
  const script = new Script(text.slice(start + after.length, end))
  return (platform, args, context, env = {}) => {
    const process = {
      platform,
      arch: platform === 'darwin' ? 'arm64' : 'x64',
      argv: ['node', 'lab', ...args],
      env
    }
    return script.runInNewContext({ assert, process, ...context })
  }
}

const wrapper = guard(
  source('../../scripts/test-mac'),
  "assert.equal(process.arch, 'arm64')",
  'const shell ='
)
const driver = guard(
  source('electron-native'),
  "const root = resolve(import.meta.dirname, '../..')",
  "const { default: playwright } = await import('./owned-playwright.cjs')"
)
const pin = 'a'.repeat(64)
const tools = toolChecks.flatMap(([id]) => ['--tools-zh-' + id, '--tools-en-' + id])

test('Mac standalone actions without a screen plan stop before staging', () => {
  const selectors = [
    '--voice',
    '--compact',
    '--lifecycle',
    ...tools,
    '--site',
    '--through-gateway',
    '--after-expiry',
    '--read-native-history',
    '--upgrade-from-061',
    '--upgrade-from-070',
    '--upgrade-from-071',
    '--english'
  ]
  for (const arg of [...selectors, '--unknown']) {
    const preflightScreens = (_, version, args) => {
      assert.deepEqual(args, [arg])
      return undefined
    }
    assert.throws(() => wrapper('darwin', [arg], { packageInfo: {}, preflightScreens }), /HOLD/, arg)
  }
})

test('Mac non-screen Electron stops before Playwright while Windows keeps its path', () => {
  for (const args of [[], ['--voice'], ['--customer', '--asar'], ['--threads'], ['--english', '--compact']]) {
    assert.throws(() => driver('darwin', args), /HOLD/)
    driver('win32', args)
  }
})

test('the original preflight, observer and screen fixture retain priority', () => {
  const fail = () => {
    throw Error('original refusal')
  }
  for (const args of [[], ['--screen=graph', '--voice']])
    assert.throws(
      () => wrapper('darwin', args, { packageInfo: {}, preflightScreens: fail }),
      /original refusal/
    )
  const art = screenArgs('appearance')
  assert.throws(() => driver('win32', art, { checkScreenObserver: fail }), /original refusal/)
  const mixed = [...screenArgs('graph'), '--voice']
  const context = { checkScreenObserver() {}, screenFixture: fail }
  assert.throws(() => driver('darwin', mixed, context), /original refusal/)
  // A dev environment never reaches a screen, customer or packaged fixture.
  const dev = { checkScreenObserver() {}, screenFixture: fail, devFixture: fail }
  for (const platform of ['win32', 'darwin'])
    for (const args of [screenArgs('graph'), ['--customer'], ['--asar'], ['--customer', '--asar']])
      assert.throws(() => driver(platform, args, dev, { AG_DEV_EVIDENCE: '1' }), /Dev evidence requires/)
})

test('direct screens and both origin plans remain separate from the full suite', () => {
  assert.equal(new Set(screenChecks.map(row => row.item)).size, 9)
  assert.equal(screenChecks.length, 11)
  assert.equal(new Set(screenChecks.flatMap(screenFrames)).size, 111)
  const direct = screenChecks.map(row => '--screen=' + row.name)
  for (const args of [[direct[0]], direct, ['--origin-screens=' + pin], ['--origin-customer=' + pin]])
    wrapper('darwin', args, { packageInfo: {}, preflightScreens: () => ({}) })
  for (const { name } of screenChecks) {
    const calls = []
    driver('darwin', screenArgs(name), {
      checkScreenObserver: (platform, row) => calls.push(platform, row),
      screenFixture(row) {
        calls.push(row)
        return {}
      }
    })
    assert.deepEqual(calls, ['darwin', name, name])
  }
})

test('Mac permission cases stop before importing the page or preparing the matrix', () => {
  const matrix = source('permission-matrix')
  assert.ok(!/^import .*harness-page/m.test(matrix), 'Static page import precedes the guard')
  const before = guard(
    matrix,
    "import assert from 'node:assert/strict'",
    "const { nativePage, root, sendNative } = await import('./harness-page.mjs')"
  )
  for (const args of [[], ['ask'], ['full'], ['unknown']]) {
    assert.throws(() => before('darwin', args), /HOLD/)
    before('win32', args)
  }
})

test('Mac nativePage refuses before scratch or Host setup even with an injected opener', () => {
  const before = guard(
    source('harness-page'),
    'open = openNative) {',
    'const temp = await realpath(tmpdir())'
  )
  assert.throws(() => before('darwin', [], { open: assert.fail }), /HOLD/)
  before('win32', [])
})
