#!/usr/bin/env node
// repin.mjs: derive every rendering the parity policy pins from a verified stock install, with the desktop build's own
// transforms, and compare each one with the built-in policy (README.md, "Re-pinning after an intended change").
//
//   node scripts/parity/repin.mjs --stock <stock install> --out <new scratch dir> [--target win32-x64|darwin-arm64]
//        [--stage <staged runtime>] [--json <file>] [--desktop <desktop dir>]
//
// Development helper, not part of the audit: it imports the build scripts (ui-copy.mjs, plugin-guides.mjs,
// project-directory.mjs, voice-copy.mjs, voice-assets.mjs, media-choice.mjs, preset-defaults.mjs), copies their
// inputs into a new --out and renders there, so neither stock nor a stage is written. It never edits policy.mjs: it prints
// what a reviewer would pin. --target renders as that platform (the transforms read process.platform only); compare
// the result with a stage of the same target. Exit 0: every rendering equals the policy (and the stage); 1: a
// re-pin, an unregistered rendering or a stage difference; 2: usage error.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defaultPolicy } from './policy.mjs'
import { isInside, Tree, verifyMods } from './dsh-parity.mjs'

const TARGETS = ['win32-x64', 'darwin-arm64']
const NS = '@deepseek-ai/'
const sha = b => createHash('sha256').update(b).digest('hex')

/**
 * Compare renderings ({path, stock, ag}, path relative to node_modules) with a policy and, if given, a stage
 * (path -> sha or null). Pure. Returns {rows, problems}: one row per rendering and per policy modification the
 * transforms do not render (other than Computer Use files, which the .NET build produces).
 */
export function compareRenderings(policy, renderings, staged = null, findings = []) {
  const rows = []
  let problems = 0
  const byPath = new Map(policy.mods.map(m => [m.path, m]))
  for (const r of [...renderings].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const m = byPath.get(r.path)
    const codes = findings.filter(f => f.subject === m?.id).map(f => f.code)
    let status
    if (!m) status = 'UNREGISTERED: add a modification for it (README.md, step 3)'
    else if (m.stockSha && m.stockSha !== r.stock) status = 'STOCK-PIN-DIFFERS: the stock file is not ' + m.stockSha
    else if (codes.some(code => code !== 'MOD-AG-PIN')) status = 'REVIEW: ' + codes.join(', ')
    else if (m.agSha && m.agSha !== r.ag) status = 'REPIN agSha ' + r.ag
    else status = m.agSha ? 'ok (agSha)' : 'ok (' + m.verify + ' derivation)'
    const stage = staged ? (staged.get(r.path) === r.ag ? 'equal' : 'STAGE-DIFFERS ' + (staged.get(r.path) ?? 'missing')) : undefined
    if (!status.startsWith('ok') || (stage && stage !== 'equal')) problems++
    rows.push({ id: m?.id ?? null, path: r.path, stock: r.stock, ag: r.ag, status, ...(stage ? { stage } : {}) })
  }
  const rendered = new Set(renderings.map(r => r.path))
  for (const m of policy.mods)
    if (m.group !== 'cua' && !rendered.has(m.path)) {
      problems++
      rows.push({ id: m.id, path: m.path, status: 'NOT-RENDERED: no transform wrote this file; check the modification is still made' })
    }
  return { rows, problems }
}

export function parse(argv) {
  const o = { target: process.platform + '-' + process.arch, desktop: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..') }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    const v = argv[i + 1]
    if (!['--stock', '--out', '--target', '--stage', '--json', '--desktop'].includes(k) || v === undefined) throw new Error('unknown or incomplete option ' + k)
    o[k.slice(2)] = k === '--target' ? v : path.resolve(v)
    i++
  }
  if (!o.stock || !o.out) throw new Error('--stock and --out are required')
  if (!TARGETS.includes(o.target)) throw new Error('--target must be one of ' + TARGETS.join(', '))
  for (const dest of [o.out, o.json].filter(Boolean))
    for (const root of [o.stock, o.stage, o.desktop].filter(Boolean))
      if (isInside(dest, root)) throw new Error('choose output paths outside the stock, stage and desktop trees')
  if (o.json && (isInside(o.json, o.out) || fs.existsSync(o.json))) throw new Error('--json must be a new file outside --out')
  if (fs.existsSync(o.out)) throw new Error('--out must be a new directory: ' + o.out)
  if (!fs.existsSync(path.join(o.stock, 'node_modules', NS, 'dsh', 'package.json'))) throw new Error('--stock is not a stock install (no node_modules/@deepseek-ai/dsh)')
  return o
}

// uiCopy writes these Hosts before returning client-only receipts. Keep the inputs independent
// of policy.mods so an unregistered Host rendering still reaches compareRenderings.
export function copyUiHosts(copy) {
  for (const pkg of ['dsh-mcp-client', 'dsh-mcp-account', 'dsh-session-auto-resume', 'dsh-plugin-manager'])
    copy(path.join(pkg, 'lib', 'index.js'))
}

// Independent of uiCopy receipts. A missing controller must fail preparation.
export function copyProjectDirectoryHost(copy) {
  copy(path.join('dsh-api-session-controller', 'lib', 'index.js'))
}

async function main(argv) {
  let o
  try {
    o = parse(argv)
  } catch (e) {
    process.stderr.write('repin: ' + e.message + '\n')
    return 2
  }
  const [os, cpu] = o.target.split('-')
  Object.defineProperty(process, 'platform', { value: os, configurable: true, enumerable: true })
  Object.defineProperty(process, 'arch', { value: cpu, configurable: true, enumerable: true })
  const load = name => import(pathToFileURL(path.join(o.desktop, 'scripts', name)).href)
  const { uiCopy } = await load('ui-copy.mjs')
  const { stageProjectDirectory } = await load('project-directory.mjs')
  const guides = await load('plugin-guides.mjs')
  const { adaptVoiceCopy } = await load('voice-copy.mjs')
  const media = fs.existsSync(path.join(o.desktop, 'scripts', 'media-choice.mjs')) ? await load('media-choice.mjs') : undefined
  const { configuration, voiceDefaults } = await load('voice-assets.mjs')
  const { presetDefaults } = await load('preset-defaults.mjs')
  const sNs = path.join(o.stock, 'node_modules', NS)
  const tNs = path.join(o.out, 'node_modules', NS)
  fs.mkdirSync(path.dirname(o.out), { recursive: true })
  fs.mkdirSync(o.out)
  const copy = rel => {
    if (!isInside(path.join(sNs, rel), sNs) || !isInside(path.join(tNs, rel), tNs)) throw new Error('invalid transform path')
    fs.mkdirSync(path.dirname(path.join(tNs, rel)), { recursive: true })
    fs.cpSync(path.join(sNs, rel), path.join(tNs, rel), {
      recursive: true,
      filter: file => {
        if (fs.lstatSync(file).isSymbolicLink()) throw new Error('unexpected link in stock input')
        return true
      }
    })
  }
  for (const d of fs.readdirSync(sNs)) if (fs.existsSync(path.join(sNs, d, 'lib', 'client.js'))) copy(path.join(d, 'lib', 'client.js'))
  copyProjectDirectoryHost(copy)
  copyUiHosts(copy)
  for (const key of Object.keys(guides.routes ?? {})) for (const n of ['DETAIL.zh.md', 'DETAIL.md']) copy(path.join('dsh-' + key, 'docs', n))
  for (const key of Object.keys(guides.descriptions ?? {})) copy(path.join('dsh-' + key, 'locale'))
  for (const c of Object.values(configuration)) copy(c.bundle)
  for (const file of media?.mediaFiles ?? []) if (!file.endsWith('/client.js')) copy(file)
  copy(path.join('dsh-web-app', 'presets'))
  const walk = p => (fs.statSync(p).isFile() ? [p] : fs.readdirSync(p).flatMap(n => walk(path.join(p, n))))
  const before = new Map(walk(tNs).map(f => [f, sha(fs.readFileSync(f))]))
  presetDefaults(o.stock, o.out, true)
  stageProjectDirectory(o.stock, o.out)
  uiCopy(o.stock, o.out, true)
  await guides.stageGuides(o.stock, o.out)
  if (guides.stageDescriptions) await guides.stageDescriptions(o.stock, o.out)
  for (const [kind, c] of Object.entries(configuration)) {
    await adaptVoiceCopy(sNs, tNs, kind, c.bundle)
    const rel = path.join(c.bundle, 'cordis.patch.yml')
    fs.writeFileSync(path.join(tNs, rel), voiceDefaults(kind, fs.readFileSync(path.join(sNs, rel))))
  }
  if (media) await media.stageMediaChoice(sNs, tNs)
  const renderings = []
  for (const file of new Set([...before.keys(), ...walk(tNs)])) {
    const h = before.get(file) ?? null
    const now = sha(fs.readFileSync(file))
    if (now !== h) renderings.push({ path: path.relative(path.join(o.out, 'node_modules'), file).replaceAll('\\', '/'), stock: h, ag: now })
  }
  let staged = null
  if (o.stage) {
    staged = new Map()
    for (const r of renderings) {
      const f = path.join(o.stage, 'node_modules', ...r.path.split('/'))
      staged.set(r.path, fs.existsSync(f) ? sha(fs.readFileSync(f)) : null)
    }
  }
  const policy = defaultPolicy(o.target)
  // Check the marker and derivation rules too, including files that have no agSha (voice and presets).
  // This works for the other platform's text output without claiming an audit of its native install.
  const tree = (root, key) => new Tree({ nodeModules: path.join(root, 'node_modules') }, {
    files: new Map(renderings.filter(r => r[key]).map(r => [r.path, { sha: r[key] }]))
  })
  const checked = verifyMods({ ...policy, mods: policy.mods.filter(m => m.group !== 'cua') }, tree(o.out, 'ag'), tree(o.stock, 'stock'))
  const { rows, problems } = compareRenderings(policy, renderings, staged, checked.findings)
  for (const r of rows) process.stdout.write((r.id ?? r.path) + '  ' + r.status + (r.stage ? '  stage ' + r.stage : '') + '\n')
  process.stdout.write('repin: ' + renderings.length + ' renderings for ' + o.target + ', ' + problems + ' to review\n')
  if (o.json) fs.writeFileSync(o.json, JSON.stringify({ target: o.target, renderings: renderings.length, problems, rows }, null, 1) + '\n', { flag: 'wx' })
  return problems ? 1 : 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
