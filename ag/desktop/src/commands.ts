import { tr } from './i18n.ts'
import { knownAccess, isRequestCap } from './graph-access.ts'
import { requestLimit } from './workspace.ts'
import { isEffort } from './capabilities.ts'
import { Problem, type CommandGraph, type CommandNode, type Wallet, type WorkflowTrace } from './shared.ts'

// User-authored flow data, never executable code. The order of the cards on
// screen is independent from the dependency order established by their edges.
export const templateLimit = 40
export const nodeLimit = 512
export const edgeLimit = 4096
export const extent = 262144
export const cardWidth = 224
export const cardHeight = 116
const validID = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,48}$/.test(value)
const plain = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !value.includes('\0')

export function checkedDelegates(routes: CommandGraph['delegateRoutes'], wallets: Wallet[]) {
  if (routes === undefined) return []
  if (!Array.isArray(routes) || routes.length > nodeLimit) throw new Problem('graph')
  const seen = new Set<string>()
  return Array.from(routes, route => {
    if (
      !route || typeof route !== 'object' || Array.isArray(route) ||
      Object.keys(route).some(key => key !== 'wallet' && key !== 'model') ||
      !Number.isSafeInteger(route.wallet) || route.wallet <= 0 ||
      typeof route.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,159}$/.test(route.model)
    )
      throw new Problem('graph')
    const { wallet, model } = route
    if (!wallets.some(w => w.groupId === wallet)) throw new Problem('noGroup')
    const key = JSON.stringify([wallet, model])
    if (seen.has(key)) throw new Problem('graph')
    seen.add(key)
    return { wallet, model }
  })
}

export function checkedGraph(value: CommandGraph, wallets: Wallet[]): CommandGraph {
  if (
    !value ||
    (value.groupDelegation !== undefined && value.groupDelegation !== true) ||
    (value.stepLimit !== undefined && !isRequestCap(value.stepLimit)) ||
    (value.access !== undefined && !knownAccess(value.access)) ||
    (value.separate !== undefined && value.separate !== true) ||
    !Array.isArray(value.nodes) ||
    !Array.isArray(value.links) ||
    value.nodes.length > nodeLimit ||
    value.links.length > edgeLimit
  )
    throw new Problem('graph')
  const delegateRoutes = checkedDelegates(value.delegateRoutes, wallets)
  const ids = new Set<string>()
  const nodes = value.nodes.map((n: CommandNode) => {
    if (
      !n ||
      !validID(n.id) ||
      ids.has(n.id) ||
      (n.inputOnly !== undefined && n.inputOnly !== true) ||
      !plain(n.label, 48) ||
      (n.box !== undefined && (!plain(n.box, 48) || /[\r\n]/.test(n.box))) ||
      !plain(n.instruction, 2400) ||
      (n.effort !== undefined && !isEffort(n.effort)) ||
      !plain(n.model, 160) ||
      ![n.x, n.y].every(p => Number.isFinite(p) && Math.abs(p) <= extent)
    )
      throw new Problem('graph')
    if (!wallets.some(w => w.groupId === n.wallet)) throw new Problem('noGroup')
    ids.add(n.id)
    return {
      id: n.id,
      label: n.label.trim(),
      ...(n.inputOnly ? { inputOnly: true as const } : {}),
      ...(n.box?.trim() ? { box: n.box.trim() } : {}),
      instruction: n.instruction.trim(),
      wallet: n.wallet,
      ...(n.effort ? { effort: n.effort } : {}),
      model: n.model,
      x: Math.round(n.x),
      y: Math.round(n.y)
    }
  })
  const edges = new Set<string>()
  const links = value.links.map(edge => {
    if (!edge || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) throw new Problem('graph')
    const key = edge.from + ':' + edge.to
    if (edges.has(key)) throw new Problem('graph')
    edges.add(key)
    return { from: edge.from, to: edge.to }
  })
  return {
    nodes,
    links,
    ...(value.groupDelegation ? { groupDelegation: true as const } : {}),
    ...(delegateRoutes.length ? { delegateRoutes } : {}),
    ...(value.stepLimit ? { stepLimit: value.stepLimit } : {}),
    ...(value.access ? { access: value.access } : {}),
    ...(value.separate ? { separate: true as const } : {})
  }
}

// Shared indexes keep planning and the interactive dependency editor linear
// in the size of the diagram. Never recursively walk an untrusted graph.
export function indexGraph(g: CommandGraph) {
  const nodes = new Map(g.nodes.map(n => [n.id, n]))
  const prior = new Map<string, string[]>(),
    next = new Map<string, string[]>()
  const order = new Map<string, number>()
  if (nodes.size !== g.nodes.length) throw new Problem('graph')
  g.nodes.forEach((n, i) => {
    prior.set(n.id, [])
    next.set(n.id, [])
    order.set(n.id, i)
  })
  for (const edge of g.links) {
    const out = next.get(edge.from),
      incoming = prior.get(edge.to)
    if (!out || !incoming) throw new Problem('graph')
    out.push(edge.to)
    incoming.push(edge.from)
  }
  return { nodes, prior, next, order }
}
export type NetworkIndex = ReturnType<typeof indexGraph>
export function reachable(source: string, adjacency: Map<string, string[]>) {
  const visited = new Set([source]),
    pending = [source]
  while (pending.length) {
    const id = pending.pop()!
    for (const other of adjacency.get(id) ?? [])
      if (!visited.has(other)) {
        visited.add(other)
        pending.push(other)
      }
  }
  return visited
}
export function blockedLinks(index: NetworkIndex, id: string, incoming = false) {
  const avoid = reachable(id, incoming ? index.next : index.prior)
  for (const other of (incoming ? index.prior : index.next).get(id) ?? []) avoid.add(other)
  return avoid
}
export function dependencies(graph: CommandGraph, id: string) {
  return graph.links.filter(e => e.to === id).map(e => e.from)
}
export function terminals(g: CommandGraph) {
  const out = new Set(g.links.map(e => e.from))
  return g.nodes.filter(n => !out.has(n.id))
}
export function ordered(g: CommandGraph, index = indexGraph(g)) {
  const ranks: CommandNode[][] = []
  const counts = new Map(g.nodes.map(n => [n.id, index.prior.get(n.id)!.length]))
  let ready = g.nodes.filter(n => counts.get(n.id) === 0),
    seen = 0
  while (ready.length) {
    const next: CommandNode[] = []
    ranks.push(ready)
    seen += ready.length
    for (const node of ready) {
      for (const dest of index.next.get(node.id)!) {
        const left = counts.get(dest)! - 1
        counts.set(dest, left)
        if (!left) next.push(index.nodes.get(dest)!)
      }
    }
    ready = next.sort((a, b) => index.order.get(a.id)! - index.order.get(b.id)!)
  }
  if (seen !== g.nodes.length) throw new Problem('graph')
  return ranks
}
export function canLink(g: CommandGraph, from: string, to: string) {
  if (from === to || g.links.length >= edgeLimit) return false
  try {
    const index = indexGraph(g)
    if (!index.nodes.has(from) || !index.nodes.has(to) || blockedLinks(index, from).has(to)) return false
    ordered(g, index)
    return true
  } catch {
    return false
  }
}

export const grid = 16
export function snap(value: number) {
  return Math.round(value / grid) * grid
}
export function bounds(nodes: CommandNode[]) {
  if (!nodes.length) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }
  const left = Math.min(...nodes.map(n => n.x)),
    right = Math.max(...nodes.map(n => n.x)) + cardWidth
  const top = Math.min(...nodes.map(n => n.y)),
    bottom = Math.max(...nodes.map(n => n.y)) + cardHeight
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}
export function boxes(g: CommandGraph) {
  const members = new Map<string, CommandNode[]>()
  for (const n of g.nodes)
    if (n.box) {
      if (!members.has(n.box)) members.set(n.box, [])
      members.get(n.box)!.push(n)
    }
  return Array.from(members, ([name, nodes]) => {
    const r = bounds(nodes)
    return { name, nodes, x: r.left - 24, y: r.top - 52, width: r.width + 48, height: r.height + 76 }
  })
}

// Arrange each named box in its own horizontal band. Neighbour ordering
// uses the barycentre of already positioned inputs, never the visual order
// to decide which wallet runs or which answers are sent downstream.
export function arrange(g: CommandGraph) {
  const index = indexGraph(g),
    ranks = ordered(g, index)
  const lanes = Array.from(new Set(g.nodes.map(n => n.box ?? '')))
  const layers = ranks.map(rank => {
    const cells = new Map<string, CommandNode[]>()
    for (const node of rank) {
      const label = node.box ?? ''
      if (!cells.has(label)) cells.set(label, [])
      cells.get(label)!.push(node)
    }
    return cells
  })
  const lane = new Map<string, { start: number; slots: number }>()
  let start = 64
  for (const label of lanes) {
    const slots = Math.max(...layers.map(row => row.get(label)?.length ?? 0))
    lane.set(label, { start, slots })
    start += slots * 192 + 48
  }
  for (const [i, cells] of layers.entries()) {
    for (const [label, rows] of cells) {
      const { start, slots } = lane.get(label)!
      const order = new Map(
        rows.map(n => {
          const ids = index.prior.get(n.id)!
          return [n.id, ids.reduce((y, id) => y + index.nodes.get(id)!.y, 0) / Math.max(1, ids.length)]
        })
      )
      rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
      rows.forEach((node, j) => {
        node.x = 48 + i * 336
        node.y =
          !label && cells.size === 1 && rows.length === 1 && index.prior.get(node.id)!.length
            ? snap(order.get(node.id)!)
            : start + (j + (slots - rows.length) / 2) * 192
      })
    }
  }
}

export const referenceLimit = 48000

// Account for the exact JSON envelope before making a request. Hints reduce
// the risk of overlong fan-in, but unknown model output is never truncated.
export function referencePlan(flow: WorkflowTrace) {
  const index = new Map(flow.stages.map(row => [row.id!, row]))
  const free = new Map<string, number>(),
    hints = new Map<string, number>()
  let widest = 0,
    step = '',
    average = 0,
    impossible = false
  for (const row of flow.stages) {
    const inputs = row.from ?? []
    if (!inputs.length) continue
    const base = JSON.stringify(inputs.map(id => ({ stage: index.get(id)?.label, answer: '' }))).length
    const room = referenceLimit - base
    free.set(row.id!, room)
    if (room < inputs.length) impossible = true
    if (inputs.length > widest) {
      widest = inputs.length
      step = row.label
      average = Math.max(0, Math.floor(room / inputs.length))
    }
    if (inputs.length >= 4) {
      const hint = Math.max(1, Math.floor((room * 0.8) / inputs.length))
      for (const id of inputs) hints.set(id, Math.min(hints.get(id) ?? 12000, hint))
    }
  }
  return { index, free, hints, widest, step, average, impossible }
}

export const reviewThreshold = 8
function countRequests(flow: WorkflowTrace, limit: (final: boolean) => number) {
  const wallets = new Map<number, { wallet: number; name: string; requests: number }>()
  const last = flow.outputs ? undefined : flow.stages.at(-1)
  for (const row of flow.stages) {
    if (!row.wallet) continue
    const w = wallets.get(row.wallet) ?? { wallet: row.wallet, name: row.walletName ?? '', requests: 0 }
    w.requests += limit(row === last)
    wallets.set(row.wallet, w)
  }
  const rows = Array.from(wallets.values())
  return { rows, total: rows.reduce((n, r) => n + r.requests, 0) }
}

// Studio supports the requested delegation budget. A saved Studio layout
// does not grant the SDK additional calls or the use of subagents.
export function budget(flow: WorkflowTrace, document: boolean, tools = false) {
  const perStep = flow.stepLimit ?? requestLimit('graph', tools, false, false)
  return countRequests(flow, final => perStep + Number(document && final))
}

export function sdkStepLimit(flow: WorkflowTrace, tools: boolean, final: boolean, document: boolean) {
  const available = requestLimit('graph', tools, final, document)
  return flow.stepLimit === undefined ? available : Math.min(flow.stepLimit, available)
}

export function sdkGraphBudget(flow: WorkflowTrace, document: boolean, tools: boolean) {
  const quote = countRequests(flow, final => sdkStepLimit(flow, tools, final, document))
  // Keep the review gate for a previously reviewable template even when
  // its effective ceiling is smaller. Only the effective count is approved.
  const requiresReview = quote.total > reviewThreshold || budget(flow, document, tools).total > reviewThreshold
  return { ...quote, requiresReview }
}

export function checkSdkReview(flow: WorkflowTrace, document: boolean, tools: boolean, confirmed?: number) {
  const quote = sdkGraphBudget(flow, document, tools)
  if ((quote.requiresReview || confirmed !== undefined) && confirmed !== quote.total) throw new Problem('workflow')
}

export function commandPlan(g: CommandGraph, wallets: Wallet[]): WorkflowTrace {
  const graph = checkedGraph(g, wallets)
  const exits = terminals(graph)
  if (!graph.nodes.length || (!graph.separate && exits.length !== 1)) throw new Problem('graph')
  const index = indexGraph(graph)
  const stages = ordered(graph, index)
    .flat()
    .map(n => {
      if (!n.label || !n.instruction) throw new Problem('workflow')
      if (!n.model) throw new Problem('model')
      return {
        id: n.id,
        from: index.prior.get(n.id)!,
        layout: { x: n.x, y: n.y, order: index.order.get(n.id)!, ...(n.box ? { box: n.box } : {}) },
        label: n.label,
        instruction: n.instruction,
        ...(n.inputOnly ? { inputOnly: true as const } : {}),
        model: n.model,
        ...(n.effort ? { effort: n.effort } : {}),
        wallet: n.wallet,
        walletName: wallets.find(w => w.groupId === n.wallet)!.group,
        steps: 0,
        state: 'waiting' as const
      }
    })
  return {
    profile: 'graph',
    stages,
    ...(graph.stepLimit ? { stepLimit: graph.stepLimit } : {}),
    ...(graph.access ? { access: graph.access } : {}),
    ...(exits.length > 1 ? { outputs: exits.map(n => n.id) } : {})
  }
}

export function newCommand(wallet: number, model: string, index: number): CommandNode {
  return {
    id: crypto.randomUUID(),
    wallet,
    model,
    x: 48 + index * 32,
    y: 64 + index * 48,
    label: tr('步骤 ') + (index + 1),
    instruction: ''
  }
}
export function exampleGraph(
  wallet: number,
  models: string[],
  mode: 'review' | 'compare' | 'blank' | 'project' | 'symphony'
): CommandGraph {
  const graph: CommandGraph = { nodes: [], links: [] }
  if (mode === 'blank') return graph
  const make = (label: string, instruction: string, index: number) => {
    const node = {
      ...newCommand(wallet, models[index] ?? models[0] ?? '', graph.nodes.length),
      label,
      instruction
    }
    graph.nodes.push(node)
    return node
  }
  if (mode === 'symphony') {
    // Use only explicit catalogue ids. One example per available family,
    // retaining the user's chosen model for the final decision.
    const family = (id: string) =>
      id.toLowerCase().match(/(?:claude|gpt|kimi|deepseek|jev|gemini|qwen|glm|grok)/)?.[0] ??
      id.toLowerCase().split(/[-.:/]/)[0]
    const distinct = new Map<string, number>()
    const rank = (id: string) =>
      /haiku|flash|mini|luna|lite/i.test(id) ? 0 : /pro|opus|max/i.test(id) ? 2 : 1
    for (let i = 1; i < models.length; i++) {
      const f = family(models[i]),
        prior = distinct.get(f)
      if (f === family(models[0])) continue
      if (prior === undefined || rank(models[i]) < rank(models[prior])) distinct.set(f, i)
    }
    const picks = Array.from(distinct.values()).slice(0, 5)
    if (!picks.length) picks.push(...(models.length > 1 ? [1] : [0]))
    if (picks.length === 1) picks.push(models.length > 2 && picks[0] !== 2 ? 2 : 0)
    const roles = [
      [tr('证据'), tr('梳理任务材料，标出可以核实的事实、依据和缺口。')],
      [tr('方案'), tr('独立拟定一个能实际执行的方案，说明关键选择。')],
      [tr('复核'), tr('给出可能推翻结论的反例，核对约束和风险。')],
      [tr('替代路径'), tr('独立设计可比较的替代办法，说明代价与适用条件。')],
      [tr('验收'), tr('提出最小的验证步骤和成功判据。')]
    ]
    const sources = picks.map((index, i) => {
      const n = make(roles[i][0], roles[i][1], index)
      n.box = tr('独立分析')
      return n
    })
    const final = make(
      tr('综合交付'),
      tr('对照用户要求，交叉核验各路材料并解决分歧。给出完整的交付结果，注明尚待证实之处。'),
      0
    )
    graph.links = sources.map(n => ({ from: n.id, to: final.id }))
    arrange(graph)
    return graph
  }
  if (mode === 'project') {
    const work = [
      [
        tr('需求'),
        tr('梳理目标'),
        tr('列出已知要求和目标，标记暂未确定的内容。'),
        tr('检查假设'),
        tr('审查上一步的假设，列出影响范围和验证办法。'),
        tr('定义验收'),
        tr('提出能在交付时判定是否完成的标准。')
      ],
      [
        tr('执行'),
        tr('拆分工作'),
        tr('列出关键工作及先后顺序。'),
        tr('核对资源'),
        tr('根据工作清单，标出所需人力和资料。不要虚构成本。'),
        tr('安排节奏'),
        tr('提出阶段和依赖关系，注明尚需协调的地方。')
      ],
      [
        tr('风险'),
        tr('识别风险'),
        tr('识别项目中的主要风险和可能遗漏的人群。'),
        tr('反向质询'),
        tr('提出最有力的反对理由，并区分事实与推测。'),
        tr('准备备选'),
        tr('给出备选方案及启用条件。')
      ]
    ]
    const branches = work.map(([box, ...parts], i) => {
      const branch: CommandNode[] = []
      for (let j = 0; j < 3; j++) {
        const n: CommandNode = make(parts[2 * j], parts[2 * j + 1], i)
        n.box = box
        if (j) graph.links.push({ from: branch[j - 1].id, to: n.id })
        branch.push(n)
      }
      return branch
    })
    graph.links.push(
      { from: branches[0][0].id, to: branches[1][1].id },
      { from: branches[1][0].id, to: branches[2][1].id },
      { from: branches[2][1].id, to: branches[1][2].id }
    )
    const final = make(
      tr('项目决策'),
      tr('综合验收标准、执行安排与应变预案，形成一份可交付的项目建议，列明未决事项。'),
      0
    )
    for (const b of branches) graph.links.push({ from: b[2].id, to: final.id })
    arrange(graph)
    return graph
  }
  const compare = mode === 'compare'
  const a = make(
    compare ? tr('方案 A') : tr('起草'),
    compare
      ? tr('根据给定资料，提出直接可行的方案，说明主要约束。')
      : tr('围绕当前要求起草答案，注明仍缺少哪些信息。'),
    1
  )
  const b = compare ? make(tr('方案 B'), tr('另选一种做法，说明适用条件、收益和风险。'), 2) : undefined
  const out = make(
    tr('核对与定稿'),
    compare
      ? tr('核对前面两份方案，结合原始要求作比较并给出结论。')
      : tr('根据原始要求核对草稿，修正错误，给出完整结果。'),
    0
  )
  graph.links = [{ from: a.id, to: out.id }, ...(b ? [{ from: b.id, to: out.id }] : [])]
  arrange(graph)
  return graph
}
