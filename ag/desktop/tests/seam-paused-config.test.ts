import assert from 'node:assert/strict'
import test from 'node:test'

const paused = await import('../runtime/' + 'paused-config.mjs')
const dshRequire = (await import('node:module')).createRequire(
  import.meta.resolve('@deepseek-ai/dsh/package.json')
)
const baseRequire = (await import('node:module')).createRequire(
  dshRequire.resolve('@deepseek-ai/dsh-base/package.json')
)
const [{ ConfigEditor }, { SettingsForms }] = await Promise.all([
  import(
    (await import('node:url')).pathToFileURL(baseRequire.resolve('@deepseek-ai/dsh-config-editor')).href
  ),
  import((await import('node:url')).pathToFileURL(baseRequire.resolve('@deepseek-ai/dsh-settings')).href)
])

const editorMethods = ['edit', 'editRow', 'insert', 'remove'] as const
const own = (Class: { prototype: object }) => Object.getOwnPropertyNames(Class.prototype).sort()
const savedLanguage = process.env.DSH_AG_UI_LANG

test.after(() => {
  if (savedLanguage === undefined) delete process.env.DSH_AG_UI_LANG
  else process.env.DSH_AG_UI_LANG = savedLanguage
})

test('paused config keeps the rc.1 editor and settings method arities', () => {
  assert.equal(Object.getPrototypeOf(paused.PausedConfigEditor), ConfigEditor)
  assert.equal(Object.getPrototypeOf(paused.PausedSettings), SettingsForms)
  assert.deepEqual(paused.PausedConfigEditor.inject, ConfigEditor.inject)
  assert.deepEqual(own(paused.PausedConfigEditor), ['constructor', ...editorMethods].sort())
  assert.deepEqual(own(paused.PausedSettings), ['constructor', 'importLegacyDocument', 'writable'])

  assert.deepEqual(
    editorMethods.map(method => [
      method,
      typeof ConfigEditor.prototype[method],
      ConfigEditor.prototype[method].length
    ]),
    [
      ['edit', 'function', 2],
      ['editRow', 'function', 2],
      ['insert', 'function', 1],
      ['remove', 'function', 1]
    ]
  )
  assert.deepEqual(
    editorMethods.map(method => [
      method,
      typeof paused.PausedConfigEditor.prototype[method],
      paused.PausedConfigEditor.prototype[method].length
    ]),
    editorMethods.map(method => [method, 'function', 0])
  )
  assert.equal(typeof SettingsForms.prototype.importLegacyDocument, 'function')
  assert.equal(SettingsForms.prototype.importLegacyDocument.length, 0)
  assert.equal(typeof paused.PausedSettings.prototype.importLegacyDocument, 'function')
  assert.equal(paused.PausedSettings.prototype.importLegacyDocument.length, 0)
  assert.equal(Object.getOwnPropertyDescriptor(SettingsForms.prototype, 'writable')?.get?.length, 0)
  assert.equal(Object.getOwnPropertyDescriptor(paused.PausedSettings.prototype, 'writable')?.get?.length, 0)
})

test('paused config refuses an editor write before reading or changing profile state', async () => {
  process.env.DSH_AG_UI_LANG = 'en'
  const sentinel = { id: 'fixture-row' }
  const change = () => ({ changed: true })
  const error = await paused.PausedConfigEditor.prototype.edit.call(null, sentinel, change).then(
    () => undefined,
    (reason: unknown) => reason
  )
  assert.ok(error instanceof paused.PausedError)
  assert.equal(error.code, 'AG_PLUGINS_PAUSED')
  assert.match(error.message, /Plugins are paused/)
  assert.doesNotMatch(error.message, /fixture-row|changed|cordis|\.ya?ml/i)
  assert.equal(await paused.PausedSettings.prototype.importLegacyDocument.call(null), undefined)
  assert.equal(
    Object.getOwnPropertyDescriptor(paused.PausedSettings.prototype, 'writable')?.get?.call(null),
    false
  )
})
