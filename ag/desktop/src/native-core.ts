import { Problem } from './shared.ts'

// Retired product operations stay rejected even for stale renderers. Storage
// schemas are intentionally unchanged: historical Graph bytes remain inert.
const retired = new Set([
  'save',
  'template',
  'removeTemplate',
  'setRoutes',
  'trace',
  'session',
  'stop',
  'memory'
])
export function requireNativeOperation(operation: string) {
  if (retired.has(operation)) throw new Problem('invalid')
}
export function requireNativeAction(action: { type: string; graph?: unknown; workflow?: unknown }) {
  if (
    ['graph', 'storeTemplate', 'removeTemplate'].includes(action.type) ||
    (action.type === 'run' && (action.graph !== undefined || action.workflow !== undefined))
  )
    throw new Problem('invalid')
}
export function requireNativeImage(data: Record<string, unknown>) {
  if (
    !['chat', 'subagent'].includes(String(data.requester)) ||
    ['graphSession', 'graphCommand', 'graphStage'].some(key => data[key] !== undefined)
  )
    throw new Problem('invalid')
}
