import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, parse, relative, resolve, sep } from 'node:path'

const refuse = () => { throw Object.assign(new Error('AG workspace access held'), { code: 'AG_WORKSPACE_HELD' }) }
const key = path => process.platform === 'win32' ? path.toLowerCase() : path
function local(path) {
  if (typeof path !== 'string' || !path || /[\x00-\x1f\x7f]/.test(path) || !isAbsolute(path)) refuse()
  if (/^[/\\]{2}/.test(path)) refuse()
  if (path.split(/[\\/]/).some(part => part === '.' || part === '..')) refuse()
  if (process.platform === 'win32') {
    if (!/^[a-z]:[\\/]/i.test(path) || path.slice(2).includes(':')) refuse()
    if (path.slice(3).split(/[\\/]/).some(part => /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) refuse()
  }
  return resolve(path)
}
function contains(root, path) {
  const part = relative(key(root), key(path))
  return part === '' || (part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part))
}
async function physical(path, signal) {
  signal.throwIfAborted()
  const full = local(path)
  // Inspect every component, including drive/root; no link/junction traversal.
  const volume = parse(full).root
  let cursor = volume
  for (const part of ['', ...full.slice(volume.length).split(sep).filter(Boolean)]) {
    if (part) cursor = resolve(cursor, part)
    const info = await lstat(cursor)
    signal.throwIfAborted()
    if (!info.isDirectory() || info.isSymbolicLink()) refuse()
  }
  const canonical = local(await realpath(full))
  signal.throwIfAborted()
  if (key(canonical) !== key(full)) refuse()
  return canonical
}
// Roots come from the owning Host, never from a tool, renderer or stored log.
// All roots must already exist. Missing/unreadable/aliased roots fail closed.
// This read-only check does not supply OS containment or a race-free lease.
export function workspaceAccessGuard(protectedRoots) {
  if (!Array.isArray(protectedRoots) || !protectedRoots.length) refuse()
  const roots = Object.freeze(protectedRoots.map(local))
  return async (path, signal) => {
    const target = await physical(path, signal)
    if (target === parse(target).root) refuse()
    for (const root of roots) {
      const protectedRoot = await physical(root, signal)
      // An ancestor workspace could expose the protected store too.
      if (contains(protectedRoot, target) || contains(target, protectedRoot)) refuse()
    }
    signal.throwIfAborted()
    return target
  }
}
