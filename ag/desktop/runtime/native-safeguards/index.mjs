import { isAbsolute, resolve } from 'node:path'
import { workspaceAccessGuard } from './workspace.mjs'
import { admitWorkspace } from './ingress.mjs'

export const name = 'ag-native-workspace-access'
export const inject = ['workingDirectory']
// Public Cordis event, not a replacement for any upstream service/method.
// This listener covers access only. Package activation remains separately held.
export function apply(ctx, config) {
  const guard = workspaceAccessGuard(config?.protectedRoots)
  let active = true
  const policy = Object.freeze({
    identity: Symbol('ag-workspace-admission'),
    async check(path, signal) {
      if (!active) throw Object.assign(new Error('AG workspace policy disposed'), { code: 'AG_WORKSPACE_HELD' })
      const target = await guard(path, signal)
      if (!active) throw Object.assign(new Error('AG workspace policy disposed'), { code: 'AG_WORKSPACE_HELD' })
      return target
    }
  })
  ctx.provide('agWorkspaceAdmission', policy)
  ctx.on('dispose', () => { active = false })
  // Background/scheduled/restored turns are checked before a step. Earlier
  // controller/store side effects are still behind the product launch holds.
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    await admitWorkspace(ctx, ctx.workingDirectory.get(agent.session), signal, agent.session)
    signal.throwIfAborted()
    return next()
  }, { global: true, prepend: true })
  ctx.on('working-directory/access', async (request, next) => {
    request.signal.throwIfAborted()
    const { agent } = request
    // Local path validation cannot establish remote host containment.
    if (ctx.workingDirectory.host(agent.session) || request.host != null)
      throw Object.assign(new Error('AG remote workspace held'), { code: 'AG_WORKSPACE_HELD' })
    // Check current too: ensure() can recover the original cwd. A missing
    // current directory is held here, so that fallback never runs unchecked.
    const current = await guard(ctx.workingDirectory.get(agent.session), request.signal)
    if (request.path !== null) {
      if (typeof request.path !== 'string' || !request.path.length)
        throw Object.assign(new Error('AG workspace path held'), { code: 'AG_WORKSPACE_HELD' })
      if (request.path.split(/[\\/]/).some(part => part === '.' || part === '..'))
        throw Object.assign(new Error('AG workspace traversal held'), { code: 'AG_WORKSPACE_HELD' })
      await guard(isAbsolute(request.path) ? request.path : resolve(current, request.path), request.signal)
    }
    request.signal.throwIfAborted()
    return next()
  })
}
