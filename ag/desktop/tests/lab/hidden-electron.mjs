// The only Electron a hidden lab may start on macOS: the disposable, background-only
// copy that scripts/test-mac.mjs builds and names in AG_QA_ELECTRON. The stock
// Electron.app shows a Dock icon and reaches the login keychain, so a lab that
// cannot verify the copy fails before anything starts. Windows labs keep the
// stock electron.exe and hide their own windows.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const QA_BUNDLE_ID = 'org.getag.qa.isolated'
// For every hidden macOS launch. The mock keychain leaves the login keychain alone.
export const QA_SWITCHES = [
  '--noerrdialogs',
  '--use-mock-keychain',
  '--disable-breakpad',
  '--disable-crash-reporter'
]

// The executable, a real path inside an AG Capture.app whose Info.plist sets
// LSUIElement, LSBackgroundOnly and the QA identifier, as test-mac.mjs writes it.
export function hiddenElectron(executable = process.env.AG_QA_ELECTRON) {
  assert.ok(
    typeof executable === 'string' && executable.endsWith('/AG Capture.app/Contents/MacOS/Electron'),
    'On macOS run this lab through scripts/test-mac.mjs, which provides the hidden AG_QA_ELECTRON'
  )
  assert.equal(realpathSync(executable), executable, 'AG_QA_ELECTRON must be a real path')
  const plist = join(dirname(executable), '..', 'Info.plist')
  const info = JSON.parse(
    execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' })
  )
  assert.ok(
    info.LSUIElement === true && info.LSBackgroundOnly === true && info.CFBundleIdentifier === QA_BUNDLE_ID,
    'AG_QA_ELECTRON must be a background-only, UI-element bundle with the id ' + QA_BUNDLE_ID
  )
  return executable
}

// The launched app's own account on macOS: home, CoreFoundation home and
// temporary folder, so it never reads or writes the person's.
export function privateAccount(home, temp) {
  return { HOME: home, CFFIXED_USER_HOME: home, TMPDIR: temp.endsWith('/') ? temp : temp + '/' }
}
