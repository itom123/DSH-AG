// DSH's packages ship exactly as npm publishes them. AG adds its own plugin,
// theme and settings through DSH's documented extension points instead.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const scope = 'node_modules/@deepseek-ai'
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')

// The only staged files under @deepseek-ai that npm did not publish. npm ships
// the Computer use animator as source, so cua-native.mjs and mac-resources.mjs
// build it. On Windows four Microsoft .NET libraries are replaced with the
// patched 11.0.1 release (GHSA-jhxf-6qff-p2jg, GHSA-mr7c-36pq-2g89), with the
// assembly bindings and file list that name them. Remove those entries once
// DSH ships 11.0.1 itself.
const helper = 'dsh-cua-windows/native/bin/win-x64/'
export const replaced = Object.freeze(
  [
    'Microsoft.Bcl.AsyncInterfaces.dll',
    'System.IO.Pipelines.dll',
    'System.Text.Encodings.Web.dll',
    'System.Text.Json.dll',
    'dsh-cua-windows.exe.config',
    'cua-helper.json'
  ].map(name => helper + name)
)
export const built = Object.freeze([
  'dsh-cua-animations/native/bin/win32-x64/',
  'dsh-cua-animations/native/bin/darwin-arm64/'
])

function files(root, folder = '', found = []) {
  for (const item of readdirSync(join(root, folder), { withFileTypes: true })) {
    const path = folder + item.name
    if (item.isSymbolicLink()) throw Error('Unexpected link in the staged runtime: ' + path)
    if (item.isDirectory()) files(root, path + '/', found)
    else found.push(path)
  }
  return found
}

/** Staged DSH files whose bytes npm did not publish, outside the lists above. */
export function stockDifferences(official, runtime) {
  const from = join(official, scope)
  const to = join(runtime, scope)
  const changed = []
  const staged = files(to)
  for (const path of staged) {
    if (replaced.includes(path) || built.some(folder => path.startsWith(folder))) continue
    const original = join(from, path)
    if (!existsSync(original) || digest(original) !== digest(join(to, path))) changed.push(path)
  }
  return { files: staged.length, changed }
}

export function assertStock(official, runtime) {
  const { files: count, changed } = stockDifferences(official, runtime)
  if (!count) throw Error('No DSH packages in the staged runtime')
  if (changed.length)
    throw Error('Staged DSH files differ from the published packages:\n' + changed.slice(0, 20).join('\n'))
  return count
}
