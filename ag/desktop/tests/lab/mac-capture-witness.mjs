// Detached QA cross-check only. No filesystem, launch, receipt issuer or
// approval path. The coordinator supplies the two authenticated inputs
// (pins before capture, seal afterwards) separately from the byte buffers.
import { createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { hashPattern, inputs, sha } from '../../scripts/origin-inputs.mjs'
import { coverage, names } from '../../scripts/origin-probe.mjs'
import { checkBuild, checkRoster } from '../../scripts/qa-origin.mjs'
import { checkCustomerReceipt, checkShutdown, launchFor } from '../../scripts/qa-customer.mjs'
import { readPng } from '../../scripts/qa-approvals.mjs'
import { screenChecks } from '../../scripts/qa-screens.mjs'
import { checkCaptureImage } from './mac-capture-image.mjs'

const recipe = 'desktop/scripts/test-mac.mjs'
const imageName = 'Contents/MacOS/Electron'
const plistName = 'Contents/Info.plist'
const host = { platform: 'darwin', arch: 'arm64' }
const hex = value => typeof value === 'string' && hashPattern.test(value)
const oid = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)

function check(ok) {
  if (!ok) throw Error('HOLD: inconsistent Mac capture evidence')
}

// origin-inputs.save and screens publish this exact encoding. The round trip
// also rejects duplicate (including escaped) JSON keys at arbitrary depth.
function record(bytes, pin) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 8 * 1024 * 1024)
  check(hex(pin) && sha(bytes) === pin)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  const obj = JSON.parse(text)
  check(obj && typeof obj === 'object' && !Array.isArray(obj))
  check(JSON.stringify(obj, null, 2) + '\n' === text)
  return obj
}

function time(s) {
  check(typeof s === 'string')
  const ms = Date.parse(s)
  check(Number.isFinite(ms) && new Date(ms).toISOString() === s && ms <= Date.now())
  return ms
}

function member(bytes, pin, mode, executable) {
  const limit = (executable ? 64 : 1) * 1024 * 1024
  check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= limit && sha(bytes) === pin)
  check(Number.isInteger(mode) && mode >= 0 && mode <= 0o777 && !(mode & 0o022))
  check(mode & 0o400 && (executable ? mode & 0o100 : !(mode & 0o111)))
  return { sha256: pin, size: bytes.length, mode, type: 'file', nlink: 1 }
}

function preparation(pins, proof, records) {
  const {
    set,
    attempt,
    commit,
    tree,
    manifestSHA,
    buildSHA,
    witnessSHA,
    shellSHA,
    plistSHA,
    electronTreeSHA,
    helperTreeSHA,
    bundleTreeSHA
  } = pins
  check(set === 'customer' || set === 'ordinary')
  check(oid(commit) && oid(tree))
  check(
    [
      attempt,
      manifestSHA,
      buildSHA,
      witnessSHA,
      shellSHA,
      plistSHA,
      electronTreeSHA,
      helperTreeSHA,
      bundleTreeSHA
    ].every(hex)
  )
  const manifest = record(proof.manifest, manifestSHA)
  check(manifest.schema === 'ag-origin/1' && manifest.commit === commit && manifest.tree === tree)
  const { version, files } = manifest
  check(typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version))
  const paths = Object.keys(files)
  const under = (name, root) => name === root || name.startsWith(root + '/')
  check(inputs.every(root => paths.some(name => under(name, root))))
  for (const name of paths) {
    check(inputs.some(root => under(name, root)) && !/[\\:]|(^|\/)\.{0,2}(\/|$)/.test(name))
    check(oid(files[name]))
  }
  const build = record(records['build.json'], buildSHA)
  const built = checkBuild(build, manifest, manifestSHA, 'mac')
  check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(build.id))
  const start = record(records['begin.json'], build.beginSHA)
  const identity = {
    commit,
    tree,
    version,
    manifestSHA,
    ...host,
    task: 'package:mac',
    harness: 'non-activating AG Capture.app',
    peers: 'synthetic local account and model fixtures',
    installedLauncher: false
  }
  check(same(start, { ...identity, id: build.id, begin: build.begin }))
  check(Buffer.isBuffer(proof.recipe) && proof.recipe.length > 0 && proof.recipe.length <= 1024 * 1024)
  const recipeSHA = sha(proof.recipe)
  check(build.files[recipe] === recipeSHA)
  const blob = createHash('sha1')
    .update('blob ' + proof.recipe.length + '\0')
    .update(proof.recipe)
  check(files[recipe] === blob.digest('hex'))
  check(![build.artifacts.executable, build.artifacts.node].includes(shellSHA))
  check(bundleTreeSHA !== electronTreeSHA && bundleTreeSHA !== build.artifacts.app.tree)

  const witness = record(proof.witness, witnessSHA)
  const { begin, end, tools, members } = witness
  check(built <= time(begin) && time(begin) < time(end))
  check(typeof tools.macOSBuild === 'string' && /^[0-9]{2,3}[A-Z][0-9]{1,6}[a-z]?$/.test(tools.macOSBuild))
  check([tools.ditto, tools.plutil, tools.codesign].every(hex))
  // Compare the externally retained hashes before parsing either file.
  check(
    same(witness, {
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
      recipeSHA,
      electronTreeSHA,
      helperTreeSHA,
      bundleTreeSHA,
      begin,
      end,
      bundle: 'AG Capture.app',
      canonicalLocal: true,
      privateRootMode: 0o700,
      tools: {
        node: '26.13.1',
        electron: '45.7.0',
        macOSBuild: tools.macOSBuild,
        ditto: tools.ditto,
        plutil: tools.plutil,
        codesign: tools.codesign
      },
      signing: { identity: '-', timestamp: 'none', exit: 0, strictExit: 0 },
      members: {
        [imageName]: member(proof.image, shellSHA, members[imageName].mode, true),
        [plistName]: member(proof.plist, plistSHA, members[plistName].mode, false)
      }
    })
  )
  checkCaptureImage(proof.image, proof.plist)
  return { build, identity, prepared: time(end) }
}

// No returned pins or transferable approval. Recheck all inputs on replay.
// Keep parser errors and assertion diagnostics out of evidence logs.
export function verifyMacPreparation(pins, proof, records) {
  try {
    preparation(pins, proof, records)
  } catch {
    throw Error('HOLD: unverified AG Capture preparation')
  }
}

function checkGroup(row, run, files, pins, build, previous, until) {
  const full = pins.set === 'customer'
  check(run.platform === host.platform && run.arch === host.arch)
  check(run.shellSHA === pins.shellSHA && run.plistSHA === pins.plistSHA)
  check(run.buildSHA === pins.buildSHA)
  const start = time(run.begin),
    end = time(run.end)
  check(previous <= start && start < end && end <= until)
  if (!full) check(run.profileSHA === undefined && run.runtime === undefined)
  checkShutdown(row.name, run.launches)
  let last = start
  for (const launch of run.launches) {
    check(hex(launch.bootstrap) && launch.bootstrap === run.launches[0].bootstrap)
    check(launch.entrySHA === (run.args.includes('--asar') ? build.artifacts.asar : build.artifacts.review))
    check(launch.profileSHA === run.profileSHA)
    const at = time(launch.at)
    check(last <= at && at <= end)
    last = at
  }

  const allowed = names(row)
  check(same(Object.keys(run.files).sort(), [...allowed].sort()))
  const finished = time(run.files[allowed.at(-1)].written)
  check(last <= finished && finished <= end)
  for (const name of allowed) {
    const bytes = files[name],
      write = run.files[name]
    check(Buffer.isBuffer(bytes) && bytes.length === write.size && bytes.length > 0)
    const written = time(write.written)
    check(time(run.launches[0].at) <= written && written <= finished)
    check(Number.isFinite(write.mtimeMs) && start - 2 <= write.mtimeMs && write.mtimeMs <= written + 2)
    check(Number.isFinite(write.savedMs) && end - 2 <= write.savedMs && write.savedMs <= until + 2)
    if (full) {
      const n = launchFor(row.name, name)
      check(write.launch === n && time(run.launches[n - 1].at) <= written)
      if (run.launches[n]) check(written <= time(run.launches[n].at))
    } else check(write.launch === undefined)
    if (name.endsWith('.png')) {
      check(bytes.length > 1024 && sha(bytes) === write.sha256)
      const { width, height } = readPng(bytes, name)
      check(width && height && bytes.subarray(-8, -4).toString('latin1') === 'IEND')
      if (row.pixels) check(same([width, height], row.pixels))
    } else {
      const report = record(bytes, write.sha256)
      check(report.name === row.name && report.platform === host.platform && report.arch === host.arch)
      if (full) checkCustomerReceipt(report, run, build)
      else check(report.customer === undefined)
    }
  }
  return end
}

export function replayMacCapture(pins, proof, seal, files) {
  try {
    const { set, attempt, witnessSHA, buildSHA } = pins
    const { sourceSHA } = seal
    check(same(seal, { set, attempt, witnessSHA, sourceSHA }) && hex(sourceSHA))
    const { build, identity, prepared } = preparation(pins, proof, files)
    const source = record(files['source.json'], sourceSHA)
    const full = set === 'customer'
    checkRoster(source, full)
    const { begin, end, runs } = source
    check(
      same(source, {
        ...identity,
        buildSHA,
        since: build.end,
        sourceDrift: [],
        begin,
        end,
        runs,
        ...coverage(full)
      })
    )
    const expected = ['begin.json', 'build.json', 'source.json', ...screenChecks.flatMap(names)]
    check(expected.length === 125 && new Set(expected).size === 125 && screenChecks.length === 11)
    check(same(Object.keys(files).sort(), expected.sort()))
    let previous = time(begin)
    const until = time(end)
    check(prepared <= previous && previous < until)
    for (const [i, row] of screenChecks.entries())
      previous = checkGroup(row, runs[i], files, pins, build, previous, until)
    return Object.freeze({
      set,
      witnessSHA,
      sourceSHA,
      groups: runs.length,
      frames: expected.length - 3 - runs.length
    })
  } catch {
    throw Error('HOLD: unverified Mac screenshot bindings')
  }
}
