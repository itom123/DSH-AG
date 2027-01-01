// What AG asks of DSH, checked against the DSH packages that are installed.
// An upgrade that renames or drops an extension point fails here by name,
// before a build. DSH ignores a listener for an event it no longer raises, so
// without this check the AG feature behind it would stop without any error.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'
import { dshVersion } from '../src/dsh-version.ts'

const desktop = join(import.meta.dirname, '..')
const scope = join(desktop, 'node_modules', '@deepseek-ai')
const json = (path: string) => JSON.parse(readFileSync(join(desktop, path), 'utf8'))

function walk(folder: string, type: RegExp): string[] {
  if (!existsSync(folder)) return []
  return readdirSync(folder, { withFileTypes: true }).flatMap(item => {
    const path = join(folder, item.name)
    if (item.isDirectory()) return item.name === 'node_modules' ? [] : walk(path, type)
    return type.test(item.name) ? [path] : []
  })
}

// ag-ui/client.js is the built copy of src/native.
const source = (folder: string) =>
  walk(join(desktop, folder), /\.(?:mjs|jsx|ts)$/)
    .filter(path => !path.endsWith('client.js'))
    .map(path => ({ path: relative(desktop, path).replaceAll('\\', '/'), text: readFileSync(path, 'utf8') }))
const host = source('runtime')
const view = source('src/native')

const packages = readdirSync(scope)
const published = packages.map(name => {
  const files = ['lib', 'dist'].flatMap(dir => walk(join(scope, name, dir), /\.(?:js|mjs|ts)$/))
  return files.map(path => readFileSync(path, 'utf8')).join('\n')
})
const dsh = published.join('\n')
const rows = packages
  .flatMap(name => walk(join(scope, name), /\.ya?ml$/))
  .map(path => readFileSync(path, 'utf8'))
  .join('\n')

type Use = Map<string, Set<string>>
function uses(files: { path: string; text: string }[], pattern: RegExp): Use {
  const found: Use = new Map()
  for (const { path, text } of files)
    for (const match of text.matchAll(pattern)) {
      const name = match.slice(1).find(Boolean)!
      found.set(name, (found.get(name) ?? new Set()).add(path))
    }
  return found
}
// Names AG declares itself, or that belong to Node and the browser.
function missing(used: Use, exists: (name: string) => boolean, own: (name: string) => boolean) {
  return [...used]
    .filter(([name]) => !own(name) && !exists(name))
    .map(([name, files]) => name + ' (' + [...files].join(', ') + ')')
}
const quoted = (name: string) => new RegExp('["\'`]' + name.replace(/[.$]/g, '\\$&') + '["\'`]')
const provided = (name: string) =>
  new RegExp('(?:super\\(\\w+,\\s*|provide\\(\\s*)["\'`]' + name.replace(/[.$]/g, '\\$&') + '["\'`]')

test('one DSH release is named everywhere', () => {
  const { dependencies } = json('package.json')
  const pins = Object.entries<string>(dependencies).filter(([name]) => /^@deepseek-ai\/dsh(?:-|$)/.test(name))
  assert.ok(pins.length > 0)
  assert.deepEqual(
    pins.filter(([, version]) => version !== dshVersion),
    []
  )
  assert.equal(json('scripts/dsh-sources.json').release, 'dsh-v' + dshVersion)
  assert.equal(json('node_modules/@deepseek-ai/dsh/package.json').version, dshVersion)
})

test('every DSH event AG listens to or raises still exists', () => {
  // A call may break after the bracket, so the name can be on its own line.
  const call =
    /\bctx\s*\.(?:on|once|emit|parallel|serial|bail|waterfall)\(\s*(?:[\w.]+,\s*)?['"`]([\w-]+(?:\/[\w.-]+)+)['"`]/g
  const used = uses([...host, ...view], call)
  assert.ok(used.has('agent/request-finish') && used.size > 10, [...used.keys()].join())
  const declared = new Set(
    [...dsh.matchAll(/^\s*(?:readonly )?['"]([\w-]+(?:\/[\w.-]+)+)['"]\??\s*[(:]/gm)].map(match => match[1])
  )
  assert.ok(!declared.has('agent/request-error'), 'The check must be able to see a retired event')
  assert.deepEqual(
    missing(
      used,
      name => declared.has(name),
      name => name.startsWith('ag/') || name.startsWith('ag-')
    ),
    []
  )
})

test('every DSH screen position AG fills still exists', () => {
  const used = uses(view, /slots\.inject\(\s*'([\w.-]+)'|\bname: '([a-z]+(?:\.[\w-]+)+)'/g)
  assert.ok(used.size > 5, [...used.keys()].join())
  assert.deepEqual(
    missing(
      used,
      name => quoted(name).test(dsh),
      () => false
    ),
    []
  )
})

test('every DSH service AG reads still exists', () => {
  const used = uses([...host, ...view], /\b(?:ctx|scope)\.get\(\s*'([\w.]+)'/g)
  assert.ok(used.size > 5, [...used.keys()].join())
  const own = new Set([...uses([...host, ...view], /\.(?:provide|set)\(\s*'([\w.]+)'/g).keys()])
  assert.deepEqual(
    missing(
      used,
      name => provided(name).test(dsh),
      name => own.has(name)
    ),
    []
  )
})

test('every settings row AG changes names a row DSH ships', () => {
  const used = uses(
    host.filter(file =>
      /\/(?:host|presets|startup-recovery|managed|quit-inspection|mcp-credentials)\.mjs$/.test(file.path)
    ),
    /\{\s*id: '([a-z][\w-]+)',\s*(?:disabled|config|isolate)\b/g
  )
  assert.ok(used.size > 15, [...used.keys()].join())
  assert.deepEqual(
    missing(
      used,
      name => new RegExp('\\bid: [\'"]?' + name + '\\b').test(rows),
      name => name.startsWith('ag-')
    ),
    []
  )
})

test('every DSH package AG imports or depends on in the page is installed', () => {
  const used = uses([...host, ...view], /(?:from|import\()\s*'(@deepseek-ai\/[\w-]+)/g)
  const files = new Set(['runtime/ag-ui/package.json'])
  for (const name of json('runtime/ag-ui/package.json').dsh.client.inject) used.set(name, files)
  assert.deepEqual(
    missing(
      used,
      name => packages.includes(name.split('/')[1]),
      () => false
    ),
    []
  )
})

test('every DSH colour and size AG sets is one DSH still defines', async () => {
  const { themeTokens } = await import(new URL('../src/native/theme.mjs', import.meta.url).href)
  const names = Object.keys(themeTokens)
  assert.ok(names.length > 90)
  assert.deepEqual(
    names.filter(name => !new RegExp(name + '\\s*:').test(dsh)),
    []
  )
  // Every reference follows the palette, so each is defined for both modes.
  const strike = readFileSync(join(desktop, 'src/strike.css'), 'utf8')
  for (const { light, dark } of Object.values<{ light: string; dark: string }>(themeTokens)) {
    assert.equal(light, dark)
    for (const [, name] of light.matchAll(/var\((--ag-[\w-]+)\)/g))
      assert.ok(strike.includes(name + ':'), name)
  }
})

test("AG's links into the Plugins page use calls and ids DSH has", () => {
  const client = (name: string) => readFileSync(join(scope, name, 'lib/client.js'), 'utf8')
  const manager = client('dsh-client-ui-plugin-manager')
  const calls = uses(view, /\bnavigation\??\.(\w+)\(/g)
  assert.ok(calls.size >= 4, [...calls.keys()].join())
  assert.deepEqual(
    missing(
      calls,
      name => new RegExp('\\b' + name + '\\s*(?::|\\()').test(manager),
      () => false
    ),
    []
  )
  const connectors = client('dsh-client-ui-connectors')
  for (const id of ['connectors', 'official:', 'server:']) assert.match(connectors, quoted(id), id)
  assert.ok(connectors.includes('mcp-server-'))
  assert.match(client('dsh-client-ui-settings-web-search'), /id:\s*["'`]web-search["'`]/)
  // AG's version row takes the place of this one by using its id.
  assert.match(client('dsh-client-ui-settings-general'), quoted('current-version'))
})

test('each plugin AG asks agents to leave alone also warns the person, in both languages', async () => {
  const { consentBundles } = await import(new URL('../runtime/plugin-consent.mjs', import.meta.url).href)
  const notes = readFileSync(join(desktop, 'src/native/plugin-notes.jsx'), 'utf8')
  const warned = [...notes.matchAll(/^ {2}'(@deepseek-ai\/[\w-]+)': \{/gm)].map(row => row[1])
  assert.deepEqual(warned.sort(), Object.keys(consentBundles).sort())
  for (const name of warned) assert.ok(packages.includes(name.split('/')[1]), name)
  const english = json('src/en.json')
  for (const [, text] of notes.matchAll(/(?:title|body|text)[:=]\s*['"]([^'"]+)['"]/g))
    assert.ok(english[text], text)
})
