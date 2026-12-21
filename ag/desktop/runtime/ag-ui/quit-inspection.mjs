// What quitting the Host now would interrupt. Ported from
// deepseek-ai/deepseek-harness apps/desktop-host/src/quit-inspection.ts and
// update-tasks.ts at bb6cdc38 (MIT). AG also reports running terminals and
// every active Host schedule, whether or not its Session is loaded.

/**
 * Running Agents, including subagents and Turns waiting for approval, queued
 * inbox messages, and running or stopping background jobs.
 */
export function hasActiveTasks(liveAgents, jobs) {
  return (
    liveAgents.some(
      agent =>
        agent.status === 'running' || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0
    ) ||
    [undefined, ...liveAgents].some(agent =>
      jobs.list(agent?.id).some(job => job.status === 'running' || job.status === 'stopping')
    )
  )
}

/**
 * Register the inspector on the booted Desktop context. Disposal makes it reject.
 * @returns `{ activeTasks, scheduledTasks, terminals }`
 */
export function quitInspection(ctx) {
  let stopped = false
  ctx.effect(() => () => {
    stopped = true
  })
  return async () => {
    if (stopped) throw Error('desktop quit: Host is stopping')
    const agents = ctx.get('agents')
    const jobs = ctx.get('jobs')
    if (agents === undefined || jobs === undefined) throw Error('desktop quit: task services are unavailable')
    const live = agents.list()
    const activeTasks = hasActiveTasks(live, jobs)
    // Upstream counts the reminders of loaded Sessions. A task is delivered
    // only while this Host runs, so each active task counts.
    const schedule = ctx.get('schedule')
    let scheduledTasks = false
    if (schedule) scheduledTasks = (await schedule.list({ active: true, limit: 1 })).total > 0
    else
      for (const agent of live) {
        const activity = await ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () =>
          Promise.resolve([])
        )
        if (activity.some(entry => entry.kind === 'schedule')) {
          scheduledTasks = true
          break
        }
      }
    // Sidebar and Agent terminals belong to live Sessions and end with the Host.
    const controller = ctx.get('terminalController')
    const terminals =
      !!controller && live.some(agent => controller.list(agent.id).some(row => row.state === 'running'))
    return { activeTasks, scheduledTasks, terminals }
  }
}

/** Answer one shell request; an unknown state is reported as running work. */
export async function answerQuitInspection(message, inspect, send) {
  const requestId = message?.requestId
  if (!Number.isSafeInteger(requestId) || requestId < 1) return
  try {
    if (!inspect) throw Error('desktop quit: Host is unavailable')
    const { activeTasks, scheduledTasks, terminals } = await inspect()
    await send({ type: 'quit-inspection', requestId, activeTasks, scheduledTasks, terminals })
  } catch (error) {
    await send({
      type: 'quit-inspection',
      requestId,
      activeTasks: true,
      scheduledTasks: false,
      terminals: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

// The optional session-auto-resume bundle continues interrupted Turns at the
// next start by default, sending paid requests nobody confirmed. Keep those
// Sessions in its recovery card until the person decides: both startup
// policies are always ask, whatever a profile, home patch, tool or file
// saved. When the bundle is off, the loader skips this row with a warning.
const RESUME_ROW = 'session-auto-resume'
export const resumePolicy = Object.freeze({ policy: 'ask', unsettledPolicy: 'ask' })
export const resumeRows = [{ id: RESUME_ROW, config: { ...resumePolicy } }]

// A loader row that sets `config` replaces the whole config, so the person's
// own limits would silently fall back to the defaults. Carry the settings of
// the pinned schema (dsh-session-auto-resume 0.3.0-rc.1 Config) that decide
// no continuation, each only as the safe integer that schema accepts:
// restorations at once (at least 1), sessions the card lists one by one
// (above it the card asks once for all of them) and the settle interval.
const RESUME_LIMITS = Object.freeze({ concurrency: 1, selectionLimit: 0, settleMs: 0 })

/**
 * The AG overlay row for session auto-resume.
 * @param config - the row's config as the layers below the overlay compose it, if any.
 * @returns the person's valid limits with both policies fixed to ask.
 */
export function resumeRowsFor(config) {
  const kept = {}
  if (config !== null && typeof config === 'object' && !Array.isArray(config))
    for (const [key, min] of Object.entries(RESUME_LIMITS)) {
      const value = Object.hasOwn(config, key) ? config[key] : undefined
      if (Number.isSafeInteger(value) && value >= min) kept[key] = value
    }
  return [{ id: RESUME_ROW, config: { ...kept, ...resumePolicy } }]
}

/**
 * The session-auto-resume config that the layers below the AG overlay
 * compose, as DSH applies them: bundles, then the profile patch, then the
 * home patch. Undefined when the bundle is off or a layer cannot be composed.
 * @param composeEntries - from `@deepseek-ai/dsh-app-boot`.
 * @param layers - patch lists in application order.
 */
export function resumeSettings(composeEntries, layers) {
  const flatten = rows =>
    rows.flatMap(row => [row, ...(row?.group && Array.isArray(row.config) ? flatten(row.config) : [])])
  try {
    return flatten(composeEntries(layers)).findLast(row => row?.id === RESUME_ROW)?.config
  } catch {
    return undefined
  }
}
