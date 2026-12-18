// Direct single-process, detached controls only. No copy, live reader,
// handoff entry point, signer, launcher, child, native specimen or file I/O.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { posix as path } from 'node:path'
import { inputs, sha } from '../../scripts/origin-inputs.mjs'
import { names } from '../../scripts/origin-probe.mjs'
import { preflightScreens } from '../../scripts/screen-preflight.mjs'
import { launchCount } from '../../scripts/qa-customer.mjs'
import { screenChecks, screenFrames } from '../../scripts/qa-screens.mjs'
import hostnet from './customer-hostnet.cjs'
import {
  backgroundConfig,
  checkCustomerChild,
  compareOriginals,
  compareRetained,
  customerPlan,
  groupChecks,
  privatePaths
} from './mac-prepared-checks.mjs'

const json = obj => Buffer.from(JSON.stringify(obj, null, 2) + '\n')
const platform = { platform: 'darwin', arch: 'arm64' }
const version = '0.8.0'
const uid = 501n
const root = '/example/desktop',
  base = '/private/tmp'
const paths = privatePaths(base, base + '/ag-capture-Aa1234')
const headless = '/standalone/chrome-headless-shell'
const app = '/release/macOS/AG Desktop.app'
const resources = app + '/Contents/Resources'
const p = {
  app,
  platform: '/release/macOS',
  archive: 'retail.zip',
  customerEvidence: '/evidence/customer',
  electron: root + '/node_modules/electron/dist/Electron.app',
  exe: app + '/Contents/MacOS/AG Desktop',
  asar: resources + '/app.asar',
  node: resources + '/runtime/node',
  runtime: resources + '/runtime'
}
const template = {
  CFBundleIdentifier: 'com.github.Electron',
  CFBundleExecutable: 'Electron',
  CFBundlePackageType: 'APPL',
  NSCameraUsageDescription: 'remove',
  NSMicrophoneUsageDescription: 'remove',
  NSBluetoothAlwaysUsageDescription: 'remove',
  NSAudioCaptureUsageDescription: 'remove'
}
const info = backgroundConfig(template)
assert.equal(template.CFBundleIdentifier, 'com.github.Electron')
assert.equal(template.NSCameraUsageDescription, 'remove')
assert.equal(Object.keys(info).length, 8)
const plist = Buffer.from(
  '<plist version="1.0"><dict>' +
    Object.entries(info)
      .map(
        ([k, v]) =>
          '<key>' + k + '</key>' + (typeof v === 'boolean' ? '<' + v + '/>' : '<string>' + v + '</string>')
      )
      .join('') +
    '</dict></plist>'
)
// Same inert layout as the witness controls. Contains no executable segments.
const image = Buffer.alloc(256)
for (const [i, word] of [0xfeedfacf, 0x0100000c, 0, 2, 1, 16, 0, 0, 0x1d, 16, 64, 192].entries())
  image.writeUInt32LE(word, 4 * i)
for (const [i, word] of [0xfade0cc0, 192, 1, 0, 20, 0xfade0c02, 172, 0, 2, 140, 48, 1].entries())
  image.writeUInt32BE(word, 64 + 4 * i)
image[120] = 32
image[121] = 2
image.write('org.getag.qa.isolated\0', 132)
image.write(sha(plist), 192, 'hex')

const recipe = Buffer.from('inert wrapper')
const script = 'desktop/scripts/test-mac.mjs'
const commit = 'a'.repeat(40),
  tree = 'b'.repeat(40)
const lab = (
  'host-journal.cjs customer-peer.cjs customer-hostnet.cjs customer-hostnet-preload.mjs ' +
  'screen-launch.mjs electron-native.mjs owned-process.mjs owned-playwright.cjs playwright-policy.cjs ' +
  'playwright-launcher.cjs playwright-owner.cjs screens.mjs appearance-host.cjs ' +
  'screen-graph.mjs screen-status.mjs screen-branding.mjs screen-appearance.mjs screen-indicators.mjs ' +
  'screen-approvals.mjs screen-models.mjs screen-mark.mjs screen-lifecycle.mjs ' +
  'mac-capture-witness.mjs mac-capture-image.mjs mac-prepared-checks.mjs mac-prepared-live.mjs ' +
  'mac-prepared-copy.mjs mac-prepared-handoff.mjs'
).split(' ')
const scripts = [
  'origin-probe',
  'origin-inputs',
  'qa-customer',
  'qa-screens',
  'screen-preflight',
  'qa-origin'
]
const files = Object.fromEntries(
  [
    ...inputs.slice(1),
    ...lab.map(file => 'desktop/tests/lab/' + file),
    ...scripts.map(file => 'desktop/scripts/' + file + '.mjs')
  ].map(file => [file, 'c'.repeat(40)])
)
files[script] = createHash('sha1')
  .update('blob ' + recipe.length + '\0')
  .update(recipe)
  .digest('hex')
const manifest = json({ schema: 'ag-origin/1', commit, tree, version, files })
const manifestSHA = sha(manifest)
const at = ms => new Date(Date.UTC(2024, 0, 1) + ms).toISOString()
const begin = {
  ...platform,
  commit,
  tree,
  version,
  manifestSHA,
  task: 'package:mac',
  harness: 'non-activating AG Capture.app',
  peers: 'synthetic local account and model fixtures',
  installedLauncher: false,
  id: '11111111-1111-4111-8111-111111111111',
  begin: at(0)
}
const artifacts = { transfer: { package: sha('package'), archiveSHA256: sha('archive') } }
for (const key of ['asar', 'header', 'customer', 'review', 'node', 'executable', 'clients'])
  artifacts[key] = sha(key)
const measurement = key => ({ tree: sha(key), count: 1, bytes: 1, links: 0 })
for (const key of ['app', 'runtime', 'dist']) artifacts[key] = measurement(key)
const build = {
  ...begin,
  end: at(10),
  exit: 0,
  beginSHA: sha(json(begin)),
  artifacts,
  writes: Object.fromEntries(['asar', 'review', 'archive'].map(name => [name, Date.parse(at(5))])),
  files: Object.fromEntries(Object.keys(files).map(file => [file, sha(file === script ? recipe : file)]))
}
const records = { 'begin.json': json(begin), 'build.json': json(build) }
const buildSHA = sha(records['build.json'])
const binding = {
  set: 'customer',
  attempt: sha('one'),
  commit,
  tree,
  manifestSHA,
  buildSHA,
  electronTreeSHA: sha('electron'),
  helperTreeSHA: sha('helpers'),
  bundleTreeSHA: sha('bundle')
}
const member = (bytes, mode) => ({ sha256: sha(bytes), mode, size: bytes.length, nlink: 1, type: 'file' })
const witness = json({
  schema: 'ag-mac-capture/1',
  ...binding,
  ...platform,
  version,
  buildID: begin.id,
  recipeSHA: sha(recipe),
  begin: at(11),
  end: at(12),
  bundle: 'AG Capture.app',
  canonicalLocal: true,
  privateRootMode: 0o700,
  tools: {
    node: '26.13.1',
    electron: '45.7.0',
    macOSBuild: '24A111',
    ditto: sha('d'),
    plutil: sha('p'),
    codesign: sha('s')
  },
  signing: { identity: '-', timestamp: 'none', exit: 0, strictExit: 0 },
  members: { 'Contents/MacOS/Electron': member(image, 0o755), 'Contents/Info.plist': member(plist, 0o644) }
})
const pins = { ...binding, witnessSHA: sha(witness), shellSHA: sha(image), plistSHA: sha(plist) }
const host = {
  ...platform,
  env: { AG_HEADLESS_SHELL: headless, AG_SCREEN_MAC_SHA256: sha(image), AG_SCREEN_PLIST_SHA256: sha(plist) }
}
const args = ['--origin-customer=' + buildSHA]
const helper = paths.helpers + '/Helper'
const link = paths.helpers + '/Current'
const ids = (id, mode) => [1n, BigInt(id), 100n, uid, 20n, mode]
const directory = 0o40755n,
  executable = 0o100755n
const instance = {
  attempt: pins.attempt,
  witnessSHA: pins.witnessSHA,
  temp: paths.temp,
  root: ids(1, 0o40700n),
  home: ids(2, 0o40700n),
  members: [
    ['', directory],
    ['Contents', directory],
    ['Contents/Frameworks', directory],
    ['Contents/Frameworks/Current', 0o120755n],
    ['Contents/Frameworks/Helper', executable],
    ['Contents/Info.plist', 0o100644n, plist.length],
    ['Contents/MacOS', directory],
    ['Contents/MacOS/Electron', executable, image.length]
  ].map(([name, mode, length = 1], i) => [name, ...ids(i + 3, mode), 1n, BigInt(length), 101n, 102n])
}
const trusted = { pins, instance, manifest, witness }
const entries = new Map([
  [paths.temp, instance.root],
  [paths.home, instance.home],
  ...instance.members.map(([name, ...id]) => [path.join(paths.app, name), id])
])
function stat(file) {
  const [dev, ino, birthtimeNs, uid, gid, mode, nlink, size, ctimeNs, mtimeNs] = entries.get(file)
  const type = mode & 0o170000n
  return {
    dev,
    ino,
    birthtimeNs,
    uid,
    gid,
    mode,
    nlink,
    size,
    ctimeNs,
    mtimeNs,
    isFile: () => type === 0o100000n,
    isDirectory: () => type === 0o40000n,
    isSymbolicLink: () => type === 0o120000n
  }
}
const hashes = new Map([
  [p.exe, artifacts.executable],
  [p.asar, artifacts.asar],
  [p.node, artifacts.node],
  [p.platform + '/mac-package.json', sha('package')],
  [p.platform + '/' + p.archive, sha('archive')],
  [p.runtime + '/host.mjs', hostnet.HOST],
  [p.runtime + '/startup-recovery.mjs', hostnet.RECOVERY],
  [p.runtime + '/' + hostnet.workspaceFile, hostnet.WORKSPACE],
  [paths.shell, sha(image)],
  [p.customerEvidence + '/begin.json', build.beginSHA],
  [p.customerEvidence + '/build.json', buildSHA],
  ...Object.entries(build.files).map(([name, hash]) => ['/example/' + name, hash])
])
const io = {
  stat,
  real: file => (file === link ? helper : file),
  link: () => 'Helper',
  list: dir =>
    [...entries.keys()].filter(file => path.dirname(file) === dir).map(file => path.basename(file)),
  recipe: () => recipe,
  read: file => (file === paths.plist ? plist : image),
  hash: file => hashes.get(file),
  trees: dir => {
    if (dir === p.runtime) return [measurement('runtime')]
    if (dir === p.app) return [measurement('app'), measurement('runtime')]
    assert.ok(dir === paths.app || dir === p.electron)
    return [measurement(dir === paths.app ? 'bundle' : 'electron'), measurement('helpers')]
  }
}
const scratch = root + '/.tmp-native-customer'
const preflight = {
  root,
  paths: () => p,
  realpathSync: io.real,
  fileHash: io.hash,
  trees: io.trees,
  readFileSync: file => (file === paths.plist ? plist : records[path.basename(file)]),
  lstatSync(file, options) {
    const directory = [root, p.runtime, scratch, paths.home, paths.temp].includes(file)
    if (options?.throwIfNoEntry === false) return
    assert.ok(directory || hashes.has(file) || file === headless || file === paths.plist)
    return { isDirectory: () => directory, isFile: () => !directory, mode: 0o755, nlink: 1 }
  }
}
const screens = preflightScreens(host, version, args, preflight)
const node = '/tool/node'
const child = {
  ...host.env,
  AG_SHIPPED: p.runtime,
  AG_QA_ELECTRON: paths.shell,
  TMPDIR: paths.temp + '/',
  HOME: paths.home,
  CFFIXED_USER_HOME: paths.home,
  PATH: '/tool:/usr/bin:/bin:/usr/sbin:/sbin',
  SHELL: '/bin/zsh',
  LANG: 'en_US.UTF-8',
  XDG_CACHE_HOME: paths.home + '/.cache',
  XDG_CONFIG_HOME: paths.home + '/.config',
  XDG_DATA_HOME: paths.home + '/.local/share',
  AG_MAC_NODE: node,
  AG_TEST_NODE: node,
  AG_SCREEN_BUILD_SHA256: undefined,
  PYTHONDONTWRITEBYTECODE: '1',
  CI: '1'
}
const childCheck = (env, expected) =>
  checkCustomerChild(env, paths, pins, p.runtime, node, headless, expected)
const rows = customerPlan(host, args, screens, pins)
// Also exercise these exact detached observations through the wrapper's
// dispatch loop in mac-prepared-dispatch.test.mjs. No native reader here.
export const fixture = {
  preflight,
  host,
  paths,
  node,
  headless,
  p,
  trusted,
  io,
  records,
  rows,
  build,
  uid,
  base,
  helper
}
const ok = { status: 0, signal: null }
const verify = (reader = io, input = trusted, original = records) =>
  compareRetained(reader, paths, uid, input, original)
const verifyOriginals = reader => compareOriginals(reader, p, artifacts, pins)
let rejected = 0
function refuse(fn) {
  assert.throws(fn, /HOLD/)
  rejected++
}
let inspections = 0
const batch = groupChecks(rows, (phase, i, env) => {
  assert.equal(i * 2 + Number(phase === 'after'), inspections++)
  childCheck(env)
  screens.verifyShell(env)
  verifyOriginals(io)
  verify()
  return true
})
for (const row of rows) {
  assert.deepEqual(row.slice(0, 5), [
    'scripts/origin-probe.mjs',
    ...args,
    '--english',
    '--customer',
    '--asar'
  ])
  batch.before(row, child)
  batch.after(row, child, ok)
}
batch.finish()
assert.equal(inspections, 22)
refuse(() => batch.finish())
refuse(() => batch.before(rows[0], child))
childCheck({ ...child, AG_SCREEN_BUILD_SHA256: buildSHA }, buildSHA)
for (const key of [...Object.keys(child), 'DYLD_INSERT_LIBRARIES', 'NODE_OPTIONS'])
  refuse(() => childCheck({ ...child, [key]: 'changed' }))
refuse(() => childCheck({ ...child, AG_SCREEN_BUILD_SHA256: sha('other') }, sha('other')))

for (const id of ['root', 'home']) {
  const other = structuredClone(instance)
  other[id][1]++
  refuse(() => verify(io, { ...trusted, instance: other }))
}
for (const [file] of entries) {
  // Byte-identical replacement at every level, including a nested helper.
  const different = (key, value) => ({
    ...io,
    stat: f => (f === file ? { ...stat(f), [key]: value } : stat(f))
  })
  for (const [field, value] of [
    ['ino', 99n],
    ['birthtimeNs', 99n],
    ['dev', 2n],
    ['uid', 502n]
  ])
    refuse(() => verify(different(field, value)))
  if (file !== paths.temp && file !== paths.home)
    for (const [field, value] of [
      ['nlink', 2n],
      ['mode', 0o100777n],
      ['ctimeNs', 105n],
      ['mtimeNs', 105n]
    ])
      refuse(() => verify(different(field, value)))
}
for (const file of [paths.shell, paths.plist, paths.app, paths.helpers, paths.home, paths.temp, link])
  refuse(() => verify({ ...io, real: f => (f === file ? '/elsewhere' : io.real(f)) }))
let measured = false
refuse(() =>
  verify({
    ...io,
    trees: (...args) => {
      measured = true
      return io.trees(...args)
    },
    stat: file => (measured && file === helper ? { ...stat(file), ino: 41n } : stat(file))
  })
)
assert.equal(measured, true)
for (const key of ['mode', 'size']) {
  // Even identities presented as matching may disagree with the signed witness.
  const alternate = structuredClone(instance)
  const value = key === 'mode' ? 0o100555n : 300n
  alternate.members.at(-1)[key === 'mode' ? 6 : 8] = value
  refuse(() =>
    verify(
      { ...io, stat: file => (file === paths.shell ? { ...stat(file), [key]: value } : stat(file)) },
      { ...trusted, instance: alternate }
    )
  )
}
for (const bad of ['../Helper', '/external']) refuse(() => verify({ ...io, link: () => bad }))
for (const replacement of [
  [],
  ['Current', 'Helper', 'Helper'],
  ['Current', '../Helper'],
  ['Current', 'Helper', 'Extra']
])
  refuse(() => verify({ ...io, list: f => (f === paths.helpers ? replacement : io.list(f)) }))
for (const key of [
  'shellSHA',
  'plistSHA',
  'attempt',
  'manifestSHA',
  'witnessSHA',
  'buildSHA',
  'tree',
  'commit',
  'bundleTreeSHA',
  'helperTreeSHA',
  'electronTreeSHA',
  'set'
])
  refuse(() => verify(io, { ...trusted, pins: { ...pins, [key]: sha('substitute') } }))
for (const key of ['temp', 'attempt', 'witnessSHA', 'members'])
  refuse(() => verify(io, { ...trusted, instance: { ...instance, [key]: undefined } }))
for (const key of Object.keys(records)) refuse(() => verify(io, trusted, { ...records, [key]: json({}) }))
for (const key of ['witness', 'manifest']) refuse(() => verify(io, { ...trusted, [key]: json({}) }))
refuse(() => verify({ ...io, recipe: () => Buffer.from('replacement') }))
for (const file of [paths.shell, paths.plist])
  refuse(() => verify({ ...io, read: f => (f === file ? Buffer.alloc(io.read(f).length) : io.read(f)) }))
for (const dir of [p.app, p.electron, paths.app])
  for (const index of [0, 1]) {
    const reader = {
      ...io,
      trees: d => io.trees(d).map((entry, i) => (d === dir && i === index ? measurement('different') : entry))
    }
    refuse(() => (dir === paths.app ? verify(reader) : verifyOriginals(reader)))
  }
for (const file of [p.exe, p.asar, p.node, p.platform + '/mac-package.json', p.platform + '/' + p.archive])
  refuse(() => verifyOriginals({ ...io, hash: f => (f === file ? sha('different') : io.hash(f)) }))
for (const file of [
  '/Volumes/x',
  '/Network/x',
  '/net/x',
  '//host/x',
  '/tmp/../tmp',
  '/tmp//a',
  '/tmp/a/',
  'relative'
])
  refuse(() => privatePaths(file, file + '/ag-capture-123456'))
for (const name of ['ag-capture-12345', 'ag-capture-1234567', 'other-123456', 'a/ag-capture-123456'])
  refuse(() => privatePaths(base, base + '/' + name))
for (const field of ['LSUIElement', 'LSBackgroundOnly'])
  refuse(() => backgroundConfig({ ...template, [field]: true }))
refuse(() => backgroundConfig({ ...template, CFBundleIdentifier: 'org.getag.desktop' }))
for (const bad of [
  [],
  ['--screen=mark'],
  ['--origin-screens=' + buildSHA],
  ['--origin-customer=' + sha('other')],
  [...args, '--voice']
])
  refuse(() => customerPlan(host, bad, screens, pins))
for (const env of [
  { AG_HEADLESS_SHELL: undefined },
  { AG_SCREEN_MAC_SHA256: undefined },
  { AG_SCREEN_PLIST_SHA256: undefined },
  { AG_SCREEN_BUILD_SHA256: sha('wrong') }
])
  refuse(() => customerPlan({ ...host, env: { ...host.env, ...env } }, args, screens, pins))
for (const bad of [{ platform: 'win32' }, { arch: 'x64' }])
  refuse(() => customerPlan({ ...host, ...bad }, args, screens, pins))
refuse(() => customerPlan(host, args, undefined, pins))
refuse(() => customerPlan(host, args, { ...screens, full: false }, pins))
refuse(() => customerPlan(host, args, screens, { ...pins, set: 'ordinary' }))

for (const bad of [
  g => g.finish(),
  g => g.before(rows[1]),
  g => g.after(rows[0], child, ok),
  g => g.before([...rows[0], '--voice']),
  g => {
    g.before(rows[0])
    g.before(rows[0])
  },
  g => {
    g.before(rows[0])
    g.after(rows[1], child, ok)
  }
]) {
  const g = groupChecks(rows, () => true)
  refuse(() => bad(g))
  refuse(() => g.before(rows[0]))
}
for (const failure of [
  undefined,
  {},
  { ...ok, status: 1 },
  { ...ok, signal: 'lost' },
  { ...ok, error: Error() }
]) {
  let count = 0
  const g = groupChecks(rows, () => (++count, true))
  g.before(rows[0])
  refuse(() => g.after(rows[0], child, failure))
  assert.equal(count, 2)
  refuse(() => g.before(rows[1]))
}
for (let fail = 0; fail < 22; fail++) {
  let next = 0
  const g = groupChecks(rows, () => next++ !== fail)
  refuse(() => {
    for (const row of rows) {
      g.before(row)
      g.after(row, child, ok)
    }
  })
  assert.equal(next, fail + 1)
  refuse(() => g.before(rows[0]))
}
assert.equal(screenChecks.flatMap(names).length, 122)
console.log(
  JSON.stringify({
    detachedOnly: true,
    groups: rows.length,
    frames: screenChecks.flatMap(screenFrames).length,
    plannedLaunches: screenChecks.reduce((n, row) => n + launchCount(row.name), 0),
    inspections,
    rejected
  })
)
