// DSH 0.3.0-rc.1. Only detached methods and memory ports. No Host boot,
// subprocess, profile, network, package manager, device or filesystem writes.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { pluginInstallHost } from '../../scripts/plugin-state.mjs'

const stock = process.env.AG_STOCK ?? join(import.meta.dirname, '../../node_modules')
const original = readFileSync(join(stock, '@deepseek-ai/dsh-plugin-manager/lib/index.js'), 'utf8')
assert.equal(
  createHash('sha256').update(original).digest('hex'),
  '38c364fab0d24b29609878cd1d0538cee4c73482ef28947c763a5dd0a1080aca'
)
const staged = pluginInstallHost(original, (text, from, to, count = 1) => {
  assert.equal(text.split(from).length - 1, count, from)
  return text.split(from).join(to)
})
const rows = original.split('\n')
const part = (a, b) => rows.slice(a - 1, b).join('\n')
function detach(source) {
  const i = source.indexOf('function agPrivate(')
  const j = source.indexOf('const REGISTRY_URL =')
  const k = source.indexOf('\t\tasync registries() {')
  const end = source.indexOf('\n\t};\n})();', k)
  assert.ok(j > i && k > j && end > k)
  return new vm.Script(
    [
      // Parse, classify, route, resolve version metadata and handle build decisions.
      part(113, 265),
      part(327, 341),
      part(983, 985),
      part(1036, 1056),
      part(1107, 1174),
      part(1182, 1184),
      part(1487, 1501),
      part(1535, 1565),
      part(1666, 1681),
      part(1743, 1805),
      part(1850, 2032),
      part(2047, 2049),
      i < 0 ? '' : source.slice(i, j),
      'class Manager {',
      source.slice(k, end),
      '}',
      i < 0 ? '({Manager})' : '({Manager, agLogFile, agGitReport})'
    ].join('\n')
  )
}
const variants = { stock: detach(original), staged: detach(staged) }
export const primary = 'http://127.0.0.1:1/team/'
export const backup = 'http://127.0.0.1:1/mirror/'
export const name = '@team/widget'
export const old = '1.0.0'
export const next = '2.0.0'
export const git = ref => 'git+https://127.0.0.1:1/team/widget.git#' + ref.repeat(40)
export const clone = value => JSON.parse(JSON.stringify(value))
const noop = () => {}

export function fixture(opts = {}, variant = 'staged') {
  const trace = { args: [], views: [], events: [], reloads: [], operations: [], loads: [], approvals: {} }
  const source = opts.git ? git('a') : old
  let version = opts.fresh ? undefined : old
  let manifest = {
    dependencies: opts.fresh ? {} : { [name]: source },
    dsh: { profile: { bundles: opts.fresh || opts.disabled ? [] : [name] } }
  }
  let active = manifest.dsh.profile.bundles.length > 0
  let sequence = 0
  const bundle = v => ({ name, version: v, dsh: { bundle: {} } })
  const selected = () => manifest.dsh.profile.bundles.includes(name)
  const file = path => {
    if (path === '/v/package.json') return JSON.stringify(manifest)
    if (path === '/v/pnpm-workspace.yaml') return JSON.stringify(trace.approvals)
    if (path === '/v/anchor') return '{}'
    throw Object.assign(Error('absent'), { code: 'ENOENT' })
  }
  const row = { id: 'fixture', name: 'widget-entry' }
  const hmr = {
    runExclusive: fn => fn(),
    reconcileProfile: async ids => {
      trace.reloads.push([...ids])
      if (opts.pending && ids.length) return { warnings: [], pending: [{ reason: 'restart' }] }
      if (opts.loadFailure && version === next && ids.length) throw Error('load failed')
      active = selected()
      return { warnings: [], pending: [] }
    }
  }
  const ports = {
    URL,
    Buffer,
    AbortController,
    AbortSignal,
    process: { platform: 'win32' },
    randomUUID: () => 'job-' + ++sequence,
    join: (...s) => s.join('/'),
    isAbsolute: s => s.startsWith('/'),
    hostedGitInfo: { fromUrl: noop },
    semver: {
      valid: v => ([old, next].includes(v) ? v : null),
      gt: (a, b) => a === next && b === old,
      prerelease: () => null
    },
    readProfileManifest: () => clone(manifest),
    saveManifest: (_, data) => {
      manifest = data
    },
    readFileSync: file,
    readFile: async path => (path === '/fixture/package.json' ? JSON.stringify(bundle(next)) : file(path)),
    existsSync: path => ['/v/package.json', '/fixture'].includes(path),
    rm: path => assert.equal(path, '/v/pnpm-lock.yaml'),
    writeFileAtomic(path, text) {
      if (path === '/v/package.json') manifest = JSON.parse(text)
      else assert.equal(path, '/v/pnpm-workspace.yaml')
    },
    withFileLock: (_, fn) => fn(),
    PROFILE_COMPATIBILITY_FILENAME: 'compatibility',
    PROTECTED_PLUGINS: new Set(),
    UnsupportedBundlePlatformError: class extends Error {},
    evaluatePluginCompatibility: noop,
    readProfileVersionExemptions: noop,
    assertBundlePlatform: noop,
    resolveBundleDir: () => '/fixture',
    bundlePatchPaths: () => ['/fixture/patch'],
    bundleManifest: () => version && bundle(version),
    loadOverlayPatches(path, patch) {
      trace.loads.push(patch)
      return [row]
    },
    composeEntries: rows => rows.flat(),
    readProfilePatches: () => [],
    readPolicy: async () => ({
      document: {
        setIn: ([, key], value) => {
          trace.approvals[key] = value
        }
      },
      keys: Object.keys(trace.approvals),
      pending: Object.keys(trace.approvals).filter(key => trace.approvals[key] !== true)
    }),
    readProfileRegistry: async () => opts.resolved ?? 'http://127.0.0.1:1/profile/',
    viewProfilePackage: async (_, spec, { registry, fields }) => {
      trace.views.push([spec, registry])
      if (opts.lookupMiss && registry === primary)
        return { exitCode: 1, stderr: 'ERR_PNPM_FETCH_404', stdout: '' }
      const answer = fields.includes('versions') ? { versions: [old, next] } : bundle(next)
      return { exitCode: 0, stdout: JSON.stringify(answer), stderr: '' }
    },
    checkGitConnection: async () => opts.first,
    checkGithubConnection: async () => opts.second,
    chooseGitTransport: async parsed => parsed.spec,
    async runProfilePnpm(_, args, port) {
      assert.ok(trace.args.length < 8)
      trace.args.push([...args])
      const [action, spec] = args
      if (action === 'remove') {
        assert.equal(spec, name)
        if (opts.removeFailure) return { exitCode: 1, output: 'remove failed' }
        delete manifest.dependencies[name]
        version = undefined
      } else {
        assert.equal(action, 'add')
        if (opts.wait) await opts.wait(port.signal)
        for (const [text, stream] of opts.chunks ?? []) port.onOutput(text, stream)
        if (opts.thrown) throw Error(opts.thrown)
        const restoring = spec === name + '@' + old || spec === git('a')
        const failure = restoring ? opts.restoreFailure : opts.failure
        if (failure && !(opts.retry && trace.args.filter(a => a[0] === 'add').length > 1)) {
          if (opts.unlink) version = undefined
          return { exitCode: 1, output: failure, truncated: !!opts.truncated }
        }
        if (!port.signal.aborted) {
          version = restoring ? old : next
          manifest.dependencies[name] = opts.git ? spec : version
        }
      }
      return { exitCode: 0, output: 'done' }
    }
  }
  const { Manager, agLogFile, agGitReport } = variants[variant].runInNewContext(ports, {
    timeout: 500,
    contextCodeGeneration: { strings: false, wasm: false }
  })
  const manager = Object.assign(new Manager(), {
    profile: { name: 'virtual', dir: '/v', installAnchor: '/v/anchor', startedBundles: [] },
    configuredRegistries: {
      registry: opts.implicit ? null : (opts.registry ?? primary),
      fallbackRegistries: opts.fallback ?? []
    },
    versionListLimit: 2,
    versionLookupConcurrency: 1,
    installs: new Map(),
    installedFrom: new Map(),
    packageOperations: new Set(),
    managementBundles: new Set(),
    metas: new Map(),
    abort: new AbortController(),
    ctx: { loader: { entries: () => (active ? [{ options: row, fiber: { uid: 1 } }] : []) } },
    ownerContext: {
      get: key => (key === 'hmr' && !opts.noHmr ? hmr : undefined),
      emit: (key, event) => trace.events.push([key, event]),
      parallel: async (_, event) => {
        const { time, ...facts } = event
        trace.operations.push(facts)
      }
    },
    listing: () =>
      version
        ? [
            {
              name,
              version,
              installed: true,
              removable: true,
              enabled: selected(),
              availability: 'profile',
              source: opts.git ? manifest.dependencies[name] : name + '@' + version
            }
          ]
        : []
  })
  return {
    manager,
    trace,
    agLogFile,
    agGitReport,
    state: () => ({ active, version, manifest, selected: selected() })
  }
}
