// The entire peer is local. Instrument the point of invocation, including
// requests that the fixture subsequently rejects. No pass-through transport.
import assert from 'node:assert/strict'
import { zero } from './composer-dsh.mjs'
import { freeze } from './composer-matrix.mjs'
import { offlineOnly, store } from './composer-clients.mjs'
import { permissionPeer } from './composer-permissions.mjs'

const ok = value => ({ ok: true, value })
const denied = { ok: false, error: { code: 'fixture/refused', message: 'Fixture refused' } }
const copy = value => structuredClone(value)
const noop = () => {}
// The native permission picker accepts only DSH's built-in descriptor.
export const permissionBuiltin = '@deepseek-ai/dsh-permission-presets'
export const goalBuiltin = '@deepseek-ai/dsh-command-goal'
const skillNotice = ['The skill list changed.', '技能列表已更改。']
const admissionNotice = [
  'Select the skill again and check the spacing around it before sending.',
  '请重新选择技能，确保技能前后有空格，核对草稿后再发送。'
]
const commandNotice = ['The session or command changed.', '会话或命令已更改。']

function bus() {
  const listeners = new Map()
  function on(key, fn) {
    if (!listeners.has(key)) listeners.set(key, new Set())
    const group = listeners.get(key)
    group.add(fn)
    return () => group.delete(fn)
  }
  const get = key => [...(listeners.get(key) ?? [])]
  return {
    on,
    get,
    emit(key, ...args) {
      for (const fn of get(key)) fn(...args)
    }
  }
}

export function memoryPorts(catalog, setup, locale) {
  offlineOnly()
  const { account, workspace, session: sessionId, connection, binding: epoch } = setup
  let scope = freeze({ account, workspace, session: sessionId, connection, binding: epoch })
  const local = bus(),
    wire = bus(),
    edits = bus()
  const totals = zero(),
    events = [],
    attempts = [],
    operations = [],
    listeners = [],
    slots = new Map(),
    dictionaries = new Map()
  const pending = new Set()
  let fatal = false,
    closed = false,
    hold,
    version = 1,
    rejectNext = false
  let commands = ['compact', 'ag', 'ag-auto', 'permission', 'goal']
  const definitions = new Map([
    ['permission', permissionBuiltin],
    ['compact', 'fixture/compact']
  ])
  let skills = [...catalog.A.skills]
  if (setup.collision && !skills.includes(setup.collision)) skills.push(setup.collision)
  const cwd = store(catalog.path.slice(0, -1))
  const generation = store({ id: connection })
  const permissions = store(undefined)
  let peer, permissionFault
  const presets = () => (peer ??= permissionPeer(locale, sessionId, permissions))
  const projections = new Map([
    ['workingDirectory', cwd],
    ['permissions', permissions]
  ])
  const block = store(undefined)
  const state = store({
    openState: 'open',
    sessionId,
    running: false,
    removed: false,
    subagent: null,
    blank: false,
    pendingSubmissions: []
  })
  const event = (key, payload) => {
    if (closed || !Object.hasOwn(totals, key)) throw Error('Invalid fixture event')
    totals[key]++
    events.push([key, payload, scope])
  }
  function unsupported() {
    fatal = true
    throw Error('Unsupported fixture operation')
  }
  const check = id => {
    if (id !== sessionId) unsupported()
  }
  // Independent method journal. Keep the scope at invocation even if a
  // pending read completes after invalidation. Never decrement an attempt.
  async function request(method, key, payload, id, respond, signal, line) {
    const attempt = { method, key, payload, scope, ordinal: attempts.length + 1, status: 'pending' }
    if (line !== undefined) attempt.line = line
    attempts.push(attempt)
    event(key, payload)
    pending.add(attempt)
    try {
      check(id)
      const reply = respond(attempt)
      if (hold?.key === key) await hold.gate
      const value = reply instanceof Promise ? await reply : reply
      attempt.status =
        value.ok === false || value.kind === 'error' || value.value?.result?.kind === 'error'
          ? 'refused'
          : 'returned'
      return value
    } catch (error) {
      attempt.status = 'error'
      fatal = true
      throw error
    } finally {
      attempt.aborted = signal?.aborted === true
      pending.delete(attempt)
    }
  }
  const rows = query => {
    const base = scope.workspace === 'A' ? catalog.A : catalog.B
    const slash = query.lastIndexOf('/') + 1
    const found = new Map()
    for (const path of base.files) {
      if (!path.startsWith(query)) continue
      const next = path.indexOf('/', slash)
      const name = next < 0 ? path : path.slice(0, next)
      found.set(name, { kind: next < 0 ? 'file' : 'directory', path: name })
    }
    return [...found.values()]
  }
  // A picker choice and a submitted command share an RPC. Meter the
  // observed gesture once and preserve the actual method and line as well.
  function permission(id, line, attachments) {
    const popup = ctx.commandUi.popupFor(actx).state.getSnapshot()
    const choice = popup.open && popup.command === 'permission' && popup.submitting
    const payload = choice ? line.slice('/permission '.length) : line
    return request(
      'commands.execute',
      choice ? 'choices' : 'commands',
      payload,
      id,
      async attempt => {
        const fault = permissionFault
        permissionFault = undefined
        if (fault === 'refuse-permission') return denied
        if (!commands.includes('permission') || definitions.get('permission') !== permissionBuiltin)
          unsupported()
        const value = await (await presets()).execute(line, attachments)
        if (fault === 'omit-permission-id') delete value.commandId
        attempt.commandId = value.commandId
        attempt.result = value.result.kind
        attempt.projected = permissions.getSnapshot().currentValue
        if (fault === 'drop-permission-before-reply') permissions.set(undefined)
        return ok(value)
      },
      undefined,
      line
    )
  }
  // The peer has no privileged, Host, file system, billing or model API.
  // Omitted surfaces are unavailable. The blocked channels have no observed
  // traffic here and their zeroes carry no information about an actual Host.
  const remote = {
    $host: { home: '/fixture' },
    $on: wire.on,
    commands: {
      list: id =>
        request('commands.list', 'commandsList', 'list', id, async () => {
          const { descriptor } = await presets()
          assert.equal(descriptor.definitionId, permissionBuiltin)
          return ok(
            commands.map(name => {
              if (name === 'permission' && definitions.get(name) === permissionBuiltin)
                return copy(descriptor)
              return {
                name,
                description: name,
                definitionId: definitions.get(name) ?? 'fixture/' + name,
                ...(name === 'compact' ? {} : { input: { hint: name } })
              }
            })
          )
        }),
      execute: (id, line, attachments) => {
        if (/^\/permission(?:\s|$)/u.test(line)) return permission(id, line, attachments)
        return request('commands.execute', 'commands', line, id, () => {
          const goal = ['/goal', '/goal review'].includes(line) && definitions.get('goal') === goalBuiltin
          if (attachments.length || (!goal && !/^\/(?:compact|ag|ag-auto)(?: |$)/u.test(line))) return denied
          return ok({ result: { kind: 'success' } })
        })
      }
    },
    skills: {
      list: ({ sessionId: id }, signal) =>
        request(
          'skills.list',
          'skills',
          'list',
          id,
          () =>
            ok({
              skills: skills.map(name => ({
                name,
                description: 'provider ' + version,
                path: 'fixture/' + version + '/' + name,
                modelInvocable: true
              }))
            }),
          signal
        )
    },
    fileReferences: {
      list: (id, q, signal) => request('fileReferences.list', 'files', 'list', id, () => ok(rows(q)), signal)
    },
    sessionReferenceResolver: {
      candidates: (id, q, signal) =>
        request(
          'sessionReferenceResolver.candidates',
          'sessions',
          'list',
          id,
          () => {
            const { title } = catalog[scope.workspace]
            return ok(
              title.includes(q)
                ? [
                    {
                      sessionId: 'peer',
                      label: title,
                      createdAt: 1,
                      sameWorkspace: true,
                      mention: '@session:peer'
                    }
                  ]
                : []
            )
          },
          signal
        )
    },
    permissionPresets: {
      catalog: () =>
        request('permissionPresets.catalog', 'permissions', 'list', sessionId, async () =>
          ok((await presets()).catalog())
        )
    }
  }
  const session = {
    sessionId,
    ...state,
    projections: {
      faceOf(key) {
        if (!projections.has(key)) projections.set(key, store(undefined))
        return projections.get(key)
      }
    },
    // A match-only Session.command would bypass the full execution result.
    command: line =>
      request(
        'session.command',
        'choices',
        line.replace(/^\/permission /u, ''),
        sessionId,
        unsupported,
        undefined,
        line
      ),
    prompt: () => request('session.prompt', 'prompts', '', sessionId, () => denied)
  }
  const effect = fn => {
    const off = fn()
    if (typeof off === 'function') listeners.push(off)
    return off ?? noop
  }
  const actx = {
    session,
    effect,
    on: edits.on,
    get: key => ctx[key],
    inject: (needs, fn) => {
      if (needs.every(k => ctx[k])) fn(actx)
    },
    bail(subject, event, req) {
      const handlers = edits.get(event)
      if (subject !== actx || handlers.length !== 1) unsupported()
      const op = { event, accepted: false, revision: req.span?.draftRev }
      if (event === 'slash/input-consume-token' && req.guard.kind === 'span') {
        const { start, end, draftRev } = req.guard.span
        Object.assign(op, { start, end, revision: draftRev })
      }
      if (req.reference) op.reference = copy(req.reference)
      if (req.claim) op.claim = req.claim.name
      if (req.text !== undefined) op.text = req.text
      operations.push(op)
      const result = handlers[0](req)
      op.accepted = result === true
      return result
    }
  }
  const binding = { ctx: actx, session, sessionId, eventSource: store({ sessionId, entries: [] }) }
  const ctx = {
    remote,
    connection: { generation },
    configForms: { describe: () => ({}) },
    sessions: {
      sessionOf: scope => (scope === actx ? session : undefined),
      binding: id => (id === sessionId ? binding : undefined),
      scope: id => (id === sessionId ? actx : undefined),
      subagentAddress: () => undefined,
      using: async (id, _opts, fn) => {
        check(id)
        return fn({ binding })
      },
      list: store({ byId: { [sessionId]: { cwd: cwd.getSnapshot() } } })
    },
    slots: {
      inject: (name, fn) => {
        if (name === 'conversation.input.overlay') fn()
      },
      register: (config, component) => {
        slots.set(config.id, { ...config, component })
        return () => slots.delete(config.id)
      }
    },
    uiConversation: { userText: { register: () => noop } },
    locale: {
      register: (key, dict) => {
        dictionaries.set(key, dict[locale])
        return () => dictionaries.delete(key)
      },
      bind: key => name => dictionaries.get(key)?.[name] ?? name
    },
    on: local.on,
    events: { dispatch: (_op, [key]) => local.get(key) },
    plugin: Service => new Service(ctx),
    get: key => ctx[key],
    effect,
    inject: (needs, fn) => {
      if (needs.every(k => ctx[k])) fn(ctx)
    },
    conversation: {
      blocks: { storeFor: () => block },
      sendSession: (target, text, ids, mode, signal) =>
        request(
          'conversation.sendSession',
          'prompts',
          text,
          target.sessionId,
          () => {
            if (target !== session || ids.length || mode !== 'queue') unsupported()
            const refuse = rejectNext
            rejectNext = false
            return refuse ? { kind: 'error', text: 'Fixture refused' } : { kind: 'success' }
          },
          signal
        ),
      serializeDraftAttachments: unsupported,
      releaseDraftAttachment: unsupported
    }
  }
  function change(name) {
    switch (name) {
      case 'remove':
      case 'restore-skill':
      case 'plugin':
        if (name === 'remove') skills = skills.filter(k => k !== 'reframe')
        if (name === 'restore-skill' && !skills.includes('reframe')) skills.push('reframe')
        version++
        wire.emit('plugin-manager/changed')
        break
      case 'reconnect':
        scope = freeze({ ...scope, connection: scope.connection + 1 })
        generation.set({ id: scope.connection })
        local.emit('connection/reset')
        break
      case 'workspace':
        if (scope.workspace !== 'A') unsupported()
        scope = freeze({ ...scope, workspace: 'B' })
        skills = [...catalog.B.skills]
        cwd.set('/fixture-B')
        break
      case 'preset':
        wire.emit('agent-preset/selected', sessionId)
        break
      case 'builtin-goal':
        definitions.set('goal', goalBuiltin)
        wire.emit('commands/change')
        break
      case 'withdraw-ag':
      case 'withdraw-goal':
      case 'withdraw-compact':
      case 'withdraw-permission':
        commands = commands.filter(k => k !== name.slice('withdraw-'.length))
        wire.emit('commands/change')
        break
      case 'replace-ag':
      case 'replace-goal':
      case 'replace-compact':
      case 'replace-permission': {
        const command = name.slice('replace-'.length)
        definitions.set(command, 'replacement/' + command)
        wire.emit('commands/change')
        break
      }
      case 'refresh-commands':
        wire.emit('commands/change')
        break
      case 'invalidate-permissions':
        wire.emit('permission-presets/catalog-changed')
        break
      case 'refuse-permission':
      case 'omit-permission-id':
      case 'drop-permission-before-reply':
        if (permissionFault) unsupported()
        permissionFault = name
        break
      case 'lose-permission-projection':
        permissions.set(undefined)
        break
      case 'refuse-prompt':
        rejectNext = true
        break
      case 'hold-files':
      case 'hold-skills': {
        if (hold) unsupported()
        const { promise: gate, resolve } = Promise.withResolvers()
        hold = { key: name.slice(5), gate, resolve }
        break
      }
      case 'allow-new-list':
        if (hold?.key !== 'skills') unsupported()
        // Previously issued reads still await the private gate.
        hold.key = 'old-skills'
        break
      case 'release-old-list':
        if (!hold) unsupported()
        hold.resolve()
        hold = undefined
        break
      default:
        unsupported()
    }
  }
  function notice(text) {
    if (skillNotice.some(prefix => text.startsWith(prefix)) || admissionNotice.includes(text))
      event('denials', 'reselect-skill')
    else if (commandNotice.some(prefix => text.startsWith(prefix))) event('denials', 'reselect-command')
    else if (text === 'Fixture refused') event('denials', 'fixture')
    else if (
      text ===
      (locale === 'zh'
        ? '未能确认权限更改。请核对当前权限，再用 /权限 重新选择。'
        : 'Couldn’t confirm the permission change. Check current permissions and choose again with /permission.')
    )
      event('denials', 'permission-refused')
    else if (
      text ===
      (locale === 'zh'
        ? '权限更改失败。请核对当前权限，再用 /权限 重新选择。'
        : 'Permission change failed. Check current permissions and choose again with /permission.')
    )
      event('denials', 'permission-error')
    // DSH notifies from asynchronous promise handlers. Preserve the event
    // and fail the barrier rather than throwing an unhandled rejection there.
    else {
      event('denials', 'unrecognized')
      fatal = true
    }
  }
  return {
    ctx,
    actx,
    session,
    slots,
    notice,
    change,
    unsupported,
    snapshot() {
      if (fatal) throw Error('Incomplete peer observations')
      return copy({
        scope,
        totals,
        events,
        attempts,
        operations,
        outstanding: pending.size,
        held: hold?.key ?? null
      })
    },
    close() {
      hold?.resolve()
      for (const off of listeners.reverse()) off()
      closed = true
    }
  }
}
