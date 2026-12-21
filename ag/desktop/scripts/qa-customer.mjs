// Strict, additional packaged screen contract. Never infer this mode from a
// receipt, an output folder or the presence of one --asar argument.
import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname, join } from 'node:path'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import peer from '../tests/lab/customer-peer.cjs'
import { assertPackagedReceipt } from './evidence-tier.mjs'

// Only the evidence driver observes launches. The guarded launcher stays frozen.
export const screenWitness = new AsyncLocalStorage()
export const customerMode = 'customer-asar/1'
export const customerEntry = 'app.asar/main/index.mjs'
export const customerScratch = '.tmp-native-customer'
export const profileHash = data => createHash('sha256').update(data).digest('hex')

// Pin the actual synthetic wire sequence, including both graph delegations,
// dismissal and answer continuations. Title requests may run concurrently.
const prompts = {
  lifecycle: ['questions', 'questions', 'after', 'dismiss', 'dismiss', 'lost', 'rejected', 'hanging', 'done'],
  automatic: [
    'intro',
    'autoAbort',
    'autoAbort',
    'resumed',
    'autoAnswer',
    'autoAnswer',
    'autoAnswer',
    'complete'
  ],
  disconnected: ['baseline', 'receipt', 'accepted', 'next'],
  graph: [],
  status: ['finished', 'broken', 'working', 'pending'],
  branding: ['remember'],
  mark: [],
  models: ['saved', 'resumed', 'pending'],
  approvals: [],
  appearance: [],
  indicators: ['sample', 'percent', 'hold']
}
export function needsChat(name) {
  assert.ok(Object.hasOwn(prompts, name), 'Unapproved customer screen')
  return prompts[name].length > 0
}

export function checkCall(name, c) {
  assert.ok(needsChat(name) && prompts[name].includes(c.tag), 'Unexpected synthetic prompt')
  assert.equal(typeof c.title, 'boolean')
  assert.equal(typeof c.afterTool, 'boolean')
  assert.equal(typeof c.foreground, 'boolean')
  if (c.title) {
    const sessions = name === 'status' ? ['finished', 'broken', 'working'] : [prompts[name][0]]
    assert.ok(sessions.includes(c.tag) && !c.afterTool, 'Unexpected title request')
  }
  if (name === 'models') assert.equal(c.model, c.tag === 'pending' ? 'gpt-6.1-sol' : 'custom-max')
  else if (name === 'automatic' && ['autoAbort', 'autoAnswer'].includes(c.tag) && !c.foreground)
    assert.equal(c.model, 'gpt-contract')
  else assert.equal(c.model, 'claude-contract')
}

export function screenOptions(args, name) {
  needsChat(name)
  const expected = ['--english', '--customer', '--asar']
  if (name === 'approvals') expected.push('--frame-scale=1')
  assert.deepEqual(args, [...expected, '--screen=' + name], 'Unsafe customer screen options')
}

export function inspectProfile({ env, args }, scratch, mac, name, previous) {
  const home = env.HOME
  assert.equal(realpathSync(scratch), scratch)
  assert.equal(realpathSync(home), home)
  assert.equal(dirname(home), scratch)
  assert.match(basename(home), /^ag-shell-[a-zA-Z0-9]{6}$/)
  const data = join(home, 'AG Desktop')
  for (const path of [home, data, join(home, 'Documents E')]) {
    assert.ok(lstatSync(path).isDirectory())
    assert.equal(realpathSync(path), path)
  }
  if (previous === 0) assert.equal(readdirSync(data).length, 0, 'Pre-existing customer data')
  assert.equal(env.AG_TEST_LOADING, name === 'appearance' && previous >= 2 ? '1' : undefined)
  for (const key of ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'AG_SHIPPED', 'AG_TEST_BEFORE_NAME'])
    assert.equal(env[key], undefined)
  for (const key of ['USERPROFILE', 'TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA']) assert.equal(env[key], home)
  if (mac) {
    assert.equal(env.CFFIXED_USER_HOME, home)
    assert.equal(env.TMPDIR, home + '/')
    assert.ok(args.includes('--use-mock-keychain'))
  }
  assert.ok(peer.localOrigin(env.AG_REVIEW_ORIGIN))
  assert.equal(args.at(-1), join(home, 'main.cjs'))
  assert.ok(lstatSync(args.at(-1)).isFile())
  assert.deepEqual(
    args.filter(v => v.startsWith('--user-data-dir')),
    ['--user-data-dir=' + data]
  )
  assert.ok(args.includes('--disable-background-networking'))
  const allowed = ['--user-data-dir=' + data, '--disable-background-networking']
  if (mac)
    allowed.push(
      '--noerrdialogs',
      '--use-mock-keychain',
      '--disable-breakpad',
      '--disable-crash-reporter',
      '--mute-audio',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows'
    )
  if (name === 'approvals') allowed.push('--force-device-scale-factor=1')
  assert.deepEqual(args, [...allowed, join(home, 'main.cjs')], 'Unexpected customer launch options')
  return profileHash(data)
}

export const launchCount = name => ({ appearance: 4, branding: 3, models: 3 })[name] ?? 2

export function checkShutdown(name, launches) {
  needsChat(name)
  assert.ok(Array.isArray(launches) && launches.length === launchCount(name), 'Wrong screen launch count')
  for (const [i, launch] of launches.entries())
    assert.deepEqual(launch.shutdown, { code: 0, signal: null, drained: true, hosts: i ? 1 : 0 })
}

// Bind every write to the launch that actually exercised that state.
export function launchFor(name, file) {
  if (file.endsWith('.json')) return launchCount(name)
  if (name === 'appearance') {
    if (file.endsWith('-login-light.png')) return 1
    if (file.endsWith('-login-dark.png')) return 2
    if (file.endsWith('-loading-light.png')) return 3
    if (file.endsWith('-loading-dark.png')) return 4
    return file.includes('-light') ? 2 : 3
  }
  if (name === 'branding' && file.endsWith('-previous.png')) return 2
  return launchCount(name)
}

export function checkTurns(name, calls) {
  const chat = needsChat(name)
  if (!chat) return assert.deepEqual(calls, [])
  for (const c of calls) checkCall(name, c)
  const titles = calls.filter(c => c.title).map(c => c.tag)
  assert.equal(new Set(titles).size, titles.length, 'Repeated title request')
  const turns = calls.filter(c => !c.title)
  const tags = turns.map(c => c.tag)
  assert.deepEqual(tags, prompts[name])
  const afterTool = turns.flatMap((c, i) => (c.afterTool ? [i] : []))
  assert.deepEqual(afterTool, name === 'automatic' ? [6] : name === 'lifecycle' ? [1, 4] : [])
  if (name === 'automatic') {
    assert.deepEqual(
      [1, 2, 4, 5, 6].map(i => turns[i].foreground),
      [false, true, false, true, true]
    )
  }
}

export function checkCustomerReceipt(report, run, build) {
  assertPackagedReceipt(report)
  const { name, calls, customer } = report
  const a = build.artifacts
  assert.equal(name, run.name)
  assert.equal(run.mode, customerMode)
  assert.equal(run.entry, customerEntry)
  assert.match(run.buildSHA, /^[a-f0-9]{64}$/)
  assert.match(run.profileSHA, /^[a-f0-9]{64}$/)
  assert.deepEqual(run.runtime, a.runtime)
  assert.match(run.runtime.tree, /^[a-f0-9]{64}$/)
  checkShutdown(name, run.launches)
  const { observations, requests } = customer
  assert.deepEqual(customer, {
    mode: customerMode,
    entry: customerEntry,
    buildSHA: run.buildSHA,
    profileSHA: run.profileSHA,
    freshProfile: true,
    observations,
    requests
  })
  assert.equal(observations.length, run.launches.length)
  let chats = 0
  for (const [i, launch] of run.launches.entries()) {
    assert.equal(launch.entrySHA, a.asar)
    assert.equal(launch.profileSHA, run.profileSHA)
    assert.equal(launch.bootstrap, run.launches[0].bootstrap)
    const { traffic } = observations[i]
    const consent = Number(i === 1)
    assert.ok(Number.isSafeInteger(traffic.chat) && traffic.chat >= 0)
    if (i === 0 || !needsChat(name)) assert.equal(traffic.chat, 0)
    chats += traffic.chat
    assert.deepEqual(observations[i], {
      packaged: true,
      exactPage: true,
      inspector: false,
      identity: 'AG Desktop',
      contained: true,
      isolated: true,
      mainSHA: a.customer,
      nodeSHA: a.node,
      graphApprovals: name === 'automatic' && i === 1 ? 2 : 0,
      traffic: { consent, callback: consent, exchanges: consent, refused: 0, chat: traffic.chat }
    })
  }
  checkTurns(name, calls)
  assert.equal(chats, calls.length)
  assert.ok(requests.capabilities >= 1 && requests.models >= 1 && requests.usage >= 1)
  assert.ok(Object.values(requests).every(Number.isSafeInteger))
  assert.deepEqual(requests, {
    capabilities: requests.capabilities,
    token: 1,
    models: requests.models,
    usage: requests.usage,
    chat: chats,
    refused: 0
  })
  if (name === 'models') {
    assert.ok(requests.models >= 9)
    assert.ok(observations[1].traffic.chat >= 1 && observations[2].traffic.chat >= 2)
  }
  if (name === 'branding') assert.equal(observations[2].traffic.chat, 0)
  if (name === 'appearance') assert.equal(report.result.platform, report.platform)
}
