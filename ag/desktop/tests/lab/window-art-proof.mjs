// Read-only supplement to the successful Windows origin commands. Never called
// by capture, and never adds a file to either strict evidence directory.
import assert from 'node:assert/strict'
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { digest, hashPattern, manifestAt, paths, sha } from '../../scripts/origin-inputs.mjs'
import { coverage, names } from '../../scripts/origin-probe.mjs'
import { customerScratch } from '../../scripts/qa-customer.mjs'
import { checkBuild, checkRoster, checkRun } from '../../scripts/qa-origin.mjs'
import { screenChecks } from '../../scripts/qa-screens.mjs'
import { checkPixels, iconLayers } from './window-art-pixels.mjs'

const row = screenChecks.find(r => r.name === 'appearance')
const receipt = names(row).at(-1)
const themes = { light: 'ag.ico', dark: 'ag-dark.ico' }
const samples = Object.keys(themes).flatMap(theme =>
  ['small', 'large'].map((label, index) => ({
    theme,
    index,
    file: 'window-art-' + theme + '-' + label + '.png'
  }))
)
const inventoryName = 'window-art.json'
const json = value => Buffer.from(JSON.stringify(value, null, 2) + '\n')

function stat(file) {
  const s = lstatSync(file, { bigint: true })
  assert.ok(s.isFile() && s.nlink === 1n && s.ino > 0n, 'Expected single-link evidence')
  assert.ok(realpathSync(file) === file && realpathSync.native(file) === file, 'Aliased evidence')
  return s
}

function read(file, max = 16 * 1024 * 1024) {
  const before = stat(file)
  assert.ok(before.size > 0n && before.size <= max, 'Invalid evidence length')
  const bytes = readFileSync(file)
  const after = stat(file)
  assert.ok(
    before.dev === after.dev &&
      before.ino === after.ino &&
      before.mtimeNs === after.mtimeNs &&
      before.size === after.size &&
      after.size === BigInt(bytes.length),
    'Evidence changed during read'
  )
  return { bytes, id: after.dev + ':' + after.ino, mtimeMs: Number(after.mtimeNs) / 1e6 }
}

function pinned(bytes, pin) {
  assert.match(pin, hashPattern)
  assert.ok(Buffer.isBuffer(bytes) && sha(bytes) === pin, 'Unmatched external digest')
  return JSON.parse(bytes)
}

function time(value) {
  const ms = Date.parse(value)
  assert.ok(ms <= Date.now() && new Date(ms).toISOString() === value, 'Invalid origin time')
  return ms
}

function artwork(base, p, build, icons) {
  const observer = {}
  for (const name of [
    'appearance-host.cjs',
    'appearance-inputs.json',
    'appearance-binding.cjs',
    'screen-launch.mjs',
    'screen-appearance.mjs'
  ]) {
    const file = 'desktop/tests/lab/' + name
    observer[name] = sha(read(join(base, file)).bytes)
    assert.equal(observer[name], build.files[file], 'Observer drift')
  }
  const layers = {}
  assert.deepEqual(Object.keys(icons).sort(), Object.values(themes).sort())
  for (const [theme, icon] of Object.entries(themes)) {
    const { bytes } = read(join(p.app, 'resources', icon), 1024 * 1024)
    assert.equal(sha(bytes), icons[icon], 'Wrong packaged ICO')
    assert.ok(bytes.equals(read(join(p.dist, 'main', icon), 1024 * 1024).bytes), 'ICO differs from dist')
    layers[theme] = iconLayers(bytes)
  }
  return { observer, layers }
}

// Trust comes from separate custody of the successful command outputs and
// their pins. There is no success bit or independent ICO digest in source.json.
function origin({ base, set, manifest, attempt, attemptSHA }) {
  const proof = pinned(attempt, attemptSHA)
  assert.ok(['ordinary', 'customer'].includes(set) && proof.set === set, 'Wrong origin set')
  const full = set === 'customer'
  const { manifestSHA, exportSHA, buildSHA, icons, capture, verify } = proof
  assert.deepEqual([capture.exit, verify.exit], [0, 0], 'Unsuccessful origin attempt')
  const { seal, begin, end } = capture.result
  const counts = { frames: 111, receipts: 11, ...coverage(full) }
  assert.deepEqual(capture.result, { seal, key: 'win', begin, end, ...counts })
  assert.deepEqual(verify.result, { verified: seal, ...counts })
  stat(manifest)
  const input = manifestAt(manifest, manifestSHA)
  const p = paths('win', input.version, base)
  const folder = full ? p.customerEvidence : p.evidence
  const roster = ['begin.json', 'build.json', 'source.json', ...screenChecks.flatMap(names)]
  assert.deepEqual(readdirSync(folder).sort(), roster.sort(), 'Wrong strict directory')
  for (const file of roster) stat(join(folder, file))
  const record = (file, pin) => pinned(read(join(folder, file)).bytes, pin)
  const build = record('build.json', buildSHA)
  const built = checkBuild(build, input, manifestSHA, 'win')
  assert.equal(digest(build.files), exportSHA, 'Wrong export')
  // checkBuild already authenticated the Windows target and source fields.
  const { id, commit, tree, version, platform, arch, task, harness, peers, installedLauncher } = build
  const identity = {
    commit,
    tree,
    version,
    manifestSHA,
    platform,
    arch,
    task,
    harness,
    peers,
    installedLauncher
  }
  assert.deepEqual(record('begin.json', build.beginSHA), { ...identity, id, begin: build.begin })
  const source = record('source.json', seal)
  checkRoster(source, full)
  for (const [key, value] of Object.entries(identity)) assert.deepEqual(source[key], value)
  assert.deepEqual(
    [source.buildSHA, source.begin, source.end, source.since, source.sourceDrift],
    [buildSHA, begin, end, build.end, []]
  )
  assert.ok(built <= time(begin) && time(begin) < time(end))
  const run = source.runs.find(r => r.name === row.name)
  const until = time(end)
  const finished = checkRun(row, run, {
    key: 'win',
    build,
    buildSHA,
    folder,
    full,
    after: time(begin),
    until,
    pngs: new Map()
  })
  assert.ok(finished <= until)
  if (!full) {
    assert.equal(run.profileSHA, undefined)
    for (const launch of run.launches) assert.equal(launch.profileSHA, undefined)
    for (const file of Object.values(run.files)) assert.equal(file.launch, undefined)
  }
  const rowSHA = run.files[receipt].sha256
  const report = pinned(read(join(folder, receipt)).bytes, rowSHA)
  const { shellFrames } = report.result
  assert.deepEqual(Object.keys(shellFrames), Object.keys(themes))
  const { observer, layers } = artwork(base, p, build, icons)
  const fourth = run.launches[3]
  const binding = {
    set,
    attemptSHA,
    manifestSHA,
    exportSHA,
    commit,
    tree,
    buildSHA,
    id,
    seal,
    begin,
    end,
    observer,
    icons,
    rowSHA,
    group: row.name,
    launch: 4,
    launchId: fourth.network.id,
    at: fourth.at,
    bootstrap: fourth.bootstrap,
    shellSHA: run.shellSHA,
    entry: run.entry,
    entrySHA: fourth.entrySHA,
    ...(full && { profileSHA: run.profileSHA })
  }
  const scratch = join(base, 'desktop', full ? customerScratch : '.tmp-native')
  return { binding, run, layers, shellFrames, scratch }
}

function inspect(options, held) {
  const { binding, run, layers, shellFrames, scratch } = origin(options)
  const folder = held ? held.folder : scratch
  const files = samples.map(s => s.file)
  const entries = readdirSync(folder)
  let saved
  if (held) {
    assert.deepEqual(entries.sort(), [...files, inventoryName].sort(), 'Wrong retained files')
    saved = pinned(read(join(folder, inventoryName)).bytes, held.inventorySHA)
  } else {
    assert.deepEqual(entries.filter(name => /^window-art-/i.test(name)).sort(), files.sort())
    // Publication adds savedMs only to the sealed run, never to its scratch original.
    const original = structuredClone(run)
    for (const witness of Object.values(original.files)) delete witness.savedMs
    assert.ok(read(join(folder, 'origin-appearance.json')).bytes.equals(json(original)), 'Scratch run drift')
    assert.equal(sha(read(join(folder, receipt)).bytes), binding.rowSHA, 'Scratch receipt drift')
  }
  const images = new Map()
  const ids = new Set()
  let earliest = Math.max(time(binding.at), time(run.files['en-screen-appearance-loading-dark.png'].written))
  const latest = time(run.files[receipt].written)
  const frames = []
  for (const { theme, index, file } of samples) {
    const image = read(join(folder, file), 384 * 1024)
    assert.ok(!ids.has(image.id), 'Reused scratch file')
    ids.add(image.id)
    // A retained copy has a new mtime. Only the independently pinned original
    // time can be compared to the fourth launch and the subsequent row write.
    const mtimeMs = held ? saved.frames[frames.length].mtimeMs : image.mtimeMs
    assert.ok(Number.isFinite(mtimeMs) && mtimeMs >= earliest - 2 && mtimeMs <= latest + 2, 'Icon time')
    earliest = Math.max(earliest, mtimeMs)
    const sample = shellFrames[theme][index]
    const rgbaSHA = checkPixels(image.bytes, sample, layers[theme])
    assert.ok(!frames.some(f => f.theme !== theme && f.rgbaSHA === rgbaSHA), 'Reused theme pixels')
    const { label, width, height, plate, a, g, cornerAlpha, sha256 } = sample
    frames.push({
      file,
      theme,
      icon: themes[theme],
      label,
      width,
      height,
      plate,
      a,
      g,
      cornerAlpha,
      sha256,
      rgbaSHA,
      size: image.bytes.length,
      mtimeMs
    })
    images.set(file, image.bytes)
  }
  const inventory = json({ ...binding, frames })
  if (held) assert.equal(sha(inventory), held.inventorySHA, 'Different retained attempt or inventory')
  return { inventory, images }
}

export function readWindowArt(options) {
  return inspect(options)
}

export function replayWindowArt(options, folder, inventorySHA) {
  return JSON.parse(inspect(options, { folder, inventorySHA }).inventory)
}
