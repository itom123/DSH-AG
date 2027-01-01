// Resolve the same profile on each builder, using only the packaged engine.
// Parsing declarations is a coverage check, not permission to enable plugins.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, relative, sep, resolve as absolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { verifyRuntimeInputs } from './build-checks.mjs'
import { root, output, packageInfo, sha } from './runtime.mjs'
import pin from './dsh-sources.json' with { type: 'json' }
const text = file => readFileSync(file, 'utf8')
const digest = file => sha(readFileSync(file))
const readJson = file => JSON.parse(text(file))
export function profileInventory(runtime, mac = false) {
  const version = packageInfo.version
  const upstream = packageInfo.dependencies['@deepseek-ai/dsh']
  assert.equal(realpathSync(runtime), runtime)
  const officialFiles = verifyRuntimeInputs(runtime, root)
  assert.equal(pin.release, 'dsh-v' + upstream)
  for (const [name, expected] of Object.entries(pin.files))
    assert.equal(digest(join(root, '.tmp-upstream', name)), expected, name)
  const archive = join(root, '.tmp-upstream', pin.ref + '.tar.gz')
  if (existsSync(archive)) assert.equal(digest(archive), pin.sha256)
  const office = readJson(join(runtime, 'primary-runtime/runtime.json'))
  assert.equal(office.desktopVersion, upstream)
  assert.equal(office.arch, mac ? 'arm64' : 'x64')
  assert.equal(office.platform, mac ? 'darwin' : 'win32')
  assert.ok(Object.keys(office.pythonPackages).length >= 14)

  const resolve = createRequire(join(runtime, 'host.mjs')).resolve
  const modules = join(runtime, 'node_modules')
  const fromStage = name => {
    const file = realpathSync(resolve(name))
    assert.ok(file.startsWith(modules + sep), 'Resolved outside staged runtime: ' + name)
    return relative(runtime, file).replaceAll('\\', '/')
  }
  const bundles = []
  const rows = new Map()
  for (const name of ['dsh-base', 'dsh-web-app']) {
    const path = join('@deepseek-ai', name, 'cordis.patch.yml')
    const hash = digest(join(modules, path))
    assert.equal(hash, digest(join(root, 'node_modules', path)))
    // Keep conditions as inert text. A referenced module is not necessarily enabled.
    const patch = parse(text(join(modules, path)).replaceAll('!!js ', ''))
    let inserted = 0
    for (const entry of patch) {
      for (const row of entry.insert ?? [entry]) {
        assert.ok(row.id)
        if (entry.insert) {
          assert.ok(!rows.has(row.id))
          inserted++
        } else assert.ok(rows.has(row.id))
        rows.set(row.id, { ...rows.get(row.id), ...row })
      }
    }
    bundles.push({ name, sha256: hash, inserted })
  }
  const disabledByHost = new Set([
    'authentication-token',
    'deepseek-account',
    'desktop-product-telemetry',
    'product-analytics',
    'session-log-deepseek',
    'plugin-package-inventory-deepseek',
    'ui-settings-session-log',
    'ui-brand-official',
    'ui-settings-account',
    'ui-account-notifications',
    // host.patch spreads managedRows before the default-model override.
    'llm-deepseek',
    'llm-deepseek-account',
    'ui-settings-models',
    'remote-connection',
    'web-search-deepseek',
    'web-deepseek-api',
    'agent-default-model'
  ])
  const list = [...rows.values()].map(({ name, id, disabled }) => {
    const source = name.split('/').slice(0, 2).join('/')
    const version = readJson(join(modules, source, 'package.json')).version
    const entry = fromStage(name)
    return {
      id,
      name,
      version,
      entry,
      entrySHA256: digest(join(runtime, entry)),
      profile:
        disabled === true
          ? 'disabled by profile'
          : typeof disabled === 'string'
            ? 'conditional'
            : 'registered',
      disabledByHost: disabledByHost.has(id)
    }
  })
  for (const id of disabledByHost) assert.ok(rows.has(id))
  const hostModules = Object.fromEntries(
    Object.keys(packageInfo.dependencies)
      .filter(k => k.startsWith('@deepseek-ai/'))
      .map(name => {
        assert.equal(
          readJson(join(modules, name, 'package.json')).version,
          packageInfo.dependencies[name],
          name
        )
        return [name, packageInfo.dependencies[name]]
      })
  )
  // The stock Agent presets AG adds its summary limits to (runtime/presets.mjs).
  const web = readJson(join(modules, '@deepseek-ai/dsh-web-app/package.json'))
  const presets = web.dsh.bundle.patch
    .filter(path => path.startsWith('./presets/'))
    .map(path => ({
      name: path.slice('./presets/'.length, -'.patch.yml'.length),
      sha256: digest(join(modules, '@deepseek-ai/dsh-web-app', path))
    }))
  const summary = {
    application: version,
    release: pin.release,
    commit: pin.ref,
    archive: pin.sha256,
    pinnedFiles: Object.keys(pin.files).length,
    officialFiles,
    profileRows: list.length,
    packages: new Set(list.map(r => r.name.split('/').slice(0, 2).join('/'))).size,
    disabledByProfile: list.filter(i => i.profile === 'disabled by profile').length,
    conditional: list.filter(i => i.profile === 'conditional').length,
    disabledByHost: disabledByHost.size
  }
  return {
    summary,
    bundles,
    hostModules,
    office,
    list,
    presets
  }
}

if (process.argv[1] && absolute(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert.ok(process.platform === 'darwin' && process.arch === 'arm64')
  const { verifyApp, fileHash } = await import('./verify-mac.mjs')
  const rootMac = join(output, 'macOS')
  const app = join(rootMac, 'AG Desktop.app')
  const evidence = join(output, 'evidence/mac')
  assert.equal(realpathSync(evidence), evidence)
  const suite = readJson(join(evidence, 'suite.json'))
  const { archive, reopened, ...original } = readJson(join(rootMac, 'mac-package.json'))
  assert.ok(reopened)
  assert.deepEqual(await verifyApp(app), original)
  const archiveSHA256 = await fileHash(join(rootMac, archive))
  assert.equal(suite.build.archiveSHA256, archiveSHA256)
  const { summary, ...rest } = profileInventory(join(app, 'Contents/Resources/runtime'), true)
  writeFileSync(
    join(evidence, 'profile.json'),
    JSON.stringify(
      {
        ...summary,
        ...rest,
        archiveSHA256,
        scope: 'Static resolution from the Apple silicon release bundle. See suite.json for executed flows.'
      },
      null,
      2
    ) + '\n'
  )
  console.log('Apple silicon inventory', summary)
}
