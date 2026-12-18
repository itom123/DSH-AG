// Compile and inspect metadata offline. No installer, shortcut or new
// application is run. Setup uses one disposable data file as its payload.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { extractFile } from '@electron/asar'
import { AG_MARK_A, AG_MARK_G } from '../../../frontend/src/components/brand/agMark.ts'
import { brandImages, iconSizes, windowsIcon } from '../../scripts/brand-art.mjs'
import { plate, strikeArt } from '../../scripts/installer-strike.mjs'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import { packageInfo, root } from '../../scripts/runtime.mjs'
import { packEntry } from '../../scripts/package-core.mjs'
import { windowsBinary } from '../../scripts/windows-brand.mjs'
import { installerPlan } from '../../scripts/installer-plan.mjs'
import { createHash } from 'node:crypto'
import { desktopIdentity } from '../../src/branding.ts'

assert.equal(process.platform, 'win32')
const temp = realpathSync(tmpdir())
const dir = mkdtempSync(join(temp, 'ag-meta-'))
const report = {
  platform: process.platform,
  setupPayload: 'single fixture file',
  installed: false,
  applications: []
}
function layers(icons) {
  return icons
    .map(image => {
      assert.ok(image.isIcon())
      const { width, height, bitCount } = image.bitmapInfo
      assert.equal(height, width * 2)
      assert.equal(bitCount, 32)
      return { width, pixels: Buffer.from(image.pixels), masks: Buffer.from(image.masks) }
    })
    .sort((a, b) => a.width - b.width)
}
function inspect(buffer, display, expected) {
  const image = NtExecutableResource.from(NtExecutable.from(buffer, { ignoreCert: true }))
  const records = Resource.VersionInfo.fromEntries(image.entries).flatMap(m =>
    m.getAvailableLanguages().map(locale => m.getStringValues(locale))
  )
  assert.ok(records.length)
  for (const entry of records) {
    assert.equal(entry.ProductName, display)
    assert.ok(entry.FileDescription.startsWith(display))
  }
  const groups = Resource.IconGroupEntry.fromEntries(image.entries)
  for (const group of groups) {
    const entries = layers(group.getIconItemsFromEntries(image.entries))
    assert.deepEqual(
      entries.map(entry => entry.width),
      iconSizes
    )
    for (const [i, entry] of entries.entries()) {
      assert.ok(entry.pixels.equals(expected[i].pixels), 'Changed pixels at ' + entry.width)
      assert.ok(entry.masks.equals(expected[i].masks), 'Changed mask at ' + entry.width)
    }
  }
  return { records, iconGroups: groups.length, verifiedLayers: iconSizes }
}
try {
  const template = readFileSync(join(root, 'node_modules/electron/dist/electron.exe'))
  const ico = await windowsIcon()
  const expected = layers(Data.IconFile.from(ico).icons.map(x => x.data))
  for (const dark of [false, true]) {
    const file = dark ? 'ag-dark.ico' : 'ag.ico'
    assert.deepEqual(readFileSync(join(root, 'dist/main', file)), dark ? await windowsIcon(true) : ico)
  }
  const icon = join(dir, 'test.ico')
  writeFileSync(icon, ico)
  for (const review of [false, true]) {
    const id = desktopIdentity(review)
    const resources = join(dir, review ? 'review' : 'customer')
    mkdirSync(resources)
    const hash = await packEntry(resources, id.internal, review)
    const archive = join(resources, 'app.asar')
    const entry = JSON.parse(extractFile(archive, 'package.json'))
    for (const name of brandImages)
      assert.deepEqual(extractFile(archive, 'main/' + name), readFileSync(join(root, 'assets', name)))
    assert.equal(entry.productName, id.internal)
    assert.equal(entry.displayName, id.display)
    assert.equal(entry.name, review ? 'ag-desktop-review' : 'ag-desktop')
    assert.ok(extractFile(archive, 'ui/index.html').toString().includes('AG_&gt;'))
    const binary = windowsBinary(template, ico, packageInfo.version, hash, review)
    const info = inspect(binary, id.display, expected)
    assert.ok(info.iconGroups)
    for (const m of info.records) {
      assert.equal(m.InternalName, id.internal)
      assert.equal(m.OriginalFilename, id.internal + '.exe')
      assert.doesNotMatch(m.OriginalFilename, /[<>:"/\\|?*]/)
    }
    report.applications.push({ review, entry, ...info })
  }
  const compiler = process.env.MAKENSIS || join(root, '../.tmp-ag-lab/nsis-3.13/Bin/makensis.exe')
  const payload = join(dir, 'payload'),
    remove = join(dir, 'test.nsh'),
    setup = join(dir, 'setup.exe')
  mkdirSync(payload)
  writeFileSync(join(payload, 'sample.txt'), 'Test payload')
  const sha256 = createHash('sha256').update('Test payload').digest('hex')
  writeFileSync(remove, installerPlan([{ name: 'sample.txt', sha256 }]).include)
  assert.deepEqual([...plate.matchAll(/<path d="([^"]+)"/g)].map(m => m[1]), [
    AG_MARK_A,
    AG_MARK_G,
    'M210 76H265V99H210Z',
    'M272 6H310L354 50V54L310 98H272L318 52Z'
  ])
  const art = await strikeArt(dir)
  const wizard = join(dir, 'ag-strike.bmp')
  assert.deepEqual(art, ['/DAGWIZARD=' + wizard, '/DAGHEADER=' + join(dir, 'ag-header.bmp')])
  const pixels = readFileSync(wizard)
  assert.equal(pixels.toString('ascii', 0, 2), 'BM')
  assert.equal(pixels.readUInt32LE(10), 54)
  assert.equal(pixels.readUInt32LE(18), 492)
  assert.equal(pixels.readUInt32LE(22), 942)
  assert.equal(pixels.readUInt16LE(28), 24)
  assert.equal(pixels.length, 54 + 492 * 942 * 3)
  report.wizardSHA256 = createHash('sha256').update(pixels).digest('hex')
  execFileSync(
    compiler,
    [
      '/NOCD',
      '/INPUTCHARSET',
      'UTF8',
      '/V2',
      '/DOUTFILE=' + setup,
      '/DVERSION=' + packageInfo.version,
      '/DAGICON=' + icon,
      ...art,
      '/DFILELIST=' + remove,
      join(root, 'scripts/setup.nsi')
    ],
    { cwd: payload, windowsHide: true }
  )
  report.setup = inspect(readFileSync(setup), desktopIdentity(false).display, expected)
  assert.ok(report.setup.iconGroups)
  const out = join(root, '.tmp-native')
  mkdirSync(out, { recursive: true })
  for (const bmp of ['ag-strike.bmp', 'ag-header.bmp']) copyFileSync(join(dir, bmp), join(out, bmp))
  writeFileSync(join(out, 'brand-windows.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('Read Windows binary resources from both entries and the unlaunched setup fixture')
} finally {
  if (realpathSync(dir) !== dir || dirname(dir) !== temp || !dir.startsWith(join(temp, 'ag-meta-')))
    throw Error('Unexpected staging path')
  rmSync(dir, { recursive: true, maxRetries: 3 })
}
