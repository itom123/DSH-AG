import { englishUI } from './i18n.ts'
import type { GraphAccess } from './shared.ts'
import { icon, iconGrid, iconMiter } from '../assets/icons.ts'

// One presentation contract for macOS and Windows. Only the native font
// stack, accent, focus ring and elevation/shadow may vary by platform.
// An ordered display key is never an authorization or a list of capabilities.
// The host supplies the actual options, descriptions and risk gates.
function mode(name: string, label: { en: string; zh: string }) {
  const { id, d, f } = icon(name)
  return { vi: id, ...label, path: d, solid: f }
}
// The suite calls the Workspace Write drawing "write". Keep the actual AG key,
// menu order and DSH preset mapping independent.
export const approvalModes = {
  read: mode('read', { en: 'Read Only', zh: '仅可查看' }),
  workspace: mode('write', { en: 'Workspace Write', zh: '工作区内修改' }),
  ask: mode('ask', { en: 'Always ask', zh: '每次询问' }),
  full: mode('full', { en: 'Full access', zh: '完全权限' }),
  auto: mode('auto', { en: 'Auto review', zh: '自动审查' })
} satisfies Record<GraphAccess, ReturnType<typeof mode>>
export const approvalOrder = Object.keys(approvalModes) as GraphAccess[]
export function approvalLabel(mode: GraphAccess) {
  return approvalModes[mode][englishUI() ? 'en' : 'zh']
}
export const approvalIcon = {
  viewBox: `0 0 ${iconGrid} ${iconGrid}`,
  width: 16,
  height: 16,
  fill: 'none',
  stroke: 'currentColor',
  'aria-hidden': 'true',
  focusable: 'false'
} as const
export const approvalWeight = icon('read').stroke
export const approvalMiter = iconMiter
