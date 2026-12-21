// Desktop Host startup recovery. Three bounded jobs:
// 1. Reduce a startup failure to one fixed category, an allowlisted Node error
//    code and the recovery mode. Error text, stacks, paths, package names,
//    environment values, command lines and prompts never leave the Host, and
//    nothing here writes a log. After a start, only a capped count of added
//    plugins that did not start leaves it.
// 2. Compose the default bundles in a private launch directory. Neither
//    the saved profile nor the home patch is a boot layer. AG rewrites the
//    profile only for a reset the user confirmed in a native dialog. DSH's
//    loader also rewrites it while loading it, to drop retired bundles and
//    to turn a selected Computer use bundle into the ui-cua setting.
// 3. Serialize access to the profile before either kind of launch.
import { lstatSync } from 'node:fs'
import { isAbsolute, join, normalize, toNamespacedPath } from 'node:path'

// Keep every acquired connection reachable even when a failed launch loses
// its caller. Host never releases its own lock in JS, including on IPC loss.
const owners = new Set()

function identity(file) {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  if (!stat) return
  // A directory is an old reservation, even if empty. Never adopt it or
  // open an existing database, link, or unexpected journal as a lock.
  if (!stat.isFile() || stat.nlink !== 1n || stat.size !== 0n || !stat.ino) throw Error('Profile unavailable')
  return stat.dev + '/' + stat.ino
}

// Extended paths bypass Win32 normalization. Only extend ordinary, already
// normalized drive paths, with no streams, devices or ambiguous components.
function localDrivePath(file) {
  if (!/^[A-Za-z]:\\/.test(file) || normalize(file) !== file) return false
  const device = /^(?:con|conin\$|conout\$|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i
  return file
    .slice(3)
    .split('\\')
    .every(part => part && !/[<>:"|?*\x00-\x1f]|[. ]$/.test(part) && !device.test(part))
}

// Only empty, stable files on the local profile filesystem. No writes,
// unlink, expiry or PID checks. SQLite serializes writers with OS locks
// (sqlite.org/lockingv3.html and sqlite.org/lang_transaction.html).
export function lockProfileFile(file, expected) {
  if (!isAbsolute(file) || /^[/\\]{2}/.test(file)) throw Error('Profile unavailable')
  // Only SQLite needs the extended spelling at MAX_PATH (UTF-16 units).
  const long = process.platform === 'win32' && file.length >= 260
  if (long && !localDrivePath(file)) throw Error('Profile unavailable')
  const before = identity(file)
  if (expected !== undefined && expected !== before) throw Error('Profile changed')
  for (const suffix of ['-journal', '-wal', '-shm'])
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) throw Error('Unexpected journal')
  // Resolve here so a missing built-in blocks only the workbench, not login.
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(long ? toNamespacedPath(file) : file, { timeout: 0 })
  try {
    db.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE')
    const id = identity(file)
    if (!id || (before && before !== id) || !db.isTransaction) throw Error('Profile changed')
    owners.add(db)
    return {
      id,
      release() {
        if (!owners.has(db) || !db.isTransaction || identity(file) !== id) throw Error('Profile changed')
        db.close()
        owners.delete(db)
      }
    }
  } catch (error) {
    db.close()
    throw error
  }
}

// The stage a launch reached decides its category.
const categories = {
  setup: 'setup',
  profileLocked: 'profileLocked',
  profile: 'profile',
  compose: 'plugins',
  services: 'integration',
  workspace: 'workspace'
}
const storage = ['EACCES', 'EPERM', 'ENOSPC', 'EROFS', 'EDQUOT', 'EBUSY', 'EMFILE', 'ENFILE', 'EIO']
const ports = ['EADDRINUSE', 'EADDRNOTAVAIL']
// Node and libuv identifiers name a failure class, never user data. Keep this
// list identical to the shell's copy in src/startup-recovery.ts.
export const failureCodes = [
  ...storage,
  ...ports,
  'ENOENT',
  'ENOTDIR',
  'EISDIR',
  'ELOOP',
  'ENAMETOOLONG',
  'ERR_MODULE_NOT_FOUND',
  'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_INVALID_PACKAGE_CONFIG',
  'ERR_UNSUPPORTED_DIR_IMPORT'
]

export const recoveryOf = value => (value === 'safe' || value === 'reset' ? value : undefined)

// Look through causes and aggregated failures for the first allowlisted code.
// Only the `code` field is compared; messages and other fields are not read.
function codeOf(error) {
  const queue = [error]
  const seen = new Set()
  while (queue.length && seen.size < 32) {
    const value = queue.shift()
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value))
      continue
    seen.add(value)
    try {
      if (failureCodes.includes(value.code)) return value.code
      if (value.cause !== undefined) queue.push(value.cause)
      if (Array.isArray(value.errors)) queue.push(...value.errors.slice(0, 16))
    } catch {
      // A throwing accessor still leaves the stage's category.
    }
  }
}

/**
 * Build the only message the Host sends about a failed launch.
 * @param stage - setup, profile, compose, services or workspace.
 * @param error - the thrown value, read only for an allowlisted code.
 * @param safe - whether this launch was the in-memory safe start.
 */
export function failureReport(stage, error, safe = false) {
  const code = codeOf(error)
  const reason = ports.includes(code)
    ? 'port'
    : storage.includes(code) && stage !== 'workspace'
      ? 'storage'
      : Object.hasOwn(categories, stage)
        ? categories[stage]
        : 'unknown'
  return { type: 'failed', reason, safe: safe === true, ...(code ? { code } : {}) }
}

/**
 * The composition `sanitizeProfile` would leave, without writing it: the
 * default bundles in template order and no profile patch layer, which holds
 * plugin switches, plugin settings and third-party rows. Saved choices return
 * on the next normal start.
 * @param profile - loaded with `{ userLayer: false }`.
 * @param bundles - the template's default bundles.
 * @param patches - the user's off switches for these bundles' rows, if any.
 * @throws when a default bundle did not load. Only a reset restores it.
 */
export function safeProfile(profile, bundles, patches = []) {
  const layers = bundles.map(name => profile.layers.find(layer => layer.packageName === name))
  if (!layers.every(Boolean)) throw Error('Default bundle unavailable')
  return { ...profile, layers, patches }
}

const flatten = rows =>
  rows.flatMap(row => [row, ...(row.group && Array.isArray(row.config) ? flatten(row.config) : [])])

/**
 * Row ids the given layers compose, nested group rows included.
 * @param composeEntries - from `@deepseek-ai/dsh-app-boot`.
 * @param layers - patch lists in application order.
 */
export const composedIds = (composeEntries, layers) =>
  new Set(flatten(composeEntries(layers)).map(row => row.id))

/**
 * A recovery must not turn on what the user turned off. From the profile
 * and home patches, keep only rows whose last switch is a literal `disabled: true`
 * and which the default bundles compose under the same plugin. No setting,
 * value or third-party row of that layer enters the launch. An unreadable
 * layer keeps none.
 * @param dsh - `loadOptionalPatches` and `composeEntries` from `@deepseek-ai/dsh-app-boot`.
 * @param profile - the safe profile.
 * @param patches - saved patches in DSH order.
 */
export function offSwitches(dsh, profile, patches = readLayer(dsh, profile.patchPath)) {
  let rows
  try {
    rows = new Map(
      flatten(dsh.composeEntries([profile.layers.flatMap(layer => layer.patches)])).map(row => [row.id, row])
    )
  } catch {
    return []
  }
  const last = new Map()
  for (const item of patches) {
    const row = typeof item?.id === 'string' && item.insert === undefined ? rows.get(item.id) : undefined
    if (row && Object.hasOwn(item, 'disabled') && (!item.name || item.name === row.name))
      last.set(item.id, item.disabled === true)
  }
  return [...last].flatMap(([id, off]) => (off ? [{ id, disabled: true }] : []))
}

function readLayer(dsh, path) {
  try {
    return dsh.loadOptionalPatches('dsh', path) ?? []
  } catch {
    return []
  }
}

// A missing chosen provider must still fail visibly, never fall through to
// another one. Keep only literal provider ids from the home override that
// applied in paused launches. Never carry a plugin, endpoint or expression.
function homeWebChoice(patches) {
  const row = patches.findLast(
    item =>
      item?.id === 'web' &&
      item.insert === undefined &&
      (!item.name || item.name === '@deepseek-ai/dsh-web') &&
      Object.hasOwn(item, 'config')
  )
  const config = {}
  for (const key of ['searchProvider', 'fetchProvider']) {
    const value = row?.config?.[key]
    if (typeof value === 'string' && /^[\w.:-]{1,256}$/.test(value)) config[key] = value
  }
  return Object.keys(config).length ? [{ id: 'web', config }] : []
}

// Without HMR, no file watcher can recompose the full profile into a safe
// start. Plugin changes saved meanwhile apply on the next normal start. The
// pinned config editor recomposes the full profile on every write, so its row
// and the Settings row give way to the same official services with writes
// refused (paused-config.mjs).
export const safeRows = [
  { id: 'hmr', disabled: true },
  { id: 'config-editor', disabled: true },
  { id: 'settings', disabled: true },
  { insert: [{ id: 'ag-paused-config', name: new URL('./paused-config.mjs', import.meta.url).href }] }
]

// A private profile keeps even a fresh readProfilePatches() on reload clean.
// Only services which need durable paths get the saved profile. In particular
// the Plugins page can still disable a faulty bundle for the next start. Its
// manager validates changes but has no HMR service to apply them in this run.
const isolate = { profileContext: 'ag-saved' }
export const savedProfileRows = [
  ...['plugin-manager', 'shell-env', 'upstream-skills', 'creation-recommendations'].map(id => ({
    id,
    isolate
  })),
  { insert: [{ id: 'ag-saved-profile', name: import.meta.url, isolate }] }
]

export const inject = ['agSavedProfile']
export function apply(ctx) {
  ctx.provide('profileContext', ctx.agSavedProfile)
}

/**
 * Prepare the Desktop profile for one launch with the pinned DSH facilities.
 * `reset` backs up the profile patch and keeps only the default bundles.
 * Installed packages, sessions and settings outside the patch stay. Normal and
 * reset starts load the saved profile through `loadProfileDirectory`, which writes
 * it when it still selects `@deepseek-ai/dsh-cua-bundle` or a retired bundle.
 * `safe` reads only off switches and home web provider ids. The Host supplies a
 * new private home for the loader, including its generated cordis.yml root.
 * @param dsh - `initProfile`, `loadProfileDirectory`, `sanitizeProfile`, `loadOptionalPatches` and `composeEntries` from `@deepseek-ai/dsh-app-boot`.
 */
export function prepareProfile(dsh, { dir, installAnchor, bundles, recovery, pausedHome, home }) {
  if (recovery === 'reset') dsh.sanitizeProfile('dsh', dir, bundles)
  const active = recovery === 'safe' && pausedHome ? join(pausedHome, 'profiles', 'desktop') : dir
  dsh.initProfile(active, bundles)
  if (recovery !== 'safe') return dsh.loadProfileDirectory('dsh', dir, installAnchor)
  const profile = safeProfile(
    dsh.loadProfileDirectory('dsh', active, installAnchor, { userLayer: false }),
    bundles
  )
  const saved = readLayer(dsh, pausedHome ? join(dir, 'cordis.patch.yml') : profile.patchPath)
  const overrides = home ? readLayer(dsh, join(home, 'cordis.patch.yml')) : []
  const switches = offSwitches(dsh, profile, [...saved, ...overrides])
  return { ...profile, patches: [...switches, ...homeWebChoice(overrides)] }
}

// The ordinary launcher adds $DSH_HOME/cordis.patch.yml even when passed
// resolvedProfile. Keep the real home for sessions, AGENTS.md and .env, but
// supply a separate composition root for the whole paused launch.
export async function runDesktopProfile(recovery, options) {
  if (recovery === 'safe') {
    const { runPausedProfile } = await import('./paused-config.mjs')
    return runPausedProfile(options)
  }
  const { runProfile } = await import('@deepseek-ai/dsh/profile-boot')
  return runProfile(options)
}

// Cordis FiberState values of a row that stopped: FAILED and DISPOSED.
const stopped = new Set([3, 4])

/**
 * Count the rows of the root profile that the default bundles and the AG
 * overlay do not compose and that did not start: an import or activation
 * failed. DSH only warns about them on stderr and starts without them. Rows
 * waiting for a service are not counted.
 * @param ctx - the booted root context.
 * @param known - ids from {@link composedIds} over the default layers and the overlay.
 * @returns at most 99. No id, package name, path or error is returned.
 */
export function failedPlugins(ctx, known) {
  let count = 0
  try {
    for (const entry of ctx.loader.entries()) {
      if (entry.parent.tree.ctx.fiber.entry?.id !== 'include' || known.has(entry.options.id)) continue
      try {
        if (entry.disabled || (entry.fiber && !stopped.has(entry.fiber.state))) continue
      } catch {
        // A disabled expression that throws fails the row.
      }
      if (++count === 99) break
    }
  } catch {
    // The notice is optional. It never fails a launch.
  }
  return count
}
