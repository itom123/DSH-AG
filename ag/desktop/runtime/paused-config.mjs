// Composed only into a launch with plugins paused (startup-recovery.mjs).
// The pinned DSH ConfigEditor applies each write by recomposing the complete
// profile read from disk: every selected bundle and the profile patch. One
// saved setting would start the plugins this launch paused. This row provides
// the official editor and Settings service with writes refused before anything
// is read, written or reloaded, and tells the Settings pages that the profile
// is read-only. Reads, forms and schemas stay official.
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  boot,
  createRuntimeResolution,
  installFailLoud,
  PluginPackages,
  readProfilePatches
} from '@deepseek-ai/dsh-app-boot'

// Load the official modules along declared dependencies, as the base bundle does.
const from = (parent, name) => createRequire(parent).resolve(name)
const base = from(
  from(import.meta.url, '@deepseek-ai/dsh/package.json'),
  '@deepseek-ai/dsh-base/package.json'
)
const load = name => import(pathToFileURL(from(base, name)).href)
const [{ ConfigEditor }, { SettingsForms }] = await Promise.all([
  load('@deepseek-ai/dsh-config-editor'),
  load('@deepseek-ai/dsh-settings')
])

export const pausedCode = 'AG_PLUGINS_PAUSED'
const copy = {
  zh: '插件已暂停，本次启动不保存工作台设置，以免载入暂停的插件。请点击顶部的“恢复插件”重新打开后再修改。',
  en: 'Plugins are paused for this launch, so workspace settings aren’t saved. Saving would load the paused plugins. Choose Resume plugins at the top to reopen, then change them.'
}

/** A refused write. It names no path, row, value or third-party text. */
export class PausedError extends Error {
  code = pausedCode
  constructor() {
    super(copy[process.env.DSH_AG_UI_LANG === 'en' ? 'en' : 'zh'])
    this.name = 'PausedError'
  }
}

export class PausedConfigEditor extends ConfigEditor {
  async edit() {
    throw new PausedError()
  }
  async editRow() {
    throw new PausedError()
  }
  async insert() {
    throw new PausedError()
  }
  async remove() {
    throw new PausedError()
  }
}

export class PausedSettings extends SettingsForms {
  get writable() {
    return false
  }
  // DSH renames a legacy settings.yaml before its one import. Refused writes
  // would leave those sections only in the renamed file, so the import waits
  // for the next normal start.
  async importLegacyDocument() {}
}

export const name = 'ag-paused-config'
export function apply(ctx) {
  ctx.plugin(PausedConfigEditor)
  ctx.plugin(PausedSettings)
}

// Based on deepseek-ai/deepseek-harness apps/cli/src/profile-boot.ts (MIT,
// 0.3.0-rc.1). runProfile always adds the real home patch after the supplied
// profile. An overlay cannot undo arbitrary inserts, groups, includes or
// config expressions. Use the same public boot and package resolution with
// private composition paths. Never redirect process.env.DSH_HOME.
export async function runPausedProfile(options) {
  const { pausedHome, home } = options
  const { profile, installAnchor } = options.resolvedProfile
  if (
    !pausedHome ||
    pausedHome === home ||
    profile.dir !== join(pausedHome, 'profiles', 'desktop') ||
    profile.patchPath !== join(profile.dir, 'cordis.patch.yml')
  )
    throw Error('Missing private profile')
  const loadFromDsh = name => import(pathToFileURL(from(installAnchor, name)).href)
  const { provideCmdline } = await loadFromDsh('@deepseek-ai/dsh-cmdline')
  const { DSH_LAUNCH_ENVIRONMENT_KEY } = await loadFromDsh('@deepseek-ai/dsh-launch-environment')
  const { installProxyFromEnvironment } = await loadFromDsh('@deepseek-ai/dsh-http-proxy')
  const context = {
    name: options.profile,
    packageManager: options.packageManager,
    dir: profile.dir,
    patchPath: profile.patchPath,
    installAnchor,
    startedBundles: profile.layers.map(layer => layer.packageName),
    cwd: process.cwd(),
    home: pausedHome,
    overlayPaths: options.patchFiles,
    telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED
  }
  const dir = join(home, 'profiles', options.profile)
  const saved = { ...context, home, dir, patchPath: join(dir, 'cordis.patch.yml') }
  const root = join(profile.dir, 'cordis.yml')
  await writeFile(root, '[]\n', { flag: 'wx', mode: 0o600 })
  // Keep the same literal switches when DSH reads its layers again.
  await writeFile(profile.patchPath, JSON.stringify(profile.patches))
  const patches = readProfilePatches('dsh', context, profile)
  const resolution = await createRuntimeResolution({ installAnchor, profile, home: pausedHome })

  process.env.DSH_USER_AGENT_SUFFIX = 'dsh-profile/desktop'
  const releaseProxy = await installProxyFromEnvironment(options.environment, () => {})
  const listeners = new Set()
  let ctx,
    ready = false,
    stopping
  const dispose = () =>
    (stopping ??= (async () => {
      try {
        await ctx?.fiber.dispose()
      } finally {
        await releaseProxy()
        uninstall()
        process.off('SIGTERM', interrupt)
        process.off('SIGINT', interrupt)
      }
    })())
  const uninstall = installFailLoud('dsh', process, dispose)
  const shutdown = {
    async shutdown(code) {
      const timer = setTimeout(() => process.exit(code), 5000)
      try {
        await dispose()
        process.exitCode = code
      } finally {
        clearTimeout(timer)
      }
    }
  }
  function interrupt(signal) {
    const code = signal === 'SIGINT' ? 130 : 0
    if (stopping) process.exit(code)
    void shutdown.shutdown(code).finally(() => process.exit(code))
  }
  process.on('SIGTERM', interrupt)
  process.on('SIGINT', interrupt)
  try {
    await boot('dsh', root, patches, async host => {
      ctx = host
      host.provide('profileContext', context)
      host.provide('agSavedProfile', saved)
      host.provide(DSH_LAUNCH_ENVIRONMENT_KEY, options.environment)
      await host.plugin(PluginPackages, { resolution })
      provideCmdline(host, {
        args: options.args,
        exit: code => void shutdown.shutdown(code),
        ready: {
          onReady(listener) {
            if (ready) listener()
            else listeners.add(listener)
            return () => listeners.delete(listener)
          }
        }
      })
    })
    if (!stopping && ctx.get('loader')) {
      ready = true
      for (const listener of listeners) listener()
      listeners.clear()
    }
    return { ctx, shutdown }
  } catch (error) {
    await dispose()
    throw error
  }
}
