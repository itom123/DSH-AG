// Single process only. Evaluate the reviewed dispatch and custody control flow
// with memory ports. No wrapper imports, live reader, tool or child execution.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { compileFunction } from 'node:vm'
import { hashPattern, inputs, sha } from '../../scripts/origin-inputs.mjs'
import { commands } from '../../scripts/origin-probe.mjs'
import { checkBuild } from '../../scripts/qa-origin.mjs'
import { customerScratch } from '../../scripts/qa-customer.mjs'
import { screenArgs, screenChecks } from '../../scripts/qa-screens.mjs'
import { preflightScreens } from '../../scripts/screen-preflight.mjs'
import policy from './playwright-policy.cjs'
import { customerCopy } from './mac-customer-mode.mjs'
import * as checks from './mac-prepared-checks.mjs'
import { fixture } from './mac-prepared-checks.test.mjs'

const { preflight, host, paths, node, headless, p, trusted, io, records, rows, build, uid, base, helper } =
  fixture
const { root } = preflight
const { pins } = trusted
const tools = JSON.parse(trusted.witness).tools
const customer = ['--origin-customer=' + pins.buildSHA]
const ordinary = ['--origin-screens=' + pins.buildSHA]
const direct = ['--screen=mark']
const source = file => readFileSync(new URL(file + '.mjs', import.meta.url), 'utf8')
const after = (text, marker) => {
  assert.equal(text.split(marker).length, 2)
  return text.slice(text.indexOf(marker))
}
const evaluate = (code, ports) =>
  compileFunction("'use strict'\n" + code, Object.keys(ports))(...Object.values(ports))

// Retain the real host, build, inventory, group and witness comparisons.
// Replace all filesystem access below the read-only adapter.
const live = after(source('mac-prepared-live'), 'function original(')
const handoff = after(source('mac-prepared-handoff'), 'let opened =')
const open =
  (live + '\n' + handoff).replaceAll('export function ', 'function ') + '\nreturn openPreparedCustomer'
const original = after(source('../../scripts/test-mac'), "assert.equal(process.platform, 'darwin')")
const staging = after(original, 'const plutil =').split('let complete = false')[0]
assert.ok(staging.includes('async function stageCopy()') && staging.includes('checkMacBackground(info)'))
const wrapper = original.replace(staging, '').replaceAll('await import(', 'await load(')
assert.deepEqual(customerCopy, { mode: 'deterministic' })
assert.ok(Object.isFrozen(customerCopy))
assert.doesNotMatch(wrapper + open, /\b(?:spawn|require|import|execFileSync)\s*\(/)

export async function exercise(test = {}) {
  const { args = customer, fault, at = 1, mode = 'retained' } = test
  const process = {
    ...host,
    ...test.platform,
    env: { ...host.env, ...test.env },
    cwd: () => root,
    argv: [node, root + '/scripts/test-mac.mjs', ...args],
    execPath: node,
    execArgv: [],
    versions: { node: tools.node },
    getuid: () => Number(uid),
    geteuid: () => Number(uid)
  }
  const seen = { actions: [], groups: [], confirmations: [], outputs: [], shells: 0, sources: 0 }
  const action = name => seen.actions.push(name)
  const changed = name => fault === name && (test.between ? seen.outputs : seen.groups).length >= at
  const disk = {
    ...io,
    stat(file) {
      if (file === base) return { isDirectory: () => true }
      if (file === headless) return { isFile: () => true, mode: 0o100755n }
      const stat = io.stat(file)
      if (changed(file)) stat.ino++
      return stat
    },
    trees(dir) {
      const measured = io.trees(dir)
      if (changed('helpers') && dir === paths.app) measured[1].tree = sha('different')
      if (changed('supply') && dir === p.electron) measured[1].tree = sha('different')
      if (changed('retail') && dir === p.app) measured[0].tree = sha('different')
      return measured
    }
  }
  const files = () => {
    seen.sources++
    return {
      ...build.files,
      ...(changed('driver') && { 'desktop/scripts/origin-probe.mjs': sha('different') })
    }
  }
  const read = file => {
    if (file.startsWith(p.customerEvidence + '/')) {
      if (changed('records')) throw Error('missing record')
      return records[path.basename(file)]
    }
    if (file === process.argv[1]) return io.recipe()
    if (changed('driver') && file.endsWith('/origin-probe.mjs')) return Buffer.from('different')
    return Buffer.from(path.relative('/example', file))
  }
  const locations = { ...p, evidence: '/evidence/base', dist: root + '/dist' }
  const reader = {
    takeCustomer() {
      action('take')
      return { ...trusted, tools, ...test.input }
    },
    confirm(phase, actual, observed, temp, index) {
      assert.deepEqual(actual, test.input?.pins ?? pins)
      assert.deepEqual(observed, tools)
      assert.equal(temp, paths.temp)
      seen.confirmations.push([phase, index])
      return !changed('lost')
    }
  }
  function load(name) {
    if (name === './origin-probe.mjs') return { commands }
    if (name === '../tests/lab/mac-customer-mode.mjs')
      return { customerCopy: mode === 'default' ? customerCopy : { mode } }
    if (name === '../tests/lab/mac-customer-reservation.mjs')
      return test.reservation ?? { customerCustody: () => (fault === 'absent' ? undefined : reader) }
    assert.equal(name, '../tests/lab/mac-prepared-handoff.mjs')
    action('open')
    const openPreparedCustomer = evaluate(open, {
      ...checks,
      same,
      sha,
      hashPattern,
      inputs,
      checkBuild,
      customerScratch,
      policy,
      process,
      root,
      repo: '/example',
      tmpdir: () => base,
      join: path.join,
      paths: () => ({ ...locations }),
      disk,
      read,
      sources: files,
      real: disk.real,
      stat: disk.stat,
      readdirSync: () => Object.keys(records),
      fileHash: file => (changed('tool') ? sha('different') : tools[path.basename(file)])
    })
    return { openPreparedCustomer }
  }
  // Preflight always uses its original argument parser, pins and verifyShell.
  const port = {
    ...preflight,
    paths: () => locations,
    lstatSync(file, options) {
      if (file === root + '/.tmp-native') return { isDirectory: () => true }
      if (file.startsWith(locations.dist + '/')) return { isFile: () => true }
      return preflight.lstatSync(file.replace(locations.evidence, p.customerEvidence), options)
    },
    fileHash(file) {
      if (file === locations.dist + '/main/review.mjs') return build.artifacts.review
      return io.hash(file.replace(locations.evidence, p.customerEvidence))
    },
    trees: dir => (dir === locations.dist ? [build.artifacts.dist] : io.trees(dir))
  }
  const ports = {
    assert,
    process,
    root,
    packageInfo: { version: build.version },
    output: '/release',
    basename: path.basename,
    dirname: path.dirname,
    join: path.join,
    tmpdir: () => base,
    realpathSync: io.real,
    screenArgs,
    customerScratch,
    load,
    preflightScreens(...args) {
      action('preflight')
      const plan = preflightScreens(...args, port)
      if (!plan) return
      return {
        ...plan,
        verifyShell(env) {
          seen.shells++
          plan.verifyShell(env)
        }
      }
    },
    mkdtempSync() {
      action('create')
      return paths.temp
    },
    stageCopy() {
      action('stage')
    },
    rmSync() {
      action('remove')
    },
    copy: assert.fail,
    spawnSync(exe, vector, options) {
      assert.equal(exe, node)
      assert.equal(options.stdio, 'inherit')
      assert.equal(options.cwd, root)
      assert.equal(options.env.AG_QA_ELECTRON, paths.shell)
      seen.groups.push(vector)
      if (changed('throw')) throw Error('no result')
      return { status: changed('exit') ? 1 : 0, signal: null }
    },
    checkScreenOutput(name, folder) {
      assert.equal(folder, path.join(root, args === customer ? customerScratch : '.tmp-native'))
      seen.outputs.push(name)
      if (changed('output')) throw Error('output refused')
    }
  }
  // Only this in-memory module substitution selects retained mode. No production
  // argument, environment setting, import hook or file can select it.
  const run = evaluate('return async () => {\n' + wrapper + '\n}', ports)
  if (test.error) await assert.rejects(run, test.error, fault)
  else await run()
  return seen
}

const all = await exercise()
assert.deepEqual(all.actions, ['preflight', 'open', 'take'])
assert.deepEqual(all.groups, rows)
assert.deepEqual(
  all.outputs,
  screenChecks.map(row => row.name)
)
assert.equal(all.shells, 44)
assert.equal(all.sources, 23)
assert.deepEqual(all.confirmations, [
  ['intake', undefined],
  ...rows.flatMap((_, i) => [
    ['before', i],
    ['after', i]
  ])
])

let refused = 0
async function stop(test, count = 0, error = /HOLD/) {
  const seen = await exercise({ ...test, error })
  assert.equal(seen.groups.length, count)
  assert.ok(seen.actions.every(name => ['preflight', 'open', 'take'].includes(name)))
  refused++
  return seen
}
await stop({ mode: 'unknown' })
await stop({ fault: 'absent' })
await stop({ fault: 'lost', at: 0 })
for (const field of ['instance', 'manifest', 'witness', 'pins', 'tools'])
  await stop({ input: { [field]: undefined } })
await stop({ input: { instance: { ...trusted.instance, temp: base + '/ag-capture-Ab1234' } } })
await stop({ input: { pins: { ...pins, helperTreeSHA: sha('stale') } } })
for (const fault of [paths.temp, paths.app, helper, 'helpers']) await stop({ fault, at: 0 })
for (const fault of [
  paths.temp,
  paths.home,
  paths.app,
  paths.shell,
  paths.plist,
  helper,
  'helpers',
  'supply',
  'retail',
  'lost',
  'records',
  'tool',
  'throw',
  'exit',
  'driver'
]) {
  const seen = await stop({ fault }, 1)
  assert.deepEqual(seen.outputs, [])
  if (['throw', 'exit'].includes(fault)) assert.deepEqual(seen.confirmations.at(-1), ['after', 0])
}
for (const fault of ['driver', 'helpers', 'lost', paths.app]) {
  const seen = await stop({ fault, between: true }, 1)
  assert.deepEqual(seen.outputs, [screenChecks[0].name])
}
await stop({ fault: 'helpers', at: 11 }, 11)
await stop({ fault: 'output' }, 1, /output refused/)

for (const [args, error] of [
  [[], /Missing external screen build pin/],
  [['--voice'], /standalone non-screen/],
  [[...customer, '--voice'], /Invalid screen origin/],
  [[...direct, '--voice'], /non-screen Mac Playwright/]
]) {
  const env = args.length ? { AG_SCREEN_BUILD_SHA256: pins.buildSHA } : {}
  assert.deepEqual((await stop({ args, env }, 0, error)).actions, ['preflight'])
}
await stop({ env: { AG_SCREEN_BUILD_SHA256: pins.buildSHA }, args: [] }, 0, /non-screen Mac Playwright/)
for (const key of ['AG_SCREEN_MAC_SHA256', 'AG_SCREEN_PLIST_SHA256']) {
  const seen = await stop({ env: { [key]: undefined } }, 0, /Missing external post-sign/)
  assert.deepEqual(seen.actions, ['preflight'])
}
const windows = { platform: 'win32', arch: 'x64' }
assert.deepEqual((await stop({ platform: windows }, 0, assert.AssertionError)).actions, [])
assert.throws(
  () => preflightScreens({ ...windows, env: {} }, build.version, customer, {}),
  /Windows window artwork/
)

for (const [args, mode] of [
  [customer, 'default'],
  [ordinary, 'default'],
  [direct, 'default'],
  [ordinary, 'retained'],
  [direct, 'retained']
]) {
  const env = { AG_SCREEN_BUILD_SHA256: pins.buildSHA, AG_MAC_RETAINED: '1' }
  const seen = await exercise({ args, mode, env, fault: 'absent' })
  assert.deepEqual(seen.actions, ['preflight', 'create', 'stage', 'remove'])
  const expected =
    args === direct
      ? [['tests/lab/electron-native.mjs', ...screenArgs('mark')]]
      : commands(pins.buildSHA, args === customer)
  assert.deepEqual(seen.groups, expected)
  assert.equal(seen.shells, expected.length * 2)
  assert.equal(seen.outputs.length, expected.length)
}
console.log(
  JSON.stringify({
    memoryOnly: true,
    groups: all.groups.length,
    confirmations: all.confirmations.length,
    sourceChecks: all.sources,
    shellChecks: all.shells,
    refused,
    unchangedRoutes: 5
  })
)
