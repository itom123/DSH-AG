import assert from 'node:assert/strict'
import test from 'node:test'
import { nativeContext } from '../../src/main/updates/inputs.mjs'
for (const edition of ['managed', 'personal']) {
  test(edition + ' uses exact macOS bundle and compiled trust', () => {
    const name = edition === 'personal' ? 'AG Desktop' : 'AG Desktop Managed'
    const appPath = '/Applications/' + name + '.app'
    const inputs = { platform: 'darwin', edition }
    const runtime = {
      edition,
      parentPid: 10,
      dataRoot: 'fixture',
      inputs: {},
      services: {},
      executable: appPath + '/Contents/MacOS/' + name,
      appPath: appPath + '/Contents/Resources/app.asar'
    }
    const actual = nativeContext(inputs, runtime, 'darwin')
    assert.equal(actual.inputs, inputs)
    assert.equal(actual.appPath, appPath)
    assert.ok(!('services' in actual))
    for (const change of [
      { appPath },
      { appPath: runtime.appPath + '.old' },
      { executable: 'other' },
      { parentPid: 0 }
    ])
      assert.throws(() => nativeContext(inputs, { ...runtime, ...change }, 'darwin'))
    assert.throws(() => nativeContext(inputs, runtime, 'win32'))
    const win = nativeContext({ ...inputs, platform: 'win32' }, runtime, 'win32')
    assert.equal(win.appPath, runtime.appPath)
  })
}
