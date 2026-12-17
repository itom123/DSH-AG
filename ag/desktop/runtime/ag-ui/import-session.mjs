// Native DSH import boundary, mirroring the text-only event contract of
// @deepseek-ai/dsh-deepseek-chat-import. The source is decoded in another
// process. No source events, tools, paths, settings or identities are replayed.
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { checkSessionLog, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { ArraySessionData } from '@deepseek-ai/dsh-session-data'
import { Session, validateSessionLog } from '@deepseek-ai/dsh-session-store'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { safeText } from './history-text.mjs'
import { admitWorkspace } from '../native-safeguards/ingress.mjs'
const providers = {
  dsh: 'DeepSeek Harness',
  'dsh-db': 'DeepSeek Harness',
  codex: 'Codex',
  'codex-old': 'Codex',
  claude: 'Claude Code',
  t3: 'T3 Code'
}

export function prepared(source, items, cwd) {
  if (!Object.hasOwn(providers, source) || !Array.isArray(items) || !items.length || items.length > 1000)
    throw Error('history')
  const pairs = []
  let count = 0
  for (const item of items) {
    const content = safeText(item.text)
    if (!content || !['user', 'assistant'].includes(item.role) || (count += content.length) > 240000)
      throw Error('history')
    if (item.role === 'user') pairs.push({ question: content, answer: [], time: item.time })
    else if (pairs.length) pairs.at(-1).answer.push(content)
  }
  if (!pairs.length) throw Error('empty')
  const id =
    'session-' +
    createHash('sha256')
      .update(JSON.stringify([cwd, source, pairs]))
      .digest('hex')
      .slice(0, 32)
  const title =
    providers[source] + ' · ' + Array.from(pairs[0].question.replace(/\s+/gu, ' ')).slice(0, 52).join('')
  const events = []
  let time = 0,
    turn = 0
  const add = (type, data, surface = false) =>
    events.push({ seq: events.length, time, type, data, ...(surface && { surfaceOp: 'append' }) })
  for (const pair of pairs) {
    turn++
    time = Math.max(
      time,
      Number.isSafeInteger(pair.time) && pair.time > 0 && pair.time <= Date.now() ? pair.time : Date.now()
    )
    const unit = { turn, step: 1 }
    add('turn/start', { turn })
    add('step/start', unit)
    if (turn === 1)
      add(
        'system/message',
        {
          ...unit,
          message: { id: randomUUID(), role: 'system', content: [], source: { kind: 'system-prompt' } }
        },
        true
      )
    add(
      'user/message',
      createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: pair.question }] }),
      true
    )
    if (pair.answer.length) {
      const message = {
        id: randomUUID(),
        role: 'assistant',
        content: [{ type: 'text', text: pair.answer.join('\n\n') }],
        source: { kind: 'model', provider: 'local-history', model: providers[source] }
      }
      add('assistant/message', { ...unit, message, stream: [] }, true)
    }
    add('step/end', unit)
    add('turn/end', {
      turn,
      reason: pair.answer.length
        ? { kind: 'completed' }
        : {
            kind: 'error',
            error: { code: 'LOCAL_NO_REPLY', message: 'No response was recorded in this source.' }
          }
    })
    if (turn === 1) add('session/title', { title, messageSeqs: [], source: { kind: 'user' } })
  }
  const header = { version: SESSION_FORMAT_VERSION, id, createdAt: events[0].time, cwd, isSeeded: false }
  validateSessionLog(header, events)
  return { header, events }
}

// Re-preparing undated rows generates new times, and message IDs are always
// fresh. Everything else in the immutable text seed must still match.
function seedEvent({ type, time, data, ...rest }) {
  if (type === 'user/message') {
    if (typeof data?.id !== 'string' || !data.id) return
    data = { ...data, id: null }
  }
  if (type === 'system/message' || type === 'assistant/message') {
    if (typeof data?.message?.id !== 'string' || !data.message.id) return
    data = { ...data, message: { ...data.message, id: null } }
  }
  return { type, data, ...rest }
}

function sameHeader(actual, expected) {
  // Both DSH stores materialize the omitted root delegation depth as 0.
  return (
    Number.isSafeInteger(actual?.createdAt) &&
    actual.createdAt > 0 &&
    isDeepStrictEqual({ delegationDepth: 0, ...actual }, { delegationDepth: 0, ...expected })
  )
}

const ask = 'always-ask'
const full = 'danger-full-access'

// DSH 0.3.0-rc.1 pins the initial knobs after the seed boundary. setPreset
// then appends only changes. Stop at the first completed bundle. Later
// events (including user changes to the preset) belong to the conversation.
function setup(events, start) {
  let i = start
  function take(type, data) {
    const row = events[i]
    if (!Number.isSafeInteger(row?.time) || !isDeepStrictEqual(row, { type, data, time: row.time, seq: i }))
      return false
    i++
    return true
  }
  if (!take('session/end-seed', {})) return
  const initial = events[i]?.data?.preset
  if (initial && !take('permission/preset', { preset: initial })) return
  const mode = events[i]?.data?.mode
  const policy = events[i + 1]?.data?.policy
  if (!['read-only', 'workspace-write', full].includes(mode) || !['ask', 'never'].includes(policy)) return
  if (!take('sandbox/mode', { mode }) || !take('approval/policy', { policy })) return
  const inferred = mode === full ? (policy === 'ask' ? ask : full) : policy === 'ask' ? mode : undefined
  if (initial !== inferred) return
  if (initial !== ask) {
    // Only an intact native default with no extra events is repairable.
    if (i === events.length) return initial ? 'unconfigured' : undefined
    take('session/end-seed', {}) // Detached repair uses a native restore boundary.
    if (!take('permission/preset', { preset: ask })) return
    if (mode !== full && !take('sandbox/mode', { mode: full })) return
    if (policy !== 'ask' && !take('approval/policy', { policy: 'ask' })) return
  }
  return i === events.length ? 'ready' : 'continued'
}

// Write-opening SessionData can itself append interrupted-turn closers.
// Recheck under the exclusive persistence handle instead. Let DSH generate
// only the missing setup on detached data, without starting a second Agent.
async function repair(ctx, persistence, header, before, start, available, signal) {
  await admitWorkspace(ctx, header.cwd, signal)
  if (!available()) return false
  const handle = await persistence.open(header.id, 'write', { signal })
  try {
    if (!sameHeader(handle.header, header) || handle.inheritedEventCount !== 0) return false
    const { events } = await handle.read(0, before.length + 1, { signal })
    signal.throwIfAborted()
    if (!available() || !isDeepStrictEqual(events, before)) return false
    const log = checkSessionLog(header.id, header, events, 0, 'snapshot')
    const data = new ArraySessionData(log, ctx.sessionData)
    const detached = Session.fromData(data, { mode: 'restore' })
    try {
      ctx.permissionPresets.set(detached, ask)
      if (ctx.permissionPresets.current(detached) !== ask) return false
    } catch {
      return false
    }
    const next = await data.readEvents()
    if (setup(next, start) !== 'ready') return false
    signal.throwIfAborted()
    if (!available()) return false
    await admitWorkspace(ctx, header.cwd, signal)
    if (!available()) return false
    await handle.append(next.slice(before.length), { signal })
    await handle.flush({ signal })
    return true
  } finally {
    await handle.close()
  }
}

// The boundary, three initial permission facts, another possible boundary,
// three changed facts, and one extra event to detect a continuation.
const setupWindow = 9

// A read may migrate legacy JSONL to SQLite. Compare logical identity,
// not backend revision strings. Limit the read to setup and one later event.
async function readImport(persistence, header, seed, times, signal) {
  const handle = await persistence.open(header.id, 'read', { signal })
  try {
    if (!sameHeader(handle.header, header) || handle.inheritedEventCount !== 0) return
    const { events } = await handle.read(0, seed.length + setupWindow, { signal })
    if (events[0]?.time !== header.createdAt || events.length < seed.length) return
    let time = 0
    for (const event of seed) {
      const row = events[event.seq]
      if (!row || !isDeepStrictEqual(seedEvent(event), seedEvent(row))) return
      if (event.type === 'turn/start') {
        const at = times[event.data.turn - 1]
        const dated = Number.isSafeInteger(at) && at > 0 && at <= Date.now()
        if (!Number.isSafeInteger(row.time) || row.time < time) return
        time = dated ? Math.max(time, at) : row.time
      }
      if (row.time !== time) return
    }
    return events
  } finally {
    await handle.close()
  }
}

const importing = new WeakMap()

export async function importSession(ctx, path, source, items, signal) {
  signal.throwIfAborted()
  await admitWorkspace(ctx, path, signal)
  const persistence = ctx.get('sessionPersistence')
  if (!persistence?.identity || !persistence.open || !persistence.stat) return { error: 'storage' }
  const { identity } = persistence
  const workspace = await ctx.workspaceRegistry.resolveByPath(path)
  if (!workspace) return { error: 'workspace' }
  await admitWorkspace(ctx, workspace.path, signal)
  if (workspace.path !== path) return { error: 'workspace' }
  if (ctx.get('sessionPersistence')?.identity !== identity) return { error: 'historyChanged' }
  const { header, events } = prepared(source, items, workspace.path)
  const session = header.id
  const times = items.filter(item => item.role === 'user').map(item => item.time)
  // Native service identity survives Cordis proxies. Never share receipts
  // across requests or accounts. DSH owns cross-process write exclusion.
  const active = importing.get(identity) ?? new Set()
  if (active.has(session)) return { error: 'busy' }
  importing.set(identity, active)
  active.add(session)
  try {
    const present = () =>
      ctx.get('sessionPersistence')?.identity === identity &&
      ctx.workspaceRegistry.get(workspace.id) === workspace &&
      workspace.path === header.cwd &&
      Array.isArray(workspace.sessionIds)
    const attached = () => workspace.sessionIds.includes(session)
    const available = () => present() && !attached() && !ctx.sessions.get(session)
    signal.throwIfAborted()
    const prior = await persistence.stat(session, { signal })
    signal.throwIfAborted()
    if (!present()) return { error: 'workspace' }
    if (prior === undefined) {
      if (!available()) return { error: 'historyChanged' }
      await admitWorkspace(ctx, workspace.path, signal)
      if (!available()) return { error: 'historyChanged' }
      const data = await ctx.sessionData.create(header, { seed: events, signal })
      if (!present()) {
        await data.close()
        return { error: 'historyChanged' }
      }
      try {
        await admitWorkspace(ctx, workspace.path, signal)
        if (!present()) throw Error('AG import workspace changed')
      } catch (error) {
        await data.close()
        throw error
      }
      const owner = await ctx.agents.createFromData(data, { mode: 'create', signal })
      try {
        signal.throwIfAborted()
        const live = ctx.sessions.get(session)
        if (!present() || live !== owner.agent.session || !sameHeader(live?.header, header))
          return { error: 'historyChanged' }
        // An imported conversation has no transferable trust grant.
        const result = await ctx.permissionPresets.setPreset({ sessionId: session, preset: ask })
        if (result?.currentValue !== ask) return { error: 'access' }
      } catch {
        signal.throwIfAborted()
        return { error: 'access' }
      } finally {
        await owner.dispose()
      }
    }
    const dated = Number.isSafeInteger(times[0]) && times[0] > 0 && times[0] <= Date.now()
    const expected = prior && !dated ? { ...header, createdAt: prior.header?.createdAt } : header
    if (prior !== undefined && !sameHeader(prior?.header, expected)) return { error: 'historyChanged' }
    const inspect = async () => {
      const stored = await readImport(persistence, expected, events, times, signal)
      signal.throwIfAborted()
      if (!stored || !present()) return
      // SQLite can report a longer log than a stale or truncated read.
      if (stored.length < Math.min(prior?.eventCount ?? 0, events.length + setupWindow)) return
      return { stored, state: setup(stored, events.length) }
    }
    let evidence = await inspect()
    if (prior && evidence?.state === 'unconfigured' && available()) {
      const { stored } = evidence
      await admitWorkspace(ctx, workspace.path, signal)
      if (!available()) return { error: 'historyChanged' }
      const saved = await repair(ctx, persistence, expected, stored, events.length, available, signal)
      if (!saved) return { error: 'access' }
      evidence = await inspect()
    }
    if (!evidence || !present()) return { error: 'historyChanged' }
    if (!attached()) {
      if (evidence.state === 'continued') return { error: 'workspace' }
      if (evidence.state !== 'ready') return { error: 'access' }
      if (!available()) return { error: 'busy' }
      try {
        await admitWorkspace(ctx, workspace.path, signal)
        if (!available()) return { error: 'historyChanged' }
        await workspace.attachSession(session)
      } catch {
        signal.throwIfAborted()
        return { error: 'workspace' }
      }
      signal.throwIfAborted()
      if (!present() || !attached()) return { error: 'workspace' }
      evidence = await inspect()
    }
    signal.throwIfAborted()
    const live = ctx.sessions.get(session)
    if (!evidence || (live && !sameHeader(live.header, expected))) return { error: 'historyChanged' }
    if (evidence.state !== 'ready' && evidence.state !== 'continued') return { error: 'access' }
    if (!present() || !attached()) return { error: 'workspace' }
    return { session, prior: prior !== undefined }
  } catch (error) {
    signal.throwIfAborted()
    if (error?.name === 'SessionAlreadyOwnedError' || error?.name === 'SessionAlreadyExistsError')
      return { error: 'busy' }
    throw error
  } finally {
    active.delete(session)
  }
}
