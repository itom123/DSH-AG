#!/usr/bin/env node
// dsh-parity.selftest.mjs - self-test for dsh-parity.mjs. Dependency-free; touches only its own temp directory.
//
// It builds a small SYNTHETIC world (a stock install, an AG runtime derived from it, desktop sources, a policy
// written for that world) in the OS temp dir, then proves two things:
//   1. the clean world passes every required check, and
//   2. each kind of silent drift the tool exists to catch (removed / upgraded / downgraded package, reverted or
//      broken modification, stray file, stale adapter, lock or pin drift, lost override, removed export, ...)
//      is reported by the check and finding code that is meant to catch it.
// A test that cannot run on this machine is reported as SKIPPED with its reason; nothing is skipped silently.
//
// usage: node dsh-parity.selftest.mjs [--static-only] [--keep] [--filter <text>] [--list]
//   DSH_PARITY_TMP=<dir>   put the temporary worlds there instead of the OS temp dir
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as P from './dsh-parity.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TOOL = path.join(HERE, 'dsh-parity.mjs')
const argv = process.argv.slice(2)
const KEEP = argv.includes('--keep')
const FILTER = argv.includes('--filter') ? argv[argv.indexOf('--filter') + 1] : null
const ROOT = fs.mkdtempSync(path.join(process.env.DSH_PARITY_TMP || os.tmpdir(), 'dsh-parity-selftest-'))

// ───────────────────────── tiny test framework ─────────────────────────
const tests = []
const test = (name, fn) => tests.push({ name, fn })
const probeTest = (name, fn) => tests.push({ name, fn, probe: true })
class Skip extends Error {}
const skip = reason => {
  throw new Skip(reason)
}
function ok(cond, message) {
  if (!cond) throw new Error(message)
}
function eq(actual, expected, message) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) throw new Error((message ?? 'values differ') + '\n      expected ' + e + '\n      actual   ' + a)
}
async function throwsUsage(fn, pattern, message) {
  try {
    await fn()
  } catch (e) {
    ok(e instanceof P.UsageError, (message ?? 'expected a UsageError') + ', got ' + (e?.stack ?? e))
    if (pattern) ok(pattern.test(e.message), (message ?? 'usage message') + ' did not match ' + pattern + ': ' + e.message)
    return e
  }
  throw new Error((message ?? 'expected a UsageError') + ' but nothing was thrown')
}

// ───────────────────────── the synthetic world ─────────────────────────
const ENGINE = '9.0.0-test'
const NS = '@deepseek-ai/'
const sha = v => crypto.createHash('sha256').update(v).digest('hex')
const j = o => JSON.stringify(o, null, 2) + '\n'
const hex = n => sha('seed-' + n)

const LISTS_JS = `//#region lib/types/bundles.js
const PROFILE_TEMPLATES = {
\tweb: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] }
};
const OPTIONAL_BUNDLES = ["@deepseek-ai/dsh-web-app"];
const RETIRED_BUNDLES = new Set(["@deepseek-ai/dsh-retired"]);
//#endregion
module.exports = { PROFILE_TEMPLATES, OPTIONAL_BUNDLES, RETIRED_BUNDLES };
`
const BASE_ROWS = `- insert:
  - id: dsh-account
    name: '@deepseek-ai/dsh-account'
  - id: dsh-chat
    name: '@deepseek-ai/dsh-chat'
  - id: dsh-telemetry
    name: '@deepseek-ai/dsh-telemetry'
    disabled: true
  - id: permission
    name: '@deepseek-ai/dsh-permission'
  - id: compaction-basic
    name: '@deepseek-ai/dsh-compaction'
`
const WEB_ROWS = `- insert:
  - id: dsh-web
    name: '@deepseek-ai/dsh-web-app'
    disabled: !!js process.platform === 'darwin'
`
const NODE_LICENSE = 'licence\n'
const STOCK_CLIENT = 'UPSTREAM-TEXT {turns} turns\n'
const AG_CLIENT = 'AG-PATCHED Turns {turns}\n'
const HOST_MJS = `import { Context } from '@deepseek-ai/cordis'
export function patch(rows) {
  return [
    { id: 'dsh-account', disabled: true },
    { id: 'dsh-chat', config: { greeting: 'hi' } },
    { insert: [{ id: 'ag-ui', name: './ag-ui/index.mjs' }] }
  ]
}
export const context = Context
`
const PRESETS_MJS = `export function compaction() {
  return { id: 'compaction-basic', config: { thresholdRatio: 0.7, headroomTokens: 0, maxTokens: 4096 } }
}
export function permissions(mode, language) {
  return [{ id: 'permission', config: { presets: { 'always-ask': {}, 'read-only': {}, 'workspace-write': {}, 'danger-full-access': {} } } }]
}
`
const SCRIPT_HEAD = "import { readFileSync } from 'node:fs'\nimport { join } from 'node:path'\nimport { uiCopy } from './ui-copy.mjs'\n"
const literalList = list => '[\n' + list.map(x => "        '" + x + "'").join(',\n') + '\n      ]'
/**
 * The stamp the desktop build uses (scripts/runtime.mjs since 4f670f8bd): engineVersion(install, base, platform),
 * called once with the .fingerprint read, hashing the literal list and then "\n" + the build's platform-arch.
 */
const runtimeScript = (list, extra = '', { platform = true, call = "readFileSync(join(source, '.fingerprint'), 'utf8')", platformDefault = "process.platform + '-' + process.arch" } = {}) =>
  SCRIPT_HEAD +
  "const licence = '" + sha(NODE_LICENSE) + "'\n" +
  extra +
  'export const sha = value => value\n' +
  'export async function stageRuntime(source) {\n  return engineVersion(' + call + ')\n}\n' +
  'export function engineVersion(\n  install,\n  base = import.meta.url' + (platform ? ',\n  platform = ' + platformDefault : '') + '\n) {\n  return sha(\n    install +\n      ' +
  literalList(list) +
  "\n        .map(file => readFileSync(new URL(file, base), 'utf8'))\n        .join('\\n')" + (platform ? " +\n      '\\n' +\n      platform" : '') + '\n  )\n}\n'
/** The earlier inline form (before 4f670f8bd): no function, no platform. */
const legacyRuntimeScript = list =>
  SCRIPT_HEAD +
  "const licence = '" + sha(NODE_LICENSE) + "'\n" +
  'export function stamp(source, sha) {\n  return sha(\n    readFileSync(join(source, \'.fingerprint\'), \'utf8\') +\n      ' +
  literalList(list) +
  "\n        .map(file => readFileSync(new URL(file, import.meta.url), 'utf8'))\n        .join('\\n')\n  )\n}\n"
/** engine-version as runtime.mjs writes it for `list` (desktop/scripts files) on `platform` (null: the inline form). */
const stampOf = (w, list, platform = 'win32-x64') =>
  sha(readFile(path.join(w.stock, '.fingerprint')) + list.map(n => fs.readFileSync(path.resolve(w.desktop, 'scripts', ...n.split('/')), 'utf8')).join('\n') + (platform ? '\n' + platform : ''))
const UI_COPY = "const receipts = [\n  [\n    'dsh-client-ui-chat',\n    '" + sha(STOCK_CLIENT) + "',\n    source => source\n  ]\n]\nexport const uiCopy = () => receipts\n"
const UI_PACKAGE = j({ name: 'ag-ui', version: '1.0.0', type: 'module', dsh: { client: { platform: 'web', inject: ['@deepseek-ai/dsh-base'] } } })
const UI_INDEX = 'export const ui = 1\n'

/** A minimal PE header that says "x64 Windows executable" (and nothing else). */
function peStub() {
  const b = Buffer.alloc(256)
  b.write('MZ', 0, 'latin1')
  b.writeUInt32LE(0x80, 0x3c)
  b.write('PE\0\0', 0x80, 'latin1')
  b.writeUInt16LE(0x8664, 0x84)
  return b
}
const official = (short, version, extra = {}) => ({ name: NS + short, version, main: 'lib/index.js', files: ['lib', ...(extra.moreFiles ?? [])], ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'moreFiles')) })

function makeLock({ deps, opt, packages, snapshotDeps }) {
  const q = s => "'" + s + "'"
  const imp = g => Object.entries(g).map(([n, v]) => '      ' + q(n) + ':\n        specifier: ' + v + '\n        version: ' + v + '\n').join('')
  let t = "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .:\n    dependencies:\n" + imp(deps)
  if (Object.keys(opt).length) t += '    optionalDependencies:\n' + imp(opt)
  t += '\npackages:\n\n'
  for (const [n, v] of packages) t += '  ' + q(n + '@' + v) + ':\n    resolution: {integrity: sha512-' + sha(n + v).slice(0, 24) + '}\n\n'
  t += 'snapshots:\n\n'
  for (const [n, v] of packages) {
    const d = snapshotDeps[n]
    t += '  ' + q(n + '@' + v) + ':' + (d ? '\n    dependencies:\n' + Object.entries(d).map(([k, x]) => '      ' + q(k) + ': ' + x + '\n').join('') : ' {}\n') + '\n'
  }
  return t
}

let worldCounter = 0
/** Build a clean world. Everything the tool reads is a real file in a real directory. */
function buildWorld() {
  const dir = path.join(ROOT, 'w' + ++worldCounter)
  const w = { dir, stock: path.join(dir, 'stock'), ag: path.join(dir, 'ag'), desktop: path.join(dir, 'desktop') }
  w.stockNm = path.join(w.stock, 'node_modules')
  w.agNm = path.join(w.ag, 'node_modules')
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  // stock node_modules (what `pnpm install` produced) - files that staging leaves out are present here only
  const stockFiles = {
    [NS + 'dsh/package.json']: j(official('dsh', ENGINE, { moreFiles: ['index.d.ts'] })),
    [NS + 'dsh/lib/index.js']: 'export const engine = 1\n',
    [NS + 'dsh/index.d.ts']: 'export declare const engine: number\n',
    [NS + 'dsh-official-bundles/package.json']: j(official('dsh-official-bundles', ENGINE)),
    [NS + 'dsh-official-bundles/lib/index.js']: LISTS_JS,
    [NS + 'dsh-base/package.json']: j(official('dsh-base', ENGINE, { moreFiles: ['cordis.patch.yml'], dsh: { bundle: { patch: './cordis.patch.yml' } } })),
    [NS + 'dsh-base/lib/index.js']: 'export const base = 1\n',
    [NS + 'dsh-base/cordis.patch.yml']: BASE_ROWS,
    [NS + 'dsh-web-app/package.json']: j(official('dsh-web-app', ENGINE, { moreFiles: ['cordis.patch.yml'], dsh: { bundle: { patch: './cordis.patch.yml' } } })),
    [NS + 'dsh-web-app/lib/index.js']: 'export const web = 1\n',
    [NS + 'dsh-web-app/cordis.patch.yml']: WEB_ROWS,
    [NS + 'dsh-client-ui-chat/package.json']: j(official('dsh-client-ui-chat', ENGINE, { moreFiles: ['lib/client.js'], dsh: { client: { platform: 'web', inject: ['@deepseek-ai/dsh-base'] } } })),
    [NS + 'dsh-client-ui-chat/lib/index.js']: 'export const chat = 1\n',
    [NS + 'dsh-client-ui-chat/lib/client.js']: STOCK_CLIENT,
    [NS + 'dsh-tool-echo/package.json']: j(official('dsh-tool-echo', ENGINE)),
    [NS + 'dsh-tool-echo/lib/index.js']: 'export const echo = 1\n',
    [NS + 'cordis/package.json']: j(official('cordis', '1.0.0')),
    [NS + 'cordis/lib/index.js']: 'export class Context {}\nexport const version = "1.0.0"\n',
    'left-pad/package.json': j({ name: 'left-pad', version: '1.0.0', main: 'index.js' }),
    'left-pad/index.js': 'module.exports = x => x\n',
    'node-win-x64/package.json': j({ name: 'node-win-x64', version: '1.0.0' })
  }
  for (const [rel, text] of Object.entries(stockFiles)) write(path.join(w.stockNm, rel), text)
  fs.mkdirSync(path.join(w.stockNm, 'node-win-x64', 'bin'), { recursive: true })
  fs.writeFileSync(path.join(w.stockNm, 'node-win-x64', 'bin', 'node.exe'), peStub())
  // AG node_modules = stock minus what staging drops, with the one registered modification
  for (const [rel, text] of Object.entries(stockFiles)) {
    if (rel.startsWith('node-win-x64/') || rel.endsWith('.d.ts')) continue
    write(path.join(w.agNm, rel), rel === NS + 'dsh-client-ui-chat/lib/client.js' ? AG_CLIENT : text)
  }
  // AG runtime shell
  const node = peStub()
  fs.writeFileSync(path.join(w.ag, 'node.exe'), node)
  write(path.join(w.ag, 'Node-LICENSE.txt'), NODE_LICENSE)
  write(path.join(w.ag, 'host.mjs'), HOST_MJS)
  write(path.join(w.ag, 'presets.mjs'), PRESETS_MJS)
  write(path.join(w.ag, 'ag-ui', 'package.json'), UI_PACKAGE)
  write(path.join(w.ag, 'ag-ui', 'index.mjs'), UI_INDEX)
  write(path.join(w.ag, 'primary-runtime', 'runtime.json'), j({ desktopVersion: ENGINE, platform: 'win32', arch: 'x64', payloadDigest: hex('payload'), python: '3.12.0', node: '24.0.0', pythonPackages: { numpy: '1.0' } }))
  write(path.join(w.ag, 'ag-computer-use.json'), j({ serviced: '11.0.1', animator: {}, upstream: { version: ENGINE, sha256: hex('cua') } }))
  // desktop sources
  const lock = makeLock({
    deps: { [NS + 'dsh']: ENGINE, 'left-pad': '1.0.0' },
    opt: { 'node-win-x64': '1.0.0' },
    packages: [[NS + 'dsh', ENGINE], [NS + 'dsh-official-bundles', ENGINE], [NS + 'dsh-base', ENGINE], [NS + 'dsh-web-app', ENGINE], [NS + 'dsh-client-ui-chat', ENGINE], [NS + 'dsh-tool-echo', ENGINE], [NS + 'cordis', '1.0.0'], ['left-pad', '1.0.0'], ['node-win-x64', '1.0.0']],
    snapshotDeps: { [NS + 'dsh']: { [NS + 'dsh-official-bundles']: ENGINE, [NS + 'dsh-base']: ENGINE, [NS + 'dsh-web-app']: ENGINE, [NS + 'dsh-client-ui-chat']: ENGINE, [NS + 'dsh-tool-echo']: ENGINE, [NS + 'cordis']: '1.0.0' } }
  })
  const manifest = j({ name: 'desktop', private: true, dependencies: { [NS + 'dsh']: ENGINE, 'left-pad': '1.0.0' }, optionalDependencies: { 'node-win-x64': '1.0.0' } })
  write(path.join(w.desktop, 'package.json'), manifest)
  write(path.join(w.desktop, 'pnpm-lock.yaml'), lock)
  write(path.join(w.desktop, '.npmrc'), 'node-linker=hoisted\n')
  write(path.join(w.desktop, 'scripts', 'runtime.mjs'), runtimeScript(['runtime.mjs', 'ui-copy.mjs']))
  write(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), UI_COPY)
  write(path.join(w.desktop, 'scripts', 'dsh-sources.json'), j({ release: 'dsh-v' + ENGINE, ref: 'a'.repeat(40), sha256: hex('archive'), files: { 'upstream/a.txt': hex('a') } }))
  write(path.join(w.desktop, 'runtime', 'host.mjs'), HOST_MJS)
  write(path.join(w.desktop, 'runtime', 'presets.mjs'), PRESETS_MJS)
  write(path.join(w.desktop, 'runtime', 'ag-ui', 'package.json'), UI_PACKAGE)
  write(path.join(w.desktop, 'runtime', 'ag-ui', 'index.mjs'), UI_INDEX)
  // stock root files and the stamps the build writes
  const fingerprint = sha([manifest, lock, 'node-linker=hoisted\n'].join('\n'))
  write(path.join(w.stock, '.fingerprint'), fingerprint)
  write(path.join(w.stock, 'package.json'), manifest)
  write(path.join(w.stock, 'pnpm-lock.yaml'), lock)
  write(path.join(w.stock, '.npmrc'), 'node-linker=hoisted\n')
  const scripts = ['runtime.mjs', 'ui-copy.mjs'].map(n => fs.readFileSync(path.join(w.desktop, 'scripts', n), 'utf8'))
  write(path.join(w.ag, 'engine-version'), sha(fingerprint + scripts.join('\n') + '\nwin32-x64'))
  w.policy = syntheticPolicy(w)
  return w
}

function syntheticPolicy(w) {
  const rows = P.foldRows([['base', BASE_ROWS], ['web', WEB_ROWS]]).rows
  const st = P.rowStats(rows)
  return {
    schema: P.POLICY_SCHEMA,
    name: 'synthetic world',
    target: 'win32-x64',
    engineRelease: ENGINE,
    staging: P.stagingRules('win32-x64'),
    top: { required: ['engine-version', 'node_modules', 'node.exe', 'primary-runtime', 'ag-computer-use.json', 'Node-LICENSE.txt'], optional: [] },
    adapters: { top: ['host.mjs', 'presets.mjs'], ui: ['index.mjs', 'package.json'], uiDir: 'ag-ui', sourceDir: 'runtime', mounts: {}, events: {} },
    mods: [{ id: 'client:dsh-client-ui-chat', group: 'client', expect: 'modified', verify: 'markers', path: NS + 'dsh-client-ui-chat/lib/client.js', stockSha: sha(STOCK_CLIENT), agSha: sha(AG_CLIENT), has: ['AG-PATCHED'], gone: ['UPSTREAM-TEXT'] }],
    additions: [],
    unmodified: [],
    compaction: { thresholdRatio: 0.7, headroomTokens: 0, maxTokens: 4096 },
    macNodeSha: null,
    nodeLicenseSha: sha(NODE_LICENSE),
    expectedInventory: { target: 'win32-x64', officialPackages: 7, engineTrainPackages: 6, engineTrainVersion: ENGINE, bundles: 2, clientModules: 1, toolPackages: 1, train: ['dsh', 'dsh-base', 'dsh-client-ui-chat', 'dsh-official-bundles', 'dsh-tool-echo', 'dsh-web-app'], nonTrain: { cordis: '1.0.0' } },
    officialLists: { mustInstall: ['PROFILE_TEMPLATES', 'OPTIONAL_BUNDLES'], mayBeAbsent: { RETIRED_BUNDLES: 'retired bundles are removed by design' } },
    profiles: { desktop: { template: 'web', rowFile: 'cordis.patch.yml' } },
    recordedRows: { desktop: { rows: st.rows, packages: st.packages, disabledByProfile: st.disabledByProfile, conditional: st.conditional } },
    overlay: {
      sources: [
        { id: 'host.patch', file: 'host.mjs', fn: 'patch', profiles: ['desktop'] },
        { id: 'presets.permissions', file: 'presets.mjs', fn: 'permissions', profiles: ['desktop'] },
        { id: 'presets.compaction', file: 'presets.mjs', fn: 'compaction', profiles: ['desktop'] }
      ],
      spreads: {},
      calls: { compaction: 'presets.compaction', permissions: 'presets.permissions' },
      hostDisabled: ['dsh-account'],
      recorded: {
        'host.patch': { disabled: ['dsh-account'], config: ['dsh-chat'], insert: ['ag-ui'], calls: [] },
        'presets.permissions': { disabled: [], config: ['permission'], insert: [], calls: [] },
        'presets.compaction': { disabled: [], config: ['compaction-basic'], insert: [], calls: [] }
      },
      knownAbsent: {},
      optionalTargets: {}
    },
    primaryRuntime: { platform: 'win32', arch: 'x64', minPythonPackages: 1 },
    lockOptionalExcluded: ['^node-win-x64$'],
    scriptPins: { files: ['ui-copy.mjs'], ignore: { 'dsh-sources.json': 'checked by PN-006' }, known: {}, otherTarget: {} },
    engineStamp: { entry: 'runtime.mjs', fn: 'engineVersion', platformSuffix: true, files: ['runtime.mjs', 'ui-copy.mjs'], knownOmissions: {}, notInputs: {} },
    sources: { pinnedFiles: 1 },
    pending: []
  }
}

// helpers to mutate and read a world
const agFile = (w, rel) => path.join(w.agNm, ...rel.split('/'))
const stockFile = (w, rel) => path.join(w.stockNm, ...rel.split('/'))
const readFile = f => fs.readFileSync(f, 'utf8')
const edit = (file, fn) => fs.writeFileSync(file, fn(readFile(file)))
const bothTrees = (w, rel, fn) => {
  edit(agFile(w, rel), fn)
  edit(stockFile(w, rel), fn)
}
const removeBoth = (w, rel) => {
  fs.rmSync(agFile(w, rel), { recursive: true, force: true })
  fs.rmSync(stockFile(w, rel), { recursive: true, force: true })
}
async function audit(w, extra = {}) {
  return P.runAudit({ ag: w.ag, stock: w.stock, desktop: w.desktop, policy: w.policy, ...extra })
}
const check = (r, id) => {
  const c = r.report.checks.find(x => x.id === id)
  ok(c, 'report has no check ' + id)
  return c
}
const live = (r, id) => check(r, id).findings.filter(f => f.severity !== 'INFO')
const codes = (r, id) => live(r, id).map(f => f.code)
function expectFinding(r, id, code, subjectPart) {
  const hit = live(r, id).find(f => f.code === code && (subjectPart === undefined || String(f.subject).includes(subjectPart)))
  ok(hit, 'check ' + id + ' should report ' + code + (subjectPart ? ' for ' + subjectPart : '') + '; it reported [' + live(r, id).map(f => f.code + ' ' + f.subject).join('; ') + '] with status ' + check(r, id).status)
  return hit
}
function expectStatus(r, id, status) {
  eq(check(r, id).status, status, 'status of ' + id)
}
const failedIds = r => r.report.summary.failedChecks

// ───────────────────────── tests: the clean world ─────────────────────────
test('clean world: every required check passes, verdict PASS, exit 0', async () => {
  const w = buildWorld()
  const r = await audit(w)
  const s = r.report.summary
  const bad = r.report.checks.filter(c => c.status !== 'PASS' && c.status !== 'N/A' && !(c.status === 'NOT-RUN' && !c.required))
  ok(bad.length === 0, 'checks that did not pass: ' + bad.map(c => c.id + ' ' + c.status + ' ' + (c.reason ?? '') + ' ' + c.findings.filter(f => f.severity !== 'INFO').map(f => f.code + ' ' + f.subject + ' ' + f.message.slice(0, 120)).join(' | ')).join('\n      '))
  eq([s.verdict, s.exitCode, s.clean], ['PASS', 0, true])
  eq(r.exitCode, 0)
  eq(s.claims.inventory, 'PASS')
  eq(s.claims.static, 'PASS')
  eq(s.claims.functional, 'NOT-RUN')
  ok(/NOT proof|does not show that any feature works/.test(s.proofStatement), 'the proof statement must say what a PASS does not prove')
  eq(r.report.schema, 'dsh-parity-report/1')
  ok(/^[a-f0-9]{64}$/.test(r.report.reportDigest), 'report digest')
})

test('clean world: report is deterministic, machine-readable and free of local paths', async () => {
  const w = buildWorld()
  const a = await audit(w)
  const b = await audit(w)
  eq(a.report.reportDigest, b.report.reportDigest, 'two runs on the same tree must give the same digest')
  const roundTrip = await audit(w, { policy: JSON.parse(JSON.stringify(w.policy)) })
  eq(roundTrip.report.reportDigest, a.report.reportDigest, 'a policy that went through JSON must audit identically')
  const text = JSON.stringify(a.report)
  ok(!text.includes(ROOT) && !text.includes(ROOT.replaceAll('\\', '/')), 'the report must not contain the temp directory')
  const user = os.userInfo().username
  if (user.length > 2) ok(!new RegExp('(?<![\\w-])' + user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w-])').test(text), 'the report must not contain the OS user name')
  const shown = await audit(w, { showPaths: true })
  ok(JSON.stringify(shown.report).includes(path.basename(w.dir)), '--show-paths keeps the paths')
  eq(a.report.checks.map(c => c.id).length, new Set(a.report.checks.map(c => c.id)).size, 'check ids are unique')
  for (const c of a.report.checks) ok(['inventory', 'static', 'functional'].includes(c.proof), c.id + ' has a proof level')
})

// ───────────────────────── tests: packages and versions ─────────────────────────
test('removed package is caught (versions, lock closure, files, pins)', async () => {
  const w = buildWorld()
  fs.rmSync(agFile(w, 'left-pad'), { recursive: true })
  const r = await audit(w)
  eq(r.exitCode, 1)
  expectFinding(r, 'PK-001', 'PKG-REMOVED', 'left-pad')
  expectFinding(r, 'PK-002', 'CLOSURE-MISSING', 'left-pad')
  expectFinding(r, 'FL-001', 'FILE-MISSING', 'left-pad/index.js')
  expectFinding(r, 'PN-001', 'PIN-MISSING', 'left-pad')
})
test('upgraded package is caught and labelled an upgrade', async () => {
  const w = buildWorld()
  edit(agFile(w, 'left-pad/package.json'), t => t.replace('"1.0.0"', '"1.0.1"'))
  const r = await audit(w)
  eq(r.exitCode, 1)
  const f = expectFinding(r, 'PK-001', 'PKG-VERSION', 'left-pad')
  eq(f.direction, 'upgrade')
  expectFinding(r, 'PN-001', 'PIN-VERSION', 'left-pad')
  expectFinding(r, 'PK-002', 'CLOSURE-VERSION')
})
test('downgraded official package is caught and labelled a downgrade', async () => {
  const w = buildWorld()
  edit(agFile(w, NS + 'dsh-tool-echo/package.json'), t => t.replace(ENGINE, '8.9.0'))
  const r = await audit(w)
  eq(r.exitCode, 1)
  eq(expectFinding(r, 'PK-001', 'PKG-VERSION', 'dsh-tool-echo').direction, 'downgrade')
  expectFinding(r, 'PK-004', 'INV-UNKNOWN-VERSION')
  expectFinding(r, 'PK-004', 'INV-COUNT', 'engineTrainPackages')
})
test('engine upgrade in both trees: a policy written for another engine fails until it is re-pinned', async () => {
  const w = buildWorld()
  bothTrees(w, NS + 'dsh/package.json', t => t.replace(ENGINE, '9.1.0'))
  const r = await audit(w)
  expectFinding(r, 'PK-004', 'INV-POLICY-ENGINE')
  expectStatus(r, 'PK-004', 'FAIL')
  expectFinding(r, 'PN-001', 'PIN-VERSION', NS + 'dsh')
  eq(r.exitCode, 1, 'an engine the policy was not written for is never a pass, with or without --strict')
})
test('same-version content change is caught as an unregistered change', async () => {
  const w = buildWorld()
  edit(agFile(w, 'left-pad/index.js'), t => t + '// tampered\n')
  const r = await audit(w)
  eq(r.exitCode, 1)
  expectFinding(r, 'FL-001', 'FILE-CHANGED', 'left-pad/index.js')
  eq(check(r, 'PK-001').status, 'PASS', 'versions alone cannot see it, which is why FL-001 exists')
})
test('unexpected extra package is caught', async () => {
  const w = buildWorld()
  const dir = agFile(w, 'extra-lib')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'package.json'), j({ name: 'extra-lib', version: '1.0.0' }))
  const r = await audit(w)
  expectFinding(r, 'PK-001', 'PKG-ADDED', 'extra-lib')
  expectFinding(r, 'PK-002', 'CLOSURE-EXTRA', 'extra-lib')
  expectFinding(r, 'FL-001', 'FILE-ADDED', 'extra-lib/package.json')
})
test('official inventory: package added, non-train dependency upgraded, bundle removed', async () => {
  let w = buildWorld()
  for (const nm of [agFile, stockFile]) {
    fs.mkdirSync(nm(w, NS + 'dsh-tool-new/lib'), { recursive: true })
    fs.writeFileSync(nm(w, NS + 'dsh-tool-new/package.json'), j(official('dsh-tool-new', ENGINE)))
    fs.writeFileSync(nm(w, NS + 'dsh-tool-new/lib/index.js'), 'export const n = 1\n')
  }
  let r = await audit(w)
  expectFinding(r, 'PK-004', 'INV-COUNT', 'officialPackages')
  expectFinding(r, 'PK-004', 'INV-COUNT', 'toolPackages')
  w = buildWorld()
  bothTrees(w, NS + 'cordis/package.json', t => t.replace('"1.0.0"', '"1.1.0"'))
  r = await audit(w)
  eq(expectFinding(r, 'PK-004', 'INV-NONTRAIN-VERSION', 'cordis').message.startsWith('upgrade'), true)
  w = buildWorld()
  removeBoth(w, NS + 'dsh-web-app')
  r = await audit(w)
  expectFinding(r, 'PK-004', 'INV-COUNT', 'bundles')
  expectFinding(r, 'OF-004', 'LISTS-MEMBER-ABSENT')
  expectFinding(r, 'RG-001', 'PROFILE-BUNDLE-FILE')
})

// ───────────────────────── tests: modifications and files ─────────────────────────
test('modification reverted to upstream bytes is caught twice (FL-001, FL-003)', async () => {
  const w = buildWorld()
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), STOCK_CLIENT)
  const r = await audit(w)
  eq(r.exitCode, 1)
  expectFinding(r, 'FL-001', 'FILE-REVERTED')
  expectFinding(r, 'FL-003', 'MOD-REVERTED')
})
test('modification with its marker removed but upstream text restored is caught as both missing and present', async () => {
  const w = buildWorld()
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), STOCK_CLIENT + '// not the patch\n')
  const r = await audit(w)
  expectFinding(r, 'FL-003', 'MOD-MARKER-MISSING')
  expectFinding(r, 'FL-003', 'MOD-ORIGINAL-PRESENT')
})
test('modification damaged in place is caught', async () => {
  const w = buildWorld()
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), 'something else entirely\n')
  const r = await audit(w)
  expectFinding(r, 'FL-003', 'MOD-MARKER-MISSING')
  eq(check(r, 'FL-001').status, 'PASS', 'a registered file may differ from stock; FL-003 is the one that judges its content')
})
test('upstream drift under a modification (stock no longer matches the pin) is caught', async () => {
  const w = buildWorld()
  fs.writeFileSync(stockFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), 'UPSTREAM-TEXT {turns} turns (new upstream wording)\n')
  const r = await audit(w)
  eq(r.exitCode, 1)
  ok(live(r, 'FL-004').some(f => /STOCK|DRIFT/.test(f.code)), 'FL-004 should report the stock drift, got ' + codes(r, 'FL-004').join(','))
})
test('unregistered modification, stray file and staging leak are caught', async () => {
  const w = buildWorld()
  edit(agFile(w, NS + 'dsh-base/lib/index.js'), t => t + '// extra\n')
  fs.writeFileSync(agFile(w, NS + 'dsh-base/lib/extra.js'), 'x\n')
  fs.writeFileSync(agFile(w, NS + 'dsh-base/lib/index.js.map'), '{}\n')
  const r = await audit(w)
  expectFinding(r, 'FL-001', 'FILE-CHANGED', 'dsh-base/lib/index.js')
  expectFinding(r, 'FL-001', 'FILE-ADDED', 'dsh-base/lib/extra.js')
  expectFinding(r, 'FL-002', 'STAGING-LEAK', 'index.js.map')
})
test('a link inside the AG tree is caught', async () => {
  const w = buildWorld()
  try {
    fs.symlinkSync(agFile(w, 'left-pad'), agFile(w, 'left-pad-link'), process.platform === 'win32' ? 'junction' : 'dir')
  } catch (e) {
    skip('cannot create a directory link here (' + e.code + ')')
  }
  const r = await audit(w)
  expectFinding(r, 'IN-002', 'TREE-SYMLINK', 'left-pad-link')
  eq(r.exitCode, 1)
})
test('declared entry missing from AG only fails; missing from stock too must be on record', async () => {
  let w = buildWorld()
  fs.rmSync(agFile(w, NS + 'dsh-tool-echo/lib/index.js'))
  let r = await audit(w)
  expectFinding(r, 'OF-001', 'ENTRY-MISSING', 'dsh-tool-echo')
  expectFinding(r, 'FL-001', 'FILE-MISSING')
  w = buildWorld()
  removeBoth(w, NS + 'dsh-tool-echo/lib/index.js')
  r = await audit(w)
  eq(check(r, 'FL-001').status, 'PASS', 'both trees agree, so only the declaration check can see it')
  const unrecorded = live(r, 'OF-001').filter(f => f.code === 'DECLARED-ABSENT-UNRECORDED')
  ok(unrecorded.length >= 1, 'an entry that is missing from both trees must not pass silently')
  expectStatus(r, 'OF-001', 'FAIL')
  const keys = unrecorded.map(f => f.subject)
  const policy = { ...w.policy, declaredAbsentUpstream: keys }
  r = await audit(w, { policy })
  expectStatus(r, 'OF-001', 'PASS')
  ok(check(r, 'OF-001').findings.some(f => f.code === 'DECLARED-ABSENT-UPSTREAM'), 'a recorded one is still listed (INFO)')
})
test('runtime shell: stray or unregistered entry fails, missing adapter fails, wrong or changed node.exe fails', async () => {
  let w = buildWorld()
  fs.writeFileSync(path.join(w.ag, 'stray.txt'), 'x')
  for (const root of [w.ag, path.join(w.desktop, 'runtime')]) fs.writeFileSync(path.join(root, 'ag-ui', 'extra.mjs'), 'export const x = 1\n')
  let r = await audit(w)
  expectFinding(r, 'RT-001', 'TOP-UNKNOWN', 'stray.txt')
  const extra = expectFinding(r, 'RT-001', 'TOP-UNKNOWN', 'ag-ui/extra.mjs')
  eq(extra.repin, { at: 'adapters.ui', add: 'extra.mjs' }, 'an unregistered adapter carries the re-pin it would need')
  expectStatus(r, 'RT-001', 'FAIL')
  eq(r.exitCode, 1, 'an unregistered runtime entry fails without --strict')
  eq(check(r, 'AD-001').status, 'PASS', 'packaged and source agree; only the policy knows the file is unregistered')
  w = buildWorld()
  fs.writeFileSync(path.join(w.ag, 'Node-LICENSE.txt'), 'another licence\n')
  r = await audit(w)
  expectFinding(r, 'RT-002', 'NODE-LICENSE')
  w = buildWorld()
  fs.rmSync(path.join(w.ag, 'presets.mjs'))
  r = await audit(w)
  expectFinding(r, 'RT-001', 'TOP-MISSING', 'presets.mjs')
  w = buildWorld()
  fs.writeFileSync(path.join(w.ag, 'node.exe'), Buffer.concat([peStub(), Buffer.from('patched')]))
  r = await audit(w)
  expectFinding(r, 'RT-003', 'NODE-DIFFERS')
  w = buildWorld()
  const mac = Buffer.alloc(256)
  mac.writeUInt32LE(0xfeedfacf, 0)
  mac.writeUInt32LE(0x0100000c, 4)
  fs.writeFileSync(path.join(w.ag, 'node.exe'), mac)
  r = await audit(w)
  expectFinding(r, 'RT-002', 'NODE-ARCH')
  w = buildWorld()
  edit(path.join(w.ag, 'primary-runtime', 'runtime.json'), t => t.replace(ENGINE, '8.0.0'))
  r = await audit(w)
  expectFinding(r, 'RT-004', 'PRIMARY-ENGINE')
})

// ───────────────────────── tests: pins, lock, stamps, build-script pins ─────────────────────────
test('manifest drift: range pin, lock specifier and stale stock fingerprint', async () => {
  const w = buildWorld()
  edit(path.join(w.desktop, 'package.json'), t => t.replace('"left-pad": "1.0.0"', '"left-pad": "^1.0.0"'))
  const r = await audit(w)
  eq(r.exitCode, 1)
  expectFinding(r, 'PN-001', 'PIN-RANGE', 'left-pad')
  expectFinding(r, 'PN-002', 'LOCK-SPECIFIER')
  expectFinding(r, 'PN-003', 'FP-STALE')
  expectFinding(r, 'PN-003', 'FP-COPY', 'package.json')
})
test('an unparseable lockfile makes the lock checks NOT-RUN with the reason, never a silent pass', async () => {
  const w = buildWorld()
  edit(path.join(w.desktop, 'pnpm-lock.yaml'), t => t + '\nthis line is not yaml at all\n')
  const r = await audit(w)
  for (const id of ['PN-002', 'PK-002', 'PK-003']) {
    expectStatus(r, id, 'NOT-RUN')
    ok(/could not be parsed/.test(check(r, id).reason), id + ' reason should say the lock could not be parsed: ' + check(r, id).reason)
  }
  ok(r.report.summary.notRunChecks.some(n => n.id === 'PK-002' && n.required), 'required NOT-RUN checks are listed in the summary')
  ok([1, 3].includes(r.exitCode), 'exit must be FAIL or INCOMPLETE, got ' + r.exitCode)
})
test('engine-version stamp: changed build script, missing stamp', async () => {
  let w = buildWorld()
  edit(path.join(w.desktop, 'scripts', 'runtime.mjs'), t => t + '// edited after the build\n')
  let r = await audit(w)
  const f = expectFinding(r, 'PN-004', 'STAMP-MISMATCH')
  ok(typeof f.expected === 'string' && typeof f.actual === 'string' && f.expected !== f.actual, 'mismatch carries expected and actual')
  w = buildWorld()
  fs.rmSync(path.join(w.ag, 'engine-version'))
  r = await audit(w)
  expectFinding(r, 'PN-004', 'STAMP-MISSING')
  expectFinding(r, 'RT-001', 'TOP-MISSING', 'engine-version')
})
test('a BOM in a build script is hashed the way the build reads it', async () => {
  const w = buildWorld()
  const f = path.join(w.desktop, 'scripts', 'runtime.mjs')
  fs.writeFileSync(f, '﻿' + readFile(f))
  restamp(w, ['runtime.mjs', 'ui-copy.mjs'])
  const r = await audit(w)
  expectStatus(r, 'PN-004', 'PASS')
})
test('build-script pins: new unmodelled pin and a pin the scripts dropped', async () => {
  let w = buildWorld()
  edit(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), t => t.replace(']\n', "  ,[\n    'dsh-client-ui-new',\n    '" + hex('new') + "',\n    source => source\n  ]\n]\n"))
  let r = await audit(w)
  const f = expectFinding(r, 'PN-005', 'UNMODELLED-PIN')
  eq(f.receipt, 'dsh-client-ui-new', 'the finding names the receipt the pin belongs to')
  w = buildWorld()
  edit(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), t => t.replace(sha(STOCK_CLIENT), 'removed'))
  r = await audit(w)
  expectFinding(r, 'PN-005', 'STALE-POLICY-PIN')
})
test('upstream source pins: wrong release and a re-hashed source that changed', async () => {
  let w = buildWorld()
  edit(path.join(w.desktop, 'scripts', 'dsh-sources.json'), t => t.replace('dsh-v' + ENGINE, 'dsh-v9.9.9'))
  let r = await audit(w)
  expectFinding(r, 'PN-006', 'SOURCES-RELEASE')
  w = buildWorld()
  fs.mkdirSync(path.join(w.desktop, '.tmp-upstream', 'upstream'), { recursive: true })
  fs.writeFileSync(path.join(w.desktop, '.tmp-upstream', 'upstream', 'a.txt'), 'seed-a')
  r = await audit(w)
  expectStatus(r, 'PN-006', 'PASS')
  ok(/1 re-hashed/.test(check(r, 'PN-006').summary), 'the pinned source was actually re-hashed: ' + check(r, 'PN-006').summary)
  fs.writeFileSync(path.join(w.desktop, '.tmp-upstream', 'upstream', 'a.txt'), 'changed')
  r = await audit(w)
  expectFinding(r, 'PN-006', 'SOURCES-HASH')
})

// ───────────────────────── tests: registration rows and AG overrides ─────────────────────────
test('registration: a row removed from the AG bundle files is caught', async () => {
  const w = buildWorld()
  edit(agFile(w, NS + 'dsh-base/cordis.patch.yml'), t => t.replace("  - id: dsh-chat\n    name: '@deepseek-ai/dsh-chat'\n", ''))
  const r = await audit(w)
  expectFinding(r, 'RG-001', 'ROW-REMOVED', 'dsh-chat')
  expectFinding(r, 'RG-001', 'ROWS-COUNT')
  expectFinding(r, 'RG-002', 'OVERLAY-TARGET-MISSING', 'dsh-chat')
})
test('overrides: lost host disable and a missing inserted module are caught', async () => {
  let w = buildWorld()
  for (const f of [path.join(w.ag, 'host.mjs'), path.join(w.desktop, 'runtime', 'host.mjs')]) edit(f, t => t.replace("{ id: 'dsh-account', disabled: true },\n    ", ''))
  let r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-HOST-DISABLE-LOST', 'dsh-account')
  eq(check(r, 'AD-001').status, 'PASS', 'packaged and source agree; only the policy knows the disable must stay')
  w = buildWorld()
  fs.rmSync(path.join(w.ag, 'ag-ui', 'index.mjs'))
  r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-MODULE-MISSING', 'ag-ui')
  expectFinding(r, 'RT-001', 'TOP-MISSING', 'index.mjs')
})
test('overrides: a target row that disappears upstream is a dead override unless recorded with evidence', async () => {
  const w = buildWorld()
  bothTrees(w, NS + 'dsh-base/cordis.patch.yml', t => t.replace('id: dsh-chat', 'id: dsh-chat-renamed'))
  let r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-TARGET-MISSING', 'dsh-chat')
  const known = ev => ({ ...w.policy, overlay: { ...w.policy.overlay, knownAbsent: { 'host.patch': { 'dsh-chat': { reason: 'renamed on purpose in this test', ...(ev ? { evidence: ev } : {}) } } } } })
  r = await audit(w, { policy: known({ file: 'dsh/lib/index.js', contains: 'engine' }) })
  expectStatus(r, 'RG-002', 'PASS')
  ok(check(r, 'RG-002').findings.some(f => f.code === 'OVERLAY-TARGET-MISSING' && f.severity === 'INFO'), 'known-absent stays visible as INFO')
  r = await audit(w, { policy: known({ file: 'dsh/lib/index.js', contains: 'no such text' }) })
  expectFinding(r, 'RG-002', 'OVERLAY-JUSTIFICATION-STALE')
  r = await audit(w, { policy: known({ file: 'dsh/docs/gone.md', contains: 'x' }) })
  expectFinding(r, 'RG-002', 'OVERLAY-JUSTIFICATION-UNVERIFIABLE')
  const back = buildWorld()
  r = await audit(back, { policy: { ...back.policy, overlay: { ...back.policy.overlay, knownAbsent: { 'host.patch': { 'dsh-chat': { reason: 'was absent once' } } } } } })
  expectFinding(r, 'RG-002', 'OVERLAY-KNOWN-ABSENT-PRESENT', 'dsh-chat')
})
test('overrides: an insert that upstream already defines in every patched profile is flagged', async () => {
  const w = buildWorld()
  bothTrees(w, NS + 'dsh-base/cordis.patch.yml', t => t.replace('- insert:\n', "- insert:\n  - id: ag-ui\n    name: '@deepseek-ai/ag-ui-upstream'\n"))
  const r = await audit(w, { policy: { ...w.policy, recordedRows: {} } })
  expectFinding(r, 'RG-002', 'OVERLAY-INSERT-COLLIDES', 'ag-ui')
})
probeTest('presets: not executed without --probe; with it, evaluated in a sandbox that catches a changed compaction and refuses impure code', async () => {
  let w = buildWorld()
  let r = await audit(w)
  expectStatus(r, 'RG-003', 'NOT-RUN')
  ok(/--probe was not given/.test(check(r, 'RG-003').reason) && !check(r, 'RG-003').required, 'RG-003 is opt-in: ' + check(r, 'RG-003').reason)
  eq(check(r, 'RG-003').proof, 'functional', 'evaluating code is functional evidence, not static')
  r = await audit(w, { probe: true })
  expectStatus(r, 'RG-003', 'PASS')
  for (const f of [path.join(w.ag, 'presets.mjs'), path.join(w.desktop, 'runtime', 'presets.mjs')]) edit(f, t => t.replace('maxTokens: 4096', 'maxTokens: 8192'))
  r = await audit(w, { probe: true })
  expectFinding(r, 'RG-003', 'PRESETS-COMPACTION')
  w = buildWorld()
  for (const f of [path.join(w.ag, 'presets.mjs'), path.join(w.desktop, 'runtime', 'presets.mjs')]) edit(f, t => t + 'export const leak = import("node:fs")\n')
  r = await audit(w, { probe: true })
  expectFinding(r, 'RG-003', 'PRESETS-IMPURE')
  // the sandbox itself, below the purity gate: no other file is readable and code generation is off
  const outside = path.join(w.dir, 'outside.txt')
  fs.writeFileSync(outside, 'private\n')
  const peek = path.join(w.dir, 'peek-presets.mjs')
  fs.writeFileSync(peek, "import fs from 'node:fs'\nexport const s = fs.readFileSync(" + JSON.stringify(outside) + ", 'utf8')\nexport function compaction() { return null }\n")
  eq([P.evaluatePresetsSandboxed(peek).ok, P.evaluatePresetsSandboxed(peek).code], [false, 'ERR_ACCESS_DENIED'], 'a read outside presets.mjs is denied')
  const gen = path.join(w.dir, 'gen-presets.mjs')
  fs.writeFileSync(gen, "export const v = new Function('return 1')()\n")
  eq(P.evaluatePresetsSandboxed(gen).ok, false, 'code generation from strings is refused')
  const good = P.evaluatePresetsSandboxed(path.join(w.ag, 'presets.mjs'))
  eq([good.ok, good.compaction.id], [true, 'compaction-basic'])
})

// ───────────────────────── tests: adapters, imports, client graph, official lists ─────────────────────────
test('adapters: stale packaged copy and a missing source are caught', async () => {
  let w = buildWorld()
  edit(path.join(w.desktop, 'runtime', 'host.mjs'), t => t + '// changed after the build\n')
  let r = await audit(w)
  expectFinding(r, 'AD-001', 'ADAPTER-STALE', 'host.mjs')
  w = buildWorld()
  fs.rmSync(path.join(w.desktop, 'runtime', 'ag-ui', 'index.mjs'))
  r = await audit(w)
  expectFinding(r, 'AD-001', 'ADAPTER-MISSING-SOURCE', 'ag-ui/index.mjs')
})
test('import contract: removed export, removed package and an export that cannot be proven', async () => {
  let w = buildWorld()
  bothTrees(w, NS + 'cordis/lib/index.js', t => t.replace('export class Context {}\n', ''))
  let r = await audit(w)
  expectFinding(r, 'AD-002', 'IMPORT-NAME-MISSING', 'Context')
  w = buildWorld()
  removeBoth(w, NS + 'cordis')
  r = await audit(w)
  expectFinding(r, 'AD-002', 'IMPORT-PKG-MISSING', NS + 'cordis')
  w = buildWorld()
  for (const f of [agFile, stockFile]) fs.writeFileSync(f(w, NS + 'cordis/lib/index.js'), 'module.exports = { Context: class {} }\n')
  r = await audit(w)
  expectFinding(r, 'AD-002', 'IMPORT-UNVERIFIED', 'Context')
  expectStatus(r, 'AD-002', 'WARN')
  eq(check(r, 'AD-002').counts.unverified, 1, 'unverifiable names are counted, not skipped')
})
test('import statements are read from statements, not from the word "import" inside strings', async () => {
  const w = buildWorld()
  const body = "const kind = 'import' || 'x'\nconst s = \"import 'not-a-package'\"\nexport const type = kind === 'import'\n"
  for (const f of [path.join(w.ag, 'ag-ui', 'index.mjs'), path.join(w.desktop, 'runtime', 'ag-ui', 'index.mjs')]) fs.writeFileSync(f, body)
  const r = await audit(w)
  expectStatus(r, 'AD-002', 'PASS')
  ok(!live(r, 'AD-002').some(f => /not-a-package/.test(f.subject)), 'no phantom specifier')
})
test('client graph and official lists: dangling inject, missing list, listed bundle that is not installed', async () => {
  let w = buildWorld()
  bothTrees(w, NS + 'dsh-client-ui-chat/package.json', t => t.replace('@deepseek-ai/dsh-base', '@deepseek-ai/dsh-missing'))
  let r = await audit(w)
  expectFinding(r, 'OF-003', 'CLIENT-REF-MISSING', 'dsh-client-ui-chat')
  w = buildWorld()
  bothTrees(w, NS + 'dsh-official-bundles/lib/index.js', t => t.replace(/const OPTIONAL_BUNDLES = .*\n/, ''))
  r = await audit(w)
  expectFinding(r, 'OF-004', 'LISTS-LIST-MISSING', 'OPTIONAL_BUNDLES')
  w = buildWorld()
  bothTrees(w, NS + 'dsh-official-bundles/lib/index.js', t => t.replace('["@deepseek-ai/dsh-web-app"];', '["@deepseek-ai/dsh-web-app", "@deepseek-ai/dsh-ghost"];'))
  r = await audit(w)
  expectFinding(r, 'OF-004', 'LISTS-MEMBER-ABSENT')
})
test('bundles: a bundle whose declared patch file is gone, and a bundle removed from AG only', async () => {
  let w = buildWorld()
  removeBoth(w, NS + 'dsh-base/cordis.patch.yml')
  let r = await audit(w)
  expectFinding(r, 'OF-002', 'BUNDLE-PATCH-MISSING', 'dsh-base')
  w = buildWorld()
  edit(agFile(w, NS + 'dsh-tool-echo/package.json'), t => t.replace('"main"', '"dsh": {"bundle": {"patch": "./x.yml"}}, "main"'))
  r = await audit(w)
  expectFinding(r, 'OF-002', 'BUNDLE-ADDED', 'dsh-tool-echo')
})

// ───────────────────────── tests: missing inputs are explicit, never silent ─────────────────────────
test('without --stock: INCOMPLETE (exit 3), every check still listed, stock checks say NOT-RUN and why', async () => {
  const w = buildWorld()
  const full = await audit(w)
  const r = await audit(w, { stock: null })
  eq(r.report.checks.map(c => c.id), full.report.checks.map(c => c.id), 'no check may disappear when an input is missing')
  eq([r.report.summary.verdict, r.exitCode], ['INCOMPLETE', 3])
  for (const id of ['RT-003', 'PN-003', 'PN-004', 'PK-001', 'PK-003', 'FL-001', 'FL-004']) {
    expectStatus(r, id, 'NOT-RUN')
    ok(/--stock/.test(check(r, id).reason), id + ' should say that --stock is missing: ' + check(r, id).reason)
  }
  for (const id of ['RT-002', 'PN-001', 'PN-002', 'PK-002', 'FL-003', 'OF-001', 'AD-002']) expectStatus(r, id, 'PASS')
  ok(r.report.summary.claims.inventory === 'INCOMPLETE', 'the inventory claim must not read PASS')
})
test('without --desktop: INCOMPLETE, the pin, lock and adapter-source checks are NOT-RUN', async () => {
  const w = buildWorld()
  const r = await audit(w, { desktop: null })
  eq([r.report.summary.verdict, r.exitCode], ['INCOMPLETE', 3])
  for (const id of ['PN-001', 'PN-002', 'PN-003', 'PN-004', 'PN-005', 'PN-006', 'PK-002', 'PK-003', 'AD-001']) {
    expectStatus(r, id, 'NOT-RUN')
    ok(/--desktop|desktop\//.test(check(r, id).reason), id + ' reason: ' + check(r, id).reason)
  }
})
test('a failing check outranks missing inputs: FAIL (exit 1), and the NOT-RUN list is still reported', async () => {
  const w = buildWorld()
  fs.rmSync(agFile(w, 'left-pad'), { recursive: true })
  const r = await audit(w, { desktop: null })
  eq([r.report.summary.verdict, r.exitCode], ['FAIL', 1])
  ok(r.report.summary.notRunChecks.length > 0, 'not-run checks stay listed next to the failure')
})
test('layout: accepted shapes, ambiguity, missing install, files and wrong platform', async () => {
  const w = buildWorld()
  const app = path.join(w.dir, 'AG Desktop')
  fs.cpSync(w.ag, path.join(app, 'resources', 'runtime'), { recursive: true })
  eq(P.resolveLayout(app, 'ag').via, 'Windows app directory')
  eq(P.resolveLayout(w.agNm, 'ag').via, 'path is itself a node_modules directory')
  eq(P.resolveLayout(w.ag, 'ag').via, 'runtime root / stock install root')
  const parent = path.join(w.dir, 'two')
  fs.cpSync(w.ag, path.join(parent, 'a', 'resources', 'runtime'), { recursive: true })
  fs.cpSync(w.ag, path.join(parent, 'b', 'resources', 'runtime'), { recursive: true })
  const amb = await throwsUsage(async () => P.resolveLayout(parent, 'ag'), /ambiguous/)
  eq(amb.extra.matches.length, 2)
  fs.mkdirSync(path.join(w.dir, 'empty'))
  const none = await throwsUsage(async () => P.resolveLayout(path.join(w.dir, 'empty'), 'ag'), /no DSH install found/)
  ok(none.extra.probes.length > 3, 'the error lists every place it looked')
  await throwsUsage(async () => P.resolveLayout(path.join(w.dir, 'does-not-exist'), 'ag'), /does not exist/)
  fs.writeFileSync(path.join(w.dir, 'app.asar'), 'x')
  await throwsUsage(async () => P.resolveLayout(path.join(w.dir, 'app.asar'), 'ag'), /asar/)
  await throwsUsage(() => P.runAudit({ ag: w.ag, stock: w.stock, desktop: w.desktop, policy: { ...w.policy, target: 'darwin-arm64' } }), /looks like win32-x64/)
  await throwsUsage(() => P.runAudit({ ag: w.ag, stock: w.stock, target: 'darwin-arm64' }), /looks like win32-x64/)
  await throwsUsage(() => P.runAudit({ ag: w.ag, stock: w.stock, desktop: path.join(w.dir, 'nowhere') , policy: w.policy }), /--desktop/)
})

// ───────────────────────── tests: waivers, strict mode, limits ─────────────────────────
test('waivers: whole check or one finding code, always visible, never a clean pass', async () => {
  const w = buildWorld()
  fs.writeFileSync(agFile(w, NS + 'dsh-base/lib/extra.js'), 'x\n')
  const raw = await audit(w)
  eq(raw.exitCode, 1)
  const waivedAll = await audit(w, { waive: raw.report.summary.failedChecks })
  eq([waivedAll.report.summary.verdict, waivedAll.exitCode, waivedAll.report.summary.clean], ['PASS', 0, false])
  ok(waivedAll.report.summary.waivedChecks.includes('FL-001'), 'waived checks are listed')
  ok(waivedAll.report.checks.find(c => c.id === 'FL-001').findings.every(f => f.waived), 'waived findings stay in the report, marked waived')
  eq(waivedAll.report.summary.claims.inventory, 'PASS-WITH-WAIVERS')
  ok(/NOT proven/.test(waivedAll.report.summary.proofStatement), 'the proof statement says waived checks are not proven')
  const one = await audit(w, { waive: ['FL-001:FILE-ADDED', 'FL-001:NO-SUCH-CODE'] })
  expectStatus(one, 'FL-001', 'WAIVED')
  eq(one.report.summary.unusedWaivers, ['FL-001:NO-SUCH-CODE'])
  const other = await audit(w, { waive: ['FL-001:FILE-CHANGED'] })
  expectStatus(other, 'FL-001', 'FAIL')
  eq(other.report.summary.unusedWaivers, ['FL-001:FILE-CHANGED'], 'a waiver for a code that did not occur does not hide a different failure')
  const text = P.renderText(waivedAll.report)
  ok(/VERDICT PASS WITH WAIVERS/.test(text), 'the text report says WITH WAIVERS')
})
/** A world whose only finding is a WARN: an engine export AD-002 cannot prove statically (CommonJS). */
function warnWorld() {
  const w = buildWorld()
  for (const f of [agFile, stockFile]) fs.writeFileSync(f(w, NS + 'cordis/lib/index.js'), 'module.exports = { Context: class {} }\n')
  return w
}
test('--strict turns warnings into failures and refuses waivers; --max-findings truncates but still counts; --hash-limit-mb is announced', async () => {
  const w = warnWorld()
  const plain = await audit(w)
  eq([plain.exitCode, plain.report.summary.warnedChecks], [0, ['AD-002']])
  const strict = await audit(w, { strict: true })
  eq(strict.exitCode, 1)
  ok(strict.report.summary.failedChecks.includes('AD-002'))
  eq(strict.report.summary.levels.static.failed, ['AD-002'], 'the strict failure is attributed to the static level')
  await throwsUsage(() => audit(w, { strict: true, waive: ['AD-002'] }), /--strict does not accept --waive/)
  const w2 = buildWorld()
  for (let i = 0; i < 30; i++) fs.writeFileSync(agFile(w2, 'left-pad/extra' + i + '.js'), 'x' + i)
  const r = await audit(w2, { maxFindings: 5 })
  const c = check(r, 'FL-001')
  eq([c.status, c.findings.length, c.findingsTruncated, c.findingsTotal], ['FAIL', 5, 25, 30])
  const w3 = buildWorld()
  edit(agFile(w3, 'left-pad/index.js'), t => t.replace('x => x', 'y => y'))
  eq(check(await audit(w3), 'FL-001').status, 'FAIL', 'a same-size edit is caught when every byte is hashed')
  const lim = await audit(w3, { hashLimitMb: 0.00001 })
  expectFinding(lim, 'IN-003', 'HASH-SIZE-ONLY')
  eq(check(lim, 'FL-001').status === 'PASS' || live(lim, 'FL-001').every(f => f.code === 'FILE-SIZE-ONLY'), true, 'with a size-only limit the same edit is invisible, and the tool says so (IN-003)')
})

// ───────────────────────── tests: baselines ─────────────────────────
test('baseline: write from a clean audit, compare unchanged, provenance recorded', async () => {
  const w = buildWorld()
  const file = path.join(w.dir, 'base.json')
  const first = await audit(w, { writeBaseline: file })
  eq(first.report.meta.baselineWritten.recordedVerdict, 'PASS')
  const base = JSON.parse(readFile(file))
  eq([base.schema, base.recordedWith.verdict], ['dsh-parity-baseline/1', 'PASS'])
  ok(Object.keys(base.packages).length === 8 && Object.values(base.packages).every(p => /^[a-f0-9]{64}$/.test(p.tree)), 'every package has a content digest')
  const again = await audit(w, { baseline: file })
  expectStatus(again, 'BL-001', 'PASS')
  eq(again.exitCode, 0)
})
test('baseline: every kind of silent change is reported with its own code', async () => {
  const cases = [
    ['BL-PKG-REMOVED', w => fs.rmSync(agFile(w, 'left-pad'), { recursive: true })],
    ['BL-PKG-VERSION', w => edit(agFile(w, 'left-pad/package.json'), t => t.replace('"1.0.0"', '"1.0.1"'))],
    ['BL-PKG-CONTENT', w => edit(agFile(w, 'left-pad/index.js'), t => t + '// same version, new bytes\n')],
    ['BL-PKG-ADDED', w => {
      fs.mkdirSync(agFile(w, 'extra-lib'))
      fs.writeFileSync(agFile(w, 'extra-lib/package.json'), j({ name: 'extra-lib', version: '1.0.0' }))
    }],
    ['BL-MOD-CHANGED', w => fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), AG_CLIENT + '// v2\n')],
    ['BL-ADAPTER-CHANGED', w => edit(path.join(w.ag, 'presets.mjs'), t => t + '// tweak\n')],
    ['BL-OVERLAY', w => edit(path.join(w.ag, 'host.mjs'), t => t.replace("{ id: 'dsh-account', disabled: true },\n    ", ''))],
    ['BL-LIST', w => edit(agFile(w, NS + 'dsh-official-bundles/lib/index.js'), t => t.replace('["@deepseek-ai/dsh-web-app"];', '["@deepseek-ai/dsh-web-app", "@deepseek-ai/dsh-base"];'))],
    ['BL-ROWS', w => edit(agFile(w, NS + 'dsh-web-app/cordis.patch.yml'), t => t + "  - id: dsh-extra\n    name: '@deepseek-ai/dsh-extra'\n")],
    ['BL-TOP-CHANGED', w => fs.writeFileSync(path.join(w.ag, 'engine-version'), hex('another build'))],
    ['BL-ENGINE', w => edit(agFile(w, NS + 'dsh/package.json'), t => t.replace(ENGINE, '9.1.0'))],
    ['BL-MANIFEST', w => edit(path.join(w.desktop, 'package.json'), t => t.replace('"left-pad": "1.0.0"', '"left-pad": "1.0.0", "extra-lib": "1.0.0"'))],
    ['BL-LOCK-INTEGRITY', w => edit(path.join(w.desktop, 'pnpm-lock.yaml'), t => t.replace(/(left-pad@1\.0\.0':\n    resolution: \{integrity: sha512-)[0-9a-f]{24}/, '$1' + 'f'.repeat(24)))]
  ]
  for (const [code, mutate] of cases) {
    const w = buildWorld()
    const file = path.join(w.dir, 'base.json')
    await audit(w, { writeBaseline: file })
    mutate(w)
    const r = await audit(w, { baseline: file })
    ok(live(r, 'BL-001').some(f => f.code === code), code + ' not reported; got [' + live(r, 'BL-001').map(f => f.code).join(', ') + '] status ' + check(r, 'BL-001').status)
  }
})
test('baseline: recorded from a failing audit is marked not clean; bad baselines are rejected loudly', async () => {
  const w = buildWorld()
  fs.rmSync(agFile(w, 'left-pad'), { recursive: true })
  const file = path.join(w.dir, 'bad.json')
  const bad = await audit(w, { writeBaseline: file })
  eq(bad.report.meta.baselineWritten.recordedVerdict, 'FAIL')
  ok(/acknowledges a state the audit did not pass/.test(P.renderText(bad.report)), 'the text report says so')
  const fixed = buildWorld()
  expectFinding(await audit(fixed, { baseline: file }), 'BL-001', 'BL-NOT-CLEAN')
  const wrong = path.join(w.dir, 'wrong-schema.json')
  fs.writeFileSync(wrong, j({ schema: 'something-else/1' }))
  expectFinding(await audit(fixed, { baseline: wrong }), 'BL-001', 'BL-SCHEMA')
  const other = path.join(w.dir, 'other-target.json')
  fs.writeFileSync(other, j({ ...JSON.parse(readFile(file)), target: 'darwin-arm64' }))
  expectFinding(await audit(fixed, { baseline: other }), 'BL-001', 'BL-TARGET')
  fs.writeFileSync(path.join(w.dir, 'garbage.json'), '{not json')
  await throwsUsage(() => audit(fixed, { baseline: path.join(w.dir, 'garbage.json') }), /not valid JSON/)
  await throwsUsage(() => audit(fixed, { baseline: path.join(w.dir, 'missing.json') }), /not found/)
})

// ───────────────────────── unit tests: the building blocks ─────────────────────────
const lockText = lines => lines.join('\n') + '\n'
test('lock parser: plain entries, long "? key / : value" entries, platform fields, malformed input', () => {
  const lock = P.parseLock(
    lockText([
      "lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:', '      a:', '        specifier: 1.0.0', '        version: 1.0.0', '',
      'packages:', '', '  a@1.0.0:', '    resolution: {integrity: sha512-AAAA}', '', "  'b@2.0.0':", '    resolution: {integrity: sha512-BBBB}', '    os: [win32]', '    cpu: [x64]', '',
      'snapshots:', '', '  a@1.0.0:', '    dependencies:', '      b: 2.0.0(a@1.0.0)', '',
      "  ? 'b@2.0.0(a@1.0.0)'", '  : dependencies:', '      c: 3.0.0', '    optionalDependencies:', '      d: 4.0.0', '', "  ? 'c@3.0.0'", '  : {}', ''
    ])
  )
  eq([lock.lockfileVersion, lock.packages.size, lock.snapshots.size], ['9.0', 2, 3])
  eq(lock.packages.get('b@2.0.0').os, ['win32'])
  eq(lock.packages.get('b@2.0.0').cpu, ['x64'])
  eq(lock.snapshots.get('b@2.0.0(a@1.0.0)').dependencies, { c: '3.0.0' })
  eq(lock.snapshots.get('b@2.0.0(a@1.0.0)').optionalDependencies, { d: '4.0.0' })
  eq(lock.snapshots.get('c@3.0.0').dependencies, {})
  const bad = body => () => P.parseLock(lockText(["lockfileVersion: '9.0'", 'importers:', '  .:', '    dependencies: {}', 'packages:', 'snapshots:', ...body]))
  for (const [what, fn] of [
    ['garbage line', bad(['  this is not yaml'])],
    ['explicit key with no value line', bad(["  ? 'x@1.0.0'", "  'y@1.0.0': {}"])],
    ['value line with no explicit key', bad(['  : {}'])],
    ['unterminated explicit key', bad(["  ? 'x@1.0.0", '  : {}'])],
    ['wrong lockfile version', () => P.parseLock("lockfileVersion: '6.0'\nimporters:\npackages:\nsnapshots:\n")]
  ])
    try {
      fn()
      throw new Error(what + ' must raise a LockParseError')
    } catch (e) {
      ok(e instanceof P.LockParseError, what + ' must raise a LockParseError, got ' + (e?.stack ?? e))
    }
})
test('lock closure: platform-gated, policy-excluded and dangling entries', () => {
  const lock = P.parseLock(
    lockText([
      "lockfileVersion: '9.0'", 'importers:', '  .:', '    dependencies:', '      a:', '        specifier: 1.0.0', '        version: 1.0.0', '    optionalDependencies:', '      mac:', '        specifier: 1.0.0', '        version: 1.0.0', '      node-win-x64:', '        specifier: 1.0.0', '        version: 1.0.0',
      'packages:', '  a@1.0.0:', '    resolution: {integrity: sha512-A}', '  mac@1.0.0:', '    resolution: {integrity: sha512-M}', '    os: [darwin]', '  node-win-x64@1.0.0:', '    resolution: {integrity: sha512-N}',
      'snapshots:', '  a@1.0.0: {}', '  mac@1.0.0: {}', '  node-win-x64@1.0.0: {}'
    ])
  )
  const c = P.lockClosure(lock, 'win32-x64', [/^node-win-x64$/])
  eq([...c.required.keys()], ['a@1.0.0'])
  eq([...c.platformSkipped.keys()], ['mac@1.0.0'])
  eq([...c.policyExcluded.keys()], ['node-win-x64@1.0.0'])
  eq([...P.lockClosure(lock, 'darwin-arm64', [/^node-win-x64$/]).required.keys()].sort(), ['a@1.0.0', 'mac@1.0.0'])
  lock.snapshots.delete('a@1.0.0')
  try {
    P.lockClosure(lock, 'win32-x64', [])
    throw new Error('a snapshot-less entry must raise')
  } catch (e) {
    ok(e instanceof P.LockParseError, 'dangling closure entry must raise a LockParseError')
  }
})
test('version ordering: prereleases sort below releases, numbers numerically', () => {
  const order = ['0.3.0-rc.1', '0.3.0-rc.2', '0.3.0-rc.10', '0.3.0', '0.3.1', '0.10.0', '1.0.0']
  for (let i = 0; i < order.length - 1; i++) ok(P.cmpVersion(order[i], order[i + 1]) < 0 && P.cmpVersion(order[i + 1], order[i]) > 0, order[i] + ' < ' + order[i + 1])
  eq(P.cmpVersion('1.2.3', '1.2.3'), 0)
  ok(P.cmpVersion('1.0.0-alpha', '1.0.0-alpha.1') < 0 && P.cmpVersion('1.0.0-alpha.1', '1.0.0-alpha.beta') < 0 && P.cmpVersion('1.0.0-beta', '1.0.0-alpha') > 0)
})
test('staging rules: what the AG build drops, and nothing more', () => {
  const rules = P.compileRules(P.stagingRules('win32-x64'))
  const hit = (rel, dir = null) => P.excludedBy(rules, rel, dir)
  eq(hit('node-win-x64/bin/node.exe'), 'stage:node-win-x64')
  eq(hit('.pnpm/x/y.js'), 'stage:pnpm-internal')
  eq(hit('@deepseek-ai/dsh/index.d.ts'), 'stage:debug-files')
  eq(hit('left-pad/index.js.map'), 'stage:debug-files')
  eq(hit('pkg/test/a.js'), 'stage:test-dirs')
  eq(hit('pkg/.env.local'), 'stage:pnpm-state')
  eq(hit('@deepseek-ai/dsh-x/src', true), 'stage:upstream-src')
  for (const keep of ['left-pad/index.js', 'pkg/latest.js', 'pkg/contest/a.js', '@deepseek-ai/dsh-x/lib/client.js', '@deepseek-ai/dsh-x/docs/DETAIL.md']) eq(hit(keep), null, keep + ' must not be excluded')
  eq(P.stagingRules('darwin-arm64').length, P.stagingRules('win32-x64').length + 3, 'Apple silicon drops three more things')
})
test('command line parsing', async () => {
  const o = P.parseArgs(['--ag', 'a b', '--stock=s', '--waive', 'A-1, B-2', '--waive', 'C-3:CODE', '--strict', '--json', '-', '--hash-limit-mb', '12.5', '--probe-all'])
  eq([o.command, o.ag, o.stock, o.waive, o.strict, o.json, o.hashLimitMb, o.probeAll], ['audit', 'a b', 's', ['A-1', 'B-2', 'C-3:CODE'], true, '-', 12.5, true])
  eq(P.parseArgs(['help']).command, 'help')
  eq(P.parseArgs(['selftest', '--static-only']).staticOnly, true)
  await throwsUsage(() => P.parseArgs(['audit', '--static-only']), /unknown option/)
  await throwsUsage(() => P.parseArgs(['selftest', '--static-only', '--probe']), /unknown option/)
  eq(P.parseArgs(['policy', '--target', 'win32-x64']).target, 'win32-x64')
  for (const args of [['--nope'], ['--ag'], ['--ag', '--strict'], ['--strict=1'], ['audit', 'stray'], ['--hash-limit-mb', 'abc'], ['--max-findings', '-1'], ['--policy']])
    try {
      P.parseArgs(args)
      throw new Error('should reject ' + args.join(' '))
    } catch (e) {
      ok(e instanceof P.UsageError, JSON.stringify(args) + ' must be a UsageError, got ' + (e?.message ?? e))
    }
  // an unknown first word is a command, and main() refuses it (exit 2) instead of auditing something by accident
  const said = []
  eq(await P.main(['stray'], { out: s => said.push(s), err: s => said.push(s) }), 2)
  ok(/unknown command "stray"/.test(said.join('')), 'main must say which command it did not understand')
})
test('report model: statuses, strictness, exit codes and claims', () => {
  const meta = (id, proof = 'inventory', required = true) => ({ id, title: id, group: 'g', proof, required })
  const run = (opts, fill) => {
    const r = new P.Report(opts)
    fill(r)
    return r.summary()
  }
  eq(run({}, r => r.add(meta('A'), { findings: [] })).exitCode, 0)
  eq(run({}, r => r.add(meta('A'), { findings: [P.warn('W', 's', 'm')] })).verdict, 'PASS')
  eq(run({ strict: true }, r => r.add(meta('A'), { findings: [P.warn('W', 's', 'm')] })).verdict, 'FAIL')
  eq(run({}, r => r.add(meta('A'), { findings: [P.fail('F', 's', 'm')] })).exitCode, 1)
  const inc = run({}, r => r.add(meta('A'), { status: 'NOT-RUN', reason: 'no input' }))
  eq([inc.verdict, inc.exitCode, inc.claims.inventory], ['INCOMPLETE', 3, 'INCOMPLETE'], 'a required check that could not run makes its proof level INCOMPLETE')
  const opt = run({}, r => r.add(meta('A', 'functional', false), { status: 'NOT-RUN', reason: 'optional' }))
  eq([opt.verdict, opt.exitCode, opt.claims.functional], ['PASS', 0, 'NOT-RUN'], 'an optional check that did not run does not block, and its level says NOT-RUN rather than PASS')
  eq(run({}, r => r.add(meta('A'), { status: 'NOT-RUN', internal: true, reason: 'boom' })).exitCode, 4, 'an internal error is exit 4')
  const na = run({}, r => {
    r.add(meta('A', 'functional', false), { status: 'N/A', reason: 'other platform' })
    r.add(meta('B'), { findings: [] })
  })
  eq([na.claims.functional, na.claims.inventory, na.naChecks.length], ['NONE', 'PASS', 1])
  eq(run({ waive: ['A:F'] }, r => r.add(meta('A'), { findings: [P.fail('F', 's', 'm'), P.fail('G', 's', 'm')] })).failedChecks, ['A'], 'a partial waiver leaves the other failure standing')
})
function miniTree(files) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'mini-'))
  for (const [rel, text] of Object.entries({ [NS + 'dsh/package.json']: j({ name: NS + 'dsh', version: '1.0.0' }), ...files })) {
    const f = path.join(dir, 'node_modules', ...rel.split('/'))
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, text)
  }
  const layout = P.resolveLayout(dir, 'ag')
  return new P.Tree(layout, P.indexTree(layout.nodeModules, { rules: [], hashLimit: 0, label: 'mini' }))
}
test('export scanner: the export forms it understands, and what it refuses to guess', () => {
  const t = miniTree({
    'm/package.json': j({ name: 'm', version: '1.0.0', exports: { '.': './index.js' } }),
    'm/index.js': "export { a as b, c }\nexport const d = 1\nexport function e() {}\nexport class F {}\nexport default function () {}\nexport * from './sub.js'\nexport * as ns from './sub.js'\n// export const hiddenLine = 1\n/* export const hiddenBlock = 1 */\n",
    'm/sub.js': 'export const s = 1\n',
    'cjs/package.json': j({ name: 'cjs', version: '1.0.0', main: 'index.js' }),
    'cjs/index.js': 'exports.y = 1\nmodule.exports.z = 2\n',
    'opaque/package.json': j({ name: 'opaque', version: '1.0.0', main: 'index.js' }),
    'opaque/index.js': 'module.exports = require("./impl")\n',
    'viaPkg/package.json': j({ name: 'viaPkg', version: '1.0.0', main: 'index.js' }),
    'viaPkg/index.js': 'export * from "m"\n'
  })
  const m = P.exportsOf(t, 'm/index.js')
  eq([...m.names].sort(), ['F', 'b', 'c', 'd', 'e', 'ns', 's'])
  eq([m.hasDefault, m.unknown], [true, []])
  eq([...P.exportsOf(t, 'cjs/index.js').names].sort(), ['y', 'z'])
  ok(P.exportsOf(t, 'opaque/index.js').unknown.length > 0, 'an opaque CommonJS module is reported as unverifiable')
  ok(P.exportsOf(t, 'viaPkg/index.js').names.has('d'), 'export * from a package follows its exports map')
  ok(P.exportsOf(t, 'gone/index.js').unknown.length > 0, 'a missing entry is reported, not treated as empty')
})
test('package roots: vendored packages (pnpm/dist/node_modules/...) are not lockfile dependencies', () => {
  const t = miniTree({
    'outer/package.json': j({ name: 'outer', version: '1.0.0' }),
    'outer/node_modules/nested/package.json': j({ name: 'nested', version: '1.0.0' }),
    'pnpm/package.json': j({ name: 'pnpm', version: '1.0.0' }),
    'pnpm/dist/node_modules/abbrev/package.json': j({ name: 'abbrev', version: '4.0.0' }),
    'pnpm/dist/node_modules/@reflink/reflink/package.json': j({ name: '@reflink/reflink', version: '0.1.19' })
  })
  const p = t.idx.packages
  eq(p.get('outer/node_modules/nested').bundled, null, 'a nested package of a package root is a real (hoisting) dependency')
  eq(p.get('pnpm/dist/node_modules/abbrev').bundled, 'pnpm')
  eq(p.get('pnpm/dist/node_modules/@reflink/reflink').bundled, 'pnpm')
  eq(p.get('pnpm').bundled, null)
})
test('built-in policies: structure, unique ids, pins are sha256, platform differences', () => {
  const win = P.defaultPolicy('win32-x64')
  const mac = P.defaultPolicy('darwin-arm64')
  for (const p of [win, mac]) {
    eq(p.schema, 'dsh-parity-policy/3')
    eq(new Set(p.mods.map(m => m.id)).size, p.mods.length, 'modification ids are unique')
    // internal consistency the audit relies on
    const es = p.engineStamp
    eq([es.fn, es.platformSuffix, es.files.length, new Set(es.files).size], ['engineVersion', true, 33, 33], 'the reviewed stamp form and inputs')
    eq(es.files.slice(9, 12), ['indicator-ui.mjs', '../src/turn-activity.ts', '../src/native/admission.mjs'])
    eq(es.files.slice(22, 27), ['approval-ui.mjs', '../src/approval.ts', '../assets/strike.ts', '../assets/strike-icons.json', '../src/i18n.ts'])
    eq(es.files.slice(-5), ['../src/model-policy.ts', 'market-display.mjs', 'project-directory.mjs', '../src/native/viewport.mjs', '../src/model-options.ts'])
    const plugin = es.files.indexOf('plugin-state.mjs')
    eq(es.files.slice(0, 5), ['runtime.mjs', 'build-pnpm.mjs', 'mac-resources.mjs', 'cua-native.mjs', 'cua-offline.mjs'])
    eq(es.files.slice(plugin, plugin + 3), ['plugin-state.mjs', 'recovery.mjs', '../runtime/presets.mjs'])
    for (const f of es.files) ok(!Object.hasOwn(es.knownOmissions, f) && !Object.hasOwn(es.notInputs, f), f + ' is stamped and must not also be an omission or a non-input')
    const adapterFiles = [...p.adapters.top, ...p.adapters.ui.map(n => p.adapters.uiDir + '/' + n)]
    for (const k of ['mounts', 'events']) for (const f of Object.keys(p.adapters[k])) ok(adapterFiles.includes(f), 'adapters.' + k + ' names a registered adapter: ' + f)
    for (const [f, list] of Object.entries(p.adapters.events)) eq(list, [...new Set(list)].sort(), 'adapters.events["' + f + '"] is sorted and unique')
    const ids = new Set(p.overlay.sources.map(s => s.id))
    for (const k of ['recorded', 'spreads', 'knownAbsent', 'optionalTargets', 'insertModules']) for (const id of Object.keys(p.overlay[k])) ok(ids.has(id), 'overlay.' + k + ' names a registered source: ' + id)
    for (const s of p.overlay.sources) ok(p.overlay.recorded[s.id], 'every overlay source has a reviewed overlay: ' + s.id)
    for (const m of p.mods.filter(x => x.verify === 'markers')) ok(m.has.length > 0, m.id + ' has at least one marker')
    eq(p.pending, [], 'nothing pending: every landed change is re-pinned, and nothing that has not landed is approved in advance')
    ok(p.overlay.hostDisabled.every(id => p.overlay.recorded['host.patch'].disabled.includes(id)), 'every required host disable is in the reviewed host overlay')
    for (const [id, spreads] of Object.entries(p.overlay.spreads))
      for (const [name, reg] of Object.entries(spreads)) {
        const file = typeof reg === 'string' ? reg : reg.file
        ok(adapterFiles.includes(file), 'overlay.spreads["' + id + '"].' + name + ' names a registered adapter: ' + file)
        ok(typeof reg === 'string' || reg.call === undefined || (reg.call === true && reg.conditional === undefined), name + ': a call spread is unconditional')
      }
    ok(adapterFiles.includes(p.adapters.styles.client) && p.adapters.styles.sources.every(f => f.startsWith('src/')), 'verbatim style sources lie inside desktop/ and feed a registered adapter')
    for (const m of p.mods.filter(x => x.group === 'description')) ok(m.verify === 'markers' && P.isHex64(m.agSha) && m.has.length === 1 && m.gone.length === 1, m.id + ' pins the rendering, the AG text and the upstream text')
    for (const m of p.mods) {
      ok(m.path.startsWith(NS), m.id + ' path is inside the engine namespace')
      for (const k of ['stockSha', 'agSha']) if (m[k] !== undefined) ok(P.isHex64(m[k]), m.id + ' ' + k + ' is a sha256')
    }
    eq(JSON.parse(JSON.stringify(p)), JSON.parse(JSON.stringify(p)))
    for (const k of ['top', 'adapters', 'overlay', 'officialLists', 'engineStamp', 'scriptPins']) ok(p[k] && typeof p[k] === 'object', 'policy has ' + k)
    ok(P.policyPins(p).size > 30, 'the policy models the build scripts\' pins')
  }
  ok(win.mods.length > mac.mods.length, 'Windows registers the Computer Use helper changes the Apple silicon build does not')
  eq([win.top.required.includes('node.exe'), mac.top.required.includes('node')], [true, true])
  ok(mac.macNodeSha && P.isHex64(mac.macNodeSha) && win.macNodeSha === null, 'only the Apple silicon policy pins the Node binary hash')
  eq(P.TARGETS, ['win32-x64', 'darwin-arm64'])
})
test('both policies require the restored F9 ledger, search settings and SDK provider withdrawal', () => {
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const receipt = short => p.mods.find(m => m.id === 'client:dsh-client-ui-' + short)
    const has = (short, fragment) => ok(receipt(short)?.has.some(m => m.includes(fragment)), short + ' requires ' + fragment)
    const entry = p.engineStamp.files.indexOf('../src/native/admission.mjs')
    ok(entry >= 0)
    eq(p.engineStamp.files[entry + 1], '../src/native/admission-store.mjs')
    eq(p.engineStamp.files.slice(entry + 2, entry + 5), [
      '../src/native/receipts.mjs', '../src/native/held-drafts.mjs', '../runtime/ag-ui/held-input.mjs'
    ])
    has('conversation', 'ledger?.promptFailures?.get(error)')
    has('conversation', 'ledger.promptFailures ??= new WeakMap()')
    for (const name of ['commands', 'conversation']) has(name, 'function persistAdmissions(')
    has('commands', 'function commandAdmission(')
    has('commands', 'if(agHeld)return agHeld;')
    for (const fragment of ['function keepDraftWriter(', 'await ledger.durable()', 'AbortSignal.timeout(ms)', 'function continueOnce(']) has('conversation', fragment)
    has('settings-web-search', 'function webChoice(')
    eq(p.adapters.events['ag-ui/managed.mjs'], ['settings/document-updated'])
    const worker = p.overlay.recorded['worker.patch']
    for (const id of ['web-search-deepseek', 'web-deepseek-api']) ok(worker.disabled.includes(id) && p.overlay.hostDisabled.includes(id))
    ok(!worker.disabled.includes('tool-working-directory') && worker.insert.includes('ag-managed-web'))
    eq(p.overlay.insertModules['worker.patch']['ag-managed-web'], './ag-ui/managed.mjs')
  }
})
test('both policies bind the complete media protocol and the base-backed account and feedback overlays', () => {
  const paths = [
    'dsh-experimental-speech-to-text/lib/index.js',
    'dsh-experimental-api-speech-to-text/lib/index.js',
    'dsh-experimental-api-speech-to-text/lib/typert.host.js',
    'dsh-experimental-api-speech-to-text/lib/typert.remote-client.js',
    'dsh-speech-to-text-deepseek/lib/index.js',
    'dsh-experimental-client-ui-cot-translation/lib/index.js',
    'dsh-experimental-client-ui-cot-translation/lib/client.js',
    'dsh-experimental-translator/lib/index.js',
    'dsh-experimental-client-ui-voice-input/lib/client.js'
  ]
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const mods = p.mods.filter(m => paths.includes(m.path.slice(NS.length)))
    eq(new Set(mods.map(m => m.path)).size, 9)
    eq(mods.length, 9)
    eq(p.mods.filter(m => m.group !== 'cua').length, 99)
    for (const m of mods) {
      ok(!m.presentation && ['client', 'host'].includes(m.group))
      ok(m.verify === 'markers' && m.has.length && m.gone.length && P.isHex64(m.agSha) && P.isHex64(m.stockSha))
      const stock = m.gone.join('\n')
      const rendered = m.has.join('\n')
      const receipt = { ...m, stockSha: sha(stock), agSha: sha(rendered) }
      const tree = text => ({ has: () => true, sha: () => sha(text), text: () => text })
      const verify = (after, before = stock) => P.verifyMods({ mods: [receipt] }, tree(after), tree(before)).findings.map(f => f.code)
      eq(verify(rendered), [])
      ok(verify(stock).includes('MOD-REVERTED'))
      ok(verify(rendered + '\n').includes('MOD-AG-PIN'))
      ok(verify(rendered, stock + '\n').includes('MOD-STOCK-DRIFT'))
      ok(verify('').includes('MOD-MARKER-MISSING'))
      ok(verify(rendered + stock).includes('MOD-ORIGINAL-PRESENT'))
    }
    const stamp = p.engineStamp.files
    eq(stamp[stamp.indexOf('voice-copy.mjs') + 1], 'media-choice.mjs')
    for (const file of ['voice-copy.mjs', 'media-choice.mjs']) {
      ok(p.scriptPins.files.includes(file) && P.isHex64(p.scriptPins.reviewed[file]))
    }
    ok(p.overlay.hostDisabled.includes('deepseek-account'))
    eq(p.overlay.hostDisabled.length, 17)
    eq(p.overlay.baseServices, ['deepseek-account', 'session-telemetry-otel'])
    for (const name of ['host.patch', 'worker.patch']) {
      const { disabled, config } = p.overlay.recorded[name]
      ok(disabled.includes('deepseek-account') && config.includes('session-telemetry-otel'))
      ok(!disabled.includes('session-telemetry-otel'))
    }
  }
})
test('joined client marker reviews stay local to one target', () => {
  const [first, second] = P.TARGETS.map(t => P.defaultPolicy(t))
  for (const row of first.mods.filter(m => m.presentation)) {
    const sibling = second.mods.find(m => m.id === row.id)
    for (const field of ['has', 'gone', 'retained', 'forbidden']) {
      eq(row[field], sibling[field])
      if (row[field]) ok(row[field] !== sibling[field], row.id + ' shares ' + field)
    }
  }
})

test('joined shell changes refuse lost review, cancellation, menu and shutdown guards', () => {
  // Mutate real source fragments as text only. Recomputing the engine stamp cannot bless these edits.
  const cases = [
    ['build.mjs', "entryPoints: ['src/main/decision-preload.ts']"],
    ['package-core.mjs', "'preload.cjs', 'harness.cjs', 'decision.cjs'"],
    ['../src/main/decision.ts', 'open && trusted && id === view.id'],
    ['../src/main/decision-window.ts', 'active.get(owner) === pending'],
    ['../src/main/decision-window.ts', 'event.senderFrame === page.mainFrame'],
    ['../src/main/decision-window.ts', "popup.on('blur', dismiss)"],
    ['../src/main/decision-preload.ts', '!event.isTrusted || answered || !document.hasFocus()'],
    ['../src/main/managed/main.ts', 'if (!route.signal.aborted) void desktop.afterUsage()'],
    ['../src/ui/managed/ManagedShell.vue', "state?.problem === 'history'"],
    ['../src/native/viewport.mjs', 'node.clientLeft + node.clientWidth / 2'],
    ['../src/native/viewport.mjs', 'node.clientTop + node.clientHeight / 2'],
    ['runtime.mjs', 'stageProjectDirectory(source, target)'],
    ['runtime.mjs', 'verifyClients(target, paths)'],
    ['ui-copy.mjs', "if (asset === 'client.js') parseClient(rendered, rel)"],
    ['ui-copy.mjs', 'new Script(text, { filename, displayErrors: false })'],
    ['ui-copy.mjs', "parseModule(text, { ecmaVersion: 'latest', sourceType: 'module', sourceFile: file })"],
    ['ui-copy.mjs', "browserPaths, 'Unexpected browser client inventory'"],
    ['ui-copy.mjs', "modulePaths, 'Unexpected ESM client inventory'"],
    ['workbench-ui.mjs', 'model.id)})},group.key??group.id)}))'],
    ['project-directory.mjs', 'assert.equal(lstatSync(file).nlink, 1)'],
    ['project-directory.mjs', 'assert.notEqual(realpathSync(original), file)'],
    ['../src/main/workbench-load.ts', 'this.#closed || !this.#timer || this.#document !== document'],
    ['../src/main/workbench-load.ts', 'this.#timer ??= setTimeout('],
    ['../src/main/native-view.ts', 'event.senderFrame !== wc.mainFrame'],
    ['../src/main/native-view.ts', 'load.initial.then(ok => {'],
    ['../src/main/harness.ts', "ipcRenderer.once('ag:workbench-load'"],
    ['../src/main/harness.ts', "ipcRenderer.send('ag:workbench-mounted', boot)"],
    ['../src/ui/App.vue', "notice.value === 'noGroup' && !state.value.workspace && !state.value.deliveryChoice"],
    ['../src/ui/App.vue', 'wallets.value.filter(group => group.keyId)'],
    ['../src/ui/App.vue', "if (restoreGroups.value.some(group => group.groupId === id)) void switchWallet('default', id)"],
    ['../src/ui/style.css', '.restore-group select {'],
    ['../src/native/account.jsx', 'onProfile?.()'],
    ['../src/native/identity.mjs', 'mounted.services()'],
    ['../src/native/identity.mjs', 'account(React, api, read, mounted.profile)'],
    ['../src/native/workbench-mounted.mjs', 'if (closed || !profile || !services) return'],
    ['../src/native/workbench-mounted.mjs', "getPropertyValue('--ag-vi-ink').trim()"],
    ['identity.mjs', "await read('src/native/turn-activity.css')"],
    ['artwork.mjs', 'const glyph = productGlyphs[name] ? strikeIcon(productGlyphs[name]) : drawing'],
    ['indicator-ui.mjs', "hidden ? 'hidden' : paused ? 'paused' : 'running'"],
    ['../src/turn-activity.ts', 'export const strikePath = [0, 0, 2, 4, 6, 7, 7, 7]'],
    ['../src/approval.ts', "workspace: mode('write')"],
    ['../assets/strike.ts', 'export const strikeMiter = 2.5'],
    ['../assets/strike-icons.json', '"id": "VI-00543"'],
    ['../runtime/presets.mjs', 'model.maxOutput ?? Infinity'],
    ['../src/capabilities.ts', 'model?.maxOutput ?? Infinity'],
    ['../src/main/catalog.ts', 'header.deadline <= performance.now() || header.validUntil <= Date.now()'],
    ['../src/main/delivery-transport.ts', "reason === 'DESKTOP_ASSIGNMENT_CHANGED' && endpoint !== 'ack'"],
    ['../src/native/approval.jsx', 'expanded?.id === id && expanded?.key === approval.key'],
    ['../src/native/model-summary.mjs', 'priceText: available && !group.needsVerification && (group.validUntil == null || group.validUntil > Date.now()) ? model.priceText : undefined'],
    ['../src/native/models.jsx', 'if (!employee) form = forms()'],
    ['../src/native/pictures.jsx', 'const expired = active?.stale'],
    ['../src/native/session-route.ts', 'models.generation !== generation'],
    ['../src/native/context.jsx', 'await projected(models, generation, target)'],
    ['../src/native/identity.css', '.ag-settings .ag-identifiers'],
    ['../src/native/context.jsx', 'className="ag-sync-models"'],
    ['../src/ui/CommandCanvas.vue', 'function initialEffort(wallet: number, model: string)'],
    ['../src/main/model-memory.ts', 'if (!tuning) next.selected = m.id'],
    ['../src/main/product.ts', "if (operation === 'verifyModels')"],
    ['../src/main/product.ts', "if (operation === 'rememberModel')"],
    ['../src/main/workbench.ts', 'sequence < (this.#selectionEpoch.get(group)?.since ?? Infinity)'],
    ['../src/main/client.ts', 'if (header && (header.deadline <= performance.now() || header.validUntil <= Date.now()))'],
    ['../src/main/client.ts', 'this.#freshness.get(group)?.imageEpoch !== epoch'],
    ['../src/main/images.ts', "const expired = state === 'expired' && sameGrant?.() === true"],
    ['../src/main/images.ts', 'if (!match || state === false || (!expired && !c.imageAccess(id)?.includes(String(model))))'],
    ['../src/main/images.ts', 'sent && submitted && (employee || expired)'],
    ['../src/main/images.ts', 'if (employee && !sent) checkQuote()'],
    ['../src/main/harness.ts', '__AG_EMPLOYEE__ ? { ...shared, employee: true } : {'],
    ['../src/main/harness.ts', "=> listen('ag:review-usage', fn)"],
    ['../src/main/commands.ts', "if ('employeeRoute' in connection && (!native || !native.reviewed))"],
    ['../src/main/product.ts', 'if (employee && (!approval?.() || !this.#host.employeeCatalog?.admitted()))'],
    ['../src/main/product.ts', 'if (!owner?.reviewed || owner !== stage.owner || owner.command !== command || owner.stop.signal.aborted)'],
    ['ui-copy.mjs', 'if (api?.employee === true) return () => {}\n    const off = api?.onReviewUsage?.('],
    ['../src/main/product.ts', 'delivery === true && submitted ? { delivery: true } : {}'],
    ['../src/main/delivery-protocol.ts', "value.restart !== 'review' && value.restart !== 'once'"],
    ['../src/main/delivery.ts', 'if (inspect) return this.#offer(record, receipt)'],
    ['../src/main/delivery.ts', "await this.#save(run, { ...record, restart: 'review' })"],
    ['../src/main/delivery.ts', 'if (reviewed) await this.#recheck(run)'],
    ['../src/main/delivery.ts', 'run.stop.signal, () => this.#recheck(run)'],
    ['../src/main/delivery.ts', 'await this.#store.inspect?.(run.record!)'],
    ['../src/main/delivery.ts', 'await this.#forget(run, true)'],
    ['../src/main/delivery.ts', "error instanceof Halt && error.failure === 'storage'"],
    ['../src/main/storage.ts', 'parseRecord(device.delivery, this.#origin)'],
    ['../src/main/client.ts', "source === 'completion' && status === 403"],
    ['../src/main/client.ts', "return completionQuota403(data, err) ? 'quota' : 'modelForbidden'"],
    ['../src/main/client.ts', 'quotaCodes.has(code.toUpperCase())'],
    ['../src/main/client.ts', "err.type === 'billing_error'"],
    ['../src/main/client.ts', 'Object.keys(err).length === 2'],
    ['../src/main/client.ts', "err.message === 'monthly usage limit exceeded'"],
    ['../src/native/recovery.jsx', 'state?.session === session'],
    ['../src/native/recovery.jsx', 'active.current !== current || busy || readStop() !== state || !live()'],
    ['../src/native/recovery.jsx', 'if (readStop() === attempt)'],
    ['../src/native/library.jsx', 'forkWarnings.get(ctx.get'],
    ['../src/native/library.jsx', 'if (id !== created || !fresh(id))'],
    ['../src/native/library.jsx', 'disabled={busy || !sameFork}'],
    ['../src/native/library.jsx', 'currentFork.current !== choice'],
    ['../src/native/library.jsx', 'request !== choice.initial'],
    ['../src/native/library.jsx', 'onClick={() => createFork(choice)}'],
    ['../src/native/account.jsx', "say(tr('可用模型') + ' · ' + count)"],
    ['../src/en.json', 'Check fork permissions'],
    ['workbench-ui.mjs', 'if (id === target && (changed || disk === wanted) && !canDiscard()) return'],
    ['ui-copy.mjs', 'source => pluginInstallHost(source, replace)'],
    ['ui-copy.mjs', 'source => marketDisplay(source, replace)'],
    ['market-display.mjs', 'if (!agPrivateMarketURL(value)) return value'],
    ['plugin-state.mjs', 'if (open.size > 1 || pending.length + end - start > 8192) hidden = true'],
    ['plugin-state.mjs', 'owner.emit(key, agDisplay(event))'],
    ['plugin-state.mjs', 'if(!this.transientRegistry&&!agPrivate(registry))this.registryMemory.set(selected);'],
    ['plugin-state.mjs', 'agDiagnostic(messageOf(error))'],
    ['workbench-ui.mjs', 'if (shell.agWorkspaceWait !== wait) return'],
    ['workbench-ui.mjs', 'beforeOpen?.agWait?.(navigation);'],
    ['../src/main/client.ts', "if (source === 'request') return 'rate'"],
    ['../src/main/client.ts', "source === 'completion' && res.status === 429"],
    ['../src/main/client.ts', "return details.some(s => s.trim()) ? 'rate' : 'protocol'"],
    ['../src/native/account.jsx', 'if (group !== choice.group || (choice.model && !model && !recoverable))'],
    ['../src/native/context.jsx', '压缩仍可能沿用上次回复的模型和分组'],
    ['../src/native/recovery.jsx', '不会自动重发主请求'],
    ['../src/ui/App.vue', '此账户已保存的工作台会话及其中的反馈会留在本机。'],
    ['../src/en.json', 'The fork may keep the original permissions.'],
    ['../src/main/workbench.ts', 'if (committed && mode === \'login\' && loginCancelled(stop.signal))'],
    ['../src/main/workbench.ts', 'this.#discarding.then(stopDelivery, stopDelivery)'],
    ['../src/main/workbench.ts', "if (decision !== 'discard') await this.#inspectDelivery(record)"],
    ['../src/main/workbench.ts', "stop.signal.removeEventListener('abort', discard)"],
    ['../src/main/workbench.ts', 'if (this.#discarding) await this.#discarding'],
    ['../src/main/workbench.ts', 'current?.id !== record.id || current.secret !== record.secret'],
    ['../src/main/workbench.ts', 'if (confirmed) this.#cleanup = parseRecord(this.#beforeMarker ?? record, this.#host.origin)'],
    ['../src/main/workbench.ts', 'JSON.stringify(device.session) !== JSON.stringify(this.#device.session)'],
    ['../src/main/workbench.ts', '!sameRecord(saved, this.#cleanup) && !sameRecord(saved, parseRecord(record, this.#host.origin))'],
    ['../src/main/workbench.ts', 'await this.#clearDelivery(this.#cleanup, true)'],
    ['../src/main/workbench.ts', 'if (receiptOnly) return'],
    ['../src/main/workbench.ts', 'await recheck()\n        const write = commit(retired)\n        this.#savingRenewal()'],
    ['../src/main/workbench.ts', 'this.#signingOut ?? this.#loggingOut'],
    ['../src/main/workbench.ts', 'await this.#delivery.seal()'],
    ['../src/main/index.ts', 'orderly && !sessionEnding && !native.shutdownFailed'],
    ['../src/main/index.ts', '!gesture.take(win.isFocused() && win.webContents.isFocused())'],
    ['../src/main/product.ts', 'ticket !== current.renewalChoice?.ticket'],
    ['../src/main/harness.ts', "request('chooseRenewal', { ticket, decision })"],
    ['../src/main/images.ts', "issue(active.reason, 'cancelled')"],
    ['../src/ui/DeliveryChoice.vue', "choice.ready ? 'continue' : 'check'"],
    ['../src/ui/DeliveryChoice.vue', 'v-if="!choice.saving"'],
    ['../src/ui/App.vue', "code === 'cancelCleanup' || code === 'cancelPending' || code === 'cancelUnconfirmed'"],
    ['../src/shared.ts', 'get cancelCleanup()'],
    ['../src/native/account.jsx', "p.renewalCancellation === 'cancelCleanup'"],
    ['../src/native/tools.jsx', 'pending?.saving ? null : pending ?'],
    ['../src/en.json', 'AG confirmed the cancellation. This device couldn’t clear the request.'],
    ['../src/native/held-drafts.mjs', 'if (reserved.test(draft.text)) return false'],
    ['../src/native/held-drafts.mjs', 'markHeldPrefix(value, heldPrefix)'],
    ['../src/native/held-drafts.mjs', 'restored.occurrences?.[0]?.source !== heldPrefix'],
    ['../src/native/held-drafts.mjs', 'value.agHeldInline = true'],
    ['ui-copy.mjs', "name === 'dsh-client-ui-conversation' ? source => heldComposer(render(source)) : render"],
    ['ui-copy.mjs', 'source => commandClient(permissionCommand(source, replace), replace)'],
    ['workbench-ui.mjs', 'draftRev !== state.draftRev'],
    ['workbench-ui.mjs', 'span.end < end && !literal'],
    ['workbench-ui.mjs', 'hit?.span !== span'],
    ['workbench-ui.mjs', 'hit.query !== state.draft.slice(span.start + 1, span.end)'],
    ['workbench-ui.mjs', '(!agPicker||state===popup.state.getSnapshot())&&'],
    ['workbench-ui.mjs', '},[popup,agPicker,agPicker&&state])'],
    ['workbench-ui.mjs', 'source = skillReferences(source, replace)\n        source = bareDraft(source, replace)'],
    ['plugin-guides.mjs', 'Switching conversations won’t stop a task'],
    ['plugin-guides.mjs', '并单独删除不需要的排队消息'],
    ['../src/native/tools.jsx', 'api.chooseRenewal(choice.ticket, decision)'],
    ['../src/native/visuals.jsx', 'useModalLayer(dialog, true, dismiss)'],
    ['../src/main/native-services.mjs', 'shortcuts.claimsShortcut(key)'],
    ['bridges.mjs', 'overlappingBindings(binding, other)'],
    ['plugin-guides.mjs', 'This can include text sent while plugins were paused.'],
    ['../src/en.json', 'Manual settings in this account\u2019s DSH home may still apply.']
  ]
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const pkg = JSON.parse(fs.readFileSync(path.join(HERE, '../../package.json'), 'utf8'))
    const sources = new Map(Object.keys(p.scriptPins.reviewed).map(f =>
      [f, fs.readFileSync(path.join(HERE, '..', f), 'utf8')]))
    eq(P.checkSourceInputs(p, pkg, f => sources.get(f)), [])
    for (const [file, guard] of cases) {
      ok(sources.get(file)?.includes(guard), file + ' ' + guard)
      const changed = sources.get(file).replace(guard, 'false')
      const findings = P.checkSourceInputs(p, pkg, f => f === file ? changed : sources.get(f))
      eq(findings.map(f => [f.code, f.subject]), [['SCRIPT-INPUT-DRIFT', file]])
    }
  }
})

test('joined renewal attempts, conflicting saves and retirement keep their original owners', () => {
  // Check the order in the real sources, then remove each step in isolation. In particular,
  // a guard after the destructive operation must not become acceptable just by updating a pin.
  const sequences = {
    '../src/main/managed/desktop.ts': [
      ['#save(s: Session, current: () => boolean, edit?: Remember)', 'const valid = () => this.#live(s) && current()',
        'const write = (s.saving ?? Promise.resolve()).then(async () =>', 'const prior = s.saved',
        'JSON.stringify(value) !== JSON.stringify(s.persisted)', 'await store.saveModelMemory(s.history, value, valid)',
        's.persisted = value', 'if (!valid() || !s.catalogue)', 'if (edit) s.saved = prior === s.saved ? value',
        's.saving = write.catch(']
    ],
    '../src/main/client.ts': [
      ['old.header?.revision === header.revision && old.signature !== signature',
        'const membership = !sync && this.membership?.(walletId)', 'if (old && inconsistent)',
        'if (sync && !sameTerms && !old.stale)', 'clearTimeout(old.timer)', 'this.#freshness.set(walletId, {',
        '...old, aged: true, timer: undefined, generation: Symbol()', 'continuity: undefined, displayed: undefined',
        'this.onCatalog?.(walletId, undefined, undefined, true)', "throw new Problem('protocol')",
        'const generation = sameTerms && !this.#elapsed(walletId) ? old.generation : Symbol()'],
      ['const ticket = (this.#deviceRead = Symbol())', 'ticket !== this.#deviceRead',
        'const access = await this.access(undefined, false)', 'current()', 'const data = await request(',
        'current()', 'version < this.#deviceRevision', "this.#setPauses('remote',", 'this.#deviceRevision = version'],
      ["lifetime: 'request' | 'route' | 'review' | 'run' = 'request'",
        "const original = lifetime === 'review' ? this.#freshness.get(group)?.header : undefined",
        "lifetime === 'run' || lifetime === 'route' ? state?.continuity ?? state?.generation : state?.generation",
        'const pause = this.#pauses.get(group)', 'before === identity()',
        'performance.now() < original.deadline && Date.now() < original.validUntil',
        "lifetime === 'route' || this.#pauses.get(group) === pause"]
    ],
    '../src/main/native.ts': [
      ['const admitted = connection.catalogGuard(route.id)', 'const reviewer = graphReviewer',
        'const payload = await parse(req)', '!admitted()', 'reviewer !== graphReviewer',
        'reviewer(stage, route.id, payload.model)', 'if (!reviewGraph()) return',
        'await connection.access(route.id, false)', '!admitted()', 'if (!reviewGraph()) return',
        "await fetch(connection.origin + '/v1/chat/completions'", 'if (!refused && !stopping'],
      ["const reviewer = 'employeeRoute' in connection ? undefined : channel.reviewGraph?.bind(channel)",
        'if (reviewer)', "if (graphReviewer) throw new Problem('busy')",
        'graphReviewer = reviewer', 'if (reviewer && graphReviewer === reviewer) graphReviewer = undefined',
        'handler = channel.attach(proc,', 'return detach', 'detach()', 'throw error']
    ],
    '../src/main/commands.ts': [
      ['native?.reviewed?.()', "const latest = 'employeeRoute' in connection",
        '? connection.reviewedModels(signal, row.wallet)', ': native?.verifiedRows?.(row.wallet!) ?? await connection.models(signal, row.wallet)',
        'native?.reviewed?.()'],
      ['if (!catalogs.has(wallet))', 'native?.reviewed?.()', "const rows = 'employeeRoute' in connection",
        '? connection.reviewedModels(signal, wallet)', ": native?.verifiedRows?.(wallet) ?? await connection.models(signal, wallet, native ? 'read' : 'link')",
        'native?.reviewed?.()']
    ],
    '../src/native/account.jsx': [
      ['const active = () => live.current?.choice === choice && isOpen()',
        'const ready = () => active() && !live.current.unsubscribe && !busy && p === latest',
        'if (group !== choice.group || (choice.model && !model && !recoverable))', 'if (!ready() || !selected) return',
        'if (live.current !== action || !isOpen()) return', 'if (next.group === group && next.model === model &&',
        'next.selected?.needsVerification || selected.needsVerification || next.entry?.priceText === entry.priceText',
        'next.entry?.vendorId === entry.vendorId',
        'next.entry?.context === entry.context && next.entry?.cap === entry.cap))) return next',
        "pick({ group: next.group, model: '', retained: next.group === group ? model : undefined })", 'action.unsubscribe = subscribe(current)', 'await fn(current)',
        'action.unsubscribe()', 'if (active() && p === latest) publish(snapshot)',
        'if (choice.model === null && count)', 'await onSelect(group, model, current)', 'if (current()) onClose()']
    ],
    '../src/native/composer.jsx': [
      ['setOpen({ mode, generation: ++groupGeneration.current })',
        'const isOpen = () => open.generation === groupGeneration.current', 'if (!isOpen()) return',
        'groupGeneration.current++', 'await models.load()', 'const live = current()', 'if (!live) return',
        "directory.status === 'ready' && !directory.pending &&",
        'directory.groups.some(g => g.id === provider && g.models.some(m => m.id === model))',
        'if (!available) throw Error(', 'if (!allowedEffort(live.entry, effort))',
        'const selecting = models.select(target)', 'const generation = models.generation', 'const result = await selecting',
        'if (!result?.ok) throw Error(', 'const selected = await projected(models, generation, target)',
        'const next = current()', 'if (!next) return',
        'if (!selected || models.generation !== generation || !applied(models.store.getSnapshot(), target))',
        'await read(api.rememberModel({', 'group, model, sequence: next.profile.catalogSequence']
    ],
    '../src/main/harness.ts': [
      ["cancelRenewal: (attempt: string) => request('cancelRenewal', { attempt })"],
      ["forkSaved: (id: string, command: string, through: number)", "request('forkSaved', { id, command, through })"]
    ],
    '../src/native/library.jsx': [
      ['function createFork(choice)', 'lock.current', '!dialog.current?.open', 'currentFork.current !== choice',
        'request !== choice.initial', 'confirm({ ...choice })', 'return action(() => clone(choice))'],
      ['async function clone({ row, view: previousView, generation })', 'entry?.id !== row.id',
        "(entry.origin === 'subagent') !== row.branch", 'active() !== previousView',
        "ctx.get('connection')?.generation.getSnapshot() !== generation", 'if (live || row.running || entry.running)'],
      ['connection.generation.getSnapshot() !== generation', 'binding.eventSource !== eventSource',
        "session.command('/permission always-ask')", 'result.value?.matched !== true', 'await forkReadback(',
        'const command = verify(through)', 'await read(api.forkSaved(id, command, through))',
        'reply?.saved !== true', 'reply.session !== id', 'reply.command !== command', 'reply.through !== through',
        'if (verify(receipt.through) !== receipt.command) throw Error()', 'await open(id, close)']
    ],
    '../src/native/tools.jsx': [
      ['key={choice.ticket}', 'pending?.saving ? null : pending ?', "key={'cancel/' + pending.attempt}",
        'api.cancelRenewal(pending.attempt)', 'key="renew"']
    ],
    '../src/main/product.ts': [
      ["reviewGraph: 'employeeRoute' in connection", '? undefined', ': (id, group, model)',
        'this.#flights.get(id)?.stage', 'stage.review(group, model)'],
      ["if (stage && 'employee' in this.#workspace)", 'catalog.bindStage(id, model =>',
        'signal.aborted || !permitted.has(model) || reviewExpired',
        'reviewExpired = !this.#reviewStage(data.session, data.command, id, stage)', 'return !reviewExpired'],
      ['let approval = employee ? connection.reviewGuard() : undefined',
        "assigned.map(id => connection.catalogGuard(id, true, 'run'))", 'const reviewed = () =>',
        'if (employee && (!approval?.() || !this.#host.employeeCatalog?.admitted()))',
        'if (employee) active.reviewed = reviewed', 'employee ||\n        scope.changed',
        'Requests use your shared employee quota.', '调用将使用你的员工共享额度。',
        "graphRates(flow, ceiling, catalogs, employee ? disclosure : '', delegates)",
        "const delegation = !routes.length ? ''", 'Group limits overlap and share each step’s budget.',
        '分组上限可重叠，共享每步请求额度。', 'await this.#confirm(',
        'if (employee) {', 'await connection.refreshCatalog()', 'check()', "approval = connection.reviewGuard('run')",
        'signal.throwIfAborted()', 'reviewed()'],
      ['if (!submitted && stage)', "if (!('employee' in this.#workspace))", 'this.#flights.get(String(data.graphStage))?.stage !== stage',
        'stage.review(Number(data.group))', 'stage.submitted()', 'submitted = true'],
      ['waiting.reason === timeout.reason', 'policyTimedOut = true', 'if (stage.signal.aborted)',
        'const own = stage.wallet === group && (model === undefined || models.includes(model))',
        'if (!own && !(model !== undefined &&', "permittedRoutes.some(r => r.provider === 'ag-' + group && r.model === model)))",
        "throw new Problem('graphRoute')", 'reviewed()', "policyTimedOut ? 'timeout'"],
      ["case 'forkSaved':", '!sessionRef(command)', '!Number.isSafeInteger(through)', 'through < 1',
        'const host = this.#proc', 'this.#config.connection.signal', 'AbortSignal.timeout(15000)',
        "await this.#call({ type: 'ag:fork-saved', session: id, command, through }, signal)",
        'signal.aborted || !this.#connected() || this.#proc !== host', 'receipt.saved !== true', 'receipt.session !== id',
        'receipt.command !== command', 'receipt.through !== through', 'return { saved: true, session: id, command, through }'],
      ["case 'cancelRenewal':", "typeof arg.attempt !== 'string' || arg.attempt !== current.renewal?.attempt",
        "this.publish()\n          throw new Problem('invalid')", 'this.#bench.cancelRenewal()']
    ],
    '../src/main/storage.ts': [
      ["installation: await this.#stamp('installation'), device: await this.#stamp('device')",
        '!expected || expected.device !== actual.device || expected.installation !== actual.installation',
        "throw new Problem('storage')"],
      ['const write = this.#writes.then(async () => {', 'let expected = owner && this.#versions.get(owner)',
        "if (records) throw new Problem('storage')", 'this.#latest ??= await this.#revision()', 'expected = this.#latest',
        'if (owner && records && this.#records.get(owner) !== records)', "if (owner && !key.startsWith('folder-'))",
        'await this.#crypto.encryptStringAsync(serialized)', 'await writeFile(temp, bytes,',
        'if (expected) this.#check(expected, await this.#revision())',
        'if (records && records.get(key) !== (await this.#stamp(key)))', 'await link(temp, join(this.#dir, key))',
        'else await rename(temp, join(this.#dir, key))', 'if (records) records.set(key, checksum(bytes))',
        'else if (owner && expected) this.#remember(owner, { ...expected, [key]: checksum(bytes) })'],
      ['if (owner) this.#check(this.#versions.get(owner), revision)', "if (mode === 'open') {",
        'this.#remember(device, revision)', 'await key.renew?.({ owner: device })', 'await saved.renew?.({ owner: device })'],
      ['while (this.#staging) await this.#staging', 'return this.#saveDevice(data, data)',
        'while (this.#staging) await this.#staging', 'edit(next)', 'const saved = this.#saveDevice(next, device)',
        'this.#staging = saved.catch(', 'await saved\n      edit(device)', 'this.#staging = undefined'],
      ['forget(owner?: Device)', 'this.#check(expected, await this.#revision())', "await rm(join(this.#dir, 'device')"],
      ["const key = 'client-' + checksum(owner)", 'if (device) this.#check(this.#versions.get(device), await this.#revision())',
        'if (records?.has(key) && records.get(key) !== (await this.#stamp(key)))', 'await rm(join(this.#dir, key)',
        'if (device) this.#records.delete(device)']
    ],
    '../src/main/workbench.ts': [
      ['({ stop, attempt: randomUUID() })', 'choice.ticket !== ticket', 'this.#renewal = renewalAttempt(stop)',
        'if (this.#renewal?.stop === stop) this.#renewal = undefined', 'const renewal = renewalAttempt(stop)',
        'this.#renewal = renewal', 'if (this.#renewal === renewal) this.#renewal = undefined', 'attempt: this.#renewal.attempt'],
      ['const owner = this.#device', 'renewal && choice?.working ? store.deviceRevision?.(owner) : undefined',
        "snapshot = await store.restore('inspect', owner)", 'retries >= 2', "issue(error) !== 'storage'",
        'owner !== this.#device', 'owner.session !== session', 'owner.delivery !== delivery',
        'renewal !== this.#renewal', 'choice !== this.state.deliveryChoice', 'const next = store.deviceRevision(owner)',
        'if (!next || next === stamp) throw error', 'stamp = next', 'const { device, signer } = snapshot',
        'owner !== this.#device', 'if (grantOf(retired) !== binding.replaces)', 'await recheck()',
        'const write = commit(retired)', 'this.#savingRenewal()'],
      ['#commit(next: Session, retired: string)', 'const write = this.#host.store.writeDelivery(this.#device, d => {',
        'd.session = next', 'd.superseded = [...new Set([...(d.superseded ?? []), retired])]', 'delete d.pending',
        'this.#savingRenewal()', 'return write', 'if (this.#device.pending !== token) return',
        'retirable(token, this.#connection?.session) ? this.#retireLate(token) : this.#record()'],
      ["return this.#device.retiring?.length ? 'revoke' : this.#cancelIssue()", 'this.state.issue = this.#revokeIssue()',
        'if (receiptOnly) return', 'if (retirable(token, connection.session)) await this.#revokeOnce(token)',
        'if (!this.#device.delivery) await this.#host.store.forget(this.#device)', 'store.dropClientState(connection.session.owner, this.#device)',
        'await this.#retryRevoke(false)', 'const pending = this.#revokeIssue()', 'if (pending) throw new Problem(pending)'],
      ['#flushUnsent() {', 'this.#draftPending = true', 'if (this.#draftWrite === write)', 'this.#draftPending = false',
        'this.#draftWrite = write', 'this.#flushUnsent()', 'const draft = this.#draftPending ? this.#draftWrite : undefined',
        'const draftSaved = await draft', 'clientWrite = this.#clientWrite', 'await clientWrite',
        'while (clientWrite !== this.#clientWrite)', 'Promise.all(this.#late)',
        "if (draftSaved === false || this.#client?.failed) throw new Problem('storage')",
        'await this.#delivery.seal()']
    ]
  }
  for (const target of P.TARGETS) {
    const { scriptPins } = P.defaultPolicy(target)
    for (const [file, paths] of Object.entries(sequences)) {
      const source = fs.readFileSync(path.join(HERE, '..', file), 'utf8')
      const reviewed = { [file]: scriptPins.reviewed[file] }
      const check = text => P.checkSourceInputs({ scriptPins: { reviewed } }, {}, () => text)
        .map(f => [f.code, f.subject])
      eq(check(source), [])
      for (const steps of paths) {
        let at = 0
        for (const step of steps) {
          const start = source.indexOf(step, at)
          ok(start >= at, file + ' missing or out of order: ' + step)
          at = start + step.length
          eq(check(source.slice(0, start) + source.slice(at)), [['SCRIPT-INPUT-DRIFT', file]], step)
        }
      }
    }
  }
})
test('joined speech providers, recovery cards and guides are verified outside the two voice bundles', async () => {
  const { packageText } = await import('./runtime-inputs.mjs')
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const files = packageText(p)
    const group = name => files.filter(m => m.group === name)
    eq(files.length, 94)
    eq([group('client').length, group('host').length], [25, 11])
    eq(group('voice').length, 22)
    eq(group('guide').length, 30)
    eq(group('description').length, 6)
    for (const key of ['speech-to-text-deepseek', 'text-to-speech-deepseek', 'session-auto-resume']) {
      for (const lang of ['zh', 'en']) {
        const m = group('description').find(m => m.path === NS + 'dsh-' + key + '/locale/' + lang + '.json')
        ok(m && P.isHex64(m.stockSha) && P.isHex64(m.agSha) && m.stockSha !== m.agSha)
        if (key !== 'session-auto-resume') {
          ok(/登录|sign-in/.test(m.gone[0]))
          ok(/API [Kk]ey/.test(m.has[0]) && /另行收费|may charge/.test(m.has[0]))
        }
        const source = '{"meta":{' + m.gone[0] + '}}'
        const rendered = '{"meta":{' + m.has[0] + '}}'
        const tree = text => ({ has: () => true, sha: () => sha(text), text: () => text })
        const check = (s, a) => P.verifyMods({ mods: [{ ...m, stockSha: sha(source), agSha: sha(rendered) }] }, tree(a), tree(s)).findings.map(f => f.code)
        eq(check(source, rendered), [])
        ok(check(source, source).includes('MOD-REVERTED'))
        ok(check(source + ' ', rendered).includes('MOD-STOCK-DRIFT'))
        ok(check(source, rendered + ' ').includes('MOD-DERIVATION'))
        ok(check(source, rendered + m.gone[0]).includes('MOD-ORIGINAL-PRESENT'))
      }
    }
    // e7 receipts and guides are negative controls, including a previous copy with valid stock.
    for (const [id, previous] of Object.entries({
      'client:dsh-client-ui-commands': 'e26354cfb60629e5e02956ce2cdb6cb85b55d2215086fb1c40a24fd756d5469b',
      'client:dsh-client-ui-conversation': '2eb8d65dc582772786604211d5532bd4cb054d441f5bcc1b7f1574a20f726e04',
      'client:dsh-client-ui-input-trigger': '6008df68d7f85605a8da649cb091fd9d3ac9c6e305268e70f84d2c763c17ece6',
      'client:dsh-client-ui-skill': 'e5f23ca9cb53eb07e49f361a40b2e8935ca62de54eb16ac222be00fbbdba232e',
      'guide:experimental-session-titles-bundle:DETAIL.zh.md': '8aa81a459fe57b8f47f4cb0c0b96d12076c6eb0f192127ebe43378a565a2edb5',
      'guide:experimental-session-titles-bundle:DETAIL.md': '8c19fa3f511d9250100ec3318d51ddc22e7b329d705d88bf43ed34e63dc379e4',
      'client:dsh-experimental-client-ui-voice-input': target === 'win32-x64'
        ? '914b49fbf77d249be37c8d4a03db9d9bc4897e8ccb2b15b5943beeebd3916ab1'
        : 'e2fd8ebb6252dba069fe550a34fbd856f986c745b19228b40b626bee078d68b9',
      'client:dsh-client-ui-read-aloud': target === 'win32-x64'
        ? 'dc2ef95560773ddad7086857f7dc6cae18a72302146fe172b28d8fc2ce104412'
        : '5f1bbd2eb95446f1343f1274cecc8ea465f2b749b9e46067b259c5b2a74c7f85'
    })) {
      const m = files.find(m => m.id === id)
      const text = m.has ? [...m.has, ...(m.retained ?? [])].join('\n') : 'Prior guide\n'
      const stale = { has: () => true, sha: () => previous, text: () => text }
      eq(P.verifyMods({ mods: [m] }, stale, null).findings.map(f => f.code),
        m.instructions ? ['MOD-MARKER-MISSING', 'MOD-AG-PIN'] : ['MOD-AG-PIN'], id)
    }
  }
})
test('joined title guides require each complete disclosure and the original body', () => {
  const tree = text => ({ has: () => true, text: () => text, sha: () => sha(text) })
  const stock = '![Preview](preview.svg)\n\nOriginal body\n'
  for (const target of P.TARGETS) {
    const guides = P.defaultPolicy(target).mods.filter(m => m.group === 'guide')
    const titles = guides.filter(m => m.instructions)
    eq(titles.map(m => m.id), ['DETAIL.zh.md', 'DETAIL.md'].map(f => 'guide:experimental-session-titles-bundle:' + f))
    const check = (m, text, input = stock) => P.verifyMods({
      mods: [{ ...m, agSha: sha(text) }]
    }, tree(text), tree(input)).findings.map(f => f.code)
    for (const [i, m] of titles.entries()) {
      const [first, second] = m.instructions.split('\n\n')
      ok(first.includes(i ? 'while plugins were paused' : '插件暂停期间'))
      ok(second.includes(i ? 'after you stop a reply' : '停止回复后'))
      ok(second.includes(i ? 'another authorised group' : '其他已授权分组'))
      const exact = m.instructions + '\n\nOriginal body\n'
      eq(check(m, exact), [])
      for (const changed of [first, exact.replace(first, ''), exact.replace(second, ''), exact.replace(second, first),
        exact.replace(m.instructions, titles[1 - i].instructions), exact + 'more', exact.slice(0, -1),
        exact.replace('Original body', stock)])
        ok(check(m, changed).includes('MOD-DERIVATION'), m.id)
      ok(check(m, exact, 'Original body\n').includes('MOD-STOCK-SHAPE'))
    }
    const ordinary = guides.find(m => !m.instructions)
    eq(check(ordinary, 'Instruction\n\nOriginal body\n'), [])
    for (const text of ['Only one line', 'Instruction\nExtra\n\nOriginal body\n'])
      ok(check(ordinary, text).includes('MOD-DERIVATION'))
  }
})
test('joined client checks survive a replaced output hash', () => {
  const tree = text => ({ has: () => true, text: () => text, sha: () => sha(text) })
  const paging = ['function pageModelQuote(event, card)', "event.key !== 'PageUp' && event.key !== 'PageDown'",
    'event.nativeEvent?.keyCode === 229', 'note.scrollHeight <= note.clientHeight',
    'Math.floor(note.clientHeight * 0.7)', 'note.scrollHeight - note.clientHeight',
    '"aria-keyshortcuts":"PageUp PageDown"']
  const guards = {
    chat: ['Model access denied.', '模型请求被拒绝。', 'createTurnActivity(', "hidden ? 'hidden' : paused ? 'paused'",
      'removeEventListener', '(AgTurnActivity,{paused})', 'TextShimmer,{active:false',
      "...(globalThis.__AG_PRODUCT__?.employee===true?{\"message.failure.auth\":\"Model access denied. Refresh the model list or check Device and quota.\"}:{\"message.failure.auth\":`Model access denied. Check your group access in AG_> Account. If the group is paused, resume it under Devices and keys.`})",
      "...(globalThis.__AG_PRODUCT__?.employee===true?{\"message.failure.auth\":\"模型请求被拒绝。请刷新模型目录，或查看「设备与额度」。\"}:{\"message.failure.auth\":`模型请求被拒绝。请在「AG_> 账户」核对分组权限。如果分组已暂停，可在「设备与密钥」中恢复。`})",
      "\"agEmployeeUsageNote\":\"Auto review usage is unavailable here and excluded from main model totals. Context shows how full the window is. Check shared usage in Device and quota. Accepted requests may count even if they fail or stop.",
      "\"agUsageNote\":\"Main model totals exclude Auto review. Context shows how full the window is. The service determines charges and may bill accepted requests even if they fail or stop.",
      "\"agEmployeeUsageNote\":\"主模型用量不含自动审查。此处无法查看自动审查用量。上下文显示窗口占用。共享用量请查看「设备与额度」。已受理的请求即使失败或中止也可能计入额度。",
      "\"agUsageNote\":\"主模型用量不含自动审查。上下文显示窗口占用。费用以服务端为准，已受理的请求即使失败或中止也可能计费。",
      "if (api?.employee === true) return () => {}\n    const off = api?.onReviewUsage?.(({ session, tokens }) => {",
      "t(globalThis.__AG_PRODUCT__?.employee === true ? 'agEmployeeUsageNote' : 'agUsageNote')"
    ],
    'permission-presets': ['"data-ag-vi":entry.vi', 'VI-00542', 'VI-00543', 'entry.solid?',
      '"data-ag-permission-trigger":"composer"', '"data-ag-permission-trigger":"settings"'],
    'model-selection': [...paging, 'pageModelQuote(event,menuRef.current))return;', 'if(modelListKey(event,groupsRef.current', 'agActive.provider,agActive.model,agQuote',
      '"aria-description":agQuote||void 0', '!showSearch&&index===activeModelIndex&&agQuote',
      'profile?.groups?.length === 1', 'scope !== null && group.id === scope',
      '(live.routeRevision ?? live.revision) !== group.revision', 'profile.catalogSequence !== group.sequence',
      'live.needsVerification || until <= Date.now()', 'const expired = entry => entry.stale === true',
      'sync && api.refreshModels ? api.refreshModels() : api.profile()', 'selectRemembered(directory,selection,profile,effort)',
      'selectRemembered(directory,selection,fresh?.result)', 'generation !== directory.generation',
      'state.current.reasoningEffort !== selection.reasoningEffort', 'if (!commit()) unsubscribe = directory.store.subscribe(commit)',
      'row.priceText !== group.prices.get(id)', 'if (attempt.current !== token) return', 'agGuard(state.current',
      'directory.getSnapshot()===state?apply():deny(modelWarning())', 'if (reason) retired.set(option, reason)',
      'selection.provider !== provider || selection.model !== id', 'modelScope(fresh, api.employee) !== scope',
      'option.agVerify(directory,selection,fresh?.result)'],
    commands: [...paging, 'pageModelQuote(ev,ev.currentTarget))return;onKeyDown(ev)', 'rows[state.active].id,agQuote',
      '"aria-description":!state.error&&agQuote||void 0', '"data-ag-vi":entry.vi', 'VI-00542', 'VI-00543', 'state.options.agView',
      'agView?.subscribe(', 'agView?.detached?null:', 'agView?.issue(option)', '[option.label,option.agModelId]',
      'function permissionArgument(', 'now.attachmentIds === state.attachmentIds',
      "segment.via !== 'menu'", "state?.phase !== 'plain'", 'state.attachmentIds.length', 'state.occurrences.length',
      'draft?.text !== state.draft', 'draft.command', 'draft.quotes?.length', 'input.agSlashEnd',
      'const match = /^([\\t\\p{Zs}]*)(\\/\\S*)[\\t\\p{Zs}]+(\\S+)[\\t\\p{Zs}]*$/u.exec(state.draft)',
      'span.start !== match[1].length', 'draftRev !== state.draftRev', 'match[2].toLowerCase()',
      "'/permission'.startsWith(trigger) || '/权限'.startsWith(trigger)", 'end = span.start + match[2].length',
      'span.end <= span.start', 'span.end > end', 'span.end < end && !literal', 'if (!literal || span.end < end)',
      "ctx.get('inputTriggers')?.sessionOf?.(ctx)", 'controller?.menu?.getSnapshot()', "group.source === 'command'",
      'const hit = controller?.hit', '!menu?.open', "commands?.status !== 'ready'", "row.name === 'permission'",
      'hit?.span !== span', 'hit.query !== state.draft.slice(span.start + 1, span.end)',
      'preset: match[3]', 'span: { ...span, start: 0, end: state.draft.length }', 'now.draftRev === draftRev',
      'now.draft === state.draft', '(!wholeLine || wholeLine.current())', 'options.some(row => row.id === argument.preset)',
      'wholeLine = argument', 'filterOptions(options, search).findIndex(row => row.id === argument.preset)',
      'binding.spec.agInitial?.(options,current.search):undefined)??currentIndex(options,current.search)',
      'return index < 0 ? undefined : index', 'now.search === state.search', 'now === state', '!event.nativeEvent?.repeat',
      's.confirming===null||!s.acknowledged)return;', 's.acknowledged===acknowledged)return;',
      'case`Enter`:ev.preventDefault();agPicker', 'else agPicker', '[popup,agPicker,agPicker&&state,rows.length',
      '!event.repeat', 'now.options === state.options', 'binding.spec.agFinish?.(option,agOutcome)',
      'if (wholeLine) segment.span = wholeLine.span', 'if(agPermission)return (async function permissionResult(',
      '!value.commandId.trim()', 'current() === preset', 'runtime.notifyExecuted(id, choice.name, applied ? result : outcome)'],
    conversation: ['if (verify) route = await verify()', 'route?.()\n    ownership?.agCheck?.()',
      'api.employee ? api.verifyModels() : api.verifyModels(group)', 'state.current.reasoningEffort !== current.reasoningEffort',
      'scope.stale || scope.needsVerification || !row', 'attempt.agModel=true', 'if(!this.core.inflight?.attempt.agModel)', 'attempt.agModel)return this.onAdjudicationFailed',
      'ag-release:', 'this.agReleased=Number(match[1])', 'marks.set(released, { recovered: true })',
      'expanded.set(at + word.length - 1, mark)', 'workspaceNavigation.openSession(current)',
      'inputState?.agWorkspaceWait', 'shell.agWorkspaceWait !== wait', 'shell.snapshot === waiting ? before : shell.compose()',
      'uploadsPending||input?.agWorkspaceWait!==void 0', 'if(this.agWorkspaceWait)return;let state;',
      'next.snapshot.attachmentIds.length', 'if (saved(target))', 'signal?.aborted', 'from.snapshot === previous',
      'semantic(shell.agSaveHeld(shell.draftSnapshot))', 'shell.persistDraft ?? store.create(id).actions.setDraft',
      'saved(source) === expected', 'check(verified(original) && untouched())', 'from.snapshot === origin && received()',
      "owns(from, origin, '')", 'disk !== written && disk !== prior', 'shell.snapshot !== before',
      '(!clearing && original === wanted) || saved(source) === wanted', 'id === target && (changed || disk === wanted) && !canDiscard()',
      'from.removeAttachment(id);concreteConversation(ctx).rebindDraftFiles'],
    connectors: ['revision),true)', 'agSwitch&&!answer.ok', 'connectors/refused',
      'the switch is saved and takes effect after DSH restarts', '?"status":"alert"', 'Switch saved.', '开关设置已保存。'],
    'plugin-manager': ['!this.transientRegistry&&!agPrivate(registry)', 'agEditing.add(draft);onChooseRegistry(draft)',
      '!agEditing.has(install.registry)', 'setCustomRegistryDraft(agPrivate(choice.url)', 'if(agPrivate(url))return',
      'chunk=agLogChunk(this.agJobs??=new Map(),chunk)', 'argv: chunk.argv.map(agDiagnostic)', 'agDisplay(state.update)',
      'agDisplay(versions)', 'agDisplay(pkg)', 'const failure=agDisplay(install.failure)', 'agDiagnostic(install.logPath)',
      'agDisplay(install.approvedBuilds)', 'agDiagnostic(install.spec)', 'agDisplay(install.confirmed)', 'agDisplay(install.subject)',
      'result.result.enabled===false?', 'subject?.selection===void 0?t("agOff")', 'you may need to reinstall it.', '可能需要重新安装插件。'],
    'plugin-market': ['labelled.test(path)', 'decodeURIComponent(path)', 'id:index.url,label:', 'position + 1',
      'agMarketAddress(index.url,position)', 'children:address}', 'removeSourceNamed`,{url:address}',
      'address===index.url?index.error:t("readFailed")', 'agPrivateMarketURL(src)'],
    workspace: ['beforeOpen?.agWait?.(navigation)', 'ctx.layout.beginNavigation()', 'if (live()) pick(', 'if (!signal.aborted) service.replaceMain(',
      'archived.has(session.id)', 'Unsent draft', '未发送的草稿', 'beforeOpen(id,navigation)', '!navigation.aborted',
      'Check both sessions', '请检查两个会话中是否有副本'],
    attachment: ['card.isConnected', 'card.checkVisibility(', 'if (cards.length !== 1)', 'if (owners.length === 1)',
      'uninstall ??= install(destination', 'reset();const target=destination(event)', 'target?.canAcceptDrop']
  }
  for (const target of P.TARGETS) {
    const clients = P.defaultPolicy(target).mods.filter(m => m.presentation)
    // Previous clients must fail the new pins even with all current markers present.
    for (const [name, previous] of [
      ['chat', '57d70a68283cb1449adc6d9dfbfde4f63a030d4f7fb7dd616647d9491191e1ad'],
      ['commands', '44eed9d3e818265845e751eea3143af552c3bbb1f4451f288b90899300585bc8'],
      ['model-selection', '3bb748e332132b2665c2db6e27e68a69b6f5b21cbf28efb5df0ba59a3648d9eb'],
      ['conversation', '32ffc254e3c21a5b2cd95ef7cd4e36b12072bbe8dc984acb158f9e0cb7b32528'],
      ['model-selection', 'aa38a7547f9dfa6f41d259689c231a3a048b41e7edeb4735bcd0edf7c86220dc']
    ]) {
      const m = clients.find(m => m.id === 'client:dsh-client-ui-' + name)
      const stale = { ...tree([...m.has, ...(m.retained ?? [])].join('\n')), sha: () => previous }
      eq(P.verifyMods({ mods: [m] }, stale, null).findings.map(f => f.code), ['MOD-AG-PIN'], name)
    }
    for (const [name, required] of Object.entries(guards)) {
      const m = clients.find(m => m.id === 'client:dsh-client-ui-' + name)
      const retained = m.retained ?? []
      if (name === 'attachment') eq(retained.length, 5)
      const input = [...m.gone, ...retained].join('\n')
      const output = [...m.has, ...retained].join('\n')
      const check = text => P.verifyMods({ mods: [{ ...m, stockSha: sha(input), agSha: sha(text) }] },
        tree(text), tree(input)).findings.map(f => f.code)
      eq(check(output), [])
      for (const guard of required) {
        ok(m.has.some(s => s.includes(guard)), name + ' ' + guard)
        ok(check(output.replaceAll(guard, 'wrong')).includes('MOD-MARKER-MISSING'), guard)
      }
      for (const marker of retained) {
        ok(check(output + marker).includes('MOD-RETAINED'))
        ok(check(output.replace(marker, '')).includes('MOD-RETAINED'))
      }
      for (const original of m.gone) ok(check(output + original).includes('MOD-ORIGINAL-PRESENT'))
    }
  }
})
test('joined adapters guard balance refusals, fork readback and import readiness', () => {
  const steps = {
    'ag-ui/images.mjs': [
      'const assignment = routes.get(provider)', 'const employee = assignment?.employee === true',
      'const delivered = delivery === true && (employee || !routes.has(provider))',
      'if (employee && !delivered && routes.get(provider) !== assignment &&\n              (!assignment.stamp || routes.get(provider)?.stamp !== assignment.stamp)) return false',
      'if (!employee && (exec.agent.session.id !== session || ctx.sessions.get(session) !== exec.agent.session))',
      'target(exec.agent, undefined, delivered ? assignment : undefined)',
      'const before = verdict(delivery)', 'return verdict(delivery)', 'async valid(id, delivery = false)'
    ],
    'ag-ui/orchestra.mjs': [
      "if (connected) send({ type: 'ag:review-usage', session, tokens })",
      'if (employee && record && record !== reviewed)', "type: 'ag:stage-review'",
      'if (reply.valid !== true || signal.aborted || !sameStage())',
      'yield* admit(options, next, record)',
      'record.approvedRoute !== routes.get(record.provider)?.stamp',
      'record.approvedRoute !== routes.get(record.provider)?.stamp', 'approvedRoute: routes.get(provider)?.stamp',
      "if (type === 'ag:image-review')", 'images.valid(message.request, message.delivery === true)'
    ],
    'ag-ui/retry.mjs': [
      "error?.type !== 'gateway_error'", 'message.length > 500', "message.startsWith(status + ': ')",
      'function plainFailure({ kind, failure }, output)', "kind === 'error' &&", '!output &&',
      "failure.code === 'AUTH' &&", 'failure.status === 403 &&', "refusal?.code === 'insufficient_quota'",
      "return { ...failure, code: 'QUOTA', message: refusal.message }",
      "if (/-delta$/.test(chunk?.type) || chunk?.type === 'block-end') output = true",
      "const visible = reason?.failure?.code === 'EMPTY_RESPONSE' ? answer : output", 'if (employee && reason?.failure)',
      'failure: employeeFailure(reason, visible)', 'const failure = reason?.failure && plainFailure(reason, visible)',
      'if (session && reportReview)', 'reportReview(session, finished ? reviewTokens(sample) : null)'
    ],
    'ag-ui/fork-save.mjs': [
      'const pending = new WeakMap()', "data.args !== ' always-ask'", 'session.firstLifecycleSeq !== session.inheritedEventCount',
      'setup.done.seq !== through', 'setup.run.data.commandId !== command', 'pending.delete(session)',
      'ctx.sessions.get(id) !== session', 'ctx.agents.get(id) !== setup.agent',
      "ctx.get('sessionPersistence')?.identity !== setup.identity", "ctx.permissionPresets.current(session) !== 'always-ask'",
      'own[start] !== setup.run', 'own.at(-1) !== setup.done', 'if ((await ctx.sessions.flush(session)) !== true) throw Error()',
      'check()', "ctx.sessionData.open(id, { mode: 'read', signal })", "getProjections(saved, ['permissions'])",
      'saved.persistedEventCount !== through + 1', 'projection.asOfSeq !== through',
      "projection.values.permissions?.currentValue !== 'always-ask'", 'meta.error !== false',
      "events.findLast(e => e.type === 'approval/policy')?.data.policy !== 'ask'",
      "events.findLast(e => e.type === 'sandbox/mode')?.data.mode !== 'danger-full-access'",
      '!isDeepStrictEqual(events.slice(cut), own)', 'check()', 'return { saved: true, session: session.id'
    ],
    'ag-ui/import-session.mjs': [
      'const stored = await readImport(', "evidence?.state === 'unconfigured' && available()", 'await repair(',
      'evidence = await inspect()', "if (evidence.state !== 'ready')", 'await workspace.attachSession(session)',
      'if (!present() || !attached())', 'evidence = await inspect()', 'if (!present() || !attached())',
      'return { session, prior: prior !== undefined }'
    ]
  }
  for (const target of P.TARGETS) {
    const policy = P.defaultPolicy(target)
    const read = file => fs.readFileSync(path.join(HERE, '../../runtime', file), 'utf8')
    const files = new Map(Object.keys(policy.overlay.reviewedModules).map(f => [f, read(f)]))
    eq(P.checkOverlayModules(policy, f => files.get(f)), [])
    for (const [file, sequence] of Object.entries(steps)) {
      ok(policy.adapters.ui.includes(path.basename(file)))
      const source = files.get(file)
      let pos = 0
      for (const step of sequence) {
        const start = source.indexOf(step, pos)
        ok(start >= pos, file + ' ' + step)
        pos = start + step.length
        const altered = source.slice(0, start) + source.slice(pos)
        eq(P.checkOverlayModules(policy, f => f === file ? altered : files.get(f)).map(f => [f.code, f.subject]),
          [['OVERLAY-MODULE-DRIFT', file]])
      }
    }
  }
})
test('joined feedback copy binds the typed command and only the two native dialog hints', () => {
  const tree = text => ({ has: () => true, text: () => text, sha: () => sha(text) })
  for (const target of P.TARGETS) {
    const clients = P.defaultPolicy(target).mods.filter(m => m.presentation)
    const commands = clients[2], dialog = clients[17]
    eq([commands.id, dialog.id], ['client:dsh-client-ui-commands', 'client:dsh-client-ui-message-feedback'])
    eq(dialog.path, NS + 'dsh-client-ui-message-feedback/lib/client.js')
    ok(dialog.exactReplacements)
    eq(dialog.has.length, 2)
    eq(dialog.gone.length, 2)
    // A command carrying text bypasses the dialog. Both English and Chinese descriptions
    // must change without dropping the existing permission and command guards.
    for (const [before, after] of [
      ['发送关于当前会话的反馈', '在会话日志中记录反馈'],
      ['Record feedback about this session', 'Add feedback to the session log']
    ]) {
      const menu = text => '"description.feedback":`' + text + '`'
      ok(commands.gone.includes(menu(before)) && commands.has.includes(menu(after)), after)
    }
    const previous = '97a42a26cd3c267d867b5e28526b83add641b3b77d2f7b4774dff962fef2a178'
    const stale = { ...tree([...commands.has, ...commands.retained].join('\n')), sha: () => previous }
    eq(P.verifyMods({ mods: [commands] }, stale, null).findings.map(f => f.code), ['MOD-AG-PIN'])

    const fixture = (zh, en) => 'zh:{"dialog.hint":`' + zh + '`},en:{"dialog.hint":`' + en +
      '`},ja:{"dialog.hint":`unchanged`};placeholder:t(`dialog.hint`);sessionFeedback.record(entry)'
    const original = fixture('填写详情以帮助我们改进体验，提交内容会包括当前对话的日志',
      'Add details to help us improve. Your submission will include the current conversation log.')
    const updated = fixture('反馈记入会话日志。提交时不会上传日志。手动导出的日志可能包含本次和之前的反馈。',
      'Feedback goes in the session log. Submitting won’t upload the log. A manual export may include this and earlier feedback.')
    // Supply consistent hashes even for tampered inputs. Reconstruct the entire output from stock.
    const check = (after, before = original) => P.verifyMods({
      mods: [{ ...dialog, stockSha: sha(before), agSha: sha(after) }]
    }, tree(after), tree(before)).findings.map(f => f.code)
    eq(check(updated), [])
    for (const [i, label] of dialog.has.entries()) {
      const reverted = check(updated.replace(label, dialog.gone[i]))
      for (const code of ['MOD-MARKER-MISSING', 'MOD-ORIGINAL-PRESENT', 'MOD-DERIVATION']) ok(reverted.includes(code), label)
      eq(check(updated + label, original + dialog.gone[i]), ['MOD-DERIVATION'])
    }
    for (const text of ['unchanged', 'placeholder:t(`dialog.hint`)', 'sessionFeedback.record(entry)'])
      eq(check(updated.replace(text, 'changed')), ['MOD-DERIVATION'], text)
    const [zh, en] = dialog.has
    const swapped = updated.replace(zh, 'TEMP').replace(en, zh).replace('TEMP', en)
    eq(check(swapped), ['MOD-DERIVATION'])
  }
})
test('joined saved app copy changes only the two approved fields in each locale', () => {
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const m = p.mods.find(m => m.id === 'client:dsh-cua')
    ok(m.presentation && m.exactReplacements)
    eq(m.path, NS + 'dsh-cua/lib/client.js')
    eq([m.gone.length, m.has.length], [4, 4])
    const source = 'retryApproval:`Ask again`,' + m.gone.join(',') + ',retryApproval:`再次询问`'
    const updated = 'retryApproval:`Ask again`,' + m.has.join(',') + ',retryApproval:`再次询问`'
    const tree = text => ({ has: () => true, text: () => text, sha: () => sha(text) })
    // Give each mutation internally consistent digests. The derivation must still reject it.
    const check = (text, original = source) => P.verifyMods({
      mods: [{ ...m, stockSha: sha(original), agSha: sha(text) }]
    }, tree(text), tree(original)).findings.map(f => f.code)
    eq(check(updated), [])
    for (const label of ['Ask again', '再次询问']) {
      eq(check(updated.replace(label, 'changed')), ['MOD-DERIVATION'])
    }
    for (const [i, value] of m.has.entries()) {
      ok(check(updated.replace(value, m.gone[i])).includes('MOD-MARKER-MISSING'))
      ok(check(updated + value, source + m.gone[i]).includes('MOD-DERIVATION'))
    }
    for (const [doc, stale] of [
      ['DETAIL.zh.md', '2a87ead43a3351a5566c5015c14ff7820a9c9946e6e329bcc135ff7aeb18dac6'],
      ['DETAIL.md', '61c02fc1371c0f239299699aa3cada5016f97729149f9d8f7be30bd4ff3bf101']
    ]) {
      const guide = p.mods.find(r => r.id === 'guide:cua-bundle:' + doc)
      const old = { ...tree('Previous instruction\n'), sha: () => stale }
      eq(P.verifyMods({ mods: [guide] }, old, null).findings.map(f => f.code), ['MOD-AG-PIN'])
    }
  }
})
test('joined lazy SQLite dependency requires the reviewed operation and a usable transaction API', () => {
  const root = path.join(ROOT, 'sqlite')
  const name = 'startup-recovery.mjs'
  const file = path.join(root, name)
  fs.mkdirSync(root)
  const source = fs.readFileSync(path.join(HERE, '../../runtime', name), 'utf8')
  const engine = miniTree({
    [NS + 'dsh/package.json']: j({ name: NS + 'dsh', version: ENGINE, exports: { './profile-boot': './profile.mjs' } }),
    [NS + 'dsh/profile.mjs']: 'export function runProfile() {}'
  })
  for (const target of P.TARGETS) {
    const check = text => {
      fs.writeFileSync(file, text)
      return P.checkImportContract(engine, root, P.defaultPolicy(target))
    }
    const okResult = check(source)
    eq(okResult.findings, [])
    eq(okResult.specifiers, [NS + 'dsh/profile-boot', 'node:sqlite'])
    const spelling = 'long ? toNamespacedPath(file) : file'
    for (const [from, to] of [
      ["process.platform === 'win32'", 'true'], ['file.length >= 260', 'file.length > 260'],
      ['long && !localDrivePath(file)', 'false'], ['expected !== before', 'false'],
      ["'-wal'", "'-other'"], ['process.getBuiltinModule', 'other'], ['node:sqlite', 'sqlite'],
      [spelling, 'file'], [spelling, 'toNamespacedPath(file)'], [spelling, 'long ? file : toNamespacedPath(file)'],
      ['timeout: 0', 'timeout: 1'], ['BEGIN EXCLUSIVE', 'BEGIN'], ['!db.isTransaction', 'false'],
      ['identity(file) !== id', 'false'], ['db.close()', 'void 0'], ['owners.delete(db)', 'owners.clear()']
    ]) {
      ok(source.includes(from), from)
      const drift = check(source.replace(from, to) + '\n// ' + from)
      ok(drift.findings.some(f => f.code === 'IMPORT-PROFILE-LOCK'), from)
    }
  }
  let closed = 0
  for (const api of [undefined, {}, { DatabaseSync: class {
    isTransaction = false
    exec() {}
    close() { closed++ }
  } }]) {
    let refused = false
    try { P.checkSqliteApi(api) } catch { refused = true }
    ok(refused)
  }
  eq(closed, 1)
  // Only an inert API double here. Verification of the shipped Node is a separate probe.
  class DatabaseSync {
    isTransaction = false
    constructor(name, options) {
      eq(name, ':memory:')
      eq(options, { timeout: 0 })
    }
    exec(sql) {
      eq(sql, 'PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE')
      this.isTransaction = true
    }
    close() { closed++ }
  }
  P.checkSqliteApi({ DatabaseSync })
  eq(closed, 2)
  for (const key of ['exec', 'close']) {
    class Missing extends DatabaseSync {}
    Missing.prototype[key] = true
    let refused = false
    try { P.checkSqliteApi({ DatabaseSync: Missing }) } catch (e) { refused = e instanceof TypeError }
    ok(refused, key)
  }
})
test('joined guards cover both connector actions, failed replacement, explicit submit and goal resolution before F9', () => {
  const required = {
    'host:dsh-mcp-account': ['replacementFailure', 'result.id !== attempt.id', 'MCP OAuth cleanup failed', '})(attempt, view.result)'],
    'client:dsh-client-ui-connectors': ['agGeneration!==this.agGeneration', 'agDone?.(answer)', 'connectors:{},busy:[],failed:null', 'ag.label('],
    'client:dsh-client-ui-plugin-manager': ['switching(packageName,enabled)', 'switching(name,true)', 'agRead?.(', 'agDone?.(result)', 'AG_DISCLOSURES'],
    'client:dsh-client-ui-input-trigger': ['function dollarMenu(', 'agSlashSources()', 'return"consumed"', 'function watchDirectory(', 'connection/reset', 'function goalControl(', '})(line)}async resolveClaim('],
    'client:dsh-client-ui-permission-presets': ['agPermissionEpoch:()=>catalog.invalidations.getSnapshot().count'],
    'client:dsh-client-ui-skill': [
      'source.agInvalidate', 's.agReady(session, request.signal)', 's.agOwns(session, row.name)',
      'onPick(request).text.trim()', 'skill.whenToUse', 'entry.binding===sessions.binding(sessionId)',
      'rowsFrom.get(candidate) !== catalog', 'catalog.agPicked.set(receipt, { ref, controller })',
      'pick?.controller === controller', 'catalog.binding.ctx === controller.deps.actx',
      "source.agCurrent(controller, ref, reference[Symbol.for('ag.skill.pick')])"
    ],
    'client:dsh-client-ui-conversation': [
      'const writer = draft => write(draft)', 'shell.persistDraft === writer', 'queueMicrotask(release)',
      'const seed=draft.command||text?.agRecovered', 'command:draft.command,agRecovered:',
      'if (seed.command) restore([0], { recovered: true, saved: seed.command.token })',
      'at === 0 && selection.saved && text.match(/^\\S+/u)?.[0] === selection.saved.trimEnd()',
      'if(this.agSavedToken)value.command={token:this.agSavedToken}', 'value.agRecovered=this.agRecovered.slice()',
      'this.keepUndoBaseline();this.agSeed={agRecovered:true}', 'dirtyElements.size||dirtyLeaves.size',
      'prior && !recall', 'if (!recall) restore(seed.agRecovered', 'recall ? { recovered: true } : null',
      'selection.recovered) recovered.push(at + shift)', 'function slashCaret(', 'shell.agSlashes.get(at)?.recovered',
      'if(this.agBare?.recovered||inputTriggers===void 0){try{const control=function goalControl(',
      'if(this.agBare?.recovered)return (function adjudicateRecovered(', '(?:goal|目标))\\s+status$/u',
      '!attempt.attachmentIds.length && !attempt.occurrences.length && !attempt.quotes.length',
      '!controller.disposed && controller.deps.actx === shell.deps.actx',
      'runtime.directory.resolve(session.sessionId, match[1].slice(1))',
      "row?.definitionId !== '@deepseek-ai/dsh-command-goal'", 'runtime.claimOf(session, match[1])',
      "if (claim?.name === 'goal')", "type: 'adjudicated', attempt, outcome: { claim }",
      'control(line)\n  throw new Error(', 'control(draft)}catch(error){this.dispatchRun({type:"adjudication-failed"'
    ],
    'client:dsh-client-ui-commands': [
      'return{text:"/"+name+" ",agBare:pick.position==="leading"?', 'this.leadingClaim(', 'function goalControl(',
      'builtinCommandName(goal)==="goal"?goal.name:undefined', 's.name==="command"));const agHeld=(function commandAdmission(',
      'if(agHeld)return agHeld;if(agPermission)return (async function permissionResult(',
      ')(this,session,line,attachments,agPermission);agCheck?.();const result=await this.ctx.remote.commands.execute(',
      'agCheck?.();this.notifyExecuted(', 'entry.epoch === epoch', 'pick.candidate.agEpoch', 'pick.candidate.agOrigin',
      'row.definitionId !== definitionId', '(!identified && (row !== desc || picked !== epoch))',
      'runtime.execute(session, token, [], check)', 'agInput.composing(ev)', 'keyCode === 229', 'ime.current.until = Date.now() + 10'
    ]
  }
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    for (const [id, fragments] of Object.entries(required)) {
      const m = p.mods.find(r => r.id === id)
      eq(!!m.presentation, m.group === 'client')
      for (const text of fragments) ok(m.has.some(f => f.includes(text)), id + ' missing ' + text)
      if (id.endsWith('-input-trigger')) {
        for (const text of ['if(inserted)outcome.agInserted?.(this,receipt)', 'agCurrentSkill(ref,receipt)',
          'if(owner.agCatalog)return owner.codec.serialize(ref,signal,this);return owner.codec.serialize(ref,signal)',
          'onSpace(){const hit=this.hit;if(hit?.trigger==="$"&&(!this.menu.getSnapshot().open||this.menu.getSnapshot().groups.some(g=>agRetiring.has(g.items))))return false;',
          'this.live.controllers.values)c.agDismiss()', 'controller.agDismiss()\n    invalidate()',
          'controller.fetch !== fetch || !current.groups.includes(parked)', 'retire?.();return',
          'agRetiring.has(controller))return;this.reduce(', 'agRetiring.has(controller))return;console.error(',
          'includes(group))onPick(', 'includes(group))onHover(', 'this.dismissed===this.agWithdrawn',
          'this.execute(outcome,hit.span,src)', 'controller:this,source:src,match:src.matchEnter'])
          ok(m.has.some(f => f.includes(text)), id + ' missing ' + text)
      }
      if (id.endsWith('-commands') || id.endsWith('-input-trigger') || id.endsWith('-conversation')) {
        for (const text of ['(status|stop)', "name !== '目标'", "action === 'stop'", 'current !== name || !sourceAvailable?.()', "return '/' + name"])
          ok(m.has.some(f => f.includes(text)), id + ' missing ' + text)
      }
      if (id.endsWith('-commands')) {
        ok(m.gone.some(f => f.includes('this.runDetached(desc,pick.session,')))
        for (const text of [
          'function openPermission(', 'runtime.sessions().binding(id) !== binding',
          'runtime.directory.entry(id).epoch === epoch', 'ui.agPermissionEpoch() === catalog',
          'face.getSnapshot()?.currentValue === value', "if (spec.agCurrent()) return runtime.execute(context, '/permission ' + option.id",
          'agAccept?.(state,ev)!==false&&popup.select(state.active)', 'agAccept?.(state)!==false&&popup.select(index)',
          'agAccept?.(state)!==false&&popup.highlight(index)', 'if (!valid(true))', 'runtime.noticeFor(id,',
          'if (!popup.state.getSnapshot().submitting ||', 'if (wholeLine) segment.span = wholeLine.span',
          'agPicker===popup.binding?.spec.agCurrent&&(!agPicker||state===popup.state.getSnapshot())&&popup.confirm()'
        ]) ok(m.has.some(f => f.includes(text)), text)
        eq(m.has.filter(f => f.includes('if(this.binding?.spec.agCurrent?.()===false)return;')).length, 3)
        for (const action of ['acknowledge(value)', 'cancelConfirmation()', 'confirm()']) {
          const guarded = 'agPicker===popup.binding?.spec.agCurrent&&(!agPicker||state===popup.state.getSnapshot())&&' +
            'popup.' + action + '},[popup,agPicker,agPicker&&state])'
          eq(m.has.filter(f => f.includes(guarded)).length, 1, action)
        }
        for (const text of ['decoration.ui,pick.session,{via:`menu`,span:pick.span}',
          'confirming:option,acknowledged:false,error:null', 'onCancel:cancelRisk,onConfirm:confirmRisk',
          'if(this.binding!==binding)return;this.deps.consume(binding.segment)',
          '`slash/input-consume-token`,{guard:segment.via===`menu`?{kind:`span`,span:segment.span}'])
          ok(m.retained.some(f => f.includes(text)), text)
      }
      if (id.endsWith('-conversation')) {
        for (const text of [
          'this.agHistoric=tags.has("historic")', 'shell.agHistory?.get(editor.history.current?.editorState)',
          'if(applied)this.agSplice=span', 'function moveSlashes(', 'function trackSlashEdits(',
          'const draft=from.agSaveHeld(from.draftSnapshot)', 'write=draft=>persist(this.agSaveHeld(draft))',
          'if(inline||this.projection.occurrences.some(o=>o.source==="ag-held-prefix"))',
          'marks.set(at, { token })', 'value.agBareInline=this.agBareInline.slice()', 'if(this.agBare&&!this.agBare.recovered)return (async function adjudicateBare(',
          'source.matchEnter === selection.match', 'attempt.draftSnapshot.trim() !== token',
          'if (attempt.attachmentIds.length) return refuse(', 'if (current() && shell.consumeToken(',
          'pick.key===this.getKey()', 'reference.source==="skill"?reference:reference.ref',
          'attempt.agRev=this.rev', 'shell.rev !== rev', 'seen.has(receipt)', 'controller?.agCurrentSkill?.(ref, receipt)',
          'draft[offset - 1]', 'draft[offset + length]', 'shell.deps.inputTriggers?.() !== controller',
          'ownership.agCheck=accept?.agCheck;ownership.agCheck?.()', 'if (!plan.requestId) submission.abandon()'
        ]) ok(m.has.some(f => f.includes(text)), text)
        eq(m.has.filter(f => f.startsWith('ownership?.agCheck?.()')).length, 2)
        for (const text of ['this.pendingCommand={', 'if(draft.command===void 0)return;', 'if(undoable)this.keepUndoBaseline();'])
          ok(m.gone.includes(text), text)
        for (const text of [
          'beginCommand(claim,span){return this.applyClaim(claim,span,false)}', 'this.projection.command?.token',
          'bindDraftPersistence(actions.setDraft);inputActions.persistDraft()', 'this.persistDraft?.(this.draftSnapshot)',
          'cancelCommandRestore(){this.pendingCommand=void 0;', 'sinkSerialized(attempt,draft,mode){this.notifySubmission('
        ]) ok(m.retained.some(f => f.includes(text)), text)
      }
      const input = [...m.gone, ...(m.retained ?? [])].join('\n')
      const output = [...m.has, ...(m.retained ?? [])].join('\n')
      const tree = text => ({ has: () => true, sha: () => sha(text), text: () => text })
      const check = (after, before = input) => P.verifyMods({
        mods: [{ ...m, stockSha: sha(input), agSha: sha(output) }]
      }, tree(after), tree(before)).findings.map(f => f.code)
      eq(check(output), [])
      ok(check(output + '\n').includes('MOD-AG-PIN'))
      ok(check(output, input + '\n').includes('MOD-STOCK-DRIFT'))
      for (const marker of m.has) ok(check(output.replaceAll(marker, '')).includes('MOD-MARKER-MISSING'), id + ' ' + marker)
      for (const original of m.gone) ok(check(output + original).includes('MOD-ORIGINAL-PRESENT'))
    }
  }
})
test('joined verification binds exit ownership, seed, recovery, browser and both review bridges for workbench recovery', async () => {
  const { verifyReviewBridge } = await import('./runtime-inputs.mjs')
  const main = ['ag:review-usage', 'host?.stop()', 'reserveHostProfile', 'shutdownFailed', 'streamGrace',
    'onWorkerStopFailure', 'onStopFailure', 'signingOut', 'getBuiltinModule("node:sqlite")', '.host-main-v1',
    'profileLocked', 'graphStage', 'modelRequests + imageRequests', 'deliveryChoice', 'cancelDelivery',
    'chooseRenewal', 'cancelRenewal', 'renewal?.attempt', 'retryCancellation', 'claimsShortcut', 'cancelCleanup', 'cancelUnconfirmed',
    'cancelPending', 'renewalCancellation', '"forkSaved"', '"ag:fork-saved"']
  main.push('wc.send("ag:workbench-load", load.current)', 'wc.ipc.on("ag:workbench-mounted",',
    'event.senderFrame !== wc.mainFrame', 'main(event.senderFrame.url) && main(wc.getURL()) && load.mounted(document)',
    'this.#closed || !this.#timer || this.#document !== document', 'load.initial.then(')
  const harness = `let boot, mounted = !1, acknowledge = () => {
    mounted && boot !== void 0 && (electron.ipcRenderer.send("ag:workbench-mounted", boot), boot = void 0);
  };
  electron.ipcRenderer.once("ag:workbench-load", (_event, generation) => { boot = generation, acknowledge(); });
  const api = {
    workbenchMounted: () => { mounted = !0, acknowledge(); },
    onReviewUsage: (fn) => listen("ag:review-usage", fn),
    chooseRenewal: (ticket, decision) => request("chooseRenewal", { ticket, decision }),
    cancelRenewal: (attempt) => request("cancelRenewal", { attempt }),
    retryCancellation: () => request("retryCancellation"),
    forkSaved: (id, command, through) => request("forkSaved", { id, command, through })
  }`
  // Use the actual supervised owner as inert text. Neither the listener nor any child runs.
  const source = fs.readFileSync(path.join(HERE, '../../src/main/child-lifetime.ts'), 'utf8')
  const watch = 'function watchHost(child) ' + P.functionBody(source, 'watchHost').replaceAll("'", '"')
  const body = main.join(' ') + '\n' + watch
  verifyReviewBridge(body, harness)
  const compact = body.replace('if (requested) return done', 'if (requested)\n      return done')
    .replace('12000', '12e3').replaceAll('= true', '= !0')
  verifyReviewBridge(Buffer.from(compact), Buffer.from(harness))
  const reject = (text, preload, why) => {
    let refused = false
    try { verifyReviewBridge(text, preload) } catch (error) { refused = error.code === 'ERR_ASSERTION' }
    ok(refused, why)
  }
  for (const word of main) reject(body.replace(word, ''), harness, word)
  for (const word of ['"forkSaved"', '"ag:fork-saved"']) reject(body.replace(word, ''), harness, word)
  reject(main.join(' ') + ' watchChild watchHost stopHost "stopped"', harness, 'obsolete stopHost')
  for (const word of [
    'watchChild(child)', 'child.on("message", receive)', 'child.off("message", receive)', '"stopped"',
    '!requested || ', 'stopped || ', '!lifetime.live()', 'lifetime.retire()', 'clean && ', 'sent && ',
    'if (requested) return done', 'requested = true', 'lifetime.arm(12000)', 'sent = true',
    'lifetime.send(', 'type: "stop"', '{ lifetime, stop }'
  ]) {
    ok(watch.includes(word), word)
    reject(body.replace(word, 'wrong') + '\n// ' + word, harness, word)
  }
  for (const word of ['workbenchMounted:', 'mounted = !0', 'boot = generation', 'mounted && boot !== void 0',
    'once("ag:workbench-load"', 'send("ag:workbench-mounted", boot)', 'boot = void 0',
    'onReviewUsage:', 'listen(', 'ag:review-usage', 'chooseRenewal:', '{ ticket, decision }',
    'request("chooseRenewal"', 'cancelRenewal:', '(attempt)', 'request("cancelRenewal"', '{ attempt }',
    'retryCancellation:', 'request("retryCancellation")', 'forkSaved:', 'request("forkSaved"', '{ id, command, through }'])
    reject(body, harness.replace(word, 'wrong') + '\n// ' + word, word)
  reject(body, harness.replace('(attempt) => request("cancelRenewal", { attempt })', '() => request("cancelRenewal")'),
    'obsolete unscoped cancellation')
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    for (const file of [
      'runtime.mjs', 'build-pnpm.mjs', 'ui-copy.mjs', 'plugin-state.mjs', 'market-display.mjs', 'plugin-guides.mjs', 'workbench-ui.mjs',
      'media-choice.mjs', 'voice-copy.mjs', 'approval-ui.mjs', 'bridges.mjs',
      '../src/startup-recovery.ts', '../src/ui/App.vue', '../src/ui/DeliveryChoice.vue', '../src/ui/style.css',
      '../src/shared.ts', '../src/main/harness.ts', '../src/main/native-services.mjs',
      '../src/native/identity.mjs', '../src/native/visuals.jsx', '../src/native/account.jsx',
      '../src/main/delivery-protocol.ts', '../src/main/delivery.ts', '../src/main/renewal.ts',
      ...['host-profile', 'child-lifetime', 'index', 'engine', 'native', 'native-view', 'workbench', 'product', 'images', 'storage', 'client'].map(n => '../src/main/' + n + '.ts'),
      ...['connector-status.mjs', 'tools.jsx', 'tools.css', 'admission.mjs', 'admission-store.mjs', 'receipts.mjs', 'recovery.jsx', 'composer.jsx'].map(n => '../src/native/' + n)
    ]) ok(P.isHex64(p.scriptPins.reviewed[file]), file)
    for (const text of ['data-ag-raw', 'ag-unit-price', 'ag-model-price',
      'Group access has changed. Check your group and model.', 'ag-sync-models', 'Sync failed. Retry', '.workbenchMounted()', 'getPropertyValue("--ag-vi-ink").trim()',
      'forkSaved', '分叉可能沿用原权限。', 'The fork may keep the original permissions.', 'agConnectorStatus', 'agSlashSources', 'agOwns', 'PI_AI_ERROR', 'reviewMatches',
      'chooseRenewal', 'cancelRenewal', 'cancel-renewal', 'cancel/', 'retryCancellation', 'useModalLayer', 'ag-visual-zoom', 'renewalChoice',
      'ag-held-prefix', 'agHeldInline', 'cancelCleanup', 'Retry cleanup', '重试清理', 'Saving updated access…', '正在保存授权更新…'])
      ok(p.runtimeInputs.clientMarkers.includes(text), text)
  }
})
test('paired recovery, chat and verbatim engine inputs reject stale or missing bytes on both targets', () => {
  for (const target of P.TARGETS) {
    const policy = P.defaultPolicy(target)
    const ids = Object.freeze(['client:dsh-client-ui-chat', 'client:dsh-client-ui-commands', 'client:dsh-client-ui-conversation', 'client:dsh-session-auto-resume', 'host:dsh-session-auto-resume'])
    const mods = Object.freeze(ids.map(id => policy.mods.find(m => m.id === id)))
    eq(mods.map(m => m.path.split('/').pop()), ['client.js', 'client.js', 'client.js', 'client.js', 'index.js'])
    const tree = values => ({ has: file => values.has(file), sha: file => values.get(file), text: file => values.get(file) })
    for (const m of mods) {
      const before = [...m.gone, ...(m.retained ?? [])].join('\n')
      const after = [...m.has, ...(m.retained ?? [])].join('\n')
      const fixture = { ...m, stockSha: sha(before), agSha: sha(after) }
      const bytes = text => ({ ...tree(new Map([[m.path, sha(text)]])), text: () => text })
      const errors = (a, s = before) => P.verifyMods({ mods: [fixture] }, bytes(a), bytes(s)).findings.map(f => f.code)
      eq(errors(after), [])
      ok(errors(before).includes('MOD-REVERTED'))
      ok(errors(after + '\n').includes('MOD-AG-PIN'))
      ok(errors(after, before + '\n').includes('MOD-STOCK-DRIFT'))
      eq(m.retained?.length ?? 0, m.id === 'client:dsh-client-ui-conversation' ? 6 :
        m.id === 'client:dsh-client-ui-commands' ? 5 : m.group === 'host' ? 1 : 0)
      for (const f of Object.freeze([...(m.retained ?? [])])) {
        ok(errors(after.replace(f, '')).includes('MOD-RETAINED'))
        ok(errors(after + f).includes('MOD-RETAINED'))
        ok(errors(after, before.replace(f, '')).includes('MOD-RETAINED'))
        ok(errors(after, before + f).includes('MOD-RETAINED'))
      }
    }
    const inputs = Object.freeze([...policy.runtimeInputs.stockInputs])
    eq(inputs.slice(0, 8).map(m => m.path), [
      'dsh-agent-loop', 'dsh-schedule', 'dsh-tool-session-control', 'dsh-agent',
      'dsh-llm', 'dsh-session-store', 'dsh-session-data', 'cordis'
    ].map(name => NS + name + '/lib/index.js'))
    eq(inputs.length, 16)
    eq(new Set(inputs.map(m => m.path)).size, 16)
    eq(inputs.slice(8, 14).map(m => m.path), [
      'session', 'session-data-persisted', 'session-persistence', 'session-projection', 'commands', 'permission-presets'
    ].map(name => NS + 'dsh-' + name + '/lib/index.js'))
    eq(inputs.slice(14).map(m => m.path), [NS + 'dsh-command-goal/lib/index.js', NS + 'dsh-client-ui-reference/lib/client.js'])
    const pins = new Map(inputs.map(m => [m.path, m.sha]))
    const check = (a, b) => P.verifyUnmodified({ ...policy, unmodified: [] }, tree(a), tree(b)).findings.map(f => f.code)
    eq(check(pins, pins), [])
    for (const { path } of inputs) {
      const bad = new Map(pins)
      bad.delete(path)
      eq(check(bad, pins), ['SAME-MISSING'])
      eq(check(pins, bad), ['SAME-STOCK-MISSING'])
      bad.set(path, hex('wrong'))
      eq(check(bad, bad), ['SAME-HASH', 'SAME-STOCK-DRIFT'])
    }
  }
})
test('profile evidence requires the complete ordered presentation, excluding Host and voice', () => {
  for (const target of P.TARGETS) {
    const policy = P.defaultPolicy(target)
    const clients = Object.freeze(policy.mods.filter(m => m.presentation))
    eq(clients.length, 21)
    const list = Object.freeze(clients.map(m => ({ name: m.id.slice(7), sourceSHA256: m.stockSha, sha256: m.agSha })))
    eq(list.map(p => p.name), [
      'dsh-client-ui-chat', 'dsh-client-ui-permission-presets', 'dsh-client-ui-commands', 'dsh-cua',
      'dsh-client-ui-settings-web-search', 'dsh-client-ui-model-selection', 'dsh-client-ui-user-questions',
      'dsh-client-ui-conversation', 'dsh-client-ui-input-trigger', 'dsh-client-ui-skill', 'dsh-client-ui-connectors',
      'dsh-client-ui-plugin-manager', 'dsh-client-ui-plugin-recommendations', 'dsh-session-auto-resume',
      'dsh-client-ui-workspace', 'dsh-client-ui-primitives', 'dsh-client-ui-attachment', 'dsh-client-ui-sidebar-documentpreview', 'dsh-client-ui-message-feedback',
      'dsh-client-ui-plugin-market', 'dsh-client-ui-settings-general'
    ])
    const registration = { rowsByProfile: { desktop: new Map() }, profiles: {} }
    const ag = { sha: file => clients.find(m => m.path === file)?.agSha }
    const check = presentation => P.checkEvidence({ list: [], presentation }, { policy, ag, registration }).findings.map(f => f.code)
    eq(check(list), [])
    for (const malformed of [null, {}, 'invalid', { ...list[11], sourceSHA256: null },
      { ...list[11], sha256: 'bad' }, { ...list[11], extra: true }])
      eq(check(list.with(11, malformed)), ['EVID-SHAPE'])
    for (const [i, item] of list.entries()) {
      ok(check(list.filter(p => p.name !== item.name)).includes('EVID-UI-NOT-RECORDED'))
      ok(check(list.map((p, j) => j === i ? { ...p, sourceSHA256: p.sha256 } : p)).includes('EVID-UI-SOURCE'))
      ok(check(list.with(i, { ...item, sha256: item.sourceSHA256 })).includes('EVID-UI'))
    }
    // A stale stage and its own matching declaration must still fail against the reviewed policy.
    for (const [i, obsolete] of [
      [0, 'e53d49df83d16ce7ab4277cd8738de80f1bda685d82ad1eacc9ae18143c5515b'],
      [1, 'c4a528ae281efda5ad70afdd96b947acfec53db6c097909ae41aaf60accb8369'],
      [2, 'd3e606dc5a7a4bd7c207d9f865d90368097db353af69ef366c06070d33995fca'],
      [5, '9a9aea811b80240076afa480b7386b34f095928df68ac97e2df6a8d29949fe20'],
      [2, 'c0dbc0457324c79ace9540bed9611464bc72b921c7a04e64583e6b2ecc2e768d'],
      [2, '94fea8313cef6adeffa0fceb78baad66ed5e8c6edc628533b1743c7f5d48d3df'],
      [7, '9043318e7c9d8416a53dd55be50e7bf0282f1f8806979f55663dad24883c5ad8'],
      [11, 'c81d166e14a4af99a53f3f459a25cae80ab7af7b4285be5c0c3c24993a32f231'],
      [11, 'd8cefb321627bac3e4ea042c9795361c100fbea24d7fbe611440dad5428c70a6'],
      [7, 'de9426f497a49aec38b18d10a64a7955e49e3e0f5bfa30f0b5c5ff1765259b72'],
      [10, 'aba44e974d37f417e12c13b8f16e3bbc9e49e7e2681e773c4194134b32a84652'],
      [11, '4bbc88a242ace265787cc49237368247276de0f13472a61648e5d38cc1f698a5'],
      [14, '2b3cc53e1fa7b75fcd3c4c4bc1e9cd1481588bb38695cd42ca2462bc3c4cdd0c'],
      [17, list[17].sourceSHA256], [18, list[18].sourceSHA256], [19, list[19].sourceSHA256], [20, list[20].sourceSHA256]
    ]) {
      const stale = list.with(i, { ...list[i], sha256: obsolete })
      const stage = { sha: file => file === clients[i].path ? obsolete : ag.sha(file) }
      const issues = P.checkEvidence({ list: [], presentation: stale }, { policy, ag: stage, registration }).findings
      eq(issues.map(f => [f.code, f.subject]), [['EVID-UI', list[i].name]])
    }
    ok(check([...list, list[0]]).includes('EVID-UI-LIST'))
    ok(check(list.toReversed()).includes('EVID-UI-LIST'))
    for (let i = 1; i < list.length; i++)
      ok(check(list.with(i - 1, list[i]).with(i, list[i - 1])).includes('EVID-UI-LIST'))
    for (const extra of policy.mods.filter(m => !m.presentation && (m.group === 'host' || m.group === 'client')))
      ok(check([...list, { name: extra.id.split(':')[1], sourceSHA256: extra.stockSha, sha256: extra.agSha }]).includes('EVID-UI-LIST'))
    ok(check([{ ...list[0], sha256: list[0].sourceSHA256 }, ...list.slice(1)]).includes('EVID-UI'))
  }
})
test('joined stamp follows the held renderer through ui-copy on both targets', async () => {
  const { reviewedStamp } = await import('./runtime-inputs.mjs')
  const entry = '../src/native/held-drafts.mjs'
  const dir = path.join(HERE, '../..')
  const fingerprint = P.recomputeFingerprint(dir).value
  ok(P.isHex64(fingerprint))
  for (const target of P.TARGETS) {
    const policy = P.defaultPolicy(target)
    const data = P.loadDesktop(dir, policy)
    const { scripts, stamp } = data
    eq(stamp.list, policy.engineStamp.files)
    const excluded = Object.keys(policy.engineStamp.notInputs)
    eq(excluded, ['primary.mjs', 'upstream.mjs', 'dsh-sources.json'])
    eq([...data.closure.files.keys()].sort(), [...stamp.list, ...excluded].sort())
    eq(P.checkStampInputs(data, policy).counts, { stamped: 33, reachable: 36, knownOmissions: 0, notInputs: 3 })
    for (const file of excluded) {
      const notInputs = { ...policy.engineStamp.notInputs }
      delete notInputs[file]
      const changed = { ...policy, engineStamp: { ...policy.engineStamp, notInputs } }
      ok(P.checkStampInputs(data, changed).findings.some(f => f.code === 'STAMP-INPUT-OMITTED' && f.input === file))
    }
    ok(data.closure.files.get(entry).from.includes('ui-copy.mjs'))
    eq(P.checkStampInputs(data, policy).findings.filter(f => f.severity !== 'INFO'), [])
    const version = reviewedStamp(fingerprint, f => scripts[f], target)
    eq(version, P.recomputeStamp(fingerprint, data, stamp.list, target).value)
    const dropped = stamp.list.filter(f => f !== entry)
    const stale = { ...data, stamp: { ...stamp, list: dropped } }
    eq(P.chooseStampList(stale, policy).list, stamp.list)
    ok(P.recomputeStamp(fingerprint, data, dropped, target).value !== version)
    const issues = P.checkStampInputs(stale, policy).findings
    for (const code of ['STAMP-INPUT-OMITTED', 'STAMP-INPUT-DROPPED'])
      ok(issues.some(f => f.code === code && f.input === entry))
    const swapped = [...stamp.list]
    const i = swapped.indexOf(entry)
    swapped.splice(i - 1, 2, entry, swapped[i - 1])
    ok(P.checkStampInputs({ ...data, stamp: { ...stamp, list: swapped } }, policy).findings.some(f => f.code === 'STAMP-INPUT-ORDER'))
    ok(P.recomputeStamp(fingerprint, data, swapped, target).value !== version)
    const altered = { ...scripts, [entry]: scripts[entry] + '\n' }
    ok(reviewedStamp(fingerprint, f => altered[f], target) !== version)
    eq(P.checkSourceInputs(policy, data.pkg, f => altered[f]).map(f => [f.code, f.subject]), [['SCRIPT-INPUT-DRIFT', entry]])
  }
})
test('joined Strike inputs invalidate each platform stamp independently, including raw JSON whitespace, as does the directory Host', async () => {
  const { reviewedStamp } = await import('./runtime-inputs.mjs')
  const dir = path.join(HERE, '../..')
  const fingerprint = P.recomputeFingerprint(dir).value
  const inputs = [
    ['../src/turn-activity.ts', 'indicator-ui.mjs'],
    ['../assets/strike.ts', '../src/approval.ts'],
    ['../assets/strike-icons.json', '../assets/strike.ts'],
    ['project-directory.mjs', 'runtime.mjs'],
    ['../src/native/viewport.mjs', 'workbench-ui.mjs'],
    ['../src/model-options.ts', 'workbench-ui.mjs']
  ]
  for (const target of P.TARGETS) {
    const policy = P.defaultPolicy(target)
    const data = P.loadDesktop(dir, policy)
    const { scripts, stamp, closure } = data
    const version = reviewedStamp(fingerprint, f => scripts[f], target)
    eq(stamp.list, policy.engineStamp.files)
    eq(P.recomputeStamp(fingerprint, data, stamp.list, target).value, version)
    for (const [file, parent] of inputs) {
      eq(closure.files.get(file).from, [parent])
      const edited = { ...data, scripts: { ...scripts, [file]: scripts[file] + '\n' } }
      const changed = reviewedStamp(fingerprint, f => edited.scripts[f], target)
      ok(changed !== version, file)
      eq(P.recomputeStamp(fingerprint, edited, stamp.list, target).value, changed)
      const list = stamp.list.filter(f => f !== file)
      eq(P.recomputeStamp(fingerprint, edited, list, target).value, P.recomputeStamp(fingerprint, data, list, target).value)
      const stale = { ...data, stamp: { ...stamp, list } }
      const failures = P.checkStampInputs(stale, policy).findings.filter(f => f.severity === 'FAIL')
      eq(failures.map(f => [f.code, f.input]), [['STAMP-INPUT-DROPPED', file], ['STAMP-INPUT-OMITTED', file]])
    }
  }
})
test('joined Discover stamp rejects the old 26-input list and a changed renderer on either target', async () => {
  const { reviewedStamp } = await import('./runtime-inputs.mjs')
  const dir = path.join(HERE, '../..')
  const fingerprint = P.recomputeFingerprint(dir).value
  const market = 'market-display.mjs'
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const data = P.loadDesktop(dir, p)
    const { scripts, stamp, closure } = data
    eq(stamp.list.length, 33)
    eq(stamp.list[29], market)
    ok(closure.files.get(market).from.includes('ui-copy.mjs'))
    const prior = stamp.list.filter(f => f !== market)
    const legacy = stamp.list.slice(0, 29).filter(f => !['../src/turn-activity.ts', '../assets/strike.ts', '../assets/strike-icons.json'].includes(f))
    eq(legacy.length, 26)
    const old = P.checkStampInputs({ ...data, stamp: { ...stamp, list: legacy } }, p)
    for (const code of ['STAMP-INPUT-DROPPED', 'STAMP-INPUT-OMITTED'])
      eq(old.findings.filter(f => f.code === code).map(f => f.input).sort(),
        ['../assets/strike-icons.json', '../assets/strike.ts', '../src/model-options.ts', '../src/native/viewport.mjs', '../src/turn-activity.ts', market, 'project-directory.mjs'])
    const stale = { ...data, stamp: { ...stamp, list: prior } }
    const failures = P.checkStampInputs(stale, p).findings.filter(f => f.severity === 'FAIL')
    eq(failures.map(f => [f.code, f.input]), [['STAMP-INPUT-DROPPED', market], ['STAMP-INPUT-OMITTED', market]])
    eq(P.chooseStampList(stale, p).list, stamp.list)
    const altered = { ...scripts, [market]: scripts[market] + '\n' }
    const value = (sources, files) => P.recomputeStamp(fingerprint, { ...data, scripts: sources }, files, target).value
    eq(value(altered, prior), value(scripts, prior))
    ok(value(altered, stamp.list) !== value(scripts, stamp.list))
    eq(value(altered, stamp.list), reviewedStamp(fingerprint, f => altered[f], target))
    eq(P.checkSourceInputs(p, data.pkg, f => altered[f]).map(f => [f.code, f.subject]), [['SCRIPT-INPUT-DRIFT', market]])
    for (const f of ['session-guide.mjs', 'screen-preflight.mjs', 'test-native.mjs', 'test-mac.mjs', 'parity/repin.mjs'])
      ok(!closure.files.has(f) && !stamp.list.includes(f), f)
  }
})
test('permission comparator pins the ordered receipts and both stamp files together', () => {
  const root = path.join(HERE, '../..')
  const fingerprint = P.recomputeFingerprint(root).value
  const projections = ['win32-x64', 'darwin-arm64'].map(target => {
    const p = P.defaultPolicy(target)
    const rows = p.mods.filter(m => m.presentation).map(m => [m.id.slice(7), m.stockSha, m.agSha])
    const data = P.loadDesktop(root, p)
    eq(data.stamp.list, p.engineStamp.files)
    const version = P.recomputeStamp(fingerprint, data, data.stamp.list, target).value
    ok(P.isHex64(version))
    return { rows, file: sha(version) }
  })
  const [win, mac] = projections
  eq(win.rows, mac.rows)
  eq(win.rows.length, 21)
  ok(win.file !== mac.file)
  const expected = [sha(JSON.stringify(win.rows)), win.file, mac.file]
  const source = fs.readFileSync(path.join(HERE, '../compare-releases.py'), 'utf8')
  const pins = text => [...text.matchAll(/^    assert (rows_hash\(rows\)|windows|apple) == "([a-f0-9]{64})", "(UI receipts|Windows stamp|macOS stamp)"$/gm)]
    .map(([, field, value, label]) => [field, label, value])
  const checked = pins(source)
  eq(checked, [['rows_hash(rows)', 'UI receipts', expected[0]], ['windows', 'Windows stamp', win.file],
    ['apple', 'macOS stamp', mac.file]])
  // Replacing any proper subset leaves at least one stale assertion. Never accept just the UI digest.
  const prior = ['8492a1fbc4dc9c84ddb09496b15acd9983f7f30f89141f7a07a5bb2537ad6041',
    'a3119dd3bb7babb3b636dd4b3802814d78de7fca76bf56a9943e3efc7af80d20',
    '5ed56737a2c84115afe5ffdb811c6c25f3912163df891241ff02aa90ed86e4e0']
  for (let mask = 1; mask < 8; mask++) {
    const partial = expected.reduce((text, pin, i) => mask & (1 << i) ? text.replace(pin, prior[i]) : text, source)
    const mismatches = pins(partial).flatMap(([, , pin], i) => pin === expected[i] ? [] : [i])
    eq(mismatches, [0, 1, 2].filter(i => mask & (1 << i)))
  }
})
test('nested builds and transitive receipt inputs are independently bound', () => {
  const p = P.defaultPolicy('win32-x64')
  const files = Object.freeze([...p.engineStamp.files])
  eq(files.length, 33)
  const inputs = Object.freeze(['build-pnpm.mjs', 'cua-offline.mjs', 'recovery.mjs', 'media-choice.mjs', 'workbench-ui.mjs',
    '../src/turn-activity.ts', '../assets/strike.ts', '../assets/strike-icons.json',
    'market-display.mjs', 'project-directory.mjs', '../src/native/viewport.mjs', '../src/model-options.ts', '../src/native/receipts.mjs', '../src/native/held-drafts.mjs', '../runtime/ag-ui/held-input.mjs'])
  const scripts = Object.fromEntries(files.map(file => [file, 'source ' + file]))
  const closure = { files: new Map([...files, ...Object.keys(p.engineStamp.notInputs)].map(f => [f, { from: ['runtime.mjs'] }])) }
  const check = list => P.checkStampInputs({ scripts, closure, stamp: { list, fn: 'engineVersion', platform: true }, outside: [] }, p)
  eq(check(files).counts, { stamped: 33, reachable: 36, knownOmissions: 0, notInputs: 3 })
  eq(check(files).findings.filter(f => f.severity !== 'INFO'), [])
  for (const input of inputs) {
    const findings = check(files.filter(f => f !== input)).findings
    ok(findings.some(f => f.code === 'STAMP-INPUT-OMITTED' && f.input === input))
    ok(findings.some(f => f.code === 'STAMP-INPUT-DROPPED' && f.input === input))
  }
  const pkg = { packageManager: 'pnpm@9.15.9', scripts: { ...p.scriptPins.packageScripts } }
  const scriptPins = { ...p.scriptPins, reviewed: { 'build-pnpm.mjs': sha(scripts['build-pnpm.mjs']) } }
  const source = (manifest, loader = f => scripts[f]) => P.checkSourceInputs({ scriptPins }, manifest, loader).map(f => f.code)
  eq(source(pkg), [])
  eq(source({ ...pkg, packageManager: 'pnpm@11.28.5' }), ['SCRIPT-PACKAGE-MANAGER'])
  eq(source({ ...pkg, scripts: { ...pkg.scripts, dev: 'pnpm build && electron .' } }), ['SCRIPT-COMMAND-DRIFT'])
  for (const key of ['build:managed', 'package:managed:win', 'package:managed:mac', 'installer:managed:win',
    'verify:managed:win', 'verify:managed:mac']) {
    ok(pkg.scripts[key].includes(' --managed'))
    const personal = pkg.scripts[key].replace(' --managed', '')
    eq(source({ ...pkg, scripts: { ...pkg.scripts, [key]: personal } }), ['SCRIPT-COMMAND-DRIFT'])
  }
  eq(source(pkg, () => undefined), ['SCRIPT-INPUT-DRIFT'])
  eq(source(pkg, () => 'different'), ['SCRIPT-INPUT-DRIFT'])
})
test('held input and image approval require their own adapter event registrations on both targets', () => {
  for (const target of P.TARGETS) {
    const { ui, events } = P.defaultPolicy(target).adapters
    ok(ui.includes('held-input.mjs'))
    eq(events['ag-ui/held-input.mjs'], ['agent/created', 'agent/inbox/claimed', 'agent/inbox/discarded', 'agent/inbox/inserted', 'agent/status', 'schedule/resolve-agent'])
    eq(events['ag-ui/instructions.mjs'], ['agent/pre-step'])
    eq(events['ag-ui/images.mjs'], ['agent/disposed', 'agent/pre-step', 'session/disposed', 'session/event', 'subagent/end', 'subagent/start', 'tools/pre-execute'])
    const calls = P.defaultPolicy(target).adapters.eventCalls['ag-ui/images.mjs']
    eq(calls, ['session/event', 'session/disposed', 'agent/disposed', 'subagent/start', 'subagent/end', 'tools/pre-execute', 'agent/pre-step'].map(name => ['ctx.on', name, 3]))
  }
})
test('joined graph accounting and stale approval checks reject changed operations with every event still present', () => {
  const defaults = P.defaultPolicy('win32-x64').adapters
  for (const [file, changes] of Object.entries({
    'ag-ui/images.mjs': [
      ['stage.steps + 2', 'stage.steps + 1'], ['graphStage: stage.id', 'graphStage: stage.command'],
      ['if (!submitted) stage.steps--', 'if (submitted) stage.steps--']
    ],
    'ag-ui/orchestra.mjs': [
      ['n: record.modelRequests', 'n: record.steps'], ['record.modelRequests++', 'record.steps++'],
      ['const scope = new AsyncLocalStorage()', 'const scope = undefined'],
      ['const dispatch = employee ? employeeDispatch(route, sign) : undefined', 'const dispatch = undefined'],
      ['if (call.used)', 'if (false)'],
      ['!call.current()', 'false'],
      ["sign('dispatch', [group, version, ordinal, stage, model])", "sign('dispatch', [group, version, ordinal])"],
      ['const admission = employee ? undefined : new AsyncLocalStorage()', 'const admission = new AsyncLocalStorage()'],
      ['admission.run(call, next)', 'next()'],
      ['admission.run(call, () => stream[Symbol.asyncIterator]())', 'stream[Symbol.asyncIterator]()'],
      ['admission.run(call, () => method.apply(iterator, args))', 'method.apply(iterator, args)'],
      ['return: forward(iterator.return)', 'return: iterator.return'],
      ['throw: forward(iterator.throw)', 'throw: iterator.throw'],
      ['inherited.owners.set(e.id, { parent: e.parentSessionId })', 'inherited.owners.set(e.id, e.parentSessionId)'],
      ['const activation = record?.owners.get(sessionId)', 'const activation = undefined'],
      ['record.owners.get(sessionId) === activation', 'true'],
      ['signal.aborted || !sameStage()', 'signal.aborted'],
      ['routes.get(assignment)?.stamp === approved.stamp &&\n                sameStage()', 'routes.get(assignment)?.stamp === approved.stamp'],
      ['!approved?.revision || !approved.stamp', '!approved?.revision'],
      ['version: approved.revision,', 'version,'],
      ['routes.get(assignment)?.stamp === approved.stamp &&', 'true &&'],
      ['if (!employee) return admitted(', 'return admitted('],
      ["if (!employee) {\n        ctx.on(\n          'llm-pi-ai/request-headers'", "if (true) {\n        ctx.on(\n          'llm-pi-ai/request-headers'"],
      ['admission.getStore() ? admitted(options, next) : next()', 'admission.getStore() ? next() : next()'],
      ['call.purpose !== request.purpose', 'false'],
      ['if (!call.graph) return headers', 'if (!call.graph) return next()'],
      ['call.signal?.aborted ||', ''],
      ['children.get(request.sessionId) !== record', 'false'],
      ['record.owners.get(request.sessionId) !== activation', 'false'],
      ['ctx.sessions.get(request.sessionId) !== current', 'false'],
      ["request.baseURL !== route + '/' + record.provider + '/v1'", 'false'],
      ['!record.models.has(request.model)', 'false'],
      ["headers.set('x-ag-graph-stage', record.id)", "headers.set('x-ag-graph-stage', record.command)"]
    ],
    'ask.mjs': [
      ['ctx.sessions.get(session.id) !== session', 'false'],
      ['const { denial, dispatch } = await protectAuto(ctx)', 'const { blocked, dispatch } = await protectAuto(ctx)'],
      ['decision.revision !== state.revision', 'false'], ['AG_PERMISSION_CHANGED', 'AG_AUTO_REVIEW_PAUSED'],
      ['error = denial(payload.agent.session, payload)', 'error = undefined'],
      ['ctx.tools.guard(call => denial(call.agent?.session, call))', 'ctx.tools.guard(call => undefined)']
    ]
  })) {
    const root = path.join(ROOT, 'accounting', path.basename(file))
    const source = fs.readFileSync(path.join(HERE, '../../runtime', file), 'utf8')
    const events = { [file]: defaults.events[file] }
    const eventSites = { [file]: defaults.eventSites[file] }
    const adapters = { uiDir: 'ag-ui', events, eventSites }
    // Keep every missing-engine finding visible in this empty engine fixture.
    const check = body => {
      put(path.join(root, file), body)
      return P.checkEvents(miniTree({}), root, { mods: [], adapters }).findings
    }
    const missing = events[file].map(name => ['EVENT-NOT-IN-ENGINE', name])
    eq(check(source).map(f => [f.code, f.subject]), missing)
    for (const [from, to] of changes) {
      const modified = source.replace(from, to)
      eq(P.extractEvents(modified).calls, P.extractEvents(source).calls)
      const [drift, ...rest] = check(modified)
      eq([drift.code, drift.file], ['EVENT-SITE-DRIFT', file], from)
      eq(rest.map(f => [f.code, f.subject]), missing)
    }
  }
})
test('joined image delegation resolves only direct loop bodies over literal events', () => {
  const head = "for (const event of ['subagent/start', 'subagent/end'])"
  const call = 'ctx.on(event, ({ id }) => permissions.delete(ctx.sessions.get(id)), { global: true })'
  for (const body of [call, '{ ' + call + ' }']) {
    const parsed = P.extractEvents(head + '\n  ' + body)
    eq(parsed.calls, [['ctx.on', 'subagent/start', 3], ['ctx.on', 'subagent/end', 3]])
    eq(parsed.unresolved, [])
  }
  for (const prefix of [
    head + ' apply(); ', head + ' {} ', head + ' if (other) ', head + ' wrap(() => ',
    head.replace('])', '].filter(active))'), head.replace("'subagent/start'", 'computed'),
    head.replace('event of', 'next of'), head.replace("'subagent/start'", '...extra')
  ]) {
    const parsed = P.extractEvents(prefix + call)
    eq(parsed.calls, [])
    eq(parsed.unresolved.length, 1)
  }
})
test('joined base services require the desktop and tool SDK and must stay absent from minimal', () => {
  const { profiles, overlay: { baseServices } } = P.defaultPolicy('win32-x64')
  const policy = { profiles, adapters: { top: [], ui: [], uiDir: 'ag-ui' }, overlay: { sources: [], hostDisabled: [], baseServices } }
  const files = {
    [NS + 'dsh-official-bundles/lib/index.js']: 'const PROFILE_TEMPLATES = { web: { bundles: ["web"] }, sdk: { bundles: ["tools"] }, "sdk-minimal": { bundles: ["minimal"] } }'
  }
  const ag = { has: f => Object.hasOwn(files, f), text: f => files[f], pkg: () => null }
  const check = (change, id) => {
    for (const name of ['web', 'tools', 'minimal']) {
      const ids = ['other', ...baseServices.filter(service => (name !== 'minimal') !== (name === change && service === id))]
      files[name + '/cordis.patch.yml'] = '- insert:\n' + ids.map(key => '  - id: ' + key + '\n    name: "dsh-' + key + '"\n').join('')
    }
    return P.checkRegistration(ag, null, policy, path.join(ROOT, 'empty')).findings.map(f => [f.code, f.subject])
  }
  eq(check(), [])
  for (const [bundle, profile] of [['web', 'desktop'], ['tools', 'sdk'], ['minimal', 'sdk-minimal']])
    for (const id of baseServices) eq(check(bundle, id), [['OVERLAY-BASE-SERVICE', profile + ':' + id]])
})
test('workbench recovery rejects the broken map callback and unguarded directory creation even after rehashing', () => {
  const tree = text => ({ has: () => true, sha: () => sha(text), text: () => text })
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const picker = p.mods.find(m => m.id === 'client:dsh-client-ui-model-selection')
    const directory = p.mods.find(m => m.id === 'host:dsh-api-session-controller')
    const check = (m, text) => {
      const original = m.gone.join('\n')
      const mod = { ...m, stockSha: sha(original), agSha: sha(text) }
      return P.verifyMods({ mods: [mod] }, tree(text), tree(original)).findings.map(f => f.code)
    }
    const fixed = 'model.id)})},group.key??group.id)}))'
    const broken = 'model.id)})},group.key??group.id))})'
    const output = picker.has.join('\n')
    ok(picker.has.includes(fixed) && picker.forbidden.includes(broken))
    eq(check(picker, output), [])
    eq(check(picker, output.replace(fixed, broken)), ['MOD-MARKER-MISSING', 'MOD-FORBIDDEN'])
    eq(check(picker, output + broken), ['MOD-FORBIDDEN'])
    const stale = { ...tree(output), sha: () => '87e3be0eb1d7af491c2f79daf8ac380c56eb89c0d2646b783954313b483e2f80' }
    eq(P.verifyMods({ mods: [picker] }, stale, null).findings.map(f => f.code), ['MOD-AG-PIN'])

    eq(directory.path, NS + 'dsh-api-session-controller/lib/index.js')
    eq(p.mods.filter(m => m.path === directory.path), [directory])
    ok(!directory.presentation && !p.runtimeInputs.stockInputs.some(m => m.path === directory.path))
    ok(p.scriptPins.files.includes('project-directory.mjs'))
    eq(directory.stockSha, 'b01d403a8519fe3f1b18fd7f4a1733b345c0465582776f594d8d13b3b0310c28')
    const rendered = directory.has.join('\n')
    eq(check(directory, rendered), [])
    for (const guard of ['registered: workspace !== void 0', 'if (request.registered) await agProjectDirectory(request.cwd, true)',
      "registered || error?.code !== 'ENOENT'", 'if (!info.isDirectory())', 'registered && (await realpath(cwd)) !== cwd',
      'await agProjectDirectory(cwd, registered);']) {
      ok(rendered.includes(guard), guard)
      ok(check(directory, rendered.replace(guard, '')).includes('MOD-MARKER-MISSING'), guard)
    }
    for (const retired of directory.gone)
      eq(check(directory, rendered + '\n' + retired), ['MOD-ORIGINAL-PRESENT'], retired)
    eq(P.verifyMods({ mods: [directory] }, { ...tree(rendered), sha: () => directory.stockSha }, null)
      .findings.map(f => f.code), ['MOD-REVERTED'])
  }
})
test('joined uiCopy classifies the four Hosts independently of the ordered clients', () => {
  const names = ['dsh-mcp-client', 'dsh-mcp-account', 'dsh-session-auto-resume', 'dsh-plugin-manager']
  const market = 'dsh-client-ui-plugin-market'
  const source = [...names, market].map(name => "'" + name + "', '" + hex(name) + "'").join('\n')
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const hosts = p.mods.filter(m => m.group === 'host').slice(0, 4)
    eq(hosts.map(m => [m.id, m.path, !!m.presentation]), names.map(n => ['host:' + n, NS + n + '/lib/index.js', false]))
    const paths = []
    const { findings } = P.checkScriptPins({ scripts: { 'ui-copy.mjs': source } }, {
      ...p, scriptPins: { files: ['ui-copy.mjs'] }
    }, { stock: { has: path => { paths.push(path); return false } } })
    const marketPath = NS + market + '/lib/client.js'
    eq(paths, [...hosts.map(m => m.path), marketPath])
    eq(findings.filter(f => f.code === 'UNMODELLED-PIN').map(f => [f.receipt, f.repin?.add.path ?? null]),
      [...names.map(name => [name, null]), [market, marketPath]])
    const manager = hosts[3]
    for (const m of [...hosts, ...p.mods.filter(m => m.presentation)]) {
      eq(p.mods.filter(row => row.path === m.path).length, 1)
      ok(!p.runtimeInputs.stockInputs.some(row => row.path === m.path))
      const missing = { has: () => false, sha: () => null }
      const fake = text => ({ has: f => f === m.path, sha: () => sha(text), text: () => text })
      const stock = fake(m.gone.join('\n'))
      const staged = fake(m.has.join('\n'))
      const errors = (ag, original) => P.verifyMods({ mods: [m] }, ag, original).findings.map(f => f.code)
      eq(errors(missing, stock), ['MOD-MISSING'])
      ok(errors(staged, missing).includes('MOD-STOCK-MISSING'))
      eq(errors({ ...stock, sha: () => m.stockSha }, null), ['MOD-REVERTED'])
      ok(errors(staged, stock).includes('MOD-AG-PIN'))
    }
    for (const guard of ['await log.write(bytes, kind)', 'const report = await agGitReport(', 'agDiagnostic(raw)',
      'await log.write(output)', 'agLogChunk(agJobs.get(owner), event)', 'owner.emit(key, agDisplay(event))',
      'agDiagnostic(messageOf(error))', 'shown.packageResult.output =', 'return agResult(settled)'])
      ok(manager.has.some(s => s.includes(guard)), guard)
    for (const event of ['install-state', 'update-state', 'install-log']) {
      ok(manager.has.includes('agEmit(this.ownerContext, "plugin-manager/' + event + '", {'))
      ok(manager.gone.includes('this.ownerContext.emit("plugin-manager/' + event + '", {'))
    }
    const before = [...manager.gone, ...manager.retained].join('\n')
    const after = [...manager.has, ...manager.retained].join('\n')
    const tree = text => ({ has: () => true, sha: () => sha(text), text: () => text })
    const check = (text, original = before) => P.verifyMods({
      mods: [{ ...manager, stockSha: sha(original), agSha: sha(text) }]
    }, tree(text), tree(original)).findings.map(f => f.code)
    eq(check(after), [])
    for (const fragment of manager.has) ok(check(after.replace(fragment, '')).includes('MOD-MARKER-MISSING'))
    for (const fragment of manager.gone) {
      ok(check(after + fragment).includes('MOD-ORIGINAL-PRESENT'))
      ok(check(after, before.replace(fragment, '')).includes('MOD-MARKER-VACUOUS'))
    }
    for (const fragment of manager.retained) {
      ok(check(after + fragment).includes('MOD-RETAINED'))
      ok(check(after, before.replace(fragment, '')).includes('MOD-RETAINED'))
    }
  }
})
test('beta plugin receipts keep DSH install and retry calls and reject retired hooks after a repin', () => {
  const required = {
    'client:dsh-client-ui-connectors': ['ConnectorsTab(props){const{t,install,', 'title,version]);const open=', 'title,version]);return'],
    'client:dsh-client-ui-plugin-manager': [
      'installFrom:({spec,registry,title,version})', 'install.confirmed!==void 0', 'onRun:props.runInstall,',
      'this.registryMemory.getSnapshot()', 'selected.url:selected.registry', 'this.startInstall({...catalogSubject,registry})',
      'inspect(spec,{registry},controller.signal)', 'this.startInstall({spec,...inspected.value})',
      'installBundle(spec,{enabled:subject.selection??false,requestId,registry,', 'this.startInstall(install.subject,pending)',
      'waitForInstall(request.requestId)', 'updateBundle(update.packageName,update.to,'
    ],
    'host:dsh-plugin-manager': [
      'registryPlan(options?.registry, await this.registries());\n\t\t\tconst registry = plan[0]',
      'askRegistries(spec.trim(), INSPECT_FIELDS, plan, parsed, signal)', 'await approveBuilds(this.profile.dir, options.approvedBuilds)',
      'result.registries.push(registry)', 'registryArguments(registry)', 'VERSION_LIST_FIELDS',
      'this.installBundle(spec, {', 'this.installBundle(previous, {', 'log: result.output,'
    ]
  }
  const tree = text => ({ has: () => true, sha: () => sha(text), text: () => text })
  const copy = fs.readFileSync(path.join(HERE, '../ui-copy.mjs'), 'utf8')
  for (const name of ['typert.host.js', 'dsh-plugin-recommendations', 'pluginWireHost']) ok(!copy.includes(name), name)
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    for (const file of ['dsh-plugin-manager/lib/typert.host.js', 'dsh-plugin-recommendations/lib/index.js'])
      ok(!p.mods.some(m => m.path === NS + file), file)
    for (const [id, guards] of Object.entries(required)) {
      const m = p.mods.find(m => m.id === id)
      for (const guard of guards) ok(m.retained.some(s => s.includes(guard)), id + ' ' + guard)
      for (const hook of ['agSourceBound', 'agApproval', 'agReplaceBundle', 'agInstallPlan', 'agConnector:true'])
        ok(m.forbidden.includes(hook), id + ' ' + hook)
      const input = [...m.gone, ...m.retained].join('\n')
      const output = [...m.has, ...m.retained].join('\n')
      const check = (text, stock = input) => P.verifyMods({
        mods: [{ ...m, stockSha: sha(stock), agSha: sha(text) }]
      }, tree(text), tree(stock)).findings.map(f => f.code)
      eq(check(output), [])
      for (const hook of m.forbidden) eq(check(output + hook), ['MOD-FORBIDDEN'])
      for (const s of m.retained) {
        eq(check(output.replace(s, '')), ['MOD-RETAINED'])
        eq(check(output + s), ['MOD-RETAINED'])
        eq(check(output, input.replace(s, '')), ['MOD-RETAINED'])
        eq(check(output, input + s), ['MOD-RETAINED'])
      }
    }
  }
})
const pairedLaunch = [
  "import { safeRows, savedProfileRows } from './startup-recovery.mjs'",
  'function launch(safe) { return [...patch(), ...(safe ? [...safeRows, ...savedProfileRows] : [])] }'
].join('\n')
const pairedRecovery = [
  'export const safeRows = [',
  "  { id: 'hmr', disabled: true }, { id: 'config-editor', disabled: true }, { id: 'settings', disabled: true },",
  "  { insert: [{ id: 'ag-paused-config', name: new URL('./paused-config.mjs', import.meta.url).href }] }",
  ']',
  "const isolate = { profileContext: 'ag-saved' }",
  'export const savedProfileRows = [',
  "  ...['plugin-manager', 'shell-env', 'upstream-skills', 'creation-recommendations'].map(id => ({ id, isolate })),",
  "  { insert: [{ id: 'ag-saved-profile', name: import.meta.url, isolate }] }",
  ']'
].join('\n')
const pairedRows = (p, host = pairedLaunch, recovery = pairedRecovery) => P.extractOverlay(host, 'launch', {
  file: 'host.mjs', spreads: p.overlay.spreads['host.launch'], calls: p.overlay.calls,
  load: rel => rel === 'startup-recovery.mjs' ? recovery : null
})
test('F4 integration: grouped spreads retain the positive safe guard, all four isolation targets and the declaring module', () => {
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    const rows = pairedRows(p)
    eq(rows.problems, [])
    eq(rows.spreads.map(s => [s.name, s.conditional, s.guard, s.rows]), [['safeRows', true, 'safe', 4], ['savedProfileRows', true, 'safe', 5]])
    eq([...rows.disabled].sort(), p.overlay.recorded['host.launch'].disabled)
    eq([...rows.isolate].sort(), p.overlay.recorded['host.launch'].isolate)
    eq([...rows.insert.keys()].sort(), ['ag-paused-config', 'ag-saved-profile'])
    for (const [name, ref] of rows.insert) eq(ref, { kind: 'file', value: p.overlay.insertModules['host.launch'][name] })
    eq(p.adapters.mounts['paused-config.mjs'], ['PausedConfigEditor from local', 'PausedSettings from local', 'PluginPackages from @deepseek-ai/dsh-app-boot'])
    for (const condition of ['!safe', 'enabled', 'true', 'safe && other']) {
      const drift = pairedRows(p, pairedLaunch.replace('safe ?', condition + ' ?'))
      ok(drift.problems.some(f => f.code === 'OVERLAY-SPREAD-GUARD'), condition)
    }
    for (const [from, to] of [
      ["'ag-saved'", "'other'"], ["'shell-env'", 'computed'], ["'shell-env'", "'plugin-manager'"],
      ['id, isolate', 'id, ...unknown'], ['import.meta.url, isolate', 'override, isolate'],
      ['import.meta.url, isolate', 'import.meta.url, isolate, disabled: true']
    ]) {
      const drift = pairedRows(p, pairedLaunch, pairedRecovery.replace(from, to))
      ok(drift.problems.some(f => f.code === 'OVERLAY-PROFILE-SCOPE'), to)
    }
  }
})
test('F4 integration: duplicate switches, computed flags, redirected web modules and duplicate inserts fail closed', () => {
  const read = row => P.extractOverlay('function patch() { return [' + row + '] }', 'patch')
  for (const flag of ['false', 'true && allow', 'true, disabled: false', 'true, ...flags']) {
    const x = read("{ id: 'web-deepseek-api', disabled: " + flag + ' }')
    ok(!x.disabled.size && x.problems.some(f => f.code === 'OVERLAY-DISABLE-VALUE'), flag)
  }
  const insert = "{ insert: [{ id: 'ag-managed-web', name: new URL('./ag-ui/managed.mjs', import.meta.url).href }] }"
  eq(read(insert).insert.get('ag-managed-web'), { kind: 'file', value: './ag-ui/managed.mjs' })
  for (const altered of [insert.replace('import.meta.url', 'base'), insert.replace('.href', '.href + suffix')])
    eq(read(altered).insert.get('ag-managed-web'), null)
  ok(read(insert + ', ' + insert).problems.some(f => f.code === 'OVERLAY-INSERT-DUPLICATE'))
})
test('F4 integration: module drift fails even when supplied adapter sources and runtime agree', () => {
  const reviewed = Object.freeze([
    'host.mjs', 'startup-recovery.mjs', 'paused-config.mjs', 'worker.mjs', 'ag-ui/managed.mjs', 'ag-ui/index.mjs',
    'ask.mjs', 'ag-ui/web-search.mjs', 'ag-ui/held-input.mjs', 'ag-ui/instructions.mjs', 'ag-ui/orchestra.mjs',
    'ag-ui/fork-save.mjs', 'ag-ui/import-session.mjs',
    'ag-ui/retry.mjs', 'ag-ui/history-worker.mjs', 'ag-ui/speech.mjs', 'ag-ui/images.mjs', 'ag-ui/workflows.mjs'
  ])
  const original = file => Buffer.from('synthetic adapter ' + file + '\n')
  for (const target of P.TARGETS) {
    const p = P.defaultPolicy(target)
    eq(Object.keys(p.overlay.reviewedModules).sort(), [...reviewed].sort())
    eq(p.overlay.sdkWebDisabled, ['web-deepseek-api', 'web-search-deepseek'])
    for (const file of reviewed) ok(P.isHex64(p.overlay.reviewedModules[file]))
    p.overlay.reviewedModules = Object.fromEntries(reviewed.map(file => [file, sha(original(file))]))
    eq(P.checkOverlayModules(p, original), [])
    for (const file of reviewed) {
      const hits = P.checkOverlayModules(p, f => f === file ? Buffer.from('changed') : original(f))
      eq(hits.map(f => [f.severity, f.code, f.subject, !!f.repin]), [['FAIL', 'OVERLAY-MODULE-DRIFT', file, false]])
    }
    eq(P.checkOverlayModules(p, () => null).length, reviewed.length)
  }
})
test('F4 integration: isolated ids must exist on desktop and a minimal SDK target cannot excuse a dead SDK web override', () => {
  const runtime = path.join(ROOT, 'paired')
  const worker = "function patch() { return [{ id: 'web-search-deepseek', disabled: true }, { id: 'web-deepseek-api', disabled: true }] }"
  const sources = { 'host.mjs': pairedLaunch, 'startup-recovery.mjs': pairedRecovery, 'paused-config.mjs': '', 'worker.mjs': worker }
  for (const [file, text] of Object.entries(sources)) put(path.join(runtime, file), text)
  const p = P.defaultPolicy('win32-x64')
  const o = p.overlay
  const policy = {
    adapters: { top: Object.keys(sources), ui: [], uiDir: 'ag-ui' }, profiles: p.profiles,
    overlay: {
      sources: o.sources.filter(s => ['host.launch', 'worker.patch'].includes(s.id)),
      calls: o.calls, spreads: { 'host.launch': o.spreads['host.launch'] },
      hostDisabled: [], sdkWebDisabled: o.sdkWebDisabled, insertModules: { 'host.launch': o.insertModules['host.launch'] },
      reviewedModules: Object.fromEntries(Object.entries(sources).map(([file, text]) => [file, sha(text)])),
      recorded: {
        'host.launch': o.recorded['host.launch'],
        'worker.patch': { disabled: o.sdkWebDisabled, config: [], insert: [], calls: [] }
      }
    }
  }
  const rows = ids => '- insert:\n' + ids.map(id => '  - id: ' + id + "\n    name: '@deepseek-ai/dsh-" + id + "'\n").join('')
  const files = {
    [NS + 'dsh-official-bundles/lib/index.js']: 'const PROFILE_TEMPLATES = { web: { bundles: ["web"] }, sdk: { bundles: ["tools"] }, "sdk-minimal": { bundles: ["minimal"] } }',
    'web/cordis.patch.yml': rows(['hmr', 'settings', 'config-editor', 'plugin-manager', 'shell-env', 'upstream-skills', 'creation-recommendations']),
    'tools/cordis.patch.yml': rows(['web-search-deepseek', 'web-deepseek-api']),
    'minimal/cordis.patch.yml': rows(['web-deepseek-api'])
  }
  const ag = { has: f => Object.hasOwn(files, f), text: f => files[f], pkg: () => null }
  const check = () => P.checkRegistration(ag, null, policy, runtime)
  const clean = check()
  eq(clean.findings, [])
  eq(clean.overlay['host.launch'].isolate, o.recorded['host.launch'].isolate)
  const baseline = { schema: P.TOOL.baseline, target: p.target, packages: {}, adapters: {}, mods: {}, lists: {}, overlay: clean.overlay }
  const changed = structuredClone(baseline)
  changed.overlay['host.launch'].isolate.pop()
  eq(P.diffBaseline(baseline, changed).map(f => [f.code, f.subject]), [['BL-OVERLAY', 'host.launch:isolate']])
  files['web/cordis.patch.yml'] = files['web/cordis.patch.yml'].replace('id: shell-env', 'id: unrelated')
  files['tools/cordis.patch.yml'] = rows(['web-search-deepseek'])
  const drift = check().findings
  ok(drift.some(f => f.code === 'OVERLAY-TARGET-MISSING' && f.subject === 'host.launch:shell-env'))
  ok(drift.some(f => f.code === 'OVERLAY-SDK-DISABLE-DEAD' && f.subject === 'web-deepseek-api'))
  put(path.join(runtime, 'worker.mjs'), worker.replace('disabled: true', 'disabled: false'))
  const gone = check().findings
  for (const code of ['OVERLAY-SDK-DISABLE-LOST', 'OVERLAY-RECORDED-GONE', 'OVERLAY-MODULE-DRIFT'])
    ok(gone.some(f => f.code === code && !f.repin && f.severity === 'FAIL'), code)
})
test('policy files: structural validation', async () => {
  const dir = path.join(ROOT, 'policies')
  fs.mkdirSync(dir)
  const write = (name, v) => {
    const f = path.join(dir, name)
    fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v))
    return f
  }
  const good = P.defaultPolicy('win32-x64')
  eq(P.loadPolicyFile(write('good.json', good)).name, good.name)
  for (const [name, v, re] of [
    ['notjson.json', '{nope', /not valid JSON/],
    ['schema.json', { ...good, schema: 'x' }, /schema/],
    ['missing.json', Object.fromEntries(Object.entries(good).filter(([k]) => k !== 'overlay')), /missing keys: overlay/],
    ['target.json', { ...good, target: 'linux-x64' }, /target must be/],
    ['array.json', { ...good, mods: {} }, /mods must be an array/],
    ['platform.json', { ...good, engineStamp: { ...good.engineStamp, platformSuffix: 'yes' } }, /platformSuffix must be true or false/],
    ['mounts.json', { ...good, adapters: { ...good.adapters, mounts: undefined } }, /adapters\.mounts must be an object/],
    ['events.json', { ...good, adapters: { ...good.adapters, events: [] } }, /adapters\.events must be an object/],
    ['styles.json', { ...good, adapters: { ...good.adapters, styles: { client: 'ag-ui/client.js', sources: 'x' } } }, /adapters\.styles must be/]
  ])
    await throwsUsage(async () => P.loadPolicyFile(write(name, v)), re, name)
  await throwsUsage(async () => P.loadPolicyFile(path.join(dir, 'absent.json')), /not found/)
})

// ───────────────────────── the command line, run as a real process ─────────────────────────
function cli(args) {
  const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', timeout: 180000, windowsHide: true, maxBuffer: 64 << 20 })
  ok(!r.error, 'could not run the tool: ' + r.error)
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' }
}
/** Arguments that audit world `w` with its own policy file; the policy file is written next to the world. */
function worldArgs(w, extra = []) {
  const pf = path.join(w.dir, 'policy.json')
  if (!fs.existsSync(pf)) fs.writeFileSync(pf, JSON.stringify(w.policy))
  return ['--ag', w.ag, '--stock', w.stock, '--desktop', w.desktop, '--policy', pf, ...extra]
}
test('cli: help works; usage mistakes exit 2, say what was wrong and print nothing on stdout', () => {
  for (const a of [['help'], ['--help']]) {
    const r = cli(a)
    eq(r.code, 0)
    ok(/exit codes/.test(r.out) && /--ag <path>/.test(r.out), 'help text')
  }
  const w = buildWorld()
  const pf = path.join(w.dir, 'policy.json')
  fs.writeFileSync(pf, JSON.stringify(w.policy))
  const bad = [
    [['--bogus'], /unknown option --bogus/],
    [[], /--ag <path> is required/],
    [['--ag'], /--ag needs a value/],
    [['frobnicate'], /unknown command "frobnicate"/],
    [['policy'], /policy needs --target/],
    [['audit', 'stray'], /unexpected argument "stray"/],
    [['--ag', path.join(ROOT, 'no-such-dir')], /dsh-parity:/],
    [['--ag', w.ag, '--policy', path.join(w.dir, 'absent.json')], /not found/],
    [['--ag', w.ag, '--baseline', 'x.json', '--write-baseline', 'x.json'], /must be different files/],
    [['--ag', w.ag, '--stock', w.stock, '--desktop', w.desktop, '--target', 'darwin-arm64'], /looks like/],
    [['--ag', w.ag, '--stock', w.stock, '--desktop', w.desktop, '--policy', pf, '--baseline', path.join(w.dir, 'absent-baseline.json')], /baseline/i],
    [['--ag', w.ag, '--hash-limit-mb', 'lots'], /non-negative number/]
  ]
  for (const [args, re] of bad) {
    const r = cli(args)
    eq(r.code, 2, 'exit code for ' + JSON.stringify(args.map(a => (a.startsWith(ROOT) ? '<tmp>' : a))))
    ok(re.test(r.err), 'stderr for ' + JSON.stringify(args.map(a => (a.startsWith(ROOT) ? '<tmp>' : a))) + ' should match ' + re + ', got: ' + r.err.slice(0, 300))
    eq(r.out, '', 'a usage error prints nothing on stdout')
  }
})
test('cli: clean world exits 0; --json - is exactly one JSON document on stdout and the text report goes to stderr', () => {
  const w = buildWorld()
  let r = cli(worldArgs(w, ['--json', '-']))
  eq(r.code, 0, r.err.slice(0, 500))
  const doc = JSON.parse(r.out) // throws when anything else is on stdout
  eq([doc.schema, doc.summary.verdict, doc.summary.exitCode, doc.summary.clean], ['dsh-parity-report/1', 'PASS', 0, true])
  ok(/VERDICT PASS\b/.test(r.err) && !/WITH WAIVERS/.test(r.err), 'the text report is on stderr')
  eq(doc.meta.policy.source, 'file:policy.json')
  r = cli(worldArgs(w))
  eq(r.code, 0)
  ok(/VERDICT PASS\b/.test(r.out) && r.err === '', 'without --json the text report is on stdout and stderr is empty')
  const jf = path.join(w.dir, 'out', 'nested', 'report.json')
  r = cli(worldArgs(w, ['--json', jf, '--quiet']))
  eq([r.code, r.out, r.err], [0, '', ''], '--quiet --json <file> prints nothing')
  eq(JSON.parse(fs.readFileSync(jf, 'utf8')).reportDigest, doc.reportDigest, 'the file and the stdout report are the same audit')
  const text = r.out + JSON.stringify(doc)
  ok(!text.includes(w.dir) && !text.includes(w.dir.replaceAll('\\', '/')), 'no absolute path in the machine-readable report')
})
test('cli: drift exits 1 and names the failing checks; waiving them exits 0 but is never a clean PASS; a missing input exits 3', () => {
  const w = buildWorld()
  fs.rmSync(agFile(w, 'left-pad'), { recursive: true })
  let r = cli(worldArgs(w, ['--json', '-', '--quiet']))
  eq(r.code, 1)
  const doc = JSON.parse(r.out)
  const failed = doc.summary.failedChecks
  ok(['PK-001', 'PK-002', 'FL-001', 'PN-001'].every(id => failed.includes(id)), 'failed checks: ' + failed.join(','))
  eq(doc.summary.claims.inventory, 'FAIL')
  r = cli(worldArgs(w, ['--waive', failed.join(','), '--json', '-', '--quiet']))
  eq(r.code, 0)
  const waived = JSON.parse(r.out)
  eq([waived.summary.verdict, waived.summary.clean, waived.summary.claims.inventory], ['PASS', false, 'PASS-WITH-WAIVERS'])
  eq(waived.summary.waivedChecks.slice().sort(), failed.slice().sort())
  r = cli(worldArgs(w, ['--waive', failed.join(',')]))
  ok(/VERDICT PASS WITH WAIVERS/.test(r.out), 'the text report says the pass has waivers')
  const noStock = ws => ['--ag', ws.ag, '--desktop', ws.desktop, '--policy', path.join(ws.dir, 'policy.json'), '--json', '-', '--quiet']
  r = cli(noStock(w))
  eq(r.code, 1, 'a failing check outranks a missing input')
  const clean = buildWorld()
  fs.writeFileSync(path.join(clean.dir, 'policy.json'), JSON.stringify(clean.policy))
  r = cli(noStock(clean))
  eq(r.code, 3, 'no --stock on a clean tree: a required check could not run')
  const incomplete = JSON.parse(r.out)
  eq(incomplete.summary.verdict, 'INCOMPLETE')
  ok(incomplete.summary.notRunChecks.some(c => c.required && c.reason), 'every NOT-RUN check says why')
  const w2 = warnWorld()
  eq(cli(worldArgs(w2, ['--quiet'])).code, 0)
  eq(cli(worldArgs(w2, ['--quiet', '--strict'])).code, 1, '--strict turns the warning into a failure')
  const strictRun = cli(worldArgs(w2, ['--strict', '--json', '-']))
  eq(strictRun.code, 1)
  eq(JSON.parse(strictRun.out).meta.limits.strict, true, 'the machine-readable report records that it ran strict')
  ok(/mode: --strict/.test(strictRun.err) && /VERDICT FAIL/.test(strictRun.err), 'and so does the text report')
})
test('cli: the policy command prints the built-in policy, and what it prints loads back unchanged', () => {
  for (const t of P.TARGETS) {
    const r = cli(['policy', '--target', t])
    eq(r.code, 0)
    const printed = JSON.parse(r.out)
    eq([printed.schema, printed.target], ['dsh-parity-policy/3', t])
    eq(printed, JSON.parse(JSON.stringify(P.defaultPolicy(t))), 'the command prints the built-in policy as is')
    const f = path.join(ROOT, 'policy-' + t + '.json')
    fs.writeFileSync(f, r.out)
    eq(JSON.parse(JSON.stringify(P.loadPolicyFile(f))), printed, 'loadPolicyFile accepts what the command printed')
  }
})
test('cli: baseline workflow - record, compare, and a change made identically to both trees is still caught', () => {
  const w = buildWorld()
  const bf = path.join(w.dir, 'baseline.json')
  let r = cli(worldArgs(w, ['--write-baseline', bf, '--json', '-', '--quiet']))
  eq(r.code, 0)
  eq(JSON.parse(r.out).meta.baselineWritten.recordedVerdict, 'PASS')
  r = cli(worldArgs(w, ['--baseline', bf, '--json', '-', '--quiet']))
  eq(r.code, 0)
  eq(JSON.parse(r.out).checks.find(c => c.id === 'BL-001').status, 'PASS')
  // the upstream package changes and AG is rebuilt from it: stock and AG agree, so only the baseline can tell
  bothTrees(w, 'left-pad/index.js', t => t + '// silently different\n')
  r = cli(worldArgs(w, ['--baseline', bf, '--json', '-', '--quiet']))
  eq(r.code, 1)
  const doc = JSON.parse(r.out)
  eq(doc.summary.failedChecks, ['BL-001'], 'every comparison between the two trees still passes; only the baseline notices')
  ok(doc.checks.find(c => c.id === 'BL-001').findings.some(f => f.code === 'BL-FILE-CHANGED' || /^BL-/.test(f.code)), 'the baseline finding carries its own BL- code')
})

test('read-only: a report or baseline cannot be written inside an audited tree, only beside it', async () => {
  const w = buildWorld()
  const places = [
    ['AG runtime', path.join(w.ag, 'report.json')],
    ['AG runtime', path.join(w.agNm, 'left-pad', 'report.json')],
    ['AG runtime', path.join(w.ag, 'not', 'yet', 'created', 'report.json')],
    ['stock install', path.join(w.stock, 'baseline.json')],
    ['desktop sources', path.join(w.desktop, 'scripts', 'report.json')]
  ]
  if (process.platform === 'win32' || process.platform === 'darwin') places.push(['AG runtime', path.join(w.ag.toUpperCase(), 'report.json')])
  for (const [what, file] of places) {
    await throwsUsage(() => audit(w, { outputs: { '--json': file } }), new RegExp('--json would write inside the audited ' + what), file)
    await throwsUsage(() => audit(w, { writeBaseline: file }), new RegExp('--write-baseline would write inside the audited ' + what), file)
    ok(!fs.existsSync(file), 'nothing was written to ' + file)
  }
  ok(!fs.existsSync(path.join(w.ag, 'not')), 'no directory was created inside the tree either')
  const bf = path.join(w.dir, 'reports', 'baseline.json')
  const r = await audit(w, { outputs: { '--json': path.join(w.dir, 'reports', 'report.json') }, writeBaseline: bf })
  eq(r.exitCode, 0)
  ok(fs.existsSync(bf), 'a path beside the trees is fine')
  // the command line refuses before it audits anything
  const target = path.join(w.ag, 'cli-report.json')
  const c = cli(worldArgs(w, ['--json', target]))
  eq([c.code, c.out], [2, ''])
  ok(/--json would write inside the audited AG runtime/.test(c.err), c.err.slice(0, 300))
  ok(!fs.existsSync(target))
  const t2 = path.join(w.stock, 'node_modules', 'baseline.json')
  eq(cli(worldArgs(w, ['--write-baseline', t2])).code, 2)
  ok(!fs.existsSync(t2))
})
test('read-only: a link that leads into an audited tree does not get around the refusal', async () => {
  const w = buildWorld()
  const link = path.join(w.dir, 'link-to-ag')
  try {
    fs.symlinkSync(w.ag, link, process.platform === 'win32' ? 'junction' : 'dir')
  } catch (e) {
    skip('cannot create a directory link here (' + e.code + ')')
  }
  await throwsUsage(() => audit(w, { outputs: { '--json': path.join(link, 'report.json') } }), /would write inside the audited AG runtime/)
  ok(!fs.existsSync(path.join(w.ag, 'report.json')), 'nothing came out the other side of the link')
})

// ───────────────────────── the functional probe ─────────────────────────
const HOST = P.hostTarget()
const NODE_NAME = HOST === 'darwin-arm64' ? 'node' : 'node.exe'
let nodeClone = null
/** Put a real node executable at `dst` (a hard link to one shared copy when the file system allows it). */
function realNodeAt(dst) {
  if (!nodeClone) {
    nodeClone = path.join(ROOT, 'node-clone', 'node-binary')
    fs.mkdirSync(path.dirname(nodeClone))
    fs.copyFileSync(process.execPath, nodeClone)
    fs.chmodSync(nodeClone, 0o755)
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.rmSync(dst, { force: true })
  try {
    fs.linkSync(nodeClone, dst)
  } catch {
    fs.copyFileSync(nodeClone, dst)
    fs.chmodSync(dst, 0o755)
  }
}
const esm = (name, body, extra = {}) => ({
  [name + '/package.json']: j({ name, version: '1.0.0', type: 'module', main: 'index.js', ...extra }),
  [name + '/index.js']: body
})
function probeRuntime(files = {}) {
  const dir = fs.mkdtempSync(path.join(ROOT, 'probe-rt-'))
  realNodeAt(path.join(dir, NODE_NAME))
  for (const [rel, text] of Object.entries(files)) {
    const f = path.join(dir, 'node_modules', ...rel.split('/'))
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, text)
  }
  return dir
}
const listing = dir => fs.readdirSync(dir, { recursive: true }).map(String).sort()
probeTest('probe: loads what loads, reports what throws or is missing, and is not held up by open timers', () => {
  const rt = probeRuntime({
    ...esm('good', 'export const a = 1\nexport const b = 2\n'),
    ...esm('throws', 'export const a = 1\nthrow new Error("boom at load time")\n'),
    ...esm('lingers', 'setInterval(() => {}, 1000)\nexport const a = 1\n')
  })
  const before = listing(rt)
  const r = P.runProbe(rt, { target: HOST }, ['good', 'throws', 'lingers', 'absent-package'], { timeoutMs: 60000 })
  const by = Object.fromEntries(r.results.map(x => [x.spec, x]))
  eq([by.good.ok, by.good.exports], [true, 2], 'a good module imports and its exports are counted')
  eq(by.throws.ok, false)
  ok(/boom at load time/.test(by.throws.message), 'the load-time error text is kept: ' + by.throws.message)
  eq(by.lingers.ok, true)
  ok(by.lingers.ms < 20000, 'a module that leaves a timer open must not hold the probe until its timeout (took ' + by.lingers.ms + ' ms)')
  eq([by['absent-package'].ok, by['absent-package'].code], [false, 'ERR_MODULE_NOT_FOUND'])
  eq(r.findings.map(f => f.code + ' ' + f.severity + ' ' + f.subject).sort(), ['PROBE-LOAD-FAILED FAIL absent-package', 'PROBE-LOAD-FAILED FAIL throws'])
  eq(listing(rt), before, 'the probe leaves the audited runtime exactly as it found it')
})
probeTest('probe: the sandbox - nothing outside the runtime is readable, the runtime is not writable, the environment is scrubbed', () => {
  const outside = path.join(ROOT, 'outside-the-runtime.txt')
  fs.writeFileSync(outside, 'private\n')
  const home = os.homedir()
  process.env.DSH_PARITY_CANARY = 'leak'
  try {
    const rt = probeRuntime({
      ...esm('peek', "import fs from 'node:fs'\nexport const s = fs.readFileSync(" + JSON.stringify(outside) + ", 'utf8')\n"),
      ...esm('scribble', "import fs from 'node:fs'\nimport path from 'node:path'\nimport { fileURLToPath } from 'node:url'\nfs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'dropped.txt'), 'x')\nexport const a = 1\n"),
      ...esm(
        'env',
        'const bad = []\n' +
          "if (process.env.DSH_PARITY_CANARY !== undefined) bad.push('parent environment variable visible')\n" +
          "if (process.env.DSH_TELEMETRY_MODE !== 'DISABLED') bad.push('telemetry not disabled')\n" +
          'for (const k of ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"]) if (process.env[k] === ' + JSON.stringify(home) + ") bad.push(k + ' is the real profile')\n" +
          "if (bad.length) throw new Error(bad.join('; '))\n" +
          'export const ok = 1\n'
      )
    })
    const r = P.runProbe(rt, { target: HOST }, ['peek', 'scribble', 'env'], { timeoutMs: 60000 })
    const by = Object.fromEntries(r.results.map(x => [x.spec, x]))
    eq([by.peek.ok, by.peek.code], [false, 'ERR_ACCESS_DENIED'], 'a read outside the runtime is denied')
    eq([by.scribble.ok, by.scribble.code], [false, 'ERR_ACCESS_DENIED'], 'a write into the runtime is denied')
    ok(by.env.ok, 'the environment the modules see is sandboxed: ' + by.env.message)
    ok(!fs.existsSync(path.join(rt, 'node_modules', 'scribble', 'dropped.txt')), 'nothing was written into the runtime')
    eq(r.findings.map(f => f.code + ' ' + f.severity + ' ' + f.subject).sort(), ['PROBE-DENIED WARN peek', 'PROBE-DENIED WARN scribble'], 'a blocked access is a warning that says the sandbox refused it, not a load failure')
  } finally {
    delete process.env.DSH_PARITY_CANARY
  }
})
probeTest('probe: it refuses to guess - another platform or a missing node is NOT-RUN with the reason', () => {
  const other = HOST === 'win32-x64' ? 'darwin-arm64' : 'win32-x64'
  const rt = probeRuntime()
  let r = P.runProbe(rt, { target: other }, ['x'])
  eq(r.status, 'NOT-RUN')
  ok(r.reason.includes(other) && r.reason.includes(HOST), 'the reason names both platforms: ' + r.reason)
  const empty = fs.mkdtempSync(path.join(ROOT, 'probe-empty-'))
  r = P.runProbe(empty, { target: HOST }, ['x'])
  eq(r.status, 'NOT-RUN')
  ok(/node executable not found/.test(r.reason), r.reason)
})
probeTest('probe through the audit: inventory can PASS while the functional proof FAILS; a runtime that cannot start is a failure, not a skip', async () => {
  if (HOST !== 'win32-x64') skip('the synthetic runtime is a win32-x64 one and --probe only runs when the runtime matches this machine (' + HOST + '); the probe itself is covered by the tests above')
  const w = buildWorld()
  // a runtime that cannot start: the stub node.exe is not an executable
  let r = await audit(w, { probe: true })
  expectStatus(r, 'FN-001', 'FAIL')
  ok(codes(r, 'FN-001').every(c => c === 'PROBE-LOAD-FAILED') && codes(r, 'FN-001').length >= 2, 'every module fails when the runtime cannot start: ' + codes(r, 'FN-001').join(','))
  eq(r.report.summary.claims.functional, 'FAIL')
  // a real executable in both trees (the audit compares them) and modules that can be imported
  realNodeAt(path.join(w.ag, 'node.exe'))
  realNodeAt(path.join(w.stockNm, 'node-win-x64', 'bin', 'node.exe'))
  for (const pkg of ['dsh-base', 'dsh-web-app', 'cordis']) bothTrees(w, NS + pkg + '/package.json', t => JSON.stringify({ ...JSON.parse(t), type: 'module' }, null, 2) + '\n')
  r = await audit(w, { probe: true })
  expectStatus(r, 'FN-001', 'PASS')
  eq([r.exitCode, r.report.summary.claims.inventory, r.report.summary.claims.functional], [0, 'PASS', 'PASS'])
  ok(r.report.inventory.probe.length >= 3 && r.report.inventory.probe.every(p => p.ok), 'the probe results are in the report')
  eq(r.report.meta.inputs.probe, 'bundles')
  ok(/NOT proof that plugins register|still NOT proof/.test(r.report.summary.proofStatement), 'even a passing probe says it is load-level only')
  // the same files in both trees, so every comparison passes; only loading the module shows it is broken
  bothTrees(w, NS + 'dsh-base/lib/index.js', () => 'throw new Error("load-time failure")\n')
  r = await audit(w, { probe: true })
  expectFinding(r, 'FN-001', 'PROBE-LOAD-FAILED', 'dsh-base')
  eq([r.exitCode, r.report.summary.claims.inventory, r.report.summary.claims.functional], [1, 'PASS', 'FAIL'])
  eq(r.report.summary.failedChecks, ['FN-001'])
  // probing everything adds the official packages with a Node entry and lists the ones without
  r = await audit(w, { probeAll: true })
  eq(r.report.meta.inputs.probe, 'all')
  ok(Array.isArray(r.report.inventory.probeNoNodeEntry), 'packages without a Node entry are listed, not silently left out')
})

// ───────────────────────── tests: reviewed renderings, overlay spreads and attribution ─────────────────────────
/** Simulate a rebuild: write engine-version the way runtime.mjs would with `list`. */
function restamp(w, list, platform = 'win32-x64') {
  fs.writeFileSync(path.join(w.ag, 'engine-version'), stampOf(w, list, platform))
}
/** Write the same adapter file into the AG runtime and the desktop sources. */
function adapterBoth(w, rel, text) {
  for (const root of [w.ag, path.join(w.desktop, 'runtime')]) {
    const f = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, text)
  }
}
const editAdapterBoth = (w, rel, fn) => adapterBoth(w, rel, fn(readFile(path.join(w.ag, ...rel.split('/')))))
test('reviewed rendering: a changed transform under the same stock pin fails with the re-pin it needs, even with every marker intact', async () => {
  const w = buildWorld()
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), AG_CLIENT + '// an extra edit the markers do not mention\n')
  const r = await audit(w)
  eq(r.exitCode, 1)
  const f = expectFinding(r, 'FL-003', 'MOD-AG-PIN', 'client:dsh-client-ui-chat')
  eq(f.repin.at, 'mods[client:dsh-client-ui-chat].agSha')
  eq(f.repin.set, sha(AG_CLIENT + '// an extra edit the markers do not mention\n'))
  eq(codes(r, 'FL-003'), ['MOD-AG-PIN'], 'the markers alone would have passed')
  ok(r.report.summary.repins.some(x => x.at === f.repin.at && x.set === f.repin.set), 'the proposal is collected in summary.repins')
  const pinned = await audit(w, { policy: { ...w.policy, mods: [{ ...w.policy.mods[0], agSha: f.repin.set }] } })
  expectStatus(pinned, 'FL-003', 'PASS')
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), 'stale build\n')
  const broken = expectFinding(await audit(w), 'FL-003', 'MOD-AG-PIN')
  eq([broken.intact, broken.repin], [false, undefined], 'a stale or broken rendering gets no re-pin proposal: rebuild instead')
})
/** The synthetic host with a reviewed spread of rows from ag-ui/managed.mjs (the F7 shape). */
function managedWorld(rows = "Object.freeze([Object.freeze({ id: 'dsh-telemetry', disabled: true })])") {
  const w = buildWorld()
  adapterBoth(w, 'ag-ui/managed.mjs', 'export const managedRows = ' + rows + '\n')
  editAdapterBoth(w, 'host.mjs', t => "import { managedRows } from './ag-ui/managed.mjs'\n" + t.replace("{ id: 'dsh-account', disabled: true },\n", "{ id: 'dsh-account', disabled: true },\n    ...managedRows,\n"))
  const o = w.policy.overlay
  w.policy = {
    ...w.policy,
    adapters: { ...w.policy.adapters, ui: [...w.policy.adapters.ui, 'managed.mjs'] },
    overlay: { ...o, spreads: { 'host.patch': { managedRows: 'ag-ui/managed.mjs' } }, hostDisabled: [...o.hostDisabled, 'dsh-telemetry'], recorded: { ...o.recorded, 'host.patch': { ...o.recorded['host.patch'], disabled: ['dsh-account', 'dsh-telemetry'] } } }
  }
  return w
}
test('overlay: rows spread in from another adapter module are followed, checked and attributed', async () => {
  const w = managedWorld()
  let r = await audit(w)
  expectStatus(r, 'RG-002', 'PASS')
  eq(r.report.inventory.registration.spreads['host.patch'], [{ name: 'managedRows', file: 'ag-ui/managed.mjs', rows: 1 }])
  // the same spread, not registered: still followed (its rows are checked), but it fails until reviewed
  r = await audit(w, { policy: { ...w.policy, overlay: { ...w.policy.overlay, spreads: {} } } })
  expectFinding(r, 'RG-002', 'OVERLAY-SPREAD-UNREGISTERED', 'managedRows')
  ok(!codes(r, 'RG-002').includes('OVERLAY-HOST-DISABLE-LOST'), 'the followed rows still count as host disables')
  // a spread row that hits nothing upstream is a dead override
  const ghost = managedWorld("[{ id: 'dsh-ghost', disabled: true }]")
  r = await audit(ghost)
  expectFinding(r, 'RG-002', 'OVERLAY-TARGET-MISSING', 'dsh-ghost')
  expectFinding(r, 'RG-002', 'OVERLAY-UNREGISTERED', 'dsh-ghost')
  expectFinding(r, 'RG-002', 'OVERLAY-HOST-DISABLE-NEW', 'dsh-ghost')
  // rows that are computed rather than written as a literal array cannot be attributed: refused, never guessed
  r = await audit(managedWorld('build()'))
  expectFinding(r, 'RG-002', 'OVERLAY-SPREAD-UNRESOLVED', 'managedRows')
})
test('overlay: dropping the spread loses the disable, and its now-orphaned rows are reported as unattributed', async () => {
  const w = managedWorld()
  editAdapterBoth(w, 'host.mjs', t => t.replace('    ...managedRows,\n', ''))
  const r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-HOST-DISABLE-LOST', 'dsh-telemetry')
  expectFinding(r, 'RG-002', 'OVERLAY-RECORDED-GONE', 'dsh-telemetry')
  expectFinding(r, 'RG-002', 'OVERLAY-UNATTRIBUTED-ROW', 'ag-ui/managed.mjs')
  eq(expectFinding(r, 'RG-002', 'OVERLAY-RECORDED-GONE', 'dsh-telemetry').repin, undefined, 'dropping a required host disable is never proposed as a re-pin')
})
test('overlay extraction units: comments and strings are not rows; rest parameters are not spreads; aliased imports resolve', () => {
  eq(P.rowLiterals("// { id: 'a', disabled: true }\nconst s = \"{ id: 'b', disabled: true }\"\nexport const r = [{ id: 'c', disabled: true }]\n").map(r => r.id), ['c'])
  const src = "import D, { managedRows as mr } from './m.mjs'\nfunction patch(x) {\n  const f = (...args) => args\n  const { a, ...rest } = x\n  return [...mr, { id: 'z', config: {} }, ...extra]\n}\n"
  const load = rel => (rel === 'm.mjs' ? "export const managedRows = [{ id: 'q', disabled: true }]\n" : null)
  const ex = P.extractOverlay(src, 'patch', { file: 'host.mjs', spreads: { mr: 'm.mjs' }, calls: {}, load })
  eq([[...ex.disabled], [...ex.config], ex.spreads], [['q'], ['z'], [{ name: 'mr', file: 'm.mjs', rows: 1 }]])
  eq(ex.problems.map(p => p.code + ' ' + p.name), ['OVERLAY-SPREAD-UNRESOLVED extra'], 'only the unknown spread is a problem')
  const escape = P.extractOverlay("import { r } from '../../outside.mjs'\nfunction patch() { return [...r] }\n", 'patch', { file: 'host.mjs', spreads: { r: '../../outside.mjs' }, calls: {}, load: () => 'export const r = []' })
  eq(escape.problems.map(p => p.code), ['OVERLAY-SPREAD-UNRESOLVED'], 'a spread from outside the runtime is never loaded')
})
test('overlay: a plugin-row literal outside every registered source fails, wherever it is written', async () => {
  let w = buildWorld()
  editAdapterBoth(w, 'ag-ui/index.mjs', t => t + "export const rows = [{ id: 'dsh-chat', disabled: true }]\n")
  let r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-UNATTRIBUTED-ROW', 'ag-ui/index.mjs:2')
  // rows appended to the overlay outside patch(), and the reverse key order and the map form are seen too
  w = buildWorld()
  editAdapterBoth(w, 'host.mjs', t => t + "export const extra = [{ disabled: true, id: 'dsh-chat' }, ...['dsh-web'].map(id => ({ id, disabled: true }))]\n")
  r = await audit(w)
  const hits = live(r, 'RG-002').filter(f => f.code === 'OVERLAY-UNATTRIBUTED-ROW').map(f => f.id).sort()
  eq(hits, ['dsh-chat', 'dsh-web'])
  eq(check(r, 'AD-001').status, 'PASS', 'packaged and source agree; only the attribution check sees the new surface')
})
test('overlay: an entry added to or dropped from a registered source fails until the reviewed overlay is re-pinned', async () => {
  const w = buildWorld()
  editAdapterBoth(w, 'host.mjs', t => t.replace("{ id: 'dsh-chat', config: { greeting: 'hi' } },", "{ id: 'dsh-web', disabled: true },"))
  const r = await audit(w)
  const added = expectFinding(r, 'RG-002', 'OVERLAY-UNREGISTERED', 'host.patch:disabled:dsh-web')
  eq(added.repin, { at: 'overlay.recorded["host.patch"].disabled', set: ['dsh-account', 'dsh-web'] })
  expectFinding(r, 'RG-002', 'OVERLAY-RECORDED-GONE', 'host.patch:config:dsh-chat')
  expectFinding(r, 'RG-002', 'OVERLAY-HOST-DISABLE-NEW', 'dsh-web')
})

// ───────────────────────── tests: the engine stamp inputs ─────────────────────────
test('stamp inputs: the list is derived from runtime.mjs, and a new stamped input is a pending re-pin while PN-004 follows the build', async () => {
  const w = buildWorld()
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'helper.mjs'), 'export const h = 1\n')
  edit(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), t => "import { h } from './helper.mjs'\n" + t)
  const list = ['runtime.mjs', 'ui-copy.mjs', 'helper.mjs']
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'runtime.mjs'), runtimeScript(list))
  restamp(w, list)
  let r = await audit(w)
  expectStatus(r, 'PN-004', 'PASS')
  ok(/runtime\.mjs's own list \(3 inputs, NOT the reviewed list/.test(check(r, 'PN-004').summary), check(r, 'PN-004').summary)
  const f = expectFinding(r, 'PN-007', 'STAMP-INPUT-UNREGISTERED', 'helper.mjs')
  eq(f.repin, { at: 'engineStamp.files', set: list })
  eq(r.exitCode, 1, 'a new stamp input is never accepted silently')
  r = await audit(w, { policy: { ...w.policy, pending: [{ id: 'stamp fix', stampInputs: ['helper.mjs'] }] } })
  const labelled = expectFinding(r, 'PN-007', 'STAMP-INPUT-UNREGISTERED', 'helper.mjs')
  eq([labelled.pending, labelled.severity, r.exitCode], ['stamp fix', 'FAIL', 1], 'a pending change is labelled, and still fails')
  eq(r.report.summary.pendingObserved, { 'stamp fix': 1 })
  r = await audit(w, { policy: { ...w.policy, engineStamp: { ...w.policy.engineStamp, files: list } } })
  expectStatus(r, 'PN-007', 'PASS')
  eq(r.exitCode, 0, 'after the re-pin the same tree passes')
})
test('stamp inputs: an import the stamp does not cover fails unless reviewed; known omissions warn; non-inputs are listed', async () => {
  const w = buildWorld()
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'helper.mjs'), 'export const h = 1\n')
  edit(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), t => "import { h } from './helper.mjs'\n" + t)
  restamp(w, ['runtime.mjs', 'ui-copy.mjs'])
  let r = await audit(w)
  expectFinding(r, 'PN-007', 'STAMP-INPUT-OMITTED', 'helper.mjs')
  expectStatus(r, 'PN-004', 'PASS')
  const es = w.policy.engineStamp
  r = await audit(w, { policy: { ...w.policy, engineStamp: { ...es, knownOmissions: { 'helper.mjs': 'fix pending' } } } })
  expectFinding(r, 'PN-007', 'STAMP-INPUT-OMITTED-KNOWN', 'helper.mjs')
  eq([check(r, 'PN-007').status, r.exitCode], ['WARN', 0])
  eq((await audit(w, { strict: true, policy: { ...w.policy, engineStamp: { ...es, knownOmissions: { 'helper.mjs': 'fix pending' } } } })).exitCode, 1, '--strict refuses a known blind spot')
  r = await audit(w, { policy: { ...w.policy, engineStamp: { ...es, notInputs: { 'helper.mjs': 'reviewed: shapes nothing staged' } } } })
  expectStatus(r, 'PN-007', 'PASS')
  ok(check(r, 'PN-007').findings.some(f => f.code === 'STAMP-NOT-INPUT' && f.severity === 'INFO'), 'a reviewed non-input stays visible')
  r = await audit(w, { policy: { ...w.policy, engineStamp: { ...es, notInputs: { 'helper.mjs': 'x', 'gone.mjs': 'no longer imported' } } } })
  expectFinding(r, 'PN-007', 'STAMP-POLICY-STALE', 'gone.mjs')
})
test('stamp inputs: a dropped, reordered, outside or unparseable stamp list is reported, and PN-004 falls back to the reviewed list', async () => {
  let w = buildWorld()
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'runtime.mjs'), runtimeScript(['runtime.mjs']))
  restamp(w, ['runtime.mjs'])
  let r = await audit(w)
  expectFinding(r, 'PN-007', 'STAMP-INPUT-DROPPED', 'ui-copy.mjs')
  const mm = expectFinding(r, 'PN-004', 'STAMP-MISMATCH')
  ok(/policy list/.test(mm.list) && /reproduce with the list runtime\.mjs builds now/.test(mm.message), mm.list + ' / ' + mm.message)
  w = buildWorld()
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'runtime.mjs'), runtimeScript(['ui-copy.mjs', 'runtime.mjs']))
  expectFinding(await audit(w), 'PN-007', 'STAMP-INPUT-ORDER')
  w = buildWorld()
  const outside = path.join(w.dir, 'outside.mjs')
  fs.writeFileSync(outside, 'export const canary = "outside the desktop directory"\n')
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'runtime.mjs'), runtimeScript(['runtime.mjs', 'ui-copy.mjs', '../../outside.mjs'], "import { canary } from '../../outside.mjs'\n"))
  r = await audit(w)
  expectFinding(r, 'PN-007', 'STAMP-INPUT-OUTSIDE', '../../outside.mjs')
  expectFinding(r, 'PN-007', 'STAMP-CLOSURE-OUTSIDE', '../../outside.mjs')
  ok(/policy list/.test(check(r, 'PN-004').summary), 'an input that cannot be read is not used: ' + check(r, 'PN-004').summary)
  const d = P.loadDesktop(w.desktop, w.policy)
  ok(!Object.values(d.scripts).some(t => t.includes('outside the desktop directory')), 'nothing outside the desktop directory was read')
  w = buildWorld()
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'runtime.mjs'), runtimeScript(['runtime.mjs', 'ui-copy.mjs']).replace("[\n        'runtime.mjs',\n        'ui-copy.mjs'\n      ]", 'FILES').replace('export function', "const FILES = ['runtime.mjs', 'ui-copy.mjs']\nexport function"))
  restamp(w, ['runtime.mjs', 'ui-copy.mjs'])
  r = await audit(w)
  expectFinding(r, 'PN-007', 'STAMP-LIST-UNPARSEABLE')
  expectStatus(r, 'PN-004', 'PASS')
  ok(/policy list/.test(check(r, 'PN-004').summary), check(r, 'PN-004').summary)
})
test('stamp inputs: type-only, commented and quoted imports are not followed; pins in a newly imported build module are scanned', async () => {
  let w = buildWorld()
  for (const n of ['types.ts', 'commented.mjs', 'in-string.mjs']) fs.writeFileSync(path.join(w.desktop, 'scripts', n), 'export const x = 1\n')
  edit(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), t => "import type { T } from './types.ts'\n// import { z } from './commented.mjs'\nconst s = \"import x from './in-string.mjs'\"\n" + t)
  restamp(w, ['runtime.mjs', 'ui-copy.mjs'])
  let r = await audit(w)
  expectStatus(r, 'PN-007', 'PASS')
  eq(check(r, 'PN-007').counts.reachable, 2)
  w = buildWorld()
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'helper.mjs'), "export const receipts = [['dsh-client-ui-other', '" + hex('other') + "', s => s]]\n")
  edit(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), t => "import { receipts as more } from './helper.mjs'\n" + t)
  r = await audit(w)
  const pin = expectFinding(r, 'PN-005', 'UNMODELLED-PIN')
  eq([pin.files, pin.receipt], [['helper.mjs'], 'dsh-client-ui-other'], 'the pin is found in a module the policy did not list')
})
test('pending: findings caused by an intended change listed under pending keep failing and are labelled', async () => {
  const w = buildWorld()
  edit(path.join(w.desktop, 'scripts', 'ui-copy.mjs'), t => t.replace(']\nexport', "  ,[\n    'dsh-client-ui-new',\n    '" + hex('new') + "',\n    source => source\n  ]\n]\nexport"))
  adapterBoth(w, 'ag-ui/web.mjs', 'export const web = 1\n')
  const policy = { ...w.policy, pending: [{ id: 'F-test', ref: 'commit 0000000', receipts: ['dsh-client-ui-new'], adapters: ['ag-ui/web.mjs'] }] }
  const r = await audit(w, { policy })
  eq(r.exitCode, 1)
  const pin = expectFinding(r, 'PN-005', 'UNMODELLED-PIN')
  const top = expectFinding(r, 'RT-001', 'TOP-UNKNOWN', 'ag-ui/web.mjs')
  for (const f of [pin, top]) eq([f.pending, f.severity, /\[pending re-pin: F-test\]/.test(f.message)], ['F-test', 'FAIL', true])
  ok(r.report.summary.pendingObserved['F-test'] >= 2, 'observed pending findings are counted')
  ok(/pending re-pin observed: F-test/.test(P.renderText(r.report)), 'and the text report says so')
  // a pending change to a receipt's rendering labels only an intact receipt whose output differs, never a broken one
  const modPolicy = { ...w.policy, pending: [{ id: 'F-render', mods: ['client:dsh-client-ui-chat'] }] }
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), AG_CLIENT + '// grown by the pending change\n')
  eq(expectFinding(await audit(w, { policy: modPolicy }), 'FL-003', 'MOD-AG-PIN').pending, 'F-render')
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), 'stale build without the marker\n')
  eq(expectFinding(await audit(w, { policy: modPolicy }), 'FL-003', 'MOD-AG-PIN').pending, undefined, 'a stale or damaged receipt is not blamed on the pending change')
})
test('report: inventory, static and functional results are kept apart; the strict, addon and output-collision mistakes are refused', async () => {
  const w = buildWorld()
  const r = await audit(w)
  const L = r.report.summary.levels
  eq(Object.keys(L), ['inventory', 'static', 'functional'])
  const all = [...L.inventory.checks, ...L.static.checks, ...L.functional.checks].sort()
  eq(all, r.report.checks.map(c => c.id).sort(), 'every check belongs to exactly one level')
  eq([L.inventory.claim, L.static.claim, L.functional.claim], ['PASS', 'PASS', 'NOT-RUN'])
  eq(L.functional.notRun.sort(), ['FN-001', 'RG-003'])
  for (const [args, re] of [
    [['--ag', w.ag, '--strict', '--waive', 'X-1'], /--strict does not accept --waive/],
    [['--ag', w.ag, '--probe-addons'], /--probe-addons needs --probe/],
    [['--ag', w.ag, '--json', path.join(w.dir, 'same.json'), '--write-baseline', path.join(w.dir, 'same.json')], /must be different files/]
  ]) {
    const c = cli(args)
    eq(c.code, 2, JSON.stringify(args.slice(2)))
    ok(re.test(c.err), c.err.slice(0, 200))
  }
})
probeTest('probe: native addons are blocked by default (they bypass the sandbox) and load only with --probe-addons', () => {
  const rt = probeRuntime({ ...esm('addon', "import path from 'node:path'\nimport { fileURLToPath } from 'node:url'\nprocess.dlopen({ exports: {} }, path.join(path.dirname(fileURLToPath(import.meta.url)), 'missing.node'))\nexport const a = 1\n") })
  let r = P.runProbe(rt, { target: HOST }, ['addon'], { timeoutMs: 60000 })
  eq(r.findings.map(f => f.code + ' ' + f.severity), ['PROBE-ADDON-BLOCKED WARN'])
  r = P.runProbe(rt, { target: HOST }, ['addon'], { timeoutMs: 60000, allowAddons: true })
  eq(r.findings.map(f => f.code + ' ' + f.severity), ['PROBE-LOAD-FAILED FAIL'], 'with addons allowed the (missing) addon is actually opened')
})

// ───────────────────────── tests: the engineVersion() stamp form ─────────────────────────
test('stamp form: engineVersion() is derived with its platform suffix and recomputed for the audited target; the inline form is still read', async () => {
  const w = buildWorld()
  const st = P.deriveStampList(readFile(path.join(w.desktop, 'scripts', 'runtime.mjs')))
  eq([st.form, st.fn, st.platform, st.list], ['function', 'engineVersion', true, ['runtime.mjs', 'ui-copy.mjs']])
  let r = await audit(w)
  expectStatus(r, 'PN-004', 'PASS')
  ok(/and the target platform win32-x64$/.test(check(r, 'PN-004').summary), check(r, 'PN-004').summary)
  // staged on another platform than the one it is audited as: never a pass, and the finding names the platform
  restamp(w, ['runtime.mjs', 'ui-copy.mjs'], 'darwin-arm64')
  r = await audit(w)
  const f = expectFinding(r, 'PN-004', 'STAMP-MISMATCH')
  eq([f.platform, f.stagedFor], ['win32-x64', 'darwin-arm64'])
  // the earlier inline form: PN-004 follows it, PN-007 reports that it is not the reviewed form
  const legacy = buildWorld()
  fs.writeFileSync(path.join(legacy.desktop, 'scripts', 'runtime.mjs'), legacyRuntimeScript(['runtime.mjs', 'ui-copy.mjs']))
  restamp(legacy, ['runtime.mjs', 'ui-copy.mjs'], null)
  eq(P.deriveStampList(readFile(path.join(legacy.desktop, 'scripts', 'runtime.mjs'))).form, 'inline')
  r = await audit(legacy)
  expectStatus(r, 'PN-004', 'PASS')
  eq(expectFinding(r, 'PN-007', 'STAMP-FORM-CHANGED').repin, { at: 'engineStamp', set: { fn: null, platformSuffix: false } })
  r = await audit(legacy, { policy: { ...legacy.policy, engineStamp: { ...legacy.policy.engineStamp, fn: null, platformSuffix: false } } })
  expectStatus(r, 'PN-007', 'PASS')
  // a platform suffix the policy did not review: PN-004 follows the build, PN-007 fails
  const noSuffix = buildWorld()
  fs.writeFileSync(path.join(noSuffix.desktop, 'scripts', 'runtime.mjs'), runtimeScript(['runtime.mjs', 'ui-copy.mjs'], '', { platform: false }))
  restamp(noSuffix, ['runtime.mjs', 'ui-copy.mjs'], null)
  r = await audit(noSuffix)
  expectStatus(r, 'PN-004', 'PASS')
  eq(expectFinding(r, 'PN-007', 'STAMP-FORM-CHANGED').repin.set, { fn: 'engineVersion', platformSuffix: false })
})
test('stamp form: another base or platform default, other call arguments or a second call are refused, and PN-004 falls back to the reviewed list and form', async () => {
  const list = ['runtime.mjs', 'ui-copy.mjs']
  const variants = [
    ['platform default', runtimeScript(list, '', { platformDefault: 'process.platform' }), /third parameter/],
    ['explicit platform', runtimeScript(list, '', { call: "readFileSync(join(source, '.fingerprint'), 'utf8'), import.meta.url, 'darwin-arm64'" }), /only argument/],
    ['other fingerprint', runtimeScript(list, '', { call: "'fixed'" }), /only argument/],
    ['second call', runtimeScript(list, "export const again = () => engineVersion(readFileSync(join('x', '.fingerprint'), 'utf8'))\n"), /exactly one call/],
    ['base default', runtimeScript(list).replace('base = import.meta.url', "base = new URL('../', import.meta.url)"), /second parameter/]
  ]
  for (const [name, text, re] of variants) {
    const st = P.deriveStampList(text)
    ok(typeof st.error === 'string' && re.test(st.error), name + ': ' + JSON.stringify(st))
  }
  const w = buildWorld()
  fs.writeFileSync(path.join(w.desktop, 'scripts', 'runtime.mjs'), variants[1][1])
  restamp(w, list)
  const r = await audit(w)
  expectFinding(r, 'PN-007', 'STAMP-LIST-UNPARSEABLE')
  expectStatus(r, 'PN-004', 'PASS')
  ok(/policy list/.test(check(r, 'PN-004').summary) && /target platform win32-x64/.test(check(r, 'PN-004').summary), check(r, 'PN-004').summary)
})
test('stamp policy: a file both stamped and listed as an omission or a non-input is a contradiction', async () => {
  const w = buildWorld()
  const es = w.policy.engineStamp
  const r = await audit(w, { policy: { ...w.policy, engineStamp: { ...es, notInputs: { 'ui-copy.mjs': 'stale' }, knownOmissions: { 'runtime.mjs': 'stale' } } } })
  expectFinding(r, 'PN-007', 'STAMP-POLICY-CONTRADICTION', 'ui-copy.mjs')
  expectFinding(r, 'PN-007', 'STAMP-POLICY-CONTRADICTION', 'runtime.mjs')
})

// ───────────────────────── tests: conditional and optional overlay rows ─────────────────────────
/** The host also writes the overlay in launch(): patch() plus rows that only a safe start adds (the F4 shape). */
function launchWorld() {
  const w = buildWorld()
  adapterBoth(w, 'recovery.mjs', "export const safeRows = [{ id: 'dsh-web', disabled: true }]\n")
  editAdapterBoth(w, 'host.mjs', t => "import { safeRows } from './recovery.mjs'\n" + t + 'export function launch(safe) {\n  const rows = [...patch([]), ...(safe ? safeRows : [])]\n  return { rows, ...(safe ? { safe } : {}) }\n}\n')
  const o = w.policy.overlay
  w.policy = {
    ...w.policy,
    adapters: { ...w.policy.adapters, top: [...w.policy.adapters.top, 'recovery.mjs'].sort() },
    overlay: {
      ...o,
      sources: [...o.sources, { id: 'host.launch', file: 'host.mjs', fn: 'launch', profiles: ['desktop'] }],
      spreads: { 'host.launch': { safeRows: { file: 'recovery.mjs', conditional: true } } },
      calls: { ...o.calls, patch: 'host.patch' },
      recorded: { ...o.recorded, 'host.launch': { disabled: ['dsh-web'], config: [], insert: [], calls: ['patch'] } }
    }
  }
  return w
}
test('overlay: a conditional spread is followed with its condition; a change of condition or a computed spread fails', async () => {
  const w = launchWorld()
  let r = await audit(w)
  expectStatus(r, 'RG-002', 'PASS')
  eq(r.report.inventory.registration.spreads['host.launch'], [{ name: 'safeRows', file: 'recovery.mjs', rows: 1, conditional: true }])
  eq(r.report.inventory.registration.overlay['host.launch'], { disabled: ['dsh-web'], config: [], insert: [], calls: ['patch'] })
  editAdapterBoth(w, 'host.mjs', t => t.replace('...(safe ? safeRows : [])', '...safeRows'))
  r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-SPREAD-CONDITION', 'safeRows')
  editAdapterBoth(w, 'host.mjs', t => t.replace('...safeRows', '...(safe ? build() : [])'))
  r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-SPREAD-UNRESOLVED', 'host.launch')
  expectFinding(r, 'RG-002', 'OVERLAY-UNATTRIBUTED-ROW', 'recovery.mjs')
  eq(P.ternaryBranches('a ? b : c'), [' b ', ' c'])
  eq(P.ternaryBranches('x?.y ?? z'), ['x?.y ?? z'])
  eq(P.ternaryBranches('a ? (b ? c : d) : e').map(s => s.trim()), ['(b ? c : d)', 'e'])
  eq(P.ternaryBranches('a ? b ? c : d : e').map(s => s.trim()), ['b ? c : d', 'e'])
})
/** An optional bundle (OPTIONAL_BUNDLES, outside the web template) that inserts dsh-extra, configured by the host. */
function optionalWorld() {
  const w = buildWorld()
  for (const tree of [agFile, stockFile]) {
    edit(tree(w, NS + 'dsh-official-bundles/lib/index.js'), t => t.replace('const OPTIONAL_BUNDLES = ["@deepseek-ai/dsh-web-app"];', 'const OPTIONAL_BUNDLES = ["@deepseek-ai/dsh-web-app", "@deepseek-ai/dsh-extra"];'))
    fs.mkdirSync(tree(w, NS + 'dsh-extra/lib'), { recursive: true })
    fs.writeFileSync(tree(w, NS + 'dsh-extra/package.json'), j(official('dsh-extra', ENGINE, { moreFiles: ['cordis.patch.yml'], dsh: { bundle: { patch: './cordis.patch.yml' } } })))
    fs.writeFileSync(tree(w, NS + 'dsh-extra/lib/index.js'), 'export const extra = 1\n')
    fs.writeFileSync(tree(w, NS + 'dsh-extra/cordis.patch.yml'), "# off unless enabled\n- insert:\n  - id: dsh-extra\n    name: '@deepseek-ai/dsh-extra'\n")
  }
  editAdapterBoth(w, 'host.mjs', t => t.replace("{ id: 'dsh-chat', config: { greeting: 'hi' } },", "{ id: 'dsh-chat', config: { greeting: 'hi' } },\n    { id: 'dsh-extra', config: { policy: 'ask' } },"))
  const o = w.policy.overlay
  w.policy = { ...w.policy, overlay: { ...o, recorded: { ...o.recorded, 'host.patch': { ...o.recorded['host.patch'], config: ['dsh-chat', 'dsh-extra'] } } } }
  return w
}
const withOptional = (w, rec) => ({ ...w.policy, overlay: { ...w.policy.overlay, optionalTargets: { 'host.patch': rec } } })
test('overrides: a row that only an optional bundle inserts passes only as a verified optional target', async () => {
  const w = optionalWorld()
  let r = await audit(w)
  expectFinding(r, 'RG-002', 'OVERLAY-TARGET-MISSING', 'dsh-extra')
  const good = { 'dsh-extra': { bundle: NS + 'dsh-extra', list: 'OPTIONAL_BUNDLES', reason: 'asks first' } }
  r = await audit(w, { policy: withOptional(w, good) })
  expectStatus(r, 'RG-002', 'PASS')
  ok(check(r, 'RG-002').findings.some(f => f.code === 'OVERLAY-TARGET-OPTIONAL' && f.severity === 'INFO'), 'the optional target stays visible as INFO')
  for (const [rec, re] of [
    [{ 'dsh-extra': { ...good['dsh-extra'], list: 'RETIRED_BUNDLES' } }, /RETIRED_BUNDLES does not list/],
    [{ 'dsh-extra': { ...good['dsh-extra'], list: 'NO_SUCH_LIST' } }, /defines no NO_SUCH_LIST/],
    [{ 'dsh-extra': { ...good['dsh-extra'], bundle: NS + 'dsh-web-app' } }, /part of the profile template/]
  ]) ok(re.test(expectFinding(await audit(w, { policy: withOptional(w, rec) }), 'RG-002', 'OVERLAY-OPTIONAL-UNVERIFIED', 'dsh-extra').message), JSON.stringify(rec))
  bothTrees(w, NS + 'dsh-extra/cordis.patch.yml', t => t.replace('id: dsh-extra', 'id: dsh-extra-renamed'))
  ok(/does not insert a row "dsh-extra"/.test(expectFinding(await audit(w, { policy: withOptional(w, good) }), 'RG-002', 'OVERLAY-OPTIONAL-UNVERIFIED').message), 'renamed upstream')
  // the row becomes part of the template: the override now applies by default and the optional record is stale
  const t2 = optionalWorld()
  bothTrees(t2, NS + 'dsh-base/cordis.patch.yml', t => t + "  - id: dsh-extra\n    name: '@deepseek-ai/dsh-extra'\n")
  r = await audit(t2, { policy: withOptional(t2, good) })
  expectFinding(r, 'RG-002', 'OVERLAY-OPTIONAL-STALE', 'dsh-extra')
})
test('overrides: a known-absent or optional record for an override the source no longer writes, or for no source, is stale policy', async () => {
  const w = buildWorld()
  let r = await audit(w, { policy: { ...w.policy, overlay: { ...w.policy.overlay, knownAbsent: { 'host.patch': { 'tool-gone': { reason: 'removed upstream' } }, 'no.source': {} } } } })
  expectFinding(r, 'RG-002', 'OVERLAY-KNOWN-ABSENT-STALE', 'tool-gone')
  expectFinding(r, 'RG-002', 'OVERLAY-POLICY-STALE', 'no.source')
  r = await audit(w, { policy: withOptional(w, { 'dsh-gone': { bundle: NS + 'dsh-web-app', list: 'OPTIONAL_BUNDLES', reason: 'x' } }) })
  expectFinding(r, 'RG-002', 'OVERLAY-OPTIONAL-STALE', 'dsh-gone')
})

// ───────────────────────── tests: plugin mounts and engine events ─────────────────────────
test('mounts: plugins an adapter mounts are the reviewed ones, in order; a new, dropped, reordered or re-sourced mount fails', async () => {
  const w = buildWorld()
  adapterBoth(w, 'ag-ui/web.mjs', 'export const name = "web"\n')
  adapterBoth(w, 'ag-ui/guard.mjs', 'export const guard = { name: "guard" }\n')
  editAdapterBoth(w, 'ag-ui/index.mjs', t => "import { guard } from './guard.mjs'\nimport * as web from './web.mjs'\nexport function apply(ctx) {\n  ctx.plugin(guard)\n  ctx.plugin(web)\n}\n" + t)
  const reviewed = ['guard from ./guard.mjs', 'web = * from ./web.mjs']
  w.policy = { ...w.policy, adapters: { ...w.policy.adapters, ui: [...w.policy.adapters.ui, 'guard.mjs', 'web.mjs'].sort(), mounts: { 'ag-ui/index.mjs': reviewed } } }
  let r = await audit(w)
  expectStatus(r, 'RG-005', 'PASS')
  eq(r.report.inventory.mounts, { 'ag-ui/index.mjs': reviewed })
  editAdapterBoth(w, 'ag-ui/index.mjs', t => t.replace('  ctx.plugin(guard)\n  ctx.plugin(web)\n', '  ctx.plugin(web)\n  ctx.plugin(guard)\n'))
  r = await audit(w)
  eq(expectFinding(r, 'RG-005', 'MOUNT-ORDER').repin.set, ['web = * from ./web.mjs', 'guard from ./guard.mjs'], 'a guard mounted after what it guards is a different composition')
  editAdapterBoth(w, 'ag-ui/index.mjs', t => t.replace('  ctx.plugin(guard)\n', ''))
  r = await audit(w)
  expectFinding(r, 'RG-005', 'MOUNT-RECORDED-GONE', 'guard')
  editAdapterBoth(w, 'host.mjs', t => "import { guard } from './ag-ui/other.mjs'\n" + t + 'export function start(ctx) {\n  ctx.plugin(guard)\n  ctx.plugin({ name: "inline" })\n}\n')
  r = await audit(w)
  expectFinding(r, 'RG-005', 'MOUNT-UNREGISTERED', 'host.mjs: guard from ./ag-ui/other.mjs')
  expectFinding(r, 'RG-005', 'MOUNT-UNREGISTERED', 'host.mjs: <computed>')
  eq(P.extractMounts("import def, { a as b } from 'm'\nx.plugin(b); y.plugin(def()); ctx.plugin(local)\n// ctx.plugin(commented)\nconst s = 'ctx.plugin(quoted)'\n"), ['b = a from m', 'def() = default from m', 'local from local'])
})
test('paused search mount cannot become unconditional or invert the guard', async () => {
  const w = buildWorld()
  w.policy.adapters.mounts = { 'ag-ui/index.mjs': ['if (!paused) web from local'] }
  const source = guard => adapterBoth(w, 'ag-ui/index.mjs', 'export function apply(ctx, paused) { ' + guard + ' ctx.plugin(web) }\n')
  source('if (!paused)')
  expectStatus(await audit(w), 'RG-005', 'PASS')
  for (const guard of ['', 'if (paused)', '/* if (!paused) */']) {
    source(guard)
    expectFinding(await audit(w), 'RG-005', 'MOUNT-RECORDED-GONE', 'if (!paused)')
  }
})
test('overlay: a false or computed disable and an insert redirected to another shipped module fail', async () => {
  for (const replacement of ["id: 'dsh-account', disabled: false", "disabled: condition, id: 'dsh-account'", "id: 'dsh-account', disabled: true && false"]) {
    const w = buildWorld()
    editAdapterBoth(w, 'host.mjs', t => t.replace("id: 'dsh-account', disabled: true", replacement))
    const r = await audit(w)
    expectFinding(r, 'RG-002', 'OVERLAY-DISABLE-VALUE', 'dsh-account')
    expectFinding(r, 'RG-002', 'OVERLAY-HOST-DISABLE-LOST', 'dsh-account')
  }
  const w = buildWorld()
  w.policy.overlay.insertModules = { 'host.patch': { 'ag-ui': './ag-ui/index.mjs' } }
  expectStatus(await audit(w), 'RG-002', 'PASS')
  editAdapterBoth(w, 'host.mjs', t => t.replace('./ag-ui/index.mjs', './presets.mjs'))
  expectFinding(await audit(w), 'RG-002', 'OVERLAY-INSERT-MODULE', 'host.patch:ag-ui')
})
test('events: Auto review and linked search retain their own hooks, counts and registration targets on both platforms', () => {
  for (const target of P.TARGETS) {
    const { adapters: a, overlay } = P.defaultPolicy(target)
    eq(a.events['ask.mjs'], ['agent/pre-step', 'approval/request', 'internal/status', 'permission-presets/catalog-changed', 'session/disposed', 'session/event', 'subagent/end', 'subagent/start', 'tools/execute', 'tools/pre-execute'])
    eq(a.events['ag-ui/web-search.mjs'], ['settings/document-updated', 'tools/change', 'tools/execute', 'tools/pre-execute', 'web/providers-changed'])
    const ask = a.eventCalls['ask.mjs']
    eq(ask[1], ['ctx.on', 'session/event', 3])
    ok(a.eventSites['ask.mjs'].some(site => site.includes('cancelDispatch(session)')))
    eq(ask.filter(([, name]) => name === 'tools/pre-execute').map(([call, , count]) => [call, count]), [['ctx.on', 3], ['ctx.on', 3], ['ctx.on', 2]])
    eq(ask.filter(([, name]) => name === 'approval/request').map(([call]) => call), ['ctx.on', 'ctx.waterfall'])
    eq(a.eventCalls['ag-ui/web-search.mjs'][0], ['ctx.emit', 'web/providers-changed', 1])
    eq(overlay.insertModules['presets.permissions'], { 'auto-review': NS + 'dsh-experimental-auto-review', 'ag-operation-review': './ask.mjs' })
    ok(a.eventSites['ask.mjs'].some(site => site.startsWith('ctx.tools.guard(')))
    ok(a.eventSites['ag-ui/web-search.mjs'].some(site => site.startsWith('if (refresh)')))
  }
})
test('events: orchestra IPC teardown requires the owning Cordis effect on both platforms', () => {
  const file = 'ag-ui/orchestra.mjs'
  const engine = NS + 'cordis/lib/index.js'
  const root = path.join(ROOT, 'orchestra')
  // Keep the IPC fixture independent of the actual effect, waits and accounting.
  // Only copy the new, independently checked admission code into its synthetic adapter.
  const actual = fs.readFileSync(path.join(HERE, '../../runtime', file), 'utf8')
  const fragment = (begin, end) => {
    const at = actual.indexOf(begin)
    const until = actual.indexOf(end, at + begin.length)
    ok(at >= 0 && until > at, begin)
    return actual.slice(at, until)
  }
  const admission = [
    "import { AsyncLocalStorage } from 'node:async_hooks'",
    fragment('export function employeeDispatch(', 'export function orchestra('),
    'const dispatch = employee ? employeeDispatch(route, sign) : undefined',
    'const admission = employee ? undefined : new AsyncLocalStorage()',
    fragment('function admitted(', 'const changed = turn'),
    'inherited.owners.set(e.id, { parent: e.parentSessionId })',
    'admission.getStore() ? admitted(options, next) : next()',
    fragment("if (!employee) {\n        ctx.on(\n          'llm-pi-ai/request-headers'", "ctx.on(\n        'system-prompt/assemble'")
  ].join('\n')
  const exchanges = [
    fragment('const userInput = message =>', 'const unavailable = () =>'),
    fragment('const previous = turns.get(session)', 'if (record) {'),
    `const forks = forkSaves(ctx)
    ctx.on("session/event", (session, event) => {
      forks.observe(session, event)
      const loop = loops.get(session)
      const turn = event.data?.turn
      if (event.type === "turn/start" && Number.isSafeInteger(turn) && (!loop || turn > loop.turn))
        loops.set(session, { turn, step: 0 })
      else if (loop && !loop.ended && turn === loop.turn) {
        if (event.type === "step/start" && event.data.step === loop.step + 1) loop.step++
        if (event.type === "turn/end") loop.ended = true
      }
      const record = children.get(session.id)
    })
    if (type === "ag:fork-saved") { const controller = new AbortController() stages.set(id, { controller })
      try { return await forks.confirm(message, controller.signal) } finally { stages.delete(id) } }
    pending.set(message.id, { finish, abort })
    signal.addEventListener("abort", abort, { once: true })
    if (message.type === "ag:execute" || message.type === "ag:generate")
      send({ type: "ag:interrupt", id: message.id, session: message.session })
    finish()
    const signal = request.signal ? AbortSignal.any([stage.signal, request.signal]) : stage.signal
    signal.addEventListener("abort", release, { once: true })
    try { return await next() } finally {
      signal.removeEventListener("abort", release)
      if (!signal.aborted) release()
    }`
  ].join('\n')
  const progress = [
    fragment('const { sessionId } = options', 'if (!record && !options.purpose'),
    fragment('if (dispatch) {', 'return /^ag-'),
    `const record = { steps: 0, modelRequests: 0, controller, signal }
    record.steps++
    record.modelRequests++
    progress(record)
    if (!employee) return admitted(options, next, { record, root, current, activation })
    send({ type: "ag:progress", id: record.id, n: record.modelRequests, delegates: record.delegates })`
  ].join('\n')
  const binding = `ctx.effect(() => {
    process.on('message', receive)
    return () => {
      if (connected) connections.set(ctx, { english, routes, links, turns, loops, queued })
      connected = false
      process.off('message', receive)
      for (const wait of pending.values()) wait.abort()
      for (const active of stages.values()) active.controller.abort()
      tools.dispose()
    }
  })`
  const cordis = `const event = "session/event"
    this.context.emit("internal/status", this, oldState)
    this.mixin("fiber", ["runtime", "effect"])
    const effect = runner.execute.call(this); if (typeof effect === "function") return runner.collect(effect)
    removeWrapper = this._disposables.push(wrapper); try { task = this._execute(runner) } catch {}
    await Promise.all(this._disposables.clear().map(async (dispose) => {
      try { await composeError(async (info) => {
        await Promise.resolve(); info.error = /* @__PURE__ */ new Error(); await runDisposable(dispose);
      }, this._runner.getOuterStack) } catch {}
    }))`
  for (const target of P.TARGETS) {
    const a = P.defaultPolicy(target).adapters
    ok(!a.events[file].includes('dispose'))
    const inputEvents = ['agent/inbox/claimed', 'agent/inbox/discarded', 'agent/inbox/inserted', 'agent/request']
    const adapters = { uiDir: 'ag-ui', events: { [file]: [...inputEvents, 'llm-pi-ai/request-headers', 'session/event'] },
      eventSites: { [file]: a.eventSites[file], [engine]: a.eventSites[engine] } }
    const check = (source, vendor = cordis, accounting = progress, waits = exchanges) => {
      put(path.join(root, file), [admission, accounting, waits, source].join('\n'))
      const ag = miniTree({
        [engine]: vendor,
        [NS + 'dsh-mcp-client/lib/index.js']: "/** Listen for 'dispose'. */",
        [NS + 'fixture/lib/headers.js']: 'const event = "llm-pi-ai/request-headers"',
        [NS + 'fixture/lib/loop.js']: JSON.stringify(inputEvents)
      })
      return P.checkEvents(ag, root, { adapters, mods: [] }).findings
    }
    eq(check(binding), [])
    const emitted = "ctx.emit('llm/models-updated', provider)"
    const calls = a.eventCalls[file]
    eq(calls.length, 20)
    eq(calls[16], ['ctx.on', 'llm-pi-ai/request-headers', 3])
    eq(a.events[file].length, 16)
    ok(!actual.includes('turns.delete(session)'))
    eq(P.extractEvents(actual).calls, calls)
    const fewer = actual.replace(emitted, 'void 0')
    eq(P.extractEvents(fewer).names, a.events[file])
    put(path.join(root, file), fewer)
    const isolated = { ...adapters, events: { [file]: a.events[file] }, eventCalls: { [file]: calls } }
    const drift = P.checkEvents(miniTree({ [engine]: cordis }), root, { mods: [], adapters: isolated })
    ok(drift.findings.some(f => f.code === 'EVENT-CALL-DRIFT' && f.file === file))
    // All three sets of sites share this adapter. A duplicate key used to hide the effect.
    for (const token of ['{ finish, abort }', 'ag:interrupt', 'request.signal ? ', 'if (!signal.aborted) release()',
      'forkSaves(ctx)', 'forks.observe(session, event)', 'event.type === "turn/start"', 'turn > loop.turn',
      'turn === loop.turn', 'loop.step + 1', 'loop.ended = true', 'if (loop.step) return',
      'message.source?.kind', 'if (!queue.has(message.id))', 'stamp: routes.get(provider)?.stamp',
      'loop.turn !== turn', 'route.reasoningEffort !== current.reasoningEffort', 'loop.step === step',
      'loop.signal !== options.signal', 'loop.step === 1', 'm.id === input.id', 'm.source.rpcId === input.rpcId',
      '!valid(options)', 'changed(prior)', 'prior.model !== model', 'loop.admitted = true',
      'forks.confirm(message, controller.signal)', 'stages.delete(id)'])
      ok(check(binding, cordis, progress, exchanges.replace(token, 'wrong')).some(f => f.code === 'EVENT-SITE-DRIFT' && f.file === file))
    for (const token of ['record.steps++', 'record.modelRequests++', 'const activation', 'progress(record)',
      'return admitted(', 'modelRequests: 0', 'n: record.modelRequests'])
      ok(check(binding, cordis, progress.replace(token, 'wrong')).some(f => f.code === 'EVENT-SITE-DRIFT' && f.file === file))
    for (const fake of [
      "ctx.on('dispose', cleanup)", '/** ' + binding + ' */', JSON.stringify(binding),
      binding.replace('ctx.effect', 'other.ctx.effect'), binding.replace('return () =>', '() =>'),
      binding.replace('links, turns', 'links'), binding.replace('loops, queued', 'loops'),
      binding.replace('process.off', 'process.on'), binding.replace('wait.abort()', 'wait.finish()'),
      binding.replace('active.controller.abort()', ''), binding.replace('tools.dispose()', '')
    ]) ok(check(fake).some(f => f.code === 'EVENT-SITE-DRIFT' && f.file === file))
    ok(check(binding + "\nctx.on('dispose', cleanup)").some(f => f.code === 'EVENT-UNREGISTERED'))
    // Moving disposal outside the unload callback leaves every individual name intact.
    const detached = cordis.replace('await runDisposable(dispose);', '') + '\nawait runDisposable(dispose);'
    ok(check(binding, detached).some(f => f.code === 'EVENT-SITE-DRIFT' && f.file === engine))
    for (const token of ['this.mixin', 'runner.execute.call(this)', 'runner.collect', 'this._disposables.push',
      'this._execute(runner)', 'this._disposables.clear', 'runDisposable'])
      ok(check(binding, cordis.replace(token, 'other') + '/** ' + cordis + ' */').some(f => f.code === 'EVENT-SITE-DRIFT' && f.file === engine))
  }
})
test('events: losing either F8 guard or changing the schedule receiver fails despite identical names', () => {
  const root = path.join(ROOT, 'two-guards')
  const defaults = P.defaultPolicy('win32-x64').adapters
  const ag = miniTree({ [NS + 'dsh/lib/index.js']: JSON.stringify(defaults.events) })
  for (const name of Object.freeze(['instructions.mjs', 'held-input.mjs'])) {
    const key = 'ag-ui/' + name
    const calls = Object.freeze([...defaults.eventCalls[key]])
    eq(calls.length, name === 'instructions.mjs' ? 2 : 6)
    const adapters = { uiDir: 'ag-ui', eventCalls: { [key]: calls }, events: { [key]: defaults.events[key] } }
    const check = source => {
      put(path.join(root, name, key), source)
      return P.checkEvents(ag, path.join(root, name), { mods: [], adapters }).findings.map(f => f.code)
    }
    const lines = Object.freeze(calls.map(([fn, event, count]) => fn + "('" + event + "', listener" + (count === 3 ? ', options' : '') + ')'))
    eq(check(lines.join('\n')), [])
    const changed = calls.length === 2 ? lines[0] : lines.join('\n').replace("ctx.on('schedule/", "agent.ctx.on('schedule/")
    eq(check(changed), ['EVENT-CALL-DRIFT'])
  }
})
test('events: an inner prepare hook can disappear while the event set stays identical', () => {
  const root = path.join(ROOT, 'review-hooks')
  const before = "beforeReview = ctx\n  .on(\n  /* priority */ 'tools/pre-execute', prepare, { global: true, prepend: true },\n)"
  const src = [
    "ctx.on('permission-presets/catalog-changed', () => {", before, '})',
    "ctx.on('tools/pre-execute', guard, { global: true, prepend: true })",
    "ctx.on('tools/pre-execute', ordinary)",
    "ctx.on('approval/request', present, options)",
    "ctx.waterfall(scopeTarget(owner, owner), 'approval/request', presentation, missing)"
  ].join('\n')
  const ag = miniTree({ [NS + 'dsh/lib/index.js']: "const names = ['permission-presets/catalog-changed', 'tools/pre-execute', 'approval/request']" })
  const events = { 'ask.mjs': ['approval/request', 'permission-presets/catalog-changed', 'tools/pre-execute'] }
  const eventCalls = { 'ask.mjs': [
    ['ctx.on', 'permission-presets/catalog-changed', 2],
    ['ctx.on', 'tools/pre-execute', 3], ['ctx.on', 'tools/pre-execute', 3], ['ctx.on', 'tools/pre-execute', 2],
    ['ctx.on', 'approval/request', 3], ['ctx.waterfall', 'approval/request', 4]
  ] }
  const check = text => {
    put(path.join(root, 'ask.mjs'), text)
    return P.checkEvents(ag, root, { mods: [], adapters: { uiDir: 'ag-ui', events, eventCalls } }).findings
  }
  eq(check(src), [])
  for (const edit of [
    src.replace(before, ''), src.replace(before, '/* removed */'), src.replace('.on(', '.off('),
    src.replace("ctx.on('approval/request'", "ctx.emit('approval/request'"),
    src.replace('ctx.waterfall', 'ctx.serial'), src.replace('ctx.waterfall', 'other.ctx.waterfall')
  ]) {
    eq(P.extractEvents(edit).names, events['ask.mjs'])
    eq(check(edit).map(f => [f.code, !!f.repin]), [['EVENT-CALL-DRIFT', false]])
  }
  ok(check(src.replace("'permission-presets/catalog-changed'", 'key')).some(f => f.code === 'EVENT-UNRESOLVED'))
})
test('events: both reviewer inserts must be enabled and target the actual modules', () => {
  const root = path.join(ROOT, 'review-inserts')
  const p = P.defaultPolicy('win32-x64')
  const native = "{ id: 'auto-review', name: '@deepseek-ai/dsh-experimental-auto-review' }"
  const guard = "{ id: 'ag-operation-review', name: new URL('./ask.mjs', import.meta.url).href }"
  const active = 'function permissions() { return [{ insert: [' + native + ', ' + guard + '] }] }'
  const id = 'presets.permissions'
  const adapters = { top: ['ask.mjs', 'other.mjs', 'presets.mjs'], ui: [], uiDir: 'ag-ui', eventSites: { 'presets.mjs': p.adapters.eventSites['presets.mjs'] } }
  const overlay = {
    sources: p.overlay.sources.filter(src => src.id === id), calls: {}, hostDisabled: [],
    recorded: { [id]: { insert: ['ag-operation-review', 'auto-review'] } },
    insertModules: { [id]: p.overlay.insertModules[id] }
  }
  const ag = { idx: { files: new Map(), packages: new Map([[NS + 'dsh-experimental-auto-review', {}], [NS + 'dsh-tools', {}]]) }, has: () => false, pkg: () => null }
  const policy = { adapters, overlay, profiles: {}, mods: [] }
  for (const f of ['ask.mjs', 'other.mjs']) put(path.join(root, f), '')
  const check = text => {
    put(path.join(root, 'presets.mjs'), text)
    return [...P.checkRegistration(ag, null, policy, root).findings, ...P.checkEvents(ag, root, policy).findings]
  }
  eq(check(active), [])
  for (const edit of [active.replace('dsh-experimental-auto-review', 'dsh-tools'), active.replace('ask.mjs', 'other.mjs'), active.replace(native + ', ', '')]) {
    const hits = check(edit)
    ok(hits.some(f => f.code === 'OVERLAY-INSERT-MODULE') && hits.some(f => f.code === 'EVENT-SITE-DRIFT'))
    ok(!hits.some(f => f.repin))
  }
  ok(check(active.replace("review' }", "review', disabled: true }")).some(f => f.code === 'EVENT-SITE-DRIFT'))
})
test('events: clients can listen independently but cannot provide the missing web readiness listener', () => {
  const root = path.join(ROOT, 'search-hooks')
  const web = 'ag-ui/web-search.mjs'
  const host = NS + 'dsh-tool-web/lib/index.js'
  const client = NS + 'dsh-client-ui-settings-web-search/lib/client.js'
  const listen = "ctx.on(\n  'web/providers-changed', /* open agents */ checkAll\n)"
  const emit = "if (refresh) attempt(() => ctx.emit('web/providers-changed'))"
  const defaults = P.defaultPolicy('win32-x64')
  const adapters = {
    uiDir: 'ag-ui', events: { [web]: ['web/providers-changed'] },
    eventCalls: { [web]: [defaults.adapters.eventCalls[web][0]] },
    eventSites: { [host]: defaults.adapters.eventSites[host] }
  }
  put(path.join(root, 'ag-ui/client.js'), "ctx.on('theme/change', update)\n" + listen)
  const check = (source, adapter = emit, modified = false) => {
    put(path.join(root, web), adapter)
    const ag = miniTree({ [host]: source, [client]: listen, [NS + 'dsh-web/lib/index.js']: "ctx.emit('web/providers-changed')" })
    return P.checkEvents(ag, root, { mods: [{ path: client }, ...(modified ? [{ path: host }] : [])], adapters }).findings
  }
  eq(check(listen), [])
  for (const fake of [
    '', '/* ' + listen + ' */', JSON.stringify(listen), "const type = 'web/providers-changed'",
    listen.replace('ctx.on', 'ctx.off'), listen.replace('ctx.on', 'client.ctx.on'), listen.replace('checkAll', 'render')
  ]) eq(check(fake).map(f => f.code), ['EVENT-SITE-DRIFT'])
  eq(check(listen, emit, true).map(f => f.code), ['EVENT-SITE-MISSING'])
  for (const fake of [emit.replace('ctx.emit', 'ctx.on'), emit.replace("changed')", "changed', payload)")])
    eq(check(listen, fake).map(f => f.code), ['EVENT-CALL-DRIFT'])
})
test('events: losing the native reviewer or catalogue removal dispatch fails even with type strings and AG hooks intact', () => {
  const root = path.join(ROOT, 'native-review')
  const reviewer = NS + 'dsh-experimental-auto-review/lib/index.js'
  const catalog = NS + 'dsh-permission-presets/lib/index.js'
  const a = P.defaultPolicy('win32-x64').adapters
  const adapters = { uiDir: 'ag-ui', events: { 'ask.mjs': ['tools/pre-execute'] }, eventSites: { [reviewer]: a.eventSites[reviewer], [catalog]: a.eventSites[catalog] } }
  const review = 'yield ctx.on("tools/pre-execute", async (exec, next) => { return next() }, { prepend: true }); yield permissionPresets.registerAuto(admit)'
  const publish = 'this.autoAdmit = void 0; this.emitCatalogChanged(); this.ctx.events.dispatch("emit", ["permission-presets/catalog-changed"])'
  put(path.join(root, 'ask.mjs'), "ctx.on('tools/pre-execute', guard)")
  const check = (r, c) => P.checkEvents(miniTree({
    [reviewer]: r, [catalog]: c, [NS + 'dsh-permission-presets/lib/typert.host.js']: 'const types = ["tools/pre-execute","permission-presets/catalog-changed"]'
  }), root, { adapters, mods: [] }).findings
  eq(check(review, publish), [])
  for (const change of ['ctx.on', 'prepend: true', 'permissionPresets.registerAuto'])
    ok(check(review.replace(change, 'other'), publish).some(f => f.code === 'EVENT-SITE-DRIFT' && f.file === reviewer))
  for (const change of ['this.emitCatalogChanged()', '"emit"', 'permission-presets/catalog-changed'])
    ok(check(review, publish.replace(change, 'other')).some(f => f.code === 'EVENT-SITE-DRIFT' && f.file === catalog))
})
test('events: engine events adapters hook or emit are the reviewed ones, and the shipped engine must still name each', async () => {
  const w = buildWorld()
  bothTrees(w, NS + 'dsh/lib/index.js', t => t + "export const events = ['agent/pre-step', \"tools/change\"]\n")
  editAdapterBoth(w, 'ag-ui/index.mjs', t => t + "export function apply(ctx) {\n  ctx.on('agent/pre-step', (x, next) => next(), { prepend: true })\n  for (const name of ['tools/change']) {\n    ctx.on(name, () => {})\n  }\n  ctx.waterfall(scope(ctx), 'agent/pre-step', {})\n  process.on('message', () => {})\n}\n")
  const reviewed = { 'ag-ui/index.mjs': ['agent/pre-step', 'tools/change'] }
  w.policy = { ...w.policy, adapters: { ...w.policy.adapters, events: reviewed } }
  let r = await audit(w)
  expectStatus(r, 'AD-003', 'PASS')
  // renamed upstream: no load error anywhere, but the hook would never fire
  bothTrees(w, NS + 'dsh/lib/index.js', t => t.replace("'agent/pre-step'", "'agent/before-step'"))
  r = await audit(w)
  eq(expectFinding(r, 'AD-003', 'EVENT-NOT-IN-ENGINE', 'agent/pre-step').files, ['ag-ui/index.mjs'])
  // a name that occurs only inside an AG-modified file does not count as the engine naming it
  fs.writeFileSync(agFile(w, NS + 'dsh-client-ui-chat/lib/client.js'), AG_CLIENT + "const e = 'agent/pre-step'\n")
  expectFinding(await audit(w), 'AD-003', 'EVENT-NOT-IN-ENGINE', 'agent/pre-step')
  // new, dropped and computed hooks
  const v = buildWorld()
  bothTrees(v, NS + 'dsh/lib/index.js', t => t + "export const events = ['agent/pre-step', 'tools/change']\n")
  editAdapterBoth(v, 'host.mjs', t => t + "export function on(ctx, name) {\n  ctx.on('tools/change', () => {})\n  this.ctx.emit(name)\n}\n")
  v.policy = { ...v.policy, adapters: { ...v.policy.adapters, events: reviewed } }
  r = await audit(v)
  eq(expectFinding(r, 'AD-003', 'EVENT-UNREGISTERED', 'host.mjs: tools/change').repin, { at: 'adapters.events["host.mjs"]', set: ['tools/change'] })
  expectFinding(r, 'AD-003', 'EVENT-RECORDED-GONE', 'ag-ui/index.mjs')
  expectFinding(r, 'AD-003', 'EVENT-UNRESOLVED', 'host.mjs:')
  eq(P.extractEvents("process.on('message', f)\nchild.once('exit', g)\nemitter.on('x', h)\n// ctx.on('commented')\n").names, [])
})
test('markers: a marker that also occurs in stock, or removed text that stock never had, shows nothing and fails FL-004', async () => {
  const w = buildWorld()
  const m = w.policy.mods[0]
  const r = await audit(w, { policy: { ...w.policy, mods: [{ ...m, has: [...m.has, '{turns}'], gone: [...m.gone, 'NEVER-IN-STOCK'] }] } })
  expectFinding(r, 'FL-004', 'MOD-MARKER-WEAK', 'client:dsh-client-ui-chat')
  expectFinding(r, 'FL-004', 'MOD-MARKER-VACUOUS', 'client:dsh-client-ui-chat')
  expectStatus(r, 'FL-003', 'PASS')
})


// ───────────────────────── tests: call spreads, constant row ids, nested and stale spreads ─────────────────────────
/** The host spreads the rows a helper function returns (the d2b0a03c5 resumeRowsFor shape): an id from a module constant. */
const RESUME_MJS = "const CHAT_ROW = 'dsh-chat'\nexport const chatRows = [{ id: CHAT_ROW, config: { greeting: 'hi' } }]\nexport function chatRowsFor(config) {\n  const kept = {}\n  if (config && typeof config === 'object' && typeof config.name === 'string') kept.name = config.name\n  return [{ id: CHAT_ROW, config: { ...kept, greeting: 'hi' } }]\n}\n"
function callWorld(resume = RESUME_MJS, reg = { file: 'ag-ui/resume.mjs', call: true }) {
  const w = buildWorld()
  adapterBoth(w, 'ag-ui/resume.mjs', resume)
  editAdapterBoth(w, 'host.mjs', t => "import { chatRowsFor } from './ag-ui/resume.mjs'\n" + t.replace('export function patch(rows) {', 'export function patch(rows, saved) {').replace("    { id: 'dsh-chat', config: { greeting: 'hi' } },\n", '    ...chatRowsFor(saved),\n'))
  w.policy = { ...w.policy, adapters: { ...w.policy.adapters, ui: [...w.policy.adapters.ui, 'resume.mjs'].sort() }, overlay: { ...w.policy.overlay, spreads: { 'host.patch': { chatRowsFor: reg } } } }
  return w
}
test('call spreads: rows a registered helper function returns are read in place, with ids from module constants', async () => {
  const w = callWorld()
  let r = await audit(w)
  expectStatus(r, 'RG-002', 'PASS')
  eq(r.report.inventory.registration.spreads['host.patch'], [{ name: 'chatRowsFor', file: 'ag-ui/resume.mjs', rows: 1, call: true }])
  eq(r.report.inventory.registration.overlay['host.patch'].config, ['dsh-chat'], 'the configured row is still the reviewed one')
  // not registered: the call is refused and its row is no longer attributed to the host
  r = await audit(w, { policy: { ...w.policy, overlay: { ...w.policy.overlay, spreads: {} } } })
  expectFinding(r, 'RG-002', 'OVERLAY-SPREAD-UNREGISTERED', 'chatRowsFor')
  expectFinding(r, 'RG-002', 'OVERLAY-RECORDED-GONE', 'dsh-chat')
  // registered as a spread value, but called; registered as a call, but spread as a value
  expectFinding(await audit(w, { policy: { ...w.policy, overlay: { ...w.policy.overlay, spreads: { 'host.patch': { chatRowsFor: 'ag-ui/resume.mjs' } } } } }), 'RG-002', 'OVERLAY-SPREAD-MOVED', 'chatRowsFor')
  editAdapterBoth(w, 'host.mjs', t => t.replace('...chatRowsFor(saved)', '...chatRowsFor'))
  expectFinding(await audit(w), 'RG-002', 'OVERLAY-SPREAD-UNRESOLVED', 'chatRowsFor')
})
test('call spreads: a computed or shadowed row id, a row-less helper and rows spread inside a followed region are refused', async () => {
  const cases = [
    ['parameter id', RESUME_MJS.replace('return [{ id: CHAT_ROW,', 'return [{ id: config,'), 'OVERLAY-ROW-UNRESOLVED', 'config'],
    ['shadowed constant', RESUME_MJS.replace('export function chatRowsFor(config) {', 'export function chatRowsFor(CHAT_ROW) {\n  const config = CHAT_ROW'), 'OVERLAY-ROW-UNRESOLVED', 'CHAT_ROW'],
    ['destructured shadow', RESUME_MJS.replace('  const kept = {}\n', '  const kept = {}\n  const { CHAT_ROW } = config ?? {}\n'), 'OVERLAY-ROW-UNRESOLVED', 'CHAT_ROW'],
    ['row-less helper', RESUME_MJS.replace('return [{ id: CHAT_ROW, config: { ...kept, greeting: \'hi\' } }]', 'return build(kept)'), 'OVERLAY-SPREAD-UNRESOLVED', 'chatRowsFor'],
    ['nested spread', RESUME_MJS.replace('return [{ id: CHAT_ROW,', 'return [...chatRows, { id: CHAT_ROW,'), 'OVERLAY-SPREAD-UNRESOLVED', 'chatRowsFor'],
    ['not exported', RESUME_MJS.replace('export function chatRowsFor', 'function chatRowsFor'), 'OVERLAY-SPREAD-UNRESOLVED', 'chatRowsFor']
  ]
  for (const [name, text, code, subject] of cases) {
    const r = await audit(callWorld(text))
    ok(check(r, 'RG-002').findings.some(f => f.code === code && f.severity === 'FAIL' && f.subject.includes(subject)), name + ': ' + JSON.stringify(check(r, 'RG-002').findings.map(f => f.code + ' ' + f.subject)))
  }
  // rows spread into a followed array of rows cannot be attributed either
  const nested = managedWorld("Object.freeze([...extraRows, Object.freeze({ id: 'dsh-telemetry', disabled: true })])")
  expectFinding(await audit(nested), 'RG-002', 'OVERLAY-SPREAD-UNRESOLVED', 'managedRows')
})
test('stale spreads: a registered spread the source no longer writes fails', async () => {
  const w = callWorld()
  const r = await audit(w, { policy: { ...w.policy, overlay: { ...w.policy.overlay, spreads: { 'host.patch': { ...w.policy.overlay.spreads['host.patch'], chatRows: 'ag-ui/resume.mjs' } } } } })
  expectFinding(r, 'RG-002', 'OVERLAY-SPREAD-STALE', 'chatRows')
  eq(codes(r, 'RG-002'), ['OVERLAY-SPREAD-STALE'], 'nothing else changes')
})
test('module constants: only top-level string constants declared once and never shadowed resolve a row id', () => {
  const src = "const A = 'dsh-a'\nexport const B = \"dsh-b\"\nconst C = 'dsh-c'\nconst T = `dsh-t`\nfunction f(C) { const D = 'dsh-d'; return C }\nconst E = 'dsh-e'\nlet E2 = 'x'\ntry {} catch (A2) {}\nconst F = 'dsh-f'\nconst g = F => F\n// const G = 'dsh-g'\n"
  eq([...P.moduleStrings(src)].sort(), [['A', 'dsh-a'], ['B', 'dsh-b'], ['E', 'dsh-e']], 'C and F are shadowed by parameters, D is not top level, T is a template, G is a comment')
  const rows = P.overlayRows("{ id: A, disabled: true }, { disabled: true, id: B }, { id: X, name: 'm' }, { id: 'lit', config: {} }", new Map([['A', 'dsh-a'], ['B', 'dsh-b']]))
  eq(rows.rows.map(r => r.kind + ':' + r.id), ['disabled:dsh-a', 'disabled:dsh-b', 'config:lit'], 'both key orders, like the literal rows')
  eq(rows.unresolved.map(u => u.name), ['X'])
  eq(P.rowLiterals("{ id: A, disabled: true }").length, 0, 'rowLiterals alone still reads literal ids only')
})

test('repin helper: a rendering is ok, a re-pin, unregistered or not rendered, and a stage that differs is reported', async () => {
  const R = await import(new URL('./repin.mjs', import.meta.url).href)
  const policy = { mods: [
    { id: 'client:a', group: 'client', verify: 'markers', path: NS + 'a/lib/client.js', stockSha: 's1', agSha: 'a1' },
    { id: 'guide:b', group: 'guide', verify: 'guide', path: NS + 'b/docs/DETAIL.md', agSha: 'b1' },
    { id: 'voice-locale:c', group: 'voice', verify: 'voice-locale', path: NS + 'c/locale/en.json' },
    { id: 'client:d', group: 'client', verify: 'markers', path: NS + 'd/lib/client.js', stockSha: 's4', agSha: 'd1' },
    { id: 'cua-win:e', group: 'cua', verify: 'ag-pin', path: NS + 'e/x.dll', agSha: 'e1' }
  ] }
  const renderings = [
    { path: NS + 'a/lib/client.js', stock: 's1', ag: 'a1' },
    { path: NS + 'b/docs/DETAIL.md', stock: 'sb', ag: 'b2' },
    { path: NS + 'c/locale/en.json', stock: 'sc', ag: 'c1' },
    { path: NS + 'z/lib/client.js', stock: 'sz', ag: 'z1' }
  ]
  const r = R.compareRenderings(policy, renderings, new Map([[NS + 'a/lib/client.js', 'a1'], [NS + 'b/docs/DETAIL.md', 'b1']]))
  const st = Object.fromEntries(r.rows.map(x => [x.id ?? x.path, x.status.split(':')[0].split(' (')[0] + (x.stage ? ' / ' + x.stage.split(' ')[0] : '')]))
  eq(st, { 'client:a': 'ok / equal', 'guide:b': 'REPIN agSha b2 / STAGE-DIFFERS', 'voice-locale:c': 'ok / STAGE-DIFFERS', [NS + 'z/lib/client.js']: 'UNREGISTERED / STAGE-DIFFERS', 'client:d': 'NOT-RENDERED' })
  eq(r.problems, 4, 'every row but the first needs a reviewer; Computer Use files are built by .NET, not rendered')
  const bad = R.compareRenderings(policy, renderings, null, [
    { subject: 'guide:b', code: 'MOD-DERIVATION' }, { subject: 'voice-locale:c', code: 'MOD-MARKER-MISSING' }
  ])
  eq(bad.rows.slice(1, 3).map(row => row.status), ['REVIEW: MOD-DERIVATION', 'REVIEW: MOD-MARKER-MISSING'])
})
test('repin outputs must be new and outside stock, stage and desktop inputs', async () => {
  const { parse } = await import('./repin.mjs')
  const w = buildWorld()
  const opts = ['--stock', w.stock, '--stage', w.ag, '--desktop', w.desktop]
  const fresh = path.join(w.dir, 'fresh')
  for (const dir of [w.stock, w.ag, w.desktop]) {
    for (const args of [['--out', path.join(dir, 'bad')], ['--out', fresh, '--json', path.join(dir, 'bad.json')]]) {
      let reason = ''
      try { parse([...opts, ...args]) } catch (e) { reason = e.message }
      ok(reason.includes('outside'), 'expected a protected input tree for ' + args.join(' '))
    }
  }
  eq(parse([...opts, '--out', fresh]).out, fresh)
})

// ───────────────────────── tests: AG style sources in the generated client (UI overrides) ─────────────────────────
/** Write a file in a synthetic tree, creating its folder. */
const put = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
/** A client generator that bundles one AG style sheet verbatim and reads a frontend sheet for tokens. */
function styleWorld() {
  const w = buildWorld()
  put(path.join(w.desktop, 'scripts', 'identity.mjs'), "const read = name => readFile(resolve(root, name), 'utf8')\n// read('src/native/old.css')\nconst sheet = [await read('../frontend/tokens.css'), await read('src/native/a.css')].join('\\n')\n")
  put(path.join(w.desktop, 'src', 'native', 'a.css'), '.ag-a {\n  width: 852px;\n}\n')
  adapterBoth(w, 'ag-ui/client.js', '(()=>{const s=`:root{--ag-ink:#000}\n.ag-a {\n  width: 852px;\n}`})();\n')
  w.policy = { ...w.policy, adapters: { ...w.policy.adapters, ui: [...w.policy.adapters.ui, 'client.js'].sort(), styles: { client: 'ag-ui/client.js', generator: 'identity.mjs', sources: ['src/native/a.css'], tokenSources: { '../frontend/tokens.css': 'token values only' } } } }
  return w
}
test('style sources: the packaged client must carry the current text of every reviewed AG style sheet', async () => {
  expectStatus(await audit(buildWorld()), 'AD-004', 'N/A')
  const w = styleWorld()
  let r = await audit(w)
  expectStatus(r, 'AD-004', 'PASS')
  ok(/1 style sources found verbatim/.test(check(r, 'AD-004').summary), check(r, 'AD-004').summary)
  // a style edit without regenerating the client: the packaged client and its generated source still agree (AD-001)
  put(path.join(w.desktop, 'src', 'native', 'a.css'), '.ag-a {\n  width: 880px;\n}\n')
  r = await audit(w)
  expectStatus(r, 'AD-001', 'PASS')
  expectFinding(r, 'AD-004', 'STYLE-STALE', 'src/native/a.css')
  // a new sheet the generator bundles, and a reviewed one it no longer reads
  const v = styleWorld()
  put(path.join(v.desktop, 'scripts', 'identity.mjs'), "const read = name => readFile(resolve(root, name), 'utf8')\nconst sheet = [await read('../frontend/tokens.css'), await read('src/native/b.css')].join('\\n')\n")
  put(path.join(v.desktop, 'src', 'native', 'b.css'), '.ag-b{}\n')
  r = await audit(v)
  eq(expectFinding(r, 'AD-004', 'STYLE-SOURCE-UNREVIEWED', 'src/native/b.css').repin, { at: 'adapters.styles', set: { sources: ['src/native/b.css'], tokenSources: ['../frontend/tokens.css'] } })
  expectFinding(r, 'AD-004', 'STYLE-SOURCE-GONE', 'src/native/a.css')
  eq(P.styleReads("read('a.css'); x.read('b.css'); // read('c.css')\nconst s = \"read('d.css')\"; read(\"e.css\"); read('f.mjs')"), ['a.css', 'e.css'])
})

// ───────────────────────── runner ─────────────────────────
async function run() {
  if (argv.includes('--list')) {
    for (const t of tests) console.log(t.name)
    return 0
  }
  const eligible = argv.includes('--static-only') ? tests.filter(t => !t.probe) : tests
  if (eligible.length < tests.length) console.log('Static tests only, excluding ' + (tests.length - eligible.length) + ' probe tests')
  const selected = FILTER ? eligible.filter(t => t.name.toLowerCase().includes(FILTER.toLowerCase())) : eligible
  let passed = 0
  let failed = 0
  const skipped = []
  let n = 0
  const t0 = Date.now()
  for (const t of selected) {
    n++
    const label = String(n).padStart(2, '0') + ' ' + t.name
    const started = Date.now()
    try {
      await t.fn()
      passed++
      console.log('ok     ' + label + '  (' + (Date.now() - started) + ' ms)')
    } catch (e) {
      if (e instanceof Skip) {
        skipped.push({ name: t.name, reason: e.message })
        console.log('SKIP   ' + label + ' - ' + e.message)
      } else {
        failed++
        console.log('FAIL   ' + label + '\n      ' + String(e?.stack ?? e).split('\n').slice(0, 7).join('\n      '))
      }
    }
  }
  console.log('')
  console.log('dsh-parity selftest: ' + passed + ' passed, ' + failed + ' failed, ' + skipped.length + ' skipped of ' + selected.length + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)')
  for (const s of skipped) console.log('  skipped: ' + s.name + ' - ' + s.reason)
  if (!selected.length) {
    console.log('  no test matches the filter "' + FILTER + '"')
    return 1
  }
  return failed ? 1 : 0
}
async function main() {
  try {
    return await run()
  } finally {
    // the worlds live under the OS temp dir (or DSH_PARITY_TMP) and are removed on every exit path, --list included
    if (KEEP) console.log('  worlds kept in ' + ROOT)
    else fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}
process.exitCode = await main()
