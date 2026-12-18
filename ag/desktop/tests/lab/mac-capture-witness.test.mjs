// Run directly with node. One process, no actual bundle, signer or screen.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { inputs, sha } from '../../scripts/origin-inputs.mjs'
import { coverage, names, plan } from '../../scripts/origin-probe.mjs'
import { launchCount, launchFor } from '../../scripts/qa-customer.mjs'
import { screenChecks } from '../../scripts/qa-screens.mjs'
import { checkCaptureImage, checkCapturePlist } from './mac-capture-image.mjs'
import { verifyMacPreparation, replayMacCapture } from './mac-capture-witness.mjs'

const json = obj => Buffer.from(JSON.stringify(obj, null, 2) + '\n')
const at = offset => new Date(Date.UTC(2024, 0, 1) + offset).toISOString()
const host = { platform: 'darwin', arch: 'arm64' }
const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>LSUIElement</key><true/>
<key>LSBackgroundOnly</key><true/>
<key>NSQuitAlwaysKeepsWindows</key><false/>
<key>CFBundleName</key><string>AG Capture</string>
<key>CFBundleDisplayName</key><string>AG Capture</string>
<key>CFBundleIdentifier</key><string>org.getag.qa.isolated</string>
<key>CFBundleExecutable</key><string>Electron</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>Extra</key><array><dict><key>A</key><string>a &amp; b</string></dict><integer>1</integer></array>
</dict></plist>
`
const plist = Buffer.from(xml)
// Inert layout fixture. No executable segments, code, valid signature or signer.
const image = Buffer.alloc(256)
for (const [i, word] of [0xfeedfacf, 0x0100000c, 0, 2, 1, 16, 0, 0, 0x1d, 16, 64, 192].entries())
  image.writeUInt32LE(word, 4 * i)
for (const [i, word] of [0xfade0cc0, 192, 1, 0, 20, 0xfade0c02, 172, 0, 2, 140, 48, 1].entries())
  image.writeUInt32BE(word, 64 + 4 * i)
image[120] = 32
image[121] = 2
image.write('org.getag.qa.isolated\0', 132)
image.write(sha(plist), 192, 'hex')

// Only the PNG envelope is exercised here. These are deliberately opaque stubs.
function frame(name) {
  const bytes = Buffer.alloc(1030)
  bytes.write('89504e470d0a1a0a0000000d49484452', 'hex')
  bytes.writeUInt32BE(1250, 16)
  bytes.writeUInt32BE(769, 20)
  bytes.writeUInt32BE(crc32(bytes.subarray(12, 29)), 29)
  bytes.write(name, 33)
  bytes.write('IEND', bytes.length - 8)
  return bytes
}

function customer(run, a) {
  const { name, mode, profileSHA, entry, buildSHA, launches } = run
  const tags = {
    lifecycle: 'questions questions after dismiss dismiss lost rejected hanging done',
    automatic: 'intro autoAbort autoAbort resumed autoAnswer autoAnswer autoAnswer complete',
    disconnected: 'baseline receipt accepted next',
    status: 'finished broken working pending',
    branding: 'remember',
    models: 'saved resumed pending',
    indicators: 'sample percent hold'
  }
  const calls = (tags[name]?.split(' ') ?? []).map((tag, i) => {
    const automatic = name === 'automatic'
    const foreground = !automatic || ![1, 4].includes(i)
    let model = foreground ? 'claude-contract' : 'gpt-contract'
    if (name === 'models') model = tag === 'pending' ? 'gpt-6.1-sol' : 'custom-max'
    return {
      tag,
      title: false,
      foreground,
      model,
      afterTool: automatic ? i === 6 : name === 'lifecycle' && [1, 4].includes(i)
    }
  })
  const observations = launches.map((_, i) => {
    const consent = Number(i === 1)
    const chat = name === 'models' ? [0, 1, 2][i] : consent * calls.length
    return {
      packaged: true,
      exactPage: true,
      inspector: false,
      identity: 'AG Desktop',
      contained: true,
      isolated: true,
      mainSHA: a.customer,
      nodeSHA: a.node,
      graphApprovals: name === 'automatic' && i === 1 ? 2 : 0,
      traffic: { consent, callback: consent, exchanges: consent, refused: 0, chat }
    }
  })
  const requests = { capabilities: 1, token: 1, models: 9, usage: 1, chat: calls.length, refused: 0 }
  return {
    calls,
    customer: { mode, entry, buildSHA, profileSHA, freshProfile: true, observations, requests }
  }
}

function fixture(full) {
  const set = full ? 'customer' : 'ordinary'
  const attempt = sha('synthetic-' + set)
  const recipe = Buffer.from('synthetic recipe')
  const script = 'desktop/scripts/test-mac.mjs'
  const commit = 'a'.repeat(40),
    tree = 'b'.repeat(40),
    version = '0.8.0'
  const blobs = Object.fromEntries(inputs.slice(1).map(name => [name, 'c'.repeat(40)]))
  blobs[script] = createHash('sha1')
    .update('blob ' + recipe.length + '\0')
    .update(recipe)
    .digest('hex')
  const manifest = json({ schema: 'ag-origin/1', commit, tree, version, files: blobs })
  const manifestSHA = sha(manifest)
  const identity = {
    ...host,
    commit,
    tree,
    version,
    manifestSHA,
    task: 'package:mac',
    harness: 'non-activating AG Capture.app',
    peers: 'synthetic local account and model fixtures',
    installedLauncher: false
  }
  const start = { ...identity, id: '11111111-1111-4111-8111-111111111111', begin: at(0) }
  const files = { 'begin.json': json(start) }
  const artifacts = {}
  for (const key of ['asar', 'header', 'customer', 'review', 'node', 'executable', 'clients'])
    artifacts[key] = sha(key)
  for (const key of ['runtime', 'app', 'dist'])
    artifacts[key] = { tree: sha(key), count: 1, bytes: 1, links: 0 }
  const writes = Object.fromEntries(['asar', 'review', 'archive'].map(key => [key, Date.parse(at(5))]))
  const build = {
    ...start,
    end: at(10),
    exit: 0,
    beginSHA: sha(files['begin.json']),
    writes,
    artifacts,
    files: Object.fromEntries(Object.keys(blobs).map(name => [name, sha(name === script ? recipe : name)]))
  }
  files['build.json'] = json(build)
  const buildSHA = sha(files['build.json']),
    shellSHA = sha(image),
    plistSHA = sha(plist)
  const trees = { electronTreeSHA: sha('dist'), helperTreeSHA: sha('helpers'), bundleTreeSHA: sha('signed') }
  const witness = {
    schema: 'ag-mac-capture/1',
    set,
    attempt,
    ...host,
    commit,
    tree,
    version,
    manifestSHA,
    buildSHA,
    buildID: build.id,
    recipeSHA: sha(recipe),
    ...trees,
    begin: at(11),
    end: at(19),
    bundle: 'AG Capture.app',
    canonicalLocal: true,
    privateRootMode: 0o700,
    tools: {
      node: '26.13.1',
      electron: '45.7.0',
      macOSBuild: '24A111',
      ditto: sha('ditto'),
      plutil: sha('plutil'),
      codesign: sha('codesign')
    },
    signing: { identity: '-', timestamp: 'none', exit: 0, strictExit: 0 },
    members: {
      'Contents/MacOS/Electron': {
        sha256: shellSHA,
        size: image.length,
        mode: 0o755,
        type: 'file',
        nlink: 1
      },
      'Contents/Info.plist': { sha256: plistSHA, size: plist.length, mode: 0o644, type: 'file', nlink: 1 }
    }
  }
  const proof = { manifest, recipe, image, plist, witness: json(witness) }
  const witnessSHA = sha(proof.witness)
  const pins = { set, attempt, commit, tree, manifestSHA, buildSHA, witnessSHA, shellSHA, plistSHA, ...trees }
  const runs = screenChecks.map((row, index) => {
    const start = 100 + 100 * index
    const spec = plan(row, full)
    const profile = full ? { profileSHA: sha(row.name) } : {}
    const launches = Array.from({ length: launchCount(row.name) }, (_, i) => ({
      ...profile,
      bootstrap: sha('boot'),
      entrySHA: spec.args.includes('--asar') ? artifacts.asar : artifacts.review,
      at: at(start + (i + 1) * 10),
      shutdown: { code: 0, signal: null, drained: true, hosts: i ? 1 : 0 }
    }))
    const run = {
      ...spec,
      ...host,
      buildSHA,
      shellSHA,
      plistSHA,
      begin: at(start),
      end: at(start + 80),
      ...profile,
      ...(full && { runtime: artifacts.runtime }),
      launches,
      files: {}
    }
    for (const name of names(row)) {
      const launch = launchFor(row.name, name)
      const written = at(start + launch * 10 + (name.endsWith('.png') ? 1 : 2))
      files[name] = name.endsWith('.png')
        ? frame(name)
        : json({
            ...host,
            name: row.name,
            calls: [],
            result: { platform: 'darwin' },
            ...(full && customer(run, artifacts))
          })
      run.files[name] = {
        written,
        size: files[name].length,
        sha256: sha(files[name]),
        mtimeMs: Date.parse(written),
        savedMs: Date.parse(at(1250)),
        ...(full && { launch })
      }
    }
    return run
  })
  const source = {
    ...identity,
    buildSHA,
    since: build.end,
    sourceDrift: [],
    begin: at(20),
    end: at(1300),
    runs,
    ...coverage(full)
  }
  files['source.json'] = json(source)
  const seal = { set, attempt, witnessSHA, sourceSHA: sha(files['source.json']) }
  return { pins, proof, files, seal }
}

let rejected = 0
function reject(label, fn) {
  assert.throws(fn, /HOLD|Unverified|Expected isolated/, label)
  rejected++
}

checkCaptureImage(image, plist)
const withKey = s => xml.replace('<dict>', '<dict>' + s)
for (const bad of [
  xml.replace('<dict>', '<dict><key>nested</key><dict>').replace('</plist>', '</dict></plist>'),
  xml.replace('<dict>', '<array><dict>').replace('</plist>', '</array></plist>'),
  withKey('<key>LSUIElement</key><false/>'),
  withKey('<key>Extra</key><true/>'),
  xml.replace('<key>A</key>', '<key>A</key><false/><key>A</key>'),
  withKey('<key>LSUIElement-macos</key><false/>'),
  withKey('<key>LSUIEleme&#110;t</key><true/>'),
  xml.replace('<true/>', '<integer>1</integer>'),
  xml.replace('<false/>', '<string>false</string>'),
  xml.replace('LSBackgroundOnly', 'other'),
  xml.replace('AG Capture', 'AG Desktop'),
  xml.replace('org.getag.qa.isolated', 'org.getag.desktop'),
  xml.replace('Electron', 'AG Desktop'),
  xml.replace('APPL', 'BNDL'),
  xml.replace('<dict>', '<dict a="true">'),
  xml + '<dict/>',
  xml.replace('</dict>', ''),
  xml.replace('<dict>', '<!-- fake --><dict>'),
  xml.replace('<key>A</key>', '<key>NSBluetoothAlwaysUsageDescription</key>'),
  xml.replace('<!DOCTYPE', '<!ENTITY key "LSUIElement"><!DOCTYPE'),
  ...['Camera', 'microphone', 'AudioCapture', 'BluetoothPeripheral', 'BluetoothAlways'].map(key =>
    withKey('<key>NS' + key + 'UsageDescription</key><string>x</string>')
  )
])
  reject('invalid xml1', () => checkCapturePlist(Buffer.from(bad)))
for (const offset of [0, 4, 12, 16, 20, 32, 36, 40, 44, 64, 80, 84, 99, 120, 132, 192]) {
  const bad = Buffer.from(image)
  bad[offset] ^= 2
  reject('image byte ' + offset, () => checkCaptureImage(bad, plist))
}
reject('semantic equivalent, wrong Info slot', () => checkCaptureImage(image, Buffer.from(xml + '\n')))

const full = fixture(true),
  ordinary = fixture(false)
const replay = ({ pins, proof, seal, files }) => replayMacCapture(pins, proof, seal, files)
const prepare = ({ pins, proof, files }) => verifyMacPreparation(pins, proof, files)
for (const input of [full, ordinary]) {
  const { pins, proof, seal, files } = input
  assert.equal(prepare(input), undefined)
  assert.deepEqual(replay(input), {
    set: pins.set,
    witnessSHA: pins.witnessSHA,
    sourceSHA: seal.sourceSHA,
    groups: 11,
    frames: 111
  })
  const source = JSON.parse(files['source.json'])
  const roster = [
    'lifecycle',
    'automatic',
    'disconnected',
    'graph',
    'status',
    'branding',
    'mark',
    'models',
    'approvals',
    'appearance',
    'indicators'
  ]
  assert.deepEqual(
    source.runs.map(run => run.name),
    roster
  )
  assert.deepEqual(
    source.runs.filter(run => run.args.includes('--asar')).map(run => run.name),
    input === full ? roster : ['mark', 'approvals', 'appearance', 'indicators']
  )
  assert.equal(Object.keys(files).length, 125)
  assert.equal(Object.keys(files).filter(name => name.endsWith('.png')).length, 111)
  assert.equal(Object.keys(files).filter(name => name.startsWith('screen-')).length, 11)
  for (const key of Object.keys(pins))
    reject('missing detached ' + key, () => prepare({ ...input, pins: { ...pins, [key]: undefined } }))
  for (const key of Object.keys(proof))
    reject('changed ' + key, () =>
      prepare({ ...input, proof: { ...proof, [key]: Buffer.concat([proof[key], Buffer.of(32)]) } })
    )
  for (const key of ['sourceSHA', 'witnessSHA', 'attempt', 'set'])
    reject('wrong seal ' + key, () => replay({ ...input, seal: { ...seal, [key]: sha('wrong') } }))
  for (const name of [
    'source.json',
    'build.json',
    'begin.json',
    'en-screen-four.png',
    'screen-approvals-100.json'
  ]) {
    const copy = Buffer.from(files[name])
    copy[copy.length - 1] ^= 1
    reject('corrupt ' + name, () => replay({ ...input, files: { ...files, [name]: copy } }))
  }
  reject('stamp beside evidence', () =>
    replay({ ...input, files: { ...files, 'stamp.json': proof.witness } })
  )
  reject('stamp as custody', () => prepare({ ...input, pins: JSON.parse(proof.witness) }))
  reject('seal from source file', () => replay({ ...input, seal: source }))
  reject('absent external seal', () => replay({ ...input, seal: undefined }))
}

reject('ordinary for customer', () => replay({ ...full, files: ordinary.files }))
reject('customer for ordinary', () => replay({ ...ordinary, files: full.files }))
reject('different attempt', () => replay({ ...full, pins: ordinary.pins, proof: ordinary.proof }))
reject('ordinary source even with its correct SHA', () =>
  replay({
    ...full,
    files: ordinary.files,
    seal: { ...full.seal, sourceSHA: ordinary.seal.sourceSHA }
  })
)
const changed = Buffer.from(image)
changed[55] ^= 1 // Same size. Outside the structural fields.
checkCaptureImage(changed, plist)
const changedWitness = JSON.parse(full.proof.witness)
changedWitness.members['Contents/MacOS/Electron'].sha256 = sha(changed)
const rewritten = json(changedWitness)
reject('replacement image and self-consistent stamp', () =>
  prepare({
    ...full,
    pins: { ...full.pins, witnessSHA: sha(rewritten) },
    proof: { ...full.proof, image: changed, witness: rewritten }
  })
)
reject('a newly labelled stamp with correct member hashes', () =>
  prepare({
    ...full,
    proof: { ...full.proof, witness: json({ ...JSON.parse(full.proof.witness), begin: at(12) }) }
  })
)

// Deliberately move a synthetic test pin as well, to exercise the independent
// semantic checks behind each byte comparison. No live issuer uses this code.
function badWitness(change) {
  const w = JSON.parse(full.proof.witness)
  change(w)
  const witness = json(w)
  const pins = { ...full.pins, witnessSHA: sha(witness) }
  reject('witness ' + change, () => prepare({ ...full, pins, proof: { ...full.proof, witness } }))
}
for (const change of [
  w => (w.arch = 'x64'),
  w => (w.set = 'ordinary'),
  w => (w.commit = 'c'.repeat(40)),
  w => (w.buildID = 'x'),
  w => (w.buildSHA = sha('x')),
  w => (w.recipeSHA = sha('x')),
  w => (w.helperTreeSHA = sha('x')),
  w => (w.electronTreeSHA = sha('x')),
  w => (w.bundleTreeSHA = sha('x')),
  w => (w.signing.identity = 'developer'),
  w => (w.signing.strictExit = 1),
  w => (w.signing.exit = 1),
  w => (w.signing.timestamp = 'now'),
  w => (w.begin = at(1)),
  w => (w.end = at(5)),
  w => (w.privateRootMode = 0o755),
  w => (w.canonicalLocal = false),
  w => (w.members['Contents/MacOS/Electron'].mode = 0o644),
  w => (w.members['Contents/Info.plist'].mode = 0o666),
  w => (w.members['Contents/MacOS/Electron'].type = 'link'),
  w => (w.members['Contents/Info.plist'].nlink = 2),
  w => w.members['Contents/MacOS/Electron'].size++,
  w => (w.members['Contents/Info.plist'].sha256 = sha('other')),
  w => (w.approved = true),
  w => delete w.tools.codesign
])
  badWitness(change)

function badSource(change, input = full) {
  const source = JSON.parse(input.files['source.json'])
  const files = { ...input.files }
  change(source, files)
  files['source.json'] = json(source)
  const seal = { ...input.seal, sourceSHA: sha(files['source.json']) }
  reject('source ' + change, () => replay({ ...input, files, seal }))
}
for (const input of [full, ordinary]) {
  for (const key of ['shellSHA', 'plistSHA']) {
    badSource(s => s.runs.forEach(r => (r[key] = sha('consistent impostor'))), input)
    for (let i = 0; i < 11; i++) badSource(s => (s.runs[i][key] = sha('other')), input)
  }
  for (const change of [
    s => (s.begin = at(12)),
    s => (s.end = at(300)),
    s => (s.buildSHA = sha('other')),
    s => (s.runs[0].buildSHA = sha('other')),
    s => (s.runs[1].arch = 'x64'),
    s => s.runs.reverse(),
    s => s.runs.pop(),
    s => (s.runs[1] = s.runs[0]),
    s => s.runs[0].launches.pop(),
    s => s.runs[0].args.push('--other'),
    s => (s.runs[0].launches[0].entrySHA = sha('other')),
    s => delete s.runs[0].files['en-screen-four.png'],
    s => (s.runs[0].files.foo = {}),
    s => s.runs[0].files['en-screen-four.png'].size++,
    s => (s.runs[0].files['en-screen-four.png'].launch = 1),
    s => (s.runs[0].files['en-screen-four.png'].written = at(0)),
    s => (s.runs[0].files['en-screen-four.png'].sha256 = sha('other')),
    s => (s.runs[0].launches[1].shutdown.drained = false),
    s => s.sourceDrift.push('x'),
    s => (s.allCustomer = !s.allCustomer),
    s => (s.tree = 'c'.repeat(40))
  ])
    badSource(change, input)
}
badSource(s => (s.runs[0].profileSHA = s.runs[1].profileSHA))
badSource(s => (s.runs[0].runtime.tree = sha('other')))
badSource((s, files) => {
  const name = 'screen-lifecycle.json'
  const report = JSON.parse(files[name])
  report.customer.freshProfile = false
  files[name] = json(report)
  Object.assign(s.runs[0].files[name], { size: files[name].length, sha256: sha(files[name]) })
})
for (const key of ['set', 's\\u0065t']) {
  const witness = Buffer.from(full.proof.witness.toString().replace('{', '{\n  "' + key + '": "ordinary",'))
  const pins = { ...full.pins, witnessSHA: sha(witness) }
  reject('duplicate JSON key', () => prepare({ ...full, pins, proof: { ...full.proof, witness } }))
}
const repeated = Buffer.from(
  full.files['source.json']
    .toString()
    .replace('"shellSHA":', '"shellSHA": "' + sha('other') + '",\n      "shellSHA":')
)
reject('duplicate field in externally sealed source', () =>
  replay({
    ...full,
    seal: { ...full.seal, sourceSHA: sha(repeated) },
    files: { ...full.files, 'source.json': repeated }
  })
)
console.log(
  JSON.stringify({
    syntheticOnly: true,
    sets: ['customer', 'ordinary'],
    groupsEach: 11,
    framesEach: 111,
    rejected
  })
)
