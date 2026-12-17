import { Problem, type Task, type TaskHistoryChoice, type Turn } from './shared.ts'

// Look up the original text again in the active task. Never restore files,
// permissions, routing, approval, or a previous selection of history.
export function unsentTaskText(task: Task | undefined, focused: string | undefined,
  turnId: string, draft: string, attachments: number) {
  if (!task || task.id !== focused || draft !== '' || attachments !== 0) return
  const row = task.turns.find(t => t.id === turnId)
  if (row?.phase === 'failed' && row.error === 'firstRequestSize' && !row.workflow && row.steps === 0)
    return row.input
}

// Same inbound body ceiling as the local SDK bridge. Model context is a
// separate token constraint and can be smaller. This is never an output cap.
export const sdkRequestBytes = 6 * 1024 * 1024

function entry(t: Turn) {
  const drafts = t.drafts.map(d => ({ name: d.name, content: d.body }))
  return JSON.stringify({
    question: t.input,
    ...(!t.answer.trim() && drafts.length
      ? { answer: { documents: drafts } }
      : { answer: t.answer, drafts })
  })
}

// These are the old AG projection limits, not DSH defaults. Never use them
// to cut an answer, splice JSON, or expand a send without an explicit choice.
export function historyScope(turns: readonly Turn[]) {
  const done = turns.filter(t => t.phase === 'done')
  const latest = done.at(-1)
  if (!latest) return
  const entries: string[] = []
  let room = 24000 - 2
  for (const t of done.slice(-6).reverse()) {
    if (t.input.length > 3000 || t.answer.length > 6000 || t.drafts.some(d => d.body.length > 3000)) break
    const row = entry(t)
    const size = row.length + Number(entries.length > 0)
    if (size > room) break
    entries.unshift(row)
    room -= size
  }
  return { latest, count: entries.length, total: done.length, recent: '[' + entries.join(',') + ']' }
}

export type HistoryRoute = { wallet: number; model: string }

// A necessary condition only. The SDK adds the current message, prompt,
// attachments and schema, all of which are counted at the actual bridge.
export function lastFitsAlone(t: Turn) {
  if (t.answer.length >= sdkRequestBytes) return false
  const last = '[' + entry(t) + ']'
  return last.length < sdkRequestBytes &&
    new TextEncoder().encode(JSON.stringify(last)).byteLength < sdkRequestBytes
}

export function taskHistory(turns: readonly Turn[], choice?: TaskHistoryChoice, target?: HistoryRoute) {
  const scope = historyScope(turns)
  if (choice === undefined) {
    if (!scope) return ''
    if (scope.count) return scope.recent
    throw new Problem('historyChoice')
  }
  if (!choice || !scope || !target || choice.turn !== scope.latest.id ||
      choice.wallet !== target.wallet || choice.model !== target.model) throw new Problem('historyChoice')
  if (choice.use === 'none') return ''
  if (choice.use !== 'last') throw new Problem('historyChoice')
  if (!lastFitsAlone(scope.latest)) throw new Problem('requestSize')
  return '[' + entry(scope.latest) + ']'
}
