// Read-only adapter for the separately controlled Mac custodian. No CLI.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import {
  fileHash,
  hashPattern,
  inputs,
  paths,
  repo,
  root,
  sha,
  sources,
  trees
} from '../../scripts/origin-inputs.mjs'
import { checkBuild } from '../../scripts/qa-origin.mjs'
import { customerScratch } from '../../scripts/qa-customer.mjs'
import policy from './playwright-policy.cjs'
import { compareOriginals, local, requireHeld } from './mac-prepared-checks.mjs'

const stat = file => lstatSync(file, { bigint: true })
const real = realpathSync.native
const wrapper = join(root, 'scripts/test-mac.mjs')
function read(file, limit = 8 * 1048576) {
  const before = stat(file)
  requireHeld(
    before.isFile() &&
      before.nlink === 1n &&
      before.size > 0n &&
      before.size <= BigInt(limit) &&
      real(file) === file
  )
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stable = s =>
      s.dev === before.dev &&
      s.ino === before.ino &&
      s.size === before.size &&
      s.ctimeNs === before.ctimeNs &&
      s.mtimeNs === before.mtimeNs &&
      s.nlink === 1n
    requireHeld(stable(fstatSync(fd, { bigint: true })))
    const bytes = readFileSync(fd)
    requireHeld(
      BigInt(bytes.length) === before.size &&
        stable(fstatSync(fd, { bigint: true })) &&
        stable(stat(file)) &&
        real(file) === file
    )
    return bytes
  } finally {
    closeSync(fd)
  }
}

export const disk = Object.freeze({
  stat,
  real,
  list: readdirSync,
  link: readlinkSync,
  hash: fileHash,
  trees,
  read: file => read(file, 64 * 1048576),
  recipe: () => read(wrapper, 1048576)
})

function original(bytes, expected) {
  requireHeld(Buffer.isBuffer(bytes) && bytes.length <= 8 * 1048576 && sha(bytes) === expected)
  const obj = JSON.parse(bytes)
  requireHeld(Buffer.from(JSON.stringify(obj, null, 2) + '\n').equals(bytes))
  return obj
}

function absent(file) {
  requireHeld(lstatSync(file, { throwIfNoEntry: false }) === undefined)
}

export function checkTools(tools) {
  requireHeld(
    tools.node === process.versions.node &&
      tools.electron === '45.7.0' &&
      typeof tools.macOSBuild === 'string' &&
      /^[0-9]{2,3}[A-Z][0-9]{1,6}[a-z]?$/.test(tools.macOSBuild)
  )
  for (const name of ['ditto', 'plutil', 'codesign']) {
    const file = '/usr/bin/' + name
    requireHeld(real(file) === file && fileHash(file) === tools[name])
  }
}

// A must authenticate this export and imports *before* loading it. Recheck
// the pinned six roots, successful build, tools, supply and retail bytes here.
// Customer records only exist later, once qa-origin creates its fresh folder.
export function liveInputs({ pins, manifest, tools }, preparing) {
  requireHeld(
    process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      process.versions.node === '26.13.1' &&
      process.execArgv.length === 0 &&
      !process.exitCode &&
      process.getuid() === process.geteuid()
  )
  policy.assertParent(process.env)
  requireHeld(
    pins.set === 'customer' && /^[a-f0-9]{40}$/.test(pins.commit) && /^[a-f0-9]{40}$/.test(pins.tree)
  )
  for (const pin of [pins.attempt, pins.manifestSHA, pins.buildSHA, pins.electronTreeSHA, pins.helperTreeSHA])
    requireHeld(typeof pin === 'string' && hashPattern.test(pin))
  const uid = BigInt(process.getuid())
  const base = real(tmpdir())
  local(base)
  local(repo)
  requireHeld(
    uid > 0n &&
      stat(base).isDirectory() &&
      base !== repo &&
      !base.startsWith(repo + '/') &&
      real(root) === root &&
      real(repo) === repo
  )
  const source = original(manifest, pins.manifestSHA)
  requireHeld(
    source.schema === 'ag-origin/1' &&
      source.commit === pins.commit &&
      source.tree === pins.tree &&
      /^\d+\.\d+\.\d+$/.test(source.version) &&
      inputs.every(prefix =>
        Object.keys(source.files).some(name => name === prefix || name.startsWith(prefix + '/'))
      )
  )
  const p = paths('mac', source.version)
  p.electron = join(root, 'node_modules/electron/dist/Electron.app')
  if (preparing) {
    absent(p.customerEvidence)
    absent(join(root, customerScratch))
  }
  const folder = preparing ? p.evidence : p.customerEvidence
  const records = () => {
    requireHeld(real(folder) === folder)
    if (!preparing) requireHeld(same(readdirSync(folder).sort(), ['begin.json', 'build.json']))
    return { 'begin.json': read(join(folder, 'begin.json')), 'build.json': read(join(folder, 'build.json')) }
  }
  const bytes = records()
  const build = original(bytes['build.json'], pins.buildSHA)
  checkBuild(build, source, pins.manifestSHA, 'mac')
  const start = original(bytes['begin.json'], build.beginSHA)
  const {
    id,
    begin,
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
  } = build
  requireHeld(
    same(start, {
      id,
      begin,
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
    })
  )
  checkTools(tools)
  const originals = () => {
    // Each group loads origin-probe and its imports afresh. Recheck the
    // frozen source set before handing control to another process and after
    // it returns, in addition to the single-link reads of the custody code.
    requireHeld(same(sources(repo, source), build.files))
    for (const name of [
      'scripts/test-mac',
      'scripts/screen-preflight',
      'scripts/origin-inputs',
      'scripts/qa-origin',
      'tests/lab/mac-capture-witness',
      'tests/lab/mac-capture-image',
      'tests/lab/mac-prepared-checks',
      'tests/lab/mac-prepared-live',
      'tests/lab/mac-prepared-copy',
      'tests/lab/mac-prepared-handoff'
    ]) {
      const file = name + '.mjs'
      requireHeld(sha(read(join(root, file), 1048576)) === build.files['desktop/' + file])
    }
    compareOriginals(disk, p, build.artifacts, pins)
  }
  originals()
  return { p, uid, base, records, originals }
}
