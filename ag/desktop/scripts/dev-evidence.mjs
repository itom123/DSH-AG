// Dev-tier receipts for screenshots of the locally built review entry. Packaged
// gates refuse both the dev environment and these receipts (evidence-tier.mjs).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { release, version } from 'node:os'
import { join, resolve } from 'node:path'
import { DEV_SCHEMA, DEV_TIER } from './evidence-tier.mjs'
import sources from './dsh-sources.json' with { type: 'json' }

export { DEV_SCHEMA, DEV_TIER, assertPackagedEnvironment, assertPackagedReceipt } from './evidence-tier.mjs'

const root = resolve(import.meta.dirname, '..')
const packageInfo = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const digest = /^[a-f0-9]{64}$/
const oid = /^[a-f0-9]{40}$/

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

export function validateDevReceipt(value) {
  assert.equal(value?.schema, DEV_SCHEMA)
  assert.equal(value.tier, DEV_TIER)
  assert.match(value.sourceSHA, oid)
  assert.equal(typeof value.dirty, 'boolean')
  assert.match(value.dsh?.runtimeVersion, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.match(value.dsh?.release, /^dsh-v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  assert.match(value.dsh?.ref, oid)
  assert.match(value.entrySHA256, digest)
  assert.ok(['Personal', 'Employee'].includes(value.entry))
  assert.match(value.platform, /^(win32|darwin|linux)$/)
  assert.match(value.arch, /^(x64|arm64|ia32)$/)
  assert.match(value.os, /^.+$/)
  assert.ok(Number.isInteger(value.window?.width) && value.window.width > 0)
  assert.ok(Number.isInteger(value.window?.height) && value.window.height > 0)
  if (value.crop !== undefined)
    for (const key of ['x', 'y', 'width', 'height'])
      assert.ok(Number.isInteger(value.crop[key]) && value.crop[key] >= 0)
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
  const receipt = {
    schema: DEV_SCHEMA,
    tier: DEV_TIER,
    ...sourceAttestation(),
    entrySHA256: fields.entrySHA256,
    entry: fields.entry ?? 'Personal',
    platform: process.platform,
    arch: process.arch,
    os: `${version()} ${release()}`,
    window: { width: fields.width, height: fields.height },
    ...(fields.crop && { crop: fields.crop }),
    deviceScale: fields.deviceScale,
    contentZoom: fields.contentZoom,
    language: fields.language,
    theme: fields.theme,
    screen: fields.screen,
    pngSHA256: createHash('sha256').update(fields.png).digest('hex')
  }
  return validateDevReceipt(receipt)
}

// Never overwrite: each run writes into a fresh directory.
export function writeDevCapture({ out, name, png, ...fields }) {
  assert.ok(local(out) && resolve(out) === out && existsSync(out) && statSync(out).isDirectory())
  const value = devReceipt({ ...fields, screen: name, png })
  writeFileSync(join(out, name + '.png'), png, { flag: 'wx', mode: 0o600 })
  writeFileSync(join(out, name + '.json'), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  return value
}

export function readDevReceipt(file) {
  return validateDevReceipt(JSON.parse(readFileSync(file, 'utf8')))
}
