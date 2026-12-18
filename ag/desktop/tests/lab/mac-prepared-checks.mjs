// Detached comparisons. No default reader, approval source or preparation.
// An authenticated custodian must keep the original objects immutable even
// between reads. Equality of hashes alone cannot distinguish another copy.
import { posix as path } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { hashPattern } from '../../scripts/origin-inputs.mjs'
import { commands, coverage, names } from '../../scripts/origin-probe.mjs'
import { launchCount } from '../../scripts/qa-customer.mjs'
import { screenChecks } from '../../scripts/qa-screens.mjs'
import { verifyMacPreparation } from './mac-capture-witness.mjs'

export function requireHeld(ok) {
  if (!ok) throw Error('HOLD: unverified retained Mac customer copy')
}

const digest = value => typeof value === 'string' && hashPattern.test(value)
const appName = 'AG Capture.app'
const image = 'Contents/MacOS/Electron'
const plist = 'Contents/Info.plist'
const frameworks = 'Contents/Frameworks'

export function local(file) {
  requireHeld(
    typeof file === 'string' &&
      file.length > 1 &&
      file.startsWith('/') &&
      path.normalize(file) === file &&
      !file.endsWith('/') &&
      !/[\x00-\x1f"\\:]|^\/(?:Volumes|Network|net)(?:\/|$)/i.test(file)
  )
}

export function privatePaths(base, temp) {
  local(base)
  local(temp)
  requireHeld(path.dirname(temp) === base && /^ag-capture-[A-Za-z0-9]{6}$/.test(path.basename(temp)))
  const app = path.join(temp, appName)
  return {
    temp,
    home: path.join(temp, 'home'),
    app,
    shell: path.join(app, image),
    plist: path.join(app, plist),
    helpers: path.join(app, frameworks)
  }
}

export function backgroundConfig(info) {
  requireHeld(
    info?.CFBundleIdentifier === 'com.github.Electron' &&
      info.CFBundleExecutable === 'Electron' &&
      info.CFBundlePackageType === 'APPL' &&
      !info.LSUIElement &&
      !info.LSBackgroundOnly
  )
  const config = {
    ...info,
    LSUIElement: true,
    LSBackgroundOnly: true,
    CFBundleName: 'AG Capture',
    CFBundleDisplayName: 'AG Capture',
    CFBundleIdentifier: 'org.getag.qa.isolated',
    NSQuitAlwaysKeepsWindows: false
  }
  for (const key of Object.keys(config))
    if (/^NS(?:Camera|Microphone|AudioCapture|Bluetooth).*UsageDescription$/i.test(key)) delete config[key]
  return config
}

// IDs come from the independent reader, never from a first opening by the
// consumer. Keep exact bigint fields. Only temp and home may change contents.
function identity(stat, writable = false) {
  const { dev, ino, birthtimeNs, uid, gid, mode, nlink, size, ctimeNs, mtimeNs } = stat
  const fields = [dev, ino, birthtimeNs, uid, gid, mode]
  if (!writable) fields.push(nlink, size, ctimeNs, mtimeNs)
  requireHeld(fields.every(n => typeof n === 'bigint' && n >= 0n) && dev > 0n && ino > 0n && birthtimeNs > 0n)
  return fields
}

export function privateDirectory(io, file, uid) {
  const stat = io.stat(file)
  requireHeld(
    uid > 0n &&
      stat.uid === uid &&
      stat.isDirectory() &&
      (stat.mode & 0o7777n) === 0o700n &&
      io.real(file) === file
  )
  return identity(stat, true)
}

// origin-inputs.trees covers file content, executable bits and link targets.
// Also cover every directory, object generation and permission. Never descend
// through links or allow a linked plist, executable, helper root or hard link.
export function inspectCopy(io, paths, uid, retained) {
  const { temp, home, app, shell, plist, helpers } = paths
  const root = privateDirectory(io, temp, uid)
  const house = privateDirectory(io, home, uid)
  requireHeld(root[0] === house[0] && root[1] !== house[1])
  const seen = new Set(),
    required = new Set([app, helpers, plist, shell])
  let count = 0
  if (retained) {
    requireHeld(same(root, retained.root) && same(house, retained.home) && Array.isArray(retained.members))
  }
  function visit(file, name, depth) {
    requireHeld(depth <= 64 && ++count <= 100000)
    if (retained) requireHeld(retained.members[count - 1]?.[0] === name)
    const stat = io.stat(file)
    const id = identity(stat)
    const key = stat.dev + '/' + stat.ino
    requireHeld(stat.dev === root[0] && stat.uid === uid && !seen.has(key))
    seen.add(key)
    required.delete(file)
    if (retained) requireHeld(same(retained.members[count - 1], [name, ...id]))
    if (stat.isSymbolicLink()) {
      requireHeld(stat.nlink === 1n && file.startsWith(helpers + '/'))
      const target = io.link(file)
      requireHeld(
        target &&
          !path.isAbsolute(target) &&
          !target.split('/').includes('..') &&
          io.real(file).startsWith(helpers + '/')
      )
    } else {
      requireHeld(io.real(file) === file && !(stat.mode & 0o7022n) && stat.mode & 0o400n)
      if (stat.isDirectory()) {
        requireHeld(stat.mode & 0o100n)
        const leaves = io.list(file).sort()
        requireHeld(new Set(leaves).size === leaves.length)
        for (const leaf of leaves) {
          requireHeld(leaf && leaf !== '.' && leaf !== '..' && !/[/\\:\x00-\x1f\ufffd]/.test(leaf))
          visit(path.join(file, leaf), name ? name + '/' + leaf : leaf, depth + 1)
        }
      } else requireHeld(stat.isFile() && stat.nlink === 1n)
    }
    requireHeld(same(identity(io.stat(file)), id))
  }
  visit(app, '', 0)
  requireHeld(required.size === 0)
  if (retained) requireHeld(count === retained.members.length)
  for (const file of [app, helpers, plist, shell]) {
    requireHeld(io.real(file) === file)
    const stat = io.stat(file)
    if (file === app || file === helpers) requireHeld(stat.isDirectory())
    else
      requireHeld(
        stat.isFile() &&
          stat.size > 0n &&
          stat.size <= (file === shell ? 64n : 1n) * 1048576n &&
          (file === shell ? stat.mode & 0o100n : !(stat.mode & 0o111n))
      )
  }
}

export function compareOriginals(io, p, artifacts, pins) {
  const [electron, helpers] = io.trees(p.electron, path.join(p.electron, frameworks))
  const [app, runtime] = io.trees(p.app, p.runtime)
  requireHeld(
    digest(pins.electronTreeSHA) &&
      digest(pins.helperTreeSHA) &&
      electron.tree === pins.electronTreeSHA &&
      helpers.tree === pins.helperTreeSHA
  )
  requireHeld(same(app, artifacts.app) && same(runtime, artifacts.runtime))
  for (const [file, expected] of [
    [p.exe, artifacts.executable],
    [p.asar, artifacts.asar],
    [p.node, artifacts.node],
    [path.join(p.platform, 'mac-package.json'), artifacts.transfer.package],
    [path.join(p.platform, p.archive), artifacts.transfer.archiveSHA256]
  ])
    requireHeld(digest(expected) && io.real(file) === file && io.hash(file) === expected)
}

// Use fresh bytes and live stat modes, including on the final check. Nothing
// read from the QA folder is allowed to supply an expected value.
export function compareRetained(io, paths, uid, trusted, records) {
  const { pins, instance, manifest, witness } = trusted
  requireHeld(
    pins.set === 'customer' &&
      instance.attempt === pins.attempt &&
      instance.witnessSHA === pins.witnessSHA &&
      instance.temp === paths.temp
  )
  inspectCopy(io, paths, uid, instance)
  const [bundle, helpers] = io.trees(paths.app, paths.helpers)
  requireHeld(bundle.tree === pins.bundleTreeSHA && helpers.tree === pins.helperTreeSHA)
  const proof = {
    manifest,
    witness,
    recipe: io.recipe(),
    image: io.read(paths.shell),
    plist: io.read(paths.plist)
  }
  verifyMacPreparation(pins, proof, records)
  const { members } = JSON.parse(witness)
  for (const [name, file] of [
    [image, paths.shell],
    [plist, paths.plist]
  ]) {
    const stat = io.stat(file)
    requireHeld(
      BigInt(members[name].mode) === (stat.mode & 0o7777n) && BigInt(members[name].size) === stat.size
    )
  }
  inspectCopy(io, paths, uid, instance)
}

export function customerPlan(host, args, screens, pins) {
  const { platform, arch, env } = host
  requireHeld(
    platform === 'darwin' &&
      arch === 'arm64' &&
      pins.set === 'customer' &&
      [pins.buildSHA, pins.shellSHA, pins.plistSHA, pins.attempt, pins.witnessSHA].every(digest)
  )
  requireHeld(
    same(args, ['--origin-customer=' + pins.buildSHA]) &&
      screens?.full === true &&
      screens.origin?.[1] === 'customer' &&
      screens.origin[2] === pins.buildSHA &&
      typeof screens.verifyShell === 'function'
  )
  requireHeld(
    env.AG_SCREEN_MAC_SHA256 === pins.shellSHA &&
      env.AG_SCREEN_PLIST_SHA256 === pins.plistSHA &&
      (env.AG_SCREEN_BUILD_SHA256 === undefined || env.AG_SCREEN_BUILD_SHA256 === pins.buildSHA)
  )
  local(env.AG_HEADLESS_SHELL)
  requireHeld(path.basename(env.AG_HEADLESS_SHELL) === 'chrome-headless-shell')
  const rows = commands(pins.buildSHA, true)
  requireHeld(
    coverage(true).allCustomer &&
      rows.length === 11 &&
      new Set(screenChecks.flatMap(names)).size === 122 &&
      screenChecks.reduce((n, row) => n + launchCount(row.name), 0) === 26
  )
  return rows
}

// Exact test-mac environment for this route. Neither a supplied home nor
// extra interpreter settings may override the private paths or retail entry.
export function checkCustomerChild(env, paths, pins, runtime, node, headless, buildEnv) {
  requireHeld(
    (buildEnv === undefined || buildEnv === pins.buildSHA) &&
      same(env, {
        PATH: path.dirname(node) + ':/usr/bin:/bin:/usr/sbin:/sbin',
        SHELL: '/bin/zsh',
        HOME: paths.home,
        CFFIXED_USER_HOME: paths.home,
        TMPDIR: paths.temp + '/',
        LANG: 'en_US.UTF-8',
        XDG_CACHE_HOME: path.join(paths.home, '.cache'),
        XDG_CONFIG_HOME: path.join(paths.home, '.config'),
        XDG_DATA_HOME: path.join(paths.home, '.local/share'),
        AG_HEADLESS_SHELL: headless,
        AG_MAC_NODE: node,
        AG_TEST_NODE: node,
        AG_QA_ELECTRON: paths.shell,
        AG_SCREEN_MAC_SHA256: pins.shellSHA,
        AG_SCREEN_PLIST_SHA256: pins.plistSHA,
        AG_SCREEN_BUILD_SHA256: buildEnv,
        AG_SHIPPED: runtime,
        PYTHONDONTWRITEBYTECODE: '1',
        CI: '1'
      })
  )
}

// Bracket each original group exactly once. Any out-of-order call, exception
// or failed post-check poisons this attempt. No dispatch callback or permit.
export function groupChecks(rows, inspect) {
  let index = 0,
    phase = 'before'
  function step(which, args, env, result) {
    const ready = phase === which
    phase = 'held'
    requireHeld(ready && index < rows.length && same(args, rows[index]))
    requireHeld(inspect(which, index, env) === true)
    if (which === 'after') {
      requireHeld(result?.status === 0 && result.signal === null && !result.error)
      index++
    }
    phase = which === 'before' ? 'after' : 'before'
  }
  return Object.freeze({
    before: (args, env) => step('before', args, env),
    after: (args, env, result) => step('after', args, env, result),
    finish() {
      const complete = phase === 'before' && index === rows.length
      phase = 'held'
      requireHeld(complete)
    }
  })
}
