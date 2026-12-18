import assert from 'node:assert/strict'

export const helperSuffixes = Object.freeze(['', ' (Plugin)', ' (GPU)', ' (Renderer)'])

// Electron 45.7.0, ElectronMainDelegate::OverrideChildProcessPath on macOS.
// Keep the actual plist value independent of the expected product name.
export function electronHelperApp(bundleName, apps) {
  return ['Electron Helper.app', bundleName + ' Helper.app'].find(name => apps.includes(name))
}

export function verifyMacNames(info, internal, display) {
  assert.equal(info.CFBundleName, internal, 'Unexpected CFBundleName')
  assert.equal(info.CFBundleDisplayName, display, 'Unexpected CFBundleDisplayName')
}

export function verifyMacHelpers(info, apps, { internal, display, id }) {
  const names = [...apps.keys()].sort()
  assert.equal(
    electronHelperApp(info.CFBundleName, names),
    internal + ' Helper.app',
    'Electron must resolve the correct helper from the main Info.plist'
  )
  verifyMacNames(info, internal, display)
  assert.equal(info.CFBundleExecutable, internal)
  assert.equal(info.CFBundleIdentifier, id)
  assert.deepEqual(names, helperSuffixes.map(suffix => internal + ' Helper' + suffix + '.app').sort())
  for (const suffix of helperSuffixes) {
    const executable = internal + ' Helper' + suffix
    const meta = apps.get(executable + '.app')
    verifyMacNames(meta, executable, display + ' Helper' + suffix)
    assert.equal(meta.CFBundleExecutable, executable)
    const role = suffix ? '.' + suffix.slice(2, -1).toLowerCase() : ''
    assert.equal(meta.CFBundleIdentifier, id + '.helper' + role)
    assert.equal(meta.CFBundlePackageType, 'APPL')
    assert.equal(meta.LSUIElement, true)
  }
  return names
}
