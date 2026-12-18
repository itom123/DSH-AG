#!/usr/bin/env node
// dsh-parity.mjs: audit an AG Desktop runtime against the stock DeepSeek Harness (DSH) install it was built from.
// A development check for desktop/; it is never packaged into the app. Usage and maintenance: README.md here.
//
// Dependency-free (node: built-ins only), read-only and offline. It never writes inside the trees it audits
// (--json / --write-baseline paths there are refused), never reads user profiles or credentials, and never takes
// its expectations from the build: they live in policy.mjs, which is cross-checked against the build scripts when
// --desktop is given. Code from the audited trees runs only with --probe, in permission-restricted child processes.
//
// What it answers, with a status for every check (PASS / FAIL / WARN / NOT-RUN / N/A / WAIVED):
//   * which pinned engine and official feature packages were removed, added, upgraded or altered;
//   * whether every deliberate AG client-side modification is present, is exactly the reviewed rendering, and
//     derives from the stock bytes it was written against (and nothing else changed);
//   * whether the AG registration overlay is exactly the reviewed one and still hits rows that exist upstream;
//   * whether the AG adapters still import only names the engine still exports, mount only the reviewed plugins in
//     the reviewed order, and hook or emit only engine events the shipped engine still names;
//   * whether the runtime is stale against the desktop sources, and whether the stamp covers its inputs.
// Every check carries its proof level: "inventory" (files/versions/hashes), "static" (parsed declarations and
// receipts) or "functional" (code actually loaded; opt-in --probe). A PASS on inventory/static is NOT proof that
// features work: the report says so explicitly.
//
// Exit codes: 0 PASS, 1 FAIL, 2 usage/input error, 3 INCOMPLETE (a required check could not run), 4 internal error.
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { builtinModules } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defaultPolicy, policyPins, stagingRules, POLICY_SCHEMA, CUA_WIN_HELPER } from './policy.mjs'
export { defaultPolicy, policyPins, stagingRules, POLICY_SCHEMA }
import { checkOfficialInventory } from './inventory.mjs'

export const TOOL = Object.freeze({
  name: 'dsh-parity',
  version: '1.3.0',
  report: 'dsh-parity-report/1',
  baseline: 'dsh-parity-baseline/1'
})
const SELF = fileURLToPath(import.meta.url)
const POLICY_FILE = path.join(path.dirname(SELF), 'policy.mjs')
export const TARGETS = Object.freeze(['win32-x64', 'darwin-arm64'])

// ════════════════════════════════════════════════════════════════════════════
// 1. Utilities
// ════════════════════════════════════════════════════════════════════════════
export class UsageError extends Error {
  constructor(message, extra) {
    super(message)
    this.name = 'UsageError'
    this.extra = extra
  }
}
export const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
export const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex')
export function sha256File(file) {
  const hash = crypto.createHash('sha256')
  const buf = Buffer.allocUnsafe(1 << 20)
  const fd = fs.openSync(file, 'r')
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null)
      if (!n) break
      hash.update(buf.subarray(0, n))
    }
  } finally {
    fs.closeSync(fd)
  }
  return hash.digest('hex')
}
export const posix = p => p.split(path.sep).join('/')
export const isHex64 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export const readText = file => fs.readFileSync(file, 'utf8').replace(/^﻿/, '')
/** Exactly what the desktop build reads (BOM kept): used wherever a hash must reproduce the build's. */
export const readRaw = file => fs.readFileSync(file, 'utf8')
export const readJson = file => JSON.parse(readText(file))
export const exists = file => {
  try {
    fs.statSync(file)
    return true
  } catch {
    return false
  }
}
export const isFile = file => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}
export const isDir = file => {
  try {
    return fs.statSync(file).isDirectory()
  } catch {
    return false
  }
}
export function stable(value) {
  const norm = v =>
    Array.isArray(v)
      ? v.map(norm)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort(cmp)
              .map(k => [k, norm(v[k])])
          )
        : v
  return JSON.stringify(norm(value))
}
export function fmtBytes(n) {
  if (n < 1024) return n + ' B'
  const u = ['KiB', 'MiB', 'GiB']
  let i = -1
  do {
    n /= 1024
    i++
  } while (n >= 1024 && i < u.length - 1)
  return n.toFixed(n >= 100 ? 0 : 1) + ' ' + u[i]
}
export const sortedKeys = o => Object.keys(o).sort(cmp)
export function setDiff(a, b) {
  const out = []
  for (const x of a) if (!b.has(x)) out.push(x)
  return out.sort(cmp)
}
const REGEX_ESCAPE = /[.*+?^${}()|[\]\\]/g
export const reEscape = s => s.replace(REGEX_ESCAPE, '\\$&')
// glob subset used by npm "files" and exports patterns: ** and * (no brace/ext globs)
export function globToRegExp(glob) {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else re += reEscape(c)
  }
  return new RegExp('^' + re + '$')
}
export const hostTarget = () => process.platform + '-' + process.arch

/** Resolve `p` through every symlink or junction that exists, and keep the part that does not exist yet as written. */
function realish(p) {
  let abs = path.resolve(p)
  const tail = []
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(abs), ...tail.reverse())
    } catch {
      const parent = path.dirname(abs)
      if (parent === abs) return path.resolve(p)
      tail.push(path.basename(abs))
      abs = parent
    }
  }
}
/** True when `file` is `dir` or lies inside it. Links are resolved; the comparison ignores case where the file system does. */
export function isInside(file, dir) {
  const fold = s => (process.platform === 'win32' || process.platform === 'darwin' ? s.toLowerCase() : s)
  const rel = path.relative(fold(realish(dir)), fold(realish(file)))
  return !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
}

// ════════════════════════════════════════════════════════════════════════════
// 2. Report model: statuses, findings, verdicts, waivers
// ════════════════════════════════════════════════════════════════════════════
export const STATUS = Object.freeze(['PASS', 'FAIL', 'WARN', 'NOT-RUN', 'N/A', 'WAIVED'])
export const EXIT = Object.freeze({ PASS: 0, FAIL: 1, USAGE: 2, INCOMPLETE: 3, INTERNAL: 4 })

export function finding(severity, code, subject, message, extra) {
  return { severity, code, subject, message, ...(extra ?? {}) }
}
export const fail = (code, subject, message, extra) => finding('FAIL', code, subject, message, extra)
export const warn = (code, subject, message, extra) => finding('WARN', code, subject, message, extra)
export const info = (code, subject, message, extra) => finding('INFO', code, subject, message, extra)

export class Report {
  constructor({ waive = [], strict = false, maxFindings = 200 } = {}) {
    this.checks = []
    this.strict = strict
    this.maxFindings = maxFindings
    this.waive = new Set(waive)
    this.usedWaivers = new Set()
    this.repins = new Map()
    this.pending = new Map()
  }
  /** Record a finished check. `res` is {findings, summary, counts} or {status:'NOT-RUN'|'N/A', reason}. */
  add(meta, res) {
    const findings = (res.findings ?? []).map(f => ({ ...f }))
    for (const f of findings) {
      const whole = this.waive.has(meta.id)
      const part = this.waive.has(meta.id + ':' + f.code)
      if ((whole || part) && f.severity !== 'INFO') {
        f.waived = true
        this.usedWaivers.add(whole ? meta.id : meta.id + ':' + f.code)
      }
    }
    const live = findings.filter(f => !f.waived)
    for (const f of findings) {
      if (f.repin) {
        const key = stable(f.repin)
        if (!this.repins.has(key)) this.repins.set(key, { ...f.repin, check: meta.id, code: f.code, subjects: [] })
        this.repins.get(key).subjects.push(String(f.subject))
      }
      if (f.pending) this.pending.set(f.pending, (this.pending.get(f.pending) ?? 0) + 1)
    }
    let status = res.status
    if (!status) {
      if (live.some(f => f.severity === 'FAIL')) status = 'FAIL'
      else if (live.some(f => f.severity === 'WARN')) status = 'WARN'
      else status = findings.some(f => f.waived) ? 'WAIVED' : 'PASS'
    } else if ((status === 'NOT-RUN' || status === 'FAIL' || status === 'WARN') && this.waive.has(meta.id)) {
      this.usedWaivers.add(meta.id)
      status = 'WAIVED'
    }
    const total = findings.length
    const check = {
      id: meta.id,
      title: meta.title,
      group: meta.group ?? '',
      proof: meta.proof ?? 'inventory',
      required: meta.required !== false,
      status,
      summary: res.summary ?? '',
      ...(res.reason ? { reason: res.reason } : {}),
      ...(res.internal ? { internalError: true } : {}),
      ...(res.counts ? { counts: res.counts } : {}),
      findingsTotal: total,
      findings: findings
        .sort((a, b) => sevRank(a) - sevRank(b) || cmp(a.code, b.code) || cmp(String(a.subject), String(b.subject)))
        .slice(0, this.maxFindings)
    }
    if (total > this.maxFindings) check.findingsTruncated = total - this.maxFindings
    this.checks.push(check)
    return check
  }
  summary() {
    const counts = Object.fromEntries(STATUS.map(s => [s, 0]))
    for (const c of this.checks) counts[c.status]++
    const eff = c => (this.strict && c.status === 'WARN' ? 'FAIL' : c.status)
    const failed = this.checks.filter(c => eff(c) === 'FAIL')
    const notRun = this.checks.filter(c => c.status === 'NOT-RUN' && c.required)
    const internal = this.checks.some(c => c.internalError)
    let verdict = 'PASS'
    if (failed.length) verdict = 'FAIL'
    else if (notRun.length) verdict = 'INCOMPLETE'
    const exitCode = internal ? EXIT.INTERNAL : failed.length ? EXIT.FAIL : notRun.length ? EXIT.INCOMPLETE : EXIT.PASS
    // Claim per proof level. Waived checks are not proven, so a level that relies on one is never a clean PASS.
    const level = proof => {
      const cs = this.checks.filter(c => c.proof === proof && c.status !== 'N/A')
      if (!cs.length) return 'NONE'
      if (cs.some(c => eff(c) === 'FAIL')) return 'FAIL'
      if (cs.some(c => c.status === 'NOT-RUN' && c.required)) return 'INCOMPLETE'
      if (cs.every(c => c.status === 'NOT-RUN')) return 'NOT-RUN'
      if (cs.some(c => c.status === 'WAIVED')) return 'PASS-WITH-WAIVERS'
      return 'PASS'
    }
    return {
      verdict,
      exitCode,
      clean: verdict === 'PASS' && !internal && !this.checks.some(c => c.status === 'WAIVED'),
      counts,
      failedChecks: failed.map(c => c.id),
      warnedChecks: this.checks.filter(c => c.status === 'WARN').map(c => c.id),
      notRunChecks: this.checks.filter(c => c.status === 'NOT-RUN').map(c => ({ id: c.id, required: c.required, reason: c.reason ?? '' })),
      naChecks: this.checks.filter(c => c.status === 'N/A').map(c => ({ id: c.id, reason: c.reason ?? '' })),
      waivedChecks: this.checks.filter(c => c.status === 'WAIVED').map(c => c.id),
      unusedWaivers: [...this.waive].filter(w => !this.usedWaivers.has(w)).sort(cmp),
      claims: { inventory: level('inventory'), static: level('static'), functional: level('functional') },
      // The three proof levels, kept apart: what each one claims and which checks carry it.
      levels: Object.fromEntries(
        ['inventory', 'static', 'functional'].map(proof => {
          const cs = this.checks.filter(c => c.proof === proof)
          const ids = st => cs.filter(c => (st === 'FAIL' ? eff(c) === 'FAIL' : c.status === st)).map(c => c.id)
          return [proof, { claim: level(proof), checks: cs.map(c => c.id), failed: ids('FAIL'), warned: ids('WARN'), notRun: ids('NOT-RUN'), waived: ids('WAIVED'), na: ids('N/A') }]
        })
      ),
      // Proposed policy updates carried by findings. Review the underlying change before applying any of them.
      repins: [...this.repins.values()],
      pendingObserved: Object.fromEntries([...this.pending].sort((a, b) => cmp(a[0], b[0]))),
      proofStatement: proofStatement(level('inventory'), level('static'), level('functional'))
    }
  }
}
const sevRank = f => (f.severity === 'FAIL' ? 0 : f.severity === 'WARN' ? 1 : 2)
function proofStatement(inv, sta, fun) {
  let base =
    'Inventory proof (files, versions, hashes) is ' + inv + '; static proof (parsed declarations, receipts, import contracts) is ' + sta + '. '
  if (inv === 'PASS-WITH-WAIVERS' || sta === 'PASS-WITH-WAIVERS') base += 'Waived checks are listed under waivedChecks and are NOT proven. '
  if (fun === 'PASS')
    return base + 'Load-level functional probe passed: modules import under the AG runtime. That is still NOT proof that plugins register, run or behave correctly.'
  if (fun === 'FAIL') return base + 'The functional probe FAILED: at least one module does not load under the AG runtime.'
  return (
    base +
    'No functional proof was produced (--probe not run or not possible): a PASS here does not show that any feature works, only that the shipped files match what the policy and the stock tree say they should be.'
  )
}

// ════════════════════════════════════════════════════════════════════════════
// 3. Layout resolution (explicit paths only; no hardcoded locations)
// ════════════════════════════════════════════════════════════════════════════
const MARKER = '@deepseek-ai/dsh/package.json'
const LAYOUT_PATTERNS = [
  ['', 'path is itself a node_modules directory'],
  ['node_modules', 'runtime root / stock install root'],
  ['resources/runtime/node_modules', 'Windows app directory'],
  ['Contents/Resources/runtime/node_modules', 'macOS .app bundle'],
  ['runtime/node_modules', 'resources directory'],
  ['resources/app/node_modules', 'unpacked Electron resources/app'],
  ['lib/node_modules', 'npm global prefix (unix layout)']
]
const CHILD_PATTERNS = [
  ['resources/runtime/node_modules', 'Windows app directory one level down'],
  ['Contents/Resources/runtime/node_modules', 'macOS .app bundle one level down']
]
function listDirs(dir, cap = 200) {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter(e => e.isDirectory())
      .map(e => e.name)
      .sort(cmp)
      .slice(0, cap)
  } catch {
    return []
  }
}
/** Resolve a user-supplied path to exactly one node_modules directory that holds the engine. */
export function resolveLayout(input, role = 'tree') {
  if (!input) throw new UsageError('--' + role + ' needs a path')
  const abs = path.resolve(input)
  if (!exists(abs)) throw new UsageError('--' + role + ': path does not exist', { probes: [] })
  if (isFile(abs))
    throw new UsageError(
      '--' + role + ': a file was given (' + path.basename(abs) + '). Pass a directory. .asar archives are not read: extract them first (npx @electron/asar extract).'
    )
  const probes = []
  const found = new Map()
  const tryDir = (rel, why, base = abs) => {
    const nm = rel ? path.join(base, ...rel.split('/')) : base
    const ok = isFile(path.join(nm, ...MARKER.split('/')))
    probes.push({ candidate: posix(path.relative(abs, nm)) || '.', why, found: ok })
    if (ok) {
      let key = nm
      try {
        key = fs.realpathSync(nm)
      } catch {
        /* keep */
      }
      if (!found.has(key)) found.set(key, { nodeModules: nm, via: why })
    }
  }
  for (const [rel, why] of LAYOUT_PATTERNS) tryDir(rel, why)
  if (found.size === 0) {
    for (const child of listDirs(abs)) {
      for (const [rel, why] of CHILD_PATTERNS) tryDir(child + '/' + rel, why)
      for (const grand of listDirs(path.join(abs, child), 50))
        for (const [rel, why] of CHILD_PATTERNS) tryDir(child + '/' + grand + '/' + rel, why + ' (two levels)')
    }
  }
  if (found.size === 0)
    throw new UsageError('--' + role + ': no DSH install found (looked for ' + MARKER + ' under the path)', { probes: probes.slice(0, 40) })
  if (found.size > 1)
    throw new UsageError('--' + role + ': ambiguous, ' + found.size + ' installs match; pass a more specific path', {
      matches: [...found.values()].map(f => posix(path.relative(abs, f.nodeModules)))
    })
  const only = [...found.values()][0]
  return { role, input: abs, nodeModules: only.nodeModules, runtimeRoot: path.dirname(only.nodeModules), via: only.via, probes }
}

function machoOrPe(file) {
  let fd
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(4096)
    const n = fs.readSync(fd, head, 0, head.length, 0)
    if (n >= 64 && head[0] === 0x4d && head[1] === 0x5a) {
      const pe = head.readUInt32LE(0x3c)
      if (pe + 6 <= n && head.toString('latin1', pe, pe + 4) === 'PE\0\0') {
        const m = head.readUInt16LE(pe + 4)
        return m === 0x8664 ? 'win32-x64' : m === 0xaa64 ? 'win32-arm64' : 'win32-other'
      }
    }
    if (n >= 8 && head.readUInt32LE(0) === 0xfeedfacf) {
      const cpu = head.readUInt32LE(4)
      return cpu === 0x0100000c ? 'darwin-arm64' : cpu === 0x01000007 ? 'darwin-x64' : 'darwin-other'
    }
    if (n >= 4 && head.readUInt32BE(0) === 0xcafebabe) return 'darwin-universal'
    return null
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}
/** Infer win32-x64 / darwin-arm64 from the runtime's own files. Returns {target, source} or null. */
export function detectTarget(runtimeRoot) {
  const rt = path.join(runtimeRoot, 'primary-runtime', 'runtime.json')
  if (isFile(rt)) {
    try {
      const j = readJson(rt)
      const t = j.platform + '-' + j.arch
      if (TARGETS.includes(t)) return { target: t, source: 'primary-runtime/runtime.json platform+arch' }
    } catch {
      /* fall through */
    }
  }
  for (const n of ['node.exe', 'node']) {
    const f = path.join(runtimeRoot, n)
    if (isFile(f)) {
      const t = machoOrPe(f)
      if (TARGETS.includes(t)) return { target: t, source: n + ' executable header' }
    }
  }
  return null
}

// ════════════════════════════════════════════════════════════════════════════
// 4. Staging rules: stagingRules(target) in policy.mjs restates what runtime.mjs selected() leaves out.
// ════════════════════════════════════════════════════════════════════════════
export function compileRules(rules) {
  return rules.map(r => ({ ...r, rx: r.rx ?? new RegExp(r.re, r.flags ?? '') }))
}
/** Return the id of the first rule excluding `rel` (relative to node_modules), or null.
 *  isDirHint: true / false / null (unknown, e.g. a declared path). */
export function excludedBy(rules, rel, isDirHint, lastOnly = false) {
  const segs = rel.split('/')
  for (const r of rules) {
    if (r.kind === 'path') {
      for (let i = lastOnly ? segs.length : 1; i <= segs.length; i++) {
        const dirLike = i < segs.length ? true : isDirHint
        if (r.dirOnly && dirLike === false) continue
        if (r.rx.test(segs.slice(0, i).join('/'))) return r.id
      }
    } else if (r.kind === 'dirname') {
      for (let i = lastOnly ? segs.length - 1 : 0; i < segs.length; i++) {
        const dirLike = i < segs.length - 1 ? true : isDirHint
        if (dirLike !== false && r.rx.test(segs[i])) return r.id
      }
    } else if (r.kind === 'basename') {
      if (isDirHint !== true && r.rx.test(segs[segs.length - 1])) return r.id
    }
  }
  return null
}

// ════════════════════════════════════════════════════════════════════════════
// 5. Tree index: walk + hash + package roots (sequential, bounded, symlinks recorded not followed)
// ════════════════════════════════════════════════════════════════════════════
const PKG_DIR = /^(?:(?:.*\/)?node_modules\/)?(@[^/]+\/[^/]+|[^@/][^/]*)$/
/**
 * Index `nm` (a node_modules directory). `rules` prune the walk (stock side); pass [] for the AG side.
 * hashLimit: bytes; files larger than this are compared by size only (and reported as such). 0 = hash all.
 */
export function indexTree(nm, { rules = [], hashLimit = 0, label = 'tree', log } = {}) {
  const files = new Map()
  const dirs = new Set()
  const links = new Map()
  const others = []
  const unreadable = []
  const excluded = new Map()
  let bytes = 0
  let hashedBytes = 0
  let sizeOnly = 0
  const bump = (rule, n, b) => {
    const e = excluded.get(rule) ?? { entries: 0, bytes: 0 }
    e.entries += n
    e.bytes += b
    excluded.set(rule, e)
  }
  const countTree = (abs, rule) => {
    const stack = [abs]
    let n = 0
    let b = 0
    while (stack.length) {
      const d = stack.pop()
      let ents
      try {
        ents = fs.readdirSync(d, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of ents) {
        const p = path.join(d, e.name)
        if (e.isDirectory() && !e.isSymbolicLink()) stack.push(p)
        else {
          n++
          try {
            b += fs.lstatSync(p).size
          } catch {
            /* unreadable counts as zero bytes but still counts as an entry */
          }
        }
      }
    }
    bump(rule, n, b)
  }
  const walk = (absDir, rel) => {
    let ents
    try {
      ents = fs.readdirSync(absDir, { withFileTypes: true })
    } catch (e) {
      unreadable.push({ rel: rel || '.', code: e.code ?? 'ERR' })
      return
    }
    ents.sort((a, b) => cmp(a.name, b.name))
    for (const e of ents) {
      const r = rel ? rel + '/' + e.name : e.name
      const abs = path.join(absDir, e.name)
      const link = e.isSymbolicLink()
      const dir = !link && e.isDirectory()
      const rule = rules.length ? excludedBy(rules, r, dir, true) : null
      if (rule) {
        if (dir) countTree(abs, rule)
        else {
          let b = 0
          try {
            b = fs.lstatSync(abs).size
          } catch {
            /* ignore */
          }
          bump(rule, 1, b)
        }
        continue
      }
      if (link) {
        let target = '?'
        try {
          target = fs.readlinkSync(abs)
        } catch {
          /* keep */
        }
        links.set(r, target)
      } else if (dir) {
        dirs.add(r)
        walk(abs, r)
      } else if (e.isFile()) {
        let size = 0
        try {
          size = fs.lstatSync(abs).size
        } catch (err) {
          files.set(r, { size: 0, sha: null, err: err.code ?? 'ERR' })
          unreadable.push({ rel: r, code: err.code ?? 'ERR' })
          continue
        }
        bytes += size
        const rec = { size, sha: null }
        if (hashLimit && size > hashLimit) {
          rec.sizeOnly = true
          sizeOnly++
        } else {
          try {
            rec.sha = sha256File(abs)
            hashedBytes += size
          } catch (err) {
            rec.err = err.code ?? 'ERR'
            unreadable.push({ rel: r, code: rec.err })
          }
        }
        files.set(r, rec)
      } else others.push(r)
    }
  }
  const t0 = Date.now()
  walk(nm, '')
  log?.(label + ': ' + files.size + ' files, ' + fmtBytes(bytes) + ' in ' + ((Date.now() - t0) / 1000).toFixed(1) + 's')
  const packages = indexPackages(nm, files)
  return { label, root: nm, files, dirs, links, others, unreadable, excluded, bytes, hashedBytes, sizeOnly, packages }
}
/** Package roots = <dir> holding package.json where <dir> is node_modules/<name> or node_modules/@s/<name>. */
export function indexPackages(nm, files) {
  const packages = new Map()
  for (const rel of files.keys()) {
    if (!rel.endsWith('/package.json')) continue
    const dir = rel.slice(0, -'/package.json'.length)
    if (!PKG_DIR.test(dir)) continue
    let pj = null
    let parseError = null
    try {
      pj = readJson(path.join(nm, ...rel.split('/')))
    } catch (e) {
      parseError = e.code ?? e.name
    }
    packages.set(dir, {
      dir,
      name: pj?.name ?? dir.replace(/^.*node_modules\//, ''),
      version: typeof pj?.version === 'string' ? pj.version : null,
      pj,
      parseError,
      bundled: null
    })
  }
  // A package sitting in <something>/node_modules where <something> is not itself a package root (e.g.
  // pnpm/dist/node_modules/abbrev) is vendored inside the outer package's own files: it is not a lockfile
  // dependency, so closure checks skip it, while version and content comparisons still cover it.
  for (const [dir, p] of packages) {
    const i = dir.lastIndexOf('/node_modules/')
    if (i < 0) continue
    const parent = dir.slice(0, i)
    if (packages.has(parent)) continue
    const segs = parent.split('/')
    for (let n = segs.length - 1; n >= 1; n--) {
      const cand = segs.slice(0, n).join('/')
      if (packages.has(cand)) {
        p.bundled = cand
        break
      }
    }
    p.bundled ??= '(unknown)'
  }
  return packages
}
/** Map file rel -> owning package dir (nearest package root). */
export function ownerOf(packages, rel) {
  const segs = rel.split('/')
  for (let i = segs.length - 1; i >= 1; i--) {
    const dir = segs.slice(0, i).join('/')
    if (packages.has(dir)) return dir
  }
  return null
}

// ════════════════════════════════════════════════════════════════════════════
// 6. POLICY: policy.mjs holds the reviewed description of what AG changes on top of stock DSH (data only).
//    --desktop cross-checks it against the build scripts (PN-005, PN-007); it is never read from the build.
// ════════════════════════════════════════════════════════════════════════════
const NS = '@deepseek-ai/'

// ════════════════════════════════════════════════════════════════════════════
// 7. Tree access + file classification (stock vs AG)
// ════════════════════════════════════════════════════════════════════════════
/** Read-only view over an indexed node_modules directory. */
export class Tree {
  constructor(layout, idx) {
    this.layout = layout
    this.idx = idx
    this.nm = layout.nodeModules
    this.cache = new Map()
  }
  has(rel) {
    return this.idx.files.has(rel)
  }
  sha(rel) {
    return this.idx.files.get(rel)?.sha ?? null
  }
  buf(rel) {
    if (!this.cache.has(rel)) this.cache.set(rel, fs.readFileSync(path.join(this.nm, ...rel.split('/'))))
    return this.cache.get(rel)
  }
  text(rel) {
    return this.buf(rel).toString('utf8').replace(/^﻿/, '')
  }
  json(rel) {
    return JSON.parse(this.text(rel))
  }
  pkg(dir) {
    return this.idx.packages.get(dir) ?? null
  }
}

/** Partition every path of both trees. `rules` are the compiled staging rules; policy supplies mods/additions. */
export function classifyTrees(stock, ag, policy, rules) {
  const modPaths = new Map(policy.mods.map(m => [m.path, m]))
  const adds = policy.additions.map(a => ({ ...a, rx: new RegExp(a.re) }))
  const out = {
    identical: 0,
    missing: [],
    changedExpected: [],
    changedUnexpected: [],
    reverted: [],
    addedExpected: [],
    addedUnexpected: [],
    leaks: [],
    sizeOnlyEqual: [],
    stockOnlyLinks: [...(stock?.idx.links.keys() ?? [])],
    excluded: stock ? Object.fromEntries([...stock.idx.excluded].sort((a, b) => cmp(a[0], b[0]))) : null
  }
  for (const rel of ag.idx.files.keys()) {
    const rule = rules.length ? excludedBy(rules, rel, false) : null
    if (rule) out.leaks.push({ rel, rule })
  }
  if (!stock) return out
  for (const [rel, s] of stock.idx.files) {
    const a = ag.idx.files.get(rel)
    if (!a) {
      out.missing.push(rel)
      continue
    }
    const bothHashed = s.sha && a.sha
    const equal = s.size === a.size && (bothHashed ? s.sha === a.sha : true)
    if (equal && !bothHashed) out.sizeOnlyEqual.push(rel)
    const mod = modPaths.get(rel)
    if (equal) {
      if (mod && mod.expect === 'modified') out.reverted.push(rel)
      else out.identical++
    } else (mod ? out.changedExpected : out.changedUnexpected).push(rel)
  }
  const leakSet = new Set(out.leaks.map(l => l.rel))
  for (const rel of ag.idx.files.keys()) {
    if (stock.has(rel) || leakSet.has(rel)) continue
    ;(adds.some(a => a.rx.test(rel)) ? out.addedExpected : out.addedUnexpected).push(rel)
  }
  for (const k of ['missing', 'changedExpected', 'changedUnexpected', 'reverted', 'addedExpected', 'addedUnexpected', 'sizeOnlyEqual']) out[k].sort(cmp)
  return out
}

// ════════════════════════════════════════════════════════════════════════════
// 8. Modification receipts: does each deliberate AG change exist, intact, and derive from the pinned stock?
// ════════════════════════════════════════════════════════════════════════════
const PREVIEW_BLOCK = /^!\[[^\r\n]*\]\(preview(?:\.zh)?\.svg\)\s*(?=\n|$)/
const COMPACTION_LINE = "                name: '@deepseek-ai/dsh-compaction-basic'\n"
function deriveCuaConfig(stockText, serviced) {
  let text = stockText.replaceAll('11.0.0.0', '11.0.0.1')
  for (const name of serviced) {
    if (text.includes('name="' + name + '"')) continue
    text = text.replace(
      '</runtime>',
      '<assemblyBinding xmlns="urn:schemas-microsoft-com:asm.v1"><dependentAssembly>' +
        '<assemblyIdentity name="' +
        name +
        '" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" />' +
        '<bindingRedirect oldVersion="0.0.0.0-11.0.0.1" newVersion="11.0.0.1" />' +
        '</dependentAssembly></assemblyBinding>\n  </runtime>'
    )
  }
  return text
}
function deriveVoiceYaml(kind, original, target) {
  if (kind === 'output')
    return original.replace('defaultProvider: deepseek-tts', target === 'darwin-arm64' ? 'defaultProvider: ag-mac-speech' : 'defaultProvider: ag-windows-speech')
  return original
    .replace('defaultProvider: auto', 'defaultProvider: sensevoice-local')
    .replace('[deepseek-asr, sensevoice-local]', '[sensevoice-local]')
    .replace("dataRoot: !!js dshHomePath('speech-to-text', 'sensevoice')", "dataRoot: !!js process.env.DSH_AG_SPEECH_ROOT ?? dshHomePath('speech-to-text', 'sensevoice')")
}
const dirOf = rel => rel.slice(0, rel.lastIndexOf('/') + 1)

/** Verifier registry: (mod, ag:Tree, stock:Tree|null, policy) -> findings[] (stock-only parts are skipped when stock is null). */
const VERIFY = {
  markers(m, ag, stock) {
    const out = []
    const text = ag.text(m.path)
    for (const frag of m.retained ?? []) {
      if (text.split(frag).length !== 2 || (stock && stock.text(m.path).split(frag).length !== 2))
        out.push(fail('MOD-RETAINED', m.id, 'expected exactly one occurrence in each file of ' + JSON.stringify(frag)))
    }
    for (const frag of m.has ?? []) if (!text.includes(frag)) out.push(fail('MOD-MARKER-MISSING', m.id, 'AG file lacks marker ' + JSON.stringify(frag.slice(0, 90))))
    for (const frag of m.gone ?? []) if (text.includes(frag)) out.push(fail('MOD-ORIGINAL-PRESENT', m.id, 'AG file still contains replaced upstream text ' + JSON.stringify(frag.slice(0, 90))))
    // Retired AG hooks are absent from stock too. Treating them as replaced stock would be vacuous.
    for (const frag of m.forbidden ?? []) if (text.includes(frag))
      out.push(fail('MOD-FORBIDDEN', m.id, 'AG file contains a retired hook ' + JSON.stringify(frag)))
    // A marker shows the change only if it tells the two files apart (README, "Re-pinning after an intended change").
    if (stock) {
      const original = stock.text(m.path)
      for (const frag of m.has ?? []) if (original.includes(frag)) out.push(fail('MOD-MARKER-WEAK', m.id, 'marker ' + JSON.stringify(frag.slice(0, 90)) + ' also occurs in the stock file, so it does not show the modification'))
      for (const frag of m.gone ?? []) if (!original.includes(frag)) out.push(fail('MOD-MARKER-VACUOUS', m.id, 'removed-text marker ' + JSON.stringify(frag.slice(0, 90)) + ' never occurs in the stock file, so its absence shows nothing'))
      if (m.exactReplacements || m.group === 'description') {
        // The denied list uses the same labels as saved permissions. A global text
        // replacement can leave all required locale markers while changing that list.
        let expected = original
        let precise = m.gone.length > 0 && m.gone.length === m.has.length &&
          (m.group !== 'description' || m.gone.length === 1)
        for (const [i, before] of m.gone.entries()) {
          if (original.split(before).length !== 2 || expected.split(before).length !== 2) precise = false
          expected = expected.replace(before, () => m.has[i])
        }
        if (!precise || expected !== text)
          out.push(fail('MOD-DERIVATION', m.id, 'expected only the reviewed one-time replacements of upstream text'))
      }
    }
    return out
  },
  'preset-compaction'(m, ag, stock, policy) {
    const out = []
    const text = ag.text(m.path)
    const insert = '                config: ' + JSON.stringify(policy.compaction) + '\n'
    const count = text.split(COMPACTION_LINE + insert).length - 1
    if (count !== 1) out.push(fail('MOD-PRESET-INSERT', m.id, 'expected exactly one compaction config line after the compaction-basic row, found ' + count))
    if (stock) {
      const original = stock.text(m.path)
      if (original.split(COMPACTION_LINE).length !== 2) out.push(fail('MOD-STOCK-SHAPE', m.id, 'stock preset no longer has exactly one compaction-basic row'))
      else if (original.replace(COMPACTION_LINE, COMPACTION_LINE + insert) !== text)
        out.push(fail('MOD-DERIVATION', m.id, 'AG preset is not stock + the single compaction config line (other bytes changed)'))
    }
    return out
  },
  'voice-yaml'(m, ag, stock, policy) {
    const out = []
    const text = ag.text(m.path)
    const target = policy.target
    if (m.kind === 'output') {
      const want = target === 'darwin-arm64' ? 'defaultProvider: ag-mac-speech' : 'defaultProvider: ag-windows-speech'
      if (!text.includes(want)) out.push(fail('MOD-MARKER-MISSING', m.id, 'AG default speech provider is not ' + want))
      if (text.includes('defaultProvider: deepseek-tts')) out.push(fail('MOD-ORIGINAL-PRESENT', m.id, 'cloud default defaultProvider: deepseek-tts is still set'))
    } else {
      if (!text.includes('defaultProvider: sensevoice-local')) out.push(fail('MOD-MARKER-MISSING', m.id, 'speech-to-text default is not the local provider'))
      if (/defaultProvider:\s*auto\b/.test(text)) out.push(fail('MOD-ORIGINAL-PRESENT', m.id, 'defaultProvider: auto (may select cloud) is still set'))
      if (text.includes('[deepseek-asr, sensevoice-local]')) out.push(fail('MOD-ORIGINAL-PRESENT', m.id, 'cloud ASR is still in the provider list'))
      if (!text.includes('process.env.DSH_AG_SPEECH_ROOT ?? dshHomePath')) out.push(fail('MOD-MARKER-MISSING', m.id, 'AG speech data root override is missing'))
    }
    if (stock && deriveVoiceYaml(m.kind, stock.text(m.path), target) !== text)
      out.push(fail('MOD-DERIVATION', m.id, 'AG bundle YAML is not stock + the AG default replacements'))
    return out
  },
  'voice-locale'(m, ag, stock) {
    const out = []
    const raw = ag.text(m.path)
    let cat
    try {
      cat = JSON.parse(raw)
    } catch {
      return [fail('MOD-PARSE', m.id, 'AG locale file is not valid JSON')]
    }
    if (cat?.meta?.description !== m.expectedDescription) out.push(fail('MOD-MARKER-MISSING', m.id, 'meta.description is not the AG text'))
    if (raw !== JSON.stringify(cat, null, 2) + '\n') out.push(warn('MOD-FORMAT', m.id, 'file is not canonical JSON.stringify(…, 2) + newline'))
    if (stock) {
      const original = stock.json(m.path)
      if (typeof original?.meta?.description !== 'string') out.push(fail('MOD-STOCK-SHAPE', m.id, 'stock locale file has no meta.description'))
      else {
        original.meta.description = m.expectedDescription
        if (JSON.stringify(original, null, 2) + '\n' !== raw) out.push(fail('MOD-DERIVATION', m.id, 'AG locale differs from stock beyond meta.description'))
      }
    }
    return out
  },
  'voice-doc'(m, ag) {
    return ag.text(m.path) === m.expectedText ? [] : [fail('MOD-MARKER-MISSING', m.id, 'AG help text differs from the expected AG copy')]
  },
  guide(m, ag, stock) {
    const out = []
    const text = ag.text(m.path)
    const nl = text.indexOf('\n')
    const first = nl < 0 ? text : text.slice(0, nl)
    const prefix = (m.instructions ?? first) + '\n'
    if (!first.trim() || first.startsWith('![') || !text.startsWith(prefix))
      out.push(fail('MOD-MARKER-MISSING', m.id, 'AG guide is missing its reviewed instructions'))
    if (stock) {
      const original = stock.text(m.path)
      if (!PREVIEW_BLOCK.test(original)) out.push(fail('MOD-STOCK-SHAPE', m.id, 'stock guide no longer starts with the illustration-only preview block'))
      else if (text !== prefix + original.replace(PREVIEW_BLOCK, ''))
        out.push(fail('MOD-DERIVATION', m.id, 'expected the instructions followed by stock with only its preview removed'))
    } else if (/(^|\n)!\[[^\n]*\]\(preview(?:\.zh)?\.svg\)/.test(text.slice(0, prefix.length + 400))) out.push(fail('MOD-ORIGINAL-PRESENT', m.id, 'upstream preview image is still present'))
    return out
  },
  'cua-helper-json'(m, ag, stock) {
    const out = []
    let man
    try {
      man = ag.json(m.path)
    } catch {
      return [fail('MOD-PARSE', m.id, 'AG cua-helper.json is not valid JSON')]
    }
    if (man.distribution !== 'AG_>') out.push(fail('MOD-MARKER-MISSING', m.id, 'distribution is not AG_>'))
    if (man.upstreamManifestSHA256 !== m.stockSha) out.push(fail('MOD-MARKER-MISSING', m.id, 'upstreamManifestSHA256 is not the pinned stock manifest hash'))
    const dir = dirOf(m.path)
    for (const [name, hash] of Object.entries(man.files ?? {})) {
      const actual = ag.sha(dir + name)
      if (!actual) out.push(fail('CUA-FILE-MISSING', m.id, 'manifest lists a file that is not shipped: ' + name))
      else if (actual !== hash) out.push(fail('CUA-FILE-HASH', m.id, 'shipped file does not match the manifest hash: ' + name))
    }
    if (man.files?.[man.executable] !== man.sha256) out.push(fail('CUA-EXECUTABLE', m.id, 'vendor executable hash does not match the manifest'))
    if (Object.keys(man.files ?? {}).some(n => n.endsWith('.pdb'))) out.push(fail('MOD-ORIGINAL-PRESENT', m.id, 'manifest still lists debug symbols'))
    if (stock) {
      const s = stock.json(m.path)
      const files = {}
      for (const name of Object.keys(s.files ?? {})) if (!name.endsWith('.pdb')) files[name] = ag.sha(dir + name)
      const expected = JSON.stringify({ ...s, files, distribution: 'AG_>', upstreamManifestSHA256: m.stockSha }, null, 2) + '\n'
      if (expected !== ag.text(m.path)) out.push(fail('MOD-DERIVATION', m.id, 'AG manifest is not the stock manifest + AG file hashes + distribution marker'))
      for (const [name, hash] of Object.entries(s.files ?? {}))
        if (!name.endsWith('.pdb') && stock.sha(dir + name) && stock.sha(dir + name) !== hash) out.push(fail('CUA-STOCK-HASH', m.id, 'stock file does not match its own upstream manifest: ' + name))
    }
    return out
  },
  'cua-exe-config'(m, ag, stock) {
    const out = []
    const text = ag.text(m.path)
    if (text.includes('11.0.0.0')) out.push(fail('MOD-ORIGINAL-PRESENT', m.id, 'binding redirects still reference 11.0.0.0'))
    const serviced = m.serviced ?? []
    if (text.split('newVersion="11.0.0.1"').length !== serviced.length + 1) out.push(fail('MOD-MARKER-MISSING', m.id, 'expected exactly ' + serviced.length + ' serviced 11.0.0.1 binding redirects'))
    if (stock && deriveCuaConfig(stock.text(m.path), serviced) !== text) out.push(fail('MOD-DERIVATION', m.id, 'AG config is not stock + the serviced binding redirects'))
    return out
  },
  'ag-pin'(m, ag, stock) {
    const out = []
    if (ag.sha(m.path) !== m.agSha) out.push(fail('MOD-AG-PIN', m.id, 'AG file hash is not the pinned serviced build'))
    if (stock && stock.sha(m.path) === m.agSha) out.push(fail('MOD-REVERTED', m.id, 'stock already equals the serviced build (pin is stale)'))
    return out
  }
}

/** Verify every modification receipt. Returns {findings, stats}. */
export function verifyMods(policy, ag, stock) {
  const findings = []
  const stats = { total: 0, applied: 0, reverted: 0, broken: 0, missing: 0, stockDrift: 0, byGroup: {} }
  for (const m of policy.mods) {
    stats.total++
    const g = (stats.byGroup[m.group] ??= { total: 0, ok: 0 })
    g.total++
    const before = findings.length
    if (!ag.has(m.path)) {
      findings.push(fail('MOD-MISSING', m.id, 'modified file is absent from the AG tree', { path: m.path }))
      stats.missing++
      continue
    }
    if (m.stockSha) {
      const sSha = stock?.sha(m.path)
      if (stock && !stock.has(m.path)) findings.push(fail('MOD-STOCK-MISSING', m.id, 'file is absent from the stock tree', { path: m.path }))
      else if (stock && sSha !== m.stockSha) {
        findings.push(fail('MOD-STOCK-DRIFT', m.id, 'stock bytes differ from the pin this modification was written against (upstream changed)', { expected: m.stockSha, actual: sSha }))
        stats.stockDrift++
      }
      if (ag.sha(m.path) === m.stockSha) {
        findings.push(fail('MOD-REVERTED', m.id, 'AG file is byte-identical to the pinned stock file: the modification is gone', { path: m.path }))
        stats.reverted++
        continue
      }
    } else if (stock && stock.sha(m.path) && stock.sha(m.path) === ag.sha(m.path)) {
      findings.push(fail('MOD-REVERTED', m.id, 'AG file is byte-identical to stock: the modification is gone', { path: m.path }))
      stats.reverted++
      continue
    }
    let more = []
    try {
      if (typeof VERIFY[m.verify] !== 'function') throw new Error('unknown verifier "' + m.verify + '"')
      more = VERIFY[m.verify](m, ag, stock?.has(m.path) ? stock : null, policy)
    } catch (e) {
      more = [fail('MOD-VERIFY-ERROR', m.id, m.verify + ' could not run: ' + (e.code ?? e.message))]
    }
    // The reviewed rendering: markers and derivations prove the intended change is there, the output pin proves
    // nothing else changed. A different rendering under the same stock pin (a changed transform) fails until re-pinned.
    const agNow = ag.sha(m.path)
    if (m.agSha && m.verify !== 'ag-pin' && agNow !== m.agSha) {
      // intact: every marker and derivation held, so the rendering grew or changed beyond them (a changed
      // transform) and a re-pin may be right after review. Otherwise the file is stale or broken: rebuild instead.
      const intact = !more.some(x => x.severity === 'FAIL')
      more.push(
        fail(
          'MOD-AG-PIN',
          m.id,
          intact
            ? 'AG file is not the reviewed rendering although every marker holds (the build transform or its inputs changed since the policy was pinned): review the change, then re-pin agSha'
            : 'AG file is not the reviewed rendering and its markers or derivation fail too: a stale or broken build; rebuild rather than re-pin',
          { expected: m.agSha, actual: agNow, intact, ...(intact ? { repin: { at: 'mods[' + m.id + '].agSha', set: agNow } } : {}) }
        )
      )
    }
    findings.push(...more)
    if (findings.length === before) {
      stats.applied++
      g.ok++
    } else if (more.some(f => f.severity === 'FAIL')) stats.broken++
    else g.ok++
  }
  return { findings, stats }
}

/** Added files the policy expects (animator binaries etc.) and that must be self-consistent. */
export function verifyAdditions(policy, ag) {
  const findings = []
  const stats = {}
  for (const a of policy.additions) {
    const rx = new RegExp(a.re)
    const files = [...ag.idx.files.keys()].filter(r => rx.test(r)).sort(cmp)
    stats[a.id] = files.length
    const dir = a.re.startsWith('^') ? files[0] && dirOf(files[0]) : null
    for (const need of a.required) {
      if (!files.some(f => f.endsWith('/' + need))) findings.push(fail('ADD-MISSING', a.id, 'expected AG-added file is absent: ' + need))
    }
    if (files.length !== a.count) findings.push(fail('ADD-COUNT', a.id, 'expected ' + a.count + ' added files, found ' + files.length, { expected: a.count, actual: files.length }))
    if (a.verify === 'animator-json' && dir) {
      const jsonRel = dir + a.json
      const binRel = dir + a.binary
      if (ag.has(jsonRel) && ag.has(binRel)) {
        try {
          const j = ag.json(jsonRel)
          if (j.sha256 !== ag.sha(binRel)) findings.push(fail('ADD-HASH', a.id, a.json + ' does not match the shipped ' + a.binary, { expected: j.sha256, actual: ag.sha(binRel) }))
        } catch {
          findings.push(fail('ADD-PARSE', a.id, a.json + ' is not valid JSON'))
        }
      }
    }
  }
  return { findings, stats }
}
/** Files that must be byte-identical to stock and carry a known hash. */
export function verifyUnmodified(policy, ag, stock) {
  const findings = []
  const inputs = [...policy.unmodified, ...(policy.runtimeInputs?.stockInputs ?? [])]
  for (const u of inputs) {
    if (!ag.has(u.path)) findings.push(fail('SAME-MISSING', u.id, 'file is absent from the AG tree', { path: u.path }))
    else if (ag.sha(u.path) !== u.sha) findings.push(fail('SAME-HASH', u.id, 'AG file is not the pinned upstream bytes', { expected: u.sha, actual: ag.sha(u.path) }))
    if (stock && !stock.has(u.path)) findings.push(fail('SAME-STOCK-MISSING', u.id, 'file is absent from the stock tree', { path: u.path }))
    else if (stock && stock.sha(u.path) !== u.sha) findings.push(fail('SAME-STOCK-DRIFT', u.id, 'stock file no longer matches the pin', { expected: u.sha, actual: stock.sha(u.path) }))
  }
  return { findings, count: inputs.length }
}

// ════════════════════════════════════════════════════════════════════════════
// 9. Versions, exports maps, pnpm lock (strict parser: unknown shapes throw, never guess)
// ════════════════════════════════════════════════════════════════════════════
function parseSemver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(String(v))
  return m ? { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] } : null
}
/** -1 / 0 / 1; non-semver strings fall back to plain string order. */
export function cmpVersion(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return cmp(String(a), String(b))
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i] < pb.core[i] ? -1 : 1
  if (!pa.pre.length || !pb.pre.length) return pa.pre.length === pb.pre.length ? 0 : pa.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) {
      if (+x !== +y) return +x < +y ? -1 : 1
    } else if (nx) return -1
    else if (ny) return 1
    else if (x !== y) return x < y ? -1 : 1
  }
  return 0
}
const direction = (from, to) => (cmpVersion(to, from) > 0 ? 'upgrade' : 'downgrade')

/** Split a bare specifier into package name and exports subpath ('.' or './x'). */
export function splitSpecifier(spec) {
  const parts = spec.split('/')
  const n = spec.startsWith('@') ? 2 : 1
  const pkg = parts.slice(0, n).join('/')
  const rest = parts.slice(n).join('/')
  return { pkg, subpath: rest ? './' + rest : '.' }
}
/** Static node-style exports resolution. Returns a package-relative path (no ./) or null. */
export function resolveExport(pj, subpath, conds) {
  const exp = pj.exports
  const norm = t => (typeof t === 'string' ? t.replace(/^\.\//, '') : null)
  if (exp === undefined || exp === null) {
    if (subpath === '.') return norm(pj.main ?? 'index.js')
    return norm(subpath)
  }
  const pick = node => {
    if (typeof node === 'string') return node
    if (Array.isArray(node)) {
      for (const n of node) {
        const r = pick(n)
        if (r) return r
      }
      return null
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node))
        if (k === 'default' || conds.includes(k)) {
          const r = pick(v)
          if (r) return r
        }
    }
    return null
  }
  const map = typeof exp === 'string' || Array.isArray(exp) || !Object.keys(exp).every(k => k.startsWith('.')) ? { '.': exp } : exp
  if (Object.hasOwn(map, subpath)) return norm(pick(map[subpath]))
  let best = null
  for (const key of Object.keys(map)) {
    const star = key.indexOf('*')
    if (star < 0) continue
    const pre = key.slice(0, star)
    const post = key.slice(star + 1)
    if (subpath.startsWith(pre) && subpath.endsWith(post) && subpath.length >= key.length - 1 && (!best || pre.length > best.pre.length)) best = { key, pre, post }
  }
  if (!best) return null
  const mid = subpath.slice(best.pre.length, subpath.length - best.post.length)
  const t = pick(map[best.key])
  return t ? norm(t.replaceAll('*', mid)) : null
}
/** Every string target in an exports field, except types/typings conditions. */
export function collectExportTargets(exp) {
  const out = []
  const walkNode = (subpath, node, conds) => {
    if (node === null || node === undefined) return
    if (typeof node === 'string') out.push({ subpath, conds, target: node })
    else if (Array.isArray(node)) for (const n of node) walkNode(subpath, n, conds)
    else if (typeof node === 'object')
      for (const [k, v] of Object.entries(node)) {
        if (k === 'types' || k === 'typings') continue
        walkNode(subpath, v, [...conds, k])
      }
  }
  if (typeof exp === 'string' || Array.isArray(exp)) walkNode('.', exp, [])
  else if (exp && typeof exp === 'object') {
    const keys = Object.keys(exp)
    if (keys.length && keys.every(k => k.startsWith('.'))) for (const k of keys) walkNode(k, exp[k], [])
    else walkNode('.', exp, [])
  }
  return out
}

export class LockParseError extends Error {
  constructor(message, line) {
    super(message + (line ? ' (line ' + line + ')' : ''))
    this.name = 'LockParseError'
  }
}
function lockKv(body, lineNo) {
  if (body[0] === "'" || body[0] === '"') {
    const q = body[0]
    let j = 1
    for (; j < body.length; j++) {
      if (body[j] === q) {
        if (body[j + 1] === q) j++
        else break
      }
    }
    if (body[j + 1] !== ':') throw new LockParseError('quoted key not followed by ":"', lineNo)
    return { key: body.slice(1, j).replaceAll(q + q, q), value: body.slice(j + 2).trim() }
  }
  const m = /^([^:]+?):(?:\s+(.*)|\s*)$/.exec(body)
  if (!m) throw new LockParseError('unparseable line', lineNo)
  return { key: m[1], value: (m[2] ?? '').trim() }
}
/** A whole scalar (quoted or plain) with nothing after it: the key of an explicit "? key" entry. */
function lockScalar(text, lineNo) {
  const t = text.trim()
  if (!t) throw new LockParseError('empty explicit key', lineNo)
  if (t[0] === "'" || t[0] === '"') {
    const q = t[0]
    let j = 1
    for (; j < t.length; j++) {
      if (t[j] === q) {
        if (t[j + 1] === q) j++
        else break
      }
    }
    if (j !== t.length - 1) throw new LockParseError('explicit key has trailing text or is unterminated', lineNo)
    return t.slice(1, j).replaceAll(q + q, q)
  }
  return t
}
const unq = v => (/^'.*'$/.test(v) || /^".*"$/.test(v) ? v.slice(1, -1) : v)
const flow = v => {
  const s = unq(v.trim())
  if (s.startsWith('[')) return s.slice(1, -1).split(',').map(x => unq(x.trim())).filter(Boolean)
  return s ? [s] : []
}
/** Parse pnpm-lock.yaml v9 (only the parts needed; throws LockParseError on anything it cannot place). */
export function parseLock(text) {
  const lines = text.replace(/\r/g, '').split('\n')
  const lock = { lockfileVersion: null, overrides: {}, importers: {}, packages: new Map(), snapshots: new Map(), sections: [] }
  const handled = new Set(['overrides', 'importers', 'packages', 'snapshots'])
  let section = null
  let importer = null
  let group = null
  let depName = null
  let pkgKey = null
  let snapKey = null
  let snapGroup = null
  let explicitKey = false // inside a YAML "? key" / ": value" pair (js-yaml writes keys over 1024 chars this way)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const body = raw.trimStart()
    if (!body || body.startsWith('#')) continue
    let indent = raw.length - body.length
    if (indent === 0) {
      const kv = lockKv(body, i + 1)
      section = kv.key
      lock.sections.push(section)
      if (section === 'lockfileVersion') lock.lockfileVersion = unq(kv.value)
      importer = group = depName = pkgKey = snapKey = snapGroup = null
      explicitKey = false
      continue
    }
    if (!handled.has(section) || body.startsWith('- ')) continue
    let kv
    if (indent === 2 && (body === '?' || body.startsWith('? '))) {
      if (explicitKey) throw new LockParseError('explicit key without a value line', i + 1)
      explicitKey = true
      kv = { key: lockScalar(body.slice(1), i + 1), value: '' }
    } else if (indent === 2 && (body === ':' || body.startsWith(': '))) {
      if (!explicitKey) throw new LockParseError('value line without an explicit key', i + 1)
      explicitKey = false
      const rest = body.slice(1).trim()
      if (rest === '' || rest === '{}') continue
      indent = 4 // "  : dependencies:" is the same mapping level as "    dependencies:"
      kv = lockKv(rest, i + 1)
    } else {
      if (explicitKey && indent === 2) throw new LockParseError('explicit key without a value line', i + 1)
      kv = lockKv(body, i + 1)
    }
    if (section === 'overrides') {
      if (indent === 2) lock.overrides[kv.key] = unq(kv.value)
    } else if (section === 'importers') {
      if (indent === 2) {
        importer = kv.key
        lock.importers[importer] = { dependencies: {}, devDependencies: {}, optionalDependencies: {} }
        group = depName = null
      } else if (indent === 4) {
        group = kv.key
        depName = null
      } else if (indent === 6) {
        depName = kv.key
        if (importer !== null && lock.importers[importer][group]) lock.importers[importer][group][depName] = {}
      } else if (indent === 8 && importer !== null && lock.importers[importer][group] && depName !== null) lock.importers[importer][group][depName][kv.key] = unq(kv.value)
    } else if (section === 'packages') {
      if (indent === 2) {
        pkgKey = kv.key
        lock.packages.set(pkgKey, { integrity: null, kind: 'unknown', os: null, cpu: null })
      } else if (indent === 4) {
        const p = lock.packages.get(pkgKey)
        if (kv.key === 'resolution') {
          p.integrity = /integrity:\s*([^,}\s]+)/.exec(kv.value)?.[1] ?? null
          p.kind = /(?:tarball|directory|repo|type):/.test(kv.value) ? 'non-registry' : p.integrity ? 'registry' : 'unknown'
        } else if (kv.key === 'os' || kv.key === 'cpu') p[kv.key] = flow(kv.value)
      }
    } else if (section === 'snapshots') {
      if (indent === 2) {
        snapKey = kv.key
        lock.snapshots.set(snapKey, { dependencies: {}, optionalDependencies: {} })
        snapGroup = null
      } else if (indent === 4) snapGroup = kv.key === 'dependencies' || kv.key === 'optionalDependencies' ? kv.key : null
      else if (indent === 6 && snapGroup) lock.snapshots.get(snapKey)[snapGroup][kv.key] = unq(kv.value)
    }
  }
  if (!lock.lockfileVersion?.startsWith('9')) throw new LockParseError('unsupported lockfileVersion ' + lock.lockfileVersion)
  for (const s of ['importers', 'packages', 'snapshots']) if (!lock.sections.includes(s)) throw new LockParseError('lockfile has no ' + s + ' section')
  if (!lock.importers['.']) throw new LockParseError('lockfile has no root importer')
  return lock
}
function platformAllows(pkg, plat, arch) {
  const ok = (list, value) => {
    if (!list || !list.length) return true
    const pos = list.filter(x => !x.startsWith('!'))
    const neg = list.filter(x => x.startsWith('!')).map(x => x.slice(1))
    return (!pos.length || pos.includes(value)) && !neg.includes(value)
  }
  return ok(pkg.os, plat) && ok(pkg.cpu, arch)
}
function lockRef(name, ref) {
  if (/^(link|file|workspace|git|https?):/.test(ref)) throw new LockParseError('unsupported dependency reference ' + name + ' -> ' + ref)
  let realName = name
  let version = ref
  if (ref.startsWith('npm:')) {
    const rest = ref.slice(4)
    const head = rest.split('(')[0]
    const at = head.lastIndexOf('@')
    if (at <= 0) throw new LockParseError('unparseable alias ' + ref)
    realName = rest.slice(0, at)
    version = rest.slice(at + 1)
  }
  return { realName, snapKey: realName + '@' + version, pkgKey: realName + '@' + version.split('(')[0], version: version.split('(')[0] }
}
/** Production closure (dependencies + optionalDependencies of the root importer) for one target. */
export function lockClosure(lock, target, excludeNames = []) {
  const [plat, arch] = target.split('-')
  const required = new Map()
  const platformSkipped = new Map()
  const policyExcluded = new Map()
  const seen = new Set()
  const root = lock.importers['.']
  const stack = []
  for (const g of ['dependencies', 'optionalDependencies'])
    for (const [name, d] of Object.entries(root[g])) stack.push({ name, ref: d.version ?? '', optional: g === 'optionalDependencies' })
  while (stack.length) {
    const { name, ref, optional } = stack.pop()
    const r = lockRef(name, ref)
    if (seen.has(r.snapKey)) continue
    seen.add(r.snapKey)
    const pkg = lock.packages.get(r.pkgKey)
    if (!pkg) throw new LockParseError('snapshot ' + r.snapKey + ' has no packages entry')
    if (!platformAllows(pkg, plat, arch)) {
      platformSkipped.set(r.pkgKey, { name: r.realName, version: r.version, optional })
      continue
    }
    if (excludeNames.some(re => re.test(r.realName))) {
      policyExcluded.set(r.pkgKey, { name: r.realName, version: r.version })
      continue
    }
    required.set(r.pkgKey, { name: r.realName, version: r.version, integrity: pkg.integrity })
    const snap = lock.snapshots.get(r.snapKey)
    if (!snap) throw new LockParseError('no snapshot for ' + r.snapKey)
    for (const [dn, dv] of Object.entries(snap.dependencies)) stack.push({ name: dn, ref: dv, optional: false })
    for (const [dn, dv] of Object.entries(snap.optionalDependencies)) stack.push({ name: dn, ref: dv, optional: true })
  }
  return { required, platformSkipped, policyExcluded }
}

// ════════════════════════════════════════════════════════════════════════════
// 10. Package-level comparisons and official-feature inventory
// ════════════════════════════════════════════════════════════════════════════
const isOfficial = dir => dir.startsWith(NS) && dir.split('/').length === 2
export function officialPackages(tree) {
  return [...tree.idx.packages.values()].filter(p => isOfficial(p.dir)).sort((a, b) => cmp(a.dir, b.dir))
}
/** Stock vs AG package instances: removed / added / version change / unreadable manifests. */
export function comparePackages(stock, ag) {
  const findings = []
  const S = stock.idx.packages
  const A = ag.idx.packages
  let same = 0
  for (const [dir, s] of S) {
    const a = A.get(dir)
    if (!a) findings.push(fail('PKG-REMOVED', dir, 'package is in stock but missing from AG', { stock: s.version }))
    else if (s.version !== a.version)
      findings.push(fail('PKG-VERSION', dir, direction(s.version, a.version) + ': stock ' + s.version + ' -> AG ' + a.version, { stock: s.version, ag: a.version, direction: direction(s.version, a.version) }))
    else same++
  }
  for (const [dir, a] of A) if (!S.has(dir)) findings.push(fail('PKG-ADDED', dir, 'package is in AG but not in stock', { ag: a.version }))
  for (const [side, M] of [['stock', S], ['ag', A]])
    for (const [dir, p] of M) {
      if (p.parseError) findings.push(fail('PKG-PARSE', dir, side + ' package.json is unreadable (' + p.parseError + ')'))
      else if (!p.version) findings.push(warn('PKG-NO-VERSION', dir, side + ' package.json has no version'))
      else if (p.pj?.name && !dir.endsWith(p.pj.name) && !/^[^@]/.test(p.pj.name)) findings.push(warn('PKG-NAME', dir, side + ' directory does not match package name ' + p.pj.name))
    }
  return { findings, stats: { stock: S.size, ag: A.size, identicalVersions: same } }
}
/** Group version histogram for @deepseek-ai/* (diagnostics + inventory). */
export function officialInventory(tree) {
  const pkgs = officialPackages(tree)
  const versions = {}
  let bundles = 0
  let clients = 0
  let tools = 0
  const families = {}
  for (const p of pkgs) {
    const short = p.dir.slice(NS.length)
    versions[p.version] = (versions[p.version] ?? 0) + 1
    if (p.pj?.dsh?.bundle) bundles++
    if (p.pj?.dsh?.client) clients++
    if (short.startsWith('dsh-tool-')) tools++
    const fam = short.startsWith('dsh-client-ui-') ? 'dsh-client-ui' : short.startsWith('dsh-experimental-') ? 'dsh-experimental' : short.startsWith('dsh-tool-') ? 'dsh-tool' : short.startsWith('dsh-llm-') ? 'dsh-llm' : short.startsWith('dsh-') ? 'dsh-other' : 'third-party'
    families[fam] = (families[fam] ?? 0) + 1
  }
  return { total: pkgs.length, versions, bundles, clients, tools, families }
}
/** PK-004: the official packages must be exactly the inventory the policy records for `target` (inventory.mjs). */
export function checkInventoryCounts(tree, policy, target = policy.target) {
  return checkOfficialInventory({ official: officialPackages(tree), packages: tree.idx.packages, inv: officialInventory(tree), policy, target, targets: TARGETS, direction })
}

/** Per-package list of owned files (relative to the package dir). */
function filesByPackage(tree) {
  const map = new Map()
  for (const rel of tree.idx.files.keys()) {
    const owner = ownerOf(tree.idx.packages, rel)
    if (!owner) continue
    if (!map.has(owner)) map.set(owner, [])
    map.get(owner).push(rel.slice(owner.length + 1))
  }
  return map
}
const sampleOf = pattern => pattern.replace(/\*\*\//g, 'x/').replace(/\*+/g, 'x')
/** `files` / main / bin / exports declared by official packages must exist (or be excluded by staging by design). */
export function checkDeclared(ag, stock, policy, rules) {
  const findings = []
  const stats = { packages: 0, filePatterns: 0, filesOk: 0, filesExpectedAbsent: 0, filesAbsentUpstream: 0, entries: 0, entriesOk: 0, entriesExpectedAbsent: 0, entriesAbsentUpstream: 0, noFilesField: 0 }
  const absentUpstream = [] // declared, missing here and in the stock install too: never a silent pass
  const owned = filesByPackage(ag)
  const stockOwned = stock ? filesByPackage(stock) : null
  const matcher = (pattern, list) => {
    const p = pattern.replace(/^\.\//, '').replace(/\/+$/, '')
    if (!/[*?]/.test(p)) return list.some(f => f === p || f.startsWith(p + '/'))
    const re = globToRegExp(p)
    const reDir = globToRegExp(p.replace(/\/\*\*$/, '') + '/**')
    return list.some(f => re.test(f) || reDir.test(f))
  }
  for (const p of officialPackages(ag)) {
    if (!p.pj) continue
    stats.packages++
    const list = owned.get(p.dir) ?? []
    const stockList = stockOwned?.get(p.dir) ?? null
    const absentOk = (pattern, isDirHint) => {
      const rule = excludedBy(rules, p.dir + '/' + sampleOf(pattern).replace(/^\.\//, ''), isDirHint)
      return rule
    }
    if (Array.isArray(p.pj.files)) {
      for (const entry of p.pj.files) {
        if (typeof entry !== 'string' || entry.startsWith('!')) continue
        stats.filePatterns++
        if (matcher(entry, list)) stats.filesOk++
        else {
          const rule = absentOk(entry, null)
          if (rule) stats.filesExpectedAbsent++
          else if (stockList && !matcher(entry, stockList)) {
            stats.filesAbsentUpstream++
            absentUpstream.push(p.dir + ' files: ' + entry)
          } else findings.push(fail('DECLARED-FILE-MISSING', p.dir, 'declared in package.json "files" but not shipped: ' + entry))
        }
      }
    } else stats.noFilesField++
    const targets = []
    const main = p.pj.main
    if (typeof main === 'string') targets.push({ from: 'main', target: main })
    if (typeof p.pj.module === 'string') targets.push({ from: 'module', target: p.pj.module })
    if (typeof p.pj.bin === 'string') targets.push({ from: 'bin', target: p.pj.bin })
    else if (p.pj.bin && typeof p.pj.bin === 'object') for (const [k, v] of Object.entries(p.pj.bin)) if (typeof v === 'string') targets.push({ from: 'bin.' + k, target: v })
    if (p.pj.exports !== undefined) for (const t of collectExportTargets(p.pj.exports)) targets.push({ from: 'exports[' + t.subpath + ']' + (t.conds.length ? ' ' + t.conds.join('+') : ''), target: t.target })
    const seen = new Set()
    for (const { from, target } of targets) {
      if (!target.startsWith('./') && !target.startsWith('lib') && !/^[\w@-]/.test(target)) continue
      const rel = target.replace(/^\.\//, '')
      if (seen.has(rel) || /\.d\.[cm]?ts$/.test(rel)) continue
      seen.add(rel)
      stats.entries++
      const exists = /[*?]/.test(rel)
        ? matcher(rel, list)
        : list.includes(rel) || list.includes(rel + '.js') || list.includes(rel + '/index.js') || list.some(f => f.startsWith(rel + '/'))
      if (exists) stats.entriesOk++
      else if (absentOk(rel, null)) stats.entriesExpectedAbsent++
      else if (stockList && !(/[*?]/.test(rel) ? matcher(rel, stockList) : stockList.includes(rel) || stockList.some(f => f.startsWith(rel + '/')))) {
        stats.entriesAbsentUpstream++
        absentUpstream.push(p.dir + ' ' + from + ': ' + target)
      } else findings.push(fail('ENTRY-MISSING', p.dir, from + ' points at ' + target + ', which is not shipped'))
    }
  }
  // Missing in the stock install as well: harmless if the engine really ships it that way, but it must be on record.
  const recorded = new Set(policy.declaredAbsentUpstream ?? [])
  for (const key of absentUpstream)
    findings.push(
      recorded.has(key)
        ? info('DECLARED-ABSENT-UPSTREAM', key, 'declared by the package, absent from the stock install too (recorded in the policy)')
        : fail('DECLARED-ABSENT-UNRECORDED', key, 'declared by the package but absent from the stock install as well, and the policy does not record it: the engine drops it, or the stock install is damaged')
    )
  return { findings, stats, absentUpstream }
}

/** dsh.bundle declarations: patch files present; bundle set equal to stock. */
export function checkBundles(ag, stock) {
  const findings = []
  const bundles = []
  for (const p of officialPackages(ag)) {
    const b = p.pj?.dsh?.bundle
    if (!b) continue
    const patches = typeof b.patch === 'string' ? [b.patch] : Array.isArray(b.patch) ? b.patch : []
    if (!patches.length) findings.push(fail('BUNDLE-NO-PATCH', p.dir, 'bundle declares no patch file'))
    for (const f of patches) {
      const rel = p.dir + '/' + String(f).replace(/^\.\//, '')
      if (String(f).includes('..')) findings.push(fail('BUNDLE-PATH', p.dir, 'patch path escapes the package: ' + f))
      else if (!ag.has(rel)) findings.push(fail('BUNDLE-PATCH-MISSING', p.dir, 'declared patch file is not shipped: ' + f))
      else if (stock && stock.has(rel) && stock.sha(rel) !== ag.sha(rel)) findings.push(info('BUNDLE-PATCH-MODIFIED', p.dir, 'patch file differs from stock (see modification receipts): ' + f))
    }
    bundles.push(p.dir)
  }
  if (stock) {
    const sb = officialPackages(stock).filter(p => p.pj?.dsh?.bundle).map(p => p.dir)
    for (const d of setDiff(new Set(sb), new Set(bundles))) findings.push(fail('BUNDLE-REMOVED', d, 'bundle exists in stock but is not a bundle in AG'))
    for (const d of setDiff(new Set(bundles), new Set(sb))) findings.push(fail('BUNDLE-ADDED', d, 'bundle exists in AG but not in stock'))
  }
  return { findings, bundles }
}
/** dsh.client inject/external targets must resolve to installed packages (and subpaths). */
export function checkClientGraph(ag) {
  const findings = []
  let modules = 0
  let refs = 0
  const conds = ['browser', 'import', 'default']
  for (const p of ag.idx.packages.values()) {
    const c = p.pj?.dsh?.client
    if (!c) continue
    modules++
    if (c.platform !== 'web') findings.push(warn('CLIENT-PLATFORM', p.dir, 'client module platform is ' + JSON.stringify(c.platform) + ', expected "web"'))
    for (const key of ['inject', 'external']) {
      for (const spec of c[key] ?? []) {
        refs++
        const { pkg, subpath } = splitSpecifier(spec)
        const dep = ag.idx.packages.get(pkg)
        if (!dep) findings.push(fail('CLIENT-REF-MISSING', p.dir, key + ' target is not installed: ' + spec))
        else if (key === 'external' || subpath !== '.') {
          const target = dep.pj ? resolveExport(dep.pj, subpath, conds) : null
          if (!target || !ag.has(dep.dir + '/' + target)) findings.push(fail('CLIENT-REF-UNRESOLVED', p.dir, key + ' target does not resolve to a shipped file: ' + spec))
        }
      }
    }
  }
  return { findings, modules, refs }
}
/** Lists exported by dsh-official-bundles: members must be installed unless the policy says why not. */
export function parseOfficialLists(source) {
  const lists = {}
  const re = /^const ([A-Z_]+) = (?:new Set\()?([\[{])/gm
  let m
  while ((m = re.exec(source))) {
    const open = m[2]
    const close = open === '[' ? ']' : '}'
    let depth = 0
    let i = m.index + m[0].length - 1
    for (; i < source.length; i++) {
      if (source[i] === open) depth++
      else if (source[i] === close && --depth === 0) break
    }
    const body = source.slice(m.index + m[0].length - 1, i + 1)
    lists[m[1]] = { members: [...new Set([...body.matchAll(/["'](@deepseek-ai\/[^"']+)["']/g)].map(x => x[1]))].sort(cmp), body }
  }
  return lists
}
export function profileTemplates(listsOrSource) {
  const body = typeof listsOrSource === 'string' ? listsOrSource : listsOrSource.PROFILE_TEMPLATES?.body
  const out = {}
  if (!body) return out
  for (const t of body.matchAll(/["']?([\w-]+)["']?\s*:\s*\{\s*bundles:\s*\[([^\]]*)\]/g)) out[t[1]] = [...t[2].matchAll(/["']([^"']+)["']/g)].map(x => x[1])
  return out
}
export function checkOfficialLists(ag, policy) {
  const findings = []
  const file = NS + 'dsh-official-bundles/lib/index.js'
  if (!ag.has(file)) return { findings: [fail('LISTS-MISSING', file, 'dsh-official-bundles entry is not shipped')], lists: {} }
  const lists = parseOfficialLists(ag.text(file))
  const allowed = new Set()
  for (const name of Object.keys(policy.officialLists.mayBeAbsent))
    for (const member of lists[name]?.members ?? []) allowed.add(member)
  for (const name of [...policy.officialLists.mustInstall, ...Object.keys(policy.officialLists.mayBeAbsent)])
    if (!lists[name]) findings.push(fail('LISTS-LIST-MISSING', name, 'dsh-official-bundles no longer defines ' + name + ' (engine API change)'))
  const absentOk = new Set([...allowed])
  for (const name of policy.officialLists.mustInstall) {
    for (const member of lists[name]?.members ?? []) {
      if (!ag.idx.packages.has(member) && !absentOk.has(member)) findings.push(fail('LISTS-MEMBER-ABSENT', name, member + ' is listed by ' + name + ' but not installed'))
    }
  }
  for (const [name, why] of Object.entries(policy.officialLists.mayBeAbsent))
    for (const member of lists[name]?.members ?? [])
      if (!ag.idx.packages.has(member)) findings.push(info('LISTS-ABSENT-BY-DESIGN', name, member + ' not installed: ' + why))
  return { findings, lists: Object.fromEntries(Object.entries(lists).map(([k, v]) => [k, v.members])) }
}

// ════════════════════════════════════════════════════════════════════════════
// 11. Registration rows (bundle patch YAML subset) and the AG overlay surface
// ════════════════════════════════════════════════════════════════════════════
export class YamlLiteError extends Error {
  constructor(message, line) {
    super(message + (line ? ' (line ' + line + ')' : ''))
    this.name = 'YamlLiteError'
  }
}
function yamlScalar(v) {
  let s = v.trim()
  if (s.startsWith("'") || s.startsWith('"')) {
    const q = s[0]
    let j = 1
    for (; j < s.length; j++) {
      if (s[j] === q) {
        if (q === "'" && s[j + 1] === "'") j++
        else break
      }
    }
    return s.slice(1, j).replaceAll(q + q, q)
  }
  const hash = s.search(/\s#/)
  if (hash >= 0) s = s.slice(0, hash)
  return s.trim()
}
const BLOCK_SCALAR = /^[|>][-+]?\d*\s*(#.*)?$/
/**
 * Extract plugin rows from a bundle patch file. Handles only the shapes the official bundles use:
 *   - insert:            (list of rows, each "- id: X" with name:/disabled: at the next indent)
 *   - id: X              (a merge entry that updates an existing row)
 * Nested config, block scalars, comments and !!js expressions are skipped, never evaluated.
 */
export function parsePatchRows(text) {
  const entries = []
  let cur = null
  let row = null
  let rowBase = null
  let fieldIndent = null
  let block = null
  const lines = text.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (!raw.trim()) continue
    const body = raw.trimStart()
    const indent = raw.length - body.length
    if (block !== null) {
      if (indent > block) continue
      block = null
    }
    if (body.startsWith('#')) continue
    if (indent === 0) {
      if (!body.startsWith('- ')) throw new YamlLiteError('unexpected top-level line', i + 1)
      const rest = body.slice(2)
      if (/^insert:\s*$/.test(rest)) {
        cur = { kind: 'insert', rows: [] }
        entries.push(cur)
        row = null
        rowBase = null
      } else {
        const m = /^id:\s*(.+)$/.exec(rest)
        if (!m) throw new YamlLiteError('unrecognised top-level entry "' + rest.slice(0, 40) + '"', i + 1)
        row = { id: yamlScalar(m[1]), name: null, disabled: undefined, line: i + 1 }
        cur = { kind: 'merge', rows: [row] }
        entries.push(cur)
        fieldIndent = 2
      }
      continue
    }
    if (!cur) throw new YamlLiteError('content before first entry', i + 1)
    if (cur.kind === 'insert') {
      const m = /^- id:\s*(.+)$/.exec(body)
      if (m && (rowBase === null || indent === rowBase)) {
        rowBase ??= indent
        row = { id: yamlScalar(m[1]), name: null, disabled: undefined, line: i + 1 }
        cur.rows.push(row)
        fieldIndent = indent + 2
        continue
      }
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(body)
    if (!kv) continue
    if (BLOCK_SCALAR.test(kv[2])) block = indent
    if (row && indent === fieldIndent) {
      if (kv[1] === 'name') row.name = yamlScalar(kv[2])
      else if (kv[1] === 'disabled') {
        const v = kv[2].trim()
        row.disabled = v === 'true' ? true : v === 'false' ? false : v.startsWith('!!js') ? '!!js ' + yamlScalar(v.slice(4)) : yamlScalar(v)
      }
    }
  }
  return entries
}
/** Apply entries in order with last-write-wins; returns rows keyed by id plus structural findings. */
export function foldRows(files) {
  const rows = new Map()
  const findings = []
  for (const [label, text] of files) {
    for (const entry of parsePatchRows(text)) {
      for (const r of entry.rows) {
        if (entry.kind === 'insert') {
          if (rows.has(r.id)) findings.push(fail('ROW-DUPLICATE', r.id, label + ': inserted again after an earlier bundle already defined this row'))
          rows.set(r.id, { id: r.id, name: r.name, disabled: r.disabled, origin: label })
        } else {
          const prev = rows.get(r.id)
          if (!prev) findings.push(fail('ROW-MERGE-UNKNOWN', r.id, label + ': merges into a row that no earlier bundle defines'))
          else rows.set(r.id, { ...prev, ...(r.name !== null ? { name: r.name } : {}), ...(r.disabled !== undefined ? { disabled: r.disabled } : {}) })
        }
      }
    }
  }
  return { rows, findings }
}
export function rowStats(rows) {
  const list = [...rows.values()]
  const pkgs = new Set(list.map(r => (r.name ?? '').split('/').slice(0, 2).join('/')))
  return {
    rows: list.length,
    packages: pkgs.size,
    disabledByProfile: list.filter(r => r.disabled === true).length,
    conditional: list.filter(r => typeof r.disabled === 'string').length,
    digest: sha256(list.map(r => r.id + '\t' + (r.name ?? '')).sort(cmp).join('\n'))
  }
}

// Brace matching that understands strings, template literals and comments (enough for plain JS adapters).
export function matchBrace(src, open) {
  const close = { '{': '}', '[': ']', '(': ')' }[src[open]]
  const stack = []
  const skipString = (i, q) => {
    for (i++; i < src.length; i++) {
      if (src[i] === '\\') i++
      else if (src[i] === q) return i
    }
    return src.length
  }
  const skipTemplate = i => {
    for (i++; i < src.length; i++) {
      if (src[i] === '\\') i++
      else if (src[i] === '`') return i
      else if (src[i] === '$' && src[i + 1] === '{') {
        let depth = 1
        i += 2
        for (; i < src.length && depth; i++) {
          if (src[i] === '{') depth++
          else if (src[i] === '}') depth--
          else if (src[i] === "'" || src[i] === '"') i = skipString(i, src[i])
          else if (src[i] === '`') i = skipTemplate(i)
        }
        i--
      }
    }
    return src.length
  }
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === "'" || c === '"') i = skipString(i, c)
    else if (c === '`') i = skipTemplate(i)
    else if (c === '/' && src[i + 1] === '/') i = src.indexOf('\n', i) < 0 ? src.length : src.indexOf('\n', i)
    else if (c === '/' && src[i + 1] === '*') i = src.indexOf('*/', i + 2) < 0 ? src.length : src.indexOf('*/', i + 2) + 1
    else if (c === '{' || c === '[' || c === '(') {
      stack.push(c)
      depth++
    } else if (c === '}' || c === ']' || c === ')') {
      depth--
      stack.pop()
      if (depth === 0) return c === close ? i : -1
    }
  }
  return -1
}
/** Span of `function name(...) {...}` in source: {start, end (exclusive), params}, or null. */
export function functionSpan(source, name) {
  const re = new RegExp('(?:^|\\n)\\s*(?:export\\s+)?(?:async\\s+)?function\\s+' + reEscape(name) + '\\s*\\(')
  const m = re.exec(source)
  if (!m) return null
  const paren = source.indexOf('(', m.index + m[0].length - 1)
  const endParen = matchBrace(source, paren)
  if (endParen < 0) return null
  const brace = source.indexOf('{', endParen)
  if (brace < 0) return null
  const end = matchBrace(source, brace)
  return end < 0 ? null : { start: brace, end: end + 1, params: source.slice(paren + 1, endParen) }
}
export function functionBody(source, name) {
  const s = functionSpan(source, name)
  return s ? source.slice(s.start, s.end) : null
}
/** Blank out comments and the contents of string and template literals, keeping every offset (quotes stay). */
export function maskCode(src) {
  const out = src.split('')
  const blank = (a, b) => {
    for (let k = a; k < b; k++) if (out[k] !== '\n') out[k] = ' '
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '/' && src[i + 1] === '/') {
      const e = src.indexOf('\n', i)
      const end = e < 0 ? src.length : e
      blank(i, end)
      i = end
    } else if (c === '/' && src[i + 1] === '*') {
      const e = src.indexOf('*/', i + 2)
      const end = e < 0 ? src.length : e + 2
      blank(i, end)
      i = end - 1
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1
      for (; j < src.length; j++) {
        if (src[j] === '\\') j++
        else if (src[j] === c) break
        else if (c !== '`' && src[j] === '\n') break
      }
      blank(i + 1, Math.min(j, src.length))
      i = j
    }
  }
  return out.join('')
}
// Plugin-row literals as the adapters write them: {id:'x', disabled|config|name: …}, the reverse key order, and
// ['a', 'b'].map(id => ({ id, disabled: true })).
const ROW_RE = /\bid:\s*(['"])([a-z][\w-]*)\1\s*,\s*(disabled|config|name)\s*:\s*/g
const ROW_REV_RE = /\{\s*(disabled|config|name)\s*:[^{}]*?\bid:\s*(['"])([a-z][\w-]*)\2/g
const MAP_DISABLE_RE = /\[((?:\s*['"][\w-]+['"]\s*,?)+)\s*\]\s*\.map\(\s*\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>\s*\(\{\s*(?:id\s*:\s*)?\2\s*,\s*disabled:\s*true\s*,?\s*}/g
// Refuse a second property or a spread after true that could switch the row back on.
function disableCheck(key, value, reversed = false) {
  if (key !== 'disabled') return {}
  const shape = reversed ? /^\s*true\s*,\s*id:\s*(?:'[^']*'|"[^"]*"|[\w$]+)\s*,?\s*}/ : /^\s*true\s*,?\s*}/
  return shape.test(value) ? {} : { invalidDisable: true }
}
const NAME_EXPR = /^\s*(?:(['"])([^'"]+)\1|new URL\(\s*(['"])([^'"]+)\3\s*,\s*import\.meta\.url\s*\)\.href)\s*[,}]/
/** Every plugin-row literal in `text`: [{id, kind: disabled|config|insert, ref, at}] (at = offset in text). */
export function rowLiterals(text) {
  const rows = []
  const masked = maskCode(text)
  const code = i => masked[i] === text[i] // not inside a comment or a string
  const nameRef = after => {
    if (/^\s*import\.meta\.url\s*[,}]/.test(after)) return { kind: 'self', value: 'import.meta.url' }
    const nm = NAME_EXPR.exec(after.slice(0, 200))
    if (!nm) return null
    if (nm[2] !== undefined) return nm[2].startsWith('.') ? { kind: 'file', value: nm[2] } : { kind: 'package', value: nm[2] }
    return { kind: 'file', value: nm[4] }
  }
  for (const m of text.matchAll(ROW_RE)) if (code(m.index)) {
    const value = text.slice(m.index + m[0].length)
    rows.push({ id: m[2], kind: m[3] === 'name' ? 'insert' : m[3], ref: m[3] === 'name' ? nameRef(value) : null, at: m.index, ...disableCheck(m[3], value) })
  }
  for (const m of text.matchAll(ROW_REV_RE)) {
    if (!code(m.index) || rows.some(r => r.id === m[3] && r.at >= m.index && r.at < m.index + m[0].length)) continue
    const after = text.slice(m.index + m[0].indexOf(':') + 1)
    rows.push({ id: m[3], kind: m[1] === 'name' ? 'insert' : m[1], ref: m[1] === 'name' ? nameRef(after) : null, at: m.index, ...disableCheck(m[1], after, true) })
  }
  for (const m of text.matchAll(MAP_DISABLE_RE)) if (code(m.index)) for (const s of m[1].matchAll(/['"]([\w-]+)['"]/g)) rows.push({ id: s[1], kind: 'disabled', ref: null, at: m.index })
  return rows.sort((a, b) => a.at - b.at)
}
/**
 * Top-level `const NAME = 'id'` bindings of a module: NAME -> 'id'. A name declared again anywhere in the module, or
 * used in a parameter list or catch clause (which could shadow it), is left out, so a row naming it stays unresolved.
 */
export function moduleStrings(text) {
  const masked = maskCode(text)
  const depthAt = new Int32Array(masked.length + 1)
  let depth = 0
  for (let i = 0; i < masked.length; i++) {
    depthAt[i] = depth
    const c = masked[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
  }
  const out = new Map()
  for (const m of masked.matchAll(/(?:^|[;\n])[ \t]*(?:export[ \t]+)?const[ \t]+([A-Za-z_$][\w$]*)[ \t]*=[ \t]*(['"])/g)) {
    const q = m.index + m[0].length - 1
    if (depthAt[q] !== 0) continue
    const lit = /^(['"])([a-z][\w-]*)\1[ \t]*;?[ \t]*(?=\n|$)/.exec(text.slice(q))
    if (lit) out.set(m[1], lit[2])
  }
  const params = [...masked.matchAll(/\bfunction\b[^(]*\(([^)]*)\)|\(([^()]*)\)\s*=>|(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>|\bcatch\s*\(([^)]*)\)/g)].map(m => m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').join(',')
  // names bound by destructuring declarations: const { a, b: c } = …, let [d, ...e] = …
  const destructured = [...masked.matchAll(/\b(?:const|let|var)\s*([{[])/g)].map(m => {
    const open = m.index + m[0].length - 1
    const close = matchBrace(masked, open)
    return close < 0 ? masked.slice(open) : masked.slice(open, close + 1)
  }).join(',')
  for (const name of [...out.keys()]) {
    const binding = new RegExp('(?<![\\w$.])' + reEscape(name) + '(?![\\w$])')
    const declared = masked.match(new RegExp('\\b(?:const|let|var|function|class)\\s+' + reEscape(name) + '(?![\\w$])', 'g'))?.length ?? 0
    if (declared !== 1 || binding.test(params) || binding.test(destructured)) out.delete(name)
  }
  return out
}
const ROW_IDENT_RE = /\bid:\s*([A-Za-z_$][\w$]*)\s*,\s*(disabled|config|name)\s*:\s*/g
const ROW_IDENT_REV_RE = /\{\s*(disabled|config|name)\s*:[^{}]*?\bid:\s*([A-Za-z_$][\w$]*)\s*[,}]/g
/**
 * Plugin rows in a registered overlay region: the literal rows of rowLiterals(), plus rows whose id is a name bound by
 * `strings` (moduleStrings of the module the text comes from). Rows whose id is any other name are `unresolved`.
 */
export function overlayRows(text, strings = new Map()) {
  const rows = rowLiterals(text)
  const literal = rows.length
  const unresolved = []
  const masked = maskCode(text)
  const nameRef = from => {
    const nm = NAME_EXPR.exec(text.slice(from, from + 200))
    if (!nm) return null
    if (nm[2] !== undefined) return nm[2].startsWith('.') ? { kind: 'file', value: nm[2] } : { kind: 'package', value: nm[2] }
    return { kind: 'file', value: nm[4] }
  }
  const add = (name, key, at, valueAt) => {
    if (!strings.has(name)) return void unresolved.push({ name, at, line: text.slice(0, at).split('\n').length })
    rows.push({ id: strings.get(name), kind: key === 'name' ? 'insert' : key, ref: key === 'name' ? nameRef(valueAt) : null, at, via: name, ...disableCheck(key, masked.slice(valueAt), at > valueAt) })
  }
  for (const m of masked.matchAll(ROW_IDENT_RE)) add(m[1], m[2], m.index, m.index + m[0].length)
  for (const m of masked.matchAll(ROW_IDENT_REV_RE)) {
    const inside = x => x.at >= m.index && x.at < m.index + m[0].length
    if (rows.slice(literal).some(inside) || unresolved.some(inside)) continue
    add(m[2], m[1], m.index + m[0].lastIndexOf('id:'), m.index + m[0].indexOf(':') + 1)
  }
  return { rows: rows.sort((a, b) => a.at - b.at), unresolved }
}
/** Offsets in `masked` of spreads (`...`) whose innermost bracket is an array literal: rows spread in from elsewhere. */
function arraySpreads(masked) {
  const stack = []
  const out = []
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i]
    if (c === '(' || c === '[' || c === '{') stack.push(c)
    else if (c === ')' || c === ']' || c === '}') stack.pop()
    else if (c === '.' && masked.startsWith('...', i)) {
      if (stack.at(-1) === '[') out.push(i)
      i += 2
    }
  }
  return out
}
/**
 * The branches of a parenthesized spread: [expr] when it has no top-level conditional, [then, else] for
 * `cond ? then : else`, null when the conditional cannot be split. `?.` and `??` are not conditionals.
 */
export function ternaryBranches(expr) {
  const m = maskCode(expr)
  let depth = 0
  let q = -1
  let nested = 0
  for (let i = 0; i < m.length; i++) {
    const c = m[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (depth === 0 && c === '?') {
      if (m[i + 1] === '?' || m[i - 1] === '?' || (m[i + 1] === '.' && !/\d/.test(m[i + 2] ?? ''))) continue
      if (q < 0) q = i
      else nested++
    } else if (depth === 0 && c === ':' && q >= 0) {
      if (nested) nested--
      else return [expr.slice(q + 1, i), expr.slice(i + 1)]
    }
  }
  return q < 0 ? [expr] : null
}
const wholeLiteral = (t, open) => t.startsWith(open) && matchBrace(t, 0) === t.length - 1
// Recognise only the complete F4 saved-profile shape. A changed mapper, scope, insert, module URL,
// computed id or extra row must not turn into an opaque "no rows" spread.
function savedProfileScope(text, array, context) {
  const decl = [...maskCode(text).matchAll(/\bconst\s+isolate\s*=\s*\{/g)]
  if (decl.length !== 1) return null
  const scope = /^\{\s*profileContext:\s*(['"])([\w-]+)\1\s*,?\s*}/.exec(text.slice(decl[0].index + decl[0][0].length - 1))
  if (scope?.[2] !== context) return null
  const [map, provider, ...more] = splitTopLevel(array.slice(1, -1))
  const ids = /^\.\.\.\[([^\]]+)\]\.map\(\s*id\s*=>\s*\(\{\s*id,\s*isolate\s*,?\s*}\)\s*\)$/.exec(map)
  const insert = /^\{\s*insert:\s*\[\{\s*id:\s*(['"])([\w-]+)\1,\s*name:\s*import\.meta\.url,\s*isolate\s*}\]\s*}$/.exec(provider)
  if (!ids || !insert || more.length) return null
  const targets = splitTopLevel(ids[1]).map(stringLiteral)
  if (!targets.length || targets.some(id => !id || !/^[a-z][\w-]*$/.test(id)) || new Set(targets).size !== targets.length) return null
  return { targets, provider: insert[2] }
}
/**
 * Rows a patch-building function writes: {disabled, config, isolate, insert, calls, spreads, problems, regions}.
 * opts: file (path of `source` relative to the runtime root), spreads ({NAME: 'module path relative to the
 * runtime root'}, {NAME: {file, conditional: true}} for a spread written as `...(cond ? NAME : [])`,
 * {NAME: {file, call: true}} for `...NAME(args)` where NAME is a function exported by that module, or
 * {NAME: {rows: false, reason}}), calls ({NAME: why}), load(rel) -> text|null (stays inside the runtime root).
 * A conditional spread's identifier branches are followed like plain spreads and marked conditional; `[]`, inline
 * array literals (their rows are read in place) and object literals (object spreads) need nothing. A call spread
 * reads the rows of the called function's body. Inside the function and every followed region, a row id written as a
 * module-level string constant resolves to it. One reviewed profileContext mapping may supply isolated targets and a
 * self-referencing provider. Other nested spreads fail, and a registered spread the source
 * no longer writes is stale.
 */
export function extractOverlay(source, fn, opts = {}) {
  const span = functionSpan(source, fn)
  if (span === null) return null
  const file = opts.file ?? null
  const out = { disabled: new Set(), config: new Set(), isolate: new Set(), insert: new Map(), calls: new Set(), spreads: [], problems: [], regions: [{ file, start: span.start, end: span.end }], origin: new Map() }
  const problem = (code, name, message) => out.problems.push({ code, name, message })
  // Rows of a registered region. Ids written as a module-level string constant resolve; any other computed id fails.
  const take = (text, via, strings, module, moduleText, offset) => {
    const found = overlayRows(text, strings)
    for (const r of found.rows) {
      if (r.invalidDisable) {
        problem('OVERLAY-DISABLE-VALUE', r.id, 'the disabled flag for ' + r.id + ' is not literal true in ' + module)
        continue
      }
      if (r.kind === 'insert' && out.insert.has(r.id)) problem('OVERLAY-INSERT-DUPLICATE', r.id, 'more than one insert claims ' + r.id)
      if (r.kind === 'insert') {
        // A spread may insert the declaring module itself. Resolve the literal
        // in that module, not the entry which imports its row factory.
        if (r.ref?.kind === 'self') {
          const target = module && file && path.posix.relative(path.posix.dirname(file), module)
          if (!target || target.startsWith('..') || path.posix.isAbsolute(target)) {
            problem('OVERLAY-INSERT-MODULE', r.id, 'module identity is not local to the audited runtime')
            continue
          }
          out.insert.set(r.id, { kind: 'file', value: './' + target })
        } else out.insert.set(r.id, r.ref)
      }
      else out[r.kind].add(r.id)
      if (via) out.origin.set(r.kind + ':' + r.id, via)
    }
    for (const u of found.unresolved)
      problem('OVERLAY-ROW-UNRESOLVED', (module ?? '') + ':' + moduleText.slice(0, offset + u.at).split('\n').length + ':' + u.name, 'a plugin row in ' + (via ? via + ' (' + module + ')' : module) + ' takes its id from ' + u.name + ', which is not a module-level string constant: its row cannot be attributed statically')
    return found.rows.length
  }
  // Rows spread into a followed region from elsewhere cannot be attributed: refuse them instead of skipping them.
  const nested = (text, name, rel) => {
    for (const at of arraySpreads(maskCode(text))) problem('OVERLAY-SPREAD-UNRESOLVED', name, name + ' (' + rel + ') spreads further rows into its array at offset ' + at + ', which the audit does not follow: register the inner rows directly')
  }
  const body = source.slice(span.start, span.end)
  take(body, null, moduleStrings(source), file, source, span.start)
  const masked = maskCode(source)
  const mbody = masked.slice(span.start, span.end)
  const calls = opts.calls ?? {}
  for (const name of Object.keys(calls)) if (new RegExp('(?:\\.\\.\\.\\s*|(?<![\\w$.]))' + reEscape(name) + '\\s*\\(').test(mbody)) out.calls.add(name)
  const seen = new Set()
  // import { name } / import { other as name } from './module.mjs' -> the adapter module (relative to the runtime root) and text
  const imported = (name, what) => {
    let spec = null
    let exported = name
    for (const im of masked.matchAll(/\bimport\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?\{([^}]*)\}\s*from\s*(['"])/g)) {
      const q = im.index + im[0].length
      const close = source.indexOf(im[2], q)
      for (const item of source.slice(im.index + im[0].indexOf('{') + 1, im.index + im[0].indexOf('}')).split(',')) {
        const [orig, alias] = item.trim().split(/\s+as\s+/)
        if ((alias ?? orig)?.trim() === name) {
          spec = source.slice(q, close)
          exported = orig.trim()
        }
      }
    }
    if (spec === null) {
      problem('OVERLAY-SPREAD-UNRESOLVED', name, 'spreads ' + what + ', which is neither local nor imported from an adapter module')
      return null
    }
    if (!spec.startsWith('./') && !spec.startsWith('../')) {
      problem('OVERLAY-SPREAD-UNRESOLVED', name, 'spreads ' + what + ' from "' + spec + '", which is not an adapter module')
      return null
    }
    const rel = path.posix.normalize(path.posix.join(path.posix.dirname(file ?? ''), spec))
    const text = rel.startsWith('..') ? null : opts.load?.(rel) ?? null
    if (text === null) {
      problem('OVERLAY-SPREAD-UNRESOLVED', name, 'spreads ' + what + ' from ' + spec + ', which is not a shipped adapter module inside the runtime')
      return null
    }
    return { rel, text, exported }
  }
  const registration = (name, rel, conditional, call) => {
    const reg = opts.spreads?.[name]
    const regFile = typeof reg === 'string' ? reg : typeof reg?.file === 'string' ? reg.file : null
    const regConditional = typeof reg === 'object' && reg !== null && reg.conditional === true
    const regCall = typeof reg === 'object' && reg !== null && reg.call === true
    const shown = call ? name + '()' : name
    if (!reg) problem('OVERLAY-SPREAD-UNREGISTERED', name, 'spreads ' + shown + ' from ' + rel + (conditional ? ' under a condition' : '') + ', which the policy does not register (overlay.spreads); its rows were followed and checked, review them, then register the spread')
    else if (regFile !== null && regFile !== rel) problem('OVERLAY-SPREAD-MOVED', name, shown + ' now comes from ' + rel + ', the policy registers ' + regFile)
    else if (regCall !== call) problem('OVERLAY-SPREAD-MOVED', name, name + (call ? ' is now called for its rows' : ' is now spread as a value') + ', but the policy registers it as ' + (regCall ? 'a call spread' : 'a spread value') + ': review it, then re-register the spread')
    else if (regConditional !== conditional)
      problem('OVERLAY-SPREAD-CONDITION', name, shown + (conditional ? ' is now spread only under a condition' : ' is now spread unconditionally') + ', but the policy registers it as ' + (regConditional ? 'conditional' : 'unconditional') + ': review when its rows apply, then re-register the spread')
  }
  const follow = (name, conditional, guard = null) => {
    if (new RegExp('\\b(?:const|let|var)\\s+' + reEscape(name) + '\\b').test(mbody)) return
    seen.add(name)
    const reg = opts.spreads?.[name]
    if (reg && typeof reg === 'object' && reg.rows === false) return
    if (new RegExp('(?<![\\w$])' + reEscape(name) + '(?![\\w$])').test(span.params)) {
      problem('OVERLAY-SPREAD-UNRESOLVED', name, 'spreads the parameter ' + name + ', whose rows come from the caller and cannot be attributed statically')
      return
    }
    const mod = imported(name, name)
    if (!mod) return
    const { rel, text, exported } = mod
    if (reg?.guard && (guard !== reg.guard || exported !== name))
      problem('OVERLAY-SPREAD-GUARD', name, 'expected ' + name + ' in the true branch of ' + reg.guard + ' with an empty fallback')
    const decl = new RegExp('\\bexport\\s+const\\s+' + reEscape(exported) + '\\s*=\\s*(?:Object\\.freeze\\(\\s*)?\\[').exec(maskCode(text))
    const end = decl ? matchBrace(text, decl.index + decl[0].length - 1) : -1
    if (end < 0) {
      problem('OVERLAY-SPREAD-UNRESOLVED', name, rel + ' does not export ' + exported + ' as a literal array of rows')
      return
    }
    const region = text.slice(decl.index, end + 1)
    const array = region.slice(region.indexOf('['))
    let rows = take(region, name, moduleStrings(text), rel, text, decl.index)
    if (reg?.profileContext) {
      const scope = savedProfileScope(text, array, reg.profileContext)
      if (!scope || rows !== 1 || !out.insert.has(scope.provider)) {
        problem('OVERLAY-PROFILE-SCOPE', name, 'expected literal isolated profile targets and the declaring module as their provider')
      } else {
        for (const id of scope.targets) out.isolate.add(id)
        rows += scope.targets.length
        // import.meta.url belongs to the spread's module, independent of the importing host.
        const relative = path.posix.relative(path.posix.dirname(file ?? ''), rel)
        out.insert.set(scope.provider, { kind: 'file', value: relative.startsWith('.') ? relative : './' + relative })
      }
    } else nested(array, name, rel)
    out.regions.push({ file: rel, start: decl.index, end: end + 1 })
    out.spreads.push({ name, file: rel, rows, ...(conditional ? { conditional: true } : {}), ...(guard ? { guard } : {}) })
    registration(name, rel, conditional, false)
  }
  // ...NAME(…) registered as a call spread (overlay.spreads: {NAME: {file, call: true}}): the rows of the exported
  // function NAME in that adapter module are read in place, like the rows of a spread array.
  const followCall = name => {
    seen.add(name)
    const mod = imported(name, name + '()')
    if (!mod) return
    const { rel, text, exported } = mod
    const decl = new RegExp('(?:^|\\n)[ \\t]*export\\s+(?:async\\s+)?function\\s+' + reEscape(exported) + '\\s*\\(').exec(maskCode(text))
    const local = decl ? functionSpan(text.slice(decl.index), exported) : null
    const fspan = local && { start: decl.index + local.start, end: decl.index + local.end }
    if (!fspan) {
      problem('OVERLAY-SPREAD-UNRESOLVED', name, rel + ' does not export a function ' + exported + ' whose rows can be read')
      return
    }
    const region = text.slice(fspan.start, fspan.end)
    const rows = take(region, name + '()', moduleStrings(text), rel, text, fspan.start)
    nested(region, name + '()', rel)
    if (!rows) problem('OVERLAY-SPREAD-UNRESOLVED', name, rel + ' ' + exported + '() writes no plugin row the audit can read, so the rows it returns cannot be attributed')
    out.regions.push({ file: rel, start: fspan.start, end: fspan.end })
    out.spreads.push({ name, file: rel, rows, call: true })
    registration(name, rel, false, true)
  }
  // Keep offsets so no nested spread is followed twice or mistaken for an unconditional override.
  // Only ...(flag ? [...a, ...b] : []) qualifies. Inverted and computed conditions cannot satisfy a guard.
  const guarded = new Map()
  for (const group of mbody.matchAll(/\.\.\.\s*\(\s*([A-Za-z_$][\w$]*)\s*\?\s*\[([^\]]+)\]\s*:\s*\[\s*\]\s*\)/g)) {
    if (!splitTopLevel(group[2]).every(s => /^\.\.\.\s*[A-Za-z_$][\w$]*$/.test(s))) continue
    const start = group.index + group[0].indexOf('[') + 1
    for (const spread of group[2].matchAll(/\.\.\./g)) guarded.set(start + spread.index, group[1])
  }
  for (const m of mbody.matchAll(/\.\.\.\s*([A-Za-z_$][\w$]*)(\s*\()?/g)) {
    const name = m[1]
    if (m[2]) {
      const reg = opts.spreads?.[name]
      if (reg && typeof reg === 'object' && reg.rows === false) seen.add(name)
      else if (reg !== undefined) followCall(name)
      else if (!Object.hasOwn(calls, name)) problem('OVERLAY-SPREAD-UNREGISTERED', name, 'spreads the result of ' + name + '(), which the policy registers neither as a call (overlay.calls) nor as a call spread (overlay.spreads, call: true); its rows cannot be attributed')
      continue
    }
    // a rest parameter or a destructuring rest, not a spread of rows
    if (/^\s*(?:\)\s*(?:=>|\{)|[}\]]\s*=)/.test(mbody.slice(m.index + m[0].length))) continue
    follow(name, guarded.has(m.index), guarded.get(m.index))
  }
  // ...(cond ? NAME : []) and other parenthesized spreads
  for (const m of mbody.matchAll(/\.\.\.\s*\(/g)) {
    const openAt = span.start + m.index + m[0].length - 1
    const closeAt = matchBrace(source, openAt)
    const inner = closeAt < 0 ? null : source.slice(openAt + 1, closeAt)
    const branches = inner === null ? null : ternaryBranches(inner)
    const shown = (inner ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!branches) {
      problem('OVERLAY-SPREAD-UNRESOLVED', '(' + shown + ')', 'spreads an expression that cannot be parsed; its rows cannot be attributed')
      continue
    }
    for (const b of branches) {
      const t = b.trim()
      if (wholeLiteral(t, '[') || wholeLiteral(t, '{')) continue
      if (/^[A-Za-z_$][\w$]*$/.test(t)) follow(t, branches.length === 2)
      else problem('OVERLAY-SPREAD-UNRESOLVED', '(' + shown + ')', 'spreads a computed expression (' + t.replace(/\s+/g, ' ').slice(0, 40) + '), whose rows cannot be attributed statically')
    }
  }
  // A registered spread the source no longer writes is stale policy.
  for (const name of Object.keys(opts.spreads ?? {}))
    if (!seen.has(name)) problem('OVERLAY-SPREAD-STALE', name, 'the policy registers a spread of ' + name + ' for ' + (file ?? 'this source') + ' ' + fn + '(), which no longer spreads it: drop the entry')
  return out
}
/**
 * Why an overlay.optionalTargets record does not hold, or null when it does: the bundle must be listed by the named
 * dsh-official-bundles list, stay outside the profile template, be shipped, and insert the row from its own patch files.
 */
export function optionalRowProblem(ag, lists, templateBundles, o, id) {
  if (!o || typeof o.bundle !== 'string' || typeof o.list !== 'string') return 'the record names no bundle and official list'
  if (!lists[o.list]) return 'dsh-official-bundles defines no ' + o.list + ' list'
  if (!lists[o.list].members.includes(o.bundle)) return o.list + ' does not list ' + o.bundle
  if (templateBundles.includes(o.bundle)) return o.bundle + ' is part of the profile template, so it is not optional'
  const pkg = ag.pkg(o.bundle)
  if (!pkg) return o.bundle + ' is not shipped'
  const patches = [].concat(pkg.pj?.dsh?.bundle?.patch ?? [])
  if (!patches.length) return o.bundle + ' declares no patch file'
  const inserted = new Set()
  for (const f of patches) {
    const rel = o.bundle + '/' + String(f).replace(/^\.\//, '')
    if (String(f).includes('..') || !ag.has(rel)) return o.bundle + ' does not ship its patch file ' + f
    try {
      for (const e of parsePatchRows(ag.text(rel))) if (e.kind === 'insert') for (const r of e.rows) inserted.add(r.id)
    } catch (e) {
      return o.bundle + ' has a patch file that cannot be parsed (' + e.message + ')'
    }
  }
  return inserted.has(id) ? null : o.bundle + ' does not insert a row "' + id + '"'
}
/** Resolve an overlay insert's module reference against the AG runtime; a file must stay inside the runtime. */
function overlayModuleExists(ag, runtimeRoot, adapterFile, ref) {
  if (!ref) return false
  if (ref.kind === 'package') {
    const { pkg } = splitSpecifier(ref.value)
    return ag.idx.packages.has(pkg)
  }
  const target = path.resolve(path.dirname(path.join(runtimeRoot, adapterFile)), ref.value)
  return isInside(target, runtimeRoot) && isFile(target)
}
/** RG-002. Match the verbatim runtime copies to the reviewed source, even if the supplied desktop tree drifted too. */
export function checkOverlayModules(policy, load) {
  const findings = []
  const files = new Set([...policy.adapters.top, ...policy.adapters.ui.map(n => policy.adapters.uiDir + '/' + n)])
  for (const [file, expected] of Object.entries(policy.overlay.reviewedModules ?? {})) {
    const bytes = files.has(file) ? load(file) : null
    const actual = bytes == null ? null : sha256(bytes)
    if (!actual || actual !== expected)
      findings.push(fail('OVERLAY-MODULE-DRIFT', file, 'reviewed adapter source is missing or has changed; review the original adapter before accepting new bytes', { expected, actual }))
  }
  return findings
}
/** Adapter modules (.mjs, top level and ag-ui) and every plugin-row literal in them outside `regions` ({rel: [{start, end}]}). */
export function unattributedRows(runtimeRoot, policy, regions) {
  const findings = []
  const files = listAdapterFiles(runtimeRoot, policy)
  const rels = [...files.top, ...files.ui.filter(n => n.endsWith('.mjs')).map(n => policy.adapters.uiDir + '/' + n)]
  for (const rel of rels) {
    let text
    try {
      text = readText(path.join(runtimeRoot, ...rel.split('/')))
    } catch {
      continue
    }
    const spans = regions.get(rel) ?? []
    for (const r of rowLiterals(text)) {
      if (spans.some(s => r.at >= s.start && r.at < s.end)) continue
      const line = text.slice(0, r.at).split('\n').length
      findings.push(fail('OVERLAY-UNATTRIBUTED-ROW', rel + ':' + line, 'plugin-row literal "' + r.id + '" (' + r.kind + ') lies outside every registered overlay source and spread: an unreviewed overlay surface; review it, then register its function or spread', { file: rel, id: r.id }))
    }
  }
  return findings
}
/**
 * Registration check. For every profile: fold upstream rows; evaluate AG overlay targets against them.
 * Returns {findings, profiles, overlay} for the report/baseline.
 */
export function checkRegistration(ag, stock, policy, runtimeRoot) {
  const findings = []
  const out = { profiles: {}, overlay: {}, spreads: {}, engine: null }
  const lists = parseOfficialLists(ag.has(NS + 'dsh-official-bundles/lib/index.js') ? ag.text(NS + 'dsh-official-bundles/lib/index.js') : '')
  const templates = profileTemplates(lists)
  const rowsByProfile = {}
  for (const [profile, spec] of Object.entries(policy.profiles)) {
    const bundles = templates[spec.template]
    if (!bundles) {
      findings.push(fail('PROFILE-TEMPLATE-MISSING', profile, 'dsh-official-bundles PROFILE_TEMPLATES has no "' + spec.template + '" template'))
      continue
    }
    out.profiles[profile] = { template: spec.template, bundles }
    const files = []
    for (const b of bundles) {
      const rel = b + '/' + spec.rowFile
      if (!ag.has(rel)) findings.push(fail('PROFILE-BUNDLE-FILE', profile, 'bundle row file is not shipped: ' + rel))
      else files.push([rel, ag.text(rel)])
    }
    if (files.length !== bundles.length) continue
    let folded
    try {
      folded = foldRows(files)
    } catch (e) {
      findings.push(fail('PROFILE-PARSE', profile, 'cannot parse bundle rows: ' + e.message))
      continue
    }
    findings.push(...folded.findings.map(f => ({ ...f, subject: profile + ':' + f.subject })))
    rowsByProfile[profile] = folded.rows
    out.profiles[profile].stats = rowStats(folded.rows)
    const rec = policy.recordedRows?.[profile]
    const engine = ag.pkg(NS + 'dsh')?.version
    if (rec && engine === policy.engineRelease) {
      const st = out.profiles[profile].stats
      for (const k of Object.keys(rec)) if (st[k] !== rec[k]) findings.push(fail('ROWS-COUNT', profile, k + ': recorded ' + rec[k] + ', found ' + st[k] + ' (rows were added, removed or reclassified upstream)', { expected: rec[k], actual: st[k] }))
    } else if (rec) findings.push(info('ROWS-COUNT-NA', profile, 'recorded row counts apply to engine ' + policy.engineRelease + '; tree has ' + engine))
    if (stock) {
      const sfiles = []
      for (const b of bundles) {
        const rel = b + '/' + spec.rowFile
        if (stock.has(rel)) sfiles.push([rel, stock.text(rel)])
      }
      if (sfiles.length === bundles.length) {
        const sf = foldRows(sfiles)
        const a = new Set(folded.rows.keys())
        const s = new Set(sf.rows.keys())
        for (const id of setDiff(s, a)) findings.push(fail('ROW-REMOVED', profile + ':' + id, 'row exists in stock but not in AG'))
        for (const id of setDiff(a, s)) findings.push(fail('ROW-ADDED', profile + ':' + id, 'row exists in AG but not in stock'))
        for (const [id, r] of folded.rows) {
          const o = sf.rows.get(id)
          if (o && (o.name !== r.name || o.disabled !== r.disabled)) findings.push(fail('ROW-CHANGED', profile + ':' + id, 'row differs from stock (name/disabled)', { stock: { name: o.name, disabled: o.disabled ?? null }, ag: { name: r.name, disabled: r.disabled ?? null } }))
        }
      }
    }
  }
  // overlay surface: every registered patch function, the reviewed spreads it follows, and nothing else
  const hostDisabled = new Set()
  const regions = new Map()
  const load = (rel, raw = false) => {
    const abs = path.join(runtimeRoot, ...rel.split('/'))
    return isInside(abs, runtimeRoot) && isFile(abs) ? (raw ? fs.readFileSync(abs) : readText(abs)) : null
  }
  findings.push(...checkOverlayModules(policy, rel => load(rel, true)))
  for (const src of policy.overlay.sources) {
    const file = path.join(runtimeRoot, src.file)
    if (!isFile(file)) {
      findings.push(fail('OVERLAY-SOURCE-MISSING', src.id, 'adapter file is not shipped: ' + src.file))
      continue
    }
    let ex
    try {
      ex = extractOverlay(readText(file), src.fn, { file: src.file, spreads: policy.overlay.spreads?.[src.id] ?? {}, calls: policy.overlay.calls ?? {}, load })
    } catch (e) {
      ex = null
    }
    if (!ex) {
      findings.push(fail('OVERLAY-NOT-EXTRACTABLE', src.id, src.fn + '() not found or not parseable in ' + src.file + ' (adapter refactored: policy needs review)'))
      continue
    }
    for (const r of ex.regions) {
      if (!regions.has(r.file)) regions.set(r.file, [])
      regions.get(r.file).push(r)
    }
    for (const p of ex.problems) findings.push(fail(p.code, src.id + ':' + p.name, p.message, { spread: p.name }))
    const known = new Map(Object.entries(policy.overlay.knownAbsent?.[src.id] ?? {}))
    const optional = new Map(Object.entries(policy.overlay.optionalTargets?.[src.id] ?? {}))
    const templateBundles = src.profiles.flatMap(p => out.profiles[p]?.bundles ?? [])
    const rowIds = new Set()
    for (const p of src.profiles) for (const id of rowsByProfile[p]?.keys() ?? []) rowIds.add(id)
    const parsedProfiles = src.profiles.filter(p => rowsByProfile[p])
    const evaluated = { disabled: [...ex.disabled].sort(cmp), config: [...ex.config].sort(cmp), insert: [...ex.insert.keys()].sort(cmp), calls: [...ex.calls].sort(cmp) }
    if (ex.isolate.size || policy.overlay.recorded?.[src.id]?.isolate) evaluated.isolate = [...ex.isolate].sort(cmp)
    out.overlay[src.id] = evaluated
    if (ex.spreads.length) out.spreads[src.id] = ex.spreads
    const haveRows = src.profiles.some(p => rowsByProfile[p])
    for (const [kind, ids] of [['disable', ex.disabled], ['configure', ex.config], ['isolate', ex.isolate]]) {
      for (const id of [...ids].sort(cmp)) {
        if (src.id === 'host.patch' && kind === 'disable') hostDisabled.add(id)
        if (!haveRows) continue
        const k = known.get(id)
        const o = optional.get(id)
        if (rowIds.has(id)) {
          if (k) findings.push(fail('OVERLAY-KNOWN-ABSENT-PRESENT', src.id + ':' + id, 'policy records "' + id + '" as absent upstream, but a row with that id exists now: the override is live again, review it'))
          if (o) findings.push(fail('OVERLAY-OPTIONAL-STALE', src.id + ':' + id, 'policy records "' + id + '" as a row only the optional bundle ' + o.bundle + ' inserts, but profile ' + src.profiles.join('/') + ' defines it now, so the override applies by default: review it, then drop the overlay.optionalTargets entry'))
        } else if (o && !k) {
          const why = optionalRowProblem(ag, lists, templateBundles, o, id)
          if (why) findings.push(fail('OVERLAY-OPTIONAL-UNVERIFIED', src.id + ':' + id, 'AG ' + kind + 's row "' + id + '", recorded as a row of an optional bundle, but ' + why + ': the override may have no effect'))
          else findings.push(info('OVERLAY-TARGET-OPTIONAL', src.id + ':' + id, 'AG ' + kind + 's row "' + id + '", which only the optional bundle ' + o.bundle + ' (' + o.list + ') inserts; it applies once that bundle is enabled (' + o.reason + ')'))
        } else if (k) {
          findings.push(info('OVERLAY-TARGET-MISSING', src.id + ':' + id, 'AG ' + kind + 's row "' + id + '", which no upstream row defines (recorded as known-absent: ' + k.reason + ')'))
          if (k.evidence) {
            const tree = ag.has(NS + k.evidence.file) ? ag : stock?.has(NS + k.evidence.file) ? stock : null
            if (!tree) findings.push(warn('OVERLAY-JUSTIFICATION-UNVERIFIABLE', src.id + ':' + id, 'evidence file ' + k.evidence.file + ' is not shipped, so the known-absent justification cannot be re-checked'))
            else if (!tree.text(NS + k.evidence.file).includes(k.evidence.contains)) findings.push(fail('OVERLAY-JUSTIFICATION-STALE', src.id + ':' + id, k.evidence.file + ' no longer mentions "' + k.evidence.contains + '": re-justify the known-absent override'))
          }
        } else findings.push(fail('OVERLAY-TARGET-MISSING', src.id + ':' + id, 'AG ' + kind + 's row "' + id + '", but no upstream row has that id in profile ' + src.profiles.join('/') + ': the override no longer has any effect'))
      }
    }
    // A justification for an override the source no longer writes is stale policy, not a harmless leftover.
    const produced = new Set([...ex.disabled, ...ex.config])
    for (const [rec, key] of [[known, 'knownAbsent'], [optional, 'optionalTargets']])
      for (const id of rec.keys())
        if (!produced.has(id)) findings.push(fail(key === 'knownAbsent' ? 'OVERLAY-KNOWN-ABSENT-STALE' : 'OVERLAY-OPTIONAL-STALE', src.id + ':' + id, 'the policy records overlay.' + key + ' "' + id + '", but ' + src.file + ' ' + src.fn + '() no longer disables or configures it: drop the entry'))
    for (const [id, ref] of [...ex.insert].sort((a, b) => cmp(a[0], b[0]))) {
      if (!overlayModuleExists(ag, runtimeRoot, src.file, ref)) findings.push(fail('OVERLAY-MODULE-MISSING', src.id + ':' + id, 'inserted row "' + id + '" points at a module that is not shipped inside the runtime: ' + (ref ? ref.value : '(unreadable name)')))
      // One patch function serves several profiles; it only collides if every profile it patches already has the row.
      if (parsedProfiles.length && parsedProfiles.every(p => rowsByProfile[p].has(id))) findings.push(fail('OVERLAY-INSERT-COLLIDES', src.id + ':' + id, 'AG inserts row "' + id + '" but upstream already defines a row with that id in ' + parsedProfiles.join('/')))
    }
    for (const [id, expected] of Object.entries(policy.overlay.insertModules?.[src.id] ?? {})) {
      const ref = ex.insert.get(id)
      const kind = expected.startsWith(NS) ? 'package' : 'file'
      if (ref?.kind !== kind || ref.value !== expected)
        findings.push(fail('OVERLAY-INSERT-MODULE', src.id + ':' + id, 'the reviewed insert must load ' + expected, { expected, actual: ref?.value ?? null }))
    }
    // The reviewed overlay: any entry added or dropped since the policy was pinned fails until re-pinned.
    const rec = policy.overlay.recorded?.[src.id]
    if (!rec) findings.push(fail('OVERLAY-NOT-RECORDED', src.id, 'the policy records no reviewed overlay for this source', { repin: { at: 'overlay.recorded["' + src.id + '"]', set: evaluated } }))
    else
      for (const kind of Object.keys(evaluated)) {
        const want = rec[kind] ?? []
        // Never suggest a re-pin that removes a required disable or a required insertion.
        const required = src.id === 'host.patch' ? policy.overlay.hostDisabled : src.id === 'worker.patch' ? policy.overlay.sdkWebDisabled ?? [] : []
        const dropsDisable = kind === 'disabled' && required.some(x => !ex.disabled.has(x))
        const dropsInsert = kind === 'insert' && Object.keys(policy.overlay.insertModules?.[src.id] ?? {}).some(id => !ex.insert.has(id))
        const repin = dropsDisable || dropsInsert ? undefined : { at: 'overlay.recorded["' + src.id + '"].' + kind, set: evaluated[kind] }
        for (const id of evaluated[kind].filter(x => !want.includes(x))) {
          const via = ex.origin.get(kind + ':' + id)
          findings.push(fail('OVERLAY-UNREGISTERED', src.id + ':' + kind + ':' + id, src.file + ' ' + src.fn + '() now has ' + kind + ' entry "' + id + '"' + (via ? ' (spread in through ' + via + ')' : '') + ', which the reviewed overlay does not: review it, then re-pin', { ...(repin ? { repin } : {}), ...(via ? { spread: via } : {}) }))
        }
        for (const id of want.filter(x => !evaluated[kind].includes(x))) findings.push(fail('OVERLAY-RECORDED-GONE', src.id + ':' + kind + ':' + id, 'the reviewed overlay has ' + kind + ' entry "' + id + '", which ' + src.file + ' ' + src.fn + '() no longer produces', repin ? { repin } : {}))
      }
  }
  const sourceIds = new Set(policy.overlay.sources.map(s => s.id))
  for (const key of ['recorded', 'spreads', 'knownAbsent', 'optionalTargets', 'insertModules'])
    for (const id of Object.keys(policy.overlay[key] ?? {}))
      if (!sourceIds.has(id)) findings.push(fail('OVERLAY-POLICY-STALE', id, 'overlay.' + key + ' has an entry for "' + id + '", which is not a registered overlay source: drop it or register the source'))
  // Rows written anywhere else (another function, an unregistered module, rows appended outside patch()) are unreviewed.
  findings.push(...unattributedRows(runtimeRoot, policy, regions))
  for (const id of policy.overlay.baseServices ?? []) {
    for (const profile of ['desktop', 'sdk', 'sdk-minimal']) {
      const rows = rowsByProfile[profile]
      if (!rows || rows.has(id) !== (profile !== 'sdk-minimal'))
        findings.push(fail('OVERLAY-BASE-SERVICE', profile + ':' + id, 'expected service only in the desktop and tool-capable SDK profiles'))
    }
  }
  for (const id of policy.overlay.sdkWebDisabled ?? []) {
    if (!out.overlay['worker.patch']?.disabled.includes(id))
      findings.push(fail('OVERLAY-SDK-DISABLE-LOST', id, 'the SDK worker no longer disables "' + id + '"'))
    if (rowsByProfile.sdk && !rowsByProfile.sdk.has(id))
      findings.push(fail('OVERLAY-SDK-DISABLE-DEAD', id, 'the tool-capable SDK profile has no "' + id + '" row'))
  }
  for (const id of policy.overlay.hostDisabled)
    if (!hostDisabled.has(id)) findings.push(fail('OVERLAY-HOST-DISABLE-LOST', id, 'the AG host no longer disables "' + id + '" (account, telemetry, branding or routing surface may be live again)'))
  for (const id of policy.overlay.hostDisabled)
    if (rowsByProfile.desktop && !rowsByProfile.desktop.has(id)) findings.push(fail('OVERLAY-HOST-DISABLE-DEAD', id, 'upstream has no "' + id + '" row in the desktop profile: the AG disable is dead'))
  for (const id of hostDisabled)
    if (!policy.overlay.hostDisabled.includes(id)) findings.push(fail('OVERLAY-HOST-DISABLE-NEW', id, 'host.mjs disables "' + id + '", which the policy does not list'))
  out.engine = ag.pkg(NS + 'dsh')?.version ?? null
  return { findings, ...out, rowsByProfile }
}
/**
 * presets.mjs is AG's own data module. It is evaluated only with --probe, in a child `node` (this machine's) under
 * --permission: it may read that one file and nothing else, cannot write, spawn, load addons or open sockets, and
 * code generation from strings is off. This gate refuses an obviously impure file before anything runs.
 */
export function gatePresets(runtimeRoot) {
  const file = path.join(runtimeRoot, 'presets.mjs')
  if (!isFile(file)) return { reason: 'presets.mjs is not shipped' }
  const src = maskCode(readText(file))
  const impure = /\bimport\b(?!\.meta\b)|\brequire\s*\(|\bprocess\b|\bfetch\s*\(|\beval\s*\(|\bFunction\b|child_process|\bfs\b|\bglobalThis\b|\bconstructor\b/.exec(src)
  if (impure) return { reason: 'presets.mjs is not a pure data module (found "' + impure[0].trim() + '"); refusing to evaluate it' }
  return { file }
}
const PRESETS_EVAL =
  "const u=process.argv[1];let out;try{const m=await import(u);const c=typeof m.compaction==='function'?m.compaction():null;const perms={};" +
  "for(const mode of ['read','workspace','ask','full']){try{perms[mode]={rows:typeof m.permissions==='function'?m.permissions(mode,'en'):null}}" +
  "catch(e){perms[mode]={error:String(e&&e.message||e).slice(0,200)}}}out={ok:true,compaction:c,permissions:perms}}" +
  "catch(e){out={ok:false,code:e&&e.code||null,message:String(e&&e.message||e).split('\\n')[0].slice(0,200)}}" +
  "process.stdout.write(JSON.stringify(out)+'\\n',()=>process.exit(0))"
/** Evaluate presets.mjs in the sandbox described above. Returns {ok, compaction, permissions} or {ok:false, ...}. */
export function evaluatePresetsSandboxed(file, { timeoutMs = 20000, node = process.execPath } = {}) {
  const r = spawnSync(
    node,
    ['--permission', '--allow-fs-read=' + file, '--disallow-code-generation-from-strings', '--input-type=module', '-e', PRESETS_EVAL, pathToFileURL(file).href],
    {
      cwd: path.dirname(file),
      env: { NO_COLOR: '1', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {}) },
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 1 << 20
    }
  )
  try {
    return JSON.parse((r.stdout ?? '').trim().split('\n').pop() ?? '')
  } catch {
    return { ok: false, code: r.error?.code ?? (r.signal ? 'SIGNAL:' + r.signal : 'EXIT:' + r.status), message: String(r.stderr ?? '').split('\n').find(l => l.trim())?.slice(0, 200) ?? '' }
  }
}
/** Compare what presets.mjs returns with the static extraction and with the policy's compaction. */
export function comparePresets(result, policy, extracted) {
  const findings = []
  if (!result?.ok) return { findings: [fail('PRESETS-EVAL', 'presets.mjs', 'presets.mjs could not be evaluated in the sandbox: ' + (result?.code ?? '') + ' ' + (result?.message ?? ''))] }
  const c = result.compaction
  if (!c || c.id !== 'compaction-basic') findings.push(fail('PRESETS-COMPACTION', 'compaction()', 'compaction() does not return the compaction-basic row'))
  else if (stable(c.config) !== stable(policy.compaction)) findings.push(fail('PRESETS-COMPACTION', 'compaction()', 'compaction config differs from the policy (staged presets would be stale)', { expected: policy.compaction, actual: c.config }))
  for (const mode of ['read', 'workspace', 'ask', 'full']) {
    const got = result.permissions?.[mode]
    if (!got || got.error !== undefined) {
      findings.push(fail('PRESETS-PERMISSIONS', mode, 'permissions("' + mode + '") threw: ' + (got?.error ?? 'no result')))
      continue
    }
    const rows = Array.isArray(got.rows) ? got.rows : []
    const ids = new Set()
    for (const r of rows) {
      if (r?.id) ids.add(r.id)
      for (const x of r?.insert ?? []) ids.add(x?.id)
    }
    const want = new Set([...(extracted?.config ?? []), ...(extracted?.insert ?? [])])
    for (const id of want) if (!ids.has(id)) findings.push(fail('PRESETS-EXTRACTION', mode + ':' + id, 'static extraction found row "' + id + '" but permissions() does not return it'))
    for (const id of ids) if (!want.has(id)) findings.push(fail('PRESETS-EXTRACTION', mode + ':' + id, 'permissions() returns row "' + id + '" that static extraction missed'))
    const perm = rows.find(r => r?.id === 'permission')
    if (!perm?.config?.presets?.['always-ask'] || !perm.config.presets['read-only'] || !perm.config.presets['workspace-write'] || !perm.config.presets['danger-full-access'])
      findings.push(fail('PRESETS-PERMISSIONS', mode, 'permission row does not define the four permission presets'))
  }
  return { findings }
}

// ════════════════════════════════════════════════════════════════════════════
// 12. Adapters: packaged vs source, set drift, and the import contract with the engine
// ════════════════════════════════════════════════════════════════════════════
function listAdapterFiles(runtimeRoot, policy) {
  const top = []
  const ui = []
  try {
    for (const e of fs.readdirSync(runtimeRoot, { withFileTypes: true })) if (e.isFile() && /\.mjs$/.test(e.name)) top.push(e.name)
  } catch {
    /* handled by caller */
  }
  try {
    for (const e of fs.readdirSync(path.join(runtimeRoot, policy.adapters.uiDir), { withFileTypes: true })) if (e.isFile()) ui.push(e.name)
  } catch {
    /* handled by caller */
  }
  return { top: top.sort(cmp), ui: ui.sort(cmp) }
}
export function checkRuntimeTop(runtimeRoot, policy) {
  const findings = []
  let names = []
  try {
    names = fs.readdirSync(runtimeRoot).sort(cmp)
  } catch (e) {
    return { findings: [fail('TOP-UNREADABLE', '.', 'runtime root cannot be listed: ' + (e.code ?? e.message))], names }
  }
  const have = new Set(names)
  const adapters = listAdapterFiles(runtimeRoot, policy)
  for (const n of [...policy.top.required, ...policy.adapters.top, policy.adapters.uiDir]) if (!have.has(n)) findings.push(fail('TOP-MISSING', n, 'required runtime entry is missing'))
  for (const n of policy.adapters.ui) if (!adapters.ui.includes(n)) findings.push(fail('TOP-MISSING', policy.adapters.uiDir + '/' + n, 'required adapter file is missing'))
  const known = new Set([...policy.top.required, ...policy.top.optional, ...policy.adapters.top, policy.adapters.uiDir])
  for (const n of names)
    if (!known.has(n))
      findings.push(
        fail('TOP-UNKNOWN', n, 'runtime entry is not in the policy (an unregistered adapter or a stray file): review it, then register it', {
          repin: { at: /\.mjs$/.test(n) ? 'adapters.top' : 'top.optional', add: n }
        })
      )
  for (const n of adapters.ui)
    if (!policy.adapters.ui.includes(n))
      findings.push(fail('TOP-UNKNOWN', policy.adapters.uiDir + '/' + n, 'adapter UI file is not in the policy: review it, then register it', { repin: { at: 'adapters.ui', add: n } }))
  return { findings, names, adapters }
}
/** Packaged adapters must equal the desktop sources they were built from. */
export function checkAdapterSources(runtimeRoot, desktopDir, policy) {
  const findings = []
  const src = path.join(desktopDir, policy.adapters.sourceDir)
  if (!isDir(src)) return { findings: [fail('ADAPTER-SOURCE-MISSING', policy.adapters.sourceDir, 'desktop runtime source directory not found')], compared: 0 }
  const a = listAdapterFiles(runtimeRoot, policy)
  const s = listAdapterFiles(src, policy)
  let compared = 0
  const comparedPaths = new Set()
  const eq = (rel, abs1, abs2) => {
    compared++
    comparedPaths.add(rel)
    const retired = policy.adapters.retiredSources?.[rel]
    if (retired !== undefined) {
      if (!isHex64(retired) || !isFile(abs2) || sha256File(abs2) !== retired)
        findings.push(fail('ADAPTER-RETIRED-SOURCE-DRIFT', rel, 'retained historical source differs from its reviewed bytes'))
      if (exists(abs1)) findings.push(fail('ADAPTER-RETIRED-SHIPPED', rel, 'retired adapter must not be packaged'))
      return
    }
    if (!isFile(abs1)) return findings.push(fail('ADAPTER-MISSING-AG', rel, 'source file has no packaged copy'))
    if (!isFile(abs2)) return findings.push(fail('ADAPTER-MISSING-SOURCE', rel, 'packaged file has no source in desktop/' + policy.adapters.sourceDir))
    if (sha256File(abs1) !== sha256File(abs2)) findings.push(fail('ADAPTER-STALE', rel, 'packaged adapter differs from desktop source (rebuild needed, or the source changed after the build)'))
  }
  for (const n of new Set([...a.top, ...s.top])) eq(n, path.join(runtimeRoot, n), path.join(src, n))
  for (const n of new Set([...a.ui, ...s.ui])) eq(policy.adapters.uiDir + '/' + n, path.join(runtimeRoot, policy.adapters.uiDir, n), path.join(src, policy.adapters.uiDir, n))
  for (const rel of Object.keys(policy.adapters.retiredSources ?? {}))
    if (!comparedPaths.has(rel)) eq(rel, path.join(runtimeRoot, rel), path.join(src, rel))
  if (policy.runtimeInputs?.clientMarkers?.length) {
    const rel = policy.adapters.styles.client
    const file = path.join(runtimeRoot, rel)
    const client = isFile(file) ? readText(file) : ''
    for (const marker of policy.runtimeInputs.clientMarkers)
      if (!client.includes(marker)) findings.push(fail('ADAPTER-CLIENT-STALE', rel, 'generated client lacks ' + JSON.stringify(marker)))
  }
  return { findings, compared }
}
/** Adapter ESM modules, relative to the runtime root: top-level .mjs, then ag-ui/*.mjs. */
function adapterModules(runtimeRoot, policy) {
  const a = listAdapterFiles(runtimeRoot, policy)
  return [...a.top, ...a.ui.filter(n => n.endsWith('.mjs')).map(n => policy.adapters.uiDir + '/' + n)]
}
/** Bindings a module imports: local name -> {spec, imported} ('default', '*' or the exported name). */
export function importBindings(text) {
  const out = new Map()
  for (const m of stripComments(text).matchAll(/(?:^|[;}])[ \t]*import\s+([^'";]+?)\s+from\s*(['"])([^'"\n]+)\2/gm)) {
    const spec = m[3]
    let clause = m[1].trim()
    const brace = /\{([^}]*)\}/.exec(clause)
    if (brace) {
      for (const item of brace[1].split(',')) {
        const [imported, local] = item.trim().split(/\s+as\s+/)
        if (imported?.trim()) out.set((local ?? imported).trim(), { spec, imported: imported.trim() })
      }
      clause = clause.replace(brace[0], '')
    }
    for (const part of clause.split(',').map(s => s.trim()).filter(Boolean)) {
      const ns = /^\*\s*as\s+([A-Za-z_$][\w$]*)$/.exec(part)
      if (ns) out.set(ns[1], { spec, imported: '*' })
      else if (/^[A-Za-z_$][\w$]*$/.test(part)) out.set(part, { spec, imported: 'default' })
    }
  }
  return out
}
/**
 * The plugins a module mounts with <receiver>.plugin(…), in source order, as "name[()] from <specifier>" (an imported
 * binding, "= * from" / "= default from" for namespace and default imports) or "name from local". A first argument
 * that is not an identifier is "<computed>".
 */
export function extractMounts(text) {
  const masked = maskCode(text)
  const binds = importBindings(text)
  const out = []
  for (const m of masked.matchAll(/\.plugin\s*\(\s*/g)) {
    const rest = masked.slice(m.index + m[0].length)
    const id = /^([A-Za-z_$][\w$]*)(\s*\()?/.exec(rest)
    if (!id) {
      out.push('<computed>')
      continue
    }
    const b = binds.get(id[1])
    // Capture the direct single-identifier guard used by the paused web-search mount.
    // A removed guard, inverted condition or more complex expression must prompt review.
    const guard = /\bif\s*\(\s*(!?)\s*([\w$]+)\s*\)\s*(?:await\s+)?[\w$]+$/.exec(masked.slice(0, m.index))
    const prefix = guard ? 'if (' + guard[1] + guard[2] + ') ' : ''
    const name = prefix + id[1] + (id[2] ? '()' : '')
    out.push(!b ? name + ' from local' : name + (b.imported === id[1] ? '' : ' = ' + b.imported) + ' from ' + b.spec)
  }
  return out
}
/** RG-005: every adapter's plugin mounts equal the reviewed list (adapters.mounts), in order. */
export function checkMounts(runtimeRoot, policy) {
  const findings = []
  const recorded = policy.adapters.mounts ?? {}
  const files = adapterModules(runtimeRoot, policy)
  const mounts = {}
  for (const rel of files) {
    let text
    try {
      text = readText(path.join(runtimeRoot, ...rel.split('/')))
    } catch {
      continue
    }
    const got = extractMounts(text)
    const want = recorded[rel] ?? []
    if (got.length) mounts[rel] = got
    if (stable(got) === stable(want)) continue
    const repin = { at: 'adapters.mounts["' + rel + '"]', set: got }
    const before = findings.length
    for (const x of got.filter(x => !want.includes(x))) findings.push(fail('MOUNT-UNREGISTERED', rel + ': ' + x, rel + ' mounts ' + x + ', which the reviewed mounts do not list: review what it adds to the Host, then re-pin', { repin, file: rel }))
    for (const x of want.filter(x => !got.includes(x))) findings.push(fail('MOUNT-RECORDED-GONE', rel + ': ' + x, 'the reviewed mounts list ' + x + ', which ' + rel + ' no longer mounts', { repin, file: rel }))
    if (findings.length === before) findings.push(fail('MOUNT-ORDER', rel, rel + ' mounts the reviewed plugins in another order or number (' + got.join(', ') + '); the order decides what each plugin finds when it starts', { repin, file: rel }))
  }
  for (const rel of Object.keys(recorded)) if (!files.includes(rel)) for (const x of recorded[rel]) findings.push(fail('MOUNT-RECORDED-GONE', rel + ': ' + x, 'the reviewed mounts list ' + x + ' for ' + rel + ', which is not a shipped adapter module', { file: rel }))
  return { findings, mounts }
}
const EVENT_CALL = /(?<![\w$])((?:[A-Za-z_$][\w$]*\s*\.\s*)*ctx)\s*\.\s*(on|once|off|emit|parallel|serial|waterfall|bail)\s*\(/g
/** The value of a plain string literal (no escapes, no interpolation), or null. */
function stringLiteral(src) {
  const t = (src ?? '').trim()
  const q = t[0]
  if ((q !== "'" && q !== '"' && q !== '`') || t.length < 3 || !t.endsWith(q)) return null
  const s = t.slice(1, -1)
  return s.includes(q) || s.includes('${') || /[\\\n]/.test(s) ? null : s
}
// Preserve literal contents and nested expressions. Only trim comments at argument boundaries.
function eventArgs(text) {
  const args = splitTopLevel(text).map(arg => {
    const code = maskCode(arg)
    return arg.slice(code.length - code.trimStart().length, code.trimEnd().length)
  })
  if (args.at(-1) === '') args.pop()
  return args
}
/** Literal for-of names, with a block or the event call itself as the single statement. */
function loopLiterals(text, masked, name, at) {
  let found = null
  for (const f of masked.matchAll(new RegExp('\\bfor\\s*\\(\\s*(?:const|let)\\s+' + reEscape(name) + '\\s+of\\s*\\[', 'g'))) {
    if (f.index >= at) break
    const head = masked.indexOf('(', f.index)
    const headEnd = matchBrace(text, head)
    const array = f.index + f[0].length - 1
    const end = matchBrace(text, array)
    if (headEnd < 0 || end < 0 || headEnd >= at || masked.slice(end + 1, headEnd).trim()) continue
    const body = headEnd + 1 + masked.slice(headEnd + 1).search(/\S/)
    // Do not attribute a later sibling, a nested callback or an arbitrary
    // iterable expression beginning with a literal array to this loop.
    if (body === at || (masked[body] === '{' && body < at && matchBrace(text, body) > at)) found = array
  }
  if (found === null) return null
  const values = eventArgs(text.slice(found + 1, matchBrace(text, found))).map(stringLiteral)
  return values.length && values.every(v => v !== null) ? values : null
}
/**
 * Keep calls in source order, including repeated and nested registrations. Names are sorted and distinct.
 * The name is the first argument as a string literal, a loop variable over a literal array of names, or (cordis'
 * this-argument form of emit/parallel/serial/waterfall/bail) a string literal second argument. Anything else is unresolved.
 */
export function extractEvents(text) {
  const masked = maskCode(text)
  const names = new Set()
  const calls = []
  const unresolved = []
  for (const m of masked.matchAll(EVENT_CALL)) {
    const call = m[1].replace(/\s/g, '') + '.' + m[2]
    const open = m.index + m[0].length - 1
    const close = matchBrace(text, open)
    const args = close < 0 ? [] : eventArgs(text.slice(open + 1, close))
    const first = stringLiteral(args[0])
    let found = first !== null ? [first] : null
    if (!found && /^[A-Za-z_$][\w$]*$/.test((args[0] ?? '').trim())) found = loopLiterals(text, masked, args[0].trim(), m.index)
    if (!found && !['on', 'once', 'off'].includes(m[2]) && stringLiteral(args[1]) !== null) found = [stringLiteral(args[1])]
    if (!found) {
      unresolved.push({ line: text.slice(0, m.index).split('\n').length, call })
      continue
    }
    for (const n of found) {
      names.add(n)
      calls.push([call, n, args.length])
    }
  }
  return { names: [...names].sort(cmp), calls, unresolved }
}
// Match small reviewed JS fragments as tokens, ignoring layout, comments and choice of quotes.
// A literal containing code stays one token. Never evaluate adapters or shipped dependencies.
function eventTokens(text) {
  const tokens = []
  for (const m of maskCode(text).matchAll(/(['"`])\s*\1|[\w$]+|\S/g)) {
    tokens.push(m[1] ? JSON.stringify(stringLiteral(text.slice(m.index, m.index + m[0].length))) : m[0])
  }
  return tokens
}
function hasEventSite(tokens, site) {
  const wanted = eventTokens(site)
  return tokens.some((token, i) => token === wanted[0] && tokens[i - 1] !== '.' && wanted.every((part, j) => tokens[i + j] === part))
}
// Also used by the package bridge checks. Keep matching on code tokens, including for
// generated bundles whose syntax minification changes whitespace and quote spelling.
export function missingCodeSites(text, sites) {
  const tokens = eventTokens(text)
  return sites.filter(site => !hasEventSite(tokens, site))
}
/**
 * AD-003: every adapter's event set is reviewed and each name occurs in unmodified engine JS.
 * For Auto review, linked search and instruction holds, check individual calls and both sides too.
 */
export function checkEvents(ag, runtimeRoot, policy) {
  const findings = []
  const recorded = policy.adapters.events ?? {}
  const reviewed = policy.adapters.eventCalls ?? {}
  const sites = new Map(Object.entries(policy.adapters.eventSites ?? {}))
  const checkSites = (rel, text) => {
    if (!sites.has(rel)) return
    const tokens = eventTokens(text)
    for (const site of sites.get(rel)) if (!hasEventSite(tokens, site))
      findings.push(fail('EVENT-SITE-DRIFT', rel + ': ' + site, 'reviewed event registration or dispatch is missing or changed', { file: rel }))
    sites.delete(rel)
  }
  const files = adapterModules(runtimeRoot, policy)
  const hooked = new Map()
  for (const rel of files) {
    let text
    try {
      text = readText(path.join(runtimeRoot, ...rel.split('/')))
    } catch {
      findings.push(fail('EVENT-UNREADABLE', rel, 'cannot read the shipped adapter to verify its event registrations', { file: rel }))
      continue
    }
    checkSites(rel, text)
    const { names, calls, unresolved } = extractEvents(text)
    if (reviewed[rel] && stable(calls) !== stable(reviewed[rel]))
      findings.push(fail('EVENT-CALL-DRIFT', rel, 'event receiver, method, name, argument count, order or multiplicity changed', { file: rel, expected: reviewed[rel], actual: calls }))
    for (const u of unresolved) findings.push(fail('EVENT-UNRESOLVED', rel + ':' + u.line, u.call + '() names its event with a computed value, so the engine contract cannot be checked statically', { file: rel }))
    const want = [...(recorded[rel] ?? [])].sort(cmp)
    const extra = reviewed[rel] ? { file: rel } : { file: rel, repin: { at: 'adapters.events["' + rel + '"]', set: names } }
    for (const n of names.filter(x => !want.includes(x))) findings.push(fail('EVENT-UNREGISTERED', rel + ': ' + n, rel + ' hooks or emits unreviewed engine event "' + n + '"', extra))
    for (const n of want.filter(x => !names.includes(x))) findings.push(fail('EVENT-RECORDED-GONE', rel + ': ' + n, 'the reviewed events list "' + n + '" for ' + rel + ', which no longer hooks or emits it', extra))
    for (const n of names) hooked.set(n, [...(hooked.get(n) ?? []), rel])
  }
  for (const rel of Object.keys(recorded)) if (!files.includes(rel)) for (const n of recorded[rel]) findings.push(fail('EVENT-RECORDED-GONE', rel + ': ' + n, 'the reviewed events list "' + n + '" for ' + rel + ', which is not a shipped adapter module', { file: rel }))
  const modified = new Set(policy.mods.map(m => m.path))
  const missing = new Set(hooked.keys())
  let read = 0
  for (const rel of [...ag.idx.files.keys()].sort(cmp)) {
    if (!missing.size && !sites.size) break
    if (!missing.size && !sites.has(rel)) continue
    if (!rel.startsWith(NS) || !/\.[cm]?js$/.test(rel) || modified.has(rel)) continue
    let t
    try {
      t = fs.readFileSync(path.join(ag.nm, ...rel.split('/')), 'utf8')
    } catch {
      continue
    }
    read++
    checkSites(rel, t)
    for (const n of [...missing]) if (t.includes("'" + n + "'") || t.includes('"' + n + '"') || t.includes('`' + n + '`')) missing.delete(n)
  }
  for (const rel of sites.keys()) findings.push(fail('EVENT-SITE-MISSING', rel, 'required event source must be shipped and readable, with engine files unmodified by AG', { file: rel }))
  for (const n of [...missing].sort(cmp)) findings.push(fail('EVENT-NOT-IN-ENGINE', n, 'no shipped engine module names event "' + n + '" (hooked or emitted by ' + hooked.get(n).join(', ') + '): the hook would never fire, or the emit reaches no listener', { files: hooked.get(n) }))
  return { findings, events: hooked.size, engineFilesRead: read }
}
/** The CSS files a client generator reads with read('<path>.css'), in source order (calls in comments and strings are ignored). */
export function styleReads(text) {
  const masked = maskCode(text)
  return [...text.matchAll(/(?<![\w$.])read\(\s*(['"])([^'"\n]+\.css)\1\s*\)/g)].filter(m => masked[m.index] === text[m.index]).map(m => m[2])
}
/**
 * AD-004: the packaged AG client carries the current text of every reviewed AG style source (the UI overrides the
 * generator bundles verbatim), so a client that was not regenerated after a style edit fails. Every CSS file the
 * generator reads must be reviewed: a verbatim source, or a token source it only reads values from.
 */
export function checkStyleSources(runtimeRoot, desktopDir, policy) {
  const spec = policy.adapters.styles
  if (!spec) return { status: 'N/A', reason: 'the policy records no AG style sources (adapters.styles)' }
  const findings = []
  const script = 'scripts/' + spec.generator
  const scriptPath = path.join(desktopDir, ...script.split('/'))
  if (!isFile(scriptPath)) return { findings: [fail('STYLE-GENERATOR-MISSING', script, 'the client generator is missing, so the bundled style sources cannot be checked')] }
  const reads = styleReads(readText(scriptPath))
  const tokens = Object.keys(spec.tokenSources ?? {})
  const repin = { at: 'adapters.styles', set: { sources: reads.filter(r => !tokens.includes(r)), tokenSources: tokens.filter(r => reads.includes(r)) } }
  for (const r of reads.filter(x => !spec.sources.includes(x) && !tokens.includes(x))) findings.push(fail('STYLE-SOURCE-UNREVIEWED', r, script + ' bundles ' + r + ', which the reviewed style sources do not list: review what it adds to the client, then re-pin', { repin }))
  for (const r of [...spec.sources, ...tokens].filter(x => !reads.includes(x))) findings.push(fail('STYLE-SOURCE-GONE', r, 'the reviewed style sources list ' + r + ', which ' + script + ' no longer reads', { repin }))
  const clientPath = path.join(runtimeRoot, ...spec.client.split('/'))
  if (!isFile(clientPath)) return { findings: [...findings, fail('STYLE-CLIENT-MISSING', spec.client, 'the packaged client that should carry the AG styles is not shipped')], checked: 0 }
  const client = readText(clientPath)
  let checked = 0
  for (const r of spec.sources.filter(x => reads.includes(x))) {
    const abs = path.resolve(desktopDir, r)
    if (!isInside(abs, desktopDir)) {
      findings.push(fail('STYLE-SOURCE-OUTSIDE', r, 'a verbatim style source must lie inside the desktop directory; it was not read'))
      continue
    }
    if (!isFile(abs)) {
      findings.push(fail('STYLE-SOURCE-MISSING', r, script + ' reads it, but it does not exist'))
      continue
    }
    checked++
    if (!client.includes(readText(abs).trim())) findings.push(fail('STYLE-STALE', r, 'the packaged ' + spec.client + ' does not carry the current text of ' + r + ': regenerate the client (' + script + ') and restage', { file: r }))
  }
  return { findings, checked, reads: reads.length }
}

// Named-export scanner for plain-JS ESM entries (best effort; never guesses silently).
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;{}])\/\/[^\n]*/g, '$1')
}
const BUILTINS = new Set(builtinModules.map(m => m.replace(/^node:/, '').split('/')[0]))
export function exportsOf(ag, entryRel, seen = new Set(), depth = 0) {
  const result = { names: new Set(), hasDefault: false, unknown: [] }
  if (seen.has(entryRel) || depth > 8) return result
  seen.add(entryRel)
  if (!ag.has(entryRel)) {
    result.unknown.push('entry not shipped: ' + entryRel)
    return result
  }
  const src = stripComments(ag.text(entryRel))
  const dir = path.posix.dirname(entryRel)
  for (const m of src.matchAll(/\bexport\s*\{([^}]*)\}\s*(?:from\s*(['"])([^'"]+)\2)?/g))
    for (const item of m[1].split(',')) {
      const parts = item.trim().split(/\s+as\s+/)
      const name = (parts[1] ?? parts[0]).trim()
      if (!name) continue
      if (name === 'default') result.hasDefault = true
      else result.names.add(name)
    }
  for (const m of src.matchAll(/\bexport\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) result.names.add(m[1])
  for (const m of src.matchAll(/\bexport\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from/g)) result.names.add(m[1])
  if (/\bexport\s+default\b/.test(src)) result.hasDefault = true
  if (/\bmodule\.exports\b/.test(src)) result.unknown.push('CommonJS module.exports in ' + entryRel)
  for (const m of src.matchAll(/\bexports\.([A-Za-z_$][\w$]*)\s*=/g)) result.names.add(m[1])
  for (const m of src.matchAll(/Object\.defineProperty\(\s*exports\s*,\s*["']([\w$]+)["']/g)) result.names.add(m[1])
  for (const m of src.matchAll(/\bexport\s*\*\s*from\s*(['"])([^'"]+)\1/g)) {
    const spec = m[2]
    let next = null
    if (spec.startsWith('.')) {
      const base = path.posix.normalize(dir + '/' + spec)
      next = [base, base + '.js', base + '/index.js'].find(c => ag.has(c)) ?? null
    } else {
      const { pkg, subpath } = splitSpecifier(spec)
      const dep = ag.idx.packages.get(pkg)
      const t = dep?.pj ? resolveExport(dep.pj, subpath, ['node', 'import', 'default']) : null
      next = t ? dep.dir + '/' + t : null
    }
    if (!next) {
      result.unknown.push('cannot follow export * from ' + spec + ' in ' + entryRel)
      continue
    }
    const sub = exportsOf(ag, next, seen, depth + 1)
    for (const n of sub.names) result.names.add(n)
    result.unknown.push(...sub.unknown)
  }
  return result
}
/** What the AG ESM adapters import from bare specifiers, and whether the engine still provides it. */
export function checkImportContract(ag, runtimeRoot, policy) {
  const findings = []
  const stats = { files: 0, specifiers: 0, names: 0, verified: 0, unverified: 0 }
  const files = []
  const a = listAdapterFiles(runtimeRoot, policy)
  for (const n of a.top) files.push(n)
  for (const n of a.ui) if (n.endsWith('.mjs')) files.push(policy.adapters.uiDir + '/' + n)
  const wanted = new Map()
  // Profile locking defers the built-in lookup until launch. Static ESM import
  // scanning misses it, and the auditor's Node can differ from the shipped one.
  const profile = 'startup-recovery.mjs'
  const lockRequired = policy.adapters.top.includes(profile)
  if (lockRequired) {
    // Only SQLite receives the extended spelling. Identity, expected owner and journal
    // checks still use the original file. A lookup in an unrelated helper is insufficient.
    const source = files.includes(profile) ? readText(path.join(runtimeRoot, profile)) : ''
    const lock = functionBody(source, 'lockProfileFile') ?? ''
    for (const site of missingCodeSites(lock, [
      'const long = process.platform === "win32" && file.length >= 260 ' +
      'if (long && !localDrivePath(file)) throw Error("Profile unavailable") const before = identity(file)',
      'if (expected !== undefined && expected !== before) throw Error("Profile changed")',
      'for (const suffix of ["-journal", "-wal", "-shm"]) ' +
      'if (lstatSync(file + suffix, { throwIfNoEntry: false })) throw Error("Unexpected journal")',
      'const { DatabaseSync } = process.getBuiltinModule("node:sqlite") ' +
      'const db = new DatabaseSync(long ? toNamespacedPath(file) : file, { timeout: 0 })',
      'db.exec("PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE") const id = identity(file)',
      'if (!id || (before && before !== id) || !db.isTransaction) throw Error("Profile changed") owners.add(db)',
      'if (!owners.has(db) || !db.isTransaction || identity(file) !== id) throw Error("Profile changed") ' +
      'db.close() owners.delete(db)'
    ]))
      findings.push(fail('IMPORT-PROFILE-LOCK', profile, 'missing profile lock operation: ' + site))
    stats.profileLock = 'node:sqlite#DatabaseSync'
  }
  for (const rel of files) {
    stats.files++
    const src = stripComments(readText(path.join(runtimeRoot, rel)))
    const add = (spec, names, from) => {
      if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('node:') || BUILTINS.has(spec.split('/')[0])) return
      const key = spec
      if (!wanted.has(key)) wanted.set(key, { names: new Map(), files: new Set() })
      const w = wanted.get(key)
      w.files.add(rel)
      for (const n of names) if (!w.names.has(n)) w.names.set(n, new Set())
      for (const n of names) w.names.get(n).add(rel)
    }
    // Static declarations start a statement; anchoring avoids the word "import" inside string literals.
    for (const m of src.matchAll(/(?:^|[;}])[ \t]*import\s+([^'";]+?)\s+from\s*(['"])([^'"\n]+)\2/gm)) {
      const clause = m[1].trim()
      const names = []
      const brace = /\{([^}]*)\}/.exec(clause)
      if (brace) for (const item of brace[1].split(',')) if (item.trim()) names.push(item.trim().split(/\s+as\s+/)[0].trim())
      const head = clause.replace(/\{[^}]*\}/, '').replace(/,/g, ' ').trim()
      if (head && !head.startsWith('*')) names.push('default')
      add(m[3], names, rel)
    }
    for (const m of src.matchAll(/(?:^|[;}])[ \t]*import[ \t]*(['"])([^'"\n]+)\1/gm)) add(m[2], [], rel)
    for (const m of src.matchAll(/(?<![\w$.])(?:import|require)\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g)) add(m[2], [], rel)
  }
  for (const [spec, w] of [...wanted].sort((x, y) => cmp(x[0], y[0]))) {
    stats.specifiers++
    const { pkg, subpath } = splitSpecifier(spec)
    const dep = ag.idx.packages.get(pkg)
    if (!dep) {
      findings.push(fail('IMPORT-PKG-MISSING', spec, 'imported by ' + [...w.files].join(', ') + ' but the package is not installed'))
      continue
    }
    const target = dep.pj ? resolveExport(dep.pj, subpath, ['node', 'import', 'default']) : null
    const entry = target ? dep.dir + '/' + target : null
    if (!entry || !ag.has(entry)) {
      findings.push(fail('IMPORT-SUBPATH', spec, 'does not resolve to a shipped file (imported by ' + [...w.files].join(', ') + ')'))
      continue
    }
    if (!w.names.size) continue
    const ex = exportsOf(ag, entry)
    for (const [name] of w.names) {
      stats.names++
      if (name === 'default') {
        if (ex.hasDefault) stats.verified++
        else if (ex.unknown.length) {
          stats.unverified++
          findings.push(warn('IMPORT-UNVERIFIED', spec + '#default', 'cannot prove a default export statically: ' + ex.unknown[0]))
        } else findings.push(fail('IMPORT-NAME-MISSING', spec + '#default', 'module has no default export (imported by ' + [...w.names.get(name)].join(', ') + ')'))
      } else if (ex.names.has(name)) stats.verified++
      else if (ex.unknown.length) {
        stats.unverified++
        findings.push(warn('IMPORT-UNVERIFIED', spec + '#' + name, 'cannot prove this export statically: ' + ex.unknown[0]))
      } else findings.push(fail('IMPORT-NAME-MISSING', spec + '#' + name, 'engine no longer exports "' + name + '" (imported by ' + [...w.names.get(name)].join(', ') + ')'))
    }
  }
  const specifiers = [...wanted.keys()]
  if (lockRequired) specifiers.push('node:sqlite')
  return { findings, stats, specifiers: specifiers.sort(cmp) }
}

// ════════════════════════════════════════════════════════════════════════════
// 13. Desktop manifests: pins, lock, fingerprint, engine stamp, build-script pins
// ════════════════════════════════════════════════════════════════════════════
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
/**
 * Relative imports and literal file reads of a build module: static and side-effect imports, re-exports, dynamic
 * import('…'), and literal files it reads or copies (readFileSync(new URL('…', import.meta.url)) and the like).
 * Type-only imports load nothing. Paths computed at run time are not followed.
 * Matches inside comments and strings are ignored. Returns specifiers that start with ./ or ../.
 */
export function localImports(text) {
  const masked = maskCode(text)
  const out = []
  const code = i => masked[i] === text[i]
  const take = (re, specGroup, typeGroup) => {
    for (const m of text.matchAll(re)) {
      if (!code(m.index) || (typeGroup && m[typeGroup])) continue
      const spec = m[specGroup]
      if (spec.startsWith('./') || spec.startsWith('../')) out.push(spec)
    }
  }
  take(/\bimport\s+(type\b)?[^'";]*?\bfrom\s*(['"])([^'"\n]+)\2/g, 3, 1)
  take(/\bimport\s*(['"])([^'"\n]+)\1/g, 2)
  take(/\bexport\s+(type\b)?[^'";=()]*?\bfrom\s*(['"])([^'"\n]+)\2/g, 3, 1)
  take(/\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g, 2)
  // a literal file the module reads or copies (a bare new URL('./x', import.meta.url) is only a reference)
  const READ = '\\b(?:readFileSync|readFile|createReadStream|copyFileSync|copyFile|cpSync|cp)\\(\\s*'
  take(new RegExp(READ + 'new URL\\(\\s*([\'"])([^\'"\\n]+)\\1\\s*,\\s*import\\.meta\\.url\\s*\\)', 'g'), 2)
  take(new RegExp(READ + 'join\\(\\s*import\\.meta\\.dirname\\s*,\\s*([\'"])([^\'"\\n]+)\\1\\s*\\)', 'g'), 2)
  return [...new Set(out)]
}
/**
 * Every desktop file the stamp entry (scripts/runtime.mjs) reaches through relative imports and literal reads.
 * Keys are relative to desktop/scripts, as runtime.mjs writes its stamp list. Nothing outside the desktop directory
 * is read: such a reference is listed in `outside`.
 */
export function stampClosure(desktopDir, entry) {
  const scripts = path.join(desktopDir, 'scripts')
  const files = new Map()
  const outside = []
  const missing = []
  const queue = [[entry, null]]
  while (queue.length) {
    const [rel, from] = queue.shift()
    if (files.has(rel)) {
      if (from && !files.get(rel).from.includes(from)) files.get(rel).from.push(from)
      continue
    }
    const abs = path.resolve(scripts, ...rel.split('/'))
    if (!isInside(abs, desktopDir) || abs === path.resolve(desktopDir)) {
      outside.push({ rel, from })
      continue
    }
    if (!isFile(abs)) {
      missing.push({ rel, from })
      continue
    }
    files.set(rel, { from: from ? [from] : [] })
    if (!/\.(?:mjs|cjs|js|mts|cts|ts)$/.test(rel)) continue
    for (const spec of localImports(readRaw(abs))) queue.push([path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)), rel])
  }
  return { entry, files, outside, missing }
}
/** Split a parameter or argument list at its top-level commas (strings, comments and nested brackets kept whole). */
export function splitTopLevel(src) {
  const masked = maskCode(src)
  const out = []
  let depth = 0
  let from = 0
  for (let i = 0; i < masked.length; i++) {
    const c = masked[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ',' && depth === 0) {
      out.push(src.slice(from, i).trim())
      from = i + 1
    }
  }
  const last = src.slice(from).trim()
  if (last || out.length) out.push(last)
  return out
}
/** The named function declaration whose body contains `offset`: {name, params, declStart, start, end}, or null. */
function enclosingFunction(text, masked, offset) {
  let best = null
  for (const m of masked.matchAll(/(?:^|[^\w$.])(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (m.index >= offset) break
    const paren = m.index + m[0].length - 1
    const endParen = matchBrace(text, paren)
    const brace = endParen < 0 ? -1 : masked.indexOf('{', endParen)
    const end = brace < 0 ? -1 : matchBrace(text, brace)
    if (brace >= 0 && end > offset && brace < offset) best = { name: m[1], params: text.slice(paren + 1, endParen), declStart: m.index, start: brace, end: end + 1 }
  }
  return best
}
const FINGERPRINT_READ = /^readFileSync\(\s*join\(\s*[A-Za-z_$][\w$]*\s*,\s*(['"])\.fingerprint\1\s*\)\s*,\s*(['"])utf-?8\2\s*\)$/
const PLATFORM_DEFAULT = "process.platform+'-'+process.arch"
/**
 * The ordered literal list runtime.mjs hashes into engine-version, in either form the build has used:
 *   inline   sha(readFileSync(join(source, '.fingerprint'), 'utf8') + [ '…', … ].map(f => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n'))
 *   function export function engineVersion(install, base = import.meta.url, platform = process.platform + '-' + process.arch) {
 *              return sha(install + [ '…', … ].map(f => readFileSync(new URL(f, base), 'utf8')).join('\n') + '\n' + platform)
 *            }
 *            called exactly once in runtime.mjs, as engineVersion(readFileSync(join(source, '.fingerprint'), 'utf8')), so
 *            the defaults apply: the files resolve next to runtime.mjs and the stamp ends with the build machine's
 *            platform-arch, which for a packaged runtime is its target. The platform suffix is optional in this form.
 * Returns {list, line, form, fn?, platform}; platform says whether '\n' + <platform-arch> ends the stamp. Anything else
 * (no such expression, two of them, a non-literal element, other defaults, other call arguments) is an error, never a guess.
 */
export function deriveStampList(text) {
  const masked = maskCode(text)
  const tails = [...text.matchAll(/\]\s*\.map\(\s*\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>\s*readFileSync\(\s*new URL\(\s*\1\s*,\s*(import\.meta\.url|[A-Za-z_$][\w$]*)\s*\)\s*,\s*(['"])utf-?8\3\s*\)\s*\)\s*\.join\(\s*(['"])\\n\4\s*\)/g)].filter(m => masked[m.index] === ']')
  if (tails.length !== 1) return { error: 'expected exactly one stamp expression ([…].map(file => readFileSync(new URL(file, <base>), \'utf8\')).join(\'\\n\')), found ' + tails.length }
  const tail = tails[0]
  const close = tail.index
  let open = -1
  for (let k = close - 1; k >= Math.max(0, close - 20000); k--) if (masked[k] === '[' && matchBrace(text, k) === close) {
    open = k
    break
  }
  if (open < 0) return { error: 'cannot find the start of the stamp list' }
  const before = text.slice(Math.max(0, open - 400), open)
  const after = text.slice(close + tail[0].length, close + tail[0].length + 400)
  let form = 'inline'
  let fn = null
  let platform = false
  if (tail[2] === 'import.meta.url') {
    if (!/readFileSync\(\s*join\(\s*[A-Za-z_$][\w$]*\s*,\s*(['"])\.fingerprint\1\s*\)\s*,\s*(['"])utf-?8\2\s*\)\s*\+\s*$/.test(before))
      return { error: 'the stamp list is not preceded by the .fingerprint read the stamp starts with' }
    if (!/^\s*\)/.test(after)) return { error: 'the inline stamp expression appends something after the list (only the engineVersion() form may end with the platform)' }
  } else {
    form = 'function'
    const fnc = enclosingFunction(text, masked, close)
    if (!fnc) return { error: 'the stamp list resolves its files against ' + tail[2] + ' but is not inside a named function' }
    const params = splitTopLevel(fnc.params).map(p => {
      const eqAt = maskCode(p).indexOf('=')
      return eqAt < 0 ? { name: p, def: null } : { name: p.slice(0, eqAt).trim(), def: p.slice(eqAt + 1).replace(/\s+/g, '').replaceAll('"', "'") }
    })
    const [install, base, plat] = params
    if (!install || install.def !== null || !/^[A-Za-z_$][\w$]*$/.test(install.name)) return { error: fnc.name + '() must take the install fingerprint as its first parameter, without a default' }
    if (!base || base.name !== tail[2] || base.def !== 'import.meta.url') return { error: fnc.name + '() resolves the stamped files against ' + tail[2] + ', which must be its second parameter with the default import.meta.url' }
    const head = /(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*\+\s*$/.exec(before)
    if (!head || head[1] !== install.name) return { error: 'the stamp list is not preceded by "' + install.name + ' +", the fingerprint the stamp starts with' }
    const suffix = /^\s*\+\s*(['"])\\n\1\s*\+\s*([A-Za-z_$][\w$]*)\s*\)/.exec(after)
    if (suffix) {
      if (!plat || suffix[2] !== plat.name || plat.def !== PLATFORM_DEFAULT) return { error: 'the stamp ends with ' + suffix[2] + ', which must be the third parameter of ' + fnc.name + '() with the default process.platform + \'-\' + process.arch' }
      platform = true
    } else if (!/^\s*\)/.test(after)) return { error: 'the stamp appends something after the list that is not "\\n" + the platform parameter' }
    if (params.length > (platform ? 3 : 2)) return { error: fnc.name + '() takes parameters the stamp does not use: ' + params.slice(platform ? 3 : 2).map(p => p.name).join(', ') }
    // Its defaults decide the stamp only when the build calls it with the fingerprint alone.
    const calls = [...masked.matchAll(new RegExp('(?<![\\w$.])' + reEscape(fnc.name) + '\\s*\\(', 'g'))].filter(m => !/\bfunction\s*$/.test(masked.slice(Math.max(0, m.index - 40), m.index)))
    if (calls.length !== 1) return { error: 'expected exactly one call of ' + fnc.name + '() in runtime.mjs, found ' + calls.length }
    const callOpen = calls[0].index + calls[0][0].length - 1
    const callClose = matchBrace(text, callOpen)
    const args = callClose < 0 ? [] : splitTopLevel(text.slice(callOpen + 1, callClose))
    if (args.length !== 1 || !FINGERPRINT_READ.test(args[0])) return { error: fnc.name + '() must be called with the .fingerprint read as its only argument, so the reviewed defaults apply' }
    fn = fnc.name
  }
  const list = []
  const body = text.slice(open + 1, close)
  const mbody = masked.slice(open + 1, close)
  for (let i = 0; i < body.length; ) {
    if (/[\s,]/.test(mbody[i])) {
      i++
      continue
    }
    const q = body[i]
    if (q !== "'" && q !== '"') return { error: 'the stamp list has a non-literal element near "' + body.slice(i, i + 30) + '"' }
    const end = body.indexOf(q, i + 1)
    const lit = body.slice(i + 1, end)
    if (end < 0 || /[\\\n]/.test(lit)) return { error: 'the stamp list has an unsupported string literal' }
    list.push(lit)
    i = end + 1
  }
  if (!list.length) return { error: 'the stamp list is empty' }
  return { list, line: text.slice(0, open).split('\n').length, form, ...(fn ? { fn } : {}), platform }
}
/** Reads desktop/package.json, pnpm-lock.yaml and the build scripts the checks need. Never throws on absence. */
export function loadDesktop(dir, policy) {
  const d = { dir, pkg: null, lock: null, lockError: null, lockText: null, sources: null, scripts: {}, missing: [], outside: [], stamp: null, closure: null }
  const read = (rel, parse) => {
    const f = path.join(dir, ...rel.split('/'))
    if (!isFile(f)) {
      d.missing.push(rel)
      return null
    }
    return parse(f)
  }
  d.pkg = read('package.json', f => {
    try {
      return readJson(f)
    } catch (e) {
      d.missing.push('package.json (unparseable: ' + e.name + ')')
      return null
    }
  })
  d.lockText = read('pnpm-lock.yaml', readText)
  if (d.lockText !== null) {
    try {
      d.lock = parseLock(d.lockText)
    } catch (e) {
      d.lockError = e.message
    }
  }
  d.sources = read('scripts/dsh-sources.json', f => {
    try {
      return readJson(f)
    } catch {
      return null
    }
  })
  const entry = policy.engineStamp.entry ?? 'runtime.mjs'
  d.closure = stampClosure(dir, entry)
  // A build script is read only from inside the desktop directory; anything else is reported, never read.
  const script = rel => {
    if (d.scripts[rel] !== undefined) return
    const abs = path.resolve(dir, 'scripts', ...rel.split('/'))
    if (!isInside(abs, dir) || abs === path.resolve(dir)) {
      if (!d.outside.includes(rel)) d.outside.push(rel)
      return
    }
    if (!isFile(abs)) {
      if (!d.missing.includes('scripts/' + rel)) d.missing.push('scripts/' + rel)
      return
    }
    d.scripts[rel] = readRaw(abs)
  }
  script(entry)
  for (const f of Object.keys(policy.scriptPins.reviewed ?? {})) script(f)
  d.stamp = d.scripts[entry] === undefined ? { error: 'scripts/' + entry + ' is missing' } : deriveStampList(d.scripts[entry])
  for (const f of [...policy.scriptPins.files, ...policy.engineStamp.files, ...(d.stamp.list ?? []), ...d.closure.files.keys()]) script(f)
  return d
}
export function checkPins(desktop, ag, stock, policy) {
  const findings = []
  const stats = { checked: 0 }
  const pj = desktop.pkg
  const groups = { dependencies: pj.dependencies ?? {}, optionalDependencies: pj.optionalDependencies ?? {} }
  const excl = (policy.lockOptionalExcluded ?? []).map(s => new RegExp(s))
  for (const [group, deps] of Object.entries(groups))
    for (const [name, spec] of Object.entries(deps)) {
      stats.checked++
      if (!EXACT.test(spec)) {
        findings.push(fail('PIN-RANGE', name, group + ' "' + name + '" is "' + spec + '", not an exact version: an install could resolve differently'))
        continue
      }
      for (const [label, tree] of [['AG', ag], ['stock', stock]]) {
        if (!tree) continue
        const p = tree.pkg(name)
        if (excl.some(re => re.test(name))) {
          if (label === 'stock') {
            const f = path.join(tree.nm, ...name.split('/'), 'package.json')
            let v = null
            try {
              v = readJson(f).version
            } catch {
              /* absent */
            }
            if (v === null) findings.push(group === 'optionalDependencies' ? info('PIN-OPTIONAL-ABSENT', name, 'optional pin is not installed in the stock tree') : fail('PIN-MISSING', name, 'pinned dependency is not installed in stock'))
            else if (v !== spec) findings.push(fail('PIN-VERSION', name, 'stock has ' + v + ', package.json pins ' + spec, { expected: spec, actual: v }))
          }
          continue
        }
        if (!p) findings.push(fail('PIN-MISSING', name, 'pinned dependency is not installed in the ' + label + ' tree', { expected: spec }))
        else if (p.version !== spec) findings.push(fail('PIN-VERSION', name, label + ' has ' + p.version + ', package.json pins ' + spec + ' (' + direction(spec, p.version) + ')', { expected: spec, actual: p.version }))
      }
    }
  const engineSpec = (pj.dependencies ?? {})[NS + 'dsh']
  if (engineSpec && engineSpec !== policy.engineRelease) findings.push(fail('PIN-POLICY-ENGINE', NS + 'dsh', 'package.json pins engine ' + engineSpec + ' but the policy was written for ' + policy.engineRelease + ' (modification receipts must be re-reviewed)', { expected: policy.engineRelease, actual: engineSpec }))
  return { findings, stats }
}
export function checkLockAgainstManifest(desktop) {
  const findings = []
  const pj = desktop.pkg
  const imp = desktop.lock.importers['.']
  for (const g of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const want = pj[g] ?? {}
    const have = Object.fromEntries(Object.entries(imp[g] ?? {}).map(([k, v]) => [k, v.specifier]))
    for (const k of setDiff(new Set(Object.keys(want)), new Set(Object.keys(have)))) findings.push(fail('LOCK-MISSING', g + ':' + k, 'package.json declares it but the lockfile importer does not'))
    for (const k of setDiff(new Set(Object.keys(have)), new Set(Object.keys(want)))) findings.push(fail('LOCK-EXTRA', g + ':' + k, 'lockfile importer lists it but package.json does not'))
    for (const k of Object.keys(want)) if (have[k] !== undefined && have[k] !== want[k]) findings.push(fail('LOCK-SPECIFIER', g + ':' + k, 'package.json says ' + want[k] + ', lockfile says ' + have[k]))
  }
  const wantO = pj.pnpm?.overrides ?? {}
  const haveO = desktop.lock.overrides
  for (const k of new Set([...Object.keys(wantO), ...Object.keys(haveO)])) {
    if (!(k in haveO)) findings.push(fail('LOCK-OVERRIDE', k, 'package.json override is not in the lockfile'))
    else if (!(k in wantO)) findings.push(fail('LOCK-OVERRIDE', k, 'lockfile override is not in package.json'))
    else if (String(wantO[k]) !== String(haveO[k])) findings.push(fail('LOCK-OVERRIDE', k, 'override differs: package.json ' + wantO[k] + ', lockfile ' + haveO[k]))
  }
  for (const [key, p] of desktop.lock.packages) if (p.kind !== 'registry') findings.push(fail('LOCK-NONREGISTRY', key, 'lock entry is not a plain registry package with an integrity hash (' + p.kind + ')'))
  return { findings }
}
/** AG/stock installed instances vs the lockfile production closure. */
export function checkAgainstClosure(tree, closure, label) {
  const findings = []
  const byKey = new Map()
  let bundled = 0
  for (const p of tree.idx.packages.values()) {
    if (p.bundled) {
      bundled++
      continue
    }
    const k = (p.name ?? '') + '@' + p.version
    if (!byKey.has(k)) byKey.set(k, [])
    byKey.get(k).push(p.dir)
  }
  for (const [k, r] of closure.required) if (!byKey.has(k)) {
    const other = [...tree.idx.packages.values()].filter(p => p.name === r.name).map(p => p.version)
    findings.push(fail(other.length ? 'CLOSURE-VERSION' : 'CLOSURE-MISSING', k, other.length ? label + ' has ' + r.name + ' at ' + other.join(', ') + ' but the lockfile requires ' + r.version : 'required by the lockfile but not installed in ' + label))
  }
  for (const k of byKey.keys()) if (!closure.required.has(k)) findings.push(fail('CLOSURE-EXTRA', k, label + ' has a package the lockfile production closure does not contain (' + byKey.get(k)[0] + ')'))
  return { findings, installed: byKey.size, required: closure.required.size, bundled }
}
export function recomputeFingerprint(desktopDir) {
  const parts = []
  for (const n of ['package.json', 'pnpm-lock.yaml', '.npmrc']) {
    const f = path.join(desktopDir, n)
    if (!isFile(f)) return { missing: n }
    parts.push(readRaw(f))
  }
  return { value: sha256(parts.join('\n')) }
}
const HEX_IN = /[a-f0-9]{64}/g
/** sha256(fingerprint + stamped files joined by "\n" [+ "\n" + platform]), exactly as runtime.mjs computes it. */
export function recomputeStamp(fingerprintText, desktop, list, platform = null) {
  const parts = []
  for (const f of list) {
    if (desktop.scripts[f] === undefined) return { missing: f }
    parts.push(desktop.scripts[f])
  }
  return { value: sha256(fingerprintText + parts.join('\n') + (platform ? '\n' + platform : '')) }
}
/**
 * The stamp PN-004 recomputes: runtime.mjs's own list and form when they were derived and keep every reviewed input,
 * else the policy's list and form. `platform` says whether the target platform ends the stamp.
 */
export function chooseStampList(desktop, policy) {
  const st = desktop.stamp
  const reviewed = policy.engineStamp.files
  const reviewedPlatform = policy.engineStamp.platformSuffix === true
  if (!st?.list) return { list: reviewed, platform: reviewedPlatform, source: 'the policy list (runtime.mjs list not derived: ' + (st?.error ?? 'no desktop') + ')' }
  const dropped = reviewed.filter(f => !st.list.includes(f))
  const unreadable = st.list.filter(f => desktop.scripts[f] === undefined)
  if (dropped.length || unreadable.length) return { list: reviewed, platform: reviewedPlatform, source: 'the policy list (runtime.mjs list ' + (dropped.length ? 'drops ' + dropped.join(', ') : 'has unreadable inputs ' + unreadable.join(', ')) + ', see PN-007)' }
  return { list: st.list, platform: st.platform === true, source: 'runtime.mjs\'s own list (' + st.list.length + ' inputs' + (stable(st.list) === stable(reviewed) ? ', identical to the reviewed list' : ', NOT the reviewed list: see PN-007') + ')' }
}
const stampForm = s => (s.fn ? s.fn + '()' : 'an inline expression') + (s.platform ? ' ending with the platform' : ' without the platform')
/** PN-007: the stamp list runtime.mjs builds vs the reviewed list, and vs every staging input runtime.mjs reaches. */
export function checkStampInputs(desktop, policy) {
  const findings = []
  const es = policy.engineStamp
  const entry = es.entry ?? 'runtime.mjs'
  const st = desktop.stamp
  const closure = desktop.closure
  const known = es.knownOmissions ?? {}
  const notInputs = es.notInputs ?? {}
  const counts = { stamped: 0, reachable: closure?.files.size ?? 0, knownOmissions: 0, notInputs: 0 }
  for (const o of closure?.outside ?? []) findings.push(fail('STAMP-CLOSURE-OUTSIDE', o.rel, (o.from ?? entry) + ' refers to a file outside the desktop directory; it was not read'))
  for (const m of closure?.missing ?? []) findings.push(fail('STAMP-CLOSURE-MISSING', m.rel, (m.from ?? entry) + ' imports or reads it, but it does not exist'))
  for (const f of es.files)
    for (const [key, rec] of [['knownOmissions', known], ['notInputs', notInputs]])
      if (Object.hasOwn(rec, f)) findings.push(fail('STAMP-POLICY-CONTRADICTION', f, 'the policy lists it as a stamped input and under engineStamp.' + key + ': drop the ' + key + ' entry', { input: f }))
  if (!st?.list) {
    findings.push(fail('STAMP-LIST-UNPARSEABLE', 'scripts/' + entry, (st?.error ?? 'not read') + '; PN-004 recomputes with the policy list instead'))
    return { findings, counts }
  }
  counts.stamped = st.list.length
  const repin = { at: 'engineStamp.files', set: st.list }
  // The form decides the value: which function builds it and whether the target platform ends it.
  const reviewedForm = { fn: es.fn ?? null, platform: es.platformSuffix === true }
  if ((st.fn ?? null) !== reviewedForm.fn || (st.platform === true) !== reviewedForm.platform)
    findings.push(
      fail('STAMP-FORM-CHANGED', 'scripts/' + entry, 'runtime.mjs builds the stamp with ' + stampForm(st) + ', the policy reviewed ' + stampForm(reviewedForm) + ' (PN-004 follows runtime.mjs): review the build change, then re-pin engineStamp.fn and engineStamp.platformSuffix', {
        repin: { at: 'engineStamp', set: { fn: st.fn ?? null, platformSuffix: st.platform === true } }
      })
    )
  for (const f of st.list) {
    if (desktop.outside.includes(f)) findings.push(fail('STAMP-INPUT-OUTSIDE', f, 'runtime.mjs stamps a file outside the desktop directory; it was not read', { input: f }))
    else if (desktop.scripts[f] === undefined) findings.push(fail('STAMP-INPUT-MISSING', f, 'runtime.mjs stamps a file that does not exist', { input: f }))
  }
  for (const f of es.files.filter(x => !st.list.includes(x))) findings.push(fail('STAMP-INPUT-DROPPED', f, 'runtime.mjs no longer stamps this reviewed input: an edit to it after a build would go unseen', { input: f, repin }))
  for (const f of st.list.filter(x => !es.files.includes(x)))
    findings.push(
      fail(
        'STAMP-INPUT-UNREGISTERED',
        f,
        Object.hasOwn(known, f)
          ? 'runtime.mjs now stamps this known omission: the stamp fix is in the sources; review it, then move it from engineStamp.knownOmissions into engineStamp.files (runtime.mjs order)'
          : 'runtime.mjs now stamps an input the reviewed list does not have: review the build change, then re-pin engineStamp.files',
        { input: f, repin }
      )
    )
  if (st.list.length === es.files.length && st.list.every(f => es.files.includes(f)) && stable(st.list) !== stable(es.files))
    findings.push(fail('STAMP-INPUT-ORDER', 'engineStamp.files', 'runtime.mjs stamps the reviewed inputs in a different order (the stamp value depends on it)', { repin }))
  if (closure) {
    for (const [rel, meta] of closure.files) {
      if (st.list.includes(rel)) continue
      const by = meta.from.length ? 'reached from ' + meta.from.join(', ') : 'the stamp entry'
      if (Object.hasOwn(notInputs, rel)) {
        counts.notInputs++
        findings.push(info('STAMP-NOT-INPUT', rel, by + '; reviewed as not shaping staged files: ' + notInputs[rel]))
      } else if (Object.hasOwn(known, rel)) {
        counts.knownOmissions++
        findings.push(warn('STAMP-INPUT-OMITTED-KNOWN', rel, by + ' and shapes staged files, but runtime.mjs does not stamp it, so an edit after a build is invisible to PN-004 (the agSha pins of what it renders still catch an output change). ' + known[rel], { input: rel }))
      } else
        findings.push(
          fail('STAMP-INPUT-OMITTED', rel, by + ', so it can shape staged files, but runtime.mjs does not stamp it and the policy does not review it: an edit after a build would not invalidate the staged runtime. Review it, then stamp it (build) or record it in engineStamp.knownOmissions or notInputs (policy)', { input: rel })
        )
    }
    for (const f of st.list) if (f !== entry && !closure.files.has(f)) findings.push(info('STAMP-INPUT-UNREACHED', f, 'stamped, but no staging module imports or reads it (harmless over-stamping)'))
    for (const k of [...Object.keys(known), ...Object.keys(notInputs)])
      if (!closure.files.has(k)) findings.push(fail('STAMP-POLICY-STALE', k, 'the policy lists it under engineStamp.' + (Object.hasOwn(known, k) ? 'knownOmissions' : 'notInputs') + ', but runtime.mjs no longer reaches it: remove the entry', { input: k }))
  }
  return { findings, counts }
}
/** The receipt name written just before a pin in a build script: `'dsh-client-ui-x',` then the 64-hex literal. */
function pinOwner(text, pin) {
  const i = text.indexOf(pin)
  if (i < 0) return null
  return /['"]([\w@./-]+)['"]\s*,\s*['"]?$/.exec(text.slice(Math.max(0, i - 160), i))?.[1] ?? null
}
/** Source bytes and nested build commands need review independently of a regenerated stamp. */
export function checkSourceInputs(policy, pkg, load) {
  const findings = []
  const { packageManager, packageScripts } = policy.scriptPins
  if (packageManager && pkg?.packageManager !== packageManager)
    findings.push(fail('SCRIPT-PACKAGE-MANAGER', 'packageManager', 'unexpected build pnpm version'))
  for (const [name, command] of Object.entries(packageScripts ?? {}))
    if (pkg?.scripts?.[name] !== command) findings.push(fail('SCRIPT-COMMAND-DRIFT', name, 'nested build command missing or changed'))
  for (const [file, expected] of Object.entries(policy.scriptPins.reviewed ?? {})) {
    const text = load(file)
    const actual = text === undefined ? null : sha256(text)
    if (actual !== expected) findings.push(fail('SCRIPT-INPUT-DRIFT', file, 'reviewed source missing or changed', { expected, actual }))
  }
  return findings
}
/**
 * Every 64-hex pin in the build scripts must be modelled by the policy, and vice versa. The scripts scanned are the
 * policy's list plus every module and data file runtime.mjs reaches (minus scriptPins.ignore), so a pin added in a
 * new build module is seen without editing the policy first.
 */
export function checkScriptPins(desktop, policy, trees = {}) {
  const findings = checkSourceInputs(policy, desktop.pkg, file => desktop.scripts[file])
  const known = policyPins(policy)
  const seen = new Map()
  const ignore = policy.scriptPins.ignore ?? {}
  const scan = [...new Set([...policy.scriptPins.files, ...(desktop.closure ? desktop.closure.files.keys() : [])])].filter(f => !Object.hasOwn(ignore, f))
  for (const f of scan) {
    const text = desktop.scripts[f]
    if (text === undefined) {
      if (policy.scriptPins.files.includes(f)) findings.push(fail('SCRIPT-MISSING', f, 'build script not found under desktop/scripts'))
      continue
    }
    for (const pin of new Set(text.match(HEX_IN) ?? [])) {
      if (!seen.has(pin)) seen.set(pin, [])
      seen.get(pin).push(f)
    }
  }
  for (const [pin, files] of seen)
    if (!known.has(pin)) {
      const owner = pinOwner(desktop.scripts[files[0]] ?? '', pin)
      // uiCopy writes these index.js files separately from its ordered client.js receipts.
      const host = ['dsh-mcp-client', 'dsh-mcp-account', 'dsh-session-auto-resume', 'dsh-plugin-manager'].includes(owner) && files.includes('ui-copy.mjs')
      const rel = owner && /^dsh-/.test(owner) ? NS + owner + (host ? '/lib/index.js' : '/lib/client.js') : null
      const state = []
      if (rel && trees.stock?.has(rel)) state.push(trees.stock.sha(rel) === pin ? 'the stock file matches the pin' : 'the stock file does NOT match the pin')
      const agSha = rel && trees.ag?.has(rel) ? trees.ag.sha(rel) : null
      if (agSha) state.push(agSha === pin ? 'the AG file is still the unmodified upstream file, so the tree predates this receipt' : 'the AG file differs from the pin (modified)')
      findings.push(
        fail(
          'UNMODELLED-PIN',
          pin.slice(0, 16) + '…',
          'build script pin that the policy does not model (a new or changed AG modification): ' + files.join(', ') + (owner ? ' ("' + owner + '")' : '') + (state.length ? ' - ' + state.join('; ') : '') + '. Review what the receipt changes, then add it to policy.mjs (README.md, "Re-pinning")',
          {
            pin,
            receipt: owner,
            files,
            ...(rel && !host
              ? { repin: { at: 'mods', add: { id: 'client:' + owner, group: 'client', verify: 'markers', path: rel, stockSha: pin, agSha: agSha && agSha !== pin ? agSha : '<sha256 of the reviewed AG rendering>', has: ['<fragments the change adds>'], gone: [] } } }
              : {})
          }
        )
      )
    }
  for (const [pin, label] of known) if (!seen.has(pin)) findings.push(fail('STALE-POLICY-PIN', label, 'policy pin ' + pin.slice(0, 16) + '… no longer appears in the build scripts (the pin moved or the receipt was retired; policy needs review)', { pin }))
  return { findings, scripts: scan.length, buildPins: seen.size, policyPins: known.size }
}
export function checkSources(desktop, policy) {
  const findings = []
  const s = desktop.sources
  if (!s) return { findings: [fail('SOURCES-MISSING', 'dsh-sources.json', 'desktop/scripts/dsh-sources.json is missing or unparseable')] }
  const engine = desktop.pkg?.dependencies?.[NS + 'dsh']
  if (s.release !== 'dsh-v' + engine) findings.push(fail('SOURCES-RELEASE', 'release', 'dsh-sources.json pins ' + s.release + ' but package.json pins engine ' + engine))
  if (!/^[a-f0-9]{40}$/.test(s.ref ?? '')) findings.push(fail('SOURCES-REF', 'ref', 'upstream commit is not a full SHA'))
  if (!isHex64(s.sha256)) findings.push(fail('SOURCES-ARCHIVE', 'sha256', 'upstream archive hash is not a sha256'))
  const files = Object.entries(s.files ?? {})
  if (!files.length || files.some(([, h]) => !isHex64(h))) findings.push(fail('SOURCES-FILES', 'files', 'pinned upstream source files are missing or not sha256 hashes'))
  else if (policy.sources?.pinnedFiles && files.length !== policy.sources.pinnedFiles) findings.push(fail('SOURCES-COUNT', 'files', 'expected ' + policy.sources.pinnedFiles + ' pinned upstream sources, found ' + files.length, { expected: policy.sources.pinnedFiles, actual: files.length }))
  const up = path.join(desktop.dir, '.tmp-upstream')
  let verified = 0
  let absent = 0
  if (isDir(up))
    for (const [name, hash] of files) {
      const f = path.join(up, ...name.split('/'))
      if (!isFile(f)) absent++
      else if (sha256File(f) !== hash) findings.push(fail('SOURCES-HASH', name, 'upstream source file does not match its pin'))
      else verified++
    }
  return { findings, verified, absent, hasUpstreamDir: isDir(up), pinned: files.length }
}

// ════════════════════════════════════════════════════════════════════════════
// 14. Baselines: acknowledge a known-good state, then catch any silent removal / upgrade / change
// ════════════════════════════════════════════════════════════════════════════
function packageTrees(tree) {
  const owned = new Map()
  for (const [rel, f] of tree.idx.files) {
    const owner = ownerOf(tree.idx.packages, rel)
    if (!owner) continue
    if (!owned.has(owner)) owned.set(owner, [])
    owned.get(owner).push([rel.slice(owner.length + 1), f.sha ?? 'size:' + f.size])
  }
  const out = {}
  for (const [dir, p] of tree.idx.packages) {
    const list = (owned.get(dir) ?? []).sort((a, b) => cmp(a[0], b[0]))
    out[dir] = { name: p.name, version: p.version, files: list.length, bytes: list.reduce((n, [rel]) => n + (tree.idx.files.get(dir + '/' + rel)?.size ?? 0), 0), tree: sha256(list.map(([r, h]) => r + '\0' + h).join('\n')) }
  }
  return out
}
export function snapshot(ctx) {
  const { ag, policy, runtimeRoot, closure, lockText, official, registration, desktop } = ctx
  const mods = {}
  for (const m of policy.mods) if (ag.has(m.path)) mods[m.id] = ag.sha(m.path)
  const adapters = {}
  const lists = listAdapterFiles(runtimeRoot, policy)
  for (const n of lists.top) adapters[n] = sha256File(path.join(runtimeRoot, n))
  for (const n of lists.ui) adapters[policy.adapters.uiDir + '/' + n] = sha256File(path.join(runtimeRoot, policy.adapters.uiDir, n))
  const top = {}
  for (const n of ['engine-version', mod_node(policy)]) {
    const f = path.join(runtimeRoot, n)
    if (isFile(f)) top[n] = n === 'engine-version' ? readText(f).trim() : sha256File(f)
  }
  const integrity = {}
  if (closure) for (const [k, r] of closure.required) if (r.integrity) integrity[k] = r.integrity
  return {
    schema: TOOL.baseline,
    tool: TOOL.version,
    target: policy.target,
    engine: ag.pkg(NS + 'dsh')?.version ?? null,
    policy: policy.name,
    packages: packageTrees(ag),
    lockIntegrity: integrity,
    lockSha256: lockText ? sha256(lockText) : null,
    top,
    adapters,
    mods,
    overlay: registration?.overlay ?? {},
    rows: Object.fromEntries(Object.entries(registration?.profiles ?? {}).map(([p, v]) => [p, v.stats ?? null])),
    lists: official?.lists ?? {},
    desktopManifest: desktop?.pkg ? sha256(stable({ dependencies: desktop.pkg.dependencies, optionalDependencies: desktop.pkg.optionalDependencies, overrides: desktop.pkg.pnpm?.overrides })) : null
  }
}
const mod_node = policy => (policy.target === 'darwin-arm64' ? 'node' : 'node.exe')
export function diffBaseline(base, cur) {
  const findings = []
  if (base.schema !== TOOL.baseline) return [fail('BL-SCHEMA', 'baseline', 'not a ' + TOOL.baseline + ' file (schema ' + base.schema + ')')]
  if (base.target !== cur.target) return [fail('BL-TARGET', 'baseline', 'baseline was recorded for ' + base.target + ', this run audits ' + cur.target)]
  if (base.engine !== cur.engine) findings.push(fail('BL-ENGINE', 'engine', 'engine version changed: ' + base.engine + ' -> ' + cur.engine + ' (' + direction(base.engine, cur.engine) + ')', { baseline: base.engine, current: cur.engine }))
  const B = base.packages
  const C = cur.packages
  for (const dir of Object.keys(B).sort(cmp)) {
    if (!C[dir]) findings.push(fail('BL-PKG-REMOVED', dir, 'package was in the baseline (' + B[dir].version + ') and is now gone'))
    else if (B[dir].version !== C[dir].version) findings.push(fail('BL-PKG-VERSION', dir, direction(B[dir].version, C[dir].version) + ': ' + B[dir].version + ' -> ' + C[dir].version, { baseline: B[dir].version, current: C[dir].version }))
    else if (B[dir].tree !== C[dir].tree) findings.push(fail('BL-PKG-CONTENT', dir, 'same version ' + C[dir].version + ' but different content (' + B[dir].files + ' -> ' + C[dir].files + ' files): a silent change'))
  }
  for (const dir of Object.keys(C).sort(cmp)) if (!B[dir]) findings.push(fail('BL-PKG-ADDED', dir, 'package is new since the baseline (' + C[dir].version + ')'))
  for (const [k, v] of Object.entries(base.lockIntegrity ?? {})) if (cur.lockIntegrity[k] !== undefined && cur.lockIntegrity[k] !== v) findings.push(fail('BL-LOCK-INTEGRITY', k, 'lockfile integrity hash for the same version changed (tarball replaced)'))
  for (const k of Object.keys(base.mods ?? {})) {
    if (cur.mods[k] === undefined) findings.push(fail('BL-MOD-REMOVED', k, 'modified file was in the baseline and is now absent'))
    else if (cur.mods[k] !== base.mods[k]) findings.push(fail('BL-MOD-CHANGED', k, 'AG-modified file content changed since the baseline'))
  }
  for (const k of Object.keys(cur.mods)) if (base.mods && base.mods[k] === undefined) findings.push(fail('BL-MOD-ADDED', k, 'modification is new since the baseline'))
  for (const k of Object.keys(base.adapters ?? {})) {
    if (cur.adapters[k] === undefined) findings.push(fail('BL-ADAPTER-REMOVED', k, 'adapter file was in the baseline and is now absent'))
    else if (cur.adapters[k] !== base.adapters[k]) findings.push(fail('BL-ADAPTER-CHANGED', k, 'adapter file changed since the baseline'))
  }
  for (const k of Object.keys(cur.adapters)) if (base.adapters && base.adapters[k] === undefined) findings.push(fail('BL-ADAPTER-ADDED', k, 'adapter file is new since the baseline'))
  for (const k of Object.keys(base.top ?? {})) if (cur.top[k] !== base.top[k]) findings.push(fail('BL-TOP-CHANGED', k, k === 'engine-version' ? 'engine-version stamp changed (the runtime was rebuilt)' : 'runtime binary changed since the baseline'))
  const ov = (a, b) => stable(a ?? {}) === stable(b ?? {})
  for (const id of new Set([...Object.keys(base.overlay ?? {}), ...Object.keys(cur.overlay)])) {
    const x = base.overlay?.[id] ?? {}
    const y = cur.overlay[id] ?? {}
    for (const kind of ['disabled', 'config', 'isolate', 'insert', 'calls']) {
      if (ov(x[kind], y[kind])) continue
      const gone = (x[kind] ?? []).filter(v => !(y[kind] ?? []).includes(v))
      const fresh = (y[kind] ?? []).filter(v => !(x[kind] ?? []).includes(v))
      findings.push(fail('BL-OVERLAY', id + ':' + kind, 'overlay ' + kind + ' set changed' + (gone.length ? ' (removed: ' + gone.join(', ') + ')' : '') + (fresh.length ? ' (added: ' + fresh.join(', ') + ')' : '')))
    }
  }
  for (const [p, st] of Object.entries(base.rows ?? {})) if (st && cur.rows[p] && stable(st) !== stable(cur.rows[p])) findings.push(fail('BL-ROWS', p, 'registered plugin rows changed (rows/packages/disabled counts or digest) since the baseline'))
  for (const [name, members] of Object.entries(base.lists ?? {})) {
    const now = cur.lists[name]
    if (!now) findings.push(fail('BL-LIST', name, 'dsh-official-bundles list is gone'))
    else if (stable(now) !== stable(members)) {
      const gone = members.filter(m => !now.includes(m))
      const fresh = now.filter(m => !members.includes(m))
      findings.push(fail('BL-LIST', name, 'official bundle list changed' + (gone.length ? ' (removed: ' + gone.join(', ') + ')' : '') + (fresh.length ? ' (added: ' + fresh.join(', ') + ')' : '')))
    }
  }
  if (base.desktopManifest && cur.desktopManifest && base.desktopManifest !== cur.desktopManifest) findings.push(fail('BL-MANIFEST', 'package.json', 'pinned dependencies/overrides in desktop/package.json changed since the baseline'))
  return findings
}

// ════════════════════════════════════════════════════════════════════════════
// 15. Functional probe (opt-in): load the packaged modules under the AG runtime's own node
// ════════════════════════════════════════════════════════════════════════════
// FN-001 checks the same lazy API the Host calls. Loading the module alone
// would miss older runtimes without the transaction state accessor.
export function checkSqliteApi(sqlite) {
  if (typeof sqlite?.DatabaseSync !== 'function') throw Error('Profile lock requires node:sqlite DatabaseSync')
  const db = new sqlite.DatabaseSync(':memory:', { timeout: 0 })
  try {
    if (db.isTransaction !== false) throw Error('Cannot check profile transaction state')
    db.exec('PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE')
    if (db.isTransaction !== true) throw Error('Cannot enter profile transaction')
  } finally {
    db.close()
  }
}
const PROBE_SCRIPT =
  "const spec=process.argv[1];let r;try{const ns=await import(spec);" +
  "if(spec==='node:sqlite')(" + checkSqliteApi + ")(process.getBuiltinModule(spec));" +
  "r={ok:true,exports:Object.keys(ns).length}}" +
  "catch(e){r={ok:false,code:e&&e.code||null,name:e&&e.name||'Error',message:String(e&&e.message||e).split('\\n')[0].slice(0,200)}}" +
  // exit once the answer is flushed: a module that leaves a timer or socket open must not hold the probe until its timeout
  "process.stdout.write(JSON.stringify(r)+'\\n',()=>process.exit(0))"
/**
 * Import each specifier with the runtime's own node under --permission: reads limited to the runtime and a scratch
 * directory, writes to the scratch directory only, no child processes, workers, WASI or network, a scrubbed
 * environment. Native addons bypass the permission model, so they stay blocked unless allowAddons (--probe-addons).
 */
export function runProbe(runtimeRoot, policy, specifiers, { timeoutMs = 60000, log, allowAddons = false } = {}) {
  const exe = path.join(runtimeRoot, policy.target === 'darwin-arm64' ? 'node' : 'node.exe')
  if (policy.target !== hostTarget()) return { status: 'NOT-RUN', reason: 'the runtime targets ' + policy.target + ' but this machine is ' + hostTarget() + '; run the probe on a matching machine' }
  if (!isFile(exe)) return { status: 'NOT-RUN', reason: 'runtime node executable not found' }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-parity-'))
  const results = []
  try {
    const home = path.join(tmp, 'home')
    fs.mkdirSync(home)
    const env = {
      PATH: path.dirname(exe),
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      XDG_CONFIG_HOME: home,
      XDG_DATA_HOME: home,
      XDG_CACHE_HOME: home,
      DSH_HOME: path.join(home, 'dsh'),
      TMPDIR: tmp,
      TEMP: tmp,
      TMP: tmp,
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', windir: process.env.windir ?? 'C:\\Windows' } : {}),
      DSH_TELEMETRY_MODE: 'DISABLED',
      NO_COLOR: '1'
    }
    for (const spec of specifiers) {
      const t0 = Date.now()
      const r = spawnSync(
        exe,
        ['--permission', '--allow-fs-read=' + runtimeRoot, '--allow-fs-read=' + tmp, '--allow-fs-write=' + tmp, ...(allowAddons ? ['--allow-addons'] : []), '--input-type=module', '-e', PROBE_SCRIPT, spec],
        { cwd: runtimeRoot, env, encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 1 << 20 }
      )
      const ms = Date.now() - t0
      let parsed = null
      try {
        parsed = JSON.parse((r.stdout ?? '').trim().split('\n').pop() ?? '')
      } catch {
        /* handled below */
      }
      const res = parsed ?? { ok: false, code: r.error?.code ?? (r.signal ? 'SIGNAL:' + r.signal : 'EXIT:' + r.status), name: 'ProbeError', message: String(r.stderr ?? '').split('\n').find(l => l.trim())?.slice(0, 200) ?? '' }
      results.push({ spec, ms, ...res })
      log?.('probe ' + spec + ' ' + (res.ok ? 'ok' : 'FAILED ' + res.code))
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  const findings = []
  for (const r of results) {
    if (r.ok) continue
    if (r.code === 'ERR_DLOPEN_DISABLED') findings.push(warn('PROBE-ADDON-BLOCKED', r.spec, 'needs a native addon, which the probe blocks by default (addons bypass the permission sandbox); --probe-addons loads it'))
    else if (r.code === 'ERR_ACCESS_DENIED') findings.push(warn('PROBE-DENIED', r.spec, 'import was blocked by the probe sandbox (it touches something outside the runtime at load time): ' + r.message))
    else findings.push(fail('PROBE-LOAD-FAILED', r.spec, 'cannot be imported under the AG runtime: ' + (r.code ?? r.name) + ' ' + r.message))
  }
  return { findings, results }
}

// ════════════════════════════════════════════════════════════════════════════
// 16. Build evidence cross-check (optional oracle: the builder's own profile.json)
// ════════════════════════════════════════════════════════════════════════════
export function checkEvidence(ev, ctx) {
  const { ag, policy, registration } = ctx
  const findings = []
  const rows = registration?.rowsByProfile?.desktop
  if (!rows) return { status: 'NOT-RUN', reason: 'desktop profile rows could not be derived (see RG-001)' }
  if (!Array.isArray(ev?.list)) return { findings: [fail('EVID-SHAPE', 'list', 'evidence file has no list[] of registered rows')] }
  if (ev.presentation !== undefined && (!Array.isArray(ev.presentation) || ev.presentation.some(p =>
    typeof p?.name !== 'string' || !p.name || !isHex64(p.sourceSHA256) || !isHex64(p.sha256) || Object.keys(p).length !== 3)))
    return { findings: [fail('EVID-SHAPE', 'presentation', 'expected named client receipts with only sourceSHA256 and sha256')] }
  const byId = new Map(ev.list.map(r => [r.id, r]))
  if (byId.size !== ev.list.length) findings.push(fail('EVID-ROW-DUPLICATE', 'list', 'duplicate registered row in evidence'))
  for (const id of setDiff(new Set(rows.keys()), new Set(byId.keys()))) findings.push(fail('EVID-ROW-ADDED', id, 'row is registered now but absent from the evidence'))
  for (const id of setDiff(new Set(byId.keys()), new Set(rows.keys()))) findings.push(fail('EVID-ROW-REMOVED', id, 'row is in the evidence but no longer registered'))
  for (const [id, row] of rows) {
    const r = byId.get(id)
    if (!r) continue
    if (r.name !== row.name) findings.push(fail('EVID-ROW-NAME', id, 'module name differs: evidence ' + r.name + ', now ' + row.name))
    const { pkg, subpath } = splitSpecifier(row.name ?? '')
    const p = ag.idx.packages.get(pkg)
    if (!p) {
      findings.push(fail('EVID-PKG-MISSING', id, 'package ' + pkg + ' is not installed'))
      continue
    }
    if (p.version !== r.version) findings.push(fail('EVID-VERSION', id, pkg + ': evidence ' + r.version + ', installed ' + p.version + ' (' + direction(r.version, p.version) + ')', { expected: r.version, actual: p.version }))
    const klass = row.disabled === true ? 'disabled by profile' : typeof row.disabled === 'string' ? 'conditional' : 'registered'
    if (klass !== r.profile) findings.push(fail('EVID-CLASS', id, 'registration state differs: evidence "' + r.profile + '", now "' + klass + '"'))
    if (Boolean(r.disabledByHost) !== policy.overlay.hostDisabled.includes(id)) findings.push(fail('EVID-HOST', id, 'host-disable state differs from the evidence'))
    const target = resolveExport(p.pj ?? {}, subpath, ['node', 'require', 'module-sync'])
    const entry = target ? 'node_modules/' + p.dir + '/' + target : null
    if (entry !== r.entry) findings.push(fail('EVID-ENTRY', id, 'entry file differs: evidence ' + r.entry + ', now ' + entry))
    else if (r.entrySHA256 && ag.sha(p.dir + '/' + target) !== r.entrySHA256) findings.push(fail('EVID-ENTRY-HASH', id, 'entry file content differs from the evidence (' + r.entry + ')'))
  }
  const stats = registration.profiles.desktop?.stats
  for (const k of ['profileRows', 'packages', 'disabledByProfile', 'conditional']) {
    const mine = { profileRows: stats?.rows, packages: stats?.packages, disabledByProfile: stats?.disabledByProfile, conditional: stats?.conditional }[k]
    if (ev[k] !== undefined && ev[k] !== mine) findings.push(fail('EVID-COUNT', k, k + ': evidence ' + ev[k] + ', now ' + mine))
  }
  const modById = new Map(policy.mods.map(m => [m.id, m]))
  for (const p of ev.presets ?? []) {
    const m = modById.get('preset:' + p.name)
    if (!m) {
      findings.push(fail('EVID-PRESET-UNKNOWN', p.name, 'evidence records a preset the policy does not model'))
      continue
    }
    if (ag.sha(m.path) !== p.sha256) findings.push(fail('EVID-PRESET', p.name, 'staged preset content differs from the evidence'))
    if (m.stockSha !== p.sourceSHA256) findings.push(fail('EVID-PRESET-SOURCE', p.name, 'evidence was built from a different upstream preset than the policy pin'))
  }
  for (const p of ev.presentation ?? []) {
    const m = modById.get('client:' + p.name)
    if (!m) {
      findings.push(fail('EVID-UI-UNKNOWN', p.name, 'evidence records a client patch the policy does not model'))
      continue
    }
    if (ag.sha(m.path) !== p.sha256 || (m.agSha && m.agSha !== p.sha256)) findings.push(fail('EVID-UI', p.name, 'client receipt differs from the AG file or the reviewed rendering'))
    if (m.stockSha !== p.sourceSHA256) findings.push(fail('EVID-UI-SOURCE', p.name, 'evidence was built from a different upstream client.js than the policy pin'))
  }
  const recorded = (ev.presentation ?? []).map(p => 'client:' + p.name)
  // uiCopy returns only the ordered client receipts. Host and voice transforms are checked independently.
  const expected = policy.mods.filter(m => m.presentation).map(m => m.id)
  for (const id of expected) if (!recorded.includes(id)) findings.push(fail('EVID-UI-NOT-RECORDED', id, 'client patch is absent from the evidence'))
  if (stable(recorded) !== stable(expected)) findings.push(fail('EVID-UI-LIST', 'presentation', 'expected the exact ordered client receipts'))
  return { findings, rows: byId.size }
}

// ════════════════════════════════════════════════════════════════════════════
// 17. The audit: check catalog, inventory data, report assembly
// ════════════════════════════════════════════════════════════════════════════
const LONDON = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
const PROOF_NOTE = {
  inventory: 'files, versions and hashes were enumerated and compared',
  static: 'declarations, receipts and import contracts were parsed and cross-checked; nothing was executed',
  functional: 'modules were actually loaded under the AG runtime'
}
export { PROOF_NOTE }

function scrubber(roots, show) {
  if (show) return s => s
  const pairs = []
  for (const [label, p] of roots)
    if (p) {
      pairs.push([p, label])
      pairs.push([p.split(path.sep).join('/'), label])
    }
  pairs.sort((a, b) => b[0].length - a[0].length)
  const home = os.homedir()
  if (home) pairs.push([home, '<home>'], [home.split(path.sep).join('/'), '<home>'])
  const tmp = os.tmpdir()
  if (tmp) pairs.push([tmp, '<tmp>'], [tmp.split(path.sep).join('/'), '<tmp>'])
  const user = os.userInfo?.().username
  return s => {
    let out = s
    for (const [from, to] of pairs) if (from) out = out.split(from).join(to)
    if (user && user.length > 2) out = out.replace(new RegExp('(?<![\\w-])' + reEscape(user) + '(?![\\w-])', 'g'), '<user>')
    return out
  }
}
function deepMap(v, fn) {
  if (typeof v === 'string') return fn(v)
  if (Array.isArray(v)) return v.map(x => deepMap(x, fn))
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deepMap(x, fn)]))
  return v
}

/**
 * Findings caused by an intended change the policy lists under "pending" (not in the checkout it was reviewed from)
 * keep their severity; they are labelled so the reader knows a re-pin is expected rather than a regression.
 */
export function pendingFor(policy, f) {
  const subject = String(f.subject ?? '')
  for (const p of policy.pending ?? []) {
    const receipts = p.receipts ?? []
    const inputs = [...(p.buildInputs ?? []), ...(p.stampInputs ?? [])]
    if (
      (f.receipt && receipts.includes(f.receipt)) ||
      receipts.some(r => subject.startsWith(NS + r + '/') || subject === 'client:' + r) ||
      (p.adapters ?? []).some(a => subject === a || f.file === a) ||
      (f.input && inputs.includes(f.input)) ||
      (Array.isArray(f.files) && f.files.some(x => inputs.includes(x))) ||
      ((p.mods ?? []).includes(subject) && f.code === 'MOD-AG-PIN' && f.intact === true) ||
      (f.spread && (p.overlaySpreads ?? []).includes(f.spread))
    )
      return p.id
  }
  return null
}
export function labelPending(policy, f) {
  const id = pendingFor(policy, f)
  return id ? { ...f, pending: id, message: f.message + ' [pending re-pin: ' + id + ']' } : f
}

/** Keys every policy must carry (the built-in one is the reference; `policy --print` shows all of it). */
const POLICY_KEYS = ['schema', 'name', 'target', 'engineRelease', 'staging', 'top', 'adapters', 'mods', 'additions', 'unmodified', 'compaction', 'expectedInventory', 'officialLists', 'profiles', 'recordedRows', 'overlay', 'primaryRuntime', 'lockOptionalExcluded', 'scriptPins', 'engineStamp', 'sources', 'pending']
/** Read and structurally validate a policy JSON file (made with `node dsh-parity.mjs policy --target <t>`). */
export function loadPolicyFile(file) {
  if (!isFile(file)) throw new UsageError('--policy: file not found')
  let p
  try {
    p = readJson(file)
  } catch (e) {
    throw new UsageError('--policy: not valid JSON (' + e.name + ')')
  }
  if (p?.schema !== POLICY_SCHEMA) throw new UsageError('--policy: schema is ' + JSON.stringify(p?.schema) + ', expected "' + POLICY_SCHEMA + '" (print a current one with: node dsh-parity.mjs policy --target <t>)')
  const missing = POLICY_KEYS.filter(k => p[k] === undefined)
  if (missing.length) throw new UsageError('--policy: missing keys: ' + missing.join(', '))
  if (!TARGETS.includes(p.target)) throw new UsageError('--policy: target must be one of ' + TARGETS.join(', '))
  for (const k of ['mods', 'additions', 'unmodified', 'staging', 'pending']) if (!Array.isArray(p[k])) throw new UsageError('--policy: ' + k + ' must be an array')
  if (!Array.isArray(p.engineStamp.files)) throw new UsageError('--policy: engineStamp.files must be an array')
  if (typeof p.engineStamp.platformSuffix !== 'boolean') throw new UsageError('--policy: engineStamp.platformSuffix must be true or false')
  for (const k of ['mounts', 'events']) if (!p.adapters?.[k] || typeof p.adapters[k] !== 'object' || Array.isArray(p.adapters[k])) throw new UsageError('--policy: adapters.' + k + ' must be an object (file -> list)')
  const st = p.adapters.styles
  if (st !== undefined && (typeof st?.client !== 'string' || typeof st.generator !== 'string' || !Array.isArray(st.sources) || (st.tokenSources !== undefined && (typeof st.tokenSources !== 'object' || Array.isArray(st.tokenSources)))))
    throw new UsageError('--policy: adapters.styles must be {client, generator, sources: [...], tokenSources: {path: why}}')
  // Paths address files inside node_modules only.
  for (const e of [...p.mods, ...p.unmodified, ...(p.runtimeInputs?.stockInputs ?? [])]) if (typeof e.path !== 'string' || /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(e.path)) throw new UsageError('--policy: ' + (e.id ?? '?') + ' path must be relative to node_modules')
  return p
}

/**
 * Run the audit. Returns {report, exitCode}. Throws UsageError for input problems (exit 2).
 * opts: ag, stock?, desktop?, target?, baseline?, writeBaseline?, profileEvidence?, probe?, hashLimitMb?, waive?, strict?,
 *       showPaths?, maxFindings?, policy? (tests), outputs? ({'--json': file}: files the caller will write; refused inside
 *       an audited tree, like writeBaseline), log?
 */
export async function runAudit(opts = {}) {
  const log = opts.log ?? (() => {})
  const agL = resolveLayout(opts.ag, 'ag')
  const stockL = opts.stock ? resolveLayout(opts.stock, 'stock') : null
  let desktopDir = null
  if (opts.desktop) {
    desktopDir = path.resolve(opts.desktop)
    if (!isFile(path.join(desktopDir, 'package.json'))) throw new UsageError('--desktop: no package.json in ' + path.basename(desktopDir))
  }
  // A report or baseline written into an audited tree would show up in the next audit as FILE-ADDED (or ship in the app).
  for (const [option, file] of Object.entries({ '--write-baseline': opts.writeBaseline, ...(opts.outputs ?? {}) })) {
    if (!file || file === '-') continue
    for (const [what, root] of [['AG runtime', agL.runtimeRoot], ['stock install', stockL?.runtimeRoot], ['desktop sources', desktopDir]])
      if (root && isInside(file, root)) throw new UsageError(option + ' would write inside the audited ' + what + ' (' + path.basename(root) + '); give a path outside the trees being audited')
  }
  if (opts.policyFile && !opts.policy) opts = { ...opts, policy: loadPolicyFile(opts.policyFile), policyFromFile: path.basename(opts.policyFile) }
  let target = opts.target ?? opts.policy?.target ?? null
  let targetSource = opts.target ? 'given with --target' : opts.policy?.target ? 'given by the ' + (opts.policyFromFile ? 'policy file' : 'injected policy') : ''
  const detected = detectTarget(agL.runtimeRoot)
  if (!target) {
    if (!detected) throw new UsageError('cannot infer win32-x64 / darwin-arm64 from the AG runtime; pass --target')
    target = detected.target
    targetSource = 'inferred from ' + detected.source
  } else if (detected && detected.target !== target) {
    // A wrong --target or policy file would silently audit a tree against the other platform's expectations.
    throw new UsageError('the AG runtime looks like ' + detected.target + ' (' + detected.source + ') but the audit was asked to use ' + target + ' (' + targetSource + ')')
  }
  if (!TARGETS.includes(target)) throw new UsageError('--target must be one of ' + TARGETS.join(', '))
  const policy = opts.policy ?? defaultPolicy(target)
  if (opts.policyFile && opts.target && policy.target !== opts.target) throw new UsageError('--target ' + opts.target + ' does not match the policy file target ' + policy.target)
  const rules = compileRules(policy.staging)
  const hashLimit = opts.hashLimitMb ? Math.floor(opts.hashLimitMb * 1048576) : 0
  let baselineDoc = null
  if (opts.baseline) {
    if (!isFile(opts.baseline)) throw new UsageError('--baseline: file not found')
    try {
      baselineDoc = readJson(opts.baseline)
    } catch (e) {
      throw new UsageError('--baseline: not valid JSON (' + e.name + ')')
    }
  }
  let evidence = null
  if (opts.profileEvidence) {
    if (!isFile(opts.profileEvidence)) throw new UsageError('--profile-evidence: file not found')
    try {
      evidence = readJson(opts.profileEvidence)
    } catch (e) {
      throw new UsageError('--profile-evidence: not valid JSON (' + e.name + ')')
    }
  }
  const waive = (opts.waive ?? []).map(s => s.trim()).filter(Boolean)
  if (opts.strict && waive.length) throw new UsageError('--strict does not accept --waive: a strict run passes only when nothing needs waiving')
  const report = new Report({ waive, strict: Boolean(opts.strict), maxFindings: opts.maxFindings ?? 200 })

  log('indexing AG tree')
  const ag = new Tree(agL, indexTree(agL.nodeModules, { rules: [], hashLimit, label: 'ag', log }))
  log('indexing stock tree')
  const stock = stockL ? new Tree(stockL, indexTree(stockL.nodeModules, { rules, hashLimit, label: 'stock', log })) : null
  const desktop = desktopDir ? loadDesktop(desktopDir, policy) : null
  const runtimeRoot = agL.runtimeRoot
  const ctx = { policy, rules, ag, stock, desktop, runtimeRoot, target, closure: null, lockText: desktop?.lockText ?? null, official: null, registration: null }
  const inv = {
    ag: { files: ag.idx.files.size, directories: ag.idx.dirs.size, bytes: ag.idx.bytes, packages: ag.idx.packages.size, official: officialInventory(ag) },
    stock: stock ? { files: stock.idx.files.size, directories: stock.idx.dirs.size, bytes: stock.idx.bytes, packages: stock.idx.packages.size, official: officialInventory(stock), excludedByStaging: Object.fromEntries([...stock.idx.excluded].sort((a, b) => cmp(a[0], b[0])).map(([k, v]) => [k, v])) } : null
  }

  const why = {
    stock: '--stock was not given (a stock install is needed to compare against)',
    desktop: '--desktop was not given (needs desktop/package.json, pnpm-lock.yaml and scripts)',
    'desktop.pkg': 'desktop/package.json is missing or unparseable',
    'desktop.lock': desktop?.lockError ? 'pnpm-lock.yaml could not be parsed: ' + desktop.lockError : 'desktop/pnpm-lock.yaml is missing',
    evidence: '--profile-evidence was not given',
    baseline: '--baseline was not given',
    probe: '--probe was not given (opt-in: runs code from the audited runtime in permission-restricted child processes)'
  }
  const have = {
    stock: () => Boolean(stock),
    desktop: () => Boolean(desktop),
    'desktop.pkg': () => Boolean(desktop?.pkg),
    'desktop.lock': () => Boolean(desktop?.lock),
    evidence: () => Boolean(evidence),
    baseline: () => Boolean(baselineDoc),
    probe: () => Boolean(opts.probe || opts.probeAll)
  }
  const CHECKS = []
  const def = (id, title, group, proof, needs, fn, extra = {}) => CHECKS.push({ meta: { id, title, group, proof, required: extra.required !== false }, needs, fn })

  // ── IN: inputs and tree integrity
  def('IN-001', 'AG runtime located and target known', 'inputs', 'inventory', [], () => ({
    summary:
      'AG: ' + agL.via + '; target ' + target + ' (' + targetSource + '); stock: ' + (stockL ? stockL.via : 'not given') + '; desktop: ' + (desktop ? 'given' : 'not given') + '; AG ' + inv.ag.files + ' files / ' + fmtBytes(inv.ag.bytes) + ' / ' + inv.ag.packages + ' package roots' + (stock ? '; stock ' + inv.stock.files + ' files after staging exclusions' : ''),
    findings: [...(ag.idx.packages.size === 0 ? [fail('IN-NOPKG', 'ag', 'no package roots found in the AG node_modules')] : []), ...(stock && stock.idx.packages.size === 0 ? [fail('IN-NOPKG', 'stock', 'no package roots found in the stock node_modules')] : []), ...(desktop?.missing.length ? [warn('IN-DESKTOP-FILES', 'desktop', 'desktop inputs not found: ' + desktop.missing.join(', '))] : [])]
  }))
  def('IN-002', 'No symlinks, special files or unreadable entries in the shipped tree', 'inputs', 'inventory', [], () => {
    const f = []
    for (const [side, t, sev] of [['ag', ag, fail], ['stock', stock, warn]]) {
      if (!t) continue
      for (const [rel, target] of t.idx.links) f.push(sev('TREE-SYMLINK', side + ':' + rel, 'symbolic link / junction (' + target + '); the AG build rejects links'))
      for (const rel of t.idx.others) f.push(sev('TREE-SPECIAL', side + ':' + rel, 'special file (neither file, directory nor link)'))
      for (const u of t.idx.unreadable) f.push(fail('TREE-UNREADABLE', side + ':' + u.rel, 'cannot be read (' + u.code + '); it was not compared'))
    }
    return { findings: f, summary: f.length ? f.length + ' problem entries' : 'no links, special files or read errors' }
  })
  def('IN-003', 'Every file was hashed (no size-only comparisons)', 'inputs', 'inventory', [], () => {
    const f = []
    for (const [side, t] of [['ag', ag], ['stock', stock]])
      if (t?.idx.sizeOnly) f.push(warn('HASH-SIZE-ONLY', side, t.idx.sizeOnly + ' file(s) above --hash-limit-mb were compared by size only; byte-level changes in them cannot be seen'))
    return { findings: f, summary: 'hashed ' + fmtBytes(ag.idx.hashedBytes) + ' (AG)' + (stock ? ' and ' + fmtBytes(stock.idx.hashedBytes) + ' (stock)' : ''), counts: { agSizeOnly: ag.idx.sizeOnly, stockSizeOnly: stock?.idx.sizeOnly ?? null } }
  })

  // ── RT: runtime shell around node_modules
  def('RT-001', 'Runtime root has exactly the expected top-level entries', 'runtime', 'inventory', [], () => {
    const r = checkRuntimeTop(runtimeRoot, policy)
    return { findings: r.findings, summary: r.names.length + ' top-level entries' }
  })
  def('RT-002', 'Bundled Node binary is the right executable for the target', 'runtime', 'inventory', [], () => {
    const exe = path.join(runtimeRoot, target === 'darwin-arm64' ? 'node' : 'node.exe')
    if (!isFile(exe)) return { findings: [fail('NODE-MISSING', path.basename(exe), 'bundled Node executable is missing')] }
    const f = []
    const kind = machoOrPe(exe)
    if (kind !== target) f.push(fail('NODE-ARCH', path.basename(exe), 'executable header says ' + kind + ', target is ' + target))
    if (policy.macNodeSha) {
      const s = sha256File(exe)
      if (s !== policy.macNodeSha) f.push(fail('NODE-PIN', 'node', 'bundled Node is not the pinned official build', { expected: policy.macNodeSha, actual: s }))
    }
    // runtime.mjs ships the Node licence it verified against this hash
    const lic = path.join(runtimeRoot, 'Node-LICENSE.txt')
    if (policy.nodeLicenseSha && isFile(lic) && sha256File(lic) !== policy.nodeLicenseSha) f.push(fail('NODE-LICENSE', 'Node-LICENSE.txt', 'shipped Node licence text is not the pinned one', { expected: policy.nodeLicenseSha, actual: sha256File(lic) }))
    return { findings: f, summary: path.basename(exe) + ' header ' + kind + (policy.nodeLicenseSha && isFile(lic) ? '; Node licence text pinned' : '') }
  })
  def('RT-003', 'Bundled node.exe equals stock node-win-x64 (the pinned Node)', 'runtime', 'inventory', ['stock'], () => {
    if (target === 'darwin-arm64') return { status: 'N/A', reason: 'Apple silicon builds use a separately pinned official Node (RT-002 checks its hash)' }
    const s = path.join(stock.nm, 'node-win-x64', 'bin', 'node.exe')
    if (!isFile(s)) return { findings: [fail('NODE-STOCK-MISSING', 'node-win-x64', 'stock tree has no node-win-x64/bin/node.exe to compare with')] }
    const a = sha256File(path.join(runtimeRoot, 'node.exe'))
    const b = sha256File(s)
    return { findings: a === b ? [] : [fail('NODE-DIFFERS', 'node.exe', 'bundled node.exe is not the stock node-win-x64 binary', { expected: b, actual: a })], summary: 'node.exe ' + a.slice(0, 12) + '…' }
  })
  def('RT-004', 'Primary runtime manifest matches the engine and the target', 'runtime', 'inventory', [], () => {
    const f = []
    const file = path.join(runtimeRoot, 'primary-runtime', 'runtime.json')
    if (!isFile(file)) return { findings: [fail('PRIMARY-MISSING', 'primary-runtime/runtime.json', 'manifest is missing')] }
    let j
    try {
      j = readJson(file)
    } catch {
      return { findings: [fail('PRIMARY-PARSE', 'primary-runtime/runtime.json', 'manifest is not valid JSON')] }
    }
    const engine = ag.pkg(NS + 'dsh')?.version
    if (j.desktopVersion !== engine) f.push(fail('PRIMARY-ENGINE', 'desktopVersion', 'primary runtime was built for ' + j.desktopVersion + ' but the engine is ' + engine))
    if (j.platform !== policy.primaryRuntime.platform || j.arch !== policy.primaryRuntime.arch) f.push(fail('PRIMARY-TARGET', 'platform', 'primary runtime is ' + j.platform + '/' + j.arch + ', target needs ' + policy.primaryRuntime.platform + '/' + policy.primaryRuntime.arch))
    if (!isHex64(j.payloadDigest)) f.push(fail('PRIMARY-DIGEST', 'payloadDigest', 'payload digest is missing or not a sha256'))
    if (Object.keys(j.pythonPackages ?? {}).length < policy.primaryRuntime.minPythonPackages) f.push(fail('PRIMARY-PYTHON', 'pythonPackages', 'fewer than ' + policy.primaryRuntime.minPythonPackages + ' Python packages recorded'))
    const pnpm = ag.pkg('pnpm')?.version
    if (pnpm && j.pnpm && j.pnpm !== pnpm) f.push(fail('PRIMARY-PNPM', 'pnpm', 'primary runtime records pnpm ' + j.pnpm + ' but the shipped pnpm package is ' + pnpm))
    return { findings: f, summary: 'engine ' + j.desktopVersion + ', python ' + j.python + ', node ' + j.node + ', pnpm ' + (j.pnpm ?? 'not recorded') + ', ' + Object.keys(j.pythonPackages ?? {}).length + ' Python packages' }
  })
  def('RT-005', 'Computer Use record matches the shipped helper and animator files', 'runtime', 'inventory', [], () => {
    if (target !== 'win32-x64') return { status: 'N/A', reason: 'ag-computer-use.json is written by the Windows build only' }
    const f = []
    const file = path.join(runtimeRoot, 'ag-computer-use.json')
    if (!isFile(file)) return { findings: [fail('CUA-RECORD-MISSING', 'ag-computer-use.json', 'record is missing')] }
    let j
    try {
      j = readJson(file)
    } catch {
      return { findings: [fail('CUA-RECORD-PARSE', 'ag-computer-use.json', 'record is not valid JSON')] }
    }
    if (j.serviced !== '11.0.1') f.push(fail('CUA-SERVICED', 'serviced', 'serviced System.Text.Json version is ' + j.serviced + ', expected 11.0.1'))
    const dir = NS + 'dsh-cua-animations/native/bin/win32-x64/'
    const recorded = Object.entries(j.animator ?? {})
    for (const [name, hash] of recorded) {
      const actual = ag.sha(dir + name)
      if (!actual) f.push(fail('CUA-ANIMATOR-MISSING', name, 'recorded animator file is not shipped'))
      else if (actual !== hash) f.push(fail('CUA-ANIMATOR-HASH', name, 'shipped animator file does not match the record'))
    }
    const shipped = [...ag.idx.files.keys()].filter(r => r.startsWith(dir)).map(r => r.slice(dir.length))
    for (const n of shipped) if (!(j.animator ?? {})[n]) f.push(fail('CUA-ANIMATOR-UNRECORDED', n, 'animator file is shipped but not in the record'))
    const helper = ag.has(CUA_WIN_HELPER + 'cua-helper.json') ? ag.json(CUA_WIN_HELPER + 'cua-helper.json') : null
    if (helper && j.upstream?.sha256 !== helper.sha256) f.push(fail('CUA-UPSTREAM', 'upstream.sha256', 'record and cua-helper.json disagree on the vendor executable hash'))
    if (j.upstream?.version !== ag.pkg(NS + 'dsh')?.version) f.push(fail('CUA-VERSION', 'upstream.version', 'Computer Use helper version ' + j.upstream?.version + ' differs from the engine'))
    return { findings: f, summary: recorded.length + ' animator files recorded, ' + shipped.length + ' shipped' }
  })

  // ── PN: pins (desktop manifests)
  def('PN-001', 'Pinned dependencies are exact and installed at that version', 'pins', 'inventory', ['desktop.pkg'], () => {
    const r = checkPins(desktop, ag, stock, policy)
    return { findings: r.findings, summary: r.stats.checked + ' production pins checked against AG' + (stock ? ' and stock' : ' (stock not given: AG only)') }
  })
  def('PN-002', 'pnpm-lock.yaml agrees with package.json (specifiers and overrides)', 'pins', 'inventory', ['desktop.pkg', 'desktop.lock'], () => {
    const r = checkLockAgainstManifest(desktop)
    return { findings: r.findings, summary: desktop.lock.packages.size + ' lock packages, ' + desktop.lock.snapshots.size + ' snapshots' }
  })
  def('PN-003', 'Stock install was made from the current manifests (fingerprint)', 'pins', 'inventory', ['stock', 'desktop'], () => {
    const fp = recomputeFingerprint(desktop.dir)
    if (fp.missing) return { findings: [fail('FP-INPUT-MISSING', fp.missing, 'desktop/' + fp.missing + ' is missing; fingerprint cannot be recomputed')] }
    const f = []
    const stamp = path.join(stockL.runtimeRoot, '.fingerprint')
    if (!isFile(stamp)) f.push(warn('FP-NO-STAMP', '.fingerprint', 'stock root has no .fingerprint, so freshness cannot be proven (a custom install?)'))
    else if (readText(stamp) !== fp.value) f.push(fail('FP-STALE', '.fingerprint', 'stock install was made from different package.json / pnpm-lock.yaml / .npmrc than the desktop sources now have', { expected: fp.value, actual: readText(stamp) }))
    for (const n of ['package.json', 'pnpm-lock.yaml', '.npmrc']) {
      const a = path.join(stockL.runtimeRoot, n)
      const b = path.join(desktop.dir, n)
      if (isFile(a) && isFile(b) && sha256File(a) !== sha256File(b)) f.push(fail('FP-COPY', n, 'stock root copy differs from the desktop file'))
    }
    return { findings: f, summary: 'fingerprint ' + fp.value.slice(0, 12) + '…' }
  })
  def('PN-004', 'AG engine-version stamp reproduces from the stock fingerprint and build sources', 'pins', 'inventory', ['stock', 'desktop'], () => {
    const stampFile = path.join(runtimeRoot, 'engine-version')
    if (!isFile(stampFile)) return { findings: [fail('STAMP-MISSING', 'engine-version', 'AG runtime has no engine-version stamp')] }
    const fpFile = path.join(stockL.runtimeRoot, '.fingerprint')
    if (!isFile(fpFile)) return { status: 'NOT-RUN', reason: 'stock root has no .fingerprint to start the stamp from' }
    // Exactly what runtime.mjs hashes: the raw .fingerprint text, then the stamped files read as UTF-8 (BOM kept), then
    // (engineVersion() form) "\n" + process.platform-process.arch of the build, which for a packaged runtime is its target.
    const fingerprint = readRaw(fpFile)
    const chosen = chooseStampList(desktop, policy)
    const plat = chosen.platform ? target : null
    const r = recomputeStamp(fingerprint, desktop, chosen.list, plat)
    if (r.missing) return { findings: [fail('STAMP-INPUT-MISSING', r.missing, 'build input scripts/' + r.missing + ' is missing; the stamp cannot be recomputed')] }
    const shipped = readText(stampFile).trim()
    const withPlat = plat ? ' and the target platform ' + plat : ''
    if (r.value === shipped) return { findings: [], summary: 'stamp ' + shipped.slice(0, 12) + '… reproduced with ' + chosen.source + withPlat }
    const fromPolicy = chosen.list === policy.engineStamp.files
    const other = fromPolicy ? desktop.stamp?.list : policy.engineStamp.files
    const otherPlat = (fromPolicy ? desktop.stamp?.platform === true : policy.engineStamp.platformSuffix === true) ? target : null
    const alt = other && (stable(other) !== stable(chosen.list) || otherPlat !== plat) ? recomputeStamp(fingerprint, desktop, other, otherPlat) : null
    // A runtime staged on another platform than the one it is audited as reproduces only with that platform.
    const staged = plat ? TARGETS.filter(t => t !== plat).find(t => recomputeStamp(fingerprint, desktop, chosen.list, t).value === shipped) : undefined
    // Advisory only (file times do not survive every copy): which stamped scripts were edited after the stamp was written.
    const mt = f => {
      try {
        return fs.statSync(f).mtimeMs
      } catch {
        return 0
      }
    }
    const newer = [...chosen.list, ...Object.keys(policy.engineStamp.knownOmissions ?? {})].filter(f => mt(path.resolve(desktop.dir, 'scripts', ...f.split('/'))) > mt(stampFile) + 1000)
    return {
      findings: [
        fail(
          'STAMP-MISMATCH',
          'engine-version',
          (staged
            ? 'the AG runtime was staged for ' + staged + ', not for the audited target ' + plat + ' (its stamp reproduces only with that platform): audit it as ' + staged + ' or stage it on a ' + plat + ' machine'
            : 'the AG runtime was built from different sources than the desktop tree now has (or the stock install changed): rebuild before trusting this audit') +
            (alt?.value === shipped ? '; it does reproduce with the ' + (other === policy.engineStamp.files ? 'reviewed policy list, so runtime.mjs changed its stamp inputs after the build' : 'list runtime.mjs builds now') : '') +
            (newer.length ? '; files newer than the stamp (advisory): ' + newer.join(', ') : ''),
          { expected: r.value, actual: shipped, list: chosen.source, platform: plat, newerThanStamp: newer, ...(staged ? { stagedFor: staged } : {}) }
        )
      ],
      summary: 'stamp ' + shipped.slice(0, 12) + '… does not reproduce with ' + chosen.source + withPlat
    }
  })
  def('PN-005', 'Build-script pins and the policy model the same modifications', 'pins', 'static', ['desktop'], () => {
    const r = checkScriptPins(desktop, policy, { ag, stock })
    return { findings: r.findings, summary: r.buildPins + ' distinct pins in ' + r.scripts + ' build scripts; policy models ' + r.policyPins }
  })
  def('PN-006', 'dsh-sources.json pins the engine release and upstream sources', 'pins', 'inventory', ['desktop'], () => {
    const r = checkSources(desktop, policy)
    return {
      findings: r.findings,
      summary: r.pinned ? r.pinned + ' upstream files pinned; ' + (r.hasUpstreamDir ? r.verified + ' re-hashed, ' + r.absent + ' not present locally' : 'no .tmp-upstream directory (source hashes not re-verified)') : 'no pins'
    }
  })

  def('PN-007', 'Engine stamp inputs: runtime.mjs stamps the reviewed list, and that list covers every staging input it reaches', 'pins', 'static', ['desktop'], () => {
    const r = checkStampInputs(desktop, policy)
    const c = r.counts
    return { findings: r.findings, summary: 'runtime.mjs stamps ' + c.stamped + ' inputs; ' + c.reachable + ' files reachable from it; ' + c.knownOmissions + ' known omissions, ' + c.notInputs + ' reviewed non-inputs', counts: c }
  })
  // ── PK: package parity
  def('PK-001', 'Stock and AG have the same packages at the same versions', 'packages', 'inventory', ['stock'], () => {
    const r = comparePackages(stock, ag)
    return { findings: r.findings, summary: r.stats.identicalVersions + ' of ' + r.stats.stock + ' stock package roots identical in version; AG has ' + r.stats.ag, counts: r.stats }
  })
  def('PK-002', 'AG contains exactly the lockfile production closure', 'packages', 'inventory', ['desktop.lock'], () => {
    ctx.closure ??= lockClosure(desktop.lock, target, (policy.lockOptionalExcluded ?? []).map(s => new RegExp(s)))
    const r = checkAgainstClosure(ag, ctx.closure, 'AG')
    return { findings: r.findings, summary: r.required + ' packages required for ' + target + ' by the lockfile; AG has ' + r.installed + ' (plus ' + r.bundled + ' vendored inside other packages); ' + ctx.closure.platformSkipped.size + ' skipped for platform, ' + ctx.closure.policyExcluded.size + ' excluded by policy', counts: { required: r.required, installed: r.installed, bundled: r.bundled } }
  })
  def('PK-003', 'Stock install equals the lockfile production closure', 'packages', 'inventory', ['stock', 'desktop.lock'], () => {
    ctx.closure ??= lockClosure(desktop.lock, target, (policy.lockOptionalExcluded ?? []).map(s => new RegExp(s)))
    const r = checkAgainstClosure(stock, ctx.closure, 'stock')
    return { findings: r.findings, summary: 'stock has ' + r.installed + ' of ' + r.required + ' required packages (plus ' + r.bundled + ' vendored inside other packages)' }
  })
  def('PK-004', 'Official package inventory matches the recorded engine inventory', 'packages', 'inventory', [], () => {
    const r = checkInventoryCounts(ag, policy, target)
    return { findings: r.findings, summary: r.summary, ...(r.counts ? { counts: r.counts } : {}) }
  })

  // ── FL: files
  def('FL-001', 'Stock-to-AG file parity: nothing removed, nothing unexplained changed or added', 'files', 'inventory', ['stock'], () => {
    const c = (ctx.cls = classifyTrees(stock, ag, policy, rules))
    const f = []
    for (const r of c.missing) f.push(fail('FILE-MISSING', r, 'in stock (after staging exclusions) but absent from AG'))
    for (const r of c.changedUnexpected) f.push(fail('FILE-CHANGED', r, 'differs from stock and is not a registered modification'))
    for (const r of c.addedUnexpected) f.push(fail('FILE-ADDED', r, 'in AG, not in stock, not a registered addition'))
    for (const r of c.reverted) f.push(fail('FILE-REVERTED', r, 'registered modification is byte-identical to stock'))
    for (const r of c.sizeOnlyEqual) f.push(warn('FILE-SIZE-ONLY', r, 'compared by size only'))
    return {
      findings: f,
      summary: c.identical + ' identical, ' + c.changedExpected.length + ' registered modifications, ' + c.addedExpected.length + ' registered additions, ' + c.missing.length + ' missing, ' + c.changedUnexpected.length + ' unexpected changes, ' + c.addedUnexpected.length + ' unexpected additions',
      counts: { identical: c.identical, registeredModifications: c.changedExpected.length, registeredAdditions: c.addedExpected.length, missing: c.missing.length, unexpectedChanges: c.changedUnexpected.length, unexpectedAdditions: c.addedUnexpected.length, reverted: c.reverted.length }
    }
  })
  def('FL-002', 'Nothing the staging policy excludes leaked into the AG tree', 'files', 'inventory', [], () => {
    const f = []
    const leaks = []
    for (const rel of ag.idx.files.keys()) {
      const rule = excludedBy(rules, rel, false)
      if (rule) leaks.push({ rel, rule })
    }
    for (const l of leaks) f.push(fail('STAGING-LEAK', l.rel, 'matches staging exclusion ' + l.rule))
    return { findings: f, summary: leaks.length ? leaks.length + ' leaked files' : 'no file matches a staging exclusion (' + rules.length + ' rules)' }
  })
  def('FL-003', 'Each AG modification is present and intact (AG side only)', 'modifications', 'static', [], () => {
    const r = (ctx.modsAg = verifyMods(policy, ag, null))
    inv.modifications = { total: r.stats.total, applied: r.stats.applied, byGroup: r.stats.byGroup }
    return { findings: r.findings, summary: r.stats.applied + ' of ' + r.stats.total + ' registered modifications verified (' + Object.entries(r.stats.byGroup).map(([k, v]) => k + ' ' + v.ok + '/' + v.total).join(', ') + ')', counts: r.stats }
  })
  def('FL-004', 'Each AG modification derives from the pinned stock bytes', 'modifications', 'static', ['stock'], () => {
    const r = verifyMods(policy, ag, stock)
    const seen = new Set((ctx.modsAg?.findings ?? verifyMods(policy, ag, null).findings).map(x => x.code + '|' + x.subject))
    const f = r.findings.filter(x => !seen.has(x.code + '|' + x.subject))
    return { findings: f, summary: r.stats.total - r.stats.stockDrift + ' of ' + r.stats.total + ' registered modifications match their pinned stock source and derive exactly from it' }
  })
  def('FL-005', 'Registered additions and byte-identical pinned files', 'modifications', 'static', [], () => {
    const a = verifyAdditions(policy, ag)
    const u = verifyUnmodified(policy, ag, stock)
    return { findings: [...a.findings, ...u.findings], summary: Object.entries(a.stats).map(([k, v]) => k + ': ' + v + ' files').join(', ') + (u.count ? '; ' + u.count + ' pinned unmodified files' : '') }
  })

  // ── OF: official features
  def('OF-001', 'Declared files, main, bin and exports of every @deepseek-ai package are shipped', 'official', 'static', [], () => {
    const r = checkDeclared(ag, stock, policy, rules)
    inv.declared = r.stats
    return { findings: r.findings, summary: r.stats.packages + ' packages: ' + r.stats.filesOk + '/' + r.stats.filePatterns + ' file patterns and ' + r.stats.entriesOk + '/' + r.stats.entries + ' entries present; ' + (r.stats.filesExpectedAbsent + r.stats.entriesExpectedAbsent) + ' absent by staging design; ' + (r.stats.filesAbsentUpstream + r.stats.entriesAbsentUpstream) + ' absent from the stock install too', counts: r.stats }
  })
  def('OF-002', 'Official bundles: declared patch files shipped and bundle set equals stock', 'official', 'static', [], () => {
    const r = checkBundles(ag, stock)
    inv.bundles = r.bundles
    return { findings: r.findings, summary: r.bundles.length + ' bundles' + (stock ? '' : ' (stock not given: set not compared)') }
  })
  def('OF-003', 'Client module graph resolves (including the AG UI package)', 'official', 'static', [], () => {
    const r = checkClientGraph(ag)
    const f = [...r.findings]
    const uiPkg = path.join(runtimeRoot, policy.adapters.uiDir, 'package.json')
    if (isFile(uiPkg)) {
      try {
        const j = readJson(uiPkg)
        for (const spec of j.dsh?.client?.inject ?? []) {
          const { pkg } = splitSpecifier(spec)
          if (!ag.idx.packages.has(pkg)) f.push(fail('CLIENT-REF-MISSING', j.name, 'AG UI injects ' + spec + ' which is not installed'))
        }
      } catch {
        f.push(fail('CLIENT-AGUI-PARSE', 'ag-ui/package.json', 'cannot parse the AG UI package manifest'))
      }
    } else f.push(fail('CLIENT-AGUI-MISSING', 'ag-ui/package.json', 'AG UI package manifest is missing'))
    return { findings: f, summary: r.modules + ' client modules, ' + r.refs + ' inject/external references' }
  })
  def('OF-004', 'dsh-official-bundles lists resolve to installed packages', 'official', 'static', [], () => {
    const r = checkOfficialLists(ag, policy)
    ctx.official = r
    return { findings: r.findings, summary: Object.keys(r.lists).length + ' lists parsed; ' + r.findings.filter(x => x.code === 'LISTS-ABSENT-BY-DESIGN').length + ' members absent by design (on-demand/retired/host-provided)' }
  })

  // ── RG: registration
  def('RG-001', 'Plugin registration rows (desktop/sdk/sdk-minimal) derive and match stock', 'registration', 'static', [], () => {
    const r = (ctx.registration = checkRegistration(ag, stock, policy, runtimeRoot))
    inv.registration = { engine: r.engine, profiles: Object.fromEntries(Object.entries(r.profiles).map(([k, v]) => [k, { bundles: v.bundles, ...v.stats }])), overlay: r.overlay, spreads: r.spreads }
    const base = r.findings.filter(x => !x.code.startsWith('OVERLAY-'))
    return { findings: base, summary: Object.entries(r.profiles).map(([k, v]) => k + ': ' + (v.stats ? v.stats.rows + ' rows, ' + v.stats.disabledByProfile + ' disabled, ' + v.stats.conditional + ' conditional' : 'not derived')).join('; ') }
  })
  def('RG-002', 'AG overlay overrides still hit existing rows and shipped modules', 'registration', 'static', [], () => {
    ctx.registration ??= checkRegistration(ag, stock, policy, runtimeRoot)
    const over = ctx.registration.findings.filter(x => x.code.startsWith('OVERLAY-'))
    const o = ctx.registration.overlay
    const n = Object.values(o).reduce((a, v) => a + v.disabled.length + v.config.length + v.insert.length + (v.isolate?.length ?? 0), 0)
    return { findings: over, summary: n + ' overlay overrides in ' + Object.keys(o).length + ' adapter functions (' + Object.entries(o).map(([k, v]) => k + ' d' + v.disabled.length + '/c' + v.config.length + '/i' + v.insert.length + (v.isolate ? '/isolated ' + v.isolate.length : '')).join(', ') + ')' }
  })
  def(
    'RG-003',
    'presets.mjs, evaluated in a sandbox, agrees with the static extraction and the staged compaction',
    'registration',
    'functional',
    ['probe'],
    () => {
      const gate = gatePresets(runtimeRoot)
      if (gate.reason) return { findings: [fail('PRESETS-IMPURE', 'presets.mjs', gate.reason)] }
      ctx.registration ??= checkRegistration(ag, stock, policy, runtimeRoot)
      const ex = ctx.registration.overlay['presets.permissions']
      const r = comparePresets(evaluatePresetsSandboxed(gate.file, { timeoutMs: Math.min(opts.probeTimeoutMs ?? 20000, 60000) }), policy, ex)
      return { findings: r.findings, summary: 'compaction() and permissions() evaluated by this machine\'s node under --permission (it may read presets.mjs only); compaction ' + stable(policy.compaction) }
    },
    { required: false }
  )
  def('RG-004', 'Registered rows match the supplied build evidence (profile.json)', 'registration', 'static', ['evidence'], () => {
    ctx.registration ??= checkRegistration(ag, stock, policy, runtimeRoot)
    const r = checkEvidence(evidence, ctx)
    if (r.status) return r
    return { findings: r.findings, summary: r.rows + ' evidence rows compared (names, versions, state, entry files and hashes, presets, client patches)' }
  }, { required: false })
  def('RG-005', 'Adapter plugin mounts are the reviewed ones, in the reviewed order', 'registration', 'static', [], () => {
    const r = checkMounts(runtimeRoot, policy)
    inv.mounts = r.mounts
    const n = Object.values(r.mounts).reduce((a, v) => a + v.length, 0)
    return { findings: r.findings, summary: n + ' plugin mounts in ' + Object.keys(r.mounts).length + ' adapter modules (' + Object.entries(r.mounts).map(([k, v]) => k + ' ' + v.length).join(', ') + ')' }
  })

  // ── AD: AG adapters
  def('AD-001', 'Packaged adapters equal the desktop sources', 'adapters', 'inventory', ['desktop'], () => {
    const r = checkAdapterSources(runtimeRoot, desktop.dir, policy)
    return { findings: r.findings, summary: r.compared + ' adapter files compared with desktop/' + policy.adapters.sourceDir }
  })
  def('AD-002', 'Adapters import only packages, subpaths and names the engine still provides', 'adapters', 'static', [], () => {
    const r = checkImportContract(ag, runtimeRoot, policy)
    inv.imports = r.stats
    ctx.importSpecifiers = r.specifiers
    return { findings: r.findings, summary: r.stats.names + ' named imports from ' + r.stats.specifiers + ' packages in ' + r.stats.files + ' adapter files: ' + r.stats.verified + ' verified, ' + r.stats.unverified + ' unverifiable statically', counts: r.stats }
  })
  def('AD-003', 'Adapter events match the engine and retain the reviewed Auto and linked-search registrations', 'adapters', 'static', [], () => {
    const r = checkEvents(ag, runtimeRoot, policy)
    return { findings: r.findings, summary: r.events + ' distinct engine events hooked or emitted by the adapters; ' + r.engineFilesRead + ' engine modules read to find them' }
  })
  def('AD-004', 'The packaged AG client carries the current AG style sources (UI overrides)', 'adapters', 'static', ['desktop'], () => {
    const r = checkStyleSources(runtimeRoot, desktop.dir, policy)
    if (r.status) return r
    return { findings: r.findings, summary: r.checked + ' style sources found verbatim in ' + policy.adapters.styles.client + ' of ' + r.reads + ' CSS files scripts/' + policy.adapters.styles.generator + ' reads' }
  })

  // ── BL: baseline
  def('BL-001', 'No silent removal, upgrade or content change against the baseline', 'baseline', 'inventory', ['baseline'], () => {
    ctx.closure ??= desktop?.lock ? lockClosure(desktop.lock, target, (policy.lockOptionalExcluded ?? []).map(s => new RegExp(s))) : null
    const cur = snapshot({ ...ctx, closure: ctx.closure })
    const f = diffBaseline(baselineDoc, cur)
    const rw = baselineDoc.recordedWith
    if (rw && rw.verdict !== 'PASS') f.push(warn('BL-NOT-CLEAN', 'baseline', 'the baseline was recorded from an audit with verdict ' + rw.verdict + (rw.failedChecks?.length ? ' (failed: ' + rw.failedChecks.join(' ') + ')' : '') + ': it detects change, but it does not show that the recorded state was good'))
    if (!rw) f.push(warn('BL-NO-PROVENANCE', 'baseline', 'the baseline does not say which audit verdict it was recorded under'))
    return { findings: f, summary: Object.keys(baselineDoc.packages ?? {}).length + ' baseline packages compared' + (rw ? ', recorded ' + (rw.recordedAtLondon ?? '?') + ' under verdict ' + rw.verdict : '') }
  }, { required: false })

  // ── FN: functional probe
  def('FN-001', 'Packaged modules load under the AG runtime (load-level only)', 'functional', 'functional', ['probe'], () => {
    ctx.registration ??= checkRegistration(ag, stock, policy, runtimeRoot)
    const specs = new Set(ctx.importSpecifiers ?? checkImportContract(ag, runtimeRoot, policy).specifiers)
    for (const b of inv.bundles ?? checkBundles(ag, stock).bundles) specs.add(b)
    const noEntry = []
    if (opts.probeAll)
      for (const p of officialPackages(ag)) {
        const t = p.pj ? resolveExport(p.pj, '.', ['node', 'import', 'default']) : null
        if (t && ag.has(p.dir + '/' + t)) specs.add(p.dir)
        else noEntry.push(p.dir)
      }
    const r = runProbe(runtimeRoot, policy, [...specs].sort(cmp), { timeoutMs: opts.probeTimeoutMs, log, allowAddons: Boolean(opts.probeAddons) })
    if (r.status) return r
    inv.probe = r.results.map(x => ({ spec: x.spec, ok: x.ok, code: x.code ?? null, ms: x.ms }))
    if (opts.probeAll) inv.probeNoNodeEntry = noEntry
    return {
      findings: r.findings,
      summary:
        r.results.filter(x => x.ok).length + ' of ' + r.results.length + ' modules imported under the AG runtime\'s own node (permission-restricted, sandboxed env)' +
        (opts.probeAll ? '; ' + noEntry.length + ' official packages have no Node entry (client-only or data) and were not imported' : '; --probe-all would also import every official package') +
        '. Load-level only: this does not show that any feature works.'
    }
  }, { required: false })

  for (const c of CHECKS) {
    const missing = c.needs.filter(n => !have[n]())
    if (missing.length) {
      report.add(c.meta, { status: 'NOT-RUN', reason: missing.map(n => why[n]).join('; ') })
      continue
    }
    try {
      const res = await c.fn()
      if (res.findings) res.findings = res.findings.map(x => labelPending(policy, x))
      report.add(c.meta, res)
    } catch (e) {
      if (e instanceof UsageError) throw e
      report.add(c.meta, { status: 'NOT-RUN', internal: true, reason: 'internal error: ' + (e?.stack?.split('\n')[0] ?? String(e)) })
    }
  }

  const summary = report.summary()
  const now = new Date()
  const snap = opts.writeBaseline ? snapshot({ ...ctx, closure: ctx.closure ?? (desktop?.lock ? lockClosure(desktop.lock, target, (policy.lockOptionalExcluded ?? []).map(s => new RegExp(s))) : null) }) : null
  let baselineWritten = null
  if (snap) {
    // What the audit said when the baseline was taken: a baseline from a failing audit acknowledges that state, so say so.
    snap.recordedWith = {
      verdict: summary.verdict,
      failedChecks: summary.failedChecks,
      waivedChecks: summary.waivedChecks,
      notRunChecks: summary.notRunChecks.map(n => n.id),
      recordedAtUtc: now.toISOString(),
      recordedAtLondon: LONDON.format(now).replace(',', '')
    }
    const dest = path.resolve(opts.writeBaseline)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, JSON.stringify(snap, null, 1) + '\n')
    baselineWritten = { file: path.basename(dest), packages: Object.keys(snap.packages).length, sha256: sha256File(dest), recordedVerdict: summary.verdict, recordedFailedChecks: summary.failedChecks }
  }

  const scrub = scrubber([['<ag>', agL.input], ['<stock>', stockL?.input], ['<desktop>', desktopDir]], opts.showPaths)
  const body = deepMap({ summary, checks: report.checks, inventory: { ...inv, classification: ctx.cls ? { identical: ctx.cls.identical, registeredModifications: ctx.cls.changedExpected.length, registeredAdditions: ctx.cls.addedExpected.length } : null, lists: ctx.official?.lists ?? null } }, scrub)
  const doc = {
    schema: TOOL.report,
    tool: { name: TOOL.name, version: TOOL.version, sha256: sha256File(SELF) },
    meta: {
      generatedAtUtc: now.toISOString(),
      generatedAtLondon: LONDON.format(now).replace(',', ''),
      node: process.version,
      host: hostTarget(),
      target,
      targetSource,
      policy: {
        source: opts.policyFromFile ? 'file:' + opts.policyFromFile : opts.policy ? 'injected' : 'built-in',
        name: policy.name,
        schema: policy.schema,
        engineRelease: policy.engineRelease,
        digest: sha256(stable(policy)),
        ...(opts.policyFromFile ? { fileSha256: sha256File(opts.policyFile) } : opts.policy ? {} : { fileSha256: sha256File(POLICY_FILE) })
      },
      inputs: {
        ag: { layout: agL.via, files: ag.idx.files.size, packages: ag.idx.packages.size },
        stock: stockL ? { layout: stockL.via, files: stock.idx.files.size, packages: stock.idx.packages.size } : { provided: false },
        desktop: desktop ? { provided: true, missing: desktop.missing } : { provided: false },
        baseline: baselineDoc ? { provided: true, schema: baselineDoc.schema, packages: Object.keys(baselineDoc.packages ?? {}).length } : { provided: false },
        profileEvidence: evidence ? { provided: true } : { provided: false },
        probe: Boolean(opts.probe || opts.probeAll) ? (opts.probeAll ? 'all' : 'bundles') : false
      },
      limits: { hashLimitMb: opts.hashLimitMb ?? 0, maxFindingsPerCheck: report.maxFindings, strict: Boolean(opts.strict), probeAddons: Boolean(opts.probeAddons) },
      baselineWritten,
      ...(opts.showPaths ? { paths: { ag: agL.input, stock: stockL?.input ?? null, desktop: desktopDir } } : {})
    },
    ...body
  }
  doc.reportDigest = sha256(stable(body))
  return { report: doc, exitCode: summary.exitCode }
}

// ════════════════════════════════════════════════════════════════════════════
// 18. Text report
// ════════════════════════════════════════════════════════════════════════════
export function renderText(doc, { verbose = false, maxLines = 12 } = {}) {
  const out = []
  const s = doc.summary
  const m = doc.meta
  out.push('dsh-parity ' + doc.tool.version + ' — AG runtime vs stock DeepSeek Harness')
  out.push('target ' + m.target + ' (' + m.targetSource + ') · policy "' + m.policy.name + '" (' + m.policy.source + ') · host ' + m.host + ' · node ' + m.node)
  out.push('inputs: AG ' + m.inputs.ag.files + ' files / ' + m.inputs.ag.packages + ' package roots · stock ' + (m.inputs.stock.provided === false ? 'NOT GIVEN' : m.inputs.stock.files + ' files') + ' · desktop ' + (m.inputs.desktop.provided === false ? 'NOT GIVEN' : 'given') + ' · baseline ' + (m.inputs.baseline.provided === false ? 'none' : 'given') + ' · evidence ' + (m.inputs.profileEvidence.provided === false ? 'none' : 'given') + ' · probe ' + (m.inputs.probe ? 'on (' + m.inputs.probe + ')' : 'off'))
  if (m.limits?.strict) out.push('mode: --strict (a WARN counts as a FAIL; waivers are refused)')
  out.push('')
  let group = null
  for (const c of doc.checks) {
    if (c.group !== group) {
      group = c.group
      out.push('── ' + group.toUpperCase())
    }
    const tag = ('[' + c.status + ']').padEnd(9)
    out.push(tag + ' ' + c.id + '  ' + c.title + '  {' + c.proof + (c.required ? '' : ', optional') + '}')
    if (c.summary) out.push('           ' + c.summary)
    if (c.reason) out.push('           ' + (c.status === 'NOT-RUN' ? 'not run: ' : 'n/a: ') + c.reason)
    const shown = c.findings.filter(f => f.severity !== 'INFO' || verbose)
    for (const f of shown.slice(0, verbose ? 1000 : maxLines)) out.push('           ' + (f.waived ? 'waived ' : '') + f.severity + ' ' + f.code + ' ' + f.subject + ' — ' + f.message)
    if (shown.length > (verbose ? 1000 : maxLines)) out.push('           … ' + (shown.length - maxLines) + ' more (see --json for all)')
    if (c.findingsTruncated) out.push('           (' + c.findingsTruncated + ' findings beyond --max-findings are only counted)')
  }
  out.push('')
  out.push('VERDICT ' + s.verdict + (s.verdict === 'PASS' && !s.clean ? ' WITH WAIVERS' : '') + ' (exit ' + s.exitCode + ') — ' + STATUS.filter(k => s.counts[k]).map(k => s.counts[k] + ' ' + k).join(', '))
  if (s.failedChecks.length) out.push('failed:  ' + s.failedChecks.join(' '))
  if (s.warnedChecks.length) out.push('warned:  ' + s.warnedChecks.join(' '))
  for (const n of s.notRunChecks) out.push('not run: ' + n.id + (n.required ? '' : ' (optional)') + ' — ' + n.reason)
  for (const n of s.naChecks) out.push('n/a:     ' + n.id + ' — ' + n.reason)
  if (s.waivedChecks.length) out.push('waived:  ' + s.waivedChecks.join(' '))
  if (s.unusedWaivers.length) out.push('unused waivers (no such finding): ' + s.unusedWaivers.join(' '))
  if (doc.meta.baselineWritten) out.push('baseline written: ' + doc.meta.baselineWritten.file + ' (' + doc.meta.baselineWritten.packages + ' packages) under verdict ' + doc.meta.baselineWritten.recordedVerdict + (doc.meta.baselineWritten.recordedVerdict === 'PASS' ? '' : ' - it acknowledges a state the audit did not pass'))
  for (const [proof, l] of Object.entries(s.levels ?? {}))
    out.push(('level ' + proof + ':').padEnd(19) + l.claim + (l.failed.length ? ' · failed ' + l.failed.join(' ') : '') + (l.notRun.length ? ' · not run ' + l.notRun.join(' ') : ''))
  for (const [id, n] of Object.entries(s.pendingObserved ?? {})) out.push('pending re-pin observed: ' + id + ' (' + n + ' finding' + (n === 1 ? '' : 's') + ', still failing until re-pinned)')
  if (s.repins?.length) {
    out.push('re-pins proposed by findings (review the change first; nothing is applied): ' + s.repins.length)
    for (const r of s.repins.slice(0, verbose ? 1000 : maxLines)) out.push('  ' + r.check + ' ' + r.at + (r.set !== undefined ? ' = ' + JSON.stringify(r.set) : ' += ' + JSON.stringify(r.add)).slice(0, verbose ? 100000 : 220))
    if (!verbose && s.repins.length > maxLines) out.push('  … ' + (s.repins.length - maxLines) + ' more in summary.repins (--json)')
  }
  out.push('claims:  inventory ' + s.claims.inventory + ' · static ' + s.claims.static + ' · functional ' + s.claims.functional)
  out.push(s.proofStatement)
  out.push('report digest ' + doc.reportDigest)
  return out.join('\n') + '\n'
}

// ════════════════════════════════════════════════════════════════════════════
// 19. CLI
// ════════════════════════════════════════════════════════════════════════════
export const HELP = `dsh-parity: compare an AG Desktop runtime with the stock DeepSeek Harness (DSH) install it was built from

usage:
  node dsh-parity.mjs [audit] --ag <path> [--stock <path>] [--desktop <dir>] [options]
  node dsh-parity.mjs policy --target <win32-x64|darwin-arm64>   print the built-in policy (policy.mjs) as JSON
  node dsh-parity.mjs selftest [--static-only]   skip all functional probe tests with --static-only
  node dsh-parity.mjs help

paths (explicit; nothing is hardcoded; any of these shapes is accepted for --ag/--stock):
  --ag <path>        the packaged runtime: its node_modules dir, the runtime dir, the Windows app dir
                     ("AG Desktop"), the macOS "AG Desktop.app", or a folder holding one of them
  --stock <path>     the stock install the build starts from (desktop/.tmp-runtime, or any dir with node_modules)
  --desktop <dir>    desktop sources: package.json, pnpm-lock.yaml, .npmrc, scripts/, runtime/
  --target <t>       win32-x64 | darwin-arm64 (default: inferred from the runtime)

optional inputs:
  --baseline <file>          compare against a baseline written earlier (silent removals / upgrades / content changes)
  --write-baseline <file>    write a baseline of the audited AG tree (acknowledges the current state; records the verdict)
  --profile-evidence <file>  the builder's evidence/<platform>/profile.json from the SAME build (an independent oracle)
  --probe                    opt-in, runs code from the audited runtime: RG-003 evaluates presets.mjs with this machine's
                             node, FN-001 imports packaged modules with the runtime's own node (target must equal this
                             machine); both under --permission (no writes outside a scratch dir, no child processes,
                             no network) with a scrubbed environment. Load-level only.
  --probe-all                like --probe, but imports every official package that has a Node entry
  --probe-addons             let the probe load native addons (they bypass the permission sandbox; off by default)
  --probe-timeout-ms <n>     per-module timeout for the probe (default 60000)

output / policy:
  --policy <file>    audit against this policy JSON instead of the built-in one (the report says so)
  --json <file|->    write the machine-readable report ("-" = stdout; the text report then goes to stderr)
  --quiet            no text report
  --verbose          include INFO findings and all findings in the text report
  --show-paths       keep absolute paths in the report (default: scrubbed to <ag>, <stock>, <desktop>, <home>, <tmp>)
  --strict           WARN counts as FAIL, and --waive is refused: exit 0 means a clean PASS
  --waive <ids>      comma list: CHECK-ID (whole check) or CHECK-ID:CODE (one finding code); waived items stay visible
  --hash-limit-mb <n> compare files larger than n MiB by size only (default: hash every byte)
  --max-findings <n> findings kept per check in the JSON (default 200)

exit codes: 0 PASS · 1 FAIL · 2 usage/input error · 3 INCOMPLETE (a required check could not run) · 4 internal error
A full audit hashes about 1 GB per tree; start it through your machine's crash-safe job wrapper if it needs one.
`
export function parseArgs(argv) {
  const o = { command: 'audit', waive: [] }
  const args = argv.slice()
  if (args[0] && !args[0].startsWith('-')) o.command = args.shift()
  if (o.command === 'selftest' && args.length === 1 && args[0] === '--static-only') return { ...o, staticOnly: true }
  const takes = new Set(['ag', 'stock', 'desktop', 'target', 'baseline', 'write-baseline', 'profile-evidence', 'json', 'waive', 'hash-limit-mb', 'max-findings', 'probe-timeout-ms', 'policy'])
  const flags = new Set(['probe', 'probe-all', 'probe-addons', 'quiet', 'verbose', 'show-paths', 'strict', 'help'])
  for (let i = 0; i < args.length; i++) {
    let a = args[i]
    if (!a.startsWith('--')) throw new UsageError('unexpected argument "' + a + '" (options start with --)')
    let val = null
    const eq = a.indexOf('=')
    if (eq > 0) {
      val = a.slice(eq + 1)
      a = a.slice(0, eq)
    }
    const key = a.slice(2)
    if (flags.has(key)) {
      if (val !== null) throw new UsageError('--' + key + ' does not take a value')
      o[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = true
    } else if (takes.has(key)) {
      if (val === null) {
        val = args[++i]
        if (val === undefined || (val.startsWith('--') && val !== '-')) throw new UsageError('--' + key + ' needs a value')
      }
      const name = key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      if (key === 'waive') o.waive.push(...val.split(',').map(s => s.trim()).filter(Boolean))
      else if (['hash-limit-mb', 'max-findings', 'probe-timeout-ms'].includes(key)) {
        const n = Number(val)
        if (!Number.isFinite(n) || n < 0) throw new UsageError('--' + key + ' needs a non-negative number')
        o[name] = n
      } else o[name] = val
    } else throw new UsageError('unknown option --' + key)
  }
  return o
}
export async function main(argv, io = { out: s => process.stdout.write(s), err: s => process.stderr.write(s) }) {
  let o
  try {
    o = parseArgs(argv)
    if (o.command === 'help' || o.help) {
      io.out(HELP)
      return EXIT.PASS
    }
    if (o.command === 'selftest') {
      let status = EXIT.PASS
      for (const name of ['dsh-parity.selftest.mjs', 'inventory.selftest.mjs']) {
        const file = path.join(path.dirname(fileURLToPath(import.meta.url)), name)
        if (!isFile(file)) throw new UsageError(name + ' is not next to dsh-parity.mjs')
        const args = o.staticOnly ? [file, '--static-only'] : [file]
        const r = spawnSync(process.execPath, args, { stdio: 'inherit', windowsHide: true })
        if (status === EXIT.PASS) status = r.status ?? EXIT.INTERNAL
      }
      return status
    }
    if (o.command === 'policy') {
      if (!TARGETS.includes(o.target)) throw new UsageError('policy needs --target ' + TARGETS.join(' | '))
      io.out(JSON.stringify(defaultPolicy(o.target), null, 1) + '\n')
      return EXIT.PASS
    }
    if (o.command !== 'audit') throw new UsageError('unknown command "' + o.command + '" (audit, policy, selftest, help)')
    if (!o.ag) throw new UsageError('--ag <path> is required')
    if (o.writeBaseline && o.writeBaseline === o.baseline) throw new UsageError('--baseline and --write-baseline must be different files')
    if (o.json && o.json !== '-' && o.writeBaseline && path.resolve(o.json) === path.resolve(o.writeBaseline)) throw new UsageError('--json and --write-baseline must be different files')
    if (o.probeAddons && !(o.probe || o.probeAll)) throw new UsageError('--probe-addons needs --probe or --probe-all')
    if (o.strict && o.waive.length) throw new UsageError('--strict does not accept --waive: a strict run passes only when nothing needs waiving')
    const log = o.verbose ? m => io.err('[dsh-parity] ' + m + '\n') : undefined
    const { report, exitCode } = await runAudit({ ...o, policyFile: o.policy, policy: undefined, log, outputs: { '--json': o.json } })
    const text = renderText(report, { verbose: o.verbose })
    if (o.json === '-') {
      io.out(JSON.stringify(report, null, 1) + '\n')
      if (!o.quiet) io.err(text)
    } else {
      if (o.json) {
        fs.mkdirSync(path.dirname(path.resolve(o.json)), { recursive: true })
        fs.writeFileSync(o.json, JSON.stringify(report, null, 1) + '\n')
      }
      if (!o.quiet) io.out(text)
    }
    return exitCode
  } catch (e) {
    if (e instanceof UsageError) {
      io.err('dsh-parity: ' + e.message + '\n')
      if (e.extra?.probes) io.err('  looked at:\n' + e.extra.probes.map(p => '    ' + p.candidate + (p.found ? '  ← found' : '') + '  (' + p.why + ')').join('\n') + '\n')
      if (e.extra?.matches) io.err('  matches:\n' + e.extra.matches.map(p => '    ' + p).join('\n') + '\n')
      io.err('run "node dsh-parity.mjs help" for usage\n')
      return EXIT.USAGE
    }
    io.err('dsh-parity: internal error: ' + (e?.stack ?? e) + '\n')
    return EXIT.INTERNAL
  }
}
const invoked = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()
if (invoked) process.exitCode = await main(process.argv.slice(2))
