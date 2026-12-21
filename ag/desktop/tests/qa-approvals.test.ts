import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { approvalIcon, approvalModes, approvalOrder, approvalWeight } from '../src/approval.ts'
import { syntheticApprovals } from './strike-a4-synthetic.ts'

// Item 7 offline QA gate. Keep the original Windows receipt as a negative
// control. The other cases use synthetic artwork with its recorded geometry.
const gate = await import(new URL('../scripts/qa-approvals.mjs', import.meta.url).href)
const screens = await import(new URL('../scripts/qa-screens.mjs', import.meta.url).href)
const script = fileURLToPath(new URL('../scripts/qa-approvals.mjs', import.meta.url))
const saved = new URL('./fixtures/screen-approvals-100.json', import.meta.url)
const fixture = syntheticApprovals()
const { verifyApprovals, compareApprovals, approvalClients, readPng, verifyFrames } = gate
const { approvalFrames, approvalPixels, approvalReceipt, approvalShots, verifyApprovalOutput } = gate

const take = (): any => structuredClone(fixture)
const at = (r: any, mode: string) => r.result.results[approvalOrder.findIndex(key => key === mode)]
const open = (r: any, mode: string) => at(r, mode).opened
const rows = (r: any, mode: string): any[] => open(r, mode).rows
const trig = (r: any, mode: string) => open(r, mode).trigger
const gates = (r: any): any[] => r.result.gates
const pairs = (r: any): any[] => r.result.results.flatMap((x: any) => [x.opened, x.closed])
const states = (r: any): any[] => [...pairs(r), r.result.dark]
const wide = (list: any[], width: number) => list.forEach(x => (x.size = [width, 34]))
const everyRow = (r: any, change: (row: any) => unknown) => {
  for (const s of states(r)) s.rows.forEach(change)
  r.result.settings.forEach(change)
}

test('the historical Windows capture fails the current artwork gate', () => {
  const { result, calls } = JSON.parse(readFileSync(saved, 'utf8'))
  assert.throws(() => verifyApprovals(result, calls), { name: 'AssertionError', message: /glyph artwork/ })
})

test('synthetic approval rows pass only with the expected version and client digest', () => {
  const { result, calls, platform, arch, name } = take()
  assert.deepEqual([platform, arch, name], ['win32', 'x64', 'approvals'])
  assert.deepEqual(result.env.viewport, [1250, 769])
  assert.equal(result.env.dpr, 1)
  verifyApprovals(result, calls)
  verifyApprovals(result, calls, { suite: { version: result.env.version }, mac: false })
  verifyApprovals(result, calls, { version: result.env.version, clients: result.env.clientsSHA256 })
  const stale = { suite: { version: '0.7.1' } }
  assert.throws(() => verifyApprovals(result, calls, { version: '0.8.1' }), /App version under test/)
  assert.throws(() => verifyApprovals(result, calls, stale), /App version under test/)
  assert.throws(() => verifyApprovals(result, calls, { clients: 'f'.repeat(64) }), /Staged DSH clients/)
})

const malformed: [string, (r: any) => unknown, RegExp][] = [
  ['a model call in the idle session', r => r.calls.push({ model: 'x' }), /idle approval session/],
  ['a missing result', r => (r.result = null), /no result/],
  ['a 1280x800 viewport', r => (r.result.env.viewport = [1280, 800]), /Logical viewport/],
  ['a transposed viewport', r => (r.result.env.viewport = [769, 1250]), /Logical viewport/],
  ['a Retina device scale', r => (r.result.env.dpr = 2), /Device pixel ratio/],
  ['a Chinese interface', r => (r.result.env.lang = 'zh'), /Language/],
  ['the dark theme at capture', r => (r.result.env.theme = 'dark'), /Theme/],
  ['no Electron version', r => delete r.result.env.electron, /Electron version/],
  ['an invalid app version', r => (r.result.env.version = 'dev'), /App version/],
  ['no client digest', r => delete r.result.env.clientsSHA256, /DSH clients/],
  ['a short client digest', r => (r.result.env.clientsSHA256 = 'abc'), /DSH clients/],
  ['a missing glyph in the Always ask row', r => (rows(r, 'ask')[2].count = 0), /ask open row 2 needs/],
  ['two glyphs in one row', r => (rows(r, 'read')[0].count = 2), /read open row 0 needs/],
  ['no glyph on the trigger', r => (at(r, 'full').closed.trigger.count = 0), /full closed trigger needs/],
  ['a glyph of another mode', r => (rows(r, 'ask')[3].path = approvalModes.ask.path), /glyph artwork/],
  ['a glyph box of 18px', r => (rows(r, 'ask')[0].icon = [approvalIcon.width + 2, 18]), /glyph box/],
  ['a heavier stroke', r => (rows(r, 'ask')[0].weight = approvalWeight + 0.2 + 'px'), /stroke weight/],
  ['a hidden glyph', r => (rows(r, 'ask')[0].visible = false), /hidden or clipped/],
  ['a clipped label', r => (rows(r, 'auto')[4].fit = false), /hidden or clipped/],
  ['a glyph off the row centre', r => (rows(r, 'ask')[1].offset = [8, 2]), /not centred/],
  ['a glyph inset by 10px', r => (rows(r, 'ask')[1].offset = [10, 0]), /glyph inset/],
  ['a text column at 28px', r => (rows(r, 'ask')[1].labelLeft = 28), /text column/],
  ['a 32px row', r => (rows(r, 'ask')[1].size = [184, 32]), /open row 1 height/],
  ['one row wider than the others', r => (rows(r, 'ask')[1].size = [190, 34]), /row widths/],
  ['a menu narrower than 184px', r => wide(rows(r, 'ask'), 160), /open row 0 width/],
  ['one mode widening the menu', r => wide(rows(r, 'full'), 200), /follows the mode/],
  ['other row padding', r => (rows(r, 'ask')[0].padding = '4px 8px'), /open row 0 padding/],
  ['other row gap', r => (rows(r, 'ask')[0].gap = '8px'), /open row 0 gap/],
  ['a second check', r => (rows(r, 'ask')[0].marker = 1), /open row 0 check/],
  ['no check on the current mode', r => (rows(r, 'ask')[2].marker = 0), /open row 2 check/],
  ['aria-current on another row', r => (rows(r, 'ask')[0].current = 'true'), /open row 0 aria-current/],
  ['no aria-current when current', r => (rows(r, 'ask')[2].current = null), /open row 2 aria-current/],
  ['Auto review without EXP', r => (rows(r, 'ask')[4].label = 'Auto review'), /open row 4 label/],
  ['a renamed mode', r => (rows(r, 'ask')[2].label = 'Ask'), /open row 2 label/],
  ['a trigger without a name', r => (trig(r, 'ask').spoken = null), /trigger name/],
  ['another mode in the trigger name', r => (trig(r, 'ask').spoken = 'Mode: Read'), /trigger name/],
  ['a 30px trigger', r => (trig(r, 'ask').size = [132, 30]), /trigger height/],
  ['another trigger padding', r => (trig(r, 'ask').padding = '0px 8px'), /trigger padding/],
  ['a trigger glyph inset by 8px', r => (trig(r, 'ask').offset = [8, 0]), /trigger glyph inset/],
  ['a selection check on the trigger', r => (trig(r, 'ask').marker = 1), /no selection marker/],
  ['no aria-haspopup', r => (open(r, 'ask').has = null), /aria-haspopup/],
  ['a menu that is not expanded', r => (open(r, 'ask').open = 'false'), /aria-expanded/],
  ['a menu still expanded after Escape', r => (at(r, 'ask').closed.open = 'true'), /aria-expanded/],
  ['rows left behind after Escape', r => (at(r, 'ask').closed.rows = rows(r, 'ask')), /closed rows/],
  ['four rows', r => rows(r, 'ask').pop(), /open rows/],
  ['rows out of order', r => rows(r, 'ask').reverse(), /open rows/],
  ['an empty row', r => (rows(r, 'ask')[0] = null), /open rows/],
  ['a NaN measurement', r => (rows(r, 'ask')[0].size = [NaN, 34]), /geometry pair/],
  ['focus lost after Escape', r => (at(r, 'ask').closed.trigger.focus = false), /return focus/],
  ['modes out of order', r => r.result.results.reverse(), /Mode results/],
  ['a missing mode', r => r.result.results.pop(), /Mode results/],
  ['no confirmation gates', r => (r.result.gates = []), /Cancel must keep/],
  ['Full access cancelling to auto', r => (gates(r)[0].cancelPreserved = 'auto'), /Cancel must keep/],
  ['a gate needing no acknowledgement', r => (gates(r)[1].confirmationRequired = false), /Cancel must/],
  ['/permission rows out of order', r => r.result.slash.reverse(), /permission rows/],
  ['a renamed /permission row', r => (r.result.slash[0].label = 'Read only'), /permission read label/],
  ['Auto review without EXP there', r => (r.result.slash[4].label = 'Auto review'), /EXP badge/],
  ['an EXP badge on Always ask', r => (r.result.slash[2].label = 'Always ask\nEXP'), /EXP badge/],
  ['a closed dark menu', r => (r.result.dark = at(r, 'workspace').closed), /dark aria-expanded/],
  ['a wider dark menu', r => wide(r.result.dark.rows, 190), /dark menu changes width/],
  ['five settings rows', r => r.result.settings.push(r.result.settings[0]), /Settings rows/],
  ['a settings row of another width', r => wide([r.result.settings[1]], 190), /Settings row widths/],
  ['no Follow session row', r => r.result.graph.shift(), /Graph rows/],
  ['a clipped graph row', r => (r.result.graph[2].fit = false), /Graph row clipped/],
  ['a graph row with another glyph', r => (r.result.graph[2].mode = 'read'), /Graph glyph/]
]
for (const [title, change, message] of malformed)
  test('rejects ' + title, () => {
    const r = take()
    change(r)
    assert.throws(() => verifyApprovals(r.result, r.calls), { name: 'AssertionError', message })
  })

test('rejects any other shape as an assertion, never a TypeError', () => {
  const { env } = fixture.result
  const shapes = [undefined, null, 0, 'text', [], {}, { env: {} }, { env }, { env, results: 'x' }]
  for (const shape of [...shapes, { ...fixture.result, slash: null }, { ...fixture.result, graph: 7 }])
    assert.throws(() => verifyApprovals(shape, []), { name: 'AssertionError' })
  assert.throws(() => verifyApprovals(fixture.result, undefined), { name: 'AssertionError' })
})

const mac = (change: (r: any) => unknown = () => {}) => {
  const r = take()
  r.platform = 'darwin'
  r.arch = 'arm64'
  change(r)
  return r
}
test('a Mac receipt that differs only by font width and sub-pixel noise pairs in either order', () => {
  const other = mac(r => {
    for (const s of states(r)) {
      s.trigger.size[0] += 9.5
      s.trigger.offset[1] = 0.25
      s.rows.forEach((x: any) => (x.offset[1] = -0.25))
    }
    r.result.settings.forEach((x: any) => (x.offset[1] = 0.25))
  })
  const paired = compareApprovals(take(), other)
  assert.deepEqual(paired.modes, approvalOrder)
  assert.deepEqual([paired.frames, paired.viewport, paired.dpr], [17, [1250, 769], 1])
  assert.deepEqual(compareApprovals(other, take()), paired)
  const { version, clientsSHA256 } = fixture.result.env
  compareApprovals(take(), other, { version, clients: clientsSHA256 })
  assert.throws(() => compareApprovals(take(), other, { version: '9.9.9' }), /App version under test/)
})

const eachTrigger = (r: any, change: (trigger: any) => unknown) => states(r).forEach(s => change(s.trigger))
// Every change below passes the per-build gate, so only the pairing can reject it.
const unpaired: [string, (m: any) => unknown, RegExp][] = [
  ['two Windows builds', m => (m.platform = 'win32'), /One receipt from each shipped build/],
  ['an Intel Mac', m => (m.arch = 'x64'), /One receipt from each shipped build/],
  ['another receipt', m => (m.name = 'models'), /Receipt names/],
  ['another Electron', m => (m.result.env.electron = '45.8.0'), /electron differs/],
  ['another app build', m => (m.result.env.version = '0.8.1'), /version differs/],
  ['other patched clients', m => (m.result.env.clientsSHA256 = 'b'.repeat(64)), /clientsSHA256 differs/],
  ['menus 8px wider on every mode', m => everyRow(m, x => (x.size = [192, 34])), /read open row 0/],
  ['another accessible name', m => eachTrigger(m, t => (t.spoken = '#' + t.spoken)), /read open trigger/],
  ['focus on another element', m => (trig(m, 'ask').focus = false), /ask open trigger/],
  ['focus left on a row', m => (rows(m, 'ask')[1].focus = true), /ask open row 1/],
  ['another /permission description', m => (m.result.slash[2].label += ' now'), /permission rows/],
  ['another graph row', m => (m.result.graph[0].mode = 'full'), /Graph rows/]
]
for (const [title, change, message] of unpaired)
  test('does not pair ' + title, () => {
    const other = mac(change)
    verifyApprovals(other.result, other.calls)
    for (const pair of [[take(), other] as const, [other, take()] as const])
      assert.throws(() => compareApprovals(...pair), { name: 'AssertionError', message })
  })

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
test('the combined client digest is recomputed from the three staged files in the probe order', () => {
  const runtime = mkdtempSync(join(tmpdir(), 'ag-approval-clients-'))
  try {
    const names = ['permission-presets', 'commands', 'primitives']
    const declared = names.map(name => {
      const dir = join(runtime, 'node_modules', '@deepseek-ai', 'dsh-client-ui-' + name, 'lib')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'client.js'), 'patched ' + name)
      return { name: 'dsh-client-ui-' + name, sha256: digest('patched ' + name) }
    })
    const expected = digest(names.map(name => 'patched ' + name).join(''))
    assert.equal(approvalClients(runtime), expected)
    assert.equal(approvalClients(runtime, declared), expected)
    const wrong = [{ ...declared[1], sha256: '0'.repeat(64) }, declared[0], declared[2]]
    assert.throws(() => approvalClients(runtime, wrong), /dsh-client-ui-commands/)
    assert.throws(() => approvalClients(runtime, declared.slice(0, 2)), /dsh-client-ui-primitives/)
    assert.throws(() => approvalClients(join(runtime, 'missing')), { code: 'ENOENT' })
  } finally {
    rmSync(runtime, { recursive: true, force: true })
  }
})

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), data.length + 8)
  return out
}
// Signature, a checksummed IHDR and IEND. The gate reads nothing beyond the header.
function png(width: number, height: number) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  const signature = Buffer.from('89504e470d0a1a0a', 'hex')
  return Buffer.concat([signature, chunk('IHDR', header), chunk('IEND', Buffer.alloc(0))])
}
test('reads the pixel size from a PNG header and rejects anything else', () => {
  assert.deepEqual(readPng(png(1250, 769)), { width: 1250, height: 769 })
  const flipped = png(1250, 769)
  flipped[20] ^= 1
  const jpeg = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(64)])
  const other = png(1250, 769)
  other.write('IDAT', 12, 'latin1')
  const cases: [string, Buffer | undefined, RegExp][] = [
    ['a JPEG', jpeg, /signature/],
    ['a truncated file', png(1250, 769).subarray(0, 20), /not a PNG/],
    ['a damaged header', flipped, /checksum/],
    ['another first chunk', other, /header/],
    ['nothing', undefined, /not a PNG/]
  ]
  for (const [name, bytes, message] of cases)
    assert.throws(() => readPng(bytes, name), { name: 'AssertionError', message })
})

test('every frame must be 1250x769 device pixels, not only claim to be', () => {
  const frames = Object.fromEntries(approvalFrames.map((name: string) => [name + '.png', png(1250, 769)]))
  const read = (file: string) => frames[file]
  verifyFrames(read)
  assert.deepEqual(approvalPixels, [1250, 769])
  const name = approvalFrames[7]
  const sizes = [
    [2500, 1538],
    [1251, 769],
    [1250, 768],
    [769, 1250]
  ]
  for (const [width, height] of sizes) {
    frames[name + '.png'] = png(width, height)
    assert.throws(() => verifyFrames(read), { message: new RegExp(name + ' is not 1250x769') })
  }
  delete frames[name + '.png']
  assert.throws(() => verifyFrames(read), { name: 'AssertionError', message: /not a PNG file/ })
})

function stage(dir: string, r: any = take(), size = approvalPixels) {
  writeFileSync(join(dir, approvalReceipt + '.json'), JSON.stringify(r, null, 2) + '\n')
  for (const name of approvalFrames) writeFileSync(join(dir, name + '.png'), png(size[0], size[1]))
}
function scratch(body: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'ag-approvals-'))
  try {
    body(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const apple = { platform: 'darwin', arch: 'arm64' }
test('an output folder passes only with a fresh, private, well-sized receipt and frames', () => {
  scratch(dir => {
    stage(dir)
    const here = { platform: 'win32', arch: 'x64', version: fixture.result.env.version }
    assert.equal(verifyApprovalOutput(dir, { since: Date.now() - 5000, ...here }).name, 'approvals')
    assert.throws(() => verifyApprovalOutput(dir, apple), { name: 'AssertionError' })
    const old = new Date(Date.now() - 60000)
    utimesSync(join(dir, approvalFrames[3] + '.png'), old, old)
    assert.throws(() => verifyApprovalOutput(dir, { since: Date.now() - 5000 }), /Stale output for en-screen/)
    stage(dir, take(), [2500, 1538])
    assert.throws(() => verifyApprovalOutput(dir), /is not 1250x769/)
    for (const leak of [
      'Bearer abc',
      'C:\\Users\\fixture-user\\profile',
      '/Users/fixture-user/profile',
      '/private/tmp/x'
    ]) {
      const r = take()
      r.result.slash[0].label += ' ' + leak
      stage(dir, r)
      assert.throws(() => verifyApprovalOutput(dir), /path or credential/)
    }
  })
  scratch(dir => assert.throws(() => verifyApprovalOutput(dir), { code: 'ENOENT' }))
})

test('the command line verifies one folder and pairs two', () => {
  scratch(dir => {
    const win = join(dir, 'win')
    const other = join(dir, 'mac')
    for (const folder of [win, other]) mkdirSync(folder)
    stage(win)
    stage(other, mac())
    const options = { encoding: 'utf8' } as const
    const run = (...folders: string[]) => spawnSync(process.execPath, [script, ...folders], options)
    const one = run(win)
    assert.equal(one.status, 0, one.stderr)
    assert.match(one.stdout, /Verified win32\/x64 .* 17 frames/)
    const both = run(other, win)
    assert.equal(both.status, 0, both.stderr)
    assert.match(both.stdout, /Verified darwin\/arm64/)
    assert.match(both.stdout, /Paired \{"modes":\["read","workspace","ask","full","auto"\],"frames":17/)
    stage(
      other,
      mac(r => (r.result.env.electron = '45.8.0'))
    )
    assert.notEqual(run(win, other).status, 0)
    assert.notEqual(run().status, 0)
    assert.notEqual(run(join(dir, 'missing')).status, 0)
  })
})

test('the suite asks for the approvals screen at device scale 1 and waits for the -100 receipt', () => {
  const asked: any[][] = []
  screens.runScreens((...args: any[]) => asked.push(args))
  const [title, entry, args, reports, shots] = asked.find(call => call[2].includes('--screen=approvals'))!
  assert.match(title, /^Approval menu/)
  assert.equal(entry, 'electron-native')
  assert.deepEqual(args, ['--english', '--frame-scale=1', '--screen=approvals'])
  // The forced scale suffixes the receipt name. The frames keep their plain names.
  assert.deepEqual(reports, ['screen-approvals-100'])
  assert.equal(approvalReceipt, 'screen-approvals-100')
  assert.deepEqual(shots, approvalFrames)
  assert.ok(shots.every((name: string) => /^en-screen-approval-[a-z-]+$/.test(name) && !/-100$/.test(name)))
  assert.deepEqual(screens.screenArgs('approvals'), args)
  // Only approvals force a scale. Every other receipt keeps the default name.
  for (const row of screens.screenChecks.filter((x: any) => x.item !== 7)) {
    assert.ok(!screens.screenArgs(row.name).some((arg: string) => arg.startsWith('--frame-scale')), row.name)
    assert.equal(screens.screenReceipt(row), 'screen-' + row.name)
    assert.ok(
      asked.some(call => call[3][0] === 'screen-' + row.name),
      row.name
    )
  }
  assert.equal(screens.screenChecks.filter((x: any) => x.item === 7).length, 1)
})

test('release appearance uses the retail ASAR exactly once and leaves indicators at native scale', () => {
  const runs: string[][] = []
  screens.runScreens((_: string, __: string, args: string[]) => runs.push(args))
  const forScreen = (name: string) => runs.filter(args => args.includes('--screen=' + name))
  assert.deepEqual(forScreen('appearance'), [['--english', '--customer', '--asar', '--screen=appearance']])
  assert.deepEqual(forScreen('indicators'), [['--english', '--screen=indicators']])
  assert.deepEqual(
    [...new Set(screens.screenChecks.map((row: any) => row.item))],
    [1, 2, 3, 4, 5, 6, 7, 8, 9]
  )
})

test('the probe writes the receipt and frames the suite waits for', () => {
  const read = (file: string) => readFileSync(new URL('./lab/' + file, import.meta.url), 'utf8')
  const writer = read('screens.mjs')
  assert.match(writer, /const suffix = ctx\.frameScale \? '-' \+ Number\(ctx\.frameScale\) \* 100 : ''/)
  assert.match(writer, /join\(output, 'screen-' \+ name \+ suffix \+ '\.json'\)/)
  const lab = read('electron-native.mjs')
  assert.match(lab, /\[[^\]\n]*'approvals'[^\]\n]*\]\.includes\(screen\)/)
  assert.match(lab, /--force-device-scale-factor=' \+ frameScale/)
  // Every frame the probe takes, in the order it takes it, and no other.
  const probe = read('screen-approvals.mjs')
  const each = [...probe.matchAll(/snap\('approval-' \+ mode \+ '-([a-z]+)'\)/g)].map(match => match[1])
  const once = [...probe.matchAll(/snap\('(approval-[a-z-]+)'\)/g)].map(match => match[1])
  assert.deepEqual(each, ['guard', 'open', 'closed'])
  const modes = approvalOrder.flatMap(mode =>
    each
      .filter(name => name !== 'guard' || ['full', 'auto'].includes(mode))
      .map(name => 'approval-' + mode + '-' + name)
  )
  assert.deepEqual(Object.keys(approvalShots), [...modes, ...once])
  assert.equal(approvalFrames.length, 17)
})

test('the gallery shows the approval frames as group 7, after the groups for items 1 to 6', () => {
  const groups: string[][] = screens.screenGroups()
  const titles = groups.map(group => group[0])
  const group = groups[titles.indexOf('07 · 审批选择器')]
  assert.ok(titles.indexOf('06 · 模型与上下文') >= 0 && group)
  assert.ok(titles.indexOf('07 · 审批选择器') > titles.indexOf('06 · 模型与上下文'))
  const ids = group[2].split('\n').map(line => line.split(' ')[0])
  assert.deepEqual(ids, approvalFrames)
  assert.equal(new Set(ids).size, 17)
  assert.ok(group[2].split('\n').every(line => /^en-screen-approval-[a-z-]+ \S/.test(line)))
  assert.match(group[1], /1250×769/)
})

test('captured frames are checked against their pinned size by header, not by name', () => {
  const files: Record<string, Buffer> = {}
  for (const row of screens.screenChecks.filter((x: any) => x.pixels))
    for (const shot of Object.keys(row.shots))
      files['en-screen-' + shot + '.png'] = png(row.pixels[0], row.pixels[1])
  screens.verifyScreenFrames(files)
  const name = approvalFrames[0] + '.png'
  files[name] = png(1250 * 2, 769 * 2)
  assert.throws(() => screens.verifyScreenFrames(files), /is not 1250x769/)
  delete files[name]
  assert.throws(() => screens.verifyScreenFrames(files), /not a PNG file/)
})

test('a single screen run is held to the suite gate, and other screens are left alone', () => {
  scratch(dir => {
    const here = { platform: 'win32', arch: 'x64' }
    assert.equal(screens.checkScreenOutput('graph', dir, here), undefined)
    assert.equal(screens.checkScreenOutput('not-listed', dir, here), undefined)
    assert.throws(() => screens.checkScreenOutput('approvals', dir, here), { code: 'ENOENT' })
    stage(dir)
    assert.equal(screens.checkScreenOutput('approvals', dir, here).name, 'approvals')
    assert.throws(() => screens.checkScreenOutput('approvals', dir, apple), { name: 'AssertionError' })
  })
})

// The extra probes at a forced fractional scale. Chromium lays the menu out in device
// pixels and reports CSS px through float32, and Windows sizes the view in whole device
// pixels. Each receipt below is the 100% receipt read back that way, with the raw views
// the hidden customer-ASAR runs settled on (2026-12-14, acceptance/07/fractional).
const { approvalNear, approvalScales, scaledReceipt, scaledView, verifyScaledFrames } = gate
const fractional = [1.25, 1.5, 1.75, 2]
const f32 = Math.fround
const reading = (css: number, scale: number) => f32(f32(css * scale) * f32(1 / scale))
const views: Record<string, { viewport: number[]; visual: number[]; device: number[] }> = {
  1.25: { viewport: [1250, 770], visual: [1249.5999755859375, 769.5999755859375], device: [1562, 962] },
  1.5: { viewport: [1250, 769], visual: [1250, 769.3333129882812], device: [1875, 1154] },
  1.75: { viewport: [1250, 769], visual: [1250.2857666015625, 769.1428833007812], device: [2188, 1346] },
  2: { viewport: [1250, 769], visual: [1250, 769], device: [2500, 1538] }
}
const measuredRows = (r: any) => [...states(r).flatMap(s => [s.trigger, ...s.rows]), ...r.result.settings]
function scaled(scale: number, change: (r: any) => unknown = () => {}) {
  const r = take()
  change(r)
  Object.assign(r.result.env, structuredClone(views[scale]), { dpr: scale })
  for (const row of measuredRows(r))
    for (const key of ['size', 'icon', 'offset'])
      row[key] = Array.isArray(row[key]) ? row[key].map((n: any) => reading(n, scale)) : row[key]
  for (const row of measuredRows(r)) row.labelLeft = reading(row.labelLeft, scale)
  return r
}
const check = (r: any, scale: number) => verifyApprovals(r.result, r.calls, { scale })

test('the float32 reading reproduces the raw 1.75 receipt that failed exact equality', () => {
  assert.equal(reading(28, 1.75), 28.000001907348633)
  assert.equal(reading(184, 1.75), 184.00001525878906)
  assert.deepEqual(
    [1, 1.25, 1.5, 2].map(scale => reading(28, scale)),
    [28, 28, 28, 28]
  )
  assert.deepEqual(approvalScales, [1, ...fractional])
  assert.deepEqual(
    fractional.map(scaledReceipt),
    [125, 150, 175, 200].map(n => 'screen-approvals-' + n)
  )
})

test('each forced scale passes in whole device pixels and keeps every raw reading', () => {
  for (const scale of fractional) {
    const r = scaled(scale)
    check(r, scale)
    verifyApprovals(r.result, r.calls, { scale, version: '0.8.0', clients: fixture.result.env.clientsSHA256 })
  }
  const raw = scaled(1.75)
  assert.equal(trig(raw, 'read').size[1], 28.000001907348633)
  assert.equal(rows(raw, 'ask')[0].size[0], 184.00001525878906)
  assert.deepEqual(scaled(1.25).result.env.viewport, [1250, 770])
})

test('device scale 1 is never rounded, and a scaled receipt never stands in for it', () => {
  const noisy: [string, (r: any) => unknown, RegExp][] = [
    ['a float32 trigger height', r => (trig(r, 'read').size[1] = 28.000001907348633), /trigger height/],
    [
      'a row a hair off its inset',
      r => (rows(r, 'ask')[0].offset = [8.0000001, 0]),
      /open row 0 glyph inset/
    ],
    ['a 1250x770 viewport', r => (r.result.env.viewport = [1250, 770]), /Logical viewport/]
  ]
  for (const [title, change, message] of noisy) {
    const r = take()
    change(r)
    assert.throws(() => check(r, 1), { name: 'AssertionError', message }, title)
  }
  for (const scale of fractional) {
    assert.throws(() => check(scaled(scale), 1), { name: 'AssertionError' })
    assert.throws(() => compareApprovals(scaled(scale), mac()), { name: 'AssertionError' })
    // A 100% receipt has no raw view and the wrong device scale for a forced probe.
    assert.throws(() => check(take(), scale), /raw viewport/)
  }
  assert.throws(() => check(take(), 3), /Unknown device scale/)
})

// Each change survives the float32 reading, then must still fail at every forced scale.
const skewed: [string, (r: any) => unknown, RegExp][] = [
  ['the glyph of another mode', r => (rows(r, 'ask')[3].path = approvalModes.ask.path), /glyph artwork/],
  ['no glyph on the trigger', r => (trig(r, 'full').count = 0), /full open trigger needs/],
  ['a 17px glyph box', r => (rows(r, 'ask')[0].icon = [17, 17]), /open row 0 glyph box/],
  ['a glyph box 1px narrower', r => (trig(r, 'auto').icon = [15, 16]), /auto open trigger glyph box/],
  ['a heavier stroke', r => (rows(r, 'ask')[0].weight = approvalWeight + 0.2 + 'px'), /stroke weight/],
  ['a hidden glyph', r => (rows(r, 'ask')[1].visible = false), /hidden or clipped/],
  ['a 29px trigger', r => (trig(r, 'ask').size = [132, 29]), /ask open trigger height/],
  ['a 32px trigger', r => (at(r, 'read').closed.trigger.size = [124, 32]), /read closed trigger height/],
  ['a 33px row', r => (rows(r, 'ask')[1].size = [184, 33]), /open row 1 height/],
  ['a 40px row', r => (r.result.settings[2].size = [184, 40]), /settings row 2 height/],
  ['a glyph 1px further in', r => (rows(r, 'ask')[1].offset = [9, 0]), /open row 1 glyph inset/],
  ['a trigger glyph 1px further in', r => (trig(r, 'ask').offset = [13, 0]), /trigger glyph inset/],
  ['a text column 1px right', r => (rows(r, 'ask')[4].labelLeft = 31), /open row 4 text column/],
  ['a trigger text column 1px left', r => (trig(r, 'ask').labelLeft = 31), /trigger text column/],
  ['a glyph 1px off the row centre', r => (rows(r, 'ask')[1].offset = [8, 1]), /not centred/],
  ['one row 1px wider', r => (rows(r, 'ask')[3].size = [185, 34]), /ask open row widths/],
  ['a menu 1px narrower than 184px', r => wide(rows(r, 'ask'), 183), /open row 0 width/],
  ['one mode widening its menu by 1px', r => wide(rows(r, 'full'), 185), /follows the mode/],
  ['a dark menu 1px wider', r => wide(r.result.dark.rows, 185), /dark menu changes width/],
  ['a settings row 1px wider', r => wide([r.result.settings[1]], 185), /Settings row widths/],
  ['Full access without its gate', r => (gates(r)[0].confirmationRequired = false), /Cancel must/],
  ['focus lost after Escape', r => (at(r, 'ask').closed.trigger.focus = false), /return focus/]
]
for (const [title, change, message] of skewed)
  test('rejects ' + title + ' at every forced scale', () => {
    for (const scale of fractional)
      assert.throws(
        () => check(scaled(scale, change), scale),
        { name: 'AssertionError', message },
        String(scale)
      )
  })

test('a reading passes on the same device pixel and fails once it is half a pixel away', () => {
  for (const scale of fractional) {
    assert.ok(approvalNear(8 + 0.49 / scale, 8, scale) && approvalNear(28 - 0.49 / scale, 28, scale))
    for (const off of [0.51, 1, 1.25, -0.51, -1])
      assert.ok(!approvalNear(8 + off / scale, 8, scale), scale + ' ' + off)
    assert.ok(!approvalNear(NaN, 8, scale) && !approvalNear(Infinity, 8, scale))
    const r = scaled(scale)
    rows(r, 'ask')[1].offset[0] = 8 + 0.51 / scale
    assert.throws(() => check(r, scale), /open row 1 glyph inset/)
  }
  assert.ok(approvalNear(8, 8) && !approvalNear(8 + 1e-9, 8))
})

test('the view must be the floor or the ceiling of 1250x769 CSS px in device pixels', () => {
  const allowed: Record<string, number[][]> = {
    1: [[1250, 769]],
    1.25: [
      [1562, 961],
      [1562, 962],
      [1563, 961],
      [1563, 962]
    ],
    1.5: [
      [1875, 1153],
      [1875, 1154]
    ],
    1.75: [
      [2187, 1345],
      [2188, 1346]
    ],
    2: [[2500, 1538]]
  }
  const refused: Record<string, number[][]> = {
    1: [
      [1251, 769],
      [1250, 770],
      [1249, 769]
    ],
    // The 0.8.0 package run at 1.25 (1251 CSS px wide) and both neighbours of 961.25.
    1.25: [
      [1564, 962],
      [1561, 962],
      [1562, 960],
      [1562, 963]
    ],
    1.5: [
      [1874, 1154],
      [1876, 1154],
      [1875, 1152],
      [1875, 1155]
    ],
    // The 0.8.0 package run at 1.75 (1249 CSS px wide).
    1.75: [
      [2186, 1346],
      [2189, 1346],
      [2188, 1344],
      [2188, 1347]
    ],
    // The baseline 200% run that passed with a 1249 CSS px viewport.
    2: [
      [2498, 1538],
      [2499, 1538],
      [2501, 1538],
      [2500, 1537],
      [2500, 1539]
    ]
  }
  for (const scale of [1, ...fractional]) {
    for (const device of allowed[scale]) assert.ok(scaledView(device, scale), scale + ' ' + device)
    for (const device of refused[scale]) assert.ok(!scaledView(device, scale), scale + ' ' + device)
  }
  assert.ok(!scaledView([1562.5, 961.25], 1.25) && !scaledView([1562], 1.25))
})

const viewSkews: [string, (env: any, scale: number) => unknown, RegExp][] = [
  ['a view 1 CSS px wider', (env, s) => grow(env, s, 0, 1), /not 1250x769 CSS px/],
  ['a view 1 CSS px narrower', (env, s) => grow(env, s, 0, -1), /not 1250x769 CSS px/],
  ['a view 1 CSS px taller', (env, s) => grow(env, s, 1, 1), /not 1250x769 CSS px/],
  [
    'a device size that is not the visual viewport',
    env => (env.device = [env.device[0] - 1, env.device[1]]),
    /disagree/
  ],
  ['innerHeight far from the visual viewport', env => (env.viewport = [1250, 772]), /disagree/],
  ['no raw visual viewport', env => delete env.visual, /raw viewport/],
  ['no device size', env => (env.device = null), /raw viewport/],
  ['another device scale', env => (env.dpr = 1.1), /Device pixel ratio/]
]
// A view a whole CSS px off 1250x769, in whole device pixels as Windows sizes it.
function grow(env: any, scale: number, axis: number, css: number) {
  const ideal = ([1250, 769][axis] + css) * scale
  env.device[axis] = css > 0 ? Math.ceil(ideal) : Math.floor(ideal)
  env.visual[axis] = env.device[axis] / scale
  env.viewport[axis] = Math.round(env.visual[axis])
}
for (const [title, change, message] of viewSkews)
  test('rejects ' + title + ' at every forced scale', () => {
    for (const scale of fractional) {
      const r = scaled(scale)
      change(r.result.env, scale)
      assert.throws(() => check(r, scale), { name: 'AssertionError', message }, String(scale))
    }
  })

test('scaled frames must be the measured view in whole device pixels', () => {
  for (const scale of fractional) {
    const device = views[scale].device
    const frames: Record<string, Buffer> = Object.fromEntries(
      approvalFrames.map((name: string) => [name + '.png', png(device[0], device[1])])
    )
    const read = (file: string) => frames[file]
    verifyScaledFrames(read, scale, device)
    verifyScaledFrames(read, scale)
    const name = approvalFrames[9] + '.png'
    const wrong = [
      [device[0] + Math.ceil(scale), device[1]],
      [1250, 769],
      [device[1], device[0]]
    ]
    for (const size of wrong) {
      frames[name] = png(size[0], size[1])
      assert.throws(() => verifyScaledFrames(read, scale, device), /not 1250x769 CSS px at/)
    }
    // Another valid rounding is still not the view the receipt measured.
    const other =
      scale === 1.25 ? [1563, 961] : scale === 1.75 ? [2187, 1345] : scale === 1.5 ? [1875, 1153] : null
    if (other) {
      frames[name] = png(other[0], other[1])
      verifyScaledFrames(read, scale)
      assert.throws(() => verifyScaledFrames(read, scale, device), /not the measured view/)
    }
    delete frames[name]
    assert.throws(() => verifyScaledFrames(read, scale, device), /not a PNG file/)
  }
  // The 0.8.0 package frames: 1251 CSS px at 1.25, 1249 at 1.75, and 1249 at 2 that passed before.
  for (const [scale, size] of [
    [1.25, [1564, 962]],
    [1.75, [2186, 1346]],
    [2, [2498, 1538]]
  ] as const) {
    const read = () => png(size[0], size[1])
    assert.throws(() => verifyScaledFrames(read, scale), /not 1250x769 CSS px at/)
  }
  assert.throws(() => verifyScaledFrames(() => png(1250, 769), 1), /Unknown device scale/)
})

test('a scaled output folder and the command line read the scaled receipt, unpaired', () => {
  scratch(dir => {
    for (const scale of fractional) {
      const r = scaled(scale)
      writeFileSync(join(dir, scaledReceipt(scale) + '.json'), JSON.stringify(r, null, 2) + '\n')
      for (const name of approvalFrames)
        writeFileSync(join(dir, name + '.png'), png(views[scale].device[0], views[scale].device[1]))
      assert.equal(verifyApprovalOutput(dir, { scale, platform: 'win32', arch: 'x64' }).name, 'approvals')
      const options = { encoding: 'utf8' } as const
      const one = spawnSync(process.execPath, [script, '--scale=' + scale, dir], options)
      assert.equal(one.status, 0, one.stderr)
      assert.match(
        one.stdout,
        new RegExp('17 frames at device scale ' + scale + ' ' + views[scale].device.join('x'))
      )
      assert.notEqual(spawnSync(process.execPath, [script, '--scale=' + scale, dir, dir], options).status, 0)
    }
    // A 100% check never falls back to a scaled receipt.
    assert.throws(() => verifyApprovalOutput(dir), { code: 'ENOENT' })
    assert.notEqual(spawnSync(process.execPath, [script, '--scale=3', dir], { encoding: 'utf8' }).status, 0)
    stage(dir)
    for (const scale of fractional)
      assert.throws(() => verifyApprovalOutput(dir, { scale }), { name: 'AssertionError' })
  })
})
