// Item 7, the shared approval menu. verifyApprovals() reads one build's
// screen-approvals-100.json, compareApprovals() pairs the Windows and macOS
// builds and the frame checks read the PNG headers. Node built-ins and the
// shared spec only: no Electron, display, OS path or network. QA, the gallery
// and a person holding two output folders all run the same code.
//
// Strict, and identical on both builds: the five modes, their order and labels,
// the glyph artwork (16px box, 1.8 stroke), the 28px trigger, the 34px rows,
// padding, gap, glyph and text alignment, the single check, the menu semantics,
// the confirmation gates and a 1250x769 CSS px light English viewport at device
// scale 1. Free to differ: native font stack, accent colour, focus ring and
// elevation. Of those only the font stack reaches a receipt, as the width of a
// trigger's text, and that is the only value left out of the pairing. Colour,
// ring and shadow are never measured. A shared hash never stands in for a
// native capture.
//
// The extra probes at a forced 1.25, 1.5, 1.75 or 2 (screen-approvals-125 to -200)
// pin the same values but compare them in whole device pixels, which is all a
// fractional display can show, and their receipts keep every raw reading. See
// approvalNear() and scaledView(). Device scale 1 is never rounded.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { crc32 } from 'node:zlib'
import { approvalIcon, approvalModes, approvalOrder, approvalWeight } from '../src/approval.ts'

// The probe forces the device scale, so a Retina Mac and a 100% Windows display
// capture the same frames. A forced scale also suffixes the receipt name only.
export const approvalScale = 1
export const approvalViewport = [1250, 769]
export const approvalPixels = approvalViewport.map(n => n * approvalScale)
export const approvalReceipt = 'screen-approvals-' + approvalScale * 100
// The scales electron-native.mjs accepts for --frame-scale.
export const approvalScales = [approvalScale, 1.25, 1.5, 1.75, 2]
export const scaledReceipt = scale => 'screen-approvals-' + scale * 100

// At a fractional scale Chromium lays the menu out in device pixels and reports CSS
// px through float32: the 28px trigger reads 28.000001907348633 at 1.75 (49 device
// px). A reading then matches when it rounds to the same device pixel, less than
// half a device pixel away. A 1px error is 1.25 to 2 device pixels and never does.
export function approvalNear(actual, expected, scale = approvalScale) {
  if (scale === approvalScale) return actual === expected
  return Number.isFinite(actual) && Math.abs(actual - expected) * scale < 0.5
}
// Windows sizes the view in whole device pixels, so 1250x769 CSS px is 1562.5x961.25
// at 1.25 and Chromium reports the 962 rows as innerHeight 770 (769.6). A scaled view
// must be the floor or the ceiling of the target on each axis: exact at 1 and 2.
export const scaledView = (device, scale) =>
  device.length === 2 &&
  device.every((n, i) => Number.isInteger(n) && Math.abs(n - approvalViewport[i] * scale) < 1)
// Equality at device scale 1, the same device pixel otherwise.
function same(actual, expected, message, scale) {
  if (scale === approvalScale) assert.equal(actual, expected, message)
  else assert.ok(approvalNear(actual, expected, scale), message + ': ' + actual + ' at device scale ' + scale)
}
function samePair(actual, expected, message, scale) {
  if (scale === approvalScale) assert.deepEqual(actual, expected, message)
  else expected.forEach((value, i) => same(actual[i], value, message, scale))
}
const atLeast = (actual, minimum, scale) =>
  scale === approvalScale ? actual >= minimum : (actual - minimum) * scale > -0.5
// How many different widths. At a fractional scale the widest and the narrowest
// reading must share a device pixel to count as one; 2 then stands for "several".
function distinct(values, scale) {
  if (scale === approvalScale) return new Set(values).size
  if (!values.length) return 0
  return (Math.max(...values) - Math.min(...values)) * scale < 0.5 ? 1 : 2
}

const zh = key => approvalModes[key].zh
const label = key => approvalModes[key].en
// Full access and Auto review first ask for acknowledgement, in probe order.
const guarded = ['full', 'auto']
export const approvalShots = {
  ...Object.fromEntries(
    approvalOrder.flatMap(key => [
      ...(guarded.includes(key) ? [['approval-' + key + '-guard', zh(key) + ' · 启用前确认']] : []),
      ['approval-' + key + '-open', zh(key) + ' · 菜单展开'],
      ['approval-' + key + '-closed', zh(key) + ' · 收起']
    ])
  ),
  'approval-command': '/permission · 同一套图标',
  'approval-dark': '深色 · 菜单展开',
  'approval-settings': '常规设置 · 四项预设',
  'approval-graph': '指挥图 · 全图权限',
  'approval-graph-ask': '指挥图 · 已选每次询问'
}
export const approvalFrames = Object.keys(approvalShots).map(name => 'en-screen-' + name)

const text = value => typeof value === 'string'
const pair = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite)
const modes = rows => JSON.stringify(Array.isArray(rows) ? rows.map(row => row?.mode ?? row?.key) : rows)

// A malformed row must fail as an assertion that names the row, never as a TypeError.
function measured(row, info) {
  assert.ok(row && typeof row === 'object' && !Array.isArray(row), info + ' is not a measurement')
  assert.equal(row.count, 1, info + ' needs exactly one approval glyph')
  assert.ok(approvalOrder.includes(row.mode), info + ' has no known mode')
  assert.ok([row.size, row.icon, row.offset].every(pair), info + ' lacks a geometry pair')
  assert.ok(
    [row.label, row.padding, row.gap, row.weight, row.path].every(text) &&
      [row.marker, row.labelLeft].every(Number.isFinite) &&
      [row.fit, row.visible, row.focus].every(value => typeof value === 'boolean') &&
      [row.spoken, row.current].every(value => value === null || text(value)),
    info + ' lacks a measurement'
  )
}
function glyph(row, key, info, scale) {
  measured(row, info)
  assert.equal(row.mode, key, info + ' shows the wrong mode')
  samePair(row.icon, [approvalIcon.width, approvalIcon.height], info + ' glyph box', scale)
  assert.equal(row.path, approvalModes[key].path, info + ' glyph artwork')
  assert.equal(row.weight, approvalWeight + 'px', info + ' stroke weight')
  assert.ok(row.visible && row.fit, info + ' glyph or label is hidden or clipped')
  assert.ok(Math.abs(row.offset[1]) <= 0.5, info + ' glyph is not centred on its row')
}
// The 28px composer trigger. Width follows the font and is not pinned.
function trigger(row, key, info, scale) {
  glyph(row, key, info, scale)
  assert.equal(row.label, label(key), info + ' label')
  assert.ok(row.spoken?.endsWith(label(key)) && row.spoken.length > label(key).length, info + ' name')
  same(row.size[1], 28, info + ' height', scale)
  assert.ok(atLeast(row.size[0], 80, scale), info + ' width')
  assert.equal(row.padding, '0px 4px 0px 12px', info + ' padding')
  assert.equal(row.gap, '4px', info + ' gap')
  same(row.offset[0], 12, info + ' glyph inset', scale)
  same(row.labelLeft, 32, info + ' text column', scale)
  assert.ok(row.marker === 0 && row.current === null, info + ' carries no selection marker')
}
// A 34px menu row. 184px is the 192px minimum menu less its 4px list padding.
function item(row, key, current, info, scale) {
  glyph(row, key, info, scale)
  assert.equal(row.label, label(key) + (key === 'auto' ? ' EXP' : ''), info + ' label')
  assert.equal(row.marker, Number(key === current), info + ' check')
  assert.equal(row.current, key === current ? 'true' : null, info + ' aria-current')
  assert.equal(row.padding, '6px 8px', info + ' padding')
  assert.equal(row.gap, '6px', info + ' gap')
  same(row.size[1], 34, info + ' height', scale)
  assert.ok(atLeast(row.size[0], 184, scale), info + ' width')
  same(row.offset[0], 8, info + ' glyph inset', scale)
  same(row.labelLeft, 30, info + ' text column', scale)
}
function menu(key, opened, s, where, scale) {
  assert.ok(s && typeof s === 'object' && Array.isArray(s.rows), where + ' is not a menu state')
  assert.equal(s.has, 'menu', where + ' aria-haspopup')
  assert.equal(s.open, String(opened), where + ' aria-expanded')
  trigger(s.trigger, key, where + ' trigger', scale)
  assert.deepEqual(
    s.rows.map(row => row?.mode),
    opened ? approvalOrder : [],
    where + ' rows ' + modes(s.rows)
  )
  s.rows.forEach((row, i) => item(row, approvalOrder[i], key, where + ' row ' + i, scale))
  const widths = s.rows.map(row => row.size[0])
  assert.equal(distinct(widths, scale), Number(opened), where + ' row widths')
}
// innerWidth and innerHeight as Chromium rounds them, the raw visual viewport and
// the view in whole device pixels must agree, and the view must fit scaledView().
function scaledEnvironment(env, scale) {
  assert.ok([env.viewport, env.visual, env.device].every(pair), 'The receipt lacks its raw viewport')
  const raw = 'Logical viewport ' + env.viewport + ', visual ' + env.visual + ', device ' + env.device
  assert.deepEqual(
    env.device,
    env.visual.map(n => Math.round(n * scale)),
    raw + ' disagree at ' + scale
  )
  assert.ok(
    env.viewport.every((n, i) => Math.abs(n - env.visual[i]) < 1),
    raw + ' disagree'
  )
  assert.ok(scaledView(env.device, scale), raw + ' is not 1250x769 CSS px at ' + scale)
}
function environment(env, expected, scale) {
  assert.ok(env && typeof env === 'object', 'The receipt has no environment')
  if (scale === approvalScale) assert.deepEqual(env.viewport, approvalViewport, 'Logical viewport')
  else scaledEnvironment(env, scale)
  assert.equal(env.dpr, scale, 'Device pixel ratio')
  assert.match(env.lang, /^en(?:-|$)/, 'Language')
  assert.equal(env.theme, 'light', 'Theme')
  assert.match(env.electron, /^\d+\.\d+\.\d+$/, 'Electron version')
  assert.match(env.version, /^\d+\.\d+\.\d+/, 'App version')
  assert.match(env.clientsSHA256, /^[0-9a-f]{64}$/, 'Combined digest of the three DSH clients')
  if (expected.version) assert.equal(env.version, expected.version, 'App version under test')
  if (expected.clients) assert.equal(env.clientsSHA256, expected.clients, 'Staged DSH clients')
}
function results(rows, scale) {
  assert.ok(Array.isArray(rows), 'The receipt has no mode results')
  assert.deepEqual(
    rows.map(row => row?.mode),
    approvalOrder,
    'Mode results ' + modes(rows)
  )
  for (const { mode: key, opened, closed } of rows) {
    menu(key, true, opened, key + ' open', scale)
    menu(key, false, closed, key + ' closed', scale)
    assert.equal(closed.trigger.focus, true, key + ' Escape did not return focus to the trigger')
  }
  const widths = rows.map(row => row.opened.rows[0].size[0])
  assert.equal(distinct(widths, scale), 1, 'Menu width follows the mode')
}
// The /permission list: same five glyphs in the same order. The description text
// belongs to the runtime, so only the label and the EXP badge are pinned here;
// compareApprovals() still requires both builds to show identical rows.
function commands(rows) {
  assert.deepEqual(
    Array.isArray(rows) && rows.map(row => row?.mode),
    approvalOrder,
    '/permission rows ' + modes(rows)
  )
  for (const { mode: key, label: shown } of rows) {
    const lines = String(shown).split('\n').filter(Boolean)
    assert.equal(lines[0], label(key), '/permission ' + key + ' label')
    assert.equal(lines[1] === 'EXP', key === 'auto', '/permission ' + key + ' EXP badge')
  }
}
// General settings list the four persisted presets. Auto review is a runtime capability.
function persisted(rows, scale) {
  assert.deepEqual(
    Array.isArray(rows) && rows.map(row => row?.mode),
    approvalOrder.slice(0, 4),
    'Settings rows ' + modes(rows)
  )
  rows.forEach((row, i) => item(row, approvalOrder[i], 'workspace', 'settings row ' + i, scale))
  const widths = rows.map(row => row.size[0])
  assert.equal(distinct(widths, scale), 1, 'Settings row widths')
}
function diagram(rows) {
  assert.deepEqual(
    Array.isArray(rows) && rows.map(row => row?.key),
    ['inherit', ...approvalOrder],
    'Graph rows ' + modes(rows)
  )
  assert.ok(
    rows.every(row => row.fit === true),
    'Graph row clipped'
  )
  // Follow session shows the session's own glyph. Every other row shows its own.
  assert.ok(approvalOrder.includes(rows[0].mode), 'Follow session glyph')
  for (const row of rows.slice(1)) assert.equal(row.mode, row.key, 'Graph glyph for ' + row.key)
}

// One build's receipt: `result` and `calls` of screen-approvals-100.json. The
// optional `version` (or a suite that has one) and `clients` pin the build under test.
// `scale` (1.25 to 2) reads one of the extra receipts in whole device pixels instead.
export function verifyApprovals(result, calls, context = {}) {
  const scale = context.scale ?? approvalScale
  assert.ok(approvalScales.includes(scale), 'Unknown device scale ' + scale)
  assert.ok(result && typeof result === 'object', 'The receipt has no result')
  assert.deepEqual(calls, [], 'The idle approval session must not reach a model')
  const expected = { version: context.version ?? context.suite?.version, clients: context.clients }
  environment(result.env, expected, scale)
  results(result.results, scale)
  assert.deepEqual(
    result.gates,
    guarded.map(mode => ({
      mode,
      cancelPreserved: approvalOrder[approvalOrder.indexOf(mode) - 1],
      confirmationRequired: true
    })),
    'Cancel must keep the old mode and the confirmation must need acknowledgement'
  )
  commands(result.slash)
  menu('workspace', true, result.dark, 'dark', scale)
  same(
    result.dark.rows[0].size[0],
    result.results[0].opened.rows[0].size[0],
    'The dark menu changes width',
    scale
  )
  persisted(result.settings, scale)
  diagram(result.graph)
}

// Trigger width tracks the native font stack, so a trigger is compared without it.
// Menu rows are compared in full, width included: the 192px minimum menu fixes it,
// and a font wide enough to change it is a difference to look at, not to hide.
// Where the focus lands is behaviour and is compared. Each build holds the glyph to
// half a pixel of vertical centre, so that sub-pixel reading is not compared again.
function portable({ size, offset, ...rest }, row) {
  return { ...rest, height: size[1], left: offset[0], ...(row && { width: size[0] }) }
}
function sameMenu(a, b, where) {
  assert.deepEqual([a.open, a.has], [b.open, b.has], where + ' menu semantics')
  assert.deepEqual(portable(a.trigger), portable(b.trigger), where + ' trigger')
  assert.equal(a.rows.length, b.rows.length, where + ' row count')
  sameRows(a.rows, b.rows, where)
}
function sameRows(a, b, where) {
  a.forEach((row, i) => assert.deepEqual(portable(row, true), portable(b[i], true), where + ' row ' + i))
}
const environments = ['viewport', 'dpr', 'lang', 'theme', 'electron', 'version', 'clientsSHA256']

// The Windows and macOS receipts, in either order. Each must pass on its own and
// agree with the other in everything except what a native font stack may change.
export function compareApprovals(left, right, context = {}) {
  const builds = [left, right]
  assert.deepEqual(
    builds.map(build => build?.name),
    ['approvals', 'approvals'],
    'Receipt names'
  )
  assert.deepEqual(
    builds.map(build => build.platform + '/' + build.arch).sort(),
    ['darwin/arm64', 'win32/x64'],
    'One receipt from each shipped build'
  )
  for (const build of builds) verifyApprovals(build.result, build.calls, context)
  const [a, b] = [left.result, right.result]
  for (const key of environments)
    assert.deepEqual(a.env[key], b.env[key], key + ' differs between the two builds')
  a.results.forEach((x, i) => {
    sameMenu(x.opened, b.results[i].opened, x.mode + ' open')
    sameMenu(x.closed, b.results[i].closed, x.mode + ' closed')
  })
  assert.deepEqual(a.gates, b.gates, 'Confirmation gates')
  assert.deepEqual(a.slash, b.slash, '/permission rows')
  sameMenu(a.dark, b.dark, 'dark')
  sameRows(a.settings, b.settings, 'settings')
  assert.deepEqual(a.graph, b.graph, 'Graph rows')
  return {
    modes: [...approvalOrder],
    frames: approvalFrames.length,
    viewport: a.env.viewport,
    dpr: a.env.dpr,
    electron: a.env.electron,
    clientsSHA256: a.env.clientsSHA256
  }
}

// The probe hashes these three patched DSH clients, in this order, from AG_SHIPPED.
// With the component inventory's `presentation` it also checks every file against
// the digest the release declared.
const clientNames = ['permission-presets', 'commands', 'primitives']
export function approvalClients(runtime, presentation) {
  const hash = createHash('sha256')
  for (const name of clientNames) {
    const dir = 'dsh-client-ui-' + name
    const bytes = readFileSync(join(runtime, 'node_modules', '@deepseek-ai', dir, 'lib', 'client.js'))
    if (presentation) {
      const declared = presentation.find(entry => entry.name === dir)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), declared?.sha256, dir)
    }
    hash.update(bytes)
  }
  return hash.digest('hex')
}

// PNG header only: signature, a checksummed IHDR and its dimensions.
export function readPng(bytes, name = 'image') {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length > 33, name + ' is not a PNG file')
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', name + ' signature')
  assert.ok(bytes.readUInt32BE(8) === 13 && bytes.toString('latin1', 12, 16) === 'IHDR', name + ' header')
  assert.equal(bytes.readUInt32BE(29), crc32(bytes.subarray(12, 29)), name + ' header checksum')
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}
// Every frame must really be 1250x769 device pixels, not merely claim it.
export function verifyFrames(read, names = approvalFrames, pixels = approvalPixels) {
  for (const name of names) {
    const { width, height } = readPng(read(name + '.png'), name)
    assert.deepEqual([width, height], pixels, name + ' is not ' + pixels.join('x') + ' pixels')
  }
}
// At a forced scale every frame is the view the receipt measured, in whole device
// pixels: the floor or the ceiling of 1250x769 CSS px (2500x1538 exactly at 2).
export function verifyScaledFrames(read, scale, device, names = approvalFrames) {
  assert.ok(approvalScales.includes(scale) && scale !== approvalScale, 'Unknown device scale ' + scale)
  for (const name of names) {
    const { width, height } = readPng(read(name + '.png'), name)
    const size = width + 'x' + height
    assert.ok(scaledView([width, height], scale), name + ' is ' + size + ', not 1250x769 CSS px at ' + scale)
    if (device) assert.deepEqual([width, height], device, name + ' is ' + size + ', not the measured view')
  }
}

// The patterns the suite's check() applies to every JSON receipt, the Mac-only ones
// included, for output that never reaches a suite.
const leak =
  /Bearer\s+|[A-Za-z]:\\\\Users\\\\|[?&](?:code|state)=|"(?:access_token|refresh_token|password|api_key)"\s*:|\/private\/tmp\/|\/Users\//i
// One build's output folder: fresh receipt and frames, then the checks above.
// With a `scale` from 1.25 to 2 it reads that probe's receipt (screen-approvals-125 …).
export function verifyApprovalOutput(dir, { since = 0, version, platform, arch, clients, scale } = {}) {
  const scaled = scale !== undefined && scale !== approvalScale
  const files = [
    scaledReceipt(scaled ? scale : approvalScale) + '.json',
    ...approvalFrames.map(name => name + '.png')
  ]
  for (const file of files)
    assert.ok(statSync(join(dir, file)).mtimeMs >= since - 1, 'Stale output for ' + file)
  const raw = readFileSync(join(dir, files[0]), 'utf8')
  assert.doesNotMatch(raw, leak, 'The receipt contains a path or credential')
  const receipt = JSON.parse(raw)
  assert.equal(receipt?.name, 'approvals', 'Receipt name')
  if (platform) assert.deepEqual([receipt.platform, receipt.arch], [platform, arch])
  verifyApprovals(receipt.result, receipt.calls, { version, clients, ...(scaled && { scale }) })
  const read = name => readFileSync(join(dir, name))
  if (scaled) verifyScaledFrames(read, scale, receipt.result.env.device)
  else verifyFrames(read)
  return receipt
}

// node scripts/qa-approvals.mjs <output-folder> [<other-output-folder>]
// One folder: check that build. Two: check both and pair them, in either order.
// node scripts/qa-approvals.mjs --scale=1.75 <output-folder>: one extra probe, unpaired.
if (import.meta.main) {
  const flag = process.argv.find(arg => arg.startsWith('--scale='))
  const scale = flag ? Number(flag.slice(8)) : approvalScale
  const dirs = process.argv
    .slice(2)
    .filter(arg => arg !== flag)
    .map(dir => resolve(dir))
  assert.ok(approvalScales.includes(scale), 'Unknown device scale ' + flag)
  assert.ok(
    dirs.length === 1 || (dirs.length === 2 && scale === approvalScale),
    'Usage: qa-approvals.mjs [--scale=<1.25|1.5|1.75|2>] <folder> [<other folder>]'
  )
  const receipts = dirs.map(dir => verifyApprovalOutput(dir, { scale }))
  const at =
    scale === approvalScale ? [] : ['at device scale', scale, receipts[0].result.env.device.join('x')]
  for (const [i, r] of receipts.entries())
    console.log('Verified', r.platform + '/' + r.arch, 'in', dirs[i], approvalFrames.length, 'frames', ...at)
  if (receipts.length === 2) console.log('Paired', JSON.stringify(compareApprovals(...receipts)))
}
