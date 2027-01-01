import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { syntheticApprovals } from './strike-a4-synthetic.ts'

// The final cross-OS pairing gate, without Electron, display or build. The gate
// logic runs on small stand-in screens. Item 7 uses synthetic artwork on
// Windows geometry. The remaining rules are checked against their paths.
const gate = await import(new URL('../scripts/qa-cross-screens.mjs', import.meta.url).href)
const screens = await import(new URL('../scripts/qa-screens.mjs', import.meta.url).href)
const script = fileURLToPath(new URL('../scripts/qa-cross-screens.mjs', import.meta.url))
const fixture = syntheticApprovals()
const { crossScreens, readSide, readSource, differences, screenPairing, crossTolerance, verdicts } = gate

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(data.length + 12)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), data.length + 8)
  return out
}
// A checksummed header and a text chunk, so two captures of one size differ in bytes.
function png(width: number, height: number, text: string) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('tEXt', Buffer.from('Comment\0' + text, 'latin1')),
    chunk('IEND', Buffer.alloc(0))
  ])
}
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

// Two stand-in screens: one with plain names and a projection, one with a forced
// device scale (so its receipt is screen-beta-100.json), pinned pixels and a
// calibrated platform difference.
const checks = [
  {
    item: 1,
    name: 'alpha',
    shots: { 'alpha-one': 'one', 'alpha-two': 'two' },
    verify(r: any) {
      assert.equal(r.ok, true, 'alpha is not ok')
    }
  },
  {
    item: 2,
    name: 'beta',
    scale: 1,
    pixels: [40, 30],
    shots: { 'beta-one': 'one' },
    verify(r: any) {
      assert.equal(r.count, 3, 'beta count')
    }
  }
]
const pairing = {
  alpha: { semantic: (r: any) => ({ ok: r?.ok, label: r?.label }), dpr: (r: any) => r?.dpr },
  beta: { calibrated: [/^result\.noise$/] }
}
const hosts: Record<string, [string, string, number]> = {
  win: ['win32', 'x64', 1],
  mac: ['darwin', 'arm64', 2]
}
const commit = 'c'.repeat(40)
const tree = 'd'.repeat(40)
const version = '0.8.0'

type Files = Record<string, Buffer | string>
// One platform's receipts and frames under the names the suite writes.
function evidence(key: string): Files {
  const [platform, arch, dpr] = hosts[key]
  const receipt = (name: string, result: any) => JSON.stringify({ platform, arch, name, calls: [], result })
  return {
    'screen-alpha.json': receipt('alpha', { ok: true, label: 'Same', dpr, clock: Math.random() }),
    'en-screen-alpha-one.png': png(100 * dpr, 50 * dpr, key + ' one'),
    'en-screen-alpha-two.png': png(60 * dpr, 40 * dpr, key + ' two'),
    'screen-beta-100.json': receipt('beta', { count: 3, noise: key }),
    'en-screen-beta-one.png': png(40, 30, key + ' beta')
  }
}
function write(dir: string, files: Files) {
  mkdirSync(dir, { recursive: true })
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes)
}
function scratch(body: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'ag-cross-screens-'))
  try {
    body(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const attest = (change: any = {}) => ({ commit, tree, since: Date.now() - 60000, ...change })
type Change = { win?: Files; mac?: Files; drop?: string[]; source?: any; since?: any; options?: any }
// Stage both platforms as run folders, apply a change and return the verdict.
function judge(dir: string, change: Change = {}) {
  const read: any = {}
  for (const key of ['win', 'mac']) {
    const files = { ...evidence(key), ...(change as any)[key] }
    for (const name of change.drop ?? []) if (name.startsWith(key + ':')) delete files[name.slice(4)]
    write(join(dir, key), files)
    const source = change.source?.[key] === undefined ? attest() : change.source[key]
    read[key] = readSide(key, [join(dir, key)], {
      source: source || undefined,
      checks,
      since: change.since?.[key]
    })
  }
  return crossScreens({ win: read.win, mac: read.mac, version, checks, pairing, ...change.options })
}
const messages = (report: any, level: string) =>
  report.problems.filter((p: any) => p.level === level).map((p: any) => p.message)

test('native run folders from one commit pair as a match', () => {
  scratch(dir => {
    const report = judge(dir)
    assert.equal(report.verdict, 'match', JSON.stringify(report.problems))
    assert.deepEqual(
      report.screens.map((s: any) => [s.name, s.receipt, s.status, s.scale, s.found.mac.frames]),
      [
        ['alpha', 'screen-alpha.json', 'match', 2, 2],
        ['beta', 'screen-beta-100.json', 'match', 1, 1]
      ]
    )
    assert.deepEqual(report.counts.items.match, 2)
    assert.equal(report.provenance.status, 'match')
    assert.deepEqual([report.provenance.win.commit, report.provenance.mac.tree], [commit, tree])
    assert.match(report.provenance.notCompared, /Executables.*per-OS build outputs/)
  })
  // The tree is the source. Another commit of the same tree built the same inputs.
  scratch(dir => {
    const report = judge(dir, { source: { mac: attest({ commit: 'e'.repeat(40) }) } })
    assert.equal(report.verdict, 'match', JSON.stringify(report.problems))
  })
})

test('a missing receipt, frame or proof is partial, never a match', () => {
  const cases: [string, Change, RegExp][] = [
    ['no Mac receipt', { drop: ['mac:screen-beta-100.json'] }, /macOS has no screen-beta-100\.json$/],
    [
      'a missing frame',
      { drop: ['win:en-screen-alpha-two.png'] },
      /Windows lacks 1 of 2 frames: en-screen-alpha-two/
    ],
    ['no attestation', { source: { mac: null } }, /macOS has no source attestation/],
    [
      'an attestation without its tree',
      { source: { win: attest({ tree: undefined }) } },
      /Windows source attestation names no tree/
    ],
    [
      'no build time',
      { source: { mac: attest({ since: undefined }) } },
      /macOS run folders carry no build time/
    ]
  ]
  for (const [title, change, message] of cases)
    scratch(dir => {
      const report = judge(dir, change)
      assert.equal(report.verdict, 'partial', title + ' ' + JSON.stringify(report.problems))
      assert.ok(
        messages(report, 'partial').some((m: string) => message.test(m)),
        title
      )
    })
})

test('a receipt name the suite never writes is named, not paired', () => {
  scratch(dir => {
    const mac = evidence('mac')
    const report = judge(dir, {
      drop: ['mac:screen-beta-100.json'],
      mac: {
        'screen-beta-150.json': mac['screen-beta-100.json'],
        'screen-beta.json': mac['screen-beta-100.json']
      }
    })
    assert.equal(report.verdict, 'partial')
    assert.deepEqual(messages(report, 'partial'), [
      'macOS has no screen-beta-100.json. Found screen-beta-150.json, screen-beta.json, which the suite never writes'
    ])
  })
})

test('other sources, drift, another version or older files are stale', () => {
  const cases: [string, (dir: string) => Change, RegExp][] = [
    [
      'another tree',
      () => ({ source: { mac: attest({ tree: 'f'.repeat(40) }) } }),
      /Windows built tree ddddddddd and macOS fffffffff/
    ],
    [
      'reported drift',
      () => ({ source: { mac: attest({ drift: ['desktop/x.mjs'] }) } }),
      /macOS build reports 1 files/
    ],
    [
      'another version',
      () => ({ source: { win: attest({ version: '0.7.1' }) } }),
      /Windows attests version "0\.7\.1"/
    ],
    ['a frame older than its build', () => ({ since: { win: Date.now() + 3600000 } }), /predates its build/]
  ]
  for (const [title, change, message] of cases)
    scratch(dir => {
      const report = judge(dir, change(dir))
      assert.equal(report.verdict, 'stale', title + ' ' + JSON.stringify(report.problems))
      assert.ok(
        messages(report, 'stale').some((m: string) => message.test(m)),
        title
      )
    })
  // The build time also comes from the attestation, in seconds as macOS records it.
  scratch(dir => {
    const report = judge(dir, { source: { mac: attest({ since: Date.now() / 1000 + 3600 }) } })
    assert.equal(report.verdict, 'stale')
  })
})

test('a copy or an emulated capture is synthetic', () => {
  scratch(dir => {
    const copied = judge(dir, {
      mac: { 'en-screen-beta-one.png': evidence('win')['en-screen-beta-one.png'] }
    })
    assert.equal(copied.verdict, 'synthetic')
    assert.deepEqual(messages(copied, 'synthetic'), [
      'en-screen-beta-one.png has the same bytes on both platforms'
    ])
  })
  scratch(dir => {
    const emulated = judge(dir, { mac: { 'screen-alpha.json': evidence('win')['screen-alpha.json'] } })
    assert.equal(emulated.verdict, 'synthetic')
    assert.deepEqual(messages(emulated, 'synthetic'), ['macOS screen-alpha.json was captured on win32/x64'])
  })
})

test('own gates, pairing differences and frame geometry are defects', () => {
  const mac = (patch: (r: any) => void) => {
    const r = JSON.parse(String(evidence('mac')['screen-alpha.json']))
    patch(r.result)
    return { 'screen-alpha.json': JSON.stringify(r) }
  }
  const beta = (patch: (r: any) => void) => {
    const r = JSON.parse(String(evidence('mac')['screen-beta-100.json']))
    patch(r)
    return { 'screen-beta-100.json': JSON.stringify(r) }
  }
  const cases: [string, Change, RegExp][] = [
    ['a failing own gate', { mac: mac(r => (r.ok = false)) }, /macOS fails its own gate: alpha is not ok/],
    ['another label', { mac: mac(r => (r.label = 'Other')) }, /differ at 1: label "Same" \/ "Other"/],
    ['another calibrated field', { mac: beta(r => (r.calls = [{ tag: 'x' }])) }, /differ at 1: calls\.0/],
    [
      'a frame 4px too wide',
      { mac: { 'en-screen-alpha-one.png': png(204, 100, 'mac') } },
      /alpha-one\.png is 204x100.*scale 2/
    ],
    ['another device scale', { mac: mac(r => (r.dpr = 1.5)) }, /not one viewport at scale 1\.5/],
    [
      'pinned pixels',
      { mac: { 'en-screen-beta-one.png': png(41, 30, 'mac') } },
      /en-screen-beta-one is not 40x30 pixels/
    ],
    [
      'a JPEG frame',
      { win: { 'en-screen-alpha-two.png': Buffer.from('ffd8ffe0' + '00'.repeat(64), 'hex') } },
      /signature/
    ],
    [
      'a receipt that is not JSON',
      { win: { 'screen-alpha.json': '{' } },
      /Windows screen-alpha\.json is not JSON/
    ],
    [
      'an abbreviated tree id',
      { source: { mac: attest({ tree: 'd'.repeat(9) }) } },
      /macOS source attestation holds no full tree or commit id/
    ],
    [
      'a receipt of another screen under this name',
      {
        mac: {
          'screen-alpha.json': String(evidence('mac')['screen-alpha.json']).replace('"alpha"', '"beta"')
        }
      },
      /macOS fails its own gate: screen-alpha\.json is named "beta"/
    ]
  ]
  for (const [title, change, message] of cases)
    scratch(dir => {
      const report = judge(dir, change)
      assert.equal(report.verdict, 'defect', title + ' ' + JSON.stringify(report.problems))
      assert.ok(
        messages(report, 'defect').some((m: string) => message.test(m)),
        title + ' ' + JSON.stringify(report.problems)
      )
    })
  // Approved differences and sub-pixel rounding pass.
  scratch(dir => {
    const report = judge(dir, {
      mac: { ...mac(r => (r.clock = -1)), 'en-screen-alpha-one.png': png(201, 99, 'mac') }
    })
    assert.equal(report.verdict, 'match', JSON.stringify(report.problems))
  })
  scratch(dir => {
    write(join(dir, 'twice'), { 'screen-alpha.json': evidence('win')['screen-alpha.json'] })
    write(join(dir, 'win'), evidence('win'))
    const side = readSide('win', [join(dir, 'win'), join(dir, 'twice')], { checks, source: attest() })
    assert.deepEqual(
      side.problems.map((p: any) => [p.level, p.message]),
      [['defect', 'Windows has screen-alpha.json in two folders']]
    )
  })
})

test('the most severe state wins: synthetic, stale, defect, partial', () => {
  assert.deepEqual(verdicts, ['synthetic', 'stale', 'defect', 'partial'])
  scratch(dir => {
    const report = judge(dir, {
      drop: ['win:en-screen-alpha-two.png'],
      source: { mac: attest({ tree: 'e'.repeat(40) }) },
      mac: { 'en-screen-beta-one.png': evidence('win')['en-screen-beta-one.png'] }
    })
    assert.equal(report.verdict, 'synthetic')
    assert.deepEqual(
      report.screens.map((s: any) => [s.name, s.status]),
      [
        ['alpha', 'partial'],
        ['beta', 'synthetic']
      ]
    )
    assert.equal(report.provenance.status, 'stale')
  })
  scratch(dir => {
    const r = JSON.parse(String(evidence('mac')['screen-alpha.json']))
    r.result.ok = false
    const report = judge(dir, {
      drop: ['mac:en-screen-beta-one.png'],
      mac: { 'screen-alpha.json': JSON.stringify(r) }
    })
    assert.equal(report.verdict, 'defect')
  })
})

// A suite as scripts/test-native.mjs and scripts/test-mac.mjs write it.
function suite(dir: string, key: string, change: (s: any, files: Files) => void = () => {}) {
  const files = evidence(key)
  const build =
    key === 'win'
      ? { executable: sha('exe'), asar: sha('asar'), node: sha('node'), adapter: {}, testEntry: sha('entry') }
      : {
          arch: 'arm64',
          executable: sha('mach-o'),
          archiveSHA256: sha('zip'),
          archive: 'app.zip',
          testEntry: sha('other')
        }
  const record: any = {
    version,
    start: new Date().toISOString(),
    end: new Date().toISOString(),
    build,
    runs: [],
    files: Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha(bytes)]))
  }
  change(record, files)
  write(dir, { ...files, 'suite.json': JSON.stringify(record) })
  return dir
}
function suites(dir: string, change: Record<string, (s: any, files: Files) => void> = {}, options: any = {}) {
  const read = (key: string) =>
    readSide(key, [suite(join(dir, key), key, change[key])], { source: attest({ since: undefined }), checks })
  return crossScreens({ win: read('win'), mac: read('mac'), version, checks, pairing, ...options })
}

test('suite folders vouch for their files by digest and keep their own build records', () => {
  scratch(dir => {
    const report = suites(dir)
    assert.equal(report.verdict, 'match', JSON.stringify(report.problems))
    assert.deepEqual([report.provenance.win.mode, report.provenance.mac.mode], ['suite', 'suite'])
  })
  const cases: [string, Record<string, (s: any, files: Files) => void>, string, RegExp][] = [
    [
      'a rewritten frame',
      { mac: (_, f) => (f['en-screen-alpha-two.png'] = png(120, 80, 'later')) },
      'stale',
      /not the file its suite recorded/
    ],
    [
      'an unrecorded frame',
      { win: s => delete s.files['en-screen-alpha-one.png'] },
      'partial',
      /Windows lacks 1 of 2 frames/
    ],
    ['another version', { mac: s => (s.version = '0.7.1') }, 'stale', /macOS suite is version "0\.7\.1"/],
    [
      'a copied executable',
      { mac: s => (s.build.executable = sha('exe')) },
      'synthetic',
      /Both suites claim one executable/
    ],
    [
      'a macOS record in the Windows suite',
      { win: s => (s.build.arch = 'arm64') },
      'synthetic',
      /Windows suite holds a macOS/
    ],
    [
      'an Intel Mac record',
      { mac: s => (s.build.arch = 'x64') },
      'partial',
      /lacks arm64, executable or archive/
    ],
    [
      'no build record',
      { win: s => delete s.build },
      'defect',
      /Windows suite\.json lacks its files, runs or build/
    ]
  ]
  for (const [title, change, level, message] of cases)
    scratch(dir => {
      const report = suites(dir, change)
      assert.equal(report.verdict, level, title + ' ' + JSON.stringify(report.problems))
      assert.ok(
        messages(report, level).some((m: string) => message.test(m)),
        title
      )
    })
})

test('a release folder must hold the packages its suites tested', () => {
  scratch(dir => {
    const release = join(dir, 'release')
    write(join(release, 'Windows', 'AG Desktop'), { 'AG Desktop.exe': 'exe' })
    write(join(release, 'macOS'), {
      'mac-package.json': JSON.stringify({ arch: 'arm64', executable: sha('mach-o'), archive: 'app.zip' }),
      'app.zip': 'zip'
    })
    let runs = 0
    const run = (change: Record<string, (s: any, files: Files) => void> = {}) =>
      suites(join(dir, 'run' + runs++), change, { packages: release })
    const shipped = run()
    assert.equal(shipped.verdict, 'match', JSON.stringify(shipped.problems))
    assert.match(
      messages(run({ win: s => (s.build.executable = sha('older')) }), 'stale')[0],
      /another AG Desktop\.exe/
    )
    assert.match(
      messages(run({ mac: s => (s.build.executable = sha('older')) }), 'stale')[0],
      /another app: executable/
    )
    assert.match(
      messages(run({ mac: s => (s.build.archiveSHA256 = sha('older')) }), 'stale')[0],
      /another archive/
    )
    rmSync(join(release, 'macOS', 'app.zip'))
    assert.match(messages(run(), 'partial')[0], /The macOS archive is missing/)
  })
})

test('every screen of the suite has one pairing rule, and only items 8 and 9 skip calibrated paths', () => {
  const names = screens.screenChecks.map((row: any) => row.name)
  assert.equal(names.length, 11)
  assert.deepEqual(
    [...new Set(screens.screenChecks.map((row: any) => row.item))],
    [1, 2, 3, 4, 5, 6, 7, 8, 9]
  )
  assert.deepEqual(Object.keys(screenPairing).sort(), [...names].sort())
  for (const name of names) {
    const rule = screenPairing[name]
    const kinds = ['approvals', 'calibrated', 'semantic'].filter(kind => rule[kind])
    assert.equal(kinds.length, 1, name)
  }
  assert.deepEqual(
    names.filter((name: string) => screenPairing[name].calibrated),
    ['appearance', 'indicators']
  )
  assert.ok(screenPairing.approvals.approvals)
  assert.equal(
    screens.screenFrames(screens.screenChecks.find((row: any) => row.name === 'approvals')).length,
    17
  )
  assert.equal(crossTolerance, 0.1)
})

test('item 9 skips only token estimates, device pixels and shortcut glyphs; totals, limits and colours stay exact', () => {
  const rule = { skip: screenPairing.indicators.calibrated, tolerance: crossTolerance }
  const row = (amount: string, colour: string, marker: number[]) => ({
    label: 'Tool definitions',
    amount,
    percent: amount === '~8.4K' ? '0.771489%' : '0.753206%',
    segment: [amount === '~8.4K' ? 4.98 : 5.03, 4],
    bounds: [[1027.5, 2]],
    colour,
    marker
  })
  const receipt = (
    dpr: number,
    amount: string,
    colour = '#a78bfa',
    headline = '3% of context used ~33.1K / 1M'
  ) => ({
    name: 'indicators',
    calls: [{ tag: 'sample' }],
    result: {
      idle: { dpr, meter: { size: [50.40625, 22] } },
      enFocus: { tip: dpr > 1 ? '3% of context used' : '' },
      sidebar: {
        tip: dpr > 1 ? 'Collapse sidebar ⌥ ⌘ B' : 'Collapse sidebar Ctrl + Alt + B',
        keys: [],
        joined: null
      },
      cases: {
        small: {
          dpr: 0.8 * dpr,
          limit: 'Auto-compact 700K',
          painted: [[[8 * dpr, 8 * dpr, 64 * dpr * dpr]]],
          meter: { size: [50.37109375 + (dpr - 1) * 0.01953125, 22] },
          panel: { headline, rows: [row(amount, colour, [8, 8])] }
        }
      }
    }
  })
  assert.deepEqual(differences(receipt(1, '~8.4K'), receipt(2, '~8.1K'), rule), [])
  const changed = (other: any) => differences(receipt(1, '~8.4K'), other, rule).map((d: any) => d.path)
  assert.deepEqual(changed(receipt(2, '~8.1K', '#a78bfb')), ['result.cases.small.panel.rows.0.colour'])
  assert.deepEqual(changed(receipt(2, '~8.1K', '#a78bfa', '3% of context used ~33.2K / 1M')), [
    'result.cases.small.panel.headline'
  ])
  const limit: any = receipt(2, '~8.1K')
  limit.result.cases.small.limit = 'Auto-compact 800K'
  limit.result.cases.small.panel.rows[0].marker = [8.2, 8]
  limit.result.cases.small.panel.rows[0].label = 'Tools'
  assert.deepEqual(changed(limit), [
    'result.cases.small.limit',
    'result.cases.small.panel.rows.0.label',
    'result.cases.small.panel.rows.0.marker.0'
  ])
})

test('item 8 skips only shell art, host appearance and title-bar room, and needs the retail entry', () => {
  const rule = { skip: screenPairing.appearance.calibrated, tolerance: crossTolerance }
  const record = (win: boolean, dark: boolean) => ({
    body: { theme: dark ? 'dark' : 'light', glyph: dark ? 'white' : 'black' },
    host: {
      packaged: true,
      background: dark ? '#000000' : '#ffffff',
      icon: (dark ? 'ag-dark' : 'ag') + (win ? '.ico' : '.png'),
      about: win ? 'ag.png' : null,
      dockAvailable: !win,
      effective: win && dark,
      ...(win && { relaunch: { path: 'ag.ico' } })
    }
  })
  const receipt = (win: boolean) => ({
    name: 'appearance',
    result: {
      platform: win ? 'win32' : 'darwin',
      records: { light: record(win, false), dark: record(win, true) },
      ...(win && { shellFrames: { light: [] } }),
      widths: [{ requested: 670, space: win ? 533 : 586, overflow: 0 }]
    }
  })
  assert.deepEqual(differences(receipt(true), receipt(false), rule), [])
  const other: any = receipt(false)
  other.result.records.dark.body.glyph = 'black'
  other.result.records.dark.host.background = '#111111'
  other.result.widths[0].overflow = 2
  assert.deepEqual(
    differences(receipt(true), other, rule).map((d: any) => d.path),
    ['result.records.dark.body.glyph', 'result.records.dark.host.background', 'result.widths.0.overflow']
  )
  screenPairing.appearance.expect(receipt(false).result)
  const review: any = receipt(false)
  review.result.records.dark.host.packaged = false
  assert.throws(() => screenPairing.appearance.expect(review.result), /retail ASAR/)
})

test('item 7 pairs through compareApprovals on synthetic approval data', () => {
  const approvals = screens.screenChecks.filter((row: any) => row.name === 'approvals')
  const frames = (key: string) =>
    Object.fromEntries(
      screens.screenFrames(approvals[0]).map((name: string) => [name + '.png', png(1250, 769, key + name)])
    )
  const receipt = (key: string, change: (r: any) => void = () => {}) => {
    const r = structuredClone(fixture)
    if (key === 'mac') {
      Object.assign(r, { platform: 'darwin', arch: 'arm64' })
      for (const x of r.result.results.flatMap((m: any) => [m.opened, m.closed])) x.trigger.size[0] += 9.5
      r.result.dark.trigger.size[0] += 9.5
    }
    change(r)
    return JSON.stringify(r)
  }
  let result: any
  const pair = (macChange?: (r: any) => void) =>
    scratch(dir => {
      write(join(dir, 'win'), { 'screen-approvals-100.json': receipt('win'), ...frames('win') })
      write(join(dir, 'mac'), { 'screen-approvals-100.json': receipt('mac', macChange), ...frames('mac') })
      const side = (key: string) => readSide(key, [join(dir, key)], { source: attest(), checks: approvals })
      result = crossScreens({
        win: side('win'),
        mac: side('mac'),
        version: fixture.result.env.version,
        checks: approvals
      })
    })
  pair()
  assert.equal(result.verdict, 'match', JSON.stringify(result.problems))
  assert.equal(result.screens[0].scale, 1)
  pair(r => (r.result.env.electron = '45.8.0'))
  assert.equal(result.verdict, 'defect')
  assert.match(messages(result, 'defect')[0], /Pairing failed: electron differs between the two builds/)
})

test('an attestation dates its build, and a run folder file older than that is stale', () => {
  scratch(dir => {
    const built = Math.floor(Date.now() / 1000) - 60
    const file = join(dir, 'source.json')
    writeFileSync(file, JSON.stringify({ commit, tree, since: built + 0.25, sourceDrift: [], other: 1 }))
    const source = readSource(file)
    assert.deepEqual(
      [source.commit, source.tree, source.since, source.drift],
      [commit, tree, built + 0.25, []]
    )
    const read = () => {
      const [win, mac] = ['win', 'mac'].map(key => readSide(key, [join(dir, key)], { source, checks }))
      return crossScreens({ win, mac, version, checks, pairing })
    }
    for (const key of ['win', 'mac']) write(join(dir, key), evidence(key))
    assert.equal(read().verdict, 'match')
    assert.equal(read().provenance.mac.since, new Date(built * 1000 + 250).toISOString())
    const old = new Date(built * 1000 - 60000)
    utimesSync(join(dir, 'mac', 'en-screen-alpha-one.png'), old, old)
    assert.equal(read().verdict, 'stale')
    assert.match(messages(read(), 'stale')[0], /en-screen-alpha-one\.png predates its build/)
  })
})

test('the command line exits with the verdict and names what is missing', () => {
  scratch(dir => {
    const frames = (key: string) =>
      Object.fromEntries(
        screens
          .screenFrames(screens.screenChecks.find((row: any) => row.name === 'approvals'))
          .map((name: string) => [name + '.png', png(1250, 769, key + name)])
      )
    // The command line checks the version in package.json unless told otherwise.
    const win = structuredClone(fixture)
    win.result.env.version = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    ).version
    const mac = structuredClone(win)
    Object.assign(mac, { platform: 'darwin', arch: 'arm64' })
    write(join(dir, 'win'), { 'screen-approvals-100.json': JSON.stringify(win), ...frames('win') })
    write(join(dir, 'mac'), { 'screen-approvals-100.json': JSON.stringify(mac), ...frames('mac') })
    for (const key of ['win', 'mac']) writeFileSync(join(dir, key + '.json'), JSON.stringify(attest()))
    const out = join(dir, 'report.json')
    const args = ['--win', join(dir, 'win'), '--mac', join(dir, 'mac'), '--win-source', join(dir, 'win.json')]
    const run = (...more: string[]) =>
      spawnSync(process.execPath, [script, ...args, ...more], { encoding: 'utf8' })
    const done = run('--mac-source', join(dir, 'mac.json'), '--report', out)
    assert.equal(done.status, 1, done.stderr)
    const report = JSON.parse(readFileSync(out, 'utf8'))
    assert.deepEqual(JSON.parse(done.stdout), report)
    // The report may travel with the evidence. It names folders and files, never local paths.
    assert.deepEqual(report.provenance.win.folders, ['win'])
    assert.ok(![dir, JSON.stringify(dir).slice(1, -1)].some(path => done.stdout.includes(path)))
    assert.equal(report.verdict, 'partial')
    assert.equal(report.receipts, 11)
    assert.equal(report.screens.find((s: any) => s.name === 'approvals').status, 'match')
    assert.equal(report.counts.receipts.partial, 10)
    assert.match(
      done.stderr,
      /Cross-OS screens: partial · 1 match, 10 partial of 11 receipts · provenance match/
    )
    const unproven = run()
    assert.equal(unproven.status, 1)
    assert.match(unproven.stderr, /provenance partial/)
    assert.notEqual(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 0)
    const release = spawnSync(process.execPath, [script, join(dir, 'nothing')], { encoding: 'utf8' })
    assert.equal(release.status, 1)
    assert.match(release.stdout, /"verdict": "partial"/)
    assert.match(release.stdout, /A release check needs the Windows suite/)
  })
})
