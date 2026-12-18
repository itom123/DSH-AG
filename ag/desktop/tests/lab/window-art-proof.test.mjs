// Only invented files in memory. Exercise the real origin predicates without
// calling a driver, touching a package, creating a child or writing to disk.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { iconSizes } from '../../scripts/brand-art.mjs'
import { digest, inputs, paths, sha } from '../../scripts/origin-inputs.mjs'
import { coverage, names, plan } from '../../scripts/origin-probe.mjs'
import { launchFor } from '../../scripts/qa-customer.mjs'
import { screenChecks } from '../../scripts/qa-screens.mjs'
import policy from './playwright-policy.cjs'
import { readWindowArt, replayWindowArt } from './window-art-proof.mjs'

const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n')
const ms = tick => 1600000000000 + tick
const at = tick => new Date(ms(tick)).toISOString()
const uuid = n => '00000000-1111-2222-3333-44444444444' + n
const row = screenChecks.find(r => r.name === 'appearance')
const first = 'window-art-light-small.png'
const receipt = 'screen-appearance.json'
const base = resolve('invented-export')
const held = resolve('invented-held')

function memory(t) {
  const files = new Map()
  let next = 0n
  const get = path => {
    assert.ok(files.has(path), 'Missing invented file ' + basename(path))
    return files.get(path)
  }
  const put = (path, bytes, tick = 0) => {
    const entry = { bytes, tick, ino: ++next, links: 1n }
    files.set(path, entry)
    return entry
  }
  const real = path => get(path).alias ?? path
  const mock = (key, fn) => t.mock.method(fs, key, fn)
  mock('realpathSync', real)
  t.mock.method(fs.realpathSync, 'native', real)
  mock('readFileSync', path => Buffer.from(get(path).bytes))
  mock('readdirSync', dir => [...files.keys()].filter(p => dirname(p) === dir).map(p => basename(p)))
  mock('lstatSync', (path, options) => {
    const { bytes, tick, ino, links } = get(path)
    const big = options?.bigint
    return {
      isFile: () => true,
      dev: 1n,
      ino,
      nlink: big ? links : Number(links),
      size: big ? BigInt(bytes.length) : bytes.length,
      mtimeMs: ms(tick),
      mtimeNs: BigInt(ms(tick)) * 1000000n
    }
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return { files, get, put }
}

function chunk(type, bytes) {
  const out = Buffer.alloc(12 + bytes.length)
  out.writeUInt32BE(bytes.length)
  out.write(type, 4)
  bytes.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}

function png(n, pixels, edit = () => {}) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(n)
  header.writeUInt32BE(n, 4)
  header.set([8, 6], 8)
  const stride = 4 * n
  const raw = Buffer.alloc(n * (stride + 1))
  for (let y = 0; y < n; y++) {
    const p = y * (stride + 1)
    raw[p] = y % 5
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x
      const left = x >= 4 ? pixels[i - 4] : 0
      const up = pixels[i - stride] ?? 0
      const corner = x >= 4 ? (pixels[i - stride - 4] ?? 0) : 0
      const distance = v => Math.abs(left + up - corner - v)
      const [nearest] = [left, up, corner].sort((a, b) => distance(a) - distance(b))
      raw[p + x + 1] = pixels[i] - [0, left, up, (left + up) >> 1, nearest][y % 5]
    }
  }
  const parts = [header, raw]
  edit(parts)
  const data = deflateSync(parts[1], { level: 0 })
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', data.subarray(0, 7)),
    chunk('IDAT', data.subarray(7)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// Asymmetric coloured pixels reveal swapped channels, flipped rows and
// unsampled substitutions. The sample locations mimic the held host contract.
function bitmap(n, dark) {
  const data = Buffer.alloc(n * n * 4)
  const pixel = (x, y, colour) => data.set([...colour, 255], (y * n + x) * 4)
  for (const x of [0.3, 0.7]) pixel(Math.floor(n * x), n / 2, Array(3).fill(dark ? 255 : 0))
  pixel(n / 2, n / 4, Array(3).fill(dark ? 0 : 255))
  pixel(2, 3, [41, 72, 116])
  return data
}

function ico(dark) {
  const dir = Buffer.alloc(6 + iconSizes.length * 16)
  dir.writeUInt16LE(1, 2)
  dir.writeUInt16LE(iconSizes.length, 4)
  let offset = dir.length
  const layers = iconSizes.map((n, i) => {
    const dib = Buffer.alloc(40 + 4 * n * n + Math.ceil(n / 32) * 4 * n)
    const entry = 6 + i * 16
    dir[entry] = dir[entry + 1] = n
    dir.writeUInt16LE(1, entry + 4)
    dir.writeUInt16LE(32, entry + 6)
    dir.writeUInt32LE(dib.length, entry + 8)
    dir.writeUInt32LE(offset, entry + 12)
    offset += dib.length
    dib.writeUInt32LE(40)
    dib.writeUInt32LE(n, 4)
    dib.writeUInt32LE(2 * n, 8)
    dib.writeUInt16LE(1, 12)
    dib.writeUInt16LE(32, 14)
    const pixels = bitmap(n, dark)
    for (let y = 0; y < n; y++) {
      const start = 40 + (n - 1 - y) * n * 4
      pixels.copy(dib, start, y * n * 4, (y + 1) * n * 4)
      for (let j = start; j < start + n * 4; j += 4) {
        const red = dib[j]
        dib[j] = dib[j + 2]
        dib[j + 2] = red
      }
    }
    return dib
  })
  return Buffer.concat([dir, ...layers])
}

function appearance(put, scratch) {
  const ink = dark => (dark ? 'rgb(255, 255, 255)' : 'rgb(0, 0, 0)')
  const records = {},
    shellFrames = {},
    signIns = [],
    loaders = []
  for (const [theme, dark] of [
    ['light', false],
    ['dark', true]
  ]) {
    const sample = { name: theme, mark: ink(dark), caption: ink(dark), paper: ink(!dark) }
    signIns.push({ ...sample, cover: ink(!dark), coverPaper: ink(dark) })
    loaders.push(sample)
    for (const key of [theme, theme + '-launch', 'shell-' + theme, 'follow-' + theme, 'system']) {
      const black = dark || key.startsWith('shell-')
      const icon = dark ? 'ag-dark.ico' : 'ag.ico'
      records[key] = {
        body: {
          theme: black ? 'dark' : 'light',
          paper: black ? '#000' : '#ffffff',
          phase: 'rest',
          visible: true,
          reduced: true,
          glyph: ink(black),
          hero: ink(black),
          word: ink(black)
        },
        front: { visible: true, paper: ink(!black), mark: ink(black), viewBox: '-8 -8 213.53 116' },
        host: {
          packaged: true,
          simulated: /^(shell|follow)-/.test(key),
          effective: black,
          integrated: dark,
          background: black ? '#000000' : '#ffffff',
          icon,
          about: black ? 'ag-dark.png' : 'ag.png',
          relaunch: { path: icon, index: 0, sameCommand: true, id: 'org.getag.desktop', title: 'AG_>' }
        }
      }
    }
    shellFrames[theme] = ['small', 'large'].map((label, i) => {
      const n = dark && i ? 20 : 16
      const bytes = png(n, bitmap(n, dark))
      put(join(scratch, 'window-art-' + theme + '-' + label + '.png'), bytes, 85 + 2 * Number(dark) + i)
      return {
        width: n,
        height: n,
        label,
        sha256: sha(bytes),
        plate: dark ? 0 : 255,
        a: dark ? 255 : 0,
        g: dark ? 255 : 0,
        cornerAlpha: 0
      }
    })
  }
  const widths = [670, 890, 990, 1024, 1120, 1180, 1250].map(requested => ({
    requested,
    overflow: 0,
    mark: true,
    last: 0,
    balance: null
  }))
  return { platform: 'win32', records, shellFrames, signIns, loaders, widths }
}

function fixture(t, full = false) {
  const { get, put, files } = memory(t)
  const set = full ? 'customer' : 'ordinary'
  const version = '1.2.3'
  const p = paths('win', version, base)
  const folder = full ? p.customerEvidence : p.evidence
  const scratch = join(base, 'desktop', full ? '.tmp-native-customer' : '.tmp-native')
  const strict = file => join(folder, file)
  const src = {}
  for (const key of inputs) src[key.includes('.') ? key : key + '/fixture'] = sha(key)
  for (const name of [
    'appearance-host.cjs',
    'appearance-inputs.json',
    'appearance-binding.cjs',
    'screen-launch.mjs',
    'screen-appearance.mjs'
  ]) {
    const file = 'desktop/tests/lab/' + name
    src[file] = sha(put(join(base, file), Buffer.from('invented ' + name)).bytes)
  }
  const guardSHA = sha(
    Buffer.concat(
      ['customer-hostnet.cjs', 'customer-hostnet-preload.mjs'].map(
        name => put(join(import.meta.dirname, name), Buffer.from(name)).bytes
      )
    )
  )
  const manifest = resolve('fixture-manifest.json')
  const source = { version, commit: 'a'.repeat(40), tree: 'b'.repeat(40) }
  const blobs = Object.fromEntries(Object.keys(src).map(k => [k, src[k].slice(0, 40)]))
  const manifestSHA = sha(put(manifest, json({ ...source, schema: 'ag-origin/1', files: blobs })).bytes)
  const win = { platform: 'win32', arch: 'x64' }
  const identity = {
    ...source,
    ...win,
    manifestSHA,
    task: 'package:win',
    harness: 'isolated development Electron',
    peers: 'synthetic local account and model fixtures',
    installedLauncher: false
  }
  const start = { ...identity, id: uuid(0), begin: at(0) }
  const artifacts = {}
  for (const key of ['asar', 'header', 'customer', 'review', 'node', 'executable', 'clients'])
    artifacts[key] = sha(key)
  for (const key of ['app', 'runtime', 'dist']) artifacts[key] = { tree: sha(key), count: 1, bytes: 1 }
  const build = {
    ...start,
    beginSHA: sha(put(strict('begin.json'), json(start)).bytes),
    end: at(10),
    exit: 0,
    writes: { asar: ms(5), review: ms(6) },
    files: src,
    artifacts
  }
  const buildSHA = sha(put(strict('build.json'), json(build)).bytes)
  const icons = {}
  for (const icon of ['ag.ico', 'ag-dark.ico']) {
    const bytes = ico(icon.includes('dark'))
    icons[icon] = sha(bytes)
    put(join(p.app, 'resources', icon), bytes)
    put(join(p.dist, 'main', icon), Buffer.from(bytes))
  }
  const runs = screenChecks.map(r => {
    for (const file of names(r)) put(strict(file), Buffer.from('other group'))
    return { ...plan(r, full), buildSHA, ...(full && { profileSHA: sha(r.name) }) }
  })
  const run = runs.find(r => r.name === row.name)
  const report = { ...win, name: row.name, calls: [], result: appearance(put, scratch) }
  const observations = []
  const launches = [1, 2, 3, 4].map(i => {
    const hosts = Number(i > 1)
    const consent = Number(i === 2)
    const main = {
      files: 1,
      view: hosts,
      fixture: consent * 4,
      callback: consent,
      ready: hosts,
      chat: 0,
      dials: consent
    }
    const host = hosts ? { init: 1, web: 1, inventory: 1, git: 'unavailable', chat: 0, dials: 0 } : null
    observations.push({
      packaged: true,
      exactPage: true,
      inspector: false,
      identity: 'AG Desktop',
      contained: true,
      isolated: true,
      mainSHA: artifacts.customer,
      nodeSHA: artifacts.node,
      graphApprovals: 0,
      traffic: { consent, callback: consent, exchanges: consent, refused: 0, chat: 0 }
    })
    return {
      bootstrap: sha('bootstrap'),
      entrySHA: artifacts.asar,
      at: at(40 + 10 * i),
      ...(full && { profileSHA: run.profileSHA }),
      shutdown: { code: 0, signal: null, drained: true, hosts },
      network: {
        screen: row.name,
        attempt: i,
        id: uuid(i),
        nodeSHA: artifacts.node,
        buildSHA,
        guardSHA,
        main,
        host,
        os: 'unverified'
      }
    }
  })
  if (full) {
    report.customer = {
      mode: run.mode,
      entry: run.entry,
      buildSHA,
      profileSHA: run.profileSHA,
      freshProfile: true,
      observations,
      requests: { capabilities: 1, token: 1, models: 1, usage: 1, chat: 0, refused: 0 }
    }
    run.runtime = artifacts.runtime
  }
  Object.assign(run, { ...win, shellSHA: policy.winShell, launches, begin: at(45), end: at(100), files: {} })
  const frame = png(16, bitmap(16, false))
  for (const file of names(row)) {
    const launch = launchFor(row.name, file)
    const tick = file === receipt ? 95 : 40 + launch * 10 + 1
    put(strict(file), frame, 110)
    run.files[file] = {
      written: at(tick),
      mtimeMs: ms(tick),
      size: frame.length,
      sha256: sha(frame),
      savedMs: ms(110),
      ...(full && { launch })
    }
  }
  const capture = {
    ...identity,
    runs,
    since: build.end,
    sourceDrift: [],
    buildSHA,
    begin: at(20),
    end: at(120),
    ...coverage(full)
  }
  const counts = { frames: 111, receipts: 11, ...coverage(full) }
  const proof = { set, manifestSHA, exportSHA: digest(src), buildSHA, icons }
  const pin = () => {
    const attempt = json(proof)
    return { base, set, manifest, attempt, attemptSHA: sha(attempt) }
  }
  function seal() {
    const bytes = json(report)
    put(strict(receipt), bytes, 110)
    put(join(scratch, receipt), bytes, 95)
    Object.assign(run.files[receipt], { size: bytes.length, sha256: sha(bytes) })
    const original = structuredClone(run)
    for (const file of Object.values(original.files)) delete file.savedMs
    put(join(scratch, 'origin-appearance.json'), json(original))
    const seal = sha(put(strict('source.json'), json(capture)).bytes)
    const { begin, end } = capture
    proof.capture = { exit: 0, result: { key: 'win', seal, begin, end, ...counts } }
    proof.verify = { exit: 0, result: { verified: seal, ...counts } }
    return pin()
  }
  const original = seal()
  return { files, get, put, p, scratch, strict, proof, run, report, pin, seal, original }
}

for (const full of [false, true]) {
  test('independent read and replay after scratch retirement, customer = ' + full, t => {
    const f = fixture(t, full)
    const { inventory, images } = readWindowArt(f.original)
    assert.deepEqual(
      [...images.keys()],
      [first, 'window-art-light-large.png', 'window-art-dark-small.png', 'window-art-dark-large.png']
    )
    const pin = sha(inventory)
    for (const [name, bytes] of images) f.put(join(held, name), bytes, 999)
    for (const name of f.files.keys()) if (dirname(name) === f.scratch) f.files.delete(name)
    f.put(join(held, 'window-art.json'), inventory)
    const result = replayWindowArt(f.original, held, pin)
    assert.equal(result.launchId, uuid(4))
    assert.equal(result.entrySHA, sha('asar'))
    assert.equal(result.profileSHA, full ? sha('appearance') : undefined)
    assert.equal(result.frames[0].sha256, result.frames[1].sha256)
    assert.deepEqual(
      result.frames.map(v => v.width),
      [16, 16, 16, 20]
    )
    assert.equal(result.frames[3].rgbaSHA, sha(bitmap(20, true)))
    assert.throws(() => replayWindowArt(f.original, held, sha('wrong pin')))
    f.run.launches[3].network.id = uuid(5)
    const next = f.seal()
    assert.throws(() => replayWindowArt(next, held, pin), /Different retained attempt/)
    f.run.launches[3].network.id = uuid(4)
    f.seal()
    const changed = JSON.parse(inventory)
    changed.frames[0].size++
    const retained = f.get(join(held, 'window-art.json'))
    retained.bytes = json(changed)
    assert.throws(() => replayWindowArt(f.original, held, sha(retained.bytes)), /Different retained/)
    retained.bytes = inventory
    f.get(join(held, first)).bytes[42] ^= 1
    assert.throws(() => replayWindowArt(f.original, held, pin), /Scratch PNG digest/)
  })
}

test('a row, package, origin listing or valid-looking metadata cannot replace four distinct originals', t => {
  const f = fixture(t)
  const file = join(f.scratch, first)
  const check = () => readWindowArt(f.original)
  const bad = f.get(file)
  const original = { ...bad }
  for (const change of [
    { alias: 'other' },
    { links: 2n },
    { ino: f.get(join(f.scratch, 'window-art-light-large.png')).ino },
    { tick: 78 },
    { tick: 99 },
    { bytes: Buffer.alloc(384 * 1024 + 1) },
    { bytes: Buffer.from('old') }
  ]) {
    Object.assign(bad, change)
    assert.throws(check)
    delete bad.alias
    Object.assign(bad, original)
  }
  f.put(f.strict(first), bad.bytes)
  assert.throws(check, /Wrong strict directory/)
  f.files.delete(f.strict(first))
  f.put(join(f.scratch, 'window-art-extra.png'), bad.bytes)
  assert.throws(check)
  f.files.delete(join(f.scratch, 'window-art-extra.png'))
  f.files.delete(file)
  assert.throws(check)
  f.files.set(file, bad)
  const scratch = f.get(join(f.scratch, receipt))
  scratch.bytes = Buffer.from('foreign')
  assert.throws(check, /Scratch receipt drift/)
  scratch.bytes = f.get(f.strict(receipt)).bytes
  f.get(join(f.scratch, 'origin-appearance.json')).bytes = json({ name: 'appearance' })
  assert.throws(check, /Scratch run drift/)
})

test('capture and verify must succeed for this seal, export, set and build', t => {
  const f = fixture(t)
  assert.throws(() => readWindowArt({ ...f.original, set: 'customer' }))
  assert.throws(() => readWindowArt({ ...f.original, attemptSHA: sha('other') }))
  const wrong = sha('other')
  for (const [object, key, value] of [
    [f.proof, 'manifestSHA', wrong],
    [f.proof, 'exportSHA', wrong],
    [f.proof, 'buildSHA', wrong],
    [f.proof.capture, 'exit', 1],
    [f.proof.verify, 'exit', 1],
    [f.proof.capture.result, 'key', 'mac'],
    [f.proof.capture.result, 'end', at(115)],
    [f.proof.verify.result, 'verified', wrong],
    [f.proof.verify.result, 'allCustomer', true],
    [f.proof.icons, 'ag.ico', f.proof.icons['ag-dark.ico']]
  ]) {
    const previous = object[key]
    object[key] = value
    assert.throws(() => readWindowArt(f.pin()))
    object[key] = previous
  }
  f.get(join(base, 'desktop/tests/lab/appearance-host.cjs')).bytes[0] ^= 1
  assert.throws(() => readWindowArt(f.original), /Observer drift/)
})

test('the ASAR row must close four owned launches in order under the pinned shell and profile', t => {
  const f = fixture(t, true)
  const fourth = f.run.launches[3]
  const { shellFrames } = f.report.result
  const wrong = sha('other')
  for (const [object, key, value] of [
    [f.run, 'shellSHA', wrong],
    [f.run, 'entry', 'dist/main/review.mjs'],
    [fourth, 'entrySHA', sha('review')],
    [fourth, 'bootstrap', wrong],
    [fourth, 'profileSHA', wrong],
    [fourth.network, 'attempt', 3],
    [fourth.shutdown, 'drained', false],
    [fourth.shutdown, 'hosts', 0],
    [f.run.files[receipt], 'launch', 3],
    [f.report.customer, 'freshProfile', false],
    [f.report.customer, 'profileSHA', wrong],
    [f.report.result.records['shell-light'].host, 'icon', 'ag-dark.ico'],
    [f.report.result.records['shell-dark'].body, 'theme', 'light'],
    [shellFrames.light[0], 'label', 'large'],
    [shellFrames.dark[0], 'sha256', shellFrames.light[0].sha256],
    [shellFrames.light[0], 'plate', 220],
    [shellFrames.dark[0], 'g', 160],
    [f.report.result, 'shellFrames', { dark: shellFrames.dark, light: shellFrames.light }]
  ]) {
    const previous = object[key]
    object[key] = value
    assert.throws(() => readWindowArt(f.seal()))
    object[key] = previous
  }
  readWindowArt(f.seal())
})

test('fresh hashes cannot hide malformed PNGs, false readbacks or unsampled pixel changes', t => {
  const f = fixture(t)
  const file = f.get(join(f.scratch, first))
  const sample = f.report.result.shellFrames.light[0]
  function reject(bytes, error) {
    file.bytes = bytes
    sample.sha256 = sha(bytes)
    assert.throws(() => readWindowArt(f.seal()), error)
  }
  const pixels = bitmap(16, false)
  const good = file.bytes
  const corrupt = Buffer.from(good)
  corrupt[42] ^= 1
  reject(corrupt, /PNG checksum/)
  reject(good.subarray(0, -12), /PNG end/)
  reject(Buffer.concat([good, Buffer.of(0)]), /trailing PNG/)
  reject(png(20, bitmap(20, false)), /PNG dimensions/)
  reject(
    png(16, pixels, ([header]) => (header[12] = 1)),
    /RGBA8/
  )
  reject(
    png(16, pixels, ([, raw]) => (raw[0] = 5)),
    /filter/
  )
  reject(
    png(16, pixels, parts => (parts[1] = Buffer.alloc(2000))),
    /longer|larger|size/i
  )
  for (const [index, error] of [
    [3, /Corner alpha/],
    [(4 * 16 + 8) * 4, /Plate/],
    [(8 * 16 + 4) * 4, /A glyph/],
    [(8 * 16 + 11) * 4, /G glyph/],
    [(8 * 16 + 11) * 4 + 3, /Invisible/],
    [(3 * 16 + 2) * 4 + 2, /ICO colour/],
    [(3 * 16 + 2) * 4 + 3, /ICO alpha/]
  ]) {
    const changed = Buffer.from(pixels)
    changed[index] ^= 255
    reject(png(16, changed), error)
  }
})

test('compare decoded pixels to the packaged layer with the existing two-level tolerance', t => {
  const f = fixture(t)
  const patch = bitmap(16, false)
  const pixel = (3 * 16 + 2) * 4
  const read = () => {
    const bytes = png(16, patch)
    f.get(join(f.scratch, first)).bytes = bytes
    f.report.result.shellFrames.light[0].sha256 = sha(bytes)
    return readWindowArt(f.seal())
  }
  patch[pixel] += 2
  patch[pixel + 3] -= 2
  patch[0] = 255 // invisible colour under a fully transparent corner
  read()
  patch[pixel]++
  assert.throws(read, /ICO colour/)
  patch[pixel]--
  patch[pixel + 3]--
  assert.throws(read, /ICO alpha/)
})

test('ICO directory, selected DIB, independent hash and packaged/dist copies agree', t => {
  const f = fixture(t)
  const app = f.get(join(f.p.app, 'resources', 'ag.ico'))
  const dist = f.get(join(f.p.dist, 'main', 'ag.ico'))
  const good = app.bytes
  app.bytes = Buffer.from(good)
  app.bytes[300] ^= 1
  assert.throws(() => readWindowArt(f.original), /Wrong packaged ICO/)
  f.proof.icons['ag.ico'] = sha(app.bytes)
  assert.throws(() => readWindowArt(f.pin()), /differs from dist/)
  const layer = good.readUInt32LE(18)
  for (const offset of [0, 4, 6, 18, layer + 8, layer + 14, layer + 16]) {
    app.bytes = dist.bytes = Buffer.from(good)
    app.bytes[offset] ^= 1
    f.proof.icons['ag.ico'] = sha(app.bytes)
    assert.throws(() => readWindowArt(f.pin()), /ICO/)
  }
  app.bytes = dist.bytes = f.get(join(f.p.app, 'resources', 'ag-dark.ico')).bytes
  f.proof.icons['ag.ico'] = sha(app.bytes)
  assert.throws(() => readWindowArt(f.pin()), /ICO colour/)
})
