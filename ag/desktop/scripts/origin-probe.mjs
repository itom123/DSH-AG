// Opt-in, one short-lived Node process per screen. Bind the packaged bytes
// and the writes made during each disposable lab run.
import assert from 'node:assert/strict'
import { existsSync, lstatSync, promises, readFileSync, realpathSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path, { basename, dirname, join } from 'node:path'
import { platformSettings } from '../tests/lab/screen-launch.mjs'
import { pathToFileURL } from 'node:url'
import { screenArgs, screenChecks, screenFrames, screenReceipt } from './qa-screens.mjs'
import { fileHash, hashPattern, json, paths, pinned, root, save, sha, trees } from './origin-inputs.mjs'
import {
  customerEntry,
  customerMode,
  customerScratch,
  checkShutdown,
  inspectProfile,
  screenWitness,
  screenOptions
} from './qa-customer.mjs'

export const customerScreens = ['mark', 'approvals', 'appearance', 'indicators']
export const reviewOnly = screenChecks.map(r => r.name).filter(name => !customerScreens.includes(name))
export const now = () => new Date().toISOString()
export const names = row => [...screenFrames(row).map(name => name + '.png'), screenReceipt(row) + '.json']

export function coverage(full = false) {
  assert.equal(typeof full, 'boolean')
  if (!full) return { customerScreens, reviewOnly, allCustomer: false }
  const roster = screenChecks.map(r => r.name)
  assert.equal(roster.length, 11)
  assert.equal(new Set(roster).size, 11)
  assert.equal(screenChecks.flatMap(screenFrames).length, 111)
  assert.equal(new Set(screenChecks.flatMap(names)).size, 122)
  return { mode: customerMode, customerScreens: roster, reviewOnly: [], allCustomer: true }
}
export function plan(row, full = false) {
  const args = screenArgs(row.name)
  const customer = coverage(full).customerScreens.includes(row.name)
  if (customer && !row.customer) args.splice(1, 0, '--customer', '--asar')
  assert.equal(args.includes('--customer'), customer)
  assert.equal(args.includes('--asar'), customer)
  if (full) screenOptions(args, row.name)
  return {
    name: row.name,
    args,
    entry: customer ? customerEntry : 'dist/main/review.mjs',
    ...(full && { mode: customerMode })
  }
}
export function commands(buildSHA, full = false) {
  assert.match(buildSHA, hashPattern)
  const pin = full ? '--origin-customer=' + buildSHA : buildSHA
  return screenChecks.map(row => ['scripts/origin-probe.mjs', pin, ...plan(row, full).args])
}

export function inspectLaunch(options, p, customer, shell) {
  const { env, executablePath, args } = options
  assert.equal(executablePath, shell, 'Unexpected QA shell')
  assert.equal(env.AG_TEST_BEFORE_NAME, undefined)
  assert.equal(env.AG_SHIPPED, customer ? undefined : p.runtime)
  const boot = args.at(-1)
  assert.equal(basename(boot), 'main.cjs')
  const script = readFileSync(boot, 'utf8')
  const entry = customer ? join(p.asar, 'main/index.mjs') : join(p.dist, 'main/review.mjs')
  const url = JSON.stringify(pathToFileURL(entry).href)
  assert.ok(
    script.trimEnd().endsWith('import(process.env.AG_TEST_BEFORE_NAME?null:' + url + ')'),
    'Wrong entry'
  )
  assert.ok(script.includes('const productionEntry=' + customer + '\n'), 'Wrong entry mode')
  if (customer) {
    const value = JSON.stringify(dirname(p.runtime))
    assert.ok(
      script.includes("if(true){\n  Object.defineProperty(process,'resourcesPath',{value:" + value + '})'),
      'Wrong customer resources'
    )
  }
  return sha(script)
}

// The lab uses node:fs/promises.writeFile for the allowed
// captures. Ignore everything else. An unobserved write cannot become evidence.
export async function observeWrites(folder, allowed, run, launchNumber) {
  const files = {}
  const original = promises.writeFile
  for (const name of allowed) assert.ok(!existsSync(join(folder, name)), 'Pre-existing output: ' + name)
  promises.writeFile = async (path, bytes, ...options) => {
    if (typeof path !== 'string' || dirname(path) !== folder || !allowed.includes(basename(path)))
      return original(path, bytes, ...options)
    const name = basename(path)
    assert.ok(!Object.hasOwn(files, name) && !existsSync(path), 'Repeated output: ' + name)
    const hash = sha(bytes)
    const launch = launchNumber?.()
    await original(path, bytes, { flag: 'wx' })
    const stat = lstatSync(path)
    assert.ok(stat.isFile() && stat.nlink === 1)
    files[name] = {
      sha256: hash,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      written: now(),
      ...(launchNumber && { launch })
    }
  }
  syncBuiltinESMExports()
  try {
    await run()
    assert.deepEqual(Object.keys(files).sort(), [...allowed].sort(), 'Missing write witness')
    return files
  } finally {
    promises.writeFile = original
    syncBuiltinESMExports()
  }
}

async function probe() {
  const [pin, ...args] = process.argv.slice(2)
  const customerPin = /^--origin-customer=([a-f0-9]{64})$/.exec(pin)
  const full = Boolean(customerPin)
  const buildSHA = customerPin ? customerPin[1] : pin
  const row = screenChecks.find(r => args.includes('--screen=' + r.name))
  assert.ok(row)
  const spec = plan(row, full)
  assert.deepEqual(args, spec.args)
  const { platform, arch } = process
  const mac = platform === 'darwin'
  const key = mac ? 'mac' : 'win'
  const p = paths(key, json(join(root, 'package.json')).version)
  const build = pinned(join(full ? p.customerEvidence : p.evidence, 'build.json'), buildSHA)
  assert.deepEqual([platform, arch], [build.platform, build.arch])
  assert.equal(process.env.AG_SHIPPED, p.runtime)
  assert.equal(realpathSync(p.runtime), p.runtime)
  const scratch = join(root, full ? customerScratch : '.tmp-native')
  assert.equal(realpathSync(scratch), scratch)
  const { shell, shellSHA, plist, plistSHA } = platformSettings(
    platform,
    arch,
    process.env,
    root,
    scratch,
    path
  )
  assert.ok(realpathSync(shell) === shell && fileHash(shell) === shellSHA, 'Wrong QA shell')
  const customer = spec.args.includes('--asar')
  // The driver loads the frozen guard only after screen preflight.
  const launches = []
  const begin = now()
  const runtime = trees(p.runtime)[0]
  assert.deepEqual(runtime, build.artifacts.runtime, 'Screen runtime drift')
  const prepare = options => {
    assert.ok(!launches.length || launches.at(-1).shutdown, 'Unconfirmed previous launch')
    const bootstrap = inspectLaunch(options, p, customer, shell)
    const profileSHA = full && inspectProfile(options, scratch, mac, row.name, launches.length)
    const file = customer ? p.asar : join(p.dist, 'main/review.mjs')
    const entrySHA = fileHash(file)
    assert.equal(entrySHA, customer ? build.artifacts.asar : build.artifacts.review)
    return () => {
      const record = { bootstrap, entrySHA, at: now(), ...(full && { profileSHA }) }
      launches.push(record)
      return (shutdown, network) => {
        assert.equal(record.shutdown, undefined)
        record.shutdown = shutdown
        assert.ok(network, 'Missing screen transport evidence')
        record.network = network
      }
    }
  }
  prepare.pins = Object.freeze({ buildSHA, shellSHA, plistSHA, full, name: row.name, customer })
  const files = await observeWrites(
    scratch,
    names(row),
    async () => {
      await screenWitness.run(Object.freeze(prepare), () => import('../tests/lab/electron-native.mjs'))
      checkShutdown(row.name, launches)
      assert.ok(!process.exitCode, 'Native probe failed')
    },
    full ? () => launches.length : undefined
  )
  const end = now()
  assert.equal(fileHash(shell), shellSHA)
  if (mac) assert.equal(fileHash(plist), plistSHA)
  save(join(scratch, 'origin-' + row.name + '.json'), {
    ...spec,
    ...(full && { runtime, profileSHA: launches[0].profileSHA }),
    buildSHA,
    platform,
    arch,
    shellSHA,
    ...(mac && { plistSHA }),
    launches,
    begin,
    end,
    files
  })
}
if (import.meta.main) await probe()
