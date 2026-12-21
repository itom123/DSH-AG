// Single process. Only authenticated synthetic bytes and memory ports.
// No real descriptors, supervisor, preparation, process inspection or launch.
import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { posix as path } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { compileFunction } from 'node:vm'
import { deserialize, serialize } from 'node:v8'
import { hashPattern, sha } from '../../scripts/origin-inputs.mjs'
import { coverage } from '../../scripts/origin-probe.mjs'
import { customerScratch } from '../../scripts/qa-customer.mjs'
import { screenChecks, screenFrames } from '../../scripts/qa-screens.mjs'
import { checkScreenObserver } from './screen-launch.mjs'
import policy from './playwright-policy.cjs'
import * as checks from './mac-prepared-checks.mjs'
import { customerCopy } from './mac-customer-mode.mjs'
import { holdCustomer, reserveCustomer } from './mac-customer-reservation.mjs'
import { fixture } from './mac-prepared-checks.test.mjs'
import { exercise } from './mac-prepared-dispatch.test.mjs'

const {
  trusted,
  io,
  base,
  uid,
  host,
  preflight: { root },
  node,
  records,
  build,
  paths,
  p,
  rows
} = fixture
const { pins, instance } = trusted
const tools = JSON.parse(trusted.witness).tools
const manifest = JSON.parse(trusted.manifest)
const customer = '--origin-customer=' + pins.buildSHA
const observation = { ...trusted, tools }
const inventorySHA = sha(
  JSON.stringify(
    [instance.attempt, instance.witnessSHA, instance.temp, instance.root, instance.home, instance.members],
    (_, v) => (typeof v === 'bigint' ? String(v) : v)
  )
)
const approval = { pins, inventorySHA }
const key = crypto.generateKeyPairSync('x25519')
const publicKey = key.publicKey.export({ format: 'jwk' }).x
const source = name => readFileSync(new URL(name + '.mjs', import.meta.url), 'utf8')
const evaluate = (text, ports) =>
  compileFunction("'use strict'\n" + text, Object.keys(ports))(...Object.values(ports))
const moduleText = source('mac-customer-reservation')
const client = moduleText
  .slice(moduleText.indexOf('const domain ='))
  .replaceAll('export function ', 'function ')
assert.doesNotMatch(client, /\b(?:spawn|require|import|execFileSync)\s*\(/)
assert.throws(() => reserveCustomer(manifest, pins.manifestSHA, pins.buildSHA), /HOLD/)

// Evaluate the unmodified capture ordering and original customerFolder.
// Only adapt the synchronous process call to await the detached wrapper VM.
const coordinator = source('../../scripts/qa-origin')
function section(from, to) {
  const start = coordinator.indexOf(from)
  const end = coordinator.indexOf(to, start)
  assert.ok(start >= 0 && end > start)
  return coordinator.slice(start, end)
}
const run = section('function run(exe', 'function writeTimes').replace('spawnSync(', 'await spawnSync(')
const capture = section('export function customerFolder', 'async function verify(')
  .replace('export function', 'function')
  .replaceAll('await import(', 'await load(')
  .replaceAll('run(process.execPath', 'await run(process.execPath')
assert.doesNotMatch(capture, /\b(?:spawn|import|require)\s*\(/)

let refused = 0
const phases = [
  'reserve',
  'arm',
  'ready',
  'take',
  'intake',
  ...rows.flatMap((_, i) => ['before' + i, 'after' + i]),
  'finish'
]

async function attempt(test = {}) {
  const { fault, at = 'reserve', mode = 'retained', full = true } = test
  const log = { phases: [], events: [], folders: [], requests: [], frames: [], used: [], launches: 0 }
  const event = s => log.events.push(s)
  const operator = {
    disk: io,
    uid,
    base,
    records,
    spend(actual, inventory) {
      assert.deepEqual(actual, pins)
      assert.equal(inventory, inventorySHA)
      if (fault === 'spent' || test.spent?.has(actual.attempt)) return false
      test.spent?.add(actual.attempt)
      return true
    },
    confirm(phase, actual, observed, temp, index) {
      assert.deepEqual([actual, observed, temp], [pins, tools, paths.temp])
      const name = phase + (index ?? '')
      log.phases.push(name)
      event(name)
      if (name === at && fault === 'lost') return false
      if (name === at && fault === 'async') return Promise.resolve(true)
      return true
    }
  }
  const changed = test.observation ?? observation
  let age = 0n
  const hold =
    fault === 'expired'
      ? evaluate(client + '\nreturn holdCustomer', {
          ...crypto,
          ...checks,
          serialize,
          deserialize,
          same,
          sha,
          hashPattern,
          process: { hrtime: { bigint: () => age } }
        })
      : holdCustomer
  const server = hold(approval, changed, key.privateKey, operator)
  const control = { channel: 'control' },
    delivery = { channel: 'delivery' },
    ticket = { channel: 'ticket' }
  let tick = 0n
  function port(wrapper) {
    const argv = wrapper
      ? [node, root + '/scripts/test-mac.mjs', customer]
      : [
          node,
          root + '/scripts/qa-origin.mjs',
          'capture-customer',
          'manifest',
          pins.manifestSHA,
          pins.buildSHA
        ]
    const process = {
      ...host,
      argv,
      execPath: node,
      execArgv: [],
      versions: { node: tools.node },
      cwd: () => root,
      hrtime: { bigint: () => tick },
      ...(wrapper ? test.wrapper : test.coordinator)
    }
    const fds = new Map(
      wrapper
        ? [
            [3, delivery],
            [4, ticket]
          ]
        : [
            [3, control],
            [4, delivery],
            [5, ticket],
            [6, ticket]
          ]
    )
    const adapter = {
      protect(fd) {
        log.used.push([wrapper, fd])
        return fds.has(fd) && !(fault === 'unguarded' && fd === 4)
      },
      pair: () => (fault === 'alias' ? [5, 5] : [5, 6])
    }
    const choice =
      mode === 'default'
        ? customerCopy
        : {
            mode,
            publicKey:
              fault === 'wrong-key'
                ? crypto.generateKeyPairSync('x25519').publicKey.export({ format: 'jwk' }).x
                : publicKey,
            adapter: fault === 'missing' ? undefined : adapter
          }
    function writeSync(fd, data, offset, length) {
      const ep = fds.get(fd)
      const n = Math.min(57, length)
      const part = data.subarray(offset, offset + n)
      if (fault === 'write-block' && ep === control) {
        tick += 31000000000n
        throw Object.assign(Error(), { code: 'EAGAIN' })
      }
      ep.sent = Buffer.concat([ep.sent ?? Buffer.alloc(0), part])
      if (ep === ticket) {
        ep.reply = Buffer.from(ep.sent)
        if (fault === 'ticket' && ep.sent.length === 64) ep.reply[63] ^= 1
        if (fault === 'swap-id') ep.reply[0] ^= 1
        return n
      }
      if (ep.sent.length < 4 || ep.sent.length < ep.sent.readUInt32BE() + 4) return n
      assert.equal(ep.sent.length, ep.sent.readUInt32BE() + 4)
      const req = ep.sent.subarray(4)
      ep.sent = undefined
      const [, , phase, index] = JSON.parse(req)
      const name = phase + (index ?? '')
      log.requests.push(req)
      const inject = name === at
      if (inject && fault === 'expired') age += 121000000000n
      const message = inject && fault === 'reorder' ? log.requests[0] : req
      let reply = server(inject && fault === 'lane' ? 'wrong' : ep.channel, message)
      log.frames.push(Buffer.from(reply))
      if (inject) {
        if (fault === 'drop-delivery') delivery.closed = true
        if (fault === 'extra') reply = Buffer.concat([reply, reply])
        if (fault === 'silent') ep.blocked = true
        if (fault === 'truncate') {
          reply = reply.subarray(0, reply.length - 1)
          ep.closed = true
        }
        if (fault === 'oversize') reply.writeUInt32BE(0xffffffff)
        if (fault === 'flip') reply[reply.length - 1] ^= 1
        if (fault === 'old') reply = test.old ?? log.frames[0]
        if (fault === 'broken') throw Error('closed')
        if (fault === 'late') tick += 31000000000n
      }
      ep.reply = reply
      return n
    }
    function readSync(fd, dest, offset, length) {
      const ep = fds.get(fd)
      if (ep.blocked) {
        tick += 31000000000n
        throw Object.assign(Error(), { code: 'EAGAIN' })
      }
      if (!ep.reply?.length && ep !== ticket && !ep.closed) throw Object.assign(Error(), { code: 'EAGAIN' })
      const n = Math.min(89, length, ep.reply.length)
      ep.reply.copy(dest, offset, 0, n)
      ep.reply = ep.reply.subarray(n)
      return n
    }
    const reservation = evaluate(client + '\nreturn { reserveCustomer, customerCustody }', {
      ...crypto,
      ...checks,
      root,
      hashPattern,
      sha,
      policy,
      process,
      serialize,
      deserialize,
      same,
      customerCopy: choice,
      readSync,
      writeSync,
      closeSync: fd => assert.ok(fds.delete(fd))
    })
    return { process, choice, reservation }
  }

  const { process, choice, reservation } = port(false)
  const locations = { ...p, evidence: '/evidence/base' }
  const scratch = root + '/' + (full ? customerScratch : '.tmp-native')
  const keyName = test.win ? 'win' : 'mac'
  if (test.win) process.platform = 'win32'
  const launch = async (exe, args, opts) => {
    log.launches++
    event('wrapper')
    assert.equal(exe, node)
    assert.equal(opts.cwd, root)
    assert.equal(opts.env, process.env)
    assert.deepEqual(args, ['scripts/test-mac.mjs', full ? customer : '--origin-screens=' + pins.buildSHA])
    if (!full || mode === 'default') assert.equal(opts.stdio, 'inherit')
    else {
      assert.deepEqual(opts.stdio, ['inherit', 'inherit', 'inherit', 4, 6])
      assert.ok(Object.isFrozen(opts.stdio))
      if (fault === 'skip') return { status: 0 }
      if (fault === 'launch') return { status: 1 }
      const child = port(true)
      log.child = child.reservation
      log.seen = await exercise({ reservation: log.child, fault: test.dispatch })
    }
    return { status: 0 }
  }
  const gate = evaluate('async ' + run + '\n' + capture + '\nreturn capture', {
    assert,
    process,
    root,
    screenChecks,
    screenFrames,
    checkScreenObserver,
    coverage,
    host: () => keyName,
    paths: () => locations,
    join: path.join,
    work: () => scratch,
    realpathSync: f => f,
    existsSync: () => fault === 'scratch',
    mkdirSync(file) {
      if (fault === 'folder' || log.folders.includes(file)) throw Error('existing folder')
      log.folders.push(file)
      event(file)
    },
    pinned: file => (file.endsWith('build.json') ? build : {}),
    readdirSync: () => Object.keys(records),
    save(file) {
      if (file.endsWith('source.json')) event('save')
      return file.endsWith('begin.json') ? build.beginSHA : pins.buildSHA
    },
    live() {
      event('live')
      if (fault === 'live') throw Error('live')
    },
    load(name) {
      if (name === '../tests/lab/mac-customer-mode.mjs') return { customerCopy: choice }
      assert.equal(name, '../tests/lab/mac-customer-reservation.mjs')
      return reservation
    },
    spawnSync: launch,
    now: () => 1,
    time: () => 1,
    json: () => ({}),
    checkRun: () => 1,
    checkRoster: () => event('roster'),
    checkEvidence: () => event('reread'),
    identity: () => ({}),
    target: () => ({})
  })
  const call = () => gate(test.manifest ?? manifest, pins.manifestSHA, pins.buildSHA, full)
  if (test.error) {
    await assert.rejects(call, test.error)
    refused++
  } else assert.equal((await call()).receipts, 11)
  if (log.requests.length) {
    assert.throws(() => server('control', log.requests[0]), /HOLD/)
    assert.throws(() => reservation.reserveCustomer(manifest, pins.manifestSHA, pins.buildSHA), /HOLD/)
  }
  if (log.child) assert.throws(() => log.child.customerCustody().takeCustomer(), /HOLD/)
  return log
}

const spent = new Set()
const ok = await attempt({ spent })
assert.deepEqual(ok.phases, phases)
assert.deepEqual(ok.events, [
  'live',
  'reserve',
  'arm',
  'ready',
  p.customerEvidence,
  root + '/' + customerScratch,
  'wrapper',
  ...phases.slice(3),
  'live',
  'roster',
  'save',
  'reread'
])
assert.deepEqual(ok.seen.groups, rows)
assert.deepEqual(ok.seen.actions, ['preflight', 'open'])
assert.deepEqual(
  ok.seen.outputs,
  screenChecks.map(row => row.name)
)
assert.equal(ok.seen.shells, 44)
assert.equal(ok.seen.sources, 23)
assert.equal(ok.launches, 1)
assert.equal(new Set(ok.requests.map(req => JSON.parse(req)[1])).size, phases.length)
assert.deepEqual(ok.used, [
  [false, 3],
  [false, 4],
  [false, 5],
  [false, 6],
  [true, 3],
  [true, 4]
])

async function before(test, error = /HOLD/) {
  const log = await attempt({ ...test, error })
  assert.deepEqual(log.folders, [])
  assert.equal(log.launches, 0)
}
await before({ spent })
await before({ win: true }, /Windows window artwork/)
await before({ mode: 'unknown' })
await before({ fault: 'live' }, /live/)
await before({ fault: 'scratch' }, /fresh capture/)
await before({ fault: 'old', old: ok.frames[0] })
await before({ fault: 'drop-delivery', at: 'ready' })
await before({ fault: 'reorder', at: 'arm' })
await before({ fault: 'expired', at: 'ready' })
await before({ fault: 'folder' }, /existing folder/)
for (const fault of ['missing', 'spent', 'wrong-key', 'unguarded', 'alias', 'write-block'])
  await before({ fault })
for (const at of phases.slice(0, 3))
  for (const fault of [
    'silent',
    'broken',
    'late',
    'truncate',
    'extra',
    'oversize',
    'flip',
    'lane',
    'lost',
    'async'
  ])
    await before({ fault, at })
for (const field of ['commit', 'tree']) await before({ manifest: { ...manifest, [field]: 'd'.repeat(40) } })
for (const field of [
  'AG_HEADLESS_SHELL',
  'AG_SCREEN_MAC_SHA256',
  'AG_SCREEN_PLIST_SHA256',
  'AG_SCREEN_BUILD_SHA256'
])
  await before({ coordinator: { env: { ...host.env, [field]: sha('other') } } })
for (const coordinator of [{ execArgv: ['unreviewed'] }, { cwd: () => '/' }, { argv: [node, 'other'] }])
  await before({ coordinator })
for (const field of ['manifest', 'witness'])
  await before({ observation: { ...observation, [field]: Buffer.from('other') } })
await before({ observation: { ...observation, tools: { ...tools, ditto: sha('other') } } })

for (const item of ['set', 'attempt', 'commit', 'tree', 'manifestSHA', 'buildSHA', 'witnessSHA']) {
  assert.throws(
    () =>
      holdCustomer({ ...approval, pins: { ...pins, [item]: sha(item) } }, observation, key.privateKey, {}),
    /HOLD/
  )
  refused++
}
for (const field of ['root', 'home', 'members', 'temp', 'attempt', 'witnessSHA']) {
  const copy = structuredClone(instance)
  if (field === 'members') copy.members.at(-1)[2]++
  else if (['root', 'home'].includes(field)) copy[field][1]++
  else copy[field] += 'x'
  assert.throws(() => holdCustomer(approval, { ...observation, instance: copy }, key.privateKey, {}), /HOLD/)
  refused++
}
for (const test of [
  ...['ticket', 'swap-id', 'skip', 'launch'].map(fault => ({ fault })),
  { fault: 'expired', at: 'take' },
  ...['take', 'intake', 'before0', 'after0', 'before1', 'after10', 'finish'].flatMap(at =>
    ['old', 'silent', 'flip', 'lost', 'reorder'].map(fault => ({ at, fault }))
  ),
  { wrapper: { execArgv: ['other'] } },
  { wrapper: { argv: [node, 'wrong', customer] } },
  { wrapper: { argv: [node, root + '/scripts/test-mac.mjs', customer, '--voice'] } },
  { wrapper: { argv: [node, root + '/scripts/test-mac.mjs', '--origin-customer=' + sha('other')] } },
  { wrapper: { env: { ...host.env, AG_SCREEN_MAC_SHA256: sha('wrong') } } },
  { dispatch: 'exit' },
  { dispatch: 'output' },
  { dispatch: 'helpers' }
]) {
  const once = new Set()
  const result = await attempt({ ...test, spent: once, error: /HOLD|Command failed|output refused/ })
  assert.deepEqual(result.folders, ok.folders)
  assert.deepEqual(once, spent)
  assert.equal(result.launches, 1)
  assert.ok(!result.events.includes('save'))
  if (test.wrapper || ['ticket', 'swap-id'].includes(test.fault)) assert.ok(!result.phases.includes('take'))
  if (test.fault === 'launch' || test.fault === 'ticket') await before({ spent: once })
}
for (const test of [{ mode: 'default' }, { mode: 'default', full: false }, { full: false }]) {
  const result = await attempt(test)
  assert.equal(result.launches, 1)
  assert.deepEqual(result.used, [])
  assert.deepEqual(result.phases, [])
}

// Drive the existing verify, pair and action parser without any files. Only
// the named gates are memory ports. This is not an image or transfer verdict.
async function pair(full, fault) {
  const process = {}
  const expected = full ? 'customer' : 'ordinary'
  const sides = []
  const cli = evaluate(section('async function verify(', 'if (import.meta.main)') + '\nreturn main', {
    assert,
    process,
    sha,
    coverage,
    join: path.join,
    realpathSync: f => f,
    host: () => (fault === 'host' ? 'mac' : 'win'),
    manifestAt: () => manifest,
    paths: key => ({ evidence: key + '/ordinary', customerEvidence: key + '/customer' }),
    pinned(file, digest) {
      const [key, set, name] = file.split('/')
      assert.equal(set, expected)
      if (name === 'source.json') {
        assert.equal(digest, sha(key + set))
        return { buildSHA: sha(key), runs: [{ name: 'row', files: { 'row.json': { sha256: sha(key) } } }] }
      }
      assert.equal(digest, sha(key))
      return {
        id: fault === 'id' ? 'same' : key,
        artifacts: {
          executable: fault === 'exe' ? 'same' : sha(key),
          clients: fault === 'clients' ? sha(key) : sha('clients'),
          transfer: sha('package')
        }
      }
    },
    checkEvidence(key, p, source, build, m, pin, pngs, transferred, selected) {
      assert.equal(selected, full)
      assert.equal(transferred, key === 'mac')
      sides.push([key, p.evidence])
    },
    live: () => sides.push('live'),
    macTransfer: () => (fault === 'transfer' ? sha('changed') : sha('package')),
    readSide: key => ({
      captures: new Map([['row', { receipt: { bytes: Buffer.from(fault === 'changed' ? 'other' : key) } }]])
    }),
    crossScreens(input) {
      assert.equal(!!input.customerBuilds, full)
      return { verdict: fault === 'mismatch' ? 'mismatch' : 'match' }
    }
  })
  const mac = fault === 'mixed' ? 'ordinary' : expected
  const result = await cli([
    full ? 'pair-customer' : 'pair',
    'manifest',
    pins.manifestSHA,
    sha('win' + expected),
    sha('mac' + mac)
  ])
  assert.deepEqual(sides, [['win', 'win/' + expected], 'live', ['mac', 'mac/' + expected]])
  assert.equal(process.exitCode, fault === 'mismatch' ? 1 : undefined)
  assert.equal(result.allCustomer, full && fault !== 'mismatch')
}
await pair(false)
await pair(true)
await pair(true, 'mismatch')
for (const fault of ['host', 'mixed', 'id', 'exe', 'clients', 'transfer', 'changed']) {
  await assert.rejects(() => pair(true, fault), assert.AssertionError)
  refused++
}
console.log(
  JSON.stringify({
    syntheticCustody: true,
    requests: phases.length,
    takes: ok.phases.filter(p => p === 'take').length,
    groups: rows.length,
    shells: ok.seen.shells,
    sources: ok.seen.sources,
    pairCases: 10,
    refused
  })
)
