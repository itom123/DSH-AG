// Load this before Playwright in a standalone lab process. No global
// process or child_process monkey patch. The load hook is removed immediately.
const { assertParent } = require('./playwright-policy.cjs')
assertParent(process.env)
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { registerHooks } = require('node:module')
const { pathToFileURL } = require('node:url')
const { join, dirname } = require('node:path')
const { adaptLauncher, launch } = require('./playwright-launcher.cjs')
const index = require.resolve('playwright-core')
const bundle = join(dirname(index), 'lib', 'coreBundle.js')
const target = pathToFileURL(bundle).href
if (require.cache[bundle] || require.cache[index])
  throw Error('Playwright already loaded outside the lab guard')
for (const [file, digest] of [
  [index, 'a58fb2cec4293e7dcf73c58a179898a4f3986666451a19da4e731fa3af63265b'],
  [
    join(dirname(index), 'lib', 'bootstrap.js'),
    '39dd64cc9472275d1b25c170fefa2a98353bcca598b741788faac2e6e15fc737'
  ]
]) {
  if (require.cache[file] || createHash('sha256').update(readFileSync(file)).digest('hex') !== digest)
    throw Error('Unreviewed Playwright bootstrap')
}
let guarded = false
const hook = registerHooks({
  load(url, context, next) {
    const result = next(url, context)
    if (url !== target) return result
    const source = adaptLauncher(Buffer.from(result.source).toString('utf8'))
    guarded = true
    return { ...result, source }
  }
})
try {
  const raw = require('playwright-core')
  module.exports = Object.freeze({
    chromium: Object.freeze({ launch: options => launch('browser', raw.chromium, options) }),
    _electron: Object.freeze({ launch: options => launch('electron', raw._electron, options) })
  })
  if (!guarded) throw Error('Playwright lab guard was not applied')
} finally {
  hook.deregister()
}
