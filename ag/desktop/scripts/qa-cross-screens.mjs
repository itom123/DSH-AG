// Final cross-OS pairing gate for the nine screenshot items. It reads the eleven
// screen receipts and their PNG frames from one Windows x64 and one Apple silicon
// build, under the names the suites write, and returns one verdict:
//
//   match      every receipt and frame on both platforms, each build passes its own
//              gate, the pair agrees, and both builds attest the same source tree
//              and are fresh for the build they claim;
//   partial    a receipt, frame or proof is missing;
//   defect     a gate, a pairing or a frame check failed;
//   stale      other sources, another version, or files that are not the ones the
//              build produced;
//   synthetic  not a native capture of that platform: a receipt from the other OS,
//              the same PNG bytes on both sides, or a copied build record.
//
// The most severe state wins in that order: synthetic, stale, defect, partial.
// Only match passes. Each side is a suite folder (suite.json and the files it
// lists, as scripts/test-native.mjs and scripts/test-mac.mjs write them) or one or
// more single-screen run folders (receipts and frames under the same names). The
// same-source proof is a source attestation per build: the git tree that platform
// built from, recorded where it built. Native binaries and per-OS build outputs
// (executables, archives, ASAR and bundle digests) are checked against their own
// platform only, never compared across platforms.
//
// Read only. Node built-ins and the shared QA specs: no Electron, display, network
// or build. Each build's own checks, compareApprovals, readPng and verifyFrames are
// reused unchanged. The approved platform differences are listed in screenPairing.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { approvalClients, compareApprovals, readPng, verifyFrames } from './qa-approvals.mjs'
import { screenChecks, screenFrames, screenReceipt, verifyScreens } from './qa-screens.mjs'
import { checkCustomerReceipt } from './qa-customer.mjs'
import { assertPackagedReceipt } from './evidence-tier.mjs'

export const crossSides = {
  win: { platform: 'win32', arch: 'x64', label: 'Windows' },
  mac: { platform: 'darwin', arch: 'arm64', label: 'macOS' }
}
export const verdicts = ['synthetic', 'stale', 'defect', 'partial']
// The item gates' tolerance for CSS geometry. Real pairs of one commit drift by at
// most 0.01953125 CSS px, at 80% content zoom.
export const crossTolerance = 0.1

const pick = (value, keys) => Object.fromEntries(keys.map(key => [key, value?.[key]]))
const each = (list, keys) => (Array.isArray(list) ? list.map(row => pick(row, keys)) : list)
const composer = ['enabled', 'focused', 'nextDisabled', 'first', 'stop', 'height']
const swatch = [
  'state',
  'text',
  'selected',
  'width',
  'height',
  'colour',
  'motion',
  'radius',
  'legacy',
  'square'
]

// How the two receipts of a screen are paired. `approvals` hands both to
// compareApprovals. `calibrated` compares the whole receipt and skips only the paths
// listed, each a platform difference seen in real Windows and Mac captures of the
// same commit. `semantic` compares a projection of outcomes, labels, colours and
// CSS sizes that no host may change. Items 1 to 6 have no Mac capture yet, so they
// use projections that leave positions, clock readings, locale and font widths out.
// `dpr` reads the device scale the receipt claims, to check its frames against.
export const screenPairing = {
  lifecycle: {
    semantic: r => ({
      outcome: pick(r, ['answered', 'dismissed', 'cancelled', 'partialVisible', 'rejected']),
      composer: pick(r?.state, composer),
      question: pick(r?.diagnostic?.last, ['questions', 'pending', 'index'])
    })
  },
  automatic: {
    semantic: r => ({
      outcome: pick(r, ['automatic', 'sameSession', 'draftRestored', 'continued', 'waits']),
      aborted: pick(r?.aborted, composer),
      answered: pick(r?.answered, composer),
      question: pick(r?.diagnostic?.last, ['questions', 'pending', 'graph'])
    })
  },
  // The admission deadline is a clock reading. Each build holds it to its own window.
  disconnected: {
    semantic: r =>
      pick(r, ['manualRetry', 'automaticRetry', 'historyConfirmed', 'switchedWithUnconfirmedDraft'])
  },
  // Coordinates and fit zoom follow node text widths and toolbar heights. Node
  // counts and the sidebar and drawer states do not.
  graph: {
    semantic: r =>
      r && typeof r === 'object'
        ? Object.fromEntries(
            Object.entries(r).map(([key, view]) => [key, pick(view, ['count', 'collapsed', 'drawer'])])
          )
        : r
  },
  // Accessible row names carry the workspace folder and a relative time. Each build
  // checks that they speak every state.
  status: {
    semantic: r => ({
      samples:
        r?.samples &&
        Object.fromEntries(Object.entries(r.samples).map(([key, rows]) => [key, each(rows, swatch)])),
      pending: each(r?.pending, swatch)
    })
  },
  // Text width follows the font and the language tag follows the host locale.
  branding: {
    semantic: r => ({
      outcome: pick(r, ['baseline', 'restoredSession', 'newLogins']),
      frames: ['previous', 'wide', 'narrow'].map(key =>
        pick(r?.[key], [
          'name',
          'title',
          'about',
          'windowTitle',
          'word',
          'stable',
          'single',
          'fits',
          'account',
          'callback'
        ])
      )
    })
  },
  // The mark keeps its box, scale and padding. Its position leaves room for the
  // macOS window buttons, and raster readings are device pixels.
  mark: {
    semantic: r =>
      Array.isArray(r)
        ? r.map(row => ({
            ...pick(row, [
              'id',
              'viewBox',
              'title',
              'flex',
              'overflow',
              'sidebar',
              'width',
              'height',
              'sx',
              'sy',
              'pad'
            ]),
            light: row?.raster?.light
          }))
        : r,
    dpr: r => (Array.isArray(r) ? r[0]?.dpr : undefined)
  },
  models: {
    semantic: r => ({
      ...pick(r, [
        'visible',
        'slash',
        'excluded',
        'source',
        'headings',
        'explicit',
        'selected',
        'replacements',
        'emptyAndDeniedCleared',
        'obsoleteEffortBlocked',
        'reopened',
        'transientKept',
        'blockedUntilChoice',
        'draftPreserved'
      ]),
      original: pick(r?.original, ['limit', 'copy']),
      proposed: pick(r?.proposed, ['limit', 'copy'])
    })
  },
  // Item 7 keeps its own pairing: only a trigger's text width may differ.
  approvals: { approvals: true, dpr: r => r?.env?.dpr },
  appearance: {
    calibrated: [
      // Which host ran the probe.
      /^result\.platform$/,
      // Shell art: ICO on Windows, PNG through the Dock on macOS. Only Windows has
      // the About art and the relaunch entry, and the system appearance is the host's.
      /^result\.records\.[^.]+\.host\.(?:icon|about|dockAvailable|relaunch|effective)(?:\.|$)/,
      // Windows reads its live window icons. macOS has no equivalent.
      /^result\.shellFrames(?:\.|$)/,
      // Title-bar room beside the native window buttons.
      /^result\.widths\.\d+\.space$/
    ],
    // The suite runs this screen from the retail ASAR on both builds.
    expect(r) {
      const records = Object.values(r?.records ?? {})
      assert.ok(
        records.length && records.every(record => record?.host?.packaged === true),
        'Not the retail ASAR entry the suite runs'
      )
    }
  },
  indicators: {
    calibrated: [
      // Device scale of the host display, and the device pixels each build checks against it.
      /(?:^|\.)dpr$/,
      /^result\.cases\.[^.]+\.painted(?:\.|$)/,
      // Token estimates follow each host's tool list and paths. Segment widths follow
      // the estimates, and row positions follow the status bar text. Totals, the
      // compaction limit, labels and colours stay exact.
      /^result\.cases\.[^.]+\.panel\.rows\.\d+\.(?:amount|percent|segment|bounds)(?:\.|$)/,
      // Native shortcut glyphs, Ctrl + Alt + B against ⌥ ⌘ B.
      /^result\.sidebar\.(?:tip|keys|joined)(?:\.|$)/,
      // A pointer tip left over in the focus and dismiss states. The item gate does
      // not assert it.
      /^result\.(?:en|zh)(?:Focus|Dismiss)\.tip$/
    ],
    dpr: r => r?.idle?.dpr
  }
}

// Leaf by leaf. A key on one side only is a difference unless its path is skipped.
export function differences(a, b, { skip = [], tolerance = 0 } = {}, path = '', out = []) {
  if (path && skip.some(pattern => pattern.test(path))) return out
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
      differences(a[key], b[key], { skip, tolerance }, path ? path + '.' + key : key, out)
    return out
  }
  if (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= tolerance) return out
  if (!Object.is(a, b)) out.push({ path, win: a, mac: b })
  return out
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const hex = (value, length) =>
  typeof value === 'string' && new RegExp('^[0-9a-f]{' + length + '}$').test(value)
const brief = value => {
  const text = JSON.stringify(value)
  return text === undefined ? 'nothing' : text.length > 80 ? text.slice(0, 77) + '...' : text
}
// An item gate's bare assert.equal has no message of its own. Show what it compared.
const reason = error =>
  error?.generatedMessage && 'expected' in error
    ? 'expected ' + brief(error.expected) + ', found ' + brief(error.actual)
    : String(error?.message ?? error).split('\n')[0]
function fileDigest(path) {
  const hash = createHash('sha256')
  const chunk = Buffer.alloc(1 << 20)
  const fd = openSync(path, 'r')
  try {
    for (let read; (read = readSync(fd, chunk, 0, chunk.length, null));) hash.update(chunk.subarray(0, read))
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}
function load(path) {
  try {
    return { path, bytes: readFileSync(path), mtimeMs: statSync(path).mtimeMs }
  } catch {
    return undefined
  }
}
// Epoch seconds or milliseconds, or an ISO time.
export function instant(value) {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value
  return Date.parse(value)
}

// A build's source attestation, kept where that platform built: the full git tree id,
// usually with its commit. An optional `since` dates the build, a non-empty
// `sourceDrift` says the build did not use that tree, and an optional `version`
// names the app version.
export function readSource(file) {
  const value = JSON.parse(readFileSync(file, 'utf8'))
  return {
    file: resolve(file),
    commit: value?.commit,
    tree: value?.tree,
    version: value?.version,
    since: value?.since,
    drift: value?.sourceDrift
  }
}

// One platform's evidence, read as it is on disk.
export function readSide(key, folders, { source, since, checks = screenChecks } = {}) {
  const host = crossSides[key]
  assert.ok(host, 'Unknown platform ' + key)
  const side = {
    key,
    ...host,
    folders: folders.map(folder => resolve(folder)),
    mode: 'runs',
    source,
    since: instant(since ?? source?.since),
    captures: new Map(),
    receipts: [],
    problems: []
  }
  const flag = (level, message) => side.problems.push({ level, scope: key, message })
  if (Number.isNaN(side.since)) flag('defect', host.label + ' build time is not a time')
  const suites = side.folders.filter(folder => existsSync(join(folder, 'suite.json')))
  if (suites.length) {
    side.mode = 'suite'
    if (side.folders.length > 1) flag('defect', host.label + ' needs one suite folder, without other folders')
    const folder = suites[0]
    let suite
    try {
      suite = JSON.parse(readFileSync(join(folder, 'suite.json'), 'utf8'))
    } catch (error) {
      flag('defect', host.label + ' suite.json is not readable: ' + reason(error))
    }
    if (
      !suite ||
      typeof suite.files !== 'object' ||
      !Array.isArray(suite.runs) ||
      typeof suite.build !== 'object'
    ) {
      if (suite) flag('defect', host.label + ' suite.json lacks its files, runs or build')
      side.mode = 'broken'
      return side
    }
    Object.assign(side, { suite, build: suite.build, version: suite.version })
    side.receipts = Object.keys(suite.files).filter(name => /^screen-.+\.json$/.test(name))
    // The suite vouches for a file by its digest. Unlisted bytes are not its evidence.
    const take = name => {
      const listed = suite.files[name]
      const file = listed && load(join(folder, name))
      return file && { ...file, changed: digest(file.bytes) !== listed }
    }
    for (const row of checks)
      side.captures.set(row.name, {
        receipt: take(screenReceipt(row) + '.json'),
        frames: new Map(screenFrames(row).map(name => [name, take(name + '.png')]))
      })
    return side
  }
  for (const folder of side.folders) {
    let names
    try {
      names = readdirSync(folder)
    } catch {
      flag('partial', host.label + ' folder is missing: ' + basename(folder))
      continue
    }
    for (const name of names.filter(file => /^screen-.+\.json$/.test(file))) {
      side.receipts.push(name)
      const row = checks.find(check => screenReceipt(check) + '.json' === name)
      if (!row) continue
      if (side.captures.has(row.name)) {
        flag('defect', host.label + ' has ' + name + ' in two folders')
        continue
      }
      side.captures.set(row.name, {
        receipt: load(join(folder, name)),
        frames: new Map(screenFrames(row).map(frame => [frame, load(join(folder, frame + '.png'))]))
      })
    }
  }
  return side
}

const worst = levels => verdicts.find(level => levels.includes(level)) ?? 'match'

// One screen on both platforms. Problems go to `add` under the screen's name.
function pairScreen(row, sides, { version, pairing, clients, add, customerBuilds }) {
  const spec = pairing[row.name]
  const receipt = screenReceipt(row) + '.json'
  const frames = screenFrames(row)
  const out = { item: row.item, name: row.name, receipt, frames: frames.length, found: {} }
  const read = {}
  if (!spec) add('defect', row.name, 'No pairing rule for ' + row.name)
  for (const side of Object.values(sides)) {
    const { label } = side
    const flag = (level, message) => add(level, row.name, label + ' ' + message, side.key)
    const capture = side.captures.get(row.name)
    const present = frames.filter(name => capture?.frames.get(name))
    out.found[side.key] = { receipt: Boolean(capture?.receipt), frames: present.length }
    if (!capture?.receipt) {
      // Another scale's receipt, such as screen-mark-150.json, never stands in.
      const other = new RegExp('^screen-' + row.name + '(?:-\\d+)?\\.json$')
      const near = side.receipts.filter(name => name !== receipt && other.test(name)).sort()
      flag(
        'partial',
        'has no ' +
          receipt +
          (near.length ? '. Found ' + near.join(', ') + ', which the suite never writes' : '')
      )
      continue
    }
    for (const file of [capture.receipt, ...present.map(name => capture.frames.get(name))])
      if (file.changed) flag('stale', basename(file.path) + ' is not the file its suite recorded')
      else if (side.mode === 'runs' && side.since !== undefined && file.mtimeMs < side.since - 1)
        flag('stale', basename(file.path) + ' predates its build')
    if (present.length < frames.length) {
      const absent = frames.filter(name => !present.includes(name))
      flag(
        'partial',
        'lacks ' + absent.length + ' of ' + frames.length + ' frames: ' + absent.slice(0, 4).join(', ')
      )
    }
    let report
    try {
      report = assertPackagedReceipt(JSON.parse(capture.receipt.bytes.toString('utf8')))
    } catch (error) {
      flag('defect', receipt + ' is not JSON: ' + reason(error))
      continue
    }
    if (report?.platform !== side.platform || report?.arch !== side.arch) {
      flag('synthetic', receipt + ' was captured on ' + report?.platform + '/' + report?.arch)
      continue
    }
    try {
      assert.equal(report.name, row.name, receipt + ' is named ' + brief(report.name))
      if (customerBuilds) {
        const run = side.source.runs.find(r => r.name === row.name)
        checkCustomerReceipt(report, run, customerBuilds[side.key])
      } else assert.equal(report.customer, undefined, 'Use pair-customer with independent seals')
      row.verify(report.result, report.calls, {
        suite: side.suite,
        mac: side.key === 'mac',
        version,
        customer: Boolean(customerBuilds)
      })
      spec?.expect?.(report.result)
    } catch (error) {
      flag('defect', 'fails its own gate: ' + reason(error))
    }
    const sizes = new Map()
    for (const name of present)
      try {
        const bytes = capture.frames.get(name).bytes
        sizes.set(name, { ...readPng(bytes, name + '.png'), sha: digest(bytes) })
      } catch (error) {
        flag('defect', reason(error))
      }
    if (row.pixels && present.length === frames.length)
      try {
        verifyFrames(file => capture.frames.get(file.slice(0, -4)).bytes, frames, row.pixels)
      } catch (error) {
        flag('defect', reason(error))
      }
    read[side.key] = { report, sizes }
  }
  const { win, mac } = read
  if (!win || !mac || !spec) return out
  try {
    if (spec.approvals) compareApprovals(win.report, mac.report, { version, clients })
    else {
      // Native fingerprints and request counts were checked against each
      // host's own sealed launch above. Compare all original receipt fields.
      const strip = ({ platform, arch, customer, ...rest }) => rest
      const [a, b] = spec.calibrated
        ? [strip(win.report), strip(mac.report)]
        : [spec.semantic(win.report.result), spec.semantic(mac.report.result)]
      const found = differences(a, b, { skip: spec.calibrated, tolerance: crossTolerance })
      const shown = found.slice(0, 3).map(d => d.path + ' ' + brief(d.win) + ' / ' + brief(d.mac))
      if (found.length)
        add('defect', row.name, 'Windows and macOS differ at ' + found.length + ': ' + shown.join('; '))
    }
  } catch (error) {
    add('defect', row.name, 'Pairing failed: ' + reason(error))
  }
  // One logical viewport per screen: every Mac frame is its Windows frame at one
  // device scale, within a pixel of rounding. A shared file is a copy, not a capture.
  const declared = [spec.dpr?.(win.report.result), spec.dpr?.(mac.report.result)]
  let scale = declared.every(n => Number.isFinite(n) && n > 0) ? declared[1] / declared[0] : undefined
  for (const name of frames) {
    const [w, m] = [win.sizes.get(name), mac.sizes.get(name)]
    if (!w || !m) continue
    if (w.sha === m.sha) add('synthetic', row.name, name + '.png has the same bytes on both platforms')
    scale ??= m.width / w.width
    const sizes = `${m.width}x${m.height} on macOS and ${w.width}x${w.height} on Windows`
    if (!(Math.abs(m.width - scale * w.width) <= 1 && Math.abs(m.height - scale * w.height) <= 1))
      add('defect', row.name, `${name}.png is ${sizes}, not one viewport at scale ${scale}`)
  }
  out.scale = scale
  return out
}

// Same sources and version, platform-native build records and, given the release
// folder, suites that tested the packages it holds.
function checkProvenance(sides, { version, packages, add }) {
  const flag = (level, message) => add(level, 'provenance', message)
  const record = {}
  for (const side of Object.values(sides)) {
    const { label, source } = side
    if (side.mode === 'suite' && side.version !== version)
      flag('stale', label + ' suite is version ' + brief(side.version) + ', not ' + version)
    if (!source) flag('partial', label + ' has no source attestation (the tree it was built from)')
    else if (source.tree === undefined) flag('partial', label + ' source attestation names no tree')
    else if (!hex(source.tree, 40) || (source.commit !== undefined && !hex(source.commit, 40)))
      flag('defect', label + ' source attestation holds no full tree or commit id')
    else if (Array.isArray(source.drift) && source.drift.length)
      flag('stale', label + ' build reports ' + source.drift.length + ' files that differ from its tree')
    else if (source.version !== undefined && source.version !== version)
      flag('stale', label + ' attests version ' + brief(source.version) + ', not ' + version)
    if (side.mode === 'runs' && side.since === undefined)
      flag('partial', label + ' run folders carry no build time, so their freshness is unproven')
    record[side.key] = {
      mode: side.mode,
      // Folder names only: the report may travel, and local paths stay out of evidence.
      folders: side.folders.map(folder => basename(folder)),
      commit: source?.commit,
      tree: source?.tree,
      since: Number.isFinite(side.since) ? new Date(side.since).toISOString() : undefined
    }
  }
  // The tree is the source content. Two commits of one tree built the same inputs.
  const { win, mac } = sides
  if ([win, mac].every(side => hex(side.source?.tree, 40)) && win.source.tree !== mac.source.tree)
    flag(
      'stale',
      'Windows built tree ' + win.source.tree.slice(0, 9) + ' and macOS ' + mac.source.tree.slice(0, 9)
    )
  // Each record must be its platform's own. A shared executable digest is a copy.
  if (win.mode === 'suite') {
    const b = win.build
    if (b.arch !== undefined || b.archiveSHA256 !== undefined)
      flag('synthetic', 'The Windows suite holds a macOS build record')
    else if (![b.executable, b.asar, b.node].every(value => hex(value, 64)))
      flag('partial', 'The Windows build record lacks executable, ASAR or Node digests')
  }
  if (mac.mode === 'suite') {
    const b = mac.build
    if (b.node !== undefined || b.adapter !== undefined)
      flag('synthetic', 'The macOS suite holds a Windows build record')
    else if (b.arch !== 'arm64' || ![b.executable, b.archiveSHA256].every(value => hex(value, 64)))
      flag('partial', 'The macOS build record lacks arm64, executable or archive digests')
  }
  if (win.mode === 'suite' && mac.mode === 'suite' && hex(win.build.executable, 64))
    if (win.build.executable === mac.build.executable)
      flag('synthetic', 'Both suites claim one executable, which native builds cannot share')
  if (!packages) return record
  // A release folder holds the shipped packages. The suites must have tested them.
  const exe = join(packages, 'Windows', 'AG Desktop', 'AG Desktop.exe')
  if (win.mode !== 'suite') flag('partial', 'A release check needs the Windows suite')
  else if (!existsSync(exe))
    flag('partial', 'The Windows package is missing: Windows/AG Desktop/AG Desktop.exe')
  else if (fileDigest(exe) !== win.build.executable)
    flag('stale', 'The Windows suite tested another AG Desktop.exe than the one in the release')
  const saved = join(packages, 'macOS', 'mac-package.json')
  if (mac.mode !== 'suite') flag('partial', 'A release check needs the macOS suite')
  else if (!existsSync(saved)) flag('partial', 'The macOS package record is missing: macOS/mac-package.json')
  else {
    const app = JSON.parse(readFileSync(saved, 'utf8'))
    const moved = Object.keys(app).filter(key => !isDeepStrictEqual(app[key], mac.build[key]))
    const archive = join(packages, 'macOS', String(app.archive))
    if (moved.length) flag('stale', 'The macOS suite tested another app: ' + moved.slice(0, 4).join(', '))
    else if (!existsSync(archive)) flag('partial', 'The macOS archive is missing: macOS/' + app.archive)
    else if (fileDigest(archive) !== mac.build.archiveSHA256)
      flag('stale', 'The macOS suite tested another archive than ' + app.archive)
  }
  return record
}

// Item 7 pins the three patched DSH clients to the staged Windows runtime, as the
// gallery does, when the release folder holds that runtime and its inventory.
function stagedClients(packages, add) {
  const runtime = join(packages, 'Windows', 'AG Desktop', 'resources', 'runtime')
  const inventory = join(packages, 'evidence', 'native-components.json')
  if (!existsSync(runtime) || !existsSync(inventory)) return undefined
  try {
    return approvalClients(runtime, JSON.parse(readFileSync(inventory, 'utf8')).presentation)
  } catch (error) {
    add(
      'stale',
      'provenance',
      'The staged Windows clients differ from native-components.json: ' + reason(error)
    )
  }
}

// The verdict for a Windows side and a macOS side from readSide. `packages` is the
// release folder holding Windows/ and macOS/, when the sides are its suites.
export function crossScreens({
  win,
  mac,
  version,
  packages,
  clients,
  customerBuilds,
  checks = screenChecks,
  pairing = screenPairing
}) {
  assert.ok(win?.key === 'win' && mac?.key === 'mac', 'Give one Windows side and one macOS side')
  assert.match(String(version), /^\d+\.\d+\.\d+/, 'Give the app version under test')
  const problems = [...win.problems, ...mac.problems]
  const add = (level, scope, message, side) => problems.push({ level, scope, ...(side && { side }), message })
  const sides = { win, mac }
  const provenance = checkProvenance(sides, { version, packages, add })
  clients ??= packages ? stagedClients(packages, add) : undefined
  const screens = checks.map(row =>
    pairScreen(row, sides, { version, pairing, clients, add, customerBuilds })
  )
  // A complete suite also answers to the suite screen gate, which pins each receipt
  // to the one run that asked for it with the arguments from qa-screens.mjs.
  if (checks === screenChecks)
    for (const side of [win, mac])
      if (side.mode === 'suite' && !problems.some(p => p.side === side.key))
        try {
          const named = new Map(checks.map(row => [screenReceipt(row), row.name]))
          verifyScreens({
            suite: side.suite,
            check: name => JSON.parse(side.captures.get(named.get(name)).receipt.bytes),
            mac: side.key === 'mac'
          })
        } catch (error) {
          add('defect', side.key, side.label + ' fails the suite screen gate: ' + reason(error))
        }
  for (const screen of screens)
    screen.status = worst(problems.filter(p => p.scope === screen.name).map(p => p.level))
  const items = [...new Set(checks.map(row => row.item))].map(item => {
    const rows = screens.filter(screen => screen.item === item)
    return { item, status: worst(rows.map(row => row.status)), screens: rows.map(row => row.name) }
  })
  const count = list =>
    Object.fromEntries(['match', ...verdicts].map(s => [s, list.filter(x => x.status === s).length]))
  return {
    verdict: worst(problems.map(p => p.level)),
    version,
    items: items.length,
    receipts: screens.length,
    counts: { items: count(items), receipts: count(screens) },
    provenance: {
      status: worst(problems.filter(p => ['provenance', 'win', 'mac'].includes(p.scope)).map(p => p.level)),
      ...provenance,
      compared: ['source tree', 'app version', 'Electron and the three patched DSH clients (item 7)'],
      notCompared:
        'Executables, Node, archives, ASAR and bundle digests are per-OS build outputs, checked on their own platform only.'
    },
    itemStatus: items,
    screens,
    problems
  }
}

const usage =
  'Usage: qa-cross-screens.mjs <release folder> | --win <folder>... --mac <folder>... ' +
  '[--win-source <file>] [--mac-source <file>] [--win-since <time>] [--mac-since <time>] [--version <x.y.z>] [--report <file>]'
if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      win: { type: 'string', multiple: true },
      mac: { type: 'string', multiple: true },
      'win-source': { type: 'string' },
      'mac-source': { type: 'string' },
      'win-since': { type: 'string' },
      'mac-since': { type: 'string' },
      version: { type: 'string' },
      report: { type: 'string' }
    }
  })
  const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  const when = text => (text === undefined ? undefined : /^\d+(\.\d+)?$/.test(text) ? Number(text) : text)
  let folders, packages
  if (positionals.length) {
    assert.ok(positionals.length === 1 && !values.win && !values.mac, usage)
    packages = resolve(positionals[0])
    folders = { win: [join(packages, 'evidence', 'native')], mac: [join(packages, 'evidence', 'mac')] }
  } else {
    assert.ok(values.win?.length && values.mac?.length, usage)
    folders = { win: values.win, mac: values.mac }
  }
  // A release folder may keep each attestation as source.json beside its suite.
  const sideOf = key => {
    const named = values[key + '-source']
    const beside = packages && join(folders[key][0], 'source.json')
    const file = named ?? (beside && existsSync(beside) ? beside : undefined)
    return readSide(key, folders[key], {
      source: file && readSource(file),
      since: when(values[key + '-since'])
    })
  }
  const report = crossScreens({
    win: sideOf('win'),
    mac: sideOf('mac'),
    version: values.version ?? own,
    packages
  })
  const text = JSON.stringify(report, null, 2) + '\n'
  if (values.report) writeFileSync(values.report, text)
  process.stdout.write(text)
  const counted = Object.entries(report.counts.receipts).filter(([, n]) => n)
  console.error(
    'Cross-OS screens: ' +
      report.verdict +
      ' · ' +
      counted.map(([state, n]) => n + ' ' + state).join(', ') +
      ' of ' +
      report.receipts +
      ' receipts · provenance ' +
      report.provenance.status
  )
  process.exitCode = report.verdict === 'match' ? 0 : 1
}
