import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { scratch, site } from './fixture.ts'

const load = (name: string) => import(name)
const runtime = await load('../runtime/startup-recovery.mjs')
const require = createRequire(import.meta.url)
let anchor: string | undefined
try {
  anchor = require.resolve('@deepseek-ai/dsh/package.json')
} catch {
  // The desktop tests can also run without the staged runtime.
}

test(
  'paused DSH excludes manual rows at boot and reload, then resumes the unchanged files',
  {
    skip: !anchor && 'pinned DSH is unavailable'
  },
  async t => {
    const root = await scratch(t)
    const user = join(root, 'home')
    const home = join(root, 'data', 'harness', 'b'.repeat(64))
    const workspace = join(root, 'workspace')
    await mkdir(join(user, '.dsh'), { recursive: true })
    await mkdir(workspace)
    const dir = join(home, 'profiles', 'desktop')
    const savedEnv = { ...process.env }
    t.after(() => {
      for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
      Object.assign(process.env, savedEnv)
    })
    for (const key of Object.keys(process.env)) if (/^(DSH_|.*_PROXY$)/i.test(key)) delete process.env[key]
    Object.assign(process.env, {
      HOME: user,
      USERPROFILE: user,
      DSH_HOME: home,
      DSH_AGENTS_HOME: join(home, 'agents'),
      DSH_TELEMETRY_DISABLED: '1',
      DSH_WEB_SEARCH_PROVIDER: 'ag-no-search'
    })
    const dsh = await load('@deepseek-ai/dsh-app-boot')
    const { PROFILE_TEMPLATES } = await load('@deepseek-ai/dsh-official-bundles')
    const { runProfile } = await load('@deepseek-ai/dsh/profile-boot')
    const { managedWeb } = await load('../runtime/ag-ui/managed.mjs')
    const { guardInstructions, instructionManager, settleInstructions } = await load(
      '../runtime/ag-ui/instructions.mjs'
    )
    const { loadBaselineInstructions } = await load('@deepseek-ai/dsh-agent-instructions')
    const bundles = PROFILE_TEMPLATES.web.bundles
    dsh.initProfile(dir, bundles)
    const patch = join(dir, 'cordis.patch.yml')
    const homePatch = join(home, 'cordis.patch.yml')
    const approved = join(home, 'AGENTS.md')
    const source = join(user, '.dsh', 'AGENTS.md')
    await writeFile(source, 'Synthetic approved text\r\n')
    const notes = instructionManager({ home: user, watch: false })
    t.after(() => notes.dispose())
    const row = (await notes.list()).rows.find((item: any) => item.name === '~/.dsh/AGENTS.md')
    const { next } = await notes.plan({}, { op: 'enableInstruction', id: row.id })
    await notes.commit(next.instructions)
    assert.equal(await settleInstructions({ initial: next.instructions }), undefined)
    const marker = join(home, 'starts')
    const external = async (id: string) => {
      const file = join(home, id + '.mjs')
      await writeFile(
        file,
        `
      import { appendFileSync } from 'node:fs'
      const mark = kind => appendFileSync(${JSON.stringify(marker)}, kind + ' ${id}\\n')
      mark('import')
      export function apply() { mark('apply') }
    `
      )
      return { id, name: pathToFileURL(file).href }
    }
    const profilePlugin = await external('manual-profile')
    const homePlugin = await external('manual-home')
    const groupPlugin = await external('manual-nested')
    const bundlePlugin = await external('manual-bundle')
    const bundle = '@example/paused'
    const packageDir = join(dir, 'node_modules', bundle)
    await mkdir(packageDir, { recursive: true })
    await writeFile(
      join(packageDir, 'package.json'),
      JSON.stringify({
        name: bundle,
        version: '1.0.0',
        dsh: { bundle: { patch: './cordis.patch.yml' } }
      })
    )
    await writeFile(join(packageDir, 'cordis.patch.yml'), JSON.stringify([{ insert: [bundlePlugin] }]))
    const manifest = join(dir, 'package.json')
    const saved = JSON.parse(await readFile(manifest, 'utf8'))
    saved.dependencies[bundle] = '1.0.0'
    saved.dsh.profile.bundles.push(bundle)
    await writeFile(manifest, JSON.stringify(saved, null, 4) + '\r\n')
    const mounts: string[] = []
    // Observe the real manager right at the transport boundary. No stdio
    // command exists and no manager transport can create a child process.
    const { McpClientHost } = await load('@deepseek-ai/dsh-mcp-client')
    t.mock.method(McpClientHost.prototype, 'mount', ({ serverName }: { serverName: string }) => {
      mounts.push(serverName)
      return {
        ready: Promise.resolve({ current: () => ({ state: 'connected' }), onChange: () => () => {} }),
        dispose: async () => ({ closeConfirmed: true })
      }
    })
    let requests = 0
    const url = await site(t, (_req, res) => {
      requests++
      res.writeHead(404).end()
    })
    const remote = { transport: 'streamable-http', url, reconnect: { enabled: false } }
    const local = { transport: 'stdio', command: join(home, 'no-such-command') }
    const server = (id: string) => ({
      id,
      name: '@deepseek-ai/dsh-mcp-manager/server',
      config: { ...remote, serverName: id }
    })
    const yaml = (rows: unknown[]) =>
      '# Keep formatting and comments.\r\n' + JSON.stringify(rows, null, 2).replaceAll('\n', '\r\n') + '\r\n'
    await writeFile(
      patch,
      yaml([{ insert: [profilePlugin, server('declared')] }, { id: 'upstream-skills', disabled: true }])
    )
    await writeFile(
      homePatch,
      yaml([
        { id: 'mcp-manager', config: { servers: { manual: local, remote } } },
        { id: 'skill-office', disabled: true },
        { id: 'web', config: { searchProvider: 'ag-mcp:mcp__manual__search', fetchProvider: 'http' } },
        {
          insert: [
            homePlugin,
            server('registered'),
            { id: 'outer', name: 'cordis:group', group: true, config: [groupPlugin] },
            {
              id: 'direct',
              name: '@deepseek-ai/dsh-mcp-client',
              config: { ...remote, serverName: 'direct', failOnStartupError: false }
            }
          ]
        }
      ])
    )
    const originals = [
      source,
      approved,
      homePatch,
      manifest,
      patch,
      join(dir, 'pnpm-workspace.yaml'),
      join(packageDir, 'package.json'),
      join(packageDir, 'cordis.patch.yml'),
      ...[homePlugin, profilePlugin, groupPlugin, bundlePlugin].map(row => new URL(row.name))
    ]
    const files = () => Promise.all(originals.map(file => readFile(file)))
    const before = await files()
    const env = dsh.loadLayeredEnv('dsh', dir)
    const base = { dir, bundles, installAnchor: anchor, home }
    const runtimeDir = join(home, 'ag-runtime')
    await mkdir(runtimeDir)
    const pausedHome = await mkdtemp(join(runtimeDir, 'paused-'))
    const paused = runtime.prepareProfile(dsh, { ...base, recovery: 'safe', pausedHome })
    assert.deepEqual(paused.patches, [
      { id: 'upstream-skills', disabled: true },
      { id: 'skill-office', disabled: true },
      { id: 'web', config: { searchProvider: 'ag-mcp:mcp__manual__search', fetchProvider: 'http' } }
    ])
    // Only these pinned rows run. No desktop launcher, shell, credentials,
    // schedule, model, file watcher or browser. Supply the two inert services
    // required by the real Tools and MCP rows.
    const services = join(home, 'services.mjs')
    await writeFile(
      services,
      `export function apply(ctx) {
    ctx.provide('systemPrompt', { tools: () => () => {}, section: () => () => {}, getSectionOrder: () => 0 })
    ctx.provide('credentials', {})
  }`
    )
    const keep = [
      'tools',
      'tool-registry-native',
      'mcp-manager',
      'web',
      'web-fetch-http',
      'skill',
      'config-editor',
      'settings',
      'plugin-manager'
    ]
    const defaults = dsh.composeEntries(paused.layers.map((layer: any) => layer.patches))
    const limited = [
      ...defaults
        .filter((row: any) => !keep.includes(row.id))
        .map((row: any) => ({ id: row.id, disabled: true })),
      { insert: [{ id: 'test-services', name: pathToFileURL(services).href }] }
    ]
    const overlay = join(runtimeDir, 'overlay.yml')
    const options = (profile: any) => ({
      profile: 'desktop',
      resolvedProfile: { profile, installAnchor: anchor },
      home,
      pausedHome,
      environment: env,
      patchFiles: [overlay],
      args: []
    })
    const markers = async () =>
      (await readFile(marker, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean)
    const agUi = {
      id: 'ag-ui',
      name: new URL('../runtime/ag-ui/index.mjs', import.meta.url).href,
      config: { paused: true, provider: 'ag-1', model: 'test' }
    }
    await writeFile(
      overlay,
      JSON.stringify([...limited, { insert: [agUi] }, ...runtime.safeRows, ...runtime.savedProfileRows])
    )
    const held = await runtime.runDesktopProfile('safe', options(paused))
    const release = guardInstructions(held.ctx, notes, () => true)
    try {
      const { ctx } = held
      await ctx.plugin(managedWeb).await()
      const check = async (phase: string) => {
        await ctx.loader.await()
        await delay(25)
        assert.deepEqual(ctx.mcpManager.list(), [])
        assert.deepEqual(mounts, [])
        assert.equal(requests, 0)
        assert.deepEqual(await markers(), [])
        assert.equal(ctx.settings.writable, false)
        assert.equal(ctx.get('hmr'), undefined)
        assert.ok(ctx.get('skills'))
        const listing = await ctx.pluginManager.listBundles({ names: [bundle] })
        assert.deepEqual(
          listing.map((row: any) => [row.name, row.enabled]),
          [[bundle, true]]
        )
        assert.ok(
          !(await ctx.pluginManager.listPlugins()).some((row: any) => row.entryId === bundlePlugin.id)
        )
        assert.equal(ctx.dshHomePath('AGENTS.md'), approved)
        assert.equal(process.env.DSH_HOME, home)
        assert.equal(ctx.agentDefaultModel.currentSelection().model, 'test')
        // The pinned plugin manager also participates in pre-step. It reads
        // the session cwd and expands references in the decision's messages.
        const agent = { session: { header: { cwd: workspace } } }
        const payload = { agent, signal: new AbortController().signal }
        const decision = await ctx.waterfall('agent/pre-step', payload, async () => {
          const rendered = await loadBaselineInstructions({
            cwd: workspace,
            projectRoot: workspace,
            dshHome: process.env.DSH_HOME,
            agentsHome: process.env.DSH_AGENTS_HOME,
            maxBytes: 65536
          })
          assert.match(rendered.text, /Synthetic approved text/)
          return { kind: 'enter', messages: [] }
        })
        assert.equal(decision.kind, 'enter')
        assert.equal(ctx.web.config.searchProvider.get(), 'ag-mcp:mcp__manual__search')
        assert.deepEqual(
          ctx.web.listProviders().search.map((row: any) => row.id),
          ['ag-no-search']
        )
        await assert.rejects(ctx.web.search({ query: 'paused', llmProvider: 'ag-1' }), {
          code: 'WEB_PROVIDER_CONFIGURED_MISSING'
        })
        assert.equal(await ctx.web.fetchReady('ag-1'), true)
        const form = ctx.settings.describe().find((row: any) => row.ns === 'mcp-manager')
        assert.deepEqual(Object.keys(form.value.servers), [])
        assert.deepEqual(await files(), before)
        t.diagnostic(
          `${phase}: ${mounts.length} mounts, ${requests} loopback requests, ${(await markers()).length} plugin events, ${before.length} files unchanged`
        )
      }
      await check('paused')
      await assert.rejects(ctx.settings.update('mcp-manager', { servers: { attempted: local } }), {
        code: 'AG_PLUGINS_PAUSED'
      })
      await assert.rejects(ctx.configEditor.insert(homePlugin), { code: 'AG_PLUGINS_PAUSED' })
      // Force both DSH reload paths even though the editor and HMR cannot
      // request them in this launch. Reread from disk, without initialProfile.
      for (const reload of [dsh.reconcileProfilePatches, dsh.recomposeProfile]) {
        await reload(ctx, dsh.readProfilePatches('dsh', ctx.profileContext), 'dsh')
        ctx.emit('settings/document-updated', 'mcp-manager', 1)
        await check(reload.name)
      }
    } finally {
      release()
      await held.shutdown.shutdown(0)
    }
    assert.deepEqual(await files(), before)
    assert.ok(!(await readdir(dir)).includes('cordis.yml'))

    // Normal launch over the exact same saved files. All counters must work.
    await writeFile(overlay, JSON.stringify(limited))
    const normal = runtime.prepareProfile(dsh, base)
    const resumed = await runtime.runDesktopProfile(undefined, options(normal))
    try {
      for (let i = 0; i < 100 && (!requests || mounts.length < 4); i++) await delay(20)
      assert.deepEqual(mounts.sort(), ['declared', 'manual', 'registered', 'remote'])
      assert.ok(requests > 0)
      assert.deepEqual(
        (await markers()).sort(),
        [homePlugin, profilePlugin, groupPlugin, bundlePlugin]
          .flatMap(({ id }) => ['import ' + id, 'apply ' + id])
          .sort()
      )
      assert.equal(resumed.ctx.web.config.searchProvider.get(), 'ag-mcp:mcp__manual__search')
      assert.equal(resumed.ctx.settings.writable, true)
      t.diagnostic(
        `resumed: ${mounts.length} mounts, ${requests} loopback requests, ${(await markers()).length} plugin events`
      )
    } finally {
      await resumed.shutdown.shutdown(0)
    }
    assert.deepEqual(await files(), before)

    // Negative control: run the old paused path with the same filter and
    // editor, but DSH's ordinary launcher. Its extra home layer starts the
    // manual servers and re-applies both cached home plugins.
    mounts.length = 0
    requests = 0
    await writeFile(marker, '')
    await writeFile(overlay, JSON.stringify([...limited, ...runtime.safeRows]))
    const oldProfile = runtime.safeProfile(normal, bundles)
    oldProfile.patches = runtime.offSwitches(dsh, oldProfile)
    const previous = await runProfile(options(oldProfile))
    try {
      for (let i = 0; i < 100 && (!requests || mounts.length < 3); i++) await delay(20)
      assert.deepEqual(mounts.sort(), ['manual', 'registered', 'remote'])
      assert.ok(requests > 0)
      assert.deepEqual((await markers()).sort(), ['apply manual-home', 'apply manual-nested'])
      t.diagnostic(
        `old path: ${mounts.length} mounts, ${requests} loopback requests, ${(await markers()).length} plugin events`
      )
    } finally {
      await previous.shutdown.shutdown(0)
    }
    assert.deepEqual(await files(), before)
  }
)
