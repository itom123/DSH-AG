import { isEffort } from './capabilities.ts'
import type { AgentUsage, WorkflowTrace } from './shared.ts'

export const sessionRef = (s: unknown): s is string =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(s)
const count = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n < 1e9 ? n : undefined
// Same positive window range as the model catalogue. Zero is valid only for counts.
const windowSize = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 100000000 ? n : undefined
function smallerWindow(local: unknown, observed: unknown) {
  const a = windowSize(local)
  const b = windowSize(observed)
  return a && b ? Math.min(a, b) : (a ?? b)
}

// Only durable DSH session references and bounded usage, never tool payloads,
// instructions, or an agent's credentials/permissions, belong in the trace.
export function recordActivity(
  row: WorkflowTrace['stages'][number],
  route: string,
  models: string[],
  stageId: unknown,
  actors: unknown,
  delegates: { provider: string; model: string }[] = []
) {
  if (
    !sessionRef(stageId) ||
    (row.sessionId && row.sessionId !== stageId) ||
    (row.wallet !== undefined && route !== 'ag-' + row.wallet) ||
    !models.includes(row.model) ||
    !Array.isArray(actors) ||
    !actors.length ||
    actors.length > 512
  )
    return
  const ids = new Set<string>()
  for (const data of actors) {
    if (
      !sessionRef(data?.id) ||
      ids.has(data.id) ||
      (data.state !== undefined && !['active', 'done', 'stopped'].includes(data.state)) ||
      (data.steps !== undefined && count(data.steps) === undefined) ||
      (data.tokens !== undefined && count(data.tokens) === undefined)
    )
      return
    ids.add(data.id)
  }
  const stage = actors.find(data => data.id === stageId)
  if (stage) {
    if (stage.provider !== route || stage.model !== row.model || stage.parent !== undefined) return
    row.sessionId = stageId
    // Full host snapshots include actor steps even before input is reported.
    // A context-only record has no evidence of a new request.
    if (stage.steps !== undefined || stage.tokens !== undefined) row.tokens = count(stage.tokens)
    row.context = smallerWindow(row.context, stage.context)
    if (isEffort(stage.effort)) row.effort = stage.effort
  } else if (row.sessionId) return

  // The host keeps completed actors in insertion order. An omitted child is
  // not evidence of resumption. Only supersede a known ID on its own branch.
  const agents = new Map<string, AgentUsage>(row.agents?.map(actor => [actor.id, actor]))
  const parents = new Set([stageId])
  const admitted = (provider: string, model: string) =>
    (provider === route && models.includes(model)) ||
    delegates.some(r => r.provider === provider && r.model === model)
  for (const data of actors) {
    if (
      data.id === stageId ||
      !parents.has(data.parent) ||
      (data.provider !== route && !delegates.some(r => r.provider === data.provider))
    )
      continue
    const previous = agents.get(data.id)
    if (previous && (previous.parent !== data.parent || previous.provider !== data.provider)) continue
    if (previous?.steps !== undefined && (data.steps === undefined || data.steps < previous.steps)) continue
    if (typeof data.model !== 'string') continue
    if (!admitted(data.provider, data.model)) {
      // A resume publishes its new selection before route admission. An
      // excluded model cannot take over the old model's navigation or usage.
      if (
        stage?.steps !== undefined &&
        previous?.model &&
        admitted(data.provider, previous.model) &&
        data.state === 'active' &&
        data.tokens === undefined &&
        data.steps !== undefined &&
        data.steps === previous.steps &&
        (data.context === undefined || windowSize(data.context)) &&
        /^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,159}$/.test(data.model)
      )
        agents.delete(data.id)
      continue
    }
    if (!previous && agents.size >= 512) continue
    parents.add(data.id)
    const prior = previous && previous.model === data.model ? previous.context : undefined
    const context = smallerWindow(prior, data.context)
    agents.set(data.id, {
      id: data.id,
      parent: data.parent,
      model: data.model,
      provider: data.provider,
      effort: isEffort(data.effort) ? data.effort : undefined,
      state: data.state === 'done' || data.state === 'stopped' ? data.state : 'active',
      tokens: count(data.tokens),
      context:
        stage && data.provider === route && data.model === row.model && context
          ? smallerWindow(row.context, context)
          : context,
      steps: count(data.steps)
    })
  }
  if (agents.size || row.agents) row.agents = [...agents.values()]
}
