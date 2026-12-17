import { tr } from './i18n.ts'
import { modelOptions } from './model-options.ts'
import { commandPlan, exampleGraph } from './commands.ts'
import { selectProfile, profileNames } from './workflow.ts'
import { Problem, type Wallet, type GraphTemplate, type Model } from './shared.ts'

// '/ag-auto' is opt-in. Only the current user text is classified. Neither
// memory, tool output, attachments nor a model response can choose a route.
export type Routes = Partial<Record<'review' | 'compare', string>>

export function checkedRoutes(value: unknown, templates: GraphTemplate[], wallets: Wallet[]): Routes {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Problem('invalid')
  const next: Routes = {}
  for (const [kind, id] of Object.entries(value)) {
    if ((kind !== 'review' && kind !== 'compare') || typeof id !== 'string') throw new Problem('invalid')
    if (!id) continue
    const match = templates.find(t => t.id === id)
    if (!match) throw new Problem('routeMissing')
    commandPlan(match.graph, wallets)
    next[kind] = id
  }
  return next
}

export function automaticPlan(
  input: string,
  routes: Routes,
  templates: GraphTemplate[],
  group: number,
  current: string,
  models: Model[],
  images: boolean
) {
  const kind = selectProfile('auto', input)
  const label = profileNames[kind]
  const id = routes[kind]
  if (id) {
    const match = templates.find(t => t.id === id)
    if (!match) throw new Problem('routeMissing')
    return { kind, label, source: match.name, graph: structuredClone(match.graph) }
  }
  // Keep the selected model as editor. Choose analysis roles only from the
  // same current AG group. Show each choice before any request is sent.
  const compatible = modelOptions(models, 'graph').options
  const selected = compatible.find(m => m.id === current)
  if (!selected) throw new Problem('model')
  if (images && !selected.images) throw new Problem('image')
  const ids = compatible
    .filter(m => m.id !== current && (!images || m.images))
    .map(m => m.id)
  const family = (id: string) =>
    id.toLowerCase().match(/claude|gpt|kimi|deepseek|jev|gemini|qwen|glm|grok/)?.[0] ??
    id.toLowerCase().split(/[-.:/]/)[0]
  const chosen = [current]
  const known = new Set([family(current)])
  for (const id of ids) {
    if (known.has(family(id))) continue
    known.add(family(id))
    chosen.push(id)
  }
  const graph = exampleGraph(group, [...chosen, ...ids.filter(id => !chosen.includes(id))], kind)
  return { kind, label, source: tr('当前分组'), graph }
}
