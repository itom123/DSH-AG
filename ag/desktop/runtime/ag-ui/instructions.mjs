// User-global AGENTS.md links for one AG account.
//
// DSH's own agent-instructions plugin reads $DSH_HOME/AGENTS.md, then
// $DSH_AGENTS_HOME/AGENTS.md, before the project chain. AG points both homes
// at the account's private directory, so a link copies the version the user
// approved into those two files and the official loader does the rest.
// Sources are only opened for reading. An edit, move or replacement drops the
// copy until the user reviews the file again. Unlinked files are read only
// while the user lists them, never when an account resumes.
//
// The loader reads the copies whenever it composes a model step, including
// the first step of a turn DSH starts by itself. So the copies are checked
// before DSH starts (settleInstructions) and again before every step
// (settle), each within a bounded wait. A check that cannot finish in time
// withdraws AG's copies: DSH then reads none of AG's text rather than text
// the user has not approved in its current form. Files AG did not write are
// never changed, and Settings says when DSH may still read one.
//
// The pinned loader has no way to skip one file: removing AG's own copy is
// the only way to keep it out. When a copy AG no longer approves, or cannot
// verify, stays in its slot (another program holds it open, or the file or
// folder refuses deletion), the step is held before DSH composes it, with a
// notice that names the slot, never its path or text (guardInstructions).
// The ag-ui row mounts a barrier with DSH itself, so a turn DSH starts before
// AG's tool manager exists waits for that check (instructionBarrier).
//
// Read permission comes only from the exact bytes of a currently reviewed
// subset. The account record separately authorizes replacing/removing a file
// AG installed. An absent, stale or damaged record must never turn an unknown
// file into an approved one, or an approved handwritten file into AG property.
import { createHash, randomUUID } from 'node:crypto'
import { unwatchFile, watchFile } from 'node:fs'
import { link as install, lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, normalize, relative } from 'node:path'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { checkInput, installInput } from './held-input.mjs'

export const instructionOps = new Set(['enableInstruction', 'disableInstruction', 'unlinkInstruction'])
// The official chain budget is 64 KiB. Leave room for its frame and headings
// so the loader never silently drops or truncates an approved file.
export const maxSourceBytes = 60 * 1024
export const chainBudget = 60 * 1024
const maxLinks = 8
// Longest wait before launch or a model step. Sources are small local files,
// so a check normally takes milliseconds; this bounds a sleeping or syncing drive.
export const settleLimit = 3000
// Timer retries of a copy AG could not update. Every step and every Settings
// refresh still try again; this only bounds the background timer.
const backgroundRetries = 5
// The longest a turn DSH starts by itself waits for AG's tool manager.
export const barrierWait = 15000
const slots = ['dsh', 'agents']
export const destinations = { dsh: '$DSH_HOME/AGENTS.md', agents: '$DSH_AGENTS_HOME/AGENTS.md' }
// How notices name AG's record: like the slots, never by its machine path.
export const recordName = '$DSH_HOME/state/ag-instructions.json'
// AG's record holds a few hundred bytes; anything far larger is not one.
const maxRecordBytes = 64 * 1024

const sha = data => createHash('sha256').update(data).digest('hex')
const hash = data => sha(JSON.stringify(data))
const invalid = () => {
  throw Error('Invalid instruction link')
}
const keyPath = p => (process.platform === 'win32' ? normalize(p).toLowerCase() : normalize(p))
// The same rule as links.mjs: an absolute local path, never a network share.
export function localPath(p) {
  return (
    typeof p === 'string' &&
    p.length <= 4096 &&
    !p.includes('\0') &&
    isAbsolute(p) &&
    !/^[/\\]{2}/.test(p) &&
    (process.platform !== 'win32' || (/^[a-z]:[/\\]/i.test(p) && !p.slice(2).includes(':')))
  )
}
function inside(parent, child) {
  const rel = relative(keyPath(parent), keyPath(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
const absent = e => e?.code === 'ENOENT' || e?.code === 'ENOTDIR'

// Fixed sources only. Each client's own user-global file; a project file is
// never a source. Claude's private files are deliberately not offered.
export function instructionSources(home = homedir()) {
  return [
    ['dsh', 'DSH', '.dsh/AGENTS.md'],
    ['agents', 'Agents', '.agents/AGENTS.md'],
    ['agents', 'Codex', '.codex/AGENTS.md'],
    ['agents', 'OpenCode', '.config/opencode/AGENTS.md'],
    ['agents', 'Gemini', '.gemini/GEMINI.md']
  ].map(([slot, source, file], order) => {
    const path = join(home, ...file.split('/'))
    return {
      id: hash(['instructions', keyPath(path)]),
      slot,
      source,
      order,
      native: order < 2,
      name: '~/' + file,
      path
    }
  })
}

// High-confidence credential shapes. A match keeps the file out of every
// prompt; the user sees the reason, never the value.
const credentials = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  /\b(?:sk|rk)-(?:[A-Za-z]+-)*[A-Za-z0-9_]{20,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bagdr?1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /\bbearer\s+[A-Za-z0-9_.~+/=-]{20,}/i,
  /\b(?:api[_-]?key|secret|token|password|passwd)["']?\s*[:=]\s*["']?[A-Za-z0-9_+/=.~-]{16,}/i
]
export const secretLike = text => credentials.some(pattern => pattern.test(text))

// Read one source without following it anywhere but its own target. The
// result carries the normalised text for composition, kept in this process.
export async function inspect(candidate, harness) {
  const row = { ...candidate }
  if (!localPath(candidate.path)) return { ...row, problem: 'unsupported' }
  let target
  try {
    target = await realpath(candidate.path)
  } catch (e) {
    return { ...row, problem: absent(e) ? 'missing' : 'unsupported' }
  }
  // Another account's DSH home, including our own copy, is never a source.
  if (!localPath(target) || (harness && inside(harness, target)))
    return { ...row, target, problem: 'unsupported' }
  let bytes
  try {
    const handle = await open(target, 'r')
    try {
      const info = await handle.stat()
      if (!info.isFile()) return { ...row, target, problem: 'unsupported' }
      if (info.size > maxSourceBytes) return { ...row, target, bytes: info.size, problem: 'limit' }
      const buffer = Buffer.alloc(maxSourceBytes + 1)
      let length = 0
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
        if (!bytesRead) break
        length += bytesRead
      }
      if (length > maxSourceBytes) return { ...row, target, bytes: length, problem: 'limit' }
      bytes = buffer.subarray(0, length)
    } finally {
      await handle.close()
    }
  } catch (e) {
    return { ...row, target, problem: absent(e) ? 'missing' : 'unsupported' }
  }
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return { ...row, target, bytes: bytes.length, problem: 'unsupported' }
  }
  text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  if (/[\0-\x08\x0b\x0e-\x1f\x7f]/.test(text))
    return { ...row, target, bytes: bytes.length, problem: 'unsupported' }
  const clean = text.trim()
  const base = { ...row, target, bytes: bytes.length, lines: clean ? clean.split('\n').length : 0 }
  if (!clean) return { ...base, problem: 'empty' }
  if (secretLike(clean)) return { ...base, problem: 'secret' }
  return { ...base, text: clean, digest: sha(clean), stamp: hash([keyPath(target), sha(bytes)]) }
}

// DSH's own source stays byte-for-byte in its slot. Other clients' files
// follow in source order with a heading. Equal text is written once.
export function compose(rows) {
  const seen = new Set(),
    parts = { dsh: [], agents: [] }
  for (const row of [...rows].sort((a, b) => a.order - b.order)) {
    if (seen.has(row.digest)) continue
    seen.add(row.digest)
    parts[row.slot].push(row.native ? row.text : 'Instructions linked from: ' + row.name + '\n\n' + row.text)
  }
  return Object.fromEntries(slots.map(s => [s, parts[s].length ? parts[s].join('\n\n') + '\n' : undefined]))
}
export const composedBytes = texts => slots.reduce((n, s) => n + Buffer.byteLength(texts[s] ?? ''), 0)
const blank = () => ({ dsh: new Map(), agents: new Map() })
// Every copy AG could write from these rows: the text of each subset, in
// source order, with the links whose text it holds. A copy whose text is all
// still approved may be read, even if a newer link is missing from it, so a
// locked slot does not hold every step.
function acceptable(rows) {
  const out = blank()
  for (let set = 1; set < 2 ** rows.length; set++) {
    const some = rows.filter((_, i) => set & (2 ** i))
    const texts = compose(some)
    for (const slot of slots)
      if (texts[slot] !== undefined)
        out[slot].set(
          sha(Buffer.from(texts[slot])),
          some.filter(r => r.slot === slot).map(r => r.id)
        )
  }
  return out
}
const flat = text =>
  String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
export const repeats = (known, text) =>
  Array.isArray(known) && known.some(k => typeof k === 'string' && flat(k).includes(text))

export function preview(text, lines = 8, width = 100) {
  const all = text.split('\n')
  const shown = all.slice(0, lines).map(line => (line.length > width ? line.slice(0, width - 1) + '…' : line))
  return shown.join('\n') + (all.length > lines ? '\n…' : '')
}

// Writes stay inside AG's per-account layout. A missing, moved or foreign
// home disables the feature instead of reaching the user's real ~/.dsh.
export function accountHomes(env = process.env, home = homedir()) {
  const dshHome = env.DSH_HOME,
    agentsHome = env.DSH_AGENTS_HOME
  if (!localPath(dshHome) || !localPath(agentsHome) || !localPath(home)) return
  if ([dshHome, agentsHome].some(path => path.split(/[/\\]/).some(part => part === '.' || part === '..')))
    return
  if (keyPath(agentsHome) !== keyPath(join(dshHome, 'agents'))) return
  const harness = dirname(dshHome)
  if (basename(harness) !== 'harness' || inside(harness, home) || inside(dshHome, home)) return
  if ([join(home, '.dsh'), join(home, '.agents')].some(p => inside(p, dshHome) || inside(dshHome, p))) return
  return {
    dshHome,
    agentsHome,
    harness,
    ledger: join(dshHome, 'state', 'ag-instructions.json'),
    files: { dsh: join(dshHome, 'AGENTS.md'), agents: join(agentsHome, 'AGENTS.md') }
  }
}

function sanitize(list, candidates) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const x of list.slice(0, maxLinks)) {
    const c = candidates.find(c => c.id === x?.id)
    if (
      !c ||
      typeof x.path !== 'string' ||
      keyPath(x.path) !== keyPath(c.path) ||
      !/^[0-9a-f]{64}$/.test(x.stamp) ||
      typeof x.active !== 'boolean' ||
      out.some(y => y.id === c.id)
    )
      continue
    out.push(link(c, x.stamp, x.active))
  }
  return out.sort((a, b) => order(candidates, a) - order(candidates, b))
}
const link = (c, stamp, active) => ({ id: c.id, name: c.name, path: c.path, source: c.source, stamp, active })
const order = (candidates, x) => candidates.findIndex(c => c.id === x.id)

async function retry(fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      // Windows can briefly refuse a rename while a reader holds the file.
      if (attempt >= 4 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e
      await new Promise(resolve => setTimeout(resolve, 40 * (attempt + 1)))
    }
  }
}
// Stage in the same directory. Record the identity of the staged object
// before publishing it. A failed exclusive install can't claim a file that
// another process created, even one with identical text.
async function staged(file, data, publish) {
  const temp = join(dirname(file), '.ag-' + randomUUID() + '.tmp')
  const handle = await open(temp, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(data)
    } finally {
      await handle.close()
    }
    await publish(temp)
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function directory(path, create = false) {
  let info
  try {
    info = await lstat(path)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    if (!create) return false
    await mkdir(path, { mode: 0o700 })
    info = await lstat(path)
  }
  if (info.isSymbolicLink() || !info.isDirectory() || keyPath(await realpath(path)) !== keyPath(path))
    invalid()
  return true
}

// Check each parent before descending or creating a missing child. Neither
// lstat of the leaf nor the main process's check of DSH_HOME covers a junction
// at agents/ or state/. Never look through one, even to check for absence.
async function accountDirectory(roots, path, create = false) {
  if (create && !(await directory(dirname(roots.harness)))) invalid()
  if (!(await directory(roots.harness, create)) || !(await directory(roots.dshHome, create))) return false
  return path === roots.dshHome || directory(path, create)
}

const accountKey = roots => hash(['instructions-v2', keyPath(roots.dshHome)])
// File identity survives a same-directory rename. A digest alone can be
// replayed against a different account or a handwritten replacement.
function proof(roots, slot, stat, digest) {
  if (!stat.ino) invalid()
  return hash([accountKey(roots), slot, String(stat.dev), String(stat.ino), String(stat.mtimeNs), digest])
}

async function accountFile(file, limit) {
  let info
  try {
    info = await lstat(file, { bigint: true })
  } catch (e) {
    if (e.code === 'ENOENT') return
    throw e
  }
  if (
    !info.isFile() ||
    info.nlink !== 1n ||
    info.size > limit ||
    keyPath(await realpath(file)) !== keyPath(file)
  )
    invalid()
  const same = stat =>
    stat.isFile() &&
    stat.nlink === 1n &&
    stat.dev === info.dev &&
    stat.ino === info.ino &&
    stat.size === info.size &&
    stat.ctimeNs === info.ctimeNs &&
    stat.mtimeNs === info.mtimeNs
  const handle = await open(file, 'r')
  try {
    if (!same(await handle.stat({ bigint: true }))) invalid()
    const bytes = Buffer.alloc(Number(info.size) + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== Number(info.size) || !same(await lstat(file, { bigint: true }))) invalid()
    return { info, bytes: bytes.subarray(0, length) }
  } finally {
    await handle.close()
  }
}

// {} is an empty account. A damaged or legacy digest-only record (null)
// can't establish ownership. A transient read error (undefined) may clear.
// Neither authorizes a mutation. Only the two sides of a pending rename can
// be recorded together.
const proofList = list =>
  Array.isArray(list) &&
  list.length >= 1 &&
  list.length <= 2 &&
  list.every(d => typeof d === 'string' && /^[0-9a-f]{64}$/.test(d))
async function readLedger(roots) {
  let file
  try {
    if (!(await accountDirectory(roots, dirname(roots.ledger)))) return {}
    file = await retry(() => accountFile(roots.ledger, maxRecordBytes))
    if (!file) return {}
  } catch (e) {
    return e.code ? undefined : null
  }
  try {
    const raw = file.bytes.toString('utf8')
    const data = JSON.parse(raw)
    // Reject ambiguous records (including duplicate JSON keys).
    if (JSON.stringify(data) !== raw) return null
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null
    const { version, account, ...book } = data
    if (!Object.keys(data).length) return {}
    if (version !== 2 || account !== accountKey(roots)) return null
    if (
      !Object.keys(book).length ||
      !Object.keys(book).every(key => slots.includes(key) && proofList(book[key]))
    )
      return null
    return book
  } catch {
    return null
  }
}

async function slotState(roots, slot) {
  const file = roots.files[slot]
  try {
    if (!(await accountDirectory(roots, dirname(file)))) return { kind: 'absent' }
    // DSH accepts larger files than AG can ever compose. Over budget,
    // unreadable, linked and non-regular files are all unsafe to pass through.
    const current = await retry(() => accountFile(file, chainBudget))
    if (!current) return { kind: 'absent' }
    const digest = sha(current.bytes)
    return { kind: 'file', digest, proof: proof(roots, slot, current.info, digest) }
  } catch {
    return { kind: 'unsafe' }
  }
}

const owns = (book, slot, state) => state.kind === 'file' && !!book?.[slot]?.includes(state.proof)
async function snapshot(roots) {
  const files = {}
  try {
    await accountDirectory(roots, dirname(roots.ledger))
  } catch {
    // A redirected state directory also breaks the account boundary.
    for (const slot of slots) files[slot] = { kind: 'unsafe' }
    return { files, book: null }
  }
  const book = await readLedger(roots)
  for (const slot of slots) files[slot] = await slotState(roots, slot)
  // Reject a partially matching restore as a unit, before either slot is
  // changed. An independent, unregistered file is never ours to manage.
  const conflict = slots.some(
    s => files[s].kind === 'unsafe' || (files[s].kind === 'file' && book?.[s] && !owns(book, s, files[s]))
  )
  return { files, book, conflict }
}

// Shared by Settings, the normal guard and the managerless startup barrier.
// Without verified sources the barrier has an empty set of allowed bytes.
function classify({ files, book, conflict }, accepted = blank()) {
  const out = []
  for (const slot of slots) {
    const state = files[slot]
    if (state.kind === 'absent' || (state.kind === 'file' && accepted[slot].has(state.digest))) continue
    const owned = !conflict && owns(book, slot, state)
    const kind = state.kind === 'unsafe' ? 'unsafe' : owned ? 'stale' : 'unverified'
    let reason = kind
    if (kind === 'unverified' && !book) reason = book === null ? 'damaged' : 'unknown'
    out.push({ slot, kind, reason, digest: state.digest })
  }
  return out
}
function refusal(states) {
  if (states.length)
    return {
      slots: states.map(({ slot, reason, digest }) => ({
        slot,
        destination: destinations[slot],
        reason,
        digest
      }))
    }
}
const unavailable = () => refusal(slots.map(slot => ({ slot, reason: 'unsafe' })))

// 'done' or 'failed' when the promise settles first, 'late' when the time
// limit or the caller's signal comes first.
function within(promise, ms, signal) {
  return new Promise(resolve => {
    const finish = value => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', late)
      resolve(value)
    }
    const late = () => finish('late')
    const timer = setTimeout(late, ms)
    if (signal?.aborted) return late()
    signal?.addEventListener('abort', late, { once: true })
    promise.then(
      () => finish('done'),
      () => finish('failed')
    )
  })
}

export function instructionManager({
  home = homedir(),
  env = process.env,
  initial,
  watch = true,
  interval = 1250,
  limit = settleLimit,
  // Tests stand in a slow or stalled drive here. The product uses inspect.
  read = inspect
} = {}) {
  const roots = accountHomes(env, home)
  const candidates = instructionSources(home)
  const byId = id => candidates.find(c => c.id === id)
  let links = sanitize(initial, candidates)
  let closed = false,
    queue = Promise.resolve(),
    timer,
    pending
  const outcome = {}
  const observers = new Map()
  // Slot writes queue apart from source checks, so a withdrawal never waits
  // for a slow source. Each withdrawal starts an epoch; a check that began
  // before it writes nothing. Withdrawn: AG's copies are out until a check ends.
  let epoch = 0,
    withdrawn = false,
    withdrawing,
    writes = Promise.resolve()
  let failures = 0,
    again
  // Digests of the copies DSH may read now: AG's text for any set of linked
  // files whose sources still match their approved version, each with the
  // links whose text it holds. Empty until a check finishes, and from a
  // withdrawal until the next one.
  let accepted = blank()
  function run(fn) {
    const next = queue.then(() => {
      if (closed) invalid()
      return fn()
    })
    queue = next.catch(() => {})
    return next
  }
  function exclusive(fn) {
    const next = writes.then(fn)
    writes = next.catch(() => {})
    return next
  }
  async function verified(list) {
    const rows = []
    for (const x of list) {
      if (!x.active) continue
      const row = await read(byId(x.id), roots.harness)
      if (!row.problem && row.stamp === x.stamp) rows.push(row)
    }
    return rows
  }
  async function requireBook(book) {
    if (JSON.stringify(await readLedger(roots)) !== JSON.stringify(book)) invalid()
  }
  async function record(book, slot, proofs) {
    const next = { ...book }
    if (proofs) next[slot] = proofs
    else delete next[slot]
    const data = Object.keys(next).length ? { version: 2, account: accountKey(roots), ...next } : {}
    await accountDirectory(roots, dirname(roots.ledger), true)
    await staged(roots.ledger, JSON.stringify(data), temp =>
      retry(async () => {
        await requireBook(book)
        await rename(temp, roots.ledger)
      })
    )
    if (proofs) book[slot] = proofs
    else delete book[slot]
  }
  async function place(slot, text, { files, book, conflict }) {
    const file = roots.files[slot]
    const current = files[slot]
    if (current.kind === 'unsafe') return 'occupied'
    if (book === null || conflict) return 'damaged'
    if (!book) return 'failed'
    const exists = current.kind === 'file'
    // Even a byte-for-byte match with the desired text is not ownership.
    if (exists && !owns(book, slot, current)) return 'occupied'
    const unchanged = async () => {
      await requireBook(book)
      const live = await slotState(roots, slot)
      if (live.kind !== current.kind || live.proof !== current.proof) invalid()
    }
    if (text === undefined) {
      if (exists)
        await retry(async () => {
          await unchanged()
          await rm(file)
        })
      if (book[slot]) await record(book, slot)
      return 'idle'
    }
    const digest = sha(text)
    if (current.digest === digest) return 'applied'
    await accountDirectory(roots, dirname(file), true)
    await staged(file, text, async temp => {
      const next = proof(roots, slot, await lstat(temp, { bigint: true }), digest)
      await unchanged()
      await record(book, slot, exists ? [current.proof, next] : [next])
      await retry(async () => {
        await unchanged()
        if (exists) await rename(temp, file)
        else await install(temp, file)
      })
      if (exists) await record(book, slot, [next])
    })
    return 'applied'
  }
  async function update(texts) {
    const account = await snapshot(roots)
    for (const slot of slots) {
      try {
        outcome[slot] = await place(slot, texts[slot], account)
      } catch {
        outcome[slot] = 'failed'
      }
    }
  }
  // A slot AG could not update is tried again after growing pauses, a few
  // times, and by every later check, including the one before each model step
  // and each refresh in Settings.
  function retryLater() {
    clearTimeout(again)
    if (closed || !slots.some(s => outcome[s] === 'failed')) {
      failures = 0
      return
    }
    if (failures >= backgroundRetries) return
    again = setTimeout(() => void refresh().catch(() => {}), Math.min(60000, 1000 * 4 ** failures++))
    again.unref?.()
  }
  async function materialize() {
    if (!roots || closed) return
    const start = epoch
    let rows
    try {
      rows = await verified(links)
    } catch {
      rows = []
    }
    const texts = compose(rows)
    while (composedBytes(texts) > chainBudget && rows.length) {
      rows.pop()
      Object.assign(texts, compose(rows))
    }
    const current = await exclusive(async () => {
      if (closed || start !== epoch) return false
      await update(texts)
      accepted = acceptable(rows)
      withdrawn = false
      return true
    })
    // A withdrawal overtook this check and queued another one.
    if (!current) return
    retryLater()
    observe()
  }
  // Takes AG's own copies out at once, without waiting for any source. A
  // later check puts verified copies back.
  function withdraw() {
    epoch++
    return (withdrawing ??= exclusive(async () => {
      accepted = blank()
      await update({})
      withdrawn = slots.every(s => outcome[s] === 'idle')
      retryLater()
      if (!closed) void refresh().catch(() => {})
    }).finally(() => (withdrawing = undefined)))
  }
  // One source check at a time. Callers that arrive while one is still
  // queued share it, so a burst of model steps costs a single check.
  function refresh() {
    if (!pending) {
      pending = run(() => {
        pending = undefined
        return materialize()
      })
      pending.catch(() => {})
    }
    return pending
  }
  // Before DSH composes a model step, and before it starts at all. Never
  // throws: on a slow or failed check, AG's copies are withdrawn instead.
  // Returns undefined when DSH may read the slots, otherwise the slots that
  // still hold a copy AG does not approve now and could not remove, or a
  // file it cannot vouch for while its record is unreadable or damaged.
  async function settle(signal) {
    if (signal?.aborted) return
    if (!roots || closed) return unavailable()
    try {
      const check = refresh()
      // Nothing of AG's is in the slots until a check succeeds.
      if (!withdrawn) {
        const result = await within(check, limit, signal)
        if (result !== 'done' && !signal?.aborted && !closed && !withdrawn) await withdraw()
      }
    } catch {
      return unavailable()
    }
    if (signal?.aborted) return
    if (closed) return unavailable()
    // Judge the final disk state inside the write queue, including changes
    // since the first snapshot and a failed or interrupted replacement.
    return exclusive(async () => refusal(classify(await snapshot(roots), accepted))).catch(unavailable)
  }
  const notices = states =>
    states.map(({ slot, kind }) => ({ slot, destination: destinations[slot], state: kind }))
  function observe() {
    if (!watch || closed) return
    const paths = new Set(links.filter(x => x.active).map(x => x.path))
    for (const [path, fn] of observers)
      if (!paths.has(path)) {
        unwatchFile(path, fn)
        observers.delete(path)
      }
    for (const path of paths)
      if (!observers.has(path)) {
        const changed = () => {
          if (closed) return
          clearTimeout(timer)
          timer = setTimeout(() => void reconcile().catch(() => {}), 90)
          timer.unref?.()
        }
        watchFile(path, { interval, persistent: false }, changed)
        observers.set(path, changed)
      }
  }
  const reconcile = () => refresh()
  // Resume only checks approved files, and removes a stale copy of ours.
  if (roots) void reconcile().catch(() => {})
  return {
    get ready() {
      return !!roots
    },
    reconcile,
    settle,
    // Metadata only. The renderer never receives instruction text.
    list(known) {
      return run(async () => {
        if (!roots) return { ready: false, rows: [] }
        // Refresh in Settings also retries a slot AG could not update, ends a
        // withdrawal once the sources answer again, and sees a record the
        // user has removed or restored.
        await materialize()
        const seen = new Map()
        for (const c of candidates) seen.set(c.id, await read(c, roots.harness))
        const fresh = x => x.active && seen.get(x.id)?.stamp === x.stamp
        const active = links.filter(fresh).map(x => seen.get(x.id))
        const account = await snapshot(roots)
        const states = classify(account, accepted)
        const passing = states.length === 0
        const rows = []
        for (const c of candidates) {
          const row = seen.get(c.id)
          const ref = links.find(x => x.id === c.id)
          if (!ref && row.problem === 'missing') continue
          // An unlinked file repeats any link in use; a linked one only an earlier link.
          const earlier = r =>
            r.id !== c.id &&
            (!ref?.active || r.order < c.order) &&
            (r.digest === row.digest || keyPath(r.target) === keyPath(row.target))
          const twin = !row.problem && (active.some(earlier) || repeats(known, row.text))
          // A held step reads neither slot. On a passing step label only
          // the approved subset actually present, including read-only files.
          const file = account.files[c.slot]
          const used = passing && ref && fresh(ref) && accepted[c.slot].get(file.digest)?.includes(c.id)
          const running = used && outcome[c.slot] === 'applied' && owns(account.book, c.slot, file)
          const kept = used && !running
          const problem =
            row.problem ??
            (ref && row.stamp !== ref.stamp
              ? 'changed'
              : twin
                ? 'duplicate'
                : !ref?.active || running
                  ? undefined
                  : ['occupied', 'failed', 'damaged'].includes(outcome[c.slot])
                    ? outcome[c.slot]
                    : !passing
                      ? 'held'
                      : kept
                        ? 'occupied'
                        : 'limit')
          rows.push({
            id: c.id,
            name: c.name,
            source: c.source,
            slot: c.slot,
            destination: destinations[c.slot],
            linked: !!ref,
            active: !!ref?.active,
            status: running ? 'ready' : kept ? 'kept' : !ref ? 'available' : ref.active ? 'failed' : 'paused',
            ...(problem ? { problem } : {}),
            ...(row.bytes !== undefined ? { bytes: row.bytes } : {}),
            ...(row.lines !== undefined ? { lines: row.lines } : {}),
            ...(row.digest ? { digest: row.digest.slice(0, 12) } : {})
          })
        }
        const folder = basename(roots.dshHome)
        return {
          ready: true,
          rows,
          slots: notices(states),
          ...((states.length || rows.some(row => ['damaged', 'occupied'].includes(row.problem))) &&
          /^[a-f0-9]{64}$/.test(folder)
            ? { folderHint: folder.slice(0, 10) }
            : {})
        }
      })
    },
    // Returns the next saved preferences and, to turn a link on, the review
    // the main process shows in a native dialog before anything is saved.
    plan(prefs, change, known) {
      return run(async () => {
        const c = byId(change?.id)
        if (!roots || !c || !instructionOps.has(change.op)) invalid()
        const current = sanitize(prefs?.instructions, candidates)
        const ref = current.find(x => x.id === c.id)
        const next = structuredClone(prefs ?? {})
        if (change.op !== 'enableInstruction') {
          if (!ref) invalid()
          next.instructions =
            change.op === 'unlinkInstruction'
              ? current.filter(x => x.id !== c.id)
              : current.map(x => (x.id === c.id ? { ...x, active: false } : x))
          return { next }
        }
        const row = await read(c, roots.harness)
        if (row.problem) invalid()
        const others = await verified(current.filter(x => x.id !== c.id))
        if (
          others.some(r => r.digest === row.digest || keyPath(r.target) === keyPath(row.target)) ||
          repeats(known, row.text) ||
          composedBytes(compose([...others, row])) > chainBudget
        )
          invalid()
        next.instructions = sanitize(
          [...current.filter(x => x.id !== c.id), link(c, row.stamp, true)],
          candidates
        )
        return {
          next,
          review: [
            {
              kind: 'instructions',
              name: c.name,
              source: c.source,
              target: row.target,
              destination: destinations[c.slot],
              bytes: row.bytes,
              lines: row.lines,
              digest: row.digest.slice(0, 12),
              preview: preview(row.text),
              // "Changed" only when it did. Resuming a paused, unchanged
              // file asks the ordinary question.
              again: !!ref && ref.stamp !== row.stamp
            }
          ]
        }
      })
    },
    // Saved preferences changed. Reconcile only when the links did.
    commit(list) {
      return run(async () => {
        const next = sanitize(list, candidates)
        if (JSON.stringify(next) === JSON.stringify(links)) return
        links = next
        await materialize()
      })
    },
    dispose() {
      closed = true
      clearTimeout(timer)
      clearTimeout(again)
      for (const [path, fn] of observers) unwatchFile(path, fn)
      observers.clear()
    }
  }
}

// The host settles an account's copies once before DSH starts, so a turn DSH
// begins by itself (a scheduled task, for example) never reads a stale copy.
// Bounded like a model step and never throws, so launch always continues.
// Returns what settle returns. A copy it could not remove is held by the
// barrier and the step guard until AG can remove it.
export async function settleInstructions(options = {}) {
  const manager = instructionManager({ ...options, watch: false })
  try {
    return await manager.settle()
  } finally {
    manager.dispose()
  }
}

// What a held step says, in the interface language. Slot and record names
// only, never a machine path or any instruction text.
export function heldNotice(held, english, scheduled = false) {
  const where = [...new Set(held.slots.map(s => s.destination))].join(english ? ' and ' : '、')
  const unknown = held.slots.some(s => s.reason === 'unknown')
  const unsafe = held.slots.some(s => s.reason === 'unsafe')
  const unverified = held.slots.some(s => s.reason === 'unverified')
  const damaged = held.slots.some(s => s.reason === 'damaged')
  if (scheduled) {
    // A valid older digest-only record also lacks file ownership evidence.
    const reason = damaged
      ? english
        ? ` AG could not verify the copy record at ${recordName}.`
        : `AG 无法核对副本记录 ${recordName}。`
      : ''
    const message = english
      ? `AG_> held this request. Check the global instructions at ${where} in Settings.${reason} The scheduled reminder is still queued and can resume automatically. Do not resend it. This request was not sent to the model.`
      : `AG_> 已暂停此请求。请在设置中检查 ${where} 的全局指令。${reason}定时提醒仍在队列中，可以自动恢复，请勿重复发送。此请求未发送给模型。`
    return Object.assign(new Error(message), { code: 'AG_INSTRUCTIONS_HELD' })
  }
  let detail
  if (unsafe) {
    detail = english
      ? `AG could not verify ${where}. Check the account folders for redirects and the files for links, read errors or sizes over 60 KB. Do not edit a link target. See Global instructions in Settings.`
      : `AG 无法核对 ${where}。请检查账户文件夹是否被重定向，文件是否为链接、无法读取或超过 60 KB。请勿修改链接目标。详见设置中的全局指令。`
  } else if (damaged || unverified) {
    detail = english
      ? `AG could not verify the global instructions at ${where}. Restore ${recordName} only from a backup for this account that matches both locations. If unsure, move the copies aside first, then move the record aside if present. Keep handwritten files. Refresh Global instructions in Settings.`
      : `AG 无法核对 ${where} 的全局指令。仅当本账户的备份与两处副本都相符时，才可恢复 ${recordName}。若不确定，请先移出并保留副本，再移出记录（如有）。请保留手写文件，然后在设置中刷新全局指令。`
  } else if (unknown) {
    detail = english
      ? `AG could not check the global instructions at ${where}. Try again in a moment.`
      : `AG 无法检查 ${where} 的全局指令。请稍后重试。`
  } else {
    detail = english
      ? `AG could not remove an old copy of your linked global instructions at ${where}, and DSH would send its text even though you disabled, unlinked or changed the source. Another program may have the file open, or the file or its folder may not allow deletion. Close that program or allow changes, then try again.`
      : `AG 无法移除 ${where} 中已链接全局指令的旧副本，DSH 会发送其中你已停用、解除链接或更改了来源的文字。可能有其他程序正打开此文件，或此文件或其文件夹不允许删除。请关闭该程序或允许修改，然后重试。`
  }
  const message = english
    ? `AG_> held this request. ${detail} This request was not sent to the model.`
    : `AG_> 已暂停此请求。${detail}此请求未发送给模型。`
  return Object.assign(new Error(message), { code: 'AG_INSTRUCTIONS_HELD' })
}

// The barrier and tool manager can be mounted in sibling Cordis contexts.
// Share checks only inside that host, and never trust a retired manager's
// asynchronous result (a closed manager legitimately returns undefined).
const hosts = new WeakMap()
const cleared = new WeakMap()
function guardState(ctx) {
  const root = ctx[Symbol.for('cordis.root')] ?? ctx
  if (!hosts.has(root)) hosts.set(root, { waiters: new Set(), generation: 0 })
  return hosts.get(root)
}

function stepGuard(host, english, wait) {
  return async (payload, next) => {
    const { signal } = payload
    let pass = cleared.get(payload)
    if (pass?.host !== host || pass.generation !== host.generation) {
      const check = async () => {
        if (!host.current && !host.generation && wait) await guarded(host, wait, signal)
        for (;;) {
          signal?.throwIfAborted()
          const { current, generation } = host
          const held = current
            ? await current.notes.settle(signal)
            : generation
              ? { slots: slots.map(slot => ({ slot, destination: destinations[slot], reason: 'unknown' })) }
              : await unchecked()
          if (generation !== host.generation) continue
          pass = { host, generation }
          return held
        }
      }
      do {
        await checkInput(payload, check, (held, scheduled) =>
          heldNotice(held, (host.current?.english ?? english)(), scheduled)
        )
      } while (pass.generation !== host.generation)
      cleared.set(payload, pass)
    }
    signal?.throwIfAborted()
    return next()
  }
}

export function guardInstructions(ctx, notes, english) {
  const host = guardState(ctx)
  const current = (host.current = { notes, english })
  host.generation++
  for (const wake of host.waiters) wake()
  const off = ctx.on('agent/pre-step', stepGuard(host, english), { global: true, prepend: true })
  return () => {
    off()
    if (host.current === current) {
      host.current = undefined
      host.generation++
    }
  }
}

// At launch a missed scheduled task may precede the manager. Only that
// initial gap may fall back to checking the slots without a manager.
export const instructionBarrier = {
  name: 'ag-instructions-barrier',
  apply(ctx, config) {
    const wait = Number.isSafeInteger(config?.wait) && config.wait >= 0 ? config.wait : barrierWait
    const english = () => process.env.DSH_AG_UI_LANG === 'en'
    installInput(ctx, appendPluginRecord)
    ctx.on('agent/pre-step', stepGuard(guardState(ctx), english, wait), { global: true, prepend: true })
  }
}
function guarded(host, ms, signal) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      host.waiters.delete(done)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    host.waiters.add(done)
    if (signal?.aborted) return done()
    signal?.addEventListener('abort', done, { once: true })
  })
}
// With no manager there is no reviewed subset, even after a restore.
async function unchecked(roots = accountHomes()) {
  if (!roots) return unavailable()
  return snapshot(roots)
    .then(account =>
      refusal(
        classify(account).map(state => (state.kind === 'stale' ? { ...state, reason: 'unknown' } : state))
      )
    )
    .catch(unavailable)
}
