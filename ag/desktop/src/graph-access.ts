import { tr } from './i18n.ts'
import type { ModelPermissions } from './graph-models.ts'
import { Problem, type CommandGraph, type GraphAccess, type WorkflowTrace } from './shared.ts'

type TeamState = {
  available: boolean
  writable: boolean
  dirty: boolean
  invalid: boolean
  saving: boolean
  failed: boolean
  depth: string
  capacity: string
}
export type TeamLimits = {
  models?: ModelPermissions
  status: () => TeamState
  watch: (cb: () => void) => () => void
  edit: (key: 'depth' | 'capacity', text: string) => void
  discard: () => void
  save: () => Promise<boolean>
}
export const requestCaps = [4, 8, 16, 32] as const
export const defaultCap = requestCaps[0]
export function isRequestCap(cap: unknown): cap is (typeof requestCaps)[number] {
  return requestCaps.some(n => n === cap)
}
// Names are the installed Harness presets. Never store an approval token in
// a diagram. Every invocation resolves the live parent again before starting.
export const graphModes = {
  read: {
    preset: 'read-only',
    get name() {
      return tr('只读')
    },
    get detail() {
      return tr('写入前需批准。')
    }
  },
  workspace: {
    preset: 'workspace-write',
    get name() {
      return tr('工作区内修改')
    },
    get detail() {
      return tr('写入工作区外需批准。')
    }
  },
  ask: {
    preset: 'always-ask',
    get name() {
      return tr('每次询问')
    },
    get detail() {
      return tr('逐次确认工具操作。')
    }
  },
  auto: {
    preset: 'auto',
    get name() {
      return tr('自动审查')
    },
    get detail() {
      return tr('由模型审查，会占用请求和额度。')
    }
  },
  full: {
    preset: 'danger-full-access',
    get name() {
      return tr('完全访问')
    },
    get detail() {
      return tr('直接执行，可修改工作区外文件。')
    }
  }
} as const
export function knownAccess(value: unknown): value is GraphAccess {
  return typeof value === 'string' && Object.hasOwn(graphModes, value)
}
export function modeFor(preset: unknown) {
  return (Object.keys(graphModes) as GraphAccess[]).find(key => graphModes[key].preset === preset)
}
// Derive the directory from the frozen plan. The history view can inspect
// it without retaining a separate copy of the list for every stage.
export function plannedModels(flow: WorkflowTrace) {
  const directory = new Map<number, Set<string>>()
  for (const stage of flow.stages) {
    if (!stage.wallet) continue
    const group = directory.get(stage.wallet) ?? new Set<string>()
    group.add(stage.model)
    directory.set(stage.wallet, group)
  }
  return directory
}
// Only the live graph can widen the scope. Historical metadata is never a grant.
export function delegatedModels(graph: CommandGraph, flow: WorkflowTrace) {
  const directory = graph.groupDelegation === true ? plannedModels(flow) : undefined
  return (wallet: number | undefined, model: string) =>
    wallet && directory?.has(wallet) ? [...directory.get(wallet)!] : [model]
}
export function graphScope(graph: CommandGraph, parent: unknown, options: unknown) {
  if (graph.access !== undefined && !knownAccess(graph.access)) throw new Problem('graphAccess')
  const selected = graph.access && graphModes[graph.access]
  if (selected && (!Array.isArray(options) || !options.includes(selected.preset)))
    throw new Problem('graphAccess')
  const inherited = modeFor(parent)
  const access = graph.access ?? inherited
  const changed = !!selected && selected.preset !== parent
  const restricted = graph.nodes.filter(n => n.inputOnly).length
  const description = access ? graphModes[access] : undefined
  const summary = [
    tr('本轮全图和子智能体 · ') + (description?.name ?? tr('跟随会话')),
    description?.detail,
    access === 'full' ? tr('以当前系统用户权限运行，不再逐项询问。') : undefined,
    graph.groupDelegation ? tr('子智能体可使用图中同一分组内的模型。') : undefined,
    tr('每步最多 ') + (graph.stepLimit ?? defaultCap) + tr(' 次请求，含子智能体和自动审查。'),
    restricted > 0 ? restricted + tr(' 个步骤已禁用工具。', restricted) : undefined,
    changed ? tr('仅此次执行，结束后仍沿用原会话权限。') : undefined
  ]
    .filter(Boolean)
    .join('\n')
  return { changed, access, summary, preset: selected?.preset ?? parent }
}
