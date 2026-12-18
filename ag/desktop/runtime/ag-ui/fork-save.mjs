import { isDeepStrictEqual } from 'node:util'

// DSH publishes the fork and attaches it to the workspace before the client
// can run /permission. Only an observed successful setup on this live object
// can request one durability check. Never activate a session by ID.
export function forkSaves(ctx) {
  const pending = new WeakMap()

  function observe(session, event) {
    const { type, data } = event
    const setup = pending.get(session)
    if (setup) {
      if (setup.done || type === 'command/run') pending.delete(session)
      else if (type === 'command/done') {
        if (data.commandId === setup.run.data.commandId && data.kind === 'success') setup.done = event
        else pending.delete(session)
      }
      return
    }
    if (
      type !== 'command/run' ||
      data.name !== 'permission' ||
      data.args !== ' always-ask' ||
      data.source?.kind !== 'user' ||
      !data.commandId ||
      session.header.isSeeded !== true ||
      session.header.origin !== undefined ||
      session.header.parentSession !== undefined ||
      session.inheritedEventCount <= 0 ||
      session.firstLifecycleSeq !== session.inheritedEventCount
    )
      return
    const agent = ctx.agents.get(session.id)
    const identity = ctx.get('sessionPersistence')?.identity
    if (identity && agent?.session === session) pending.set(session, { agent, identity, run: event })
  }

  async function confirm({ session: id, command, through }, signal) {
    const session = ctx.sessions.get(id)
    const setup = pending.get(session)
    if (
      !setup?.done ||
      session.id !== id ||
      setup.done.seq !== through ||
      setup.run.data.commandId !== command
    )
      throw Error()
    pending.delete(session)
    const check = () => {
      signal.throwIfAborted()
      if (
        ctx.sessions.get(id) !== session ||
        ctx.agents.get(id) !== setup.agent ||
        setup.agent.session !== session ||
        ctx.get('sessionPersistence')?.identity !== setup.identity ||
        session.seq !== through + 1 ||
        ctx.permissionPresets.current(session) !== 'always-ask'
      )
        throw Error()
    }
    check()
    const cut = session.inheritedEventCount
    const own = await session.readEvents(cut)
    const start = setup.run.seq - cut
    if (
      own[0]?.type !== 'session/end-seed' ||
      own[0].data.inherited !== true ||
      own[start] !== setup.run ||
      own.at(-1) !== setup.done ||
      own.slice(1, start).some(e => e.type.startsWith('command/') || e.type === 'turn/start')
    )
      throw Error()
    check()
    // SessionStore.flush drains the live writer. SessionData.flush is only
    // for unattached seeds. A listener alone does not prove it wrote anything.
    if ((await ctx.sessions.flush(session)) !== true) throw Error()
    check()
    const saved = await ctx.sessionData.open(id, { mode: 'read', signal })
    const projection = ctx.get('sessionProjections').getProjections(saved, ['permissions'])
    const meta = projection.meta.permissions
    // A read can seed its projection from a checkpoint. Check the underlying
    // knob events too, including inherited facts on a no-op switch.
    const events = await saved.readEvents()
    if (
      saved.persistedEventCount !== through + 1 ||
      saved.seq !== saved.persistedEventCount ||
      saved.inheritedEventCount !== cut ||
      !isDeepStrictEqual(
        { delegationDepth: 0, ...saved.header },
        { delegationDepth: 0, ...session.header }
      ) ||
      'error' in projection ||
      projection.asOfSeq !== through ||
      projection.values.permissions?.currentValue !== 'always-ask' ||
      meta?.registered !== true ||
      meta.error !== false ||
      meta.seq !== through ||
      events.findLast(e => e.type === 'approval/policy')?.data.policy !== 'ask' ||
      events.findLast(e => e.type === 'sandbox/mode')?.data.mode !== 'danger-full-access' ||
      !isDeepStrictEqual(events.slice(cut), own)
    )
      throw Error()
    check()
    return { saved: true, session: session.id, command: setup.done.data.commandId, through: setup.done.seq }
  }

  return { observe, confirm }
}
