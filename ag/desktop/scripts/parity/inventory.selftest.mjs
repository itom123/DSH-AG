#!/usr/bin/env node
// inventory.selftest.mjs - self-test for PK-004: the recorded per-target inventories in policy.mjs and the exact
// check in inventory.mjs. Dependency-free. Negative controls run on synthetic win32-x64 and darwin-arm64 inventories
// built from the built-in policies: wrong version, extra, missing, wrong platform (including cross-OS mixes, disguised
// and nested packages), malformed or mismatched targets and records, and substitutions that keep every count. The
// last tests run the whole audit on synthetic runtimes written to a temporary directory (DSH_PARITY_TMP relocates it),
// which is removed on every exit path. `node dsh-parity.mjs selftest` runs this file after dsh-parity.selftest.mjs.
//
// usage: node inventory.selftest.mjs [--keep] [--filter <text>] [--list]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as P from './dsh-parity.mjs'
import { inventoryProblems, manifestAllows, namePlatform } from './inventory.mjs'

const argv = process.argv.slice(2)
const KEEP = argv.includes('--keep')
const FILTER = argv.includes('--filter') ? argv[argv.indexOf('--filter') + 1] : null
let root = null
const scratch = () => (root ??= fs.mkdtempSync(path.join(process.env.DSH_PARITY_TMP || os.tmpdir(), 'dsh-inventory-selftest-')))

// ───────────────────────── tiny test framework ─────────────────────────
const tests = []
const test = (name, fn) => tests.push({ name, fn })
function ok(cond, message) {
  if (!cond) throw new Error(message)
}
function eq(actual, expected, message) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error((message ?? 'values differ') + '\n      expected ' + e + '\n      actual   ' + a)
}

// ───────────────────────── synthetic inventories ─────────────────────────
const NS = '@deepseek-ai/'
const WIN = 'win32-x64'
const MAC = 'darwin-arm64'
const policyOf = target => P.defaultPolicy(target)
const ENGINE = policyOf(WIN).engineRelease
const recordOf = target => policyOf(target).expectedInventory
/** name -> version of the recorded inventory, in a Map the fixtures edit. */
const namesOf = target => {
  const e = recordOf(target)
  return new Map([...e.train.map(n => [n, e.engineTrainVersion]), ...Object.entries(e.nonTrain)])
}
// The os/cpu fields the real manifests carry (the lockfile records the same ones).
const OS_ONLY = { 'dsh-cua-windows': { os: ['win32', 'linux'] }, 'dsh-cua-macos': { os: ['darwin'] } }
const platformFields = name => {
  if (OS_ONLY[name]) return OS_ONLY[name]
  const p = namePlatform(name)
  return p ? { os: [p.split('-')[0]], cpu: [p.split('-')[1]] } : {}
}
// Roles go to platform-independent engine packages the tests never edit, so both targets reach the recorded role
// counts with the same assignment and a deliberate edit changes only what it is meant to; tools are known by name.
const UNTOUCHED = name => !name.startsWith('dsh-tool-') && !name.startsWith('dsh-cua-') && !['dsh', 'dsh-acp', 'dsh-session'].includes(name)
const ROLES = (() => {
  const e = recordOf(WIN)
  const pool = e.train.filter(UNTOUCHED)
  return { bundle: new Set(pool.slice(0, e.bundles)), client: new Set(pool.slice(e.bundles, e.bundles + e.clientModules)) }
})()
const manifest = (name, version, extra = {}) => ({
  name: NS + name,
  version,
  ...(ROLES.bundle.has(name) ? { dsh: { bundle: { patch: './cordis.patch.yml' } } } : ROLES.client.has(name) ? { dsh: { client: { platform: 'web' } } } : {}),
  ...platformFields(name),
  ...extra
})
/**
 * A package index the way dsh-parity builds one. `names`: short name -> version (or -> a whole package.json);
 * `nested`: extra package roots below other packages, dir -> package.json.
 */
function treeOf(names, nested = {}) {
  const packages = new Map()
  for (const [name, v] of names) {
    const pj = typeof v === 'string' ? manifest(name, v) : v
    packages.set(NS + name, { dir: NS + name, name: pj?.name ?? NS + name, version: typeof pj?.version === 'string' ? pj.version : null, pj, parseError: pj ? null : 'SyntaxError', bundled: null })
  }
  for (const [dir, pj] of Object.entries(nested)) packages.set(dir, { dir, name: pj.name, version: pj.version, pj, parseError: null, bundled: null })
  return { idx: { packages } }
}
const run = (names, target, policy = policyOf(target), nested) => P.checkInventoryCounts(treeOf(names, nested), policy, target)
const failures = r => r.findings.filter(f => f.severity === 'FAIL')
const codes = r => failures(r).map(f => f.code + ' ' + f.subject).sort()
const has = (r, code, subjectPart) => ok(failures(r).some(f => f.code === code && (subjectPart === undefined || String(f.subject).includes(subjectPart))), 'expected ' + code + (subjectPart ? ' for ' + subjectPart : '') + ', got [' + codes(r).join('; ') + ']')
const clean = r => eq(codes(r), [], 'the inventory should pass')
const edited = (target, fn) => {
  const m = namesOf(target)
  fn(m)
  return m
}
const swap = (m, from, to, version = m.get(from)) => {
  ok(m.has(from), from + ' is not in the fixture')
  m.delete(from)
  m.set(to, version)
}
const histogram = names => {
  const t = treeOf(names)
  const o = P.officialInventory(t)
  return { total: o.total, versions: o.versions, bundles: o.bundles, clients: o.clients, tools: o.tools, families: o.families }
}

// ───────────────────────── the recorded inventories ─────────────────────────
test('both inventories equal the production lock closure by full package name and version', () => {
  const lock = P.parseLock(fs.readFileSync(new URL('../../pnpm-lock.yaml', import.meta.url), 'utf8'))
  for (const target of [WIN, MAC]) {
    const excluded = policyOf(target).lockOptionalExcluded.map(re => new RegExp(re))
    const { required } = P.lockClosure(lock, target, excluded)
    const actual = [...required.values()].filter(p => p.name.startsWith(NS)).map(p => p.name + '@' + p.version).sort()
    const expected = [...namesOf(target)].map(([name, version]) => NS + name + '@' + version).sort()
    eq(actual, expected, target + ' lockfile closure differs from recordedInventory')
  }
})
test('records: one exact inventory per target, platform-correct, differing only by the platform packages', () => {
  const win = recordOf(WIN)
  const mac = recordOf(MAC)
  for (const [t, e, total] of [[WIN, win, 391], [MAC, mac, 392]]) {
    eq([e.target, e.recorded, e.officialPackages, e.engineTrainPackages, e.engineTrainVersion], [t, true, total, 381, ENGINE], t + ' record')
    eq([e.train.length, e.train.length + Object.keys(e.nonTrain).length], [381, total], t + ' lists match the counts')
    eq([e.bundles, e.clientModules, e.toolPackages], [28, 113, 30], t + ' role counts are kept')
    eq(inventoryProblems(e, { target: t, targets: P.TARGETS, policyTarget: t, engineRelease: ENGINE }), [], t + ' record is well formed')
    for (const n of [...e.train, ...Object.keys(e.nonTrain)]) ok(!Object.hasOwn(e.otherPlatform, n), n + ' is both recorded and another platform\'s')
  }
  const names = e => new Set([...e.train, ...Object.keys(e.nonTrain)])
  const w = names(win)
  const m = names(mac)
  eq([[...w].filter(n => !m.has(n)).sort(), [...m].filter(n => !w.has(n)).sort()], [['dsh-cua-windows', 'libreoffice-kit-win32-x64'], ['dsh-cua-macos', 'libreoffice-kit-darwin-arm64', 'node-addon-system-darwin-arm64']])
  eq([win.nonTrain['libreoffice-kit-win32-x64'], mac.nonTrain['libreoffice-kit-darwin-arm64'], mac.nonTrain['node-addon-system-darwin-arm64']], ['0.2.4', '0.2.4', '0.1.2'])
  eq(win.nonTrain['node-addon-system-darwin-arm64'], undefined, 'node-addon-system has no Windows build')
  ok(win.train.includes('dsh-cua-windows') && mac.train.includes('dsh-cua-macos'), 'each target records its own Computer Use package')
  ok(['dsh-cua-macos', 'libreoffice-kit-darwin-arm64', 'node-addon-system-darwin-arm64'].every(n => win.otherPlatform[n]), 'the Windows record names the Mac packages as foreign')
  ok(['dsh-cua-windows', 'libreoffice-kit-win32-x64'].every(n => mac.otherPlatform[n]), 'the Mac record names the Windows packages as foreign')
  eq([namePlatform('libreoffice-kit-linux-arm64-glibc'), namePlatform('dsh-cua-windows'), manifestAllows({ os: ['win32', 'linux'] }, MAC), manifestAllows({ os: ['!win32'] }, MAC)], ['linux-arm64', null, false, true])
})
test('clean inventories pass on both targets; the darwin-arm64 audit no longer expects the Windows inventory', () => {
  for (const [t, n] of [[WIN, 391], [MAC, 392]]) {
    const r = run(namesOf(t), t)
    clean(r)
    eq([r.applicable, r.counts.recorded, r.counts.installed], [true, n, n])
    ok(r.summary.includes('match the ' + n + ' recorded for ' + t), r.summary)
  }
  // the 392-package Apple silicon install that failed PK-004 at d8c907d35 (INV-COUNT 391, libreoffice-kit-win32-x64)
  eq(histogram(namesOf(MAC)).total, 392)
})
test('a count-only record (the 81e15c492 shape) is refused, not trusted', () => {
  const legacy = { officialPackages: 391, engineTrainPackages: 381, engineTrainVersion: ENGINE, bundles: 28, clientModules: 113, toolPackages: 30, nonTrain: recordOf(WIN).nonTrain }
  for (const t of [WIN, MAC]) {
    const r = run(namesOf(t), t, { ...policyOf(t), expectedInventory: legacy })
    eq([codes(r), r.applicable], [['INV-POLICY-TARGET expectedInventory'], false], t)
  }
})

// ───────────────────────── negative controls ─────────────────────────
test('wrong version: engine-train, pinned third-party and platform packages, the engine, an unreadable manifest', () => {
  for (const t of [WIN, MAC]) {
    let r = run(edited(t, m => m.set('dsh-acp', '0.3.0-rc.0')), t)
    has(r, 'INV-VERSION', 'dsh-acp')
    ok(failures(r).find(f => f.code === 'INV-VERSION').message.startsWith('downgrade'), 'labelled a downgrade')
    has(r, 'INV-COUNT', 'engineTrainPackages')
    has(r, 'INV-UNKNOWN-VERSION', '0.3.0-rc.0')
    r = run(edited(t, m => m.set('cosmokit', '1.11.0')), t)
    has(r, 'INV-NONTRAIN-VERSION', 'cosmokit')
    ok(failures(r).find(f => f.code === 'INV-NONTRAIN-VERSION').message.startsWith('upgrade'), 'labelled an upgrade')
    r = run(edited(t, m => m.set('dsh', '0.3.0')), t)
    eq([codes(r), r.applicable], [['INV-POLICY-ENGINE @deepseek-ai/dsh'], false], 'another engine: the record does not apply')
    r = run(edited(t, m => m.set('dsh-session', null)), t)
    has(r, 'INV-VERSION', 'dsh-session')
  }
  const kit = run(edited(MAC, m => m.set('libreoffice-kit-darwin-arm64', '0.2.3')), MAC)
  has(kit, 'INV-NONTRAIN-VERSION', 'libreoffice-kit-darwin-arm64')
  has(kit, 'INV-UNKNOWN-VERSION', '0.2.3')
  // a version another recorded package uses is still the wrong version for this one
  eq(codes(run(edited(WIN, m => m.set('libreoffice-kit-win32-x64', '0.2.5')), WIN)), ['INV-NONTRAIN-VERSION @deepseek-ai/libreoffice-kit-win32-x64'])
})
test('extra: an unknown official package fails by name and by count', () => {
  for (const t of [WIN, MAC]) {
    let r = run(edited(t, m => m.set('dsh-extra', ENGINE)), t)
    has(r, 'INV-EXTRA', 'dsh-extra')
    has(r, 'INV-COUNT', 'officialPackages')
    has(r, 'INV-COUNT', 'engineTrainPackages')
    r = run(edited(t, m => m.set('cordis-plugin-extra', '1.2.0')), t)
    eq(codes(r), ['INV-COUNT officialPackages', 'INV-EXTRA @deepseek-ai/cordis-plugin-extra'], 'a known version does not excuse an unknown name')
  }
})
test('missing: engine-train, pinned third-party and platform packages, and the engine itself', () => {
  for (const t of [WIN, MAC]) {
    let r = run(edited(t, m => m.delete('dsh-acp')), t)
    eq(codes(r), ['INV-COUNT engineTrainPackages', 'INV-COUNT officialPackages', 'INV-MISSING @deepseek-ai/dsh-acp'])
    r = run(edited(t, m => m.delete('schemastery')), t)
    eq(codes(r), ['INV-COUNT officialPackages', 'INV-NONTRAIN-MISSING @deepseek-ai/schemastery'])
    eq(codes(run(edited(t, m => m.delete('dsh')), t)), ['INV-ENGINE-MISSING @deepseek-ai/dsh'])
  }
  eq(codes(run(edited(MAC, m => m.delete('node-addon-system-darwin-arm64')), MAC)), ['INV-COUNT officialPackages', 'INV-NONTRAIN-MISSING @deepseek-ai/node-addon-system-darwin-arm64'], 'the 392nd Mac package is required, not tolerated')
  eq(codes(run(edited(WIN, m => m.delete('libreoffice-kit-win32-x64')), WIN)), ['INV-COUNT officialPackages', 'INV-NONTRAIN-MISSING @deepseek-ai/libreoffice-kit-win32-x64'])
})
test('wrong platform: kits from the other OS, cross-OS mixes, each install under the other policy', () => {
  // Mac with the Windows LibreOffice kit in place of its own: every count still matches
  let r = run(edited(MAC, m => swap(m, 'libreoffice-kit-darwin-arm64', 'libreoffice-kit-win32-x64')), MAC)
  eq(codes(r), ['INV-NONTRAIN-MISSING @deepseek-ai/libreoffice-kit-darwin-arm64', 'INV-WRONG-PLATFORM @deepseek-ai/libreoffice-kit-win32-x64'])
  // both kits (an install that mixes the two operating systems)
  r = run(edited(MAC, m => m.set('libreoffice-kit-win32-x64', '0.2.4')), MAC)
  eq(codes(r), ['INV-COUNT officialPackages', 'INV-WRONG-PLATFORM @deepseek-ai/libreoffice-kit-win32-x64'])
  r = run(edited(WIN, m => m.set('node-addon-system-darwin-arm64', '0.1.2')), WIN)
  eq(codes(r), ['INV-COUNT officialPackages', 'INV-WRONG-PLATFORM @deepseek-ai/node-addon-system-darwin-arm64'])
  r = run(edited(WIN, m => m.set('libreoffice-kit-win32-arm64', '0.2.4')), WIN)
  eq(codes(r), ['INV-COUNT officialPackages', 'INV-WRONG-PLATFORM @deepseek-ai/libreoffice-kit-win32-arm64'], 'the right OS on the wrong CPU is another platform too')
  // a whole Windows install judged by the Mac policy, and the reverse (bypassing runAudit's target guard)
  r = run(namesOf(WIN), MAC)
  eq(codes(r), [
    'INV-COUNT officialPackages',
    'INV-MISSING @deepseek-ai/dsh-cua-macos',
    'INV-NONTRAIN-MISSING @deepseek-ai/libreoffice-kit-darwin-arm64',
    'INV-NONTRAIN-MISSING @deepseek-ai/node-addon-system-darwin-arm64',
    'INV-WRONG-PLATFORM @deepseek-ai/dsh-cua-windows',
    'INV-WRONG-PLATFORM @deepseek-ai/libreoffice-kit-win32-x64'
  ])
  r = run(namesOf(MAC), WIN)
  eq(codes(r), [
    'INV-COUNT officialPackages',
    'INV-MISSING @deepseek-ai/dsh-cua-windows',
    'INV-NONTRAIN-MISSING @deepseek-ai/libreoffice-kit-win32-x64',
    'INV-WRONG-PLATFORM @deepseek-ai/dsh-cua-macos',
    'INV-WRONG-PLATFORM @deepseek-ai/libreoffice-kit-darwin-arm64',
    'INV-WRONG-PLATFORM @deepseek-ai/node-addon-system-darwin-arm64'
  ])
})
test('wrong platform without a record: told by the package\'s own os/cpu, by its name, behind a recorded name, or nested', () => {
  // unknown to the record, but its package.json excludes the target
  let r = run(edited(MAC, m => m.set('dsh-helper', manifest('dsh-helper', ENGINE, { os: ['win32'] }))), MAC)
  has(r, 'INV-WRONG-PLATFORM', 'dsh-helper')
  ok(!failures(r).some(f => f.code === 'INV-EXTRA'), 'reported once, as a platform problem')
  // unknown to the record, named for another platform
  has(run(edited(WIN, m => m.set('dsh-sandbox-linux-x64', ENGINE)), WIN), 'INV-WRONG-PLATFORM', 'dsh-sandbox-linux-x64')
  // the Windows kit installed under the darwin kit's directory: names and counts still match
  const disguised = edited(MAC, m => m.set('libreoffice-kit-darwin-arm64', manifest('libreoffice-kit-win32-x64', '0.2.4')))
  eq(histogram(disguised), histogram(namesOf(MAC)), 'nothing a count can see')
  eq(codes(run(disguised, MAC)), ['INV-NAME @deepseek-ai/libreoffice-kit-darwin-arm64', 'INV-WRONG-PLATFORM @deepseek-ai/libreoffice-kit-darwin-arm64'])
  // a Windows kit nested below another package of a Mac install
  const below = NS + 'libreoffice-kit/node_modules/' + NS + 'libreoffice-kit-win32-x64'
  r = run(namesOf(MAC), MAC, policyOf(MAC), { [below]: manifest('libreoffice-kit-win32-x64', '0.2.4') })
  eq(codes(r), ['INV-WRONG-PLATFORM ' + below])
  // a nested second copy of a recorded package at its recorded version is reported, not failed; anything else fails
  const copy = 'other/node_modules/' + NS + 'cosmokit'
  r = run(namesOf(WIN), WIN, policyOf(WIN), { [copy]: manifest('cosmokit', '1.10.0') })
  eq([codes(r), r.findings.filter(f => f.severity === 'INFO').map(f => f.code)], [[], ['INV-NESTED-COPY']])
  r = run(namesOf(WIN), WIN, policyOf(WIN), { [copy]: manifest('cosmokit', '1.9.0'), ['other/node_modules/' + NS + 'dsh-nested']: manifest('dsh-nested', ENGINE) })
  eq(codes(r), ['INV-EXTRA other/node_modules/@deepseek-ai/dsh-nested', 'INV-NONTRAIN-VERSION other/node_modules/@deepseek-ai/cosmokit'])
})
test('same-count substitutions: invisible to every count, caught by name', () => {
  const cases = [
    [MAC, 'dsh-cua-macos', 'dsh-cua-windows', ['INV-MISSING @deepseek-ai/dsh-cua-macos', 'INV-WRONG-PLATFORM @deepseek-ai/dsh-cua-windows']],
    [WIN, 'dsh-cua-windows', 'dsh-cua-macos', ['INV-MISSING @deepseek-ai/dsh-cua-windows', 'INV-WRONG-PLATFORM @deepseek-ai/dsh-cua-macos']],
    [MAC, 'node-addon-system-darwin-arm64', 'node-addon-system-darwin-x64', ['INV-NONTRAIN-MISSING @deepseek-ai/node-addon-system-darwin-arm64', 'INV-WRONG-PLATFORM @deepseek-ai/node-addon-system-darwin-x64']],
    [WIN, 'dsh-tool-bash', 'dsh-tool-zzz', ['INV-EXTRA @deepseek-ai/dsh-tool-zzz', 'INV-MISSING @deepseek-ai/dsh-tool-bash']],
    [MAC, 'cordis-plugin-group', 'cordis-plugin-other', ['INV-EXTRA @deepseek-ai/cordis-plugin-other', 'INV-NONTRAIN-MISSING @deepseek-ai/cordis-plugin-group']]
  ]
  for (const [t, from, to, want] of cases) {
    const m = edited(t, x => swap(x, from, to))
    eq(histogram(m), histogram(namesOf(t)), t + ' ' + from + ' -> ' + to + ' keeps every count, version and family total')
    eq(codes(run(m, t)), want, t + ' ' + from + ' -> ' + to)
  }
})

// ───────────────────────── malformed targets and records ─────────────────────────
test('malformed target: no record, no fallback to Windows, nothing proven', () => {
  const win = JSON.stringify(recordOf(WIN))
  for (const t of ['darwin-x64', 'win32-arm64', 'linux-x64', 'win32', '', 'DARWIN-ARM64', 'darwin-arm64 ', 'darwin_arm64', undefined, null, 'constructor', '__proto__']) {
    const e = P.defaultPolicy(t).expectedInventory
    eq(e.recorded, false, JSON.stringify(t) + ' has no record')
    ok(JSON.stringify(e) !== win, JSON.stringify(t) + ' must not get the Windows record')
    for (const tree of [namesOf(WIN), namesOf(MAC)]) {
      const r = P.checkInventoryCounts(treeOf(tree), P.defaultPolicy(t), t)
      eq([failures(r).map(f => f.code), r.applicable], [['INV-POLICY-TARGET'], false], JSON.stringify(t))
    }
  }
})
test('mismatched target: a record or a policy for the other target is refused before any comparison', () => {
  // the Windows record spliced into the Mac policy
  let r = run(namesOf(WIN), MAC, { ...policyOf(MAC), expectedInventory: recordOf(WIN) })
  eq([codes(r), r.applicable], [['INV-POLICY-TARGET expectedInventory'], false])
  ok(failures(r)[0].message.includes('is for "win32-x64"'), failures(r)[0].message)
  // the Mac policy used for a Windows audit
  r = run(namesOf(MAC), WIN, policyOf(MAC))
  eq(failures(r).map(f => f.code), ['INV-POLICY-TARGET', 'INV-POLICY-TARGET'])
  // a policy that records no inventory at all
  eq(codes(run(namesOf(MAC), MAC, { ...policyOf(MAC), expectedInventory: undefined })), ['INV-POLICY-TARGET expectedInventory'])
})
test('malformed record: every inconsistency or cross-OS entry fails as INV-POLICY-SHAPE, with nothing compared', () => {
  const base = recordOf(MAC)
  const without = (o, k) => Object.fromEntries(Object.entries(o).filter(([n]) => n !== k))
  const mutations = {
    'officialPackages one over (no +1 tolerance)': e => ({ ...e, officialPackages: e.officialPackages + 1 }),
    'officialPackages one under': e => ({ ...e, officialPackages: e.officialPackages - 1 }),
    'engineTrainPackages wrong': e => ({ ...e, engineTrainPackages: 380 }),
    'toolPackages disagrees with the names': e => ({ ...e, toolPackages: 31 }),
    'a negative count': e => ({ ...e, bundles: -1 }),
    'a duplicate train name': e => ({ ...e, train: [...e.train.slice(1), e.train[2]] }),
    'a name in train and nonTrain': e => ({ ...e, officialPackages: e.officialPackages + 1, nonTrain: { ...e.nonTrain, 'dsh-acp': '0.1.0' } }),
    'a range instead of a version': e => ({ ...e, nonTrain: { ...e.nonTrain, cosmokit: '^1.10.0' } }),
    'a pinned package at the engine version': e => ({ ...e, nonTrain: { ...e.nonTrain, cosmokit: ENGINE } }),
    'an invalid name': e => ({ ...e, train: [...e.train.filter(n => n !== 'dsh-acp'), 'Bad Name'] }),
    'train not a list': e => ({ ...e, train: 'dsh' }),
    'nonTrain not a map': e => ({ ...e, nonTrain: [] }),
    'otherPlatform names a recorded package': e => ({ ...e, otherPlatform: { ...e.otherPlatform, 'libreoffice-kit-darwin-arm64': 'win32-x64' } }),
    'engine train version is not the policy engine': e => ({ ...e, engineTrainVersion: '0.3.0' }),
    'the Windows kit recorded in the Mac inventory': e => ({
      ...e,
      nonTrain: { ...without(e.nonTrain, 'libreoffice-kit-darwin-arm64'), 'libreoffice-kit-win32-x64': '0.2.4' },
      otherPlatform: without(e.otherPlatform, 'libreoffice-kit-win32-x64')
    })
  }
  for (const [why, fn] of Object.entries(mutations)) {
    const r = run(namesOf(MAC), MAC, { ...policyOf(MAC), expectedInventory: fn(structuredClone(base)) })
    ok(failures(r).length > 0 && failures(r).every(f => f.code === 'INV-POLICY-SHAPE'), why + ': ' + codes(r).join('; '))
    eq(r.applicable, false, why)
  }
})

// ───────────────────────── the whole audit on synthetic runtimes ─────────────────────────
function writeRuntime(name, target, names) {
  const dir = path.join(scratch(), name)
  const [platform, arch] = target.split('-')
  for (const [n, v] of names) {
    const pj = typeof v === 'string' ? manifest(n, v) : v
    fs.mkdirSync(path.join(dir, 'node_modules', '@deepseek-ai', n), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', '@deepseek-ai', n, 'package.json'), JSON.stringify(pj))
  }
  fs.mkdirSync(path.join(dir, 'primary-runtime'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'primary-runtime', 'runtime.json'), JSON.stringify({ desktopVersion: ENGINE, platform, arch }))
  return dir
}
const pk004 = r => r.report.checks.find(c => c.id === 'PK-004')
async function throwsUsage(fn, pattern) {
  try {
    await fn()
  } catch (e) {
    ok(e instanceof P.UsageError, 'expected a UsageError, got ' + (e?.stack ?? e))
    ok(pattern.test(e.message), e.message + ' should match ' + pattern)
    return
  }
  throw new Error('expected a UsageError')
}
test('whole audit: each target is inferred from its runtime and PK-004 is required, never skipped or waived', async () => {
  for (const [t, n] of [[WIN, 391], [MAC, 392]]) {
    const r = await P.runAudit({ ag: writeRuntime('clean-' + t, t, namesOf(t)) })
    const c = pk004(r)
    eq([r.report.meta.target, c.status, c.required, c.proof, c.counts.recorded], [t, 'PASS', true, 'inventory', n], t)
  }
  // the Windows inventory in a runtime that says darwin-arm64 (what a Windows-shaped record would have accepted)
  let c = pk004(await P.runAudit({ ag: writeRuntime('mac-with-windows-inventory', MAC, namesOf(WIN)) }))
  eq(c.status, 'FAIL')
  ok(c.findings.filter(f => f.code === 'INV-WRONG-PLATFORM').length === 2, c.findings.map(f => f.code).join(' '))
  // the Windows record injected into an otherwise Mac policy
  c = pk004(await P.runAudit({ ag: writeRuntime('mac-clean-2', MAC, namesOf(MAC)), policy: { ...policyOf(MAC), expectedInventory: recordOf(WIN) } }))
  eq([c.status, c.findings.map(f => f.code)], ['FAIL', ['INV-POLICY-TARGET']])
  // no target outside the known two, and no target that disagrees with the runtime
  const mac = writeRuntime('mac-clean-3', MAC, namesOf(MAC))
  await throwsUsage(() => P.runAudit({ ag: mac, target: 'darwin-x64' }), /looks like darwin-arm64|must be one of/)
  await throwsUsage(() => P.runAudit({ ag: mac, target: WIN }), /looks like darwin-arm64/)
  await throwsUsage(() => P.runAudit({ ag: mac, strict: true, waive: ['PK-004'] }), /--strict does not accept --waive/)
})

// ───────────────────────── runner ─────────────────────────
async function runAll() {
  if (argv.includes('--list')) {
    for (const t of tests) console.log(t.name)
    return 0
  }
  const selected = FILTER ? tests.filter(t => t.name.toLowerCase().includes(FILTER.toLowerCase())) : tests
  let passed = 0
  let failed = 0
  const t0 = Date.now()
  for (const [i, t] of selected.entries()) {
    const label = String(i + 1).padStart(2, '0') + ' ' + t.name
    const started = Date.now()
    try {
      await t.fn()
      passed++
      console.log('ok     ' + label + '  (' + (Date.now() - started) + ' ms)')
    } catch (e) {
      failed++
      console.log('FAIL   ' + label + '\n      ' + String(e?.stack ?? e).split('\n').slice(0, 7).join('\n      '))
    }
  }
  console.log('')
  console.log('dsh-parity inventory selftest: ' + passed + ' passed, ' + failed + ' failed of ' + selected.length + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)')
  if (!selected.length) {
    console.log('  no test matches the filter "' + FILTER + '"')
    return 1
  }
  return failed ? 1 : 0
}
async function main() {
  try {
    return await runAll()
  } finally {
    if (root && KEEP) console.log('  runtimes kept in ' + root)
    else if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}
process.exitCode = await main()
