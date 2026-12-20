import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { packageInfo, root } from './runtime.mjs'
import sources from './dsh-sources.json' with { type: 'json' }

export const DEV_TIER = 'dev'
export const DEV_SCHEMA = 'ag-dev-evidence/1'
const digest = /^[a-f0-9]{64}$/
const oid = /^[a-f0-9]{40}$/
const permits = new WeakMap()

function local(file) {
  return typeof file === 'string' && /^[a-z]:\\[^\\]/i.test(file) && !/[\0\r\n"]/.test(file)
}

function git(args) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: resolve(root, '../..'),
    encoding: 'utf8',
    windowsHide: true
  }).trim()
}

export function sourceAttestation() {
  const sourceSHA = git(['rev-parse', 'HEAD'])
  assert.match(sourceSHA, oid)
  return {
    sourceSHA,
    dirty: Boolean(git(['status', '--porcelain'])),
    dsh: {
      runtimeVersion: packageInfo.dependencies['@deepseek-ai/dsh'],
      release: sources.release,
      ref: sources.ref
    }
  }
}

export function assertPackagedEnvironment(env = process.env) {
  if (env.AG_DEV_EVIDENCE === '1') throw Error('Dev evidence cannot be used by packaged evidence')
}

export function assertPackagedReceipt(value) {
  if (value?.tier === DEV_TIER)
    throw Error('Dev evidence cannot be used as packaged evidence')
  return value
}

export function validateDevReceipt(value) {
  assert.equal(value?.schema, DEV_SCHEMA)
  assert.equal(value.tier, DEV_TIER)
  assert.match(value.sourceSHA, oid)
  assert.equal(typeof value.dirty, 'boolean')
  assert.match(value.dsh?.runtimeVersion, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.match(value.dsh?.release, /^dsh-v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.match(value.dsh?.ref, oid)
  assert.ok(['Personal', 'Employee'].includes(value.entry))
  assert.match(value.platform, /^(win32|darwin|linux)$/)
  assert.match(value.arch, /^(x64|arm64|ia32)$/)
  assert.match(value.os, /^.+$/)
  assert.ok(Number.isInteger(value.window?.width) && value.window.width > 0)
  assert.ok(Number.isInteger(value.window?.height) && value.window.height > 0)
  assert.equal(typeof value.deviceScale, 'number')
  assert.ok(value.deviceScale > 0)
  assert.equal(typeof value.contentZoom, 'number')
  assert.ok(value.contentZoom > 0)
  assert.match(value.language, /^[a-z]{2}(?:-[A-Z]{2})?$/)
  assert.ok(['light', 'dark'].includes(value.theme))
  assert.match(value.screen, /^[a-z0-9-]+$/)
  assert.match(value.pngSHA256, digest)
  return value
}

export function devReceipt(fields) {
  const source = sourceAttestation()
  const receipt = {
    schema: DEV_SCHEMA,
    tier: DEV_TIER,
    ...source,
    entry: fields.entry ?? 'Personal',
    platform: process.platform,
    arch: process.arch,
    os: `${process.platform} ${process.getSystemVersion()}`,
    window: { width: fields.width, height: fields.height },
    deviceScale: fields.deviceScale,
    contentZoom: fields.contentZoom,
    language: fields.language,
    theme: fields.theme,
    screen: fields.screen,
    pngSHA256: createHash('sha256').update(fields.png).digest('hex')
  }
  return validateDevReceipt(receipt)
}

export function writeDevCapture({ out, name, png, width, height, deviceScale, contentZoom, language, theme, entry }) {
  assert.ok(local(out) && resolve(out) === out && existsSync(out) && statSync(out).isDirectory())
  const image = join(out, name + '.png')
  const receipt = join(out, name + '.json')
  writeFileSync(image, png, { flag: 'wx', mode: 0o600 })
  const value = devReceipt({
    entry,
    width,
    height,
    deviceScale,
    contentZoom,
    language,
    theme,
    screen: name,
    png
  })
  writeFileSync(receipt, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  return value
}

export function admitDev(request, check) {
  assert.ok(request && typeof request === 'object' && typeof check === 'function')
  permits.set(request, check)
}

export function takeDev(request) {
  const check = permits.get(request)
  permits.delete(request)
  assert.ok(check, 'Unverified dev evidence launch')
  return check
}

export function devLaunchCheck(options, system, temp) {
  const { executablePath, args, env, timeout } = options
  assert.ok(env?.AG_DEV_EVIDENCE === '1')
  assert.ok(!env.AG_SHIPPED && local(env.AG_DEV_EVIDENCE_OUT))
  assert.ok(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(env.AG_REVIEW_ORIGIN))
  assert.ok(local(executablePath) && executablePath.endsWith('node_modules\\electron\\dist\\electron.exe'))
  assert.ok(Array.isArray(args) && args[0]?.startsWith('--user-data-dir='))
  assert.ok(args.at(-1)?.startsWith(env.HOME + '\\'))
  assert.equal(typeof timeout, 'number')
  assert.equal(env.HOME, env.USERPROFILE)
  assert.equal(env.HOME, env.TEMP)
  assert.equal(env.HOME, env.TMP)
  assert.equal(env.HOME, env.APPDATA)
  assert.equal(env.HOME, env.LOCALAPPDATA)
  assert.equal(env.SystemRoot, system)
  assert.equal(env.WINDIR, system)
  assert.equal(env.TEMP, temp)
  assert.equal(env.TMP, temp)
  assert.ok(!Object.keys(env).some(key => /^(?:ELECTRON_|NODE_OPTIONS|PLAYWRIGHT_|PW(?:_|$))/.test(key)))
}

export function readDevReceipt(file) {
  return validateDevReceipt(JSON.parse(readFileSync(file, 'utf8')))
}
