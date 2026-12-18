import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { scratch } from './fixture.ts'
import { setLanguage } from '../src/i18n.ts'
import { Problem, issue } from '../src/shared.ts'
import {
  failureCodes,
  harnessFailure,
  HostFailure,
  hostFailure,
  pluginCount,
  recoveryOf,
  startupAdvice,
  startupFailures,
  type StartupFailure
} from '../src/startup-recovery.ts'
const source = '../runtime/startup-recovery.mjs'
const runtime = await import(source)

const defaults = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
// Values a raw error could carry. None may reach the shell.
const secrets = ['C:\\Users\\Kim', '/Users/kim', 'sk-live-0123', 'HTTPS_PROXY', 'draft prompt', '--inspect']
function hostile() {
  const leaf = Object.assign(new Error('Cannot find package ' + secrets.join(' ')), {
    code: 'ERR_MODULE_NOT_FOUND',
    url: 'file:///C:/Users/Kim/plugin/index.mjs'
  })
  return Object.assign(new Error('Startup failed in ' + secrets[0], { cause: new AggregateError([leaf]) }), {
    code: 'E_SECRET_' + secrets[2],
    path: secrets[1],
    env: { HTTPS_PROXY: 'http://user:pass@proxy' },
    argv: ['node', secrets[5]]
  })
}
function assertSanitized(value: unknown) {
  const text = JSON.stringify(value)
  for (const secret of [...secrets, 'Kim', 'kim', 'pass@', 'plugin/index'])
    assert.ok(!text.includes(secret), text)
}

test('Host failure reports carry only a category, an allowlisted code and the launch mode', () => {
  const report = runtime.failureReport('compose', hostile(), true)
  assert.deepEqual(report, { type: 'failed', reason: 'plugins', safe: true, code: 'ERR_MODULE_NOT_FOUND' })
  assertSanitized(report)
  const stages = [
    ['setup', 'setup'],
    ['profileLocked', 'profileLocked'],
    ['profile', 'profile'],
    ['compose', 'plugins'],
    ['services', 'integration'],
    ['workspace', 'workspace'],
    ['elsewhere', 'unknown'],
    ['__proto__', 'unknown'],
    ['toString', 'unknown']
  ]
  for (const [stage, reason] of stages)
    assert.deepEqual(runtime.failureReport(stage, Error(secrets[0])), { type: 'failed', reason, safe: false })
  const coded = (code: string) => Object.assign(Error(secrets[1]), { code })
  assert.equal(runtime.failureReport('compose', coded('EADDRINUSE')).reason, 'port')
  assert.equal(runtime.failureReport('profile', coded('ENOSPC')).reason, 'storage')
  assert.equal(runtime.failureReport('services', coded('EACCES')).reason, 'storage')
  // The selected folder is the user's, so its permission problem stays a workspace problem.
  assert.deepEqual(runtime.failureReport('workspace', coded('EACCES')), {
    type: 'failed',
    reason: 'workspace',
    safe: false,
    code: 'EACCES'
  })
  assert.equal(runtime.failureReport('compose', coded('ECUSTOM')).code, undefined)
  assert.equal(runtime.failureReport('compose', hostile(), 'yes').safe, false)
  // Cycles, hostile accessors and non-errors end with the stage's category.
  const loop: Error & { cause?: unknown } = Error('loop')
  loop.cause = loop
  const trap = new Proxy(
    {},
    {
      get() {
        throw Error(secrets[2])
      }
    }
  )
  for (const value of [loop, trap, secrets[0], undefined, null, 7, { errors: Array(64).fill(loop) }]) {
    const result = runtime.failureReport('profile', value)
    assert.deepEqual(result, { type: 'failed', reason: 'profile', safe: false })
  }
})

test('the shell accepts only allowlisted Host reports and keeps the engine issue for callers', () => {
  assert.deepEqual([...runtime.failureCodes].sort(), [...failureCodes].sort())
  for (const value of ['safe', 'reset', 'SAFE', 'reset ', '', null, {}, ['safe'], 1]) {
    const expected = value === 'safe' || value === 'reset' ? value : undefined
    assert.deepEqual([recoveryOf(value), runtime.recoveryOf(value)], [expected, expected])
  }
  const failure = hostFailure({ type: 'failed', reason: 'plugins', code: 'ENOSPC', safe: true }, 'safe')
  assert.ok(failure instanceof Problem)
  assert.equal(issue(failure), 'engine')
  assert.deepEqual(
    [failure.failure, failure.reference, failure.safe, failure.message],
    ['plugins', 'ENOSPC', true, 'engine']
  )
  // The Host cannot claim shell-side states, an unknown code or a safe start it was not asked for.
  for (const reason of ['busy', 'group', 'timeout', 'exited', secrets[0], undefined]) {
    const parsed = hostFailure({ reason, code: secrets[2], safe: true })
    assert.deepEqual([parsed.failure, parsed.reference, parsed.safe], ['unknown', undefined, false])
  }
  assert.equal(hostFailure({ reason: 'profile', safe: 'true' }, 'safe').safe, false)
})

test('main-process problems reach the shell without error text', () => {
  assert.deepEqual(harnessFailure(new HostFailure('timeout', true)), {
    ready: false,
    failure: 'timeout',
    safe: true
  })
  assert.deepEqual(harnessFailure(new HostFailure('plugins', false, 'ERR_MODULE_NOT_FOUND')), {
    ready: false,
    failure: 'plugins',
    safe: false,
    code: 'ERR_MODULE_NOT_FOUND'
  })
  const mapped: [Problem, StartupFailure][] = [
    [new Problem('busy'), 'busy'],
    [new Problem('model'), 'group'],
    [new Problem('noGroup'), 'group'],
    [new Problem('noModels'), 'noModels'],
    [new Problem('workspace'), 'workspace'],
    [new Problem('storage'), 'storage'],
    [new Problem('cancelled'), 'unknown'],
    [new Problem('engine'), 'unknown']
  ]
  for (const [problem, failure] of mapped)
    assert.deepEqual(harnessFailure(problem), { ready: false, failure })
  const raw = (code: unknown) => Object.assign(Error('mkdir ' + secrets[0]), { code, path: secrets[0] })
  assert.deepEqual(harnessFailure(raw('EACCES')), { ready: false, failure: 'storage', code: 'EACCES' })
  assert.deepEqual(harnessFailure(raw('EADDRINUSE')), { ready: false, failure: 'port', code: 'EADDRINUSE' })
  assert.deepEqual(harnessFailure(raw('ENOENT')), { ready: false, failure: 'unknown', code: 'ENOENT' })
  for (const value of [raw(secrets[2]), hostile(), secrets[1], null]) {
    const result = harnessFailure(value)
    assert.equal(result.failure, 'unknown')
    assertSanitized(result)
  }
  const trap = new Proxy(Error('x'), {
    get(target, key) {
      if (key === 'code') throw Error(secrets[2])
      return Reflect.get(target, key)
    }
  })
  assert.deepEqual(harnessFailure(trap), { ready: false, failure: 'unknown' })
})

test('advice offers the one-launch safe start and the consented reset only where they can help', () => {
  const offers = (failure: StartupFailure, safe: boolean) => {
    const choice = startupAdvice({ ready: false, failure, safe })
    return [choice.safe && 'pause', choice.reset && 'reset'].filter(Boolean).join('+') || 'none'
  }
  // After a normal launch, then after a failed safe start.
  const expected: Record<StartupFailure, [string, string]> = {
    busy: ['none', 'none'],
    profileLocked: ['none', 'none'],
    group: ['none', 'none'],
    noModels: ['none', 'none'],
    workspace: ['none', 'none'],
    port: ['none', 'none'],
    integration: ['none', 'none'],
    setup: ['none', 'none'],
    storage: ['pause', 'none'],
    timeout: ['pause', 'none'],
    exited: ['pause', 'none'],
    unknown: ['pause', 'none'],
    plugins: ['pause+reset', 'none'],
    profile: ['pause+reset', 'reset']
  }
  for (const failure of startupFailures)
    assert.deepEqual([offers(failure, false), offers(failure, true)], expected[failure], failure)
  assert.equal(
    startupAdvice({ ready: false, failure: 'plugins', code: 'ERR_MODULE_NOT_FOUND', safe: true }).reference,
    'plugins · ERR_MODULE_NOT_FOUND · safe'
  )
  const forged = startupAdvice({
    ready: false,
    failure: secrets[0] as StartupFailure,
    code: secrets[2]
  })
  assert.equal(forged.reference, 'unknown')
  assert.equal(forged.text, startupAdvice({ ready: false }).text)
  for (const language of ['zh', 'en'] as const) {
    setLanguage(language)
    try {
      const texts = new Set<string>()
      for (const failure of startupFailures)
        for (const safe of [false, true]) {
          const { text } = startupAdvice({ ready: false, failure, safe })
          assert.ok(text.length > 10)
          assert.equal(/\p{Script=Han}/u.test(text), language === 'zh', text)
          texts.add(text)
        }
      // Each category has its own instructions. Retries after a safe start share two.
      assert.equal(texts.size, startupFailures.length + 2)
    } finally {
      setLanguage('zh')
    }
  }
})

test('the safe start keeps the default bundles in template order and drops the profile patch layer', () => {
  const layer = (packageName: string) => ({ packageName, packageDir: '/x/' + packageName, patches: [{}] })
  const profile = {
    name: 'desktop',
    dir: '/profiles/desktop',
    patchPath: '/profiles/desktop/cordis.patch.yml',
    layers: [layer(defaults[1]), layer('@example/broken'), layer(defaults[0])],
    patches: [{ insert: [{ id: 'third-party', name: '@example/broken' }] }],
    skippedBundles: [{ packageName: '@example/missing', reason: 'unreadable' }]
  }
  const before = structuredClone(profile)
  const safe = runtime.safeProfile(profile, defaults)
  assert.deepEqual(
    safe.layers.map((l: { packageName: string }) => l.packageName),
    defaults
  )
  assert.deepEqual(safe.patches, [])
  assert.deepEqual(
    [safe.dir, safe.patchPath, safe.skippedBundles],
    [profile.dir, profile.patchPath, profile.skippedBundles]
  )
  assert.deepEqual(profile, before)
  assert.throws(() => runtime.safeProfile({ ...profile, layers: [layer(defaults[0])] }, defaults))
  const off = [{ id: 'upstream-skills', disabled: true }]
  assert.deepEqual(runtime.safeProfile(profile, defaults, off).patches, off)
  // No live recomposition: HMR is off, and the editor and Settings that would
  // reload the full profile give way to the paused row.
  const [hmr, editor, settings, paused, ...rest] = runtime.safeRows
  assert.deepEqual(
    [hmr, editor, settings, rest],
    [
      { id: 'hmr', disabled: true },
      { id: 'config-editor', disabled: true },
      { id: 'settings', disabled: true },
      []
    ]
  )
  assert.deepEqual(paused, {
    insert: [{ id: 'ag-paused-config', name: new URL('../runtime/paused-config.mjs', import.meta.url).href }]
  })
})

test('a paused launch keeps only the user’s own off switches for default rows', () => {
  const composed = [
    { id: 'upstream-skills', name: '@deepseek-ai/dsh-upstream-skills' },
    { id: 'skill-office', name: '@deepseek-ai/dsh-skill-office' },
    { id: 'ui-theme', name: '@deepseek-ai/dsh-client-ui-theme' },
    {
      id: 'group',
      name: 'cordis:group',
      group: true,
      config: [{ id: 'nested', name: '@deepseek-ai/nested' }]
    }
  ]
  const safe = {
    patchPath: '/profiles/desktop/cordis.patch.yml',
    layers: defaults.map(packageName => ({ packageName, patches: [{ insert: composed }] }))
  }
  let read: unknown[] | undefined
  const dsh = {
    loadOptionalPatches: (bin: string, file: string) => {
      assert.deepEqual([bin, file], ['dsh', safe.patchPath])
      return read
    },
    composeEntries: (layers: { insert?: unknown[] }[][]) => layers.flat().flatMap(patch => patch.insert ?? [])
  }
  read = [
    { id: 'upstream-skills', disabled: true },
    { id: 'skill-office', disabled: true },
    { id: 'skill-office', disabled: false },
    { id: 'ui-theme', config: { preference: 'dark' } },
    { id: 'ui-theme', name: '@example/other', disabled: true },
    { id: 'nested', disabled: true },
    { id: 'third-party', disabled: true },
    { id: 'skill-office', disabled: { __jsExpr: 'true' } },
    { insert: [{ id: 'third-party', name: '@example/broken' }] },
    { disabled: true },
    null
  ]
  assert.deepEqual(runtime.offSwitches(dsh, safe), [
    { id: 'upstream-skills', disabled: true },
    { id: 'nested', disabled: true }
  ])
  read = undefined
  assert.deepEqual(runtime.offSwitches(dsh, safe), [])
  const unreadable = {
    ...dsh,
    loadOptionalPatches: () => {
      throw Error('dsh: failed to read patches ' + secrets[0])
    }
  }
  assert.deepEqual(runtime.offSwitches(unreadable, safe), [])
})

test('only a capped count of added plugins that did not start leaves the Host', () => {
  const tree = (id: string) => ({ tree: { ctx: { fiber: { entry: id ? { id } : undefined } } } })
  const row = (
    id: string,
    fiber?: { state: number },
    options: { root?: string; disabled?: () => boolean } = {}
  ) => ({
    options: { id, name: '@example/' + id, config: { token: secrets[2] } },
    parent: tree(options.root ?? 'include'),
    fiber,
    get disabled() {
      return options.disabled?.() ?? false
    }
  })
  const entries = [
    row('default-failed'),
    row('added-active', { state: 2 }),
    row('added-pending', { state: 0 }),
    row('added-import'),
    row('added-failed', { state: 3 }),
    row('added-disposed', { state: 4 }),
    row('added-off', undefined, { disabled: () => true }),
    row('added-expression', undefined, {
      disabled: () => {
        throw Error(secrets[1])
      }
    }),
    row('preset-row', undefined, { root: 'preset' })
  ]
  const known = new Set(['default-failed'])
  const count = runtime.failedPlugins({ loader: { entries: () => entries } }, known)
  assert.equal(count, 4)
  const many = Array.from({ length: 200 }, (_, index) => row('added-' + index))
  assert.equal(runtime.failedPlugins({ loader: { entries: () => many } }, known), 99)
  for (const [value, expected] of [
    [1, 1],
    [99, 99],
    [150, 99],
    [0, 0],
    [-1, 0],
    [1.5, 0],
    ['3', 0],
    [Number.NaN, 0],
    [null, 0],
    [secrets[0], 0]
  ] as const)
    assert.equal(pluginCount(value), expected, String(value))
  const ids = runtime.composedIds(
    (layers: { insert?: unknown[] }[][]) => layers.flat().flatMap(patch => patch.insert ?? []),
    [
      [{ insert: [{ id: 'a' }, { id: 'g', group: true, config: [{ id: 'b' }] }] }],
      [{ id: 'a', disabled: true }]
    ]
  )
  assert.deepEqual([...ids].sort(), ['a', 'b', 'g'])
})

test('profile preparation calls the pinned DSH facilities in order, and only a reset rewrites', () => {
  const calls: unknown[][] = []
  const loaded = {
    patchPath: '/profiles/desktop/cordis.patch.yml',
    layers: defaults.map(packageName => ({ packageName, patches: [] })),
    patches: [{ id: 'saved-setting' }],
    skippedBundles: []
  }
  const dsh = {
    sanitizeProfile: (...args: unknown[]) => calls.push(['sanitizeProfile', ...args]),
    initProfile: (...args: unknown[]) => calls.push(['initProfile', ...args]),
    loadProfileDirectory: (...args: unknown[]) => {
      calls.push(['loadProfileDirectory', ...args])
      return loaded
    },
    // Read only for a safe start, to keep the user's off switches.
    loadOptionalPatches: (...args: unknown[]) => {
      calls.push(['loadOptionalPatches', ...args])
      return [
        { id: 'saved-switch', disabled: true },
        { id: 'saved-setting', config: { secret: secrets[2] } }
      ]
    },
    composeEntries: () => [
      { id: 'saved-switch', name: 'default' },
      { id: 'saved-setting', name: 'default' }
    ]
  }
  const options = { dir: '/profiles/desktop', installAnchor: '/dsh/package.json', bundles: defaults }
  const expected = (...extra: unknown[]) => [
    ['initProfile', options.dir, defaults],
    ['loadProfileDirectory', 'dsh', options.dir, options.installAnchor, ...extra]
  ]
  for (const recovery of [undefined, 'unknown']) {
    calls.length = 0
    assert.equal(runtime.prepareProfile(dsh, { ...options, recovery }), loaded)
    assert.deepEqual(calls, expected())
  }
  calls.length = 0
  assert.deepEqual(runtime.prepareProfile(dsh, { ...options, recovery: 'safe' }).patches, [
    { id: 'saved-switch', disabled: true }
  ])
  assert.deepEqual(calls, [
    ...expected({ userLayer: false }),
    ['loadOptionalPatches', 'dsh', loaded.patchPath]
  ])
  calls.length = 0
  assert.equal(runtime.prepareProfile(dsh, { ...options, recovery: 'reset' }), loaded)
  assert.deepEqual(calls, [['sanitizeProfile', 'dsh', options.dir, defaults], ...expected()])
})

// Runs where the pinned runtime is installed, for example a full desktop checkout.
const require = createRequire(import.meta.url)
let pinned: string | undefined
try {
  pinned = require.resolve('@deepseek-ai/dsh/package.json')
} catch {
  pinned = undefined
}
test(
  'the pinned DSH facilities pause, keep and back up synthetic profile files as the recovery assumes',
  { skip: !pinned && 'the pinned DSH runtime is not installed in this checkout' },
  async t => {
    const boot = '@deepseek-ai/dsh-app-boot'
    const official = '@deepseek-ai/dsh-official-bundles'
    const dsh = await import(boot)
    const { PROFILE_TEMPLATES } = await import(official)
    const bundles = PROFILE_TEMPLATES.web.bundles
    assert.deepEqual(bundles, defaults)
    const dir = join(await scratch(t), 'profiles', 'desktop')
    await mkdir(dir, { recursive: true })
    dsh.initProfile(dir, bundles)
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    manifest.dsh.profile.bundles.push('@example/broken-plugin')
    manifest.dependencies = { '@example/broken-plugin': '1.0.0' }
    await writeFile(join(dir, 'package.json'), JSON.stringify(manifest, undefined, 2) + '\n')
    // A third-party row, an off switch and a setting for default rows.
    const patch =
      "- insert:\n    - id: broken-row\n      name: '@example/broken-plugin'\n" +
      '- id: upstream-skills\n  disabled: true\n- id: ui-theme\n  config:\n    preference: dark\n'
    await writeFile(join(dir, 'cordis.patch.yml'), patch)
    const files = async () =>
      Object.fromEntries(
        await Promise.all(
          (await readdir(dir)).sort().map(async file => [file, await readFile(join(dir, file), 'utf8')])
        )
      )
    const original = await files()
    const options = { dir, installAnchor: pinned, bundles }
    const loaders = {
      initProfile: dsh.initProfile,
      loadProfileDirectory: dsh.loadProfileDirectory,
      sanitizeProfile: dsh.sanitizeProfile,
      loadOptionalPatches: dsh.loadOptionalPatches,
      composeEntries: dsh.composeEntries
    }

    const normal = runtime.prepareProfile(loaders, options)
    assert.deepEqual(
      normal.layers.map((l: { packageName: string }) => l.packageName),
      bundles
    )
    assert.deepEqual(
      normal.skippedBundles.map((s: { packageName: string }) => s.packageName),
      ['@example/broken-plugin']
    )
    assert.equal(normal.patches.length, 3)

    const safe = runtime.prepareProfile(loaders, { ...options, recovery: 'safe' })
    assert.deepEqual(
      safe.layers.map((l: { packageName: string }) => l.packageName),
      bundles
    )
    assert.deepEqual(safe.patches, [{ id: 'upstream-skills', disabled: true }])
    assert.deepEqual(await files(), original)

    runtime.prepareProfile(loaders, { ...options, recovery: 'reset' })
    const after = await files()
    const backups = Object.keys(after).filter(file => /^cordis\.patch\.yml\.bak-\d+$/.test(file))
    assert.equal(backups.length, 1)
    assert.equal(after[backups[0]], patch)
    assert.notEqual(after['cordis.patch.yml'], patch)
    const reset = JSON.parse(after['package.json'])
    assert.deepEqual(reset.dsh.profile.bundles, bundles)
    assert.deepEqual(reset.dependencies, manifest.dependencies)
  }
)

test(
  'a paused launch serves the pinned editor and Settings, and refuses every write before any work',
  { skip: !pinned && 'the pinned DSH runtime is not installed in this checkout' },
  async () => {
    const pausedSource = '../runtime/paused-config.mjs'
    const paused = await import(pausedSource)
    const dshRequire = createRequire(pinned as string)
    const base = createRequire(dshRequire.resolve('@deepseek-ai/dsh-base/package.json'))
    const official = (name: string) => import(pathToFileURL(base.resolve(name)).href)
    const { ConfigEditor } = await official('@deepseek-ai/dsh-config-editor')
    const { SettingsForms } = await official('@deepseek-ai/dsh-settings')
    assert.equal(Object.getPrototypeOf(paused.PausedConfigEditor), ConfigEditor)
    assert.equal(Object.getPrototypeOf(paused.PausedSettings), SettingsForms)
    assert.deepEqual(paused.PausedConfigEditor.inject, ConfigEditor.inject)
    // Only the writers, the writable flag and the one-time legacy import change.
    // Reads, forms and schemas stay official.
    const own = (Class: { prototype: object }) => Object.getOwnPropertyNames(Class.prototype).sort()
    assert.deepEqual(own(paused.PausedConfigEditor), ['constructor', 'edit', 'editRow', 'insert', 'remove'])
    assert.deepEqual(own(paused.PausedSettings), ['constructor', 'importLegacyDocument', 'writable'])
    for (const method of own(paused.PausedConfigEditor).slice(1))
      assert.equal(typeof ConfigEditor.prototype[method], 'function', method)
    assert.equal(typeof SettingsForms.prototype.importLegacyDocument, 'function')
    assert.equal(await paused.PausedSettings.prototype.importLegacyDocument.call(null), undefined)
    const writable = (Class: { prototype: object }) =>
      Object.getOwnPropertyDescriptor(Class.prototype, 'writable')?.get?.call(null)
    assert.deepEqual([writable(SettingsForms), writable(paused.PausedSettings)], [true, false])
    const previous = process.env.DSH_AG_UI_LANG
    try {
      for (const language of ['zh', 'en']) {
        process.env.DSH_AG_UI_LANG = language
        for (const method of ['edit', 'editRow', 'insert', 'remove']) {
          // The refusal reads no editor state, profile file or argument.
          const error = await paused.PausedConfigEditor.prototype[method].call(null).then(
            () => undefined,
            (reason: unknown) => reason
          )
          assert.ok(error instanceof paused.PausedError, method)
          assert.equal(error.code, 'AG_PLUGINS_PAUSED')
          assert.equal(/\p{Script=Han}/u.test(error.message), language === 'zh')
          assert.ok(!/[\\/]|cordis|\.ya?ml/.test(error.message), error.message)
        }
      }
    } finally {
      if (previous === undefined) delete process.env.DSH_AG_UI_LANG
      else process.env.DSH_AG_UI_LANG = previous
    }
    const mounted: unknown[] = []
    paused.apply({ plugin: (plugin: unknown) => mounted.push(plugin) })
    assert.deepEqual(
      [paused.name, mounted],
      ['ag-paused-config', [paused.PausedConfigEditor, paused.PausedSettings]]
    )
    // failedPlugins reads Cordis FiberState values; the enum is erased at build time.
    const cordis = dirname(dshRequire.resolve('@deepseek-ai/cordis/package.json'))
    const members = /export const enum FiberState \{([^}]*)\}/
      .exec(await readFile(join(cordis, 'src', 'fiber.ts'), 'utf8'))?.[1]
      .split(',')
      .map(name => name.trim())
    assert.deepEqual([members?.indexOf('FAILED'), members?.indexOf('DISPOSED')], [3, 4])
  }
)

// The paused launch loads paused-config.mjs from the shipped runtime. Every list that stages,
// verifies, fingerprints or compares packaged adapter files must name it.
test('the paused configuration module ships, is verified and is compared in both release formats', async () => {
  const text = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')
  assert.match(await text('../scripts/runtime.mjs'), /'startup-recovery\.mjs',\s*'paused-config\.mjs',/)
  assert.match(await text('../scripts/verify.mjs'), /'startup-recovery\.mjs',\s*'paused-config\.mjs',/)
  const { compiled } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
  assert.ok(compiled.includes('paused-config.mjs'))
  assert.match(await text('../scripts/compare-releases.py'), /"runtime\/paused-config\.mjs"/)
  assert.deepEqual(runtime.safeRows.at(-1), {
    insert: [{ id: 'ag-paused-config', name: new URL('../runtime/paused-config.mjs', import.meta.url).href }]
  })
})
