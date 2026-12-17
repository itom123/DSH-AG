import { admitWorkspace } from '../native-safeguards/ingress.mjs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { pictureSizes, requestedPicture } from './picture-intent.mjs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const name = 'ag_generate_image'

// Use DSH's ordinary registry and permission pipeline, including its scoped
// agent masks. Visibility never grants access. Verify the live session again
// at execution and let the separate main process check the AG grant.
export function imageTool(ctx, { routes, children, exchange, progress }) {
  let unregister
  const reviewing = new Map()
  // A preset alone is ambiguous (both Custom and Auto can cover ask and
  // never). A switch away and back must invalidate an outstanding review.
  const permissions = new WeakMap()
  function permission(session, graph = false) {
    const actor = ctx.agents.get(session.id)
    const preset = ctx.permissionPresets.current(session)
    const policy = ctx.approval?.overrideOf(session) ?? ctx.approval?.config.policy ?? 'ask'
    const { mode, workspaceRoot } = ctx.sandboxPolicy.resolve({ session })
    const saved = permissions.get(session)
    if (
      !saved ||
      saved.actor !== actor ||
      saved.preset !== preset ||
      saved.policy !== policy ||
      saved.mode !== mode ||
      (graph && saved.workspaceRoot !== workspaceRoot)
    )
      permissions.set(session, { actor, preset, policy, mode, workspaceRoot })
    return permissions.get(session)
  }
  ctx.on(
    'session/event',
    (session, { type, data }) => {
      const saved = permissions.get(session)
      if (
        saved &&
        ((type === 'approval/policy' && saved.policy !== data.policy) ||
          (type === 'sandbox/mode' && saved.mode !== data.mode) ||
          (type === 'permission/preset' && saved.preset !== data.preset) ||
          (type === 'workspace-root/change' && (data.host || saved.workspaceRoot !== data.cwd)))
      )
        permissions.delete(session)
    },
    { global: true }
  )
  ctx.on('session/disposed', session => permissions.delete(session), { global: true })
  ctx.on('agent/disposed', ({ agent }) => permissions.delete(agent.session), { global: true })
  // A resume may reuse both objects and restore the very same parent edge.
  for (const event of ['subagent/start', 'subagent/end'])
    ctx.on(event, ({ id }) => permissions.delete(ctx.sessions.get(id)), { global: true })

  // Follow only live delegations. The graph root can deliberately have a
  // different (even read-only) preset. Only the active step and its delegates
  // must be writable under the permission chosen for this run.
  function permissionPath(agent, stage) {
    if (!stage) return [permission(agent.session)]
    const path = []
    const seen = new Set()
    let id = agent.session.id
    for (;;) {
      const session = ctx.sessions.get(id)
      if (!session || session.id !== id || seen.has(id)) return
      seen.add(id)
      const access = permission(session, true)
      if (access.actor?.session !== session || (!path.length && access.actor !== agent)) return
      path.push(access)
      const root = id === stage.session
      const step = id === stage.stageId
      if ((root || step) && stage.descendants?.has(id)) return
      if (root) {
        if (!seen.has(stage.stageId) || access.preset !== stage.parentPreset) return
        if (!step) return path
      }
      if (
        children.get(id) !== stage ||
        (stage.preset !== 'custom' && access.preset !== stage.preset) ||
        !['workspace-write', 'danger-full-access'].includes(access.mode) ||
        ctx.workingDirectory.host(session)
      )
        return
      if (root) return path
      const parent = step ? stage.session : stage.descendants?.get(id)
      if (!parent || session.header?.parentSession !== parent) return
      id = parent
    }
  }
  function capture(call) {
    const agent = call.agent
    const session = agent.session
    const stage = children.get(session.id)
    const path = permissionPath(agent, stage)
    return () => {
      if (!path || call.agent !== agent || agent.session !== session || children.get(session.id) !== stage)
        return false
      const live = permissionPath(agent, stage)
      return live?.length === path.length && path.every((access, i) => access === live[i])
    }
  }
  // DSH can ask first, before the separate paid image confirmation.
  const prepared = new WeakMap()
  ctx.on(
    'tools/pre-execute',
    (call, next) => {
      if (call.name === name && call.agent && !prepared.has(call)) prepared.set(call, capture(call))
      return next()
    },
    { global: true, prepend: true }
  )
  function writable(agent, stage) {
    const current = agent.session
    if (ctx.workingDirectory.host(current)) return
    const policy = ctx.sandboxPolicy.resolve({ session: current })
    if (
      !['workspace-write', 'danger-full-access'].includes(policy.mode) ||
      typeof policy.workspaceRoot !== 'string' ||
      !isAbsolute(policy.workspaceRoot)
    )
      return
    if (stage && !permissionPath(agent, stage)) return
    return policy
  }
  // A turn can have many tool steps, including more tool calls after a
  // refusal. Never repeat a cancelled or ambiguous charge in that turn.
  const intents = new WeakMap()
  ctx.on(
    'agent/pre-step',
    ({ agent, messages, turn }, next) => {
      const previous = intents.get(agent)
      if (previous?.turn !== turn) {
        intents.set(agent, {
          turn,
          preferred: requestedPicture(messages),
          provider: agent.model.current()?.provider
        })
      }
      return next()
    },
    { global: true, prepend: true }
  )
  function target(agent, choice = agent?.model?.current?.(), delivered) {
    const session = agent?.session?.id
    const provider = choice?.provider
    const stage = children.get(session)
    const group = delivered ?? routes.get(provider)
    if (
      !session ||
      !group?.generation?.length ||
      !group.models.some(m => m.id === choice.model) ||
      (stage &&
        (stage.inputOnly ||
          !stage.active ||
          stage.signal.aborted ||
          stage.problem ||
          stage.provider !== provider ||
          !stage.models.has(choice.model)))
    )
      return
    const policy = writable(agent, stage)
    if (policy) return { session, provider, stage, models: group.generation, chat: choice.model, policy }
  }
  // ToolStep captures the tool list *before* agent/pre-step. An inherited
  // mask installed there is one step late, both on grants and on removal.
  // Use the official include() contract so capture and execution read the
  // same agent, while retaining DSH's own preset and agent restrictions.
  // DSH keeps runtime context messages in history, including across
  // permission and group changes. Advertise IDs only in this step's schema.
  const scoped = new WeakMap()
  function offered(scope) {
    if (scope === undefined) return definition
    const active = target(scope)
    if (!active) return
    if (!scoped.has(active.models)) scoped.set(active.models, create([...active.models]))
    return scoped.get(active.models)
  }
  const source = {
    get(tool, scope) {
      return tool === name ? offered(scope) : undefined
    },
    getAll(scope) {
      const item = offered(scope)
      return item ? [item] : []
    }
  }
  const definition = create()
  function create(models) {
    return defineTool({
      name,
      host: 'independent',
      // Tool time covers the OS confirmation too. Bound the network operation
      // in the main process after approval, never the time a person is reading.
      description:
        'Generate a single new image with AG, on an explicit user request only. The user confirms a separate charge before submission. Do not use for data charts, diagrams, files, image edits or reading existing pictures. Never retry after refusal or failure.',
      parameters: {
        model: {
          type: 'string',
          required: true,
          ...(models ? { enum: models } : {}),
          description: 'One exact image model ID offered by this group.'
        },
        prompt: {
          type: 'string',
          required: true,
          description: 'The image to create. 1–4000 characters, no secrets or file contents.'
        },
        size: {
          type: 'string',
          enum: pictureSizes,
          description: 'Square (default), landscape or portrait.'
        }
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            path: { type: 'string', required: true },
            model: { type: 'string', required: true },
            width: { type: 'integer', required: true },
            height: { type: 'integer', required: true }
          }
        },
        render: (_args, value) => [
          {
            type: 'text',
            text:
              JSON.stringify(value) +
              '\nShow this file once using ![Generated image](<' +
              value.path.replaceAll('\\', '/').replaceAll('>', '%3E').replaceAll('<', '%3C') +
              '>). Do not request it again.'
          }
        ]
      },
      async execute(args, exec) {
        const intent = intents.get(exec.agent)
        if (intent?.blocked) throw Error('This image request has already stopped. Wait for the user.')
        const authorized = prepared.get(exec) ?? (exec.agent?.session && capture(exec))
        function checkPermission() {
          if (authorized?.()) return
          if (intent) intent.blocked = true
          throw Error(
            process.env.DSH_AG_UI_LANG === 'en'
              ? 'Session permissions changed (such as read-only or approval mode). No image request was sent.'
              : '会话权限已更改（如只读或审批方式）。没有发送图片请求。'
          )
        }
        checkPermission()
        const request = target(exec.agent)
        const preferred = intent?.preferred
        const model = preferred?.model ?? args.model
        const size = preferred?.size ?? args.size ?? '1024x1024'
        if (
          !request ||
          preferred?.invalid ||
          (preferred && intent.provider !== request.provider) ||
          !request.models.includes(model) ||
          !pictureSizes.includes(size)
        )
          throw Error(
            'No matching image permission or selection in this session. Do not retry or change providers.'
          )
        const { session, provider, stage } = request
        const assignment = routes.get(provider)
        const signal = stage ? AbortSignal.any([exec.signal, stage.signal]) : exec.signal
        signal.throwIfAborted()
        // DSH can open multiple workspaces after launch. Resolve only its registered
        // local directory, never a provider argument or a remote host's path.
        await admitWorkspace(ctx, ctx.workingDirectory.get(exec.agent.session), signal, exec.agent.session)
        const current = await ctx.workingDirectory.ensure(exec.agent, signal)
        await admitWorkspace(ctx, current, signal, exec.agent.session)
        checkPermission()
        const workspace =
          !ctx.workingDirectory.host(exec.agent.session) &&
          (await ctx.workspaceRegistry.resolveByPath(current))
        const under = workspace?.path ? relative(workspace.path, current) : undefined
        checkPermission()
        // A registered workspace can contain a narrower session directory.
        // Generate inside that directory, never in the enclosing project.
        const sameScope = (delivery = false) => {
          // Main alone can attest to a paid response and personal clock
          // expiry. An existing personal provider always takes precedence,
          // including an explicit withdrawal of just its image permission.
          const employee = assignment?.employee === true
          const delivered = delivery === true && (employee || !routes.has(provider))
          if (employee && !delivered && routes.get(provider) !== assignment &&
              (!assignment.stamp || routes.get(provider)?.stamp !== assignment.stamp)) return false
          if (!employee && (exec.agent.session.id !== session || ctx.sessions.get(session) !== exec.agent.session))
            return false
          const live = target(exec.agent, undefined, delivered ? assignment : undefined)
          return (
            !signal.aborted &&
            live?.provider === provider &&
            live.stage === stage &&
            live.chat === request.chat &&
            live.models.includes(model) &&
            live.policy.mode === request.policy.mode &&
            relative(live.policy.workspaceRoot, current) === ''
          )
        }
        if (
          under === undefined ||
          under === '..' ||
          under.startsWith('..' + sep) ||
          isAbsolute(under) ||
          !isAbsolute(current) ||
          !sameScope()
        )
          throw Error('Select a local workspace for this session before generating an image.')
        signal.throwIfAborted()
        if (stage) {
          // Reserve the generation and leave at least one request to return the file.
          if (stage.steps + 2 > stage.limit)
            throw Error('The current graph step cannot cover generation and a final reply.')
          stage.steps++
        }
        const id = randomUUID()
        // 'permission' lets the main process say read-only or another approval
        // mode stopped the request, instead of reporting a moved file.
        const verdict = delivery =>
          !authorized() ? 'permission' : sameScope(delivery) && ctx.agents.get(session) === exec.agent
        reviewing.set(id, async delivery => {
          const before = verdict(delivery)
          if (before !== true) return before
          await admitWorkspace(ctx, current, signal, exec.agent.session)
          const registered = await ctx.workspaceRegistry.resolveByPath(current)
          if (!registered?.path || relative(registered.path, workspace.path) !== '') return false
          return verdict(delivery)
        })
        const requester = stage
          ? stage.stageId === session
            ? 'graph'
            : 'graph-child'
          : exec.agent.session.header?.origin === 'subagent'
            ? 'subagent'
            : 'chat'
        let submitted = true
        try {
          await admitWorkspace(ctx, current, signal, exec.agent.session)
          checkPermission()
          if (!sameScope()) throw Error('AG image workspace changed')
          const result = await exchange(
            {
              type: 'ag:generate',
              id,
              session,
              requester,
              workspace: resolve(current),
              ...(stage
                ? { graphSession: stage.session, graphCommand: stage.command, graphStage: stage.id }
                : {}),
              group: Number(provider.slice(3)),
              model,
              prompt: args.prompt,
              size
            },
            signal
          )
          submitted = !!result.submitted
          if (result.error || !result.picture)
            throw Error(
              (result.error ?? 'No image result.') +
                ' Do not retry or use another service.' +
                (result.mayHaveBeenBilled ? ' The request may have been billed.' : '')
            )
          return result.picture
        } catch (error) {
          if (intent) intent.blocked = true
          throw error
        } finally {
          reviewing.delete(id)
          if (stage) {
            if (!submitted) stage.steps--
            if (stage.active) progress(stage)
          }
        }
      }
    })
  }
  return {
    // true, 'permission', or false for any other change.
    async valid(id, delivery = false) {
      const verdict = await reviewing.get(id)?.(delivery)
      return reviewing.has(id) && (verdict === true || verdict === 'permission') ? verdict : false
    },
    refresh() {
      const enabled = [...routes.values()].some(row => row.generation?.length)
      if (enabled && !unregister) unregister = ctx.tools.include(source)
      if (!enabled && unregister) {
        unregister()
        unregister = undefined
      }
    }
  }
}
