// Paused-plugins settings probe (parity audit F4 follow-up). Boots the pinned
// DSH profile the way the Desktop Host composes it, one child process per
// launch, on temporary account homes. Offline: dead proxies, no model route and
// a loopback web server only. With plugins paused, Settings, the config editor
// and the Plugins inventory must keep added and profile-patch plugins out of
// the running tree, keep the user's off switches and change no profile file.
// A normal launch must still apply a settings write live and count the added
// plugin that failed to import.
// Usage: node tests/lab/paused-settings.mjs [runtime directory]
import { waitChild } from './owned-process.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const defaults = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
const bundle = '@example/ag-probe-bundle'
const broken = '@example/ag-probe-broken'
const watched = [
  'ag-probe-row',
  'ag-probe-patch-row',
  'upstream-skills',
  'hmr',
  'config-editor',
  'settings',
  'ag-paused-config',
  'ui-theme'
]
const states = ['pending', 'loading', 'active', 'failed', 'disposed', 'unloading']
const deadProxy = 'http://127.0.0.1:9'

if (process.argv[2] === '--child') await child(...process.argv.slice(3))
else await main(resolve(process.argv[2] ?? join(import.meta.dirname, '../../runtime')))

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

// One launch: compose, boot, use Settings and the editor, report states only.
async function child(runtime, home, mode) {
  const require = createRequire(join(runtime, 'host.mjs'))
  const load = name => import(pathToFileURL(require.resolve(name)).href)
  const dsh = await load('@deepseek-ai/dsh-app-boot')
  const { runProfile } = await load('@deepseek-ai/dsh/profile-boot')
  const { PROFILE_TEMPLATES } = await load('@deepseek-ai/dsh-official-bundles')
  const recovery = await import(pathToFileURL(join(runtime, 'startup-recovery.mjs')).href)
  const bundles = PROFILE_TEMPLATES.web.bundles
  const installAnchor = require.resolve('@deepseek-ai/dsh/package.json')
  const dir = join(home, 'profiles', 'desktop')
  const safe = mode === 'safe'
  const facilities = {
    initProfile: dsh.initProfile,
    loadProfileDirectory: dsh.loadProfileDirectory,
    sanitizeProfile: dsh.sanitizeProfile,
    loadOptionalPatches: dsh.loadOptionalPatches,
    composeEntries: dsh.composeEntries
  }
  const profile = recovery.prepareProfile(facilities, {
    dir,
    installAnchor,
    bundles,
    recovery: safe ? 'safe' : undefined
  })
  const port = await freePort()
  const rows = [
    { id: 'web-runtime', config: { openBrowser: false, printUrl: false } },
    { id: 'webserver', config: { host: '127.0.0.1', port } },
    ...(safe ? recovery.safeRows : [])
  ]
  const overlay = join(home, 'ag-runtime', randomUUID() + '.yml')
  await mkdir(dirname(overlay), { recursive: true })
  await writeFile(overlay, JSON.stringify(rows), { flag: 'wx', mode: 0o600 })
  const { ctx, shutdown } = await runProfile({
    environment: dsh.loadLayeredEnv('dsh', dir),
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: [overlay],
    args: ['--no-open', '--host', '127.0.0.1', '--port', String(port)]
  })
  const rowStates = () => {
    const found = Object.fromEntries(watched.map(id => [id, 'absent']))
    for (const entry of ctx.loader.entries()) {
      const id = entry.options.id
      if (entry.parent.tree.ctx.fiber.entry?.id !== 'include' || !watched.includes(id)) continue
      let state
      try {
        state = entry.disabled ? 'disabled' : entry.fiber ? states[entry.fiber.state] : 'failed'
      } catch {
        state = 'failed'
      }
      if (found[id] === 'absent' || state === 'active') found[id] = state
    }
    return found
  }
  const files = async () => {
    const names = (await readdir(dir)).filter(name => /^(?:package\.json|cordis\.patch\.yml.*)$/.test(name))
    const result = {}
    for (const name of names.sort())
      result[name] = createHash('sha256')
        .update(await readFile(join(dir, name)))
        .digest('hex')
    return result
  }
  const marker = async () =>
    (await readFile(process.env.AG_PROBE_MARKER, 'utf8').catch(() => '')).split('\n').filter(Boolean)
  const snapshot = async () => ({ rows: rowStates(), files: await files(), marker: await marker() })
  const theme = () => ctx.configEditor.entries().find(entry => entry.options.id === 'ui-theme')
  const attempt = async (name, run) => {
    try {
      await run()
      return { name, ok: true }
    } catch (error) {
      let code
      try {
        code = typeof error?.code === 'string' ? error.code : undefined
      } catch {
        code = undefined
      }
      const text = String(error?.message ?? '')
      return { name, ok: false, code, length: text.length, leaks: text.includes(home) || text.includes('\\') }
    }
  }
  const report = { mode, editor: ctx.configEditor?.constructor.name, before: await snapshot() }
  const known = recovery.composedIds?.(dsh.composeEntries, [
    ...profile.layers.filter(layer => bundles.includes(layer.packageName)).map(layer => layer.patches),
    rows
  ])
  report.failedPlugins = known ? recovery.failedPlugins(ctx, known) : null
  report.writable = ctx.settings?.writable
  report.forms = (() => {
    try {
      return ctx.settings.describe().length
    } catch {
      return -1
    }
  })()
  report.writes = [
    await attempt('settings.update', () => ctx.settings.update('ui-theme', { preference: 'dark' }))
  ]
  if (safe)
    report.writes.push(
      await attempt('configEditor.edit', () =>
        ctx.configEditor.edit(theme(), c => ({ ...c, preference: 'light' }))
      ),
      await attempt('configEditor.editRow', () => ctx.configEditor.editRow(theme(), c => c)),
      await attempt('configEditor.insert', () =>
        ctx.configEditor.insert({ id: 'ag-probe-insert', name: bundle, config: {} })
      ),
      await attempt('configEditor.remove', () => ctx.configEditor.remove(theme())),
      await attempt('pluginManager.listPlugins', () => ctx.pluginManager.listPlugins()),
      await attempt('pluginManager.listBundles', () => ctx.pluginManager.listBundles())
    )
  report.after = await snapshot()
  report.theme = (() => {
    try {
      return ctx.settings.describe().find(form => form.ns === 'ui-theme')?.value?.preference ?? null
    } catch {
      return null
    }
  })()
  report.savedTheme = /preference:\s*dark/.test(await readFile(join(dir, 'cordis.patch.yml'), 'utf8'))
  const names = await readdir(home)
  report.legacy = ['settings.yaml', 'settings.yaml.imported'].filter(name => names.includes(name))
  await shutdown.shutdown(0)
  await new Promise((resolve, reject) =>
    process.stdout.write('\nAGPROBE ' + JSON.stringify(report) + '\n', error =>
      error ? reject(error) : resolve()
    )
  )
  process.exit(0)
}

// A temporary account home whose profile adds one bundle, one patch-layer row
// that fails to import, and turns off one default row. `legacy` also leaves a
// settings.yaml from an older DSH, which DSH imports once.
async function account(work, name, legacy = false) {
  const home = join(work, name)
  const profile = join(home, 'profiles', 'desktop')
  const modules = join(profile, 'node_modules')
  const write = async (path, text) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, text)
  }
  const marker = join(work, name + '.marker')
  const record = label =>
    `import { appendFileSync } from 'node:fs'\nappendFileSync(process.env.AG_PROBE_MARKER, ${JSON.stringify(label)} + '\\n')\n`
  const exports = { '.': './index.mjs', './package.json': './package.json' }
  await write(
    join(modules, ...bundle.split('/'), 'package.json'),
    JSON.stringify({
      name: bundle,
      version: '1.0.0',
      type: 'module',
      exports,
      dsh: { bundle: { patch: './cordis.patch.yml' } }
    })
  )
  await write(
    join(modules, ...bundle.split('/'), 'cordis.patch.yml'),
    `- insert:\n    - id: ag-probe-row\n      name: '${bundle}'\n`
  )
  await write(
    join(modules, ...bundle.split('/'), 'index.mjs'),
    record('bundle') + "export const name = 'ag-probe'\nexport function apply() {}\n"
  )
  await write(
    join(modules, ...broken.split('/'), 'package.json'),
    JSON.stringify({ name: broken, version: '1.0.0', type: 'module', exports })
  )
  await write(
    join(modules, ...broken.split('/'), 'index.mjs'),
    record('broken') + "throw Error('probe plugin failed to import')\n"
  )
  const manifest = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: { [bundle]: '1.0.0', [broken]: '1.0.0' },
    dsh: { profile: { bundles: [...defaults, bundle] } }
  }
  await write(join(profile, 'package.json'), JSON.stringify(manifest, undefined, 2) + '\n')
  await write(
    join(profile, 'cordis.patch.yml'),
    `- insert:\n    - id: ag-probe-patch-row\n      name: '${broken}'\n- id: upstream-skills\n  disabled: true\n`
  )
  await write(join(profile, 'pnpm-workspace.yaml'), 'packages:\n  - .\n\nnodeLinker: hoisted\n')
  if (legacy) await write(join(home, 'settings.yaml'), 'ui-theme:\n  preference: dark\n')
  return { home, marker }
}

function launch(runtime, work, { home, marker }, mode) {
  const env = {
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(home, 'agents'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_TELEMETRY_DISABLED: '1',
    DSH_CLIENT_VERSION: '0.3.0-rc.1',
    AG_PROBE_MARKER: marker,
    HOME: work,
    USERPROFILE: work,
    TEMP: work,
    TMP: work,
    LOCALAPPDATA: work,
    APPDATA: work,
    HTTP_PROXY: deadProxy,
    HTTPS_PROXY: deadProxy,
    http_proxy: deadProxy,
    https_proxy: deadProxy,
    NO_PROXY: '127.0.0.1,localhost',
    no_proxy: '127.0.0.1,localhost'
  }
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PATHEXT', 'ProgramFiles', 'PATH'])
    if (process.env[key]) env[key] = process.env[key]
  return new Promise((done, fail) => {
    const proc = spawn(
      process.execPath,
      ['--expose-internals', import.meta.filename, '--child', runtime, home, mode],
      { cwd: home, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    const closed = waitChild(proc, 180000)
    let out = '',
      err = ''
    proc.stdout.on('data', value => (out = (out + value).slice(-200000)))
    proc.stderr.on('data', value => (err = (err + value).slice(-16000)))
    closed
      .then(({ code }) => {
        const lines = out.split('\n').filter(text => text.startsWith('AGPROBE '))
        const line = lines.length === 1 && lines[0]
        if (line) done(JSON.parse(line.slice(8)))
        else {
          const error = Error(`${mode} launch ended with ${code} and no report`)
          error.stderr = err
          fail(error)
        }
      })
      .catch(fail)
  })
}

async function main(runtime) {
  const temp = await realpath(tmpdir())
  const work = await mkdtemp(join(temp, 'agh-paused-'))
  const reports = {}
  let confirmed = false
  try {
    await mkdir(join(work, 'agents'), { recursive: true })
    const paused = await account(work, 'paused', true)
    reports.safe = await launch(runtime, work, paused, 'safe')
    const normal = await account(work, 'normal')
    reports.normal = await launch(runtime, work, normal, 'normal')
    console.log(JSON.stringify(reports))

    const { safe } = reports
    const idle = { 'ag-probe-row': 'absent', 'ag-probe-patch-row': 'absent' }
    assert.deepEqual(safe.before.marker, [], 'safe: a paused plugin was imported at start')
    for (const phase of ['before', 'after'])
      for (const [id, state] of Object.entries(idle))
        assert.equal(safe[phase].rows[id], state, `safe ${phase}: ${id} is ${safe[phase].rows[id]}`)
    assert.deepEqual(safe.after.marker, [], 'safe: a settings write imported a paused plugin')
    assert.deepEqual(safe.after.files, safe.before.files, 'safe: a settings write changed the profile')
    assert.equal(
      safe.before.rows['upstream-skills'],
      'disabled',
      'safe: a recovery turned on a row the user turned off'
    )
    assert.deepEqual(
      [safe.before.rows.hmr, safe.before.rows['config-editor'], safe.before.rows.settings],
      ['disabled', 'disabled', 'disabled']
    )
    assert.equal(safe.before.rows['ag-paused-config'], 'active')
    assert.equal(safe.before.rows['ui-theme'], 'active')
    assert.equal(safe.editor, 'PausedConfigEditor')
    assert.equal(safe.writable, false)
    assert.ok(safe.forms > 0, 'safe: Settings forms are not readable')
    for (const write of safe.writes) {
      if (write.name.startsWith('pluginManager.')) assert.equal(write.ok, true, write.name)
      else
        assert.deepEqual([write.ok, write.code, write.leaks], [false, 'AG_PLUGINS_PAUSED', false], write.name)
    }
    assert.equal(safe.failedPlugins, 0)
    assert.equal(safe.savedTheme, false)
    assert.deepEqual(
      safe.legacy,
      ['settings.yaml'],
      'safe: the one-time legacy import ran with writes refused'
    )

    const { normal: base } = reports
    assert.equal(base.editor, 'ConfigEditor')
    assert.deepEqual(
      [base.before.rows['ag-probe-row'], base.before.rows['ag-probe-patch-row'], base.before.rows.hmr],
      ['active', 'failed', 'active']
    )
    assert.equal(base.before.rows['upstream-skills'], 'disabled')
    assert.equal(base.before.rows['ag-paused-config'], 'absent')
    assert.equal(base.failedPlugins, 1, 'normal: the added plugin that failed to import is not counted')
    assert.equal(base.writable, true)
    assert.deepEqual(base.writes, [{ name: 'settings.update', ok: true }])
    assert.equal(base.theme, 'dark', 'normal: the settings write did not apply live')
    assert.equal(base.savedTheme, true, 'normal: the settings write was not saved')
    assert.equal(base.after.rows['ag-probe-row'], 'active', 'normal: a reload stopped an added plugin')
    confirmed = true
    console.log(JSON.stringify({ passed: true }))
  } catch (error) {
    const redact = text => String(text).replaceAll(work, '[temp]').replaceAll(temp, '[tmp]')
    console.log(JSON.stringify({ passed: false }))
    console.error(redact(error?.message ?? error).slice(0, 600))
    if (error?.stderr) console.error(redact(error.stderr).slice(-3000))
    process.exitCode = 1
  } finally {
    const path = await realpath(work)
    if (dirname(path) !== temp || !/^agh-paused-[A-Za-z0-9]+$/.test(basename(path)))
      throw Error('Invalid probe path')
    if (confirmed) await rm(path, { recursive: true, force: true, maxRetries: 5 })
  }
}
