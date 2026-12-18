import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { displayName, desktopIdentity } from '../src/branding.ts'
import { printable } from '../src/main/print.ts'

const source = (file: string) => readFile(new URL('../' + file, import.meta.url), 'utf8')
const { installerEdition }: { installerEdition(employee: boolean): { setup: string; guard: string } } =
  await import(new URL('./lab/installer-editions.mjs', import.meta.url).href)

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
  const { setup, guard } = installerEdition(false)
  assert.match(setup, /^!include "\$\{__FILEDIR__\}\\setup-guard\.nsh"$/m)
  assert.match(guard, /^  StrCpy \$1 "DisplayName"\s+StrCpy \$0 "AG_>"\s+Call AGWriteString$/m)
  assert.match(
    guard.split('Function AGWriteString')[1].split('FunctionEnd')[0],
    /^  System::Call 'advapi32::RegSetValueExW\(p \$AGKey, w r1, i 0, i 1, w r0, i r5\)i\.r2'$/m
  )
  for (const required of ['Name "AG_>"', '"ProductName" "AG_>"', '"Install AG_>"', '"安装 AG_>"'])
    assert.ok(setup.includes(required), required)
  assert.ok(setup.includes('InstallDir "$LOCALAPPDATA\\Programs\\AG Desktop"'))
  assert.ok(setup.includes('\\Uninstall\\AGDesktop"'))
  for (const line of setup.split('\n').filter(l => l.includes('AG_>'))) assert.doesNotMatch(line, /\\AG_>/)
})
test('the employee profile and its public registration stay separate from personal and review', () => {
  const { setup, guard } = installerEdition(true)
  assert.deepEqual(desktopIdentity(false, true), {
    internal: 'AG Desktop Managed',
    display: 'AG_>',
    id: 'org.getag.desktop.managed'
  })
  assert.throws(() => desktopIdentity(true, true))
  assert.match(guard, /^  StrCpy \$1 "DisplayName"\s+StrCpy \$0 "AG_> \(Managed\)"\s+Call AGWriteString$/m)
  assert.ok(setup.includes('InstallDir "$LOCALAPPDATA\\Programs\\AG Desktop Managed"'))
  assert.match(setup, /^!define ARP ".*\\Uninstall\\AGDesktopManaged"$/m)
  assert.ok(setup.includes('!define MUI_FINISHPAGE_RUN "$INSTDIR\\AG Desktop Managed.exe"'))
  assert.doesNotMatch(setup, /\\AG_>|subscription quota|0\.7\.1/)
})
