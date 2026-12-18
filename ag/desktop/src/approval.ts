import { englishUI } from './i18n.ts'
import type { GraphAccess } from './shared.ts'
import { strikeGrid, strikeIcon, strikeMiter } from '../assets/strike.ts'

// One presentation contract for macOS and Windows. Only the native font
// stack, accent, focus ring and elevation/shadow may vary by platform.
// An ordered display key is never an authorization or a list of capabilities.
// The host supplies the actual options, descriptions and risk gates.
function mode(name: string) {
  const { id, en, zh, d, f } = strikeIcon(name)
  return { vi: id, en, zh, path: d, solid: f }
}
// VI-00541–545. The catalogue calls the Workspace Write drawing "write".
// Keep the actual AG key, menu order and DSH preset mapping independent.
export const approvalModes = {
  read: mode('read'),
  workspace: mode('write'),
  ask: mode('ask'),
  full: mode('full'),
  auto: mode('auto')
} satisfies Record<GraphAccess, ReturnType<typeof mode>>
export const approvalOrder = Object.keys(approvalModes) as GraphAccess[]
export function approvalLabel(mode: GraphAccess) {
  return approvalModes[mode][englishUI() ? 'en' : 'zh']
}
export const approvalIcon = {
  viewBox: `0 0 ${strikeGrid} ${strikeGrid}`,
  width: strikeGrid,
  height: strikeGrid,
  fill: 'none',
  stroke: 'currentColor',
  'aria-hidden': 'true',
  focusable: 'false'
} as const
// The permission family retains its independently measured QA stroke.
export const approvalWeight = 1.8
export const approvalMiter = strikeMiter
