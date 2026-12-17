const held = () => { throw Object.assign(new Error('AG workspace admission unavailable'), { code: 'AG_WORKSPACE_HELD' }) }

// The Host plugin supplies this service; never accept a renderer/tool callback.
// Readiness and identity are checked on each call, not cached across remounts.
export async function admitWorkspace(ctx, path, signal, session) {
  signal.throwIfAborted()
  const policy = ctx.get('agWorkspaceAdmission')
  const identity = policy?.identity
  if (!policy || typeof identity !== 'symbol' || typeof policy.check !== 'function') held()
  const current = session && ctx.workingDirectory.get(session)
  const host = session && ctx.workingDirectory.host(session)
  if (host != null || (session && current !== path)) held()
  const checked = await policy.check(path, signal)
  signal.throwIfAborted()
  if (ctx.get('agWorkspaceAdmission')?.identity !== identity || checked !== path ||
      (session && (ctx.workingDirectory.get(session) !== current ||
        ctx.workingDirectory.host(session) != null))) held()
  return checked
}
