import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { scratch } from './fixture.ts'

const desktop = resolve(import.meta.dirname, '..')
const runtime = new URL('../scripts/runtime.mjs', import.meta.url).href
const { engineVersion } = await import(runtime)

// Record every module Node actually resolves while it loads the staging
// script: JSON imports included, type-only imports erased. A scratch copy has
// no node_modules, so packages resolve as they do from the real checkout.
const recorder = `
import { registerHooks } from 'node:module'
const [, , entry, fallback] = process.argv
const edges = []
registerHooks({
  resolve(specifier, context, next) {
    let result
    try {
      result = next(specifier, context)
    } catch (error) {
      if (/^(?:[./]|[a-z]+:)/i.test(specifier)) throw error
      result = next(specifier, { ...context, parentURL: fallback })
    }
    edges.push([context.parentURL ?? '', result.url])
    return result
  }
})
await import(entry)
process.stdout.write(JSON.stringify(edges))
`
function graph(root: string) {
  const entry = join(root, 'scripts', 'runtime.mjs')
  // The second argument keeps runtime.mjs from treating this as its own CLI run.
  const run = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', recorder, '--', 'engine-graph', pathToFileURL(entry).href, runtime],
    { cwd: root, encoding: 'utf8', timeout: 60000, windowsHide: true }
  )
  assert.equal(run.status, 0, run.stderr)
  const local = (url: string) => {
    if (!url.startsWith('file:')) return
    const path = relative(root, fileURLToPath(url))
    if (path.startsWith('..') || path.split(sep)[0] === 'node_modules') return
    return path.split(sep).join('/')
  }
  const edges: [string, string][] = []
  for (const [parent, child] of JSON.parse(run.stdout) as [string, string][]) {
    const to = local(child)
    if (to) edges.push([local(parent) ?? '', to])
  }
  return edges
}

// primary.mjs prepares the Office runtime, which is copied on every build.
// It never writes into node_modules, so its own imports do not gate a copy.
const officeOnly = 'scripts/primary.mjs'
function writers(edges: [string, string][]) {
  const reached = new Set(['scripts/runtime.mjs'])
  for (let grew = true; grew;) {
    grew = false
    for (const [parent, child] of edges)
      if (reached.has(parent) && child !== officeOnly && !reached.has(child)) {
        reached.add(child)
        grew = true
      }
  }
  return reached
}

async function copyTree(root: string, files: Iterable<string>) {
  for (const file of new Set(['package.json', ...files])) {
    await mkdir(dirname(join(root, file)), { recursive: true })
    await copyFile(join(desktop, file), join(root, file))
  }
}

// One isolated edit at a time: append a newline, restamp, restore.
async function changes(root: string, files: Iterable<string>) {
  const base = pathToFileURL(join(root, 'scripts', 'runtime.mjs')).href
  const stamp = () => engineVersion('install', base, 'win32-x64')
  const before = stamp()
  const changed: string[] = []
  for (const file of files) {
    const path = join(root, file)
    const original = await readFile(path)
    await writeFile(path, Buffer.concat([original, Buffer.from('\n')]))
    if (stamp() !== before) changed.push(file)
    await writeFile(path, original)
  }
  assert.equal(stamp(), before)
  return changed
}

test('engine-version covers every local module the node_modules writers load', async t => {
  const root = await scratch(t)
  const edges = graph(desktop)
  const required = writers(edges)
  // Guard against a silent recorder: direct writers and a transitive module.
  for (const file of ['scripts/ui-copy.mjs', 'scripts/voice-assets.mjs', 'runtime/presets.mjs'])
    assert.ok(required.has(file), file)
  await copyTree(
    root,
    edges.map(([, child]) => child)
  )
  assert.deepEqual(
    (await changes(root, required)).sort(),
    [...required].sort(),
    'Add each missing module to engineVersion in scripts/runtime.mjs'
  )
})

test('engine-version keeps the staged copy for unrelated edits', async t => {
  const root = await scratch(t)
  const edges = graph(desktop)
  const required = writers(edges)
  const office = [...new Set(edges.map(([, child]) => child))].filter(file => !required.has(file))
  assert.ok(office.includes(officeOnly))
  // shared.ts is a type-only import of approval.ts. worker.mjs is copied on
  // every build. Neither may force a fresh node_modules copy.
  const controls = ['src/shared.ts', 'runtime/worker.mjs']
  await copyTree(root, [...edges.map(([, child]) => child), ...controls])
  assert.deepEqual(await changes(root, [...office, ...controls]), [])
  const base = pathToFileURL(join(root, 'scripts', 'runtime.mjs')).href
  assert.equal(engineVersion('install', base, 'win32-x64'), engineVersion('install', base, 'win32-x64'))
})

test('engine-version changes with the install and the platform the patches render for', async t => {
  const root = await scratch(t)
  await copyTree(
    root,
    graph(desktop).map(([, child]) => child)
  )
  const base = pathToFileURL(join(root, 'scripts', 'runtime.mjs')).href
  const stamps = new Set([
    engineVersion('install', base, 'win32-x64'),
    engineVersion('install-2', base, 'win32-x64'),
    engineVersion('install', base, 'darwin-arm64')
  ])
  assert.equal(stamps.size, 3)
  for (const value of stamps) assert.match(value, /^[a-f0-9]{64}$/)
})

test('a new static import in a staging helper fails the coverage check', async t => {
  const root = await scratch(t)
  await copyTree(
    root,
    graph(desktop).map(([, child]) => child)
  )
  // A new module and JSON asset in a helper, and a type-only import below it.
  const helper = join(root, 'scripts', 'approval-ui.mjs')
  await writeFile(
    helper,
    "import './engine-probe.mjs'\nimport probe from './engine-probe.json' with { type: 'json' }\n" +
      (await readFile(helper, 'utf8'))
  )
  await writeFile(join(root, 'scripts', 'engine-probe.mjs'), 'export const probe = 1\n')
  await writeFile(join(root, 'scripts', 'engine-probe.json'), '{"probe":1}\n')
  const typed = join(root, 'src', 'approval.ts')
  await writeFile(typed, "import type { Probe } from './engine-probe.ts'\n" + (await readFile(typed, 'utf8')))
  await writeFile(join(root, 'src', 'engine-probe.ts'), 'export type Probe = 1\n')
  const required = writers(graph(root))
  assert.ok(!required.has('src/engine-probe.ts'))
  const changed = new Set(await changes(root, required))
  assert.deepEqual([...required].filter(file => !changed.has(file)).sort(), [
    'scripts/engine-probe.json',
    'scripts/engine-probe.mjs'
  ])
})
