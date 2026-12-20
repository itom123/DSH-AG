import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The pinned plugin_manager tool on the pinned DSH tool pipeline, with the
// real PluginManager on a throwaway profile. pnpm points at a missing file,
// so no call can reach a registry or Git host.
const consent = await import(new URL('../runtime/plugin-consent.mjs', import.meta.url).href)
const { permissions, preset } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
const { compiled } = await import(new URL('../scripts/native-evidence.mjs', import.meta.url).href)
const { disclosures } = await import(new URL('../scripts/plugin-state.mjs', import.meta.url).href)
const { Context } = (await import('@deepseek-ai/cordis')) as any
const { default: ToolsService } = (await import('@deepseek-ai/dsh-tools')) as any
const native = (await import('@deepseek-ai/dsh-tool-registry-native')) as any
const managerTool = (await import('@deepseek-ai/dsh-plugin-manager/tools')) as any
const { default: PluginManager, parseInstallSpec } = (await import('@deepseek-ai/dsh-plugin-manager')) as any
const { initProfile, loadProfileDirectory } = (await import('@deepseek-ai/dsh-app-boot')) as any
const { OPTIONAL_BUNDLES, PROFILE_TEMPLATES } = (await import('@deepseek-ai/dsh-official-bundles')) as any
const require = createRequire(import.meta.url)
const anchor = require.resolve('@deepseek-ai/dsh/package.json')
const source = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

const RESUME = '@deepseek-ai/dsh-session-auto-resume'
const TRANSLATION = '@deepseek-ai/dsh-experimental-cot-translation-bundle'
const TIMELINE = '@deepseek-ai/dsh-timeline'
const CONSENT = 'AG_PLUGIN_CONSENT_REQUIRED'
const SOURCE = 'AG_PLUGIN_INSTALL_SWITCHED_OFF'

type Manager = Record<string, (...args: any[]) => any>
// A manager that records what reached it, for paths that would run pnpm.
function recorder(bundles: Record<string, { enabled: boolean; modules?: string[] }> = {}) {
  const calls: unknown[][] = []
  const changed = (stage: string, target: string, enabled: boolean) => ({
    stage,
    target,
    enabled,
    changed: true,
    application: 'applied'
  })
  const manager: Manager = {
    async listBundles(options?: { names?: string[] }) {
      return (options?.names ?? Object.keys(bundles))
        .filter(name => Object.hasOwn(bundles, name))
        .map(name => ({
          name,
          enabled: bundles[name].enabled,
          rows: (bundles[name].modules ?? []).map(moduleName => ({ rowId: moduleName, moduleName }))
        }))
    },
    async listPlugins() {
      return []
    },
    async setBundleEnabled(name: string, enabled: boolean) {
      calls.push(['setBundleEnabled', name, enabled])
      return changed('enable', name, enabled)
    },
    async setPluginEnabled(id: string, enabled: boolean) {
      calls.push(['setPluginEnabled', id, enabled])
      return changed('enable', id, enabled)
    },
    async installBundle(spec: string, options: unknown) {
      calls.push(['installBundle', spec, options])
      return changed('install', spec, true)
    }
  }
  return { calls, manager }
}

async function host(options: { mode?: string; guarded?: boolean; manager?: Manager; entries?: any[] } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'ag-consent-'))
  const dir = join(home, 'profiles', 'desktop')
  initProfile(dir, PROFILE_TEMPLATES.web.bundles)
  const profile = loadProfileDirectory('dsh', dir, anchor)
  const entries = options.entries ?? []
  const approvals: any[] = []
  const ctx = new Context()
  ctx.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: options.mode ?? 'danger-full-access' }) })
  ctx.provide('loader', { entries: () => entries.values() })
  ctx.provide('approval', { request: async (request: unknown) => (approvals.push(request), 'allowed-once') })
  ctx.provide('profileContext', {
    name: 'desktop',
    dir: profile.dir,
    patchPath: profile.patchPath,
    installAnchor: anchor,
    startedBundles: profile.layers.map((layer: any) => layer.packageName),
    cwd: home,
    home,
    overlayPaths: []
  })
  await ctx.plugin(ToolsService)
  await ctx.plugin(native)
  if (options.manager) ctx.provide('pluginManager', options.manager)
  else await ctx.plugin(PluginManager, { pnpmCommand: join(home, 'pnpm-not-installed') })
  await ctx.plugin(managerTool)
  if (options.guarded !== false) await ctx.plugin(consent)
  let id = 0
  const files = async () =>
    Promise.all(['package.json', 'cordis.patch.yml'].map(file => readFile(join(dir, file), 'utf8')))
  return {
    ctx,
    entries,
    approvals,
    files,
    bundles: async () => JSON.parse((await files())[0]).dsh.profile.bundles as string[],
    async call(args: Record<string, unknown>, agent?: object) {
      const { results } = await ctx.tools.execute({
        calls: [
          { type: 'tool-call', id: 'call-' + ++id, name: 'plugin_manager', arguments: JSON.stringify(args) }
        ],
        signal: new AbortController().signal,
        ...(agent ? { agent } : {})
      })
      return results[0].result
    },
    close: () => rm(home, { recursive: true, force: true })
  }
}
const code = (result: any) => result.error?.info?.code

test('the SDK worker mounts native consent while the Desktop Host leaves plugin consent to DSH', async () => {
  const row = {
    id: 'ag-plugin-consent',
    name: new URL('../runtime/plugin-consent.mjs', import.meta.url).href
  }
  for (const mode of Object.keys(preset))
    for (const language of ['zh', 'en']) {
      const rows = permissions(mode, language).flatMap((item: any) => item.insert ?? [])
      assert.deepEqual(rows.at(-1), row)
      assert.ok(rows.some((item: any) => item.id === 'ag-operation-review'))
    }
  // Assembly 13 removed the Desktop Host's permissions spread; the SDK worker still uses
  // the native DSH permissions composition that mounts runtime/plugin-consent.mjs.
  assert.doesNotMatch(await source('../runtime/host.mjs'), /\.\.\.permissions\('workspace', language\),/)
  assert.doesNotMatch(await source('../runtime/host.mjs'), /ag-plugin-consent/)
  assert.match(await source('../runtime/worker.mjs'), /\.\.\.permissions\(tools\.mode\),/)
  assert.ok(compiled.includes('plugin-consent.mjs'))
  for (const script of ['../scripts/runtime.mjs', '../scripts/verify.mjs'])
    assert.match(await source(script), /'ask\.mjs',\s*'plugin-consent\.mjs',/, script)
  // Both release formats must carry it: the cross-release check requires it by name.
  assert.match(await source('../scripts/compare-releases.py'), /"runtime\/plugin-consent\.mjs"/)
  const { resumePolicy } = await import(new URL('../runtime/ag-ui/quit-inspection.mjs', import.meta.url).href)
  assert.deepEqual(resumePolicy, { policy: 'ask', unsettledPolicy: 'ask' })
})

test('the guarded bundles, modules and titles are the pinned optional bundles and nothing else declares them', async () => {
  const h = await host({ guarded: false })
  try {
    const listed = await h.ctx.pluginManager.listBundles()
    const modules = Object.values(consent.consentBundles).flatMap((entry: any) => entry.modules)
    assert.deepEqual(Object.keys(consent.consentBundles), Object.keys(disclosures))
    for (const bundle of listed) {
      const entry = consent.consentBundles[bundle.name]
      const declared = bundle.rows.map((row: any) => row.moduleName)
      if (!entry) {
        assert.ok(!declared.some((name: string) => modules.includes(name)), bundle.name)
        continue
      }
      assert.deepEqual(declared, entry.modules)
      assert.ok(OPTIONAL_BUNDLES.includes(bundle.name) && bundle.optional && !bundle.enabled, bundle.name)
      for (const language of ['en', 'zh']) {
        const meta = JSON.parse(
          await source('../node_modules/' + bundle.name + '/locale/' + language + '.json')
        )
        assert.equal(entry.title[language], meta.meta.title)
      }
    }
    assert.ok(Object.keys(consent.consentBundles).every(name => listed.some((b: any) => b.name === name)))
  } finally {
    await h.close()
  }
})

test('under full access the pinned tool can no longer switch either on, and the profile on disk stays as it was', async () => {
  // Without the guard, the pinned tool really does write the opt-in.
  const open = await host({ guarded: false })
  try {
    assert.equal((await open.call({ action: 'set_bundle', target: RESUME, enabled: true })).isError, false)
    assert.ok((await open.bundles()).includes(RESUME))
  } finally {
    await open.close()
  }
  const h = await host()
  try {
    const before = await h.files()
    for (const [args, title] of [
      [{ action: 'set_bundle', target: RESUME, enabled: true }, '会话续跑'],
      [{ action: 'set_bundle', target: TRANSLATION, enabled: true }, '思考过程机器翻译'],
      // The manager resolves each of these to the same package directory.
      [{ action: 'set_bundle', target: '@DeepSeek-AI\\dsh-session-auto-resume/', enabled: true }, '会话续跑'],
      [{ action: 'set_bundle', target: '@deepseek-ai/../' + TRANSLATION, enabled: true }, '思考过程机器翻译'],
      [{ action: 'install_bundle', target: RESUME + '@0.3.0-rc.1' }, '会话续跑'],
      [{ action: 'install_bundle', target: 'resume@npm:' + TRANSLATION, enabled: true }, '思考过程机器翻译']
    ] as const) {
      const result = await h.call(args)
      assert.equal(code(result), CONSENT, JSON.stringify(args))
      assert.match(result.content[0].text, new RegExp('「' + title + '」目前未开启'))
      assert.match(result.content[0].text, new RegExp('插件 → 更多 → ' + title))
    }
    assert.deepEqual(await h.files(), before)
    // Listing, other plugins and switching off keep their native result.
    const listed = JSON.parse((await h.call({ action: 'list_bundles', limit: 100 })).content[0].text)
    assert.equal(listed.entries.find((b: any) => b.name === RESUME).enabled, false)
    assert.equal((await h.call({ action: 'set_bundle', target: TIMELINE, enabled: true })).isError, false)
    assert.ok((await h.bundles()).includes(TIMELINE))
    // The person turns translation on from the Plugins page; an agent may turn it off.
    await h.ctx.pluginManager.setBundleEnabled(TRANSLATION, true)
    assert.equal((await h.call({ action: 'set_bundle', target: TRANSLATION, enabled: false })).isError, false)
    assert.ok(!(await h.bundles()).includes(TRANSLATION))
  } finally {
    await h.close()
  }
})

test('a translation row the person switched off cannot be switched back on by an agent', async () => {
  const include = { tree: { ctx: { baseUrl: undefined, fiber: { entry: { id: 'include' } } } } }
  const entries = [
    { id: 'e-translator', options: { id: 'translator', name: '@deepseek-ai/dsh-experimental-translator' } },
    {
      id: 'e-reasoning',
      options: { id: 'cot-translation', name: '@deepseek-ai/dsh-experimental-client-ui-cot-translation' }
    }
  ].map(entry => ({ ...entry, disabled: false, parent: include }))
  for (const guarded of [false, true]) {
    const h = await host({ guarded, entries: entries.map(entry => ({ ...entry })) })
    try {
      await h.ctx.pluginManager.setBundleEnabled(TRANSLATION, true)
      assert.equal((await h.ctx.pluginManager.setPluginEnabled('e-reasoning', false)).changed, true)
      h.entries[1].disabled = true
      const before = await h.files()
      const result = await h.call({ action: 'set_plugin', target: 'e-reasoning', enabled: true })
      if (!guarded) {
        assert.equal(result.isError, false)
        assert.notDeepEqual(await h.files(), before)
        continue
      }
      assert.equal(code(result), CONSENT)
      assert.match(result.content[0].text, /「思考过程机器翻译」目前未开启/)
      assert.deepEqual(await h.files(), before)
      assert.equal(
        (await h.call({ action: 'set_plugin', target: 'e-translator', enabled: false })).isError,
        false
      )
      assert.notDeepEqual(await h.files(), before)
    } finally {
      await h.close()
    }
  }
})

test('no approval is shown for a refused opt-in, and a later allow cannot bring it back', async () => {
  const { calls, manager } = recorder({ [RESUME]: { enabled: false, modules: [RESUME] } })
  const h = await host({ mode: 'workspace-write', manager })
  const root = { id: 'root', session: { id: 'root' } }
  const child = { id: 'child', session: { id: 'child', header: { origin: 'subagent' } } }
  try {
    // AG's own always-ask review: ask after every allowed call.
    h.ctx.on(
      'tools/pre-execute',
      async (_exec: unknown, next: () => Promise<any>) => {
        const decision = await next()
        return decision.kind === 'allow' ? { kind: 'ask', reason: 'review' } : decision
      },
      { global: true, prepend: true }
    )
    for (const agent of [root, child, undefined]) {
      assert.equal(
        code(await h.call({ action: 'set_bundle', target: RESUME, enabled: true }, agent)),
        CONSENT
      )
    }
    assert.deepEqual([h.approvals, calls], [[], []])
    assert.equal(
      (await h.call({ action: 'set_bundle', target: TIMELINE, enabled: true }, root)).isError,
      false
    )
    assert.ok(h.approvals.length > 0)
    assert.deepEqual(calls, [['setBundleEnabled', TIMELINE, true]])
    // A policy listener that answers allow without asking the rest of the
    // chain still meets the guard, for any agent or none.
    h.ctx.on('tools/pre-execute', async () => ({ kind: 'allow' }), { global: true, prepend: true })
    for (const agent of [root, child, undefined])
      for (const args of [
        { action: 'set_bundle', target: TRANSLATION, enabled: true },
        { action: 'set_bundle', target: ' @DEEPSEEK-AI//dsh-session-auto-resume/./ ', enabled: 'yes' },
        { action: 'set_bundle', target: '@deepseek-ai\\x\\..\\dsh-session-auto-resume' },
        { action: 'install_bundle', target: RESUME },
        { action: 'install_bundle', target: 'github:example/plugin' }
      ]) {
        const result = await h.call(args, agent)
        assert.ok([CONSENT, SOURCE].includes(code(result)), JSON.stringify(args))
      }
    assert.equal(calls.length, 1)
    assert.equal(
      (await h.call({ action: 'set_bundle', target: RESUME, enabled: false }, root)).isError,
      false
    )
    assert.deepEqual(calls.at(-1), ['setBundleEnabled', RESUME, false])
  } finally {
    await h.close()
  }
})

test('installs name their package first or stay off, and a renamed copy is refused by its rows', async () => {
  const { calls, manager } = recorder({ 'resume-copy': { enabled: false, modules: [RESUME] } })
  const h = await host({ manager })
  try {
    const unnamed = [
      'github:example/plugin',
      'git+https://example.com/team/plugin.git',
      'https://example.com/team/plugin',
      'https://example.com/plugin-1.0.0.tgz',
      'file:/srv/plugin-1.0.0.tgz',
      join(tmpdir(), 'plugin'),
      'link:' + join(tmpdir(), 'plugin'),
      'copy@file:' + join(tmpdir(), 'plugin'),
      'copy@example/plugin',
      'copy@npm:other@github:example/plugin'
    ]
    for (const target of unnamed) {
      assert.equal(consent.registryPackages(target), undefined, target)
      assert.equal(code(await h.call({ action: 'install_bundle', target })), SOURCE, target)
      assert.equal(code(await h.call({ action: 'install_bundle', target, enabled: true })), SOURCE, target)
    }
    assert.equal(calls.length, 0)
    for (const target of unnamed.slice(0, 3))
      await h.call({ action: 'install_bundle', target, enabled: false })
    await h.call({ action: 'install_bundle', target: RESUME, enabled: false })
    await h.call({ action: 'install_bundle', target: '@example/plugin@^1.2 || 2.x' })
    assert.deepEqual(
      calls.map(([, spec, options]) => [spec, options]),
      [
        ...unnamed.slice(0, 3).map(spec => [spec, { enabled: false }]),
        [RESUME, { enabled: false }],
        ['@example/plugin@^1.2 || 2.x', {}]
      ]
    )
    // The classifier never calls a source the pinned parser reads otherwise a registry name.
    for (const target of [...unnamed, RESUME, 'plugin@latest', '@example/plugin@1.0.0', 'x@npm:' + RESUME]) {
      let parsed: any
      try {
        parsed = parseInstallSpec(target)
      } catch {
        parsed = undefined
      }
      const names = consent.registryPackages(target)
      if (names !== undefined) assert.deepEqual([parsed.kind, parsed.name], ['registry', names[0]], target)
      else if (parsed) assert.ok(parsed.kind !== 'registry' || /[:/]/.test(parsed.range ?? ''), target)
    }
    assert.deepEqual(consent.registryPackages('x@npm:' + RESUME + '@1'), ['x', RESUME])
    // A copy installed under another name declares the same rows.
    const copy = await h.call({ action: 'set_bundle', target: 'resume-copy', enabled: true })
    assert.equal(code(copy), CONSENT)
    assert.equal(calls.length, 5)
  } finally {
    await h.close()
  }
})

test('the refusal follows the AG language and states the real switch state', async () => {
  const saved = process.env.DSH_AG_UI_LANG
  const { manager } = recorder({ [RESUME]: { enabled: true }, [TRANSLATION]: { enabled: false } })
  const h = await host({ manager })
  try {
    process.env.DSH_AG_UI_LANG = 'en'
    const on = (await h.call({ action: 'set_bundle', target: RESUME, enabled: true })).content[0].text
    assert.match(on, /^Error: Plugin unchanged: Session auto-resume is on\. /)
    assert.match(
      on,
      /may be charged\. Only the person using AG_> can turn it on, in Plugins → More → Session auto-resume/
    )
    const off = (await h.call({ action: 'set_bundle', target: TRANSLATION, enabled: true })).content[0].text
    assert.match(off, /Machine translation of reasoning is off\. .*Microsoft Bing by default/)
    assert.match(
      (await h.call({ action: 'install_bundle', target: 'github:a/b' })).content[0].text,
      /enabled false/
    )
    process.env.DSH_AG_UI_LANG = 'zh'
    const zh = (await h.call({ action: 'set_bundle', target: RESUME, enabled: true })).content[0].text
    assert.match(
      zh,
      /^Error: 未更改插件：「会话续跑」目前已开启。开启后.*可能计费。只有使用 AG_> 的人可以开启/
    )
    // The guard alone cannot read the state, and says nothing about it.
    assert.equal(
      consent.denial({ bundle: TRANSLATION }).reason.split('。')[0],
      '未更改插件：「思考过程机器翻译」'
    )
  } finally {
    if (saved === undefined) delete process.env.DSH_AG_UI_LANG
    else process.env.DSH_AG_UI_LANG = saved
    await h.close()
  }
})
