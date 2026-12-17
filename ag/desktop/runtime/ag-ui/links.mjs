// Account-local references only. Never mirror SKILL.md, edit a source
// config, or persist a server command, environment, URL, or headers.
import { createHash } from 'node:crypto'
import { open, opendir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, normalize } from 'node:path'
import { parse as parseToml } from 'smol-toml'

export const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const object = x => x && typeof x === 'object' && !Array.isArray(x)
const text = s => typeof s === 'string' && !!s.trim() && s.length <= 8192 && !/[\0-\x1f\x7f]/.test(s)
const safeKey = k => /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,60}$/.test(k) && !Object.hasOwn(Object.prototype, k)
const mapOfStrings = o => object(o) && Object.entries(o).every(([k, v]) => safeKey(k) && text(v))
const invalid = () => {
  throw Error('unsupported')
}
const keyPath = p => (process.platform === 'win32' ? normalize(p).toLowerCase() : normalize(p))
const defaultLimit = 1024 * 1024
export function localPath(p) {
  return (
    text(p) &&
    isAbsolute(p) &&
    !/^[/\\]{2}/.test(p) &&
    (process.platform !== 'win32' || (/^[a-z]:[/\\]/i.test(p) && !p.slice(2).includes(':')))
  )
}

async function regular(p, limit = defaultLimit) {
  if (!localPath(p)) invalid()
  const resolved = await realpath(p)
  if (!localPath(resolved)) invalid()
  const info = await stat(resolved)
  if (!info.isFile() || info.size > limit) invalid()
  return resolved
}
async function config(p) {
  const target = await regular(p, 2 * defaultLimit)
  const handle = await open(target, 'r')
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > 2 * defaultLimit) invalid()
    const contents = Buffer.alloc(info.size)
    const { bytesRead } = await handle.read(contents)
    if (bytesRead !== contents.length) invalid()
    const s = contents.toString('utf8').replace(/^\uFEFF/, '')
    const ext = extname(p).toLowerCase()
    const file = ext === '.toml' ? parseToml(s) : ext === '.json' ? JSON.parse(s) : invalid()
    const servers =
      file?.mcp_servers ?? file?.mcpServers ?? file?.mcp ?? file?.servers ?? file?.['mcp-manager']?.servers
    if (!object(servers)) invalid()
    return { target, servers }
  } finally {
    await handle.close()
  }
}
const fields = new Set([
  'transport',
  'type',
  'command',
  'args',
  'cwd',
  'url',
  'env',
  'environment',
  'headers',
  'http_headers',
  'enabled',
  'disabled',
  'description',
  'toolLoading',
  'startup_timeout_sec',
  'tool_timeout_sec',
  'startupTimeoutMs',
  'toolCallTimeoutMs',
  'name',
  'required'
])
function timeout(x) {
  if (!Number.isInteger(x) || x < 1 || x > 2147483647) invalid()
  return x
}
// Do not silently remove access restrictions, interpolate secrets, or
// translate unsupported authentication into an unauthenticated client.
export function mcpEntry(raw) {
  if (
    !object(raw) ||
    Object.keys(raw).some(k => !fields.has(k)) ||
    (raw.enabled !== undefined && raw.enabled !== true) ||
    (raw.disabled !== undefined && raw.disabled !== false) ||
    /\$\{|\{(?:env|file):|%[A-Za-z_][A-Za-z0-9_]*%/.test(JSON.stringify(raw))
  )
    invalid()
  const type = raw.transport ?? raw.type
  const entry = { toolLoading: raw.toolLoading ?? 'eager' }
  if (!['eager', 'on-demand'].includes(entry.toolLoading)) invalid()
  if (raw.startup_timeout_sec !== undefined || raw.startupTimeoutMs !== undefined)
    entry.startupTimeoutMs = timeout(raw.startupTimeoutMs ?? raw.startup_timeout_sec * 1000)
  if (raw.tool_timeout_sec !== undefined || raw.toolCallTimeoutMs !== undefined)
    entry.toolCallTimeoutMs = timeout(raw.toolCallTimeoutMs ?? raw.tool_timeout_sec * 1000)
  if (raw.url !== undefined) {
    if (
      (type !== undefined && !['http', 'streamable-http', 'remote'].includes(type)) ||
      ['command', 'args', 'cwd', 'env', 'environment'].some(k => k in raw) ||
      !text(raw.url)
    )
      invalid()
    const url = new URL(raw.url)
    if (
      url.username ||
      url.password ||
      url.hash ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      )
    )
      invalid()
    const headers = raw.headers ?? raw.http_headers ?? {}
    if ((raw.headers && raw.http_headers) || !mapOfStrings(headers)) invalid()
    return {
      entry: { ...entry, transport: 'streamable-http', url: raw.url, headers },
      endpoint: url.origin,
      parameters: 0
    }
  }
  if ((type !== undefined && !['stdio', 'local'].includes(type)) || 'headers' in raw || 'http_headers' in raw)
    invalid()
  const list = Array.isArray(raw.command)
  const command = list ? raw.command[0] : raw.command
  const args = list ? raw.command.slice(1) : (raw.args ?? [])
  const env = raw.env ?? raw.environment ?? {}
  if (
    !text(command) ||
    /^[/\\]{2}/.test(command) ||
    (list && 'args' in raw) ||
    !Array.isArray(args) ||
    args.length > 128 ||
    !args.every(x => text(x) || x === '') ||
    (raw.cwd !== undefined && !localPath(raw.cwd)) ||
    (raw.env && raw.environment) ||
    !mapOfStrings(env) ||
    Object.keys(env).some(k => /^(?:DSH_|AG_|ELECTRON_|NODE_OPTIONS$)/i.test(k))
  )
    invalid()
  const program = basename(command.replaceAll('\\', '/'))
  const endpoint = /^[A-Za-z0-9@ _.+-]{1,80}$/.test(program) ? program : 'stdio'
  return {
    entry: { ...entry, transport: 'stdio', command, args, env, ...(raw.cwd ? { cwd: raw.cwd } : {}) },
    endpoint,
    parameters: args.length
  }
}

export function standardRoots(home = homedir()) {
  // User-selected files can come from other clients. Never open a project
  // config, start a server, or contact another client during discovery.
  return [
    ['skill', 'Codex', '.codex/skills'],
    ['skill', 'Agents', '.agents/skills'],
    ['skill', 'DSH', '.dsh/skills'],
    ['skill', 'CC Switch', '.cc-switch/skills'],
    ['skill', 'Cursor', '.cursor/skills'],
    ['skill', 'OpenCode', '.config/opencode/skills'],
    ['skill', 'Gemini', '.gemini/skills'],
    ['mcp', 'Codex', '.codex/config.toml'],
    ['mcp', 'Cursor', '.cursor/mcp.json'],
    ['mcp', 'MCP', '.mcp.json'],
    ['mcp', 'OpenCode', '.config/opencode/opencode.json'],
    ['mcp', 'Gemini', '.gemini/settings.json']
  ].map(([kind, label, file]) => ({ kind, label, path: join(home, file) }))
}
export function rootId({ kind, path }) {
  return hash([kind, keyPath(path)])
}
function reference(kind, name, path, source) {
  return { kind, name, path, source, id: hash([kind, keyPath(path), name]) }
}
export function approved(row) {
  const { kind, name, id, path, source, stamp } = row
  if (!stamp || row.problem) invalid()
  return { kind, name, id, path, source, stamp, active: true }
}
export async function readLinkedSkill(path, source, reader, options = {}) {
  const target = await regular(path)
  const definition = await reader.get(
    { source: 'custom', locator: { path: target, directory: dirname(target) } },
    options
  )
  if (!definition || !definition.name || definition.name.length > 100) invalid()
  const { name, description, invocation } = definition
  const ref = reference('skill', name, path, source)
  const stamp = hash([keyPath(target), name, invocation])
  return { ...ref, stamp, target, description: description.slice(0, 340), invocation, definition }
}
async function mcpRows(path, source, only) {
  const { target, servers } = await config(path)
  const rows = []
  for (const [name, raw] of Object.entries(servers)) {
    if (!safeKey(name) || (only && !only.has(name))) continue
    const ref = reference('mcp', name, path, source)
    try {
      const { entry, endpoint, parameters } = mcpEntry(raw)
      rows.push({ ...ref, target, stamp: hash([keyPath(target), name, entry]), entry, endpoint, parameters })
    } catch {
      const disabled = raw?.enabled === false || raw?.disabled === true
      rows.push({ ...ref, target, problem: disabled ? 'disabled' : 'unsupported' })
    }
    if (rows.length >= 128 && !only) break
  }
  return rows
}
async function skillFiles(root) {
  const target = await realpath(root)
  if (!localPath(target)) invalid()
  try {
    const file = join(root, 'SKILL.md')
    if ((await stat(file)).isFile()) return [file]
  } catch {}
  const files = []
  const dir = await opendir(target)
  let count = 0
  for await (const d of dir) {
    if (++count > 2048 || files.length >= 640) break
    if (d.name.startsWith('.') || (!d.isDirectory() && !d.isSymbolicLink())) continue
    files.push(join(root, d.name, 'SKILL.md'))
  }
  return files
}
async function readRows(files, source, reader) {
  const rows = []
  let i = 0
  async function work() {
    while (i < files.length) {
      const path = files[i++]
      try {
        const { definition: _, ...row } = await readLinkedSkill(path, source, reader)
        rows.push(row)
      } catch {}
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, files.length) }, work))
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}
export async function discover(prefs, reader, { full = true, home } = {}) {
  const found = new Map(),
    targets = new Set(),
    summaries = []
  const add = rows => {
    for (const row of rows) {
      const target = keyPath(row.target) + '\0' + row.name
      if (found.has(row.id) || targets.has(target)) continue
      targets.add(target)
      found.set(row.id, row)
    }
  }
  // Linked entries take precedence when several clients symlink the same file.
  const visited = new Set()
  for (const ref of prefs.links) {
    if (!localPath(ref.path) || (!full && !ref.active)) continue
    try {
      if (ref.kind === 'skill') add(await readRows([ref.path], ref.source, reader))
      else if (!visited.has(ref.path)) {
        visited.add(ref.path)
        add(
          await mcpRows(
            ref.path,
            ref.source,
            new Set(prefs.links.filter(x => x.path === ref.path).map(x => x.name))
          )
        )
      }
    } catch {}
  }
  if (full) {
    const roots = [...standardRoots(home), ...prefs.roots]
    const visited = new Set()
    for (const root of roots) {
      const { kind, label, path } = root
      if (!localPath(path) || visited.has(rootId(root))) continue
      visited.add(rootId(root))
      let rows = []
      try {
        if (kind === 'skill') rows = await readRows(await skillFiles(path), label, reader)
        else rows = await mcpRows(path, label)
        add(rows)
      } catch {}
      if (!label) summaries.push({ id: rootId(root), kind, label: basename(path), count: rows.length })
    }
  }
  return { found, summaries }
}
