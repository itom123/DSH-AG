// Start the pinned upstream desktop web composition from the pristine
// dependency tree. No AG client transforms, permission overrides or plugin.
// Desktop authentication + a synthetic pi-ai provider are the only bridges.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
const require = createRequire(join(import.meta.dirname, '../../.tmp-runtime/package.json'))
const upstream = name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href)
const { initProfile, loadLayeredEnv, loadProfileDirectory } = await upstream('dsh-app-boot')
const { runProfile } = await upstream('dsh/profile-boot')
const { PROFILE_TEMPLATES } = await upstream('dsh-official-bundles')
const authentication = await upstream('dsh-host-authentication-desktop')
const installAnchor = require.resolve('@deepseek-ai/dsh/package.json')
const { version } = JSON.parse(await readFile(installAnchor, 'utf8'))
assert.equal(version, '0.3.0-rc.1')
let app, starting, stopping
const send = value =>
  new Promise((resolve, reject) => process.send(value, error => (error ? reject(error) : resolve())))
function stop(requested = false) {
  return (stopping ??= (async () => {
    let clean = false
    try {
      await starting
      clean = requested && !!app
    } catch {
      // Still attempt shutdown if initialisation failed after runProfile.
    }
    try {
      if (app) await (await app).shutdown.shutdown(0)
      if (clean && process.connected) await send({ type: 'stopped' })
      else clean = false
    } catch {
      clean = false
    }
    if (process.connected) process.disconnect()
    process.exit(clean ? 0 : 1)
  })())
}
process.on('disconnect', () => void stop())
process.on('message', m => {
  if (m.type === 'stop') void stop(true)
})
async function start(m) {
  const { directory, workspace, model, port, secret, server } = m
  assert.match(server, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.ok(port >= 49152 && port < 65536)
  assert.equal(directory, process.env.DSH_HOME)
  const projectDir = join(directory, 'profiles', 'desktop')
  initProfile(projectDir, PROFILE_TEMPLATES.web.bundles)
  const profile = loadProfileDirectory('dsh', projectDir, installAnchor)
  const patch = join(directory, 'isolated-fixture.json.yml')
  await writeFile(
    patch,
    JSON.stringify([
      { id: 'authentication-token', disabled: true },
      { id: 'desktop-product-telemetry', disabled: true },
      { id: 'product-analytics', disabled: true },
      { id: 'web-runtime', config: { openBrowser: false, printUrl: false } },
      { id: 'webserver', config: { host: '127.0.0.1', port } },
      { id: 'agent-default-model', config: { provider: 'parity', model } },
      {
        id: 'llm-pi-ai',
        config: {
          providers: {
            parity: {
              displayName: 'Lab',
              apiKeyEnv: 'AG_LAB_STUB',
              api: 'openai-completions',
              baseURL: server + '/v1',
              models: [{ id: model, name: model, input: ['text'], contextWindow: 32768, maxTokens: 8192 }]
            }
          }
        }
      }
    ]),
    { flag: 'wx', mode: 0o600 }
  )
  app = runProfile({
    environment: loadLayeredEnv('dsh', projectDir),
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: [patch],
    args: ['--no-open', '--host', '127.0.0.1', '--port', String(port)]
  })
  const { ctx } = await app
  await ctx.plugin(authentication, { readSecret: () => secret }).await()
  const origin = ctx.webServer.getOrigin()
  assert.equal(origin, 'http://127.0.0.1:' + port)
  await ctx.workspaceRegistry.create(workspace)
  await send({ type: 'ready', version, origin })
}
process.once('message', m => {
  if (m.type !== 'init' || stopping) return void stop()
  starting = start(m)
  void starting.catch(async error => {
    try {
      if (process.connected) await send({ type: 'boot-failure', reason: error.name })
    } catch {
      // Transport loss also requires a non-zero exit.
    }
    await stop()
  })
})
