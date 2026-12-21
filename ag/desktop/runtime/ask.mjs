import { Context } from '@deepseek-ai/cordis'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import { checkInput } from './ag-ui/held-input.mjs'
import { permissions, preset } from './presets.mjs'

// DSH 0.3.0-rc.1 unloads a live reviewer by setting Auto sessions to Full.
// Preserve the interruption independently of the effective knobs. Only the
// user's successful /permission command (also the picker) ends the hold.
const paused = 'ag-auto-paused'
const bundles = {
  ...permissions()[0].config.presets,
  // DSH's fixed Auto selection. Delegation can subsequently pin never.
  [preset.auto]: { sandbox: preset.full, approval: 'ask' }
}
function permissionChange(state, seq, key, value) {
  // The native Full event can survive without any part of the pause batch.
  // Even a real switch out of Auto stays held until its matching completion.
  const fallback = key === 'selection' && state.selection === preset.auto && value === preset.full
  // DSH still reviews a delegated Auto call. Its denial is final under never.
  const pin = state.selection === preset.auto && key === 'approval' && value === 'never'
  const bound = state.command !== undefined || (state.confirmed !== undefined && !pin)
  const held = state.held || fallback || value === paused || (bound && state[key] !== value)
  return {
    ...state,
    [key]: value,
    revision: seq,
    held,
    confirmed: held ? undefined : state.confirmed,
    // Any contrary write invalidates the receipt, even if later reverted.
    command: state.command?.[key] === value ? state.command : undefined
  }
}
const reviewState = {
  key: 'ag-auto-review',
  init: () => ({ held: false }),
  apply(state, { type, data, seq }) {
    if (type === 'permission/preset') return permissionChange(state, seq, 'selection', data.preset)
    if (type === 'sandbox/mode') return permissionChange(state, seq, 'sandbox', data.mode)
    if (type === 'approval/policy') return permissionChange(state, seq, 'approval', data.policy)
    // A restore/fork can inherit a completed choice, never a pending receipt.
    if (type === 'session/end-seed' && state.command) return { ...state, command: undefined }
    if (type === 'command/run' && data.name === 'permission') {
      if (!state.held && state.selection !== preset.auto && state.confirmed === undefined) return state
      const choice = typeof data.args === 'string' && data.args.trim()
      const id = data.commandId
      const command =
        data.source?.kind === 'user' && typeof id === 'string' && id && Object.hasOwn(bundles, choice)
          ? { id, seq, selection: choice, ...bundles[choice] }
          : undefined
      return { ...state, command }
    }
    if (type === 'command/done' && state.command && state.command.id === data.commandId) {
      const { command } = state
      // Check at completion as well as admission. Keep the start sequence
      // so late success cannot satisfy a newer, still-unwritten interruption.
      const selected =
        data.kind === 'success' &&
        command.selection === state.selection &&
        command.sandbox === state.sandbox &&
        command.approval === state.approval &&
        data.text === 'preset ' + state.selection
      return selected
        ? { ...state, held: false, confirmed: command.seq, command: undefined, revision: seq }
        : { ...state, command: undefined }
    }
    return state
  }
}
function interruption() {
  return {
    reason:
      process.env.DSH_AG_UI_LANG === 'en'
        ? 'Auto review stopped. Tools are paused. Choose a permission in this conversation’s access menu, then send your request again.'
        : '自动审查已中断，工具已暂停。请在当前会话的权限菜单中重新选择权限，再发送请求。',
    info: { name: 'AgReviewPausedError', code: 'AG_AUTO_REVIEW_PAUSED' }
  }
}

// Keep live fences across guard remounts without retaining a closed Session
// or transferring authority to a new object with the same id.
const unwritten = new WeakMap()
const writing = new WeakSet()
const prepared = new WeakMap()
const dispatches = new WeakMap()
function pending(session, state) {
  const since = unwritten.get(session)
  if (since === undefined) return false
  if (state.confirmed >= since || (state.selection === paused && state.revision >= since)) {
    unwritten.delete(session)
    return false
  }
  return true
}
function cancelDispatch(session) {
  const controller = dispatches.get(session)
  dispatches.delete(session)
  controller?.abort()
}
async function protectAuto(ctx) {
  const log = await ctx.sessionData.register(reviewState)
  function hold(session) {
    // Latch before publishing. A reentrant append can fail during another
    // publication. Retry at catalog removal and at the next gate, never grant.
    unwritten.set(session, session.seq)
    cancelDispatch(session)
    if (writing.has(session)) return
    writing.add(session)
    const finish = () => writing.delete(session)
    try {
      // One native batch. Read-only + never projects as Custom, so every
      // real choice is selectable. No new permission option or default.
      const batch = session.append([
        ['permission/preset', { preset: paused }],
        ['sandbox/mode', { mode: 'read-only' }],
        ['approval/policy', { policy: 'never' }]
      ])
      // Native append is synchronous. Never trust a return value as evidence
      // of publication or queue more writes behind a delayed implementation.
      if (batch?.then) return void Promise.resolve(batch).then(finish, finish)
    } catch {
      // The live hold remains in force even if DSH subsequently writes Full.
    }
    finish()
  }
  // Cordis publishes departure from ACTIVE synchronously, before cleanup.
  // Root shutdown preserves Auto for native restore. Catalog removal also
  // covers a lost contribution without a normal plugin shutdown.
  const active = 2 // Cordis 4.2.0 inlines the FiberState.ACTIVE const enum.
  const reviewer = 'experimental-auto-review'
  function available() {
    if (!ctx.permissionPresets.names.includes('auto')) return false
    // The catalog alone is not a reviewer. A failed/restarting fiber may
    // still be draining its contribution.
    for (const runtime of ctx.registry.values()) {
      if (runtime.name !== reviewer) continue
      for (const fiber of runtime.fibers) if (fiber.uid !== null && fiber.state === active) return true
    }
    return false
  }
  function lost() {
    if (ctx[Context.root].fiber.state !== active) return
    for (const session of ctx.sessions.list()) {
      const state = log.stateOf(session)
      if (pending(session, state) || state.selection === preset.auto) hold(session)
    }
  }
  ctx.on('internal/status', (fiber, previous) => {
    if (previous === active && fiber.runtime?.name === reviewer) lost()
  })
  function denial(session, call, preparing = false) {
    if (!session) return prepared.has(call) ? interruption() : undefined
    if (ctx.sessions.get(session.id) !== session) return interruption()
    const state = log.stateOf(session)
    if (preparing && !prepared.has(call)) prepared.set(call, { session, revision: state.revision })
    const decision = prepared.get(call)
    if (decision && decision.session !== session) return interruption()
    if (decision && decision.revision !== state.revision) {
      // A stale ordinary approval invalidates just this action. A real Auto
      // hold (including an in-flight recovery) still needs its own guidance.
      if (
        state.held ||
        state.confirmed !== undefined ||
        state.selection === preset.auto ||
        pending(session, state)
      )
        return interruption()
      return {
        reason:
          process.env.DSH_AG_UI_LANG === 'en'
            ? 'Session permissions changed. This action was cancelled.'
            : '会话权限已更改，本次操作已取消。',
        info: { name: 'AgPermissionChangedError', code: 'AG_PERMISSION_CHANGED' }
      }
    }
    if (
      pending(session, state) ||
      // A programmatic switch while held must not leave Full selected
      // in the picker (which ignores clicks on the current option).
      (state.held &&
        (state.selection !== paused || state.sandbox !== preset.read || state.approval !== 'never')) ||
      (state.selection === preset.auto && (!decision || !available())) ||
      ((state.selection === preset.auto || state.confirmed !== undefined) &&
        ctx.permissionPresets.current(session) !== state.selection)
    ) {
      if (ctx[Context.root].fiber.state === active) hold(session)
      return interruption()
    }
    return state.held ? interruption() : undefined
  }
  // Invalidate calls already waiting inside a downstream checkpoint.
  ctx.on(
    'session/event',
    (session, { type }) => {
      if (type === 'permission/preset' || type === 'sandbox/mode' || type === 'approval/policy')
        cancelDispatch(session)
    },
    { global: true }
  )
  // The reviewer prepends its own listener *before* adding Auto to the
  // catalog. On reload put the hold back ahead of that billable review.
  let beforeReview
  ctx.on('permission-presets/catalog-changed', () => {
    beforeReview?.()
    if (!ctx.permissionPresets.names.includes('auto')) return lost()
    beforeReview = ctx.on(
      'tools/pre-execute',
      async (call, next) => {
        const error = denial(call.agent?.session, call, true)
        return error ? { kind: 'deny', ...error } : next()
      },
      { global: true, prepend: true }
    )
  })
  ctx.on(
    'agent/pre-step',
    async (payload, next) => {
      // Surface the recovery action without a model request or a queued
      // automatic retry of the held prompt.
      const session = payload.agent.session
      let error = denial(session, payload, true)
      if (!error) {
        const decision = await next()
        error = denial(payload.agent.session, payload)
        if (!error) return decision
      }
      await checkInput(
        payload,
        () => true,
        () => Error(error.reason)
      )
    },
    { global: true, prepend: true }
  )
  // A later policy may short-circuit pre-execute. DSH checks guards after
  // approval, even in that case. Reject stale approvals across recovery too.
  ctx.tools.guard(call => denial(call.agent?.session, call))
  async function dispatch(call, next) {
    const session = call.agent?.session
    const error = denial(session, call)
    if (error) throw Error(error.reason)
    if (!session) return next()
    const state = log.stateOf(session)
    if (state.selection !== preset.auto && state.confirmed === undefined) return next()
    // A downstream DSH checkpoint can still await a flush. The pipeline
    // checks this signal synchronously at the actual body boundary.
    if (!dispatches.has(session)) dispatches.set(session, new AbortController())
    const original = call.signal
    call.signal = AbortSignal.any([original, dispatches.get(session).signal])
    try {
      return await next()
    } finally {
      call.signal = original
    }
  }
  return { denial, dispatch }
}

// Keep the built-in workspace, read-only, Auto review and full access presets
// intact. This additional policy uses DSH's own review UI and audit events.
// Child ids are issued by our own coordinator. The mapping is transient,
// per activation and independent of the permission decision and audit log.
const stageNames = new Map()
const stageScopes = new Map()
export function reviewStage(id, name, scope) {
  const label = String(name ?? '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .trim()
    .slice(0, 100)
  if (label) stageNames.set(id, label)
  if (scope) stageScopes.set(id, scope)
  return () => {
    if (stageScopes.get(id) !== scope) return
    stageNames.delete(id)
    stageScopes.delete(id)
  }
}
export const name = 'ag-operation-review'
export const inject = ['tools', 'approval', 'permissionPresets', 'sessions', 'agents', 'sessionData']
export async function apply(ctx) {
  const { denial, dispatch } = await protectAuto(ctx)
  // DSH pins delegated agents to approval=never and only carries the built-in
  // Auto / Full preset names. Reapply an explicit user request for *more*
  // review before the first local tool. A missing review channel denies.
  const delegated = new Set(),
    roots = new Map()
  ctx.on(
    'subagent/start',
    ({ id, local, parentSessionId }) => {
      if (!local) return
      roots.set(id, roots.get(parentSessionId) ?? parentSessionId)
      const parent = ctx.sessions.get(parentSessionId)
      const stage = stageScopes.get(id) ?? stageScopes.get(parentSessionId)
      if (stage) {
        stageScopes.set(id, stage)
        if (!stageNames.has(id) && stageNames.has(parentSessionId))
          stageNames.set(id, stageNames.get(parentSessionId))
        // Pin the selected native preset on this activation only. A delegated
        // DSH session normally has approval=never, including for Auto.
        if (stage.preset !== 'custom') {
          try {
            ctx.permissionPresets.setPreset({ sessionId: id, preset: stage.preset })
            if (stage.preset === 'always-ask') delegated.add(id)
          } catch {
            stage.problem = 'graphAccess'
          }
        }
        return
      }
      // A cold-resumed activation can still have the previous run's
      // permission in its DSH log. Never carry Full or Auto from a
      // diagram into a less privileged ordinary conversation.
      const prior = ctx.sessions.get(id)
      const previous = prior && ctx.permissionPresets.current(prior)
      const current = parent && ctx.permissionPresets.current(parent)
      if ((previous === 'danger-full-access' || previous === 'auto') && previous !== current) {
        delegated.add(id)
        ctx.permissionPresets.setPreset({ sessionId: id, preset: 'always-ask' })
        return
      }
      if (
        !delegated.has(parentSessionId) &&
        (!parent || ctx.permissionPresets.current(parent) !== 'always-ask')
      )
        return
      delegated.add(id)
      ctx.permissionPresets.setPreset({ sessionId: id, preset: 'always-ask' })
    },
    { global: true, prepend: true }
  )
  function forget(id) {
    roots.delete(id)
    delegated.delete(id)
    stageScopes.delete(id)
    stageNames.delete(id)
  }
  ctx.on('subagent/end', ({ id }) => forget(id), { global: true })
  ctx.on(
    'session/disposed',
    session => {
      forget(session.id)
    },
    { global: true }
  )
  // DSH records and resolves the decision on the real calling agent. Only
  // present it on that agent's owning conversation so it cannot be stranded
  // in an unopened child tab. No answer, a closed scope or an abort denies.
  ctx.on(
    'approval/request',
    async (request, next) => {
      const source = request.agent?.session?.id
      const id = roots.get(source)
      if (!id || id === source) return next()
      const owner = ctx.agents.get(id)
      const missing = async () => 'unavailable'
      if (!owner || request.signal?.aborted) return missing()
      const presentation = { ...request, agent: owner }
      const model = request.agent.model.current()?.model
      const prefix = ['子任务', stageNames.get(source), model].filter(Boolean).join(' · ') + '\n'
      presentation.reason = prefix + (request.reason ?? request.toolName)
      if (request.displayReason) {
        presentation.displayReason = Object.fromEntries(
          Object.entries(request.displayReason).map(([locale, title]) => [locale, prefix + title])
        )
      }
      return ctx.waterfall(scopeTarget(owner, owner), 'approval/request', presentation, missing)
    },
    { global: true, prepend: true }
  )
  const pendingScopes = new WeakMap()
  function live(stage, session) {
    const root = ctx.sessions.get(stage.session)
    return (
      stageScopes.get(session?.id) === stage &&
      !stage.problem &&
      stage.active &&
      stage.steps > 0 &&
      !stage.signal.aborted &&
      !!root &&
      ctx.permissionPresets.current(root) === stage.parentPreset &&
      (stage.preset === 'custom' || ctx.permissionPresets.current(session) === stage.preset)
    )
  }
  // Snapshot the actual request and plugin default at the review boundary.
  // A different allowed model is also a different decision for this call.
  function targetModel(call, stage) {
    if (call.name !== 'subagent') return undefined
    const args = call.arguments ?? {}
    const route =
      args.provider || args.model || args.reasoning_effort
        ? args
        : ctx.get('subagentModelSelection')?.defaultRoute()
    const target = route ?? call.agent?.model?.current?.() ?? stage
    if (
      !(target.provider === stage.provider && stage.models.has(target.model)) &&
      stage.delegated?.(target) !== true
    )
      return null
    return { provider: target.provider, model: target.model }
  }
  const controlsAgent = call => call.name === 'send_message' || call.name === 'interrupt_agent'
  // An approval may sit on screen after preparation. Recheck immediately
  // before dispatch, including when a different run reused the session.
  ctx.on(
    'tools/execute',
    async (call, next) => {
      const session = call.agent?.session
      const prepared = pendingScopes.get(call)
      const stage = prepared?.stage ?? stageScopes.get(session?.id)
      if (stage && (stage.inputOnly || !live(stage, session))) {
        stage.problem ??= 'graphAccess'
        throw Error('The diagram permission changed before the operation could start.')
      }
      // The native default route is an account preference. It may have
      // changed in the plugin editor while the user reviewed the operation.
      if (stage && call.name === 'subagent') {
        const current = targetModel(call, stage)
        if (
          !current ||
          current.provider !== prepared?.target?.provider ||
          current.model !== prepared.target.model
        ) {
          stage.problem ??= 'graphRoute'
          throw Error('The selected subagent model is no longer in this diagram.')
        }
      }
      if (stage && controlsAgent(call)) {
        const recipient = await stage.recipient?.(call)
        if (!recipient || !live(stage, session) || recipient !== prepared?.recipient) {
          stage.problem ??= 'graphAccess'
          throw Error('The selected agent is no longer part of this diagram step.')
        }
      }
      return dispatch(call, next)
    },
    { global: true, prepend: true }
  )
  // No tool operation may precede the budget check or outlive its
  // activation. An input-only step also rejects delegation and shell calls.
  ctx.on(
    'tools/pre-execute',
    async (call, next) => {
      const session = call.agent?.session
      const error = denial(session, call, true)
      if (error) return { kind: 'deny', ...error }
      const stage = stageScopes.get(session?.id)
      if (!stage) return next()
      if (stage.inputOnly) {
        stage.note?.('restricted')
        return {
          kind: 'deny',
          reason: 'The user disabled tools for this stage. Use only the provided input.'
        }
      }
      const target = targetModel(call, stage)
      if (target === null) {
        stage.note?.('routeDenied')
        return {
          kind: 'deny',
          reason:
            'This diagram does not authorize that subagent model or group. Use an allowed model or finish the step directly.'
        }
      }
      const recipient =
        controlsAgent(call) && live(stage, session) ? await stage.recipient?.(call) : undefined
      if (controlsAgent(call) && !recipient && live(stage, session)) {
        stage.note?.('outsideStep')
        return {
          kind: 'deny',
          reason: 'The target agent is outside this diagram step. Only contact agents started by this step.'
        }
      }
      if (live(stage, session)) {
        pendingScopes.set(call, { stage, target, recipient })
        const decision = await next()
        if (live(stage, session)) return decision
      }
      stage.problem ??= 'graphAccess'
      return { kind: 'deny', reason: 'The diagram permission has expired or changed.' }
    },
    { global: true, prepend: true }
  )
  ctx.on('tools/pre-execute', async (call, next) => {
    const decision = await next()
    if (decision.kind !== 'allow' || !call.agent) return decision
    const session = call.agent.session
    if (ctx.permissionPresets.current(session) !== 'always-ask') {
      if (delegated.has(session.id))
        return { kind: 'deny', reason: 'The delegated action requires a live approval channel.' }
      return decision
    }
    const detail = JSON.stringify(call.arguments ?? {}, null, 2)
    if (detail.length > 160000) return { kind: 'deny', reason: 'Action too large to review' }
    const target = pendingScopes.get(call)?.target?.model
    const header =
      target && /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]{1,160}$/u.test(target) ? call.name + ' → ' + target : call.name
    return { kind: 'ask', reason: header + '\n' + detail }
  })
}
