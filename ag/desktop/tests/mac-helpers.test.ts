import assert from 'node:assert/strict'
import test from 'node:test'
import { desktopIdentity } from '../src/branding.ts'

const { electronHelperApp, verifyMacHelpers, verifyMacNames } = await import(
  new URL('../scripts/mac-helpers.mjs', import.meta.url).href
)

function fixture(employee: boolean) {
  const internal = employee ? 'AG Desktop Managed' : 'AG Desktop'
  const id = employee ? 'org.getag.desktop.managed' : 'org.getag.desktop'
  const info = {
    CFBundleName: internal,
    CFBundleDisplayName: 'AG_>',
    CFBundleExecutable: internal,
    CFBundleIdentifier: id
  }
  const apps = new Map(
    ['', 'GPU', 'Plugin', 'Renderer'].map(role => {
      const suffix = role ? ' (' + role + ')' : ''
      const executable = internal + ' Helper' + suffix
      return [
        executable + '.app',
        {
          CFBundleName: executable,
          CFBundleDisplayName: 'AG_> Helper' + suffix,
          CFBundleExecutable: executable,
          CFBundleIdentifier: id + '.helper' + (role ? '.' + role.toLowerCase() : ''),
          CFBundlePackageType: 'APPL',
          LSUIElement: true
        }
      ] as const
    })
  )
  return { info, apps, identity: desktopIdentity(false, employee) }
}

for (const employee of [false, true]) {
  const edition = employee ? 'managed' : 'personal'
  test(edition + ' Mac resolves the renamed helper and retains the display brand', () => {
    const { info, apps, identity } = fixture(employee)
    const names = [...apps.keys()]
    assert.equal(electronHelperApp(info.CFBundleName, names), identity.internal + ' Helper.app')
    assert.deepEqual(verifyMacHelpers(info, apps, identity), names.sort())
    const stale = { ...info, CFBundleName: info.CFBundleDisplayName }
    assert.equal(electronHelperApp(stale.CFBundleName, names), undefined)
    assert.throws(() => verifyMacHelpers(stale, apps, identity), /resolve the correct helper/)
    assert.throws(() => verifyMacNames(stale, identity.internal, identity.display), /CFBundleName/)
    assert.throws(() => verifyMacHelpers(info, fixture(!employee).apps, identity))
    // The stock name wins even when the renamed helper is present.
    apps.set('Electron Helper.app', apps.get(identity.internal + ' Helper.app')!)
    assert.equal(electronHelperApp(info.CFBundleName, [...apps.keys()]), 'Electron Helper.app')
    assert.throws(() => verifyMacHelpers(info, apps, identity), /resolve the correct helper/)
  })

  test(edition + ' Mac requires each helper, its internal name, executable and identifier', () => {
    const { info, apps, identity } = fixture(employee)
    for (const [name, meta] of apps) {
      const missing = new Map(apps)
      missing.delete(name)
      assert.throws(() => verifyMacHelpers(info, missing, identity))
      for (const field of ['CFBundleName', 'CFBundleExecutable', 'CFBundleIdentifier']) {
        const changed = new Map(apps)
        changed.set(name, { ...meta, [field]: meta.CFBundleDisplayName })
        assert.throws(() => verifyMacHelpers(info, changed, identity))
      }
    }
  })
}
