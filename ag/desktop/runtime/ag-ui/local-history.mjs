// Run this decoder in the packaged Node process, outside Electron's event
// loop and outside the agent. The renderer never supplies a path or SQL.
import { readdir, lstat, realpath, open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join, relative, resolve, isAbsolute, sep } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { safeText, summarize, decodeHistory } from './history-text.mjs'

const max = 32 * 1024 * 1024
const sources = {
  dsh: ['.dsh', 'sessions'],
  'dsh-db': ['.dsh', 'sessions', '.segments', 'sessions.sqlite'],
  codex: ['.codex', 'sessions'],
  'codex-old': ['.codex', 'archived_sessions'],
  claude: ['.claude', 'projects'],
  t3: ['.t3', 'userdata', 'statev2.sqlite']
}
const database = id => id === 'dsh-db' || id === 't3'
function within(root, p) {
  const rel = relative(root, p)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}
async function assertPhysical(path, file) {
  const s = await lstat(path)
  if (
    s.isSymbolicLink() ||
    !(file ? s.isFile() : s.isDirectory()) ||
    relative(path, await realpath(path)) !== ''
  )
    throw Error('source')
  if (file && s.nlink !== 1) throw Error('source')
  return s
}
const match = (source, name) => {
  if (source === 'dsh') return /^session(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/.test(name)
  if (source === 'claude') return /^(?:[a-f0-9-]{12,}|agent-[a-z0-9-]+)\.jsonl$/i.test(name)
  return /^rollout-[a-z0-9_.-]+\.jsonl$/i.test(name)
}
const stamp = s => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join('/')
async function list(root, id) {
  let visited = 0,
    clipped = false
  const items = []
  async function walk(dir, level) {
    if (visited > 25000 || level > 5 || items.length >= 5000) {
      clipped = true
      return
    }
    await assertPhysical(dir, false)
    const nodes = await readdir(dir, { withFileTypes: true })
    if (id === 'dsh') {
      const latest = nodes
        .filter(n => n.isFile() && match(id, n.name))
        .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))[0]
      if (latest) nodes.splice(0, nodes.length, latest)
    }
    nodes.sort((a, b) => b.name.localeCompare(a.name))
    for (const n of nodes) {
      if (++visited > 25000 || items.length >= 5000) {
        clipped = true
        return
      }
      if (n.isSymbolicLink() || n.name.startsWith('.')) continue
      const path = join(dir, n.name)
      if (n.isDirectory()) {
        await walk(path, level + 1).catch(() => {
          clipped = true
        })
        continue
      }
      if (!n.isFile() || !match(id, n.name)) continue
      const s = await assertPhysical(path, true).catch(() => null)
      if (!s || !s.size) continue
      if (s.size > max && n.name.endsWith('.zstd')) {
        clipped = true
        continue
      }
      const parts = relative(root, path).split(sep)
      const name =
        id === 'dsh'
          ? parts.slice(-3, -1).join(' / ')
          : id === 'claude'
            ? parts.slice(-2).join(' / ')
            : n.name
      items.push({
        ref: { file: relative(root, path), stamp: stamp(s) },
        name: safeText(name).slice(-120),
        at: s.mtimeMs,
        size: s.size
      })
    }
  }
  await walk(root, 0)
  return { items: items.sort((a, b) => b.at - a.at).slice(0, 1500), clipped: clipped || items.length > 1500 }
}
async function fileText(root, source, ref) {
  const p = resolve(root, ref.file)
  if (!within(root, p) || !match(source, p.split(sep).at(-1))) throw Error('source')
  const before = await assertPhysical(p, true)
  if (
    stamp(before) !== ref.stamp ||
    !Number.isSafeInteger(before.size) ||
    (before.size > max && p.endsWith('.zstd'))
  )
    throw Error('changed')
  const handle = await open(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (stamp(await handle.stat()) !== ref.stamp || relative(p, await realpath(p)) !== '')
      throw Error('changed')
    // Large text rollouts commonly contain screenshots or intermediate tool
    // output. Never load them all. Drop a partial record at the tail boundary
    // before UTF-8 decoding and report the limited view to the person importing.
    const start = Math.max(0, before.size - max)
    const bytes = Buffer.alloc(before.size - start)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset)
      if (!bytesRead) throw Error('changed')
      offset += bytesRead
    }
    if (stamp(await handle.stat()) !== ref.stamp) throw Error('changed')
    const boundary = start ? bytes.indexOf(10) : -1
    if (start && boundary === -1) throw Error('large')
    const data = p.endsWith('.zstd')
      ? zstdDecompressSync(bytes, { maxOutputLength: max })
      : bytes.subarray(boundary + 1)
    return { ...decodeHistory(source, data.toString('utf8')), partial: start > 0 }
  } finally {
    await handle.close()
  }
}
const t3Tables = {
  v2: [
    'orchestration_v2_projection_threads',
    'orchestration_v2_projection_messages',
    'streaming',
    'payload_json'
  ],
  legacy: ['projection_threads', 'projection_thread_messages', 'is_streaming', 'text']
}
function t3(db, ref) {
  // Use only text from the actual message, never search indexes, attachments
  // or adapter metadata. Schema generations can coexist during migration.
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table'")
      .all()
      .map(r => r.name)
  )
  const found = new Set(),
    items = []
  for (const [kind, [threads, messages, streaming, body]] of Object.entries(t3Tables)) {
    if (!tables.has(threads) || !tables.has(messages)) continue
    if (!ref) {
      for (const row of db
        .prepare(
          'SELECT thread_id,substr(title,1,160) title, updated_at FROM ' +
            threads +
            ' WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1501'
        )
        .iterate()) {
        if (!row.thread_id || found.has(row.thread_id)) continue
        found.add(row.thread_id)
        items.push({
          ref: { table: kind, id: row.thread_id, last: row.updated_at },
          name: safeText(row.title) || 'T3 Code',
          at: Date.parse(row.updated_at) || Number(row.updated_at) || 0
        })
      }
    } else if (ref.table === kind) {
      const row = db
        .prepare('SELECT updated_at FROM ' + threads + ' WHERE deleted_at IS NULL AND thread_id=?')
        .get(ref.id)
      if (!row || row.updated_at !== ref.last) throw Error('changed')
      const query =
        'SELECT role, created_at, ' +
        body +
        ' AS body FROM ' +
        messages +
        " WHERE thread_id=? AND role IN ('user','assistant') AND " +
        streaming +
        '=0 AND length(' +
        body +
        ')<=1048576 ORDER BY created_at DESC, rowid DESC LIMIT 1001'
      const records = []
      let bytes = 0
      for (const item of db.prepare(query).iterate(ref.id)) {
        if ((bytes += item.body?.length ?? 0) > max) throw Error('large')
        if (kind === 'v2') {
          let payload
          try {
            payload = JSON.parse(item.body)
          } catch {
            continue
          }
          records.push({ role: item.role, created_at: item.created_at, payload })
        } else records.push({ role: item.role, created_at: item.created_at, text: item.body })
      }
      return { ...summarize('t3', records.reverse()), partial: records.length >= 1001 }
    }
  }
  if (ref) throw Error('changed')
  return { items: items.sort((a, b) => b.at - a.at).slice(0, 1500), clipped: items.length > 1500 }
}
function dshDb(db, ref) {
  if (!ref) {
    const rows = db
      .prepare(
        'SELECT session_id,last_event_time,substr(cwd,1,180) cwd FROM session_summary ORDER BY last_event_time DESC LIMIT 1501'
      )
      .all()
    return {
      items: rows.slice(0, 1500).map(r => ({
        ref: { id: r.session_id, last: r.last_event_time },
        name: [safeText(r.cwd).split(/[\\/]/).at(-1), safeText(r.session_id).slice(-12)]
          .filter(Boolean)
          .join(' / '),
        at: r.last_event_time
      })),
      clipped: rows.length > 1500
    }
  }
  const row = db.prepare('SELECT last_event_time FROM session_summary WHERE session_id=?').get(ref.id)
  if (!row || row.last_event_time !== ref.last) throw Error('changed')
  const query =
    "SELECT time,type,codec,data FROM session_events WHERE session_id=? AND type IN ('assistant/message','user/message') ORDER BY seq DESC LIMIT 1001"
  const records = []
  let total = 0
  for (const r of db.prepare(query).iterate(ref.id)) {
    const body =
      r.codec === 1
        ? zstdDecompressSync(r.data, { maxOutputLength: max }).toString('utf8')
        : Buffer.from(r.data).toString('utf8')
    if ((total += body.length) > max) throw Error('large')
    records.push({ time: r.time, type: r.type, data: JSON.parse(body) })
  }
  return { ...summarize('dsh-db', records.reverse()), partial: records.length >= 1001 }
}
async function readDb(file, source, ref) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    try {
      await assertPhysical(file + suffix, true)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  const db = new DatabaseSync(file, { readOnly: true, allowExtension: false, timeout: 450 })
  try {
    db.exec('PRAGMA query_only=ON;PRAGMA trusted_schema=OFF;PRAGMA temp_store=MEMORY;BEGIN')
    return source === 't3' ? t3(db, ref) : dshDb(db, ref)
  } finally {
    db.close()
  }
}
export async function history({ home, source, ref }) {
  const base = await realpath(home)
  const root = id => join(base, ...sources[id])
  if (source === undefined) {
    const available = []
    for (const id of Object.keys(sources)) {
      try {
        await assertPhysical(root(id), database(id))
        available.push(id)
      } catch {}
    }
    return { available }
  }
  if (!Object.hasOwn(sources, source)) throw Error('source')
  const path = root(source)
  await assertPhysical(path, database(source))
  if (database(source)) return readDb(path, source, ref)
  return ref ? fileText(path, source, ref) : list(path, source)
}
