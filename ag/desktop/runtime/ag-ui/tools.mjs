import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem'
import { approved, discover, localPath, readLinkedSkill, rootId } from './links.mjs'
import { guardInstructions, instructionManager, instructionOps } from './instructions.mjs'
import { workflowSkills } from './workflows.mjs'
import { basename } from 'node:path'
import { watchFile, unwatchFile } from 'node:fs'

const empty = () => ({ links: [], roots: [], muted: [] })
const invalid = () => {
  throw Error('Invalid tool selection')
}
const maxLinks = 256
const key = row => row.kind + '/' + row.name

// All entries have opaque ids. Only a path returned by the main process'
// native picker can extend the set of roots. No caller can submit a command.
export function revise(prefs, action, observed, english) {
  const next = structuredClone(prefs)
  const { op, id, kind, path } = action
  let review
  if (op === 'addRoot') {
    if (!['skill', 'mcp'].includes(kind) || !localPath(path) || next.roots.length >= 32) invalid()
    if (!next.roots.some(r => rootId(r) === rootId({ kind, path }))) next.roots.push({ kind, path })
  } else if (op === 'removeRoot') {
    const root = next.roots.find(r => rootId(r) === id)
    if (!root) invalid()
    next.roots = next.roots.filter(r => rootId(r) !== id)
  } else if (op === 'mute' || op === 'unmute') {
    if (!workflowSkills(english).some(row => row.name === id)) invalid()
    next.muted = next.muted.filter(name => name !== id)
    if (op === 'mute') next.muted.push(id)
  } else if (op === 'enable') {
    const ids = action.ids ?? [id]
    if (!Array.isArray(ids) || !ids.length || ids.length > maxLinks || new Set(ids).size !== ids.length)
      invalid()
    review = []
    for (const ref of ids) {
      const row = observed.get(ref)
      if (!row || row.problem || (ids.length > 1 && row.kind !== 'skill')) invalid()
      const link = approved(row)
      if (next.links.some(x => x.id !== ref && key(x) === key(link) && x.active)) invalid()
      next.links = next.links.filter(x => x.id !== ref)
      next.links.push(link)
      if (next.links.length > maxLinks) invalid()
      review.push({
        kind: row.kind,
        name: row.name,
        target: row.target,
        endpoint: row.endpoint,
        parameters: row.parameters,
        model: row.invocation?.modelInvocable
      })
    }
  } else if (op === 'disable' || op === 'unlink') {
    const row = next.links.find(x => x.id === id)
    if (!row) invalid()
    if (op === 'unlink') next.links = next.links.filter(x => x.id !== id)
    else row.active = false
  } else invalid()
  return { next, review }
}

// Global AGENTS.md links share the saved preferences and consent path, but
// never the skill or MCP catalog. See instructions.mjs.
// `paused`: a launch with plugins paused (startup-recovery.mjs) holds every
// linked skill and MCP server too. They are third-party like plugins, and that
// launch also pauses the Settings-saved servers whose name otherwise blocks a
// link, so registering would start what a normal launch refuses. Discovery,
// links, reviews and switches stay as they are for the next normal start.
// `notes` is not a tool: AGENTS.md copies are checked as in any launch.
export function toolManager(
  ctx,
  initial,
  english,
  notes = instructionManager({ initial: initial?.instructions }),
  paused = false
) {
  let prefs = initial ?? empty()
  const observers = new Map()
  let timer
  const mounted = new Map(),
    shortcuts = new Map()
  let available = new Map(),
    catalog = new Map(),
    summaries = []
  let reader,
    control,
    closed = false,
    queue = Promise.resolve()
  // DSH's loader reads this account's AGENTS.md copies after the rest of the
  // pre-step chain has run. Hold each step, in every agent scope, until AG
  // has checked them, and refuse it while an old copy cannot be removed.
  const settled = guardInstructions(ctx, notes, english)
  const off = ctx.skills.registerProvider(handle => {
    control = handle
    reader = new FileSystemSkillProvider(ctx, handle, {
      providerName: 'ag-linked',
      includeDefaultRoots: false,
      watch: false
    })
    return {
      name: 'ag-linked',
      async list() {
        return [...available.values()].map(({ id, name, invocation, description }) => ({
          name,
          invocation,
          description,
          provider: 'ag-linked',
          source: 'custom',
          locator: id,
          rank: 300
        }))
      },
      async get(candidate, options) {
        const row = available.get(candidate.locator)
        if (!row) return
        try {
          const fresh = await readLinkedSkill(row.path, row.source, reader, options)
          if (
            fresh.stamp === row.stamp &&
            fresh.name === row.name &&
            available.get(row.id)?.stamp === row.stamp
          )
            return fresh.definition
          control.invalidate()
        } catch {
          options.signal?.throwIfAborted()
        }
      }
    }
  })
  function workflows() {
    for (const remove of shortcuts.values()) remove()
    shortcuts.clear()
    if (!closed)
      for (const skill of workflowSkills(english())) {
        if (!prefs.muted.includes(skill.name)) shortcuts.set(skill.name, ctx.skills.register(skill))
      }
  }

  function state() {
    const servers = ctx.mcpManager.list()
    const links = new Map(prefs.links.map(x => [x.id, x]))
    const all = new Map([...links, ...catalog])
    const inUse = new Set(prefs.links.filter(x => x.active).map(key))
    const status = row => {
      const { id, name, kind, description, source, invocation, endpoint, parameters } = row
      const link = links.get(id)
      const mount = mounted.get(id)
      const server = kind === 'mcp' ? servers.find(s => s.name === name) : undefined
      const conflict =
        (!link?.active && inUse.has(key(row))) ||
        (!mount && server?.configured) ||
        (kind === 'skill' && shortcuts.has(name))
      const problem = !catalog.has(id)
        ? 'missing'
        : (row.problem ?? (link && row.stamp !== link.stamp ? 'changed' : conflict ? 'conflict' : undefined))
      const running = (link?.active && !problem && (kind === 'skill' ? available.has(id) : !!mount)) || false
      const held = paused && link?.active && !problem
      return {
        id,
        name,
        kind,
        description,
        source: source || basename(row.path),
        invocation,
        endpoint,
        parameters,
        linked: !!link,
        active: !!link?.active,
        running,
        problem,
        status: running
          ? kind === 'skill'
            ? 'ready'
            : (server?.status?.state ?? 'connecting')
          : held
            ? 'held'
            : link?.active && !problem
              ? 'failed'
              : link
                ? 'paused'
                : 'available'
      }
    }
    return {
      ...(paused ? { paused } : {}),
      roots: summaries,
      rows: [...all.values()].map(status),
      workflows: workflowSkills(english()).map(({ name, description }) => ({
        name,
        description,
        active: shortcuts.has(name)
      })),
      managed: servers
        .filter(s => s.configured && ![...mounted.values()].some(m => m.name === s.name))
        .map(s => ({ name: s.name, status: s.status.state }))
    }
  }
  function unmountInactive(next) {
    for (const [id, m] of mounted)
      if (!next.has(id) || next.get(id).stamp !== m.stamp) {
        mounted.delete(id)
        m.off()
      }
  }
  // Track only approved files. An external edit never changes a running
  // server's command in place. Drop it until the new definition is reviewed.
  function observe() {
    clearTimeout(timer)
    const paths = new Set(prefs.links.filter(x => x.active).map(x => x.path))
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
          timer = setTimeout(() => {
            void schedule(() => reconcile(false)).catch(() => {})
          }, 90)
          timer.unref()
        }
        watchFile(path, { interval: 1250, persistent: false }, changed)
        observers.set(path, changed)
      }
  }
  async function reconcile(full) {
    const { found, summaries: roots } = await discover(prefs, reader, { full })
    if (closed) return
    if (full) {
      catalog = found
      summaries = roots
    } else {
      for (const ref of prefs.links) if (ref.active) catalog.delete(ref.id)
      for (const [id, row] of found) catalog.set(id, row)
    }
    const skills = new Map(),
      desired = new Map()
    // The only place a link is offered or started; every reload passes here.
    for (const ref of prefs.links) {
      const row = catalog.get(ref.id)
      if (
        paused ||
        !ref.active ||
        !row ||
        row.problem ||
        row.stamp !== ref.stamp ||
        (row.kind === 'skill' && shortcuts.has(row.name))
      )
        continue
      if (row.kind === 'skill') skills.set(ref.id, row)
      else desired.set(ref.id, row)
    }
    available = skills
    control.invalidate()
    unmountInactive(desired)
    for (const [id, row] of desired) {
      if (mounted.has(id)) continue
      try {
        mounted.set(id, {
          name: row.name,
          stamp: row.stamp,
          off: ctx.mcpManager.register(row.name, row.entry)
        })
      } catch {}
    }
    // Drop all resolved commands, env and headers after registration. The
    // main process only receives fingerprints, never the MCP payload.
    for (const row of catalog.values()) delete row.entry
    observe()
  }
  function schedule(fn) {
    const next = queue.then(() => {
      if (closed) invalid()
      return fn()
    })
    queue = next.catch(() => {})
    return next
  }
  workflows()
  // Resuming an account never probes any other unlinked skill or config.
  if (prefs.links.some(x => x.active)) void schedule(() => reconcile(false)).catch(() => {})
  return {
    workflows,
    request(action) {
      return schedule(async () => {
        const { op } = action
        if (op === 'instructions') return { instructions: await notes.list(action.known) }
        if (op === 'plan' && instructionOps.has(action.change?.op))
          return notes.plan(prefs, action.change, action.known).catch(() => ({ error: 'invalid' }))
        if (op === 'commit') {
          prefs = action.prefs
          await notes.commit(prefs.instructions).catch(() => {})
          if (action.scope === 'instructions') return { instructions: await notes.list(action.known) }
          const active = prefs.links.filter(x => x.active)
          available = new Map([...available].filter(([id]) => active.some(x => x.id === id)))
          unmountInactive(new Map(active.map(x => [x.id, x])))
          control.invalidate()
          workflows()
        } else if (op === 'plan') {
          const update = revise(prefs, action.change, catalog, english())
          if (
            update.review?.some(row =>
              row.kind === 'skill'
                ? shortcuts.has(row.name)
                : ctx.mcpManager.list().some(server => server.configured && server.name === row.name)
            )
          )
            invalid()
          if (
            action.change.op === 'unmute' &&
            prefs.links.some(x => x.kind === 'skill' && x.active && x.name === action.change.id)
          )
            invalid()
          return update
        } else if (!['list', 'poll', 'restart'].includes(op)) invalid()
        if (op !== 'poll') await reconcile(true)
        if (op === 'restart') {
          const row = mounted.get(action.id)
          if (!row || paused) invalid()
          await ctx.mcpManager.restart(row.name)
        }
        return { tools: state() }
      })
    },
    dispose() {
      closed = true
      settled()
      notes.dispose()
      clearTimeout(timer)
      for (const [path, fn] of observers) unwatchFile(path, fn)
      observers.clear()
      available.clear()
      unmountInactive(new Map())
      workflows()
      off()
    }
  }
}
