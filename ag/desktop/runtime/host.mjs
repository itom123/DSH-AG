import { requireNativeRuntimeAdmission } from './native-safeguards/admission.mjs'
// Uses the official Desktop composition and authentication seam, following
// deepseek-ai/deepseek-harness apps/desktop-host (MIT). The AG bearer never
// enters this process. The only model credential is a loopback capability.
import { createRequire } from 'node:module'
import { writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, dirname, delimiter } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  composeEntries,
  initProfile,
  loadLayeredEnv,
  loadOptionalPatches,
  loadProfileDirectory,
  sanitizeProfile
} from '@deepseek-ai/dsh-app-boot'
import { PROFILE_TEMPLATES } from '@deepseek-ai/dsh-official-bundles'
import * as desktopAuth from '@deepseek-ai/dsh-host-authentication-desktop'

import { availableWebPort, localDragResource, sharedTexture } from './desktop-host.mjs'
import { permissions, withSummaryDefaults } from './presets.mjs'
import { desktopSummaryProfile } from './ag-ui/summary-profile.mjs'
import { managedEnv, managedRows, managedWeb } from './ag-ui/managed.mjs'
import { orchestra } from './ag-ui/orchestra.mjs'
import { mcpRows, startMcp } from './ag-ui/mcp-credentials.mjs'
import { settleInstructions } from './ag-ui/instructions.mjs'
import {
  answerQuitInspection,
  quitInspection,
  resumeRowsFor,
  resumeSettings
} from './ag-ui/quit-inspection.mjs'
import { frameReceiver } from './paths.mjs'
import {
  composedIds,
  failedPlugins,
  failureReport,
  lockProfileFile,
  prepareProfile,
  recoveryOf,
  runDesktopProfile,
  safeRows,
  savedProfileRows
} from './startup-recovery.mjs'
const require = createRequire(import.meta.url)
let application, overlay, pausedHome, stopping
// The stage reached decides the bounded failure category sent to the shell.
let stage = 'setup',
  safe = false
const send = message =>
  new Promise(resolve => {
    if (!process.connected) return resolve(false)
    process.send(message, error => resolve(!error))
  })
function shutdown(code = 0) {
  return (stopping ??= (async () => {
    const host = await application?.catch(() => {
      code = 1
    })
    try {
      await host?.shutdown.shutdown(code)
      if (overlay) await rm(overlay, { force: true })
      if (pausedHome) await rm(pausedHome, { recursive: true, force: true })
      if (!code && process.connected && !(await send({ type: 'stopped' }))) code = 1
    } catch {
      // A failed shutdown must never advertise an orderly stop or remove a
      // paused profile that could still be in use.
      code = 1
    }
    if (process.connected) process.disconnect()
    process.exit(code)
  })())
}
process.on('disconnect', () => void shutdown())
// Set once the composition is ready. Until then the shell is told to ask.
let inspectQuit
process.on('message', message => {
  if (message?.type === 'stop') void shutdown()
  else if (message?.type === 'quit-inspection')
    void answerQuitInspection(message, stopping ? undefined : inspectQuit, send)
})

function patch(primary, model, port, language, resume, paused) {
  return [
    { id: 'authentication-token', disabled: true },
    { id: 'desktop-product-telemetry', disabled: true },
    { id: 'product-analytics', disabled: true },
    // A stock DeepSeek upload preference is not consent for AG. Remove
    // the contributors themselves, including independent subagent headers.
    // Local persistence, download, import and plugin discovery stay native.
    { id: 'session-log-deepseek', disabled: true },
    { id: 'plugin-package-inventory-deepseek', disabled: true },
    { id: 'ui-settings-session-log', disabled: true },
    // A saved FEEDBACK_ONLY config wins over DSH_TELEMETRY_MODE. Keep the
    // local feedback listener, with no exporter, above both saved layers.
    { id: 'session-telemetry-otel', config: { mode: 'DISABLED' } },
    { id: 'ui-brand-official', disabled: true },
    // This service owns account/startSignIn and the DeepSeek browser flow.
    // Leave authorization, credentials and deepseek-auth for connectors and opt-in speech.
    { id: 'deepseek-account', disabled: true },
    { id: 'ui-settings-account', disabled: true },
    { id: 'ui-account-notifications', disabled: true },
    ...managedRows,
    {
      insert: [
        {
          id: 'ag-ui',
          name: new URL('./ag-ui/index.mjs', import.meta.url).href,
          // A paused launch offers no web_search through linked connectors.
          config: { provider: primary, model, ...(paused ? { paused } : {}) }
        }
      ]
    },
    { id: 'web-runtime', config: { openBrowser: false, printUrl: false } },
    { id: 'webserver', config: { host: '127.0.0.1', port } },
    { id: 'agent-default-model', disabled: true },
    // A loader config row wins over runtime plugin registrations for the
    // same provider. Keep AG catalogs in the registry alone so the initial
    // grant and subsequent refreshes use exactly the same owner.
    { id: 'llm-pi-ai', config: { providers: {} } },
    ...permissions('workspace', language),
    ...resumeRowsFor(resume)
  ]
}

async function launch(message) {
  requireNativeRuntimeAdmission('host-launch')
  const { proof, route, primary, model, providers, workspace } = message
  // Standalone launchers use the original init shape, with the same lock.
  const secret = message.profile === undefined ? message.secret : message.profile?.secret
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(secret) ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(route) ||
    !Array.isArray(providers) ||
    !providers.some(p => p.provider === primary && p.models.some(m => m.id === model))
  )
    throw Error('Unbound host')
  const recovery = recoveryOf(message.recovery)
  safe = recovery === 'safe'
  startMcp(safe ? undefined : message.mcpPeer)
  // The main lock can disappear at any point. Compete again in this
  // process before touching DSH_HOME, including safe mode and reset.
  const home = process.env.DSH_HOME
  stage = 'profileLocked'
  try {
    if (message.profile !== undefined && typeof message.profile.id !== 'string') throw Error()
    lockProfileFile(home + '.host', message.profile?.id)
  } catch {
    throw Error('Profile unavailable')
  }
  stage = 'setup'
  const language = message.language === 'en' ? 'en' : 'zh'
  process.env.DSH_AG_UI_LANG = language
  // Automatic web search resolves to AG's "No web search" entry (managed.mjs).
  Object.assign(process.env, managedEnv)
  process.env.DSH_AG_ROUTE_TOKEN = proof
  // Only our staged SenseVoice bundle uses this path. DSH still checks each
  // file against its own manifest before accepting an offline model.
  process.env.DSH_AG_SPEECH_ROOT = join(import.meta.dirname, 'speech')
  const installAnchor = require.resolve('@deepseek-ai/dsh/package.json')
  const projectDir = join(home, 'profiles', 'desktop')
  stage = 'profile'
  const runtime = join(home, 'ag-runtime')
  await mkdir(runtime, { recursive: true, mode: 0o700 })
  if (safe) pausedHome = await mkdtemp(join(runtime, 'paused-'))
  const bundles = PROFILE_TEMPLATES.web.bundles
  const prepared = prepareProfile(
    { initProfile, loadProfileDirectory, sanitizeProfile, loadOptionalPatches, composeEntries },
    { dir: projectDir, installAnchor, bundles, recovery, home, pausedHome }
  )
  const profile = safe
    ? withSummaryDefaults(prepared, providers)
    : desktopSummaryProfile(prepared, providers, installAnchor)
  stage = 'compose'
  overlay = join(runtime, randomUUID() + '.yml')
  const port = await availableWebPort()
  // The person's own auto-resume limits, read from the layers DSH applies
  // below this overlay. The policies stay ask (quit-inspection.mjs).
  let homePatches = []
  try {
    if (!safe) homePatches = loadOptionalPatches('dsh', join(home, 'cordis.patch.yml')) ?? []
  } catch {
    // DSH reports an unreadable home patch itself. Nothing is carried.
  }
  const layers = [
    ...profile.layers.map(layer => layer.patches),
    profile.patches,
    homePatches
  ]
  const resume = resumeSettings(composeEntries, layers)
  const rows = [
    ...patch(primary, model, port, language, resume, safe),
    { insert: [{ id: 'ag-native-workspace-access', name: new URL('./native-safeguards/index.mjs', import.meta.url).href,
      config: { protectedRoots: [home, dirname(installAnchor), import.meta.dirname] } }] },
    ...mcpRows(composeEntries, layers),
    ...(safe ? [...safeRows, ...savedProfileRows] : [])
  ]
  // Rows anything else adds are the user's plugins.
  const known = composedIds(composeEntries, [
    ...profile.layers.filter(layer => bundles.includes(layer.packageName)).map(layer => layer.patches),
    rows
  ])
  await writeFile(overlay, JSON.stringify(rows), {
    flag: 'wx',
    mode: 0o600
  })
  const pnpm = join(dirname(installAnchor), '..', '..', 'pnpm', 'bin', 'pnpm.mjs')
  // DSH may start a turn by itself, such as a missed scheduled task, before
  // the AG plugin below exists. Check the linked AGENTS.md copies first.
  await settleInstructions({ initial: message.toolLinks?.instructions })
  if (stopping) return
  application = runDesktopProfile(recovery, {
    ...(safe ? { pausedHome, home } : {}),
    environment: loadLayeredEnv('dsh', projectDir),
    profile: 'desktop',
    resolvedProfile: { profile, installAnchor },
    patchFiles: [overlay],
    args: ['--no-open', '--host', '127.0.0.1', '--port', String(port)],
    packageManager: {
      command: process.execPath,
      args: ['--expose-internals', pnpm],
      env: {
        DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
        npm_config_manage_package_manager_versions: 'false',
        PATH: dirname(process.execPath) + delimiter + (process.env.PATH ?? '')
      }
    }
  })
  const { ctx } = await application
  if (stopping) return
  stage = 'services'
  if (frameReceiver) ctx.provide('desktopFrameReceiver', { path: frameReceiver })
  await ctx.plugin(sharedTexture)
  const drags = new Map()
  process.on('message', message => {
    const requestId = message?.requestId
    if (!Number.isSafeInteger(requestId) || requestId < 1) return
    if (message.type === 'file-drag-cancel') drags.get(requestId)?.abort()
    if (message.type !== 'file-drag-resource' || typeof message.address !== 'string' || drags.has(requestId))
      return
    const controller = new AbortController()
    drags.set(requestId, controller)
    void localDragResource(ctx, message.address, controller.signal)
      .then(
        resource => send({ type: 'file-drag-resource', requestId, resource }),
        () => send({ type: 'file-drag-resource', requestId, resource: null, error: 'Unavailable' })
      )
      .finally(() => drags.delete(requestId))
  })
  inspectQuit = quitInspection(ctx)
  // Registered before any AG route exists, so no step can see web_search
  // while no search provider is chosen.
  await ctx.plugin(managedWeb).await()
  // A paused launch holds linked skills and MCP servers too (tools.mjs).
  await ctx.plugin(orchestra(route, providers, workspace, language, message.toolLinks, safe)).await()
  await ctx.plugin(desktopAuth, { readSecret: () => secret }).await()
  const admission = ctx.connection.authentication.authenticate({
    headers: { cookie: 'dsh-desktop-session=' + secret }
  })
  if ('rejection' in admission) throw Error('Desktop authentication unavailable')
  const url = ctx.webServer.getOrigin()
  if (url !== 'http://127.0.0.1:' + port) throw Error('Unexpected local host')
  stage = 'workspace'
  await ctx.workspaceRegistry.create(workspace)
  // DSH starts without an added plugin whose import or activation failed and
  // only warns on stderr. The shell receives a capped count, nothing else.
  const plugins = safe ? 0 : failedPlugins(ctx, known)
  await send({ type: 'ready', url, ...(safe ? { safe } : {}), ...(plugins ? { plugins } : {}) })
}
process.once('message', msg => {
  if (msg.type !== 'init') return void shutdown(1)
  launch(msg).catch(async error => {
    if (process.env.DSH_AG_CONTRACT_TEST === '1') console.error(error)
    // Main keeps the failure report and requests rollback with its usual
    // stop handshake. A clean rollback can then release the profile for a
    // safe start. No owner left to request it means we shut down ourselves.
    if (!(await send(failureReport(stage, error, safe)).catch(() => false))) return shutdown(1)
    // Bound the wait even if main keeps IPC open without reading the report.
    setTimeout(() => void shutdown(1), 12000).unref()
  })
})
