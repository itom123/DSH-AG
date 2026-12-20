// Offline adversarial fixtures only. No packaging, SDK, browser or Electron.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  realpathSync,
  existsSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import { syntheticApprovals } from './strike-a4-synthetic.ts'

const load = (name: string) => import(new URL('../scripts/' + name + '.mjs', import.meta.url).href)
const privateQaAvailable = existsSync(new URL('../scripts/qa-origin.mjs', import.meta.url))
const register = privateQaAvailable
  ? test
  : (name: string, _optionsOrFn: unknown, _fn?: unknown) =>
      test(name, { skip: 'private QA origin module not in public export' }, () => {})
const { save, pinned, sha, sources, inputs, paths, measure, trees, macTransfer, manifestAt } =
  await load('origin-inputs')
const qaOrigin = privateQaAvailable ? await load('qa-origin') : {}
const { checkBuild, checkRun, checkArtifacts } = qaOrigin
const { commands, reviewOnly, inspectLaunch, names, observeWrites, plan, now } = await load('origin-probe')
const { screenChecks } = await load('qa-screens')
const approvals = screenChecks.find((r: any) => r.name === 'approvals')
const fixture = syntheticApprovals()
const version = fixture.result.env.version
const stamp = (ms: number) => new Date(ms).toISOString()
const pin = sha('manifest')
const buildSHA = sha('build')
const manifest = {
  schema: 'ag-origin/1',
  version,
  commit: 'a'.repeat(40),
  tree: 'c'.repeat(40),
  files: { 'desktop/package.json': 'b'.repeat(40) }
}

function folder(t: TestContext) {
  const base = realpathSync(tmpdir())
  const dir = mkdtempDisposableSync(join(base, 'ag-origin-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(dir.path)), base)
    dir.remove()
  })
  return dir.path
}
function write(path: string, value: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value)
}
function blob(data: string) {
  return createHash('sha1')
    .update('blob ' + Buffer.byteLength(data) + '\0' + data)
    .digest('hex')
}

register('no Git required in export; verify raw bytes, canonical blobs, exact set and independent manifest pin', t => {
  const base = folder(t)
  const files: Record<string, string> = {}
  for (const prefix of inputs) {
    const name = prefix.endsWith('.png') || prefix.endsWith('.vue') ? prefix : prefix + '/a.css'
    write(join(base, name), 'one\ntwo\n')
    files[name] = blob('one\ntwo\n')
  }
  const file = join(base, 'pin.json')
  const expected = save(file, { ...manifest, files })
  const m = manifestAt(file, expected)
  const lf = sources(base, m)
  const css = 'frontend/src/styles/a.css'
  write(join(base, css), 'one\r\ntwo\r\n')
  assert.notEqual(sources(base, m)[css], lf[css])
  write(join(base, css), 'one\r\ntwo\n')
  assert.throws(() => sources(base, m), /differs from Git blob/)
  write(join(base, css), 'one\ntwo\n')
  write(join(base, 'desktop/a.css'), 'one\nTWO\n')
  assert.throws(() => sources(base, m), /differs from Git blob/)
  write(join(base, 'desktop/a.css'), 'one\ntwo\n')
  write(join(base, 'desktop/src/shadow.ts'), 'extra')
  assert.throws(() => sources(base, m), /Unexpected source/)
  write(file, JSON.stringify({ ...m, files: {} }))
  assert.throws(() => manifestAt(file, expected), /Wrong SHA-256/)
})

function fakeApp(base: string, key: string) {
  const p = paths(key, version, base)
  const main = 'https://api.getag.org'
  const entry = { name: 'ag-desktop', version, main: 'main/index.mjs' }
  // Tiny stub of the reader API only. The real file and tree digests still run.
  const reader = {
    uncache() {},
    extractFile: (_: string, file: string) =>
      Buffer.from(file === 'package.json' ? JSON.stringify(entry) : main),
    getRawHeader: () => ({ headerString: 'header' })
  }
  const nested = join(p.runtime, 'node_modules/nested/lib/client.js')
  for (const path of [p.asar, p.exe, p.node, nested, join(p.dist, 'main/review.mjs')]) write(path, 'original')
  for (const pkg of ['permission-presets', 'commands', 'primitives'])
    write(join(p.runtime, 'node_modules/@deepseek-ai/dsh-client-ui-' + pkg + '/lib/client.js'), pkg)
  write(join(p.dist, entry.main), main)
  if (key === 'mac') {
    write(join(p.platform, p.archive), 'zip')
    save(join(p.platform, 'mac-package.json'), {
      ...trees(p.app)[0],
      version,
      arch: 'arm64',
      reopened: true,
      archive: p.archive,
      executable: sha('original'),
      main: sha(main),
      asarHash: sha('header')
    })
  }
  const read = () => measure(p, key, version, reader)
  return { p, nested, read, entry }
}

for (const key of ['win', 'mac']) {
  register(key + ' binds ASAR, nested runtime bytes, executable, main and review', t => {
    const { p, nested, read, entry } = fakeApp(folder(t), key)
    const build = { artifacts: read() }
    checkArtifacts(build, read())
    for (const path of [p.asar, nested, p.exe, p.node, join(p.dist, 'main/review.mjs')]) {
      write(path, 'mutated!')
      assert.throws(() => checkArtifacts(build, read()), /Artifact drift|Mac package/)
      write(path, 'original')
    }
    checkArtifacts(build, read())
    entry.name = 'ag-desktop-review'
    assert.throws(read)
  })
}

register('Mac transfer rechecks package record and actual archive bytes', t => {
  const { p, read } = fakeApp(folder(t), 'mac')
  const artifacts = read()
  const replay = () => assert.deepEqual(macTransfer(p, version, artifacts), artifacts.transfer)
  replay()
  write(join(p.platform, p.archive), 'old')
  assert.throws(replay)
  write(join(p.platform, p.archive), 'zip')
  write(join(p.platform, 'mac-package.json'), '{}')
  assert.throws(replay, /Mac package/)
})

register('build cannot change tree, source set, times, host, recorded exit or entry', t => {
  const start = Date.now() - 20000
  const build = {
    ...manifest,
    files: { 'desktop/package.json': sha('package') },
    manifestSHA: pin,
    id: randomUUID(),
    task: 'package:win',
    platform: 'win32',
    arch: 'x64',
    exit: 0,
    harness: 'isolated development Electron',
    peers: 'synthetic local account and model fixtures',
    installedLauncher: false,
    begin: stamp(start),
    end: stamp(start + 5000),
    writes: { asar: start + 4000, review: start + 2000 },
    artifacts: fakeApp(folder(t), 'win').read()
  }
  const check = (delta: object) => checkBuild({ ...build, ...delta }, manifest, pin, 'win')
  check({})
  for (const delta of [
    { tree: 'f'.repeat(40) },
    { files: {} },
    { begin: build.end },
    { end: stamp(Date.now() + 60000) },
    { writes: { ...build.writes, asar: start - 800 } },
    { arch: 'arm64' },
    { exit: 1 },
    { artifacts: { ...build.artifacts, customer: build.artifacts.review } }
  ])
    assert.throws(() => check(delta))
  const path = join(folder(t), 'build.json')
  const seal = save(path, build)
  assert.deepEqual(pinned(path, seal), build)
  write(path, JSON.stringify({ ...build, begin: stamp(start - 1) }))
  assert.throws(() => pinned(path, seal), /Wrong SHA-256/)
})

register('exactly four customer probes; seven explicit review-only groups; no wrong entry, runtime or shell', t => {
  assert.deepEqual(reviewOnly, [
    'lifecycle',
    'automatic',
    'disconnected',
    'graph',
    'status',
    'branding',
    'models'
  ])
  const rows = commands(buildSHA)
  assert.equal(rows.length, 11)
  assert.equal(rows.filter((r: string[]) => r.includes('--asar')).length, 4)
  assert.deepEqual(plan(approvals).args, [
    '--english',
    '--customer',
    '--asar',
    '--frame-scale=1',
    '--screen=approvals'
  ])
  const base = folder(t)
  const p = paths('win', version, base)
  const main = join(base, 'main.cjs')
  const launch = { executablePath: 'test-shell', args: [main], env: {} }
  const url = pathToFileURL(join(p.asar, 'main/index.mjs')).href
  const script =
    "if(true){\n  Object.defineProperty(process,'resourcesPath',{value:" +
    JSON.stringify(dirname(p.runtime)) +
    '})\n}\nconst productionEntry=true\n' +
    'import(process.env.AG_TEST_BEFORE_NAME?null:' +
    JSON.stringify(url) +
    ')\n'
  write(main, script)
  assert.equal(inspectLaunch(launch, p, true, 'test-shell'), sha(script))
  assert.throws(() => inspectLaunch(launch, p, true, 'other'))
  assert.throws(() => inspectLaunch(launch, p, false, 'test-shell'))
  for (const wrong of [
    script.replace('index.mjs', 'review.mjs'),
    script.replace('if(true)', 'if(false)'),
    script.replace('productionEntry=true', 'productionEntry=false')
  ]) {
    write(main, wrong)
    assert.throws(() => inspectLaunch(launch, p, true, 'test-shell'))
  }
})

function chunk(tag: string, data: Buffer) {
  const bytes = Buffer.concat([Buffer.from(tag), data])
  const result = Buffer.alloc(bytes.length + 8)
  result.writeUInt32BE(data.length)
  bytes.copy(result, 4)
  result.writeUInt32BE(crc32(bytes), 4 + bytes.length)
  return result
}
const header = Buffer.alloc(13)
header.writeUInt32BE(1250)
header.writeUInt32BE(769, 4)
header.set([8, 2], 8)
const pixels = deflateSync(Buffer.alloc(769 * (1 + 1250 * 3)))
function frame(id: number) {
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from('id\0' + String(id).padStart(2, '0'))),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0))
  ])
}

register('old files, silent copies and repeated writes cannot acquire a witness', async t => {
  const base = folder(t)
  const file = join(base, 'old.png')
  write(file, frame(1))
  await assert.rejects(
    observeWrites(base, ['old.png'], async () => {}),
    /Pre-existing/
  )
  const initial = writeFile
  await assert.rejects(
    observeWrites(base, ['copy.png'], async () => copyFileSync(file, join(base, 'copy.png'))),
    /Missing write witness/
  )
  await assert.rejects(
    observeWrites(base, ['repeat.png'], async () => {
      await writeFile(join(base, 'repeat.png'), frame(1))
      await writeFile(join(base, 'repeat.png'), frame(2))
    }),
    /Repeated output/
  )
  assert.equal(writeFile, initial)
})

register('approval gate and write witnesses reject stale, swapped, copied or relabelled captures', async t => {
  const base = folder(t),
    out = folder(t)
  const allowed = names(approvals)
  const [one, two] = allowed
  const receipt = allowed.at(-1)
  const start = Date.now() - 4000
  const files = await observeWrites(base, allowed, async () => {
    for (const [i, file] of allowed.entries())
      await writeFile(join(base, file), file === receipt ? JSON.stringify(fixture) : frame(i))
  })
  const build = {
    version,
    artifacts: { node: sha('node'), asar: sha('asar'), clients: fixture.result.env.clientsSHA256 }
  }
  const guardSHA = sha(
    Buffer.concat(
      ['customer-hostnet.cjs', 'customer-hostnet-preload.mjs'].map(file =>
        readFileSync(join(import.meta.dirname, 'lab', file))
      )
    )
  )
  const receiptFor = (n: number) => ({
    screen: 'approvals',
    attempt: n + 1,
    id: '12345678-1234-1234-1234-12345678901' + n,
    buildSHA,
    nodeSHA: build.artifacts.node,
    guardSHA,
    os: 'unverified',
    main: { files: 1, view: n, fixture: n * 4, callback: n, ready: n, chat: 0, dials: n },
    host: n ? { init: 1, web: 1, inventory: 1, git: 'unavailable', chat: 0, dials: 0 } : null
  })
  const shutdown = { code: 0, signal: null, drained: true, hosts: 0 }
  const launch = {
    bootstrap: sha('boot'),
    entrySHA: build.artifacts.asar,
    at: stamp(start + 2),
    shutdown,
    network: receiptFor(0)
  }
  const second = { ...launch, shutdown: { ...shutdown, hosts: 1 }, network: receiptFor(1) }
  const record = {
    ...plan(approvals),
    buildSHA,
    platform: 'win32',
    arch: 'x64',
    shellSHA: 'ec4ab5bd768c11b5aa5768faabe122ccd007ebb17718c8280cff4b5c608bbe7e',
    begin: stamp(start),
    end: now(),
    launches: [launch, second],
    files
  }
  const context = { key: 'win', build, buildSHA, after: start - 100 }
  checkRun(approvals, record, { ...context, folder: base, pngs: new Map(), publish: out })
  const replay = (delta = {}, pngs = new Map()) =>
    checkRun(approvals, { ...record, ...delta }, { ...context, folder: out, pngs, until: Date.now() })
  replay()
  for (const change of [
    { begin: stamp(start - 500) },
    { shellSHA: sha('other shell') },
    { plistSHA: sha('foreign plist') },
    { entry: 'dist/main/review.mjs' },
    { args: ['--screen=approvals'] },
    { launches: [] },
    { launches: [launch, { ...second, entrySHA: sha('other') }] },
    { launches: [launch, { ...second, network: undefined }] },
    { launches: [launch, { ...second, network: launch.network }] },
    { launches: [launch, { ...second, shutdown: undefined }] },
    { launches: [launch, { ...second, shutdown: { ...second.shutdown, code: 1 } }] },
    { launches: [launch, { ...second, shutdown: { ...second.shutdown, drained: false } }] },
    { launches: [launch, launch] },
    { platform: 'darwin' },
    { buildSHA: sha('other') },
    { files: {} },
    { files: { ...files, [receipt]: { ...files[receipt], written: stamp(start - 1000) } } },
    { files: { ...files, [one]: { ...files[one], mtimeMs: start - 1000 } } }
  ])
    assert.throws(() => replay(change))
  assert.throws(() => replay({}, new Map([[files[one].sha256, 'mac']])), /Cross-host PNG copy/)
  const a = join(out, one),
    b = join(out, two)
  utimesSync(a, 1, 1)
  assert.throws(() => replay(), /Changed evidence time/)
  copyFileSync(b, a)
  assert.throws(() => replay(), /Changed capture/)
  write(b, frame(0))
  assert.throws(() => replay(), /Changed capture/)
  write(join(base, receipt), JSON.stringify({ ...fixture, arch: 'x32' }))
  assert.throws(
    () => checkRun(approvals, record, { ...context, folder: base, pngs: new Map(), publish: folder(t) }),
    /Changed capture/
  )
})
