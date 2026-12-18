import { arrange, checkedGraph, indexGraph, ordered, nodeLimit, edgeLimit } from '../commands.ts'
import type { WorkflowTrace, Wallet, CommandGraph } from '../shared.ts'

export type Stage = WorkflowTrace['stages'][number]
export type StatusMap = ReadonlyMap<string, Stage['state']>

// Only use the actual turn's frozen topology. Session layouts, current group
// permissions, memory and the runtime are deliberately not consulted here.
export function executionMap(flow: WorkflowTrace) {
  if (flow.profile !== 'graph' || !flow.stages.length || flow.stages.length > nodeLimit) return
  const groups = new Map<number, Wallet>()
  const raw: CommandGraph = { nodes: [], links: [], ...(flow.outputs ? { separate: true } : {}) }
  const placed = flow.stages.every(s => !!s.layout)
  const rows = flow.stages.slice()
  if (placed) rows.sort((a, b) => a.layout!.order - b.layout!.order)
  for (const [i, s] of rows.entries()) {
    if (!s.id || !s.wallet || !s.walletName || !Array.isArray(s.from)) return
    if (placed && s.layout!.order !== i) return
    if (s.from.length + raw.links.length > edgeLimit) return
    groups.set(s.wallet, { groupId: s.wallet, group: s.walletName })
    raw.nodes.push({
      id: s.id,
      x: s.layout?.x ?? 0,
      y: s.layout?.y ?? 0,
      box: s.layout?.box,
      label: s.label,
      ...(s.inputOnly ? { inputOnly: true as const } : {}),
      wallet: s.wallet,
      model: s.model,
      instruction: s.instruction ?? ''
    })
    for (const from of s.from) raw.links.push({ from, to: s.id })
  }
  const wallets = [...groups.values()]
  try {
    const graph = checkedGraph(raw, wallets)
    if (!placed) arrange(graph)
    const index = indexGraph(graph)
    if (placed) ordered(graph, index)
    return { graph, index, wallets }
  } catch {
    // If an old record cannot be projected the original list stays available.
    return
  }
}

export function currentStage(stages: Stage[]) {
  return (
    stages.find(s => s.state === 'failed') ??
    stages.find(s => s.state === 'active') ??
    stages.find(s => s.state === 'stopped') ??
    stages.find(s => s.state === 'waiting') ??
    stages.findLast(s => s.state === 'done') ??
    stages[0]
  )
}
