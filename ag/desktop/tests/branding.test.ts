import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { displayName, desktopIdentity } from '../src/branding.ts'
import { printable } from '../src/main/print.ts'

const source = (file: string) => readFile(new URL('../' + file, import.meta.url), 'utf8')
const { installerEdition }: { installerEdition(employee: boolean): { setup: string } } = await import(
  new URL('./lab/installer-editions.mjs', import.meta.url).href
)

test('both Electron profiles retain their existing path, app id and filename', async () => {
  const metadata = JSON.parse(await source('package.json'))
  assert.equal(displayName, 'AG_>')
  assert.equal(metadata.displayName, displayName)
  assert.equal(metadata.name, 'ag-desktop')
  assert.equal(metadata.productName, 'AG Desktop')
  assert.deepEqual(desktopIdentity(false), {
    internal: metadata.productName,
    display: displayName,
    id: 'org.getag.desktop'
  })
  assert.deepEqual(desktopIdentity(true), {
    internal: 'AG Desktop Review',
    display: 'AG_> Review',
    id: 'org.getag.desktop.review'
  })
  for (const review of [false, true]) assert.doesNotMatch(desktopIdentity(review).internal, /[<>:"/\\|?*]/)
})
test('display copy is escaped once in markup and literal in Windows setup', async () => {
  for (const html of [await source('index.html'), printable('Sample')]) {
    assert.ok(html.includes('<title>AG_&gt;</title>'))
  }
  const { setup } = installerEdition(false)
  const records = await source('scripts/windows/InstallCatalog.cs')
  assert.match(records, /Display = employee \? "AG_> \(Managed\)" : "AG_>";/)
  assert.match(records, /Edition = employee \? "AG Desktop Managed" : "AG Desktop";/)
  assert.match(records, /Arp = @"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\AGDesktop";/)
  assert.match(records, /Key = Arp \+ \(employee \? "Managed" : ""\);/)
  for (const required of ['Name "AG_>"', '"ProductName" "AG_>"', '!define AGDISPLAY "AG_>"'])
    assert.ok(setup.includes(required), required)
  assert.ok(setup.includes('InstallDir "$LOCALAPPDATA\\Programs\\AG Desktop"'))
  for (const line of setup.split('\n').filter(l => l.includes('AG_>'))) assert.doesNotMatch(line, /\\AG_>/)
})
test('the employee profile and its public registration stay separate from personal and review', () => {
  const { setup } = installerEdition(true)
  assert.deepEqual(desktopIdentity(false, true), {
    internal: 'AG Desktop Managed',
    display: 'AG_>',
    id: 'org.getag.desktop.managed'
  })
  assert.throws(() => desktopIdentity(true, true))
  assert.ok(setup.includes('InstallDir "$LOCALAPPDATA\\Programs\\AG Desktop Managed"'))
  assert.ok(setup.includes('!define MUI_FINISHPAGE_RUN "$INSTDIR\\AG Desktop Managed.exe"'))
  assert.doesNotMatch(setup, /\\AG_>|subscription quota|0\.7\.1/)
})
