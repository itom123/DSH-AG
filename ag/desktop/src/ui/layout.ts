export type Side = 'rail' | 'inspector'
export type Sizes = Record<Side, number>
export const sizeKey = 'ag.workspace.widths.v1'
export const defaults: Sizes = { rail: 256, inspector: 320 }
export const minimum: Sizes = { rail: 224, inspector: 256 }
const maximum: Sizes = { rail: 430, inspector: 560 }
export const minReading = 440
export const compactWidth = 960

export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, Math.round(n)))
}

export function readSizes(raw: string | null): Sizes {
  try {
    const input = JSON.parse(raw ?? '{}')
    const value = (side: Side) =>
      Number.isFinite(input?.[side]) ? clamp(input[side], minimum[side], maximum[side]) : defaults[side]
    return { rail: value('rail'), inspector: value('inspector') }
  } catch {
    return { ...defaults }
  }
}

// Window constraints are transient. Never write them back as user preferences.
// In narrow mode the two panes are mutually exclusive drawers.
export function fit(
  width: number,
  preferred: Sizes,
  hasRail: boolean,
  hasInspector: boolean,
  priority: Side = 'rail'
) {
  const overlay = width < compactWidth
  const budget = Math.floor(width) - (overlay ? 56 : minReading)
  const both = hasRail && hasInspector && !overlay
  const max = {
    rail: Math.max(minimum.rail, Math.min(maximum.rail, budget - (both ? minimum.inspector : 0))),
    inspector: Math.max(minimum.inspector, Math.min(maximum.inspector, budget - (both ? minimum.rail : 0)))
  }
  const shown = {
    rail: clamp(preferred.rail, minimum.rail, max.rail),
    inspector: clamp(preferred.inspector, minimum.inspector, max.inspector)
  }
  // At the reading limit the pane being adjusted wins the available slack.
  // Leave the other pane's preferred width intact for wider windows.
  if (both && shown.rail + shown.inspector > budget) {
    const other = priority === 'rail' ? 'inspector' : 'rail'
    shown[other] = budget - shown[priority]
  }
  return { width: shown, max }
}

export function resizedByKey(side: Side, key: string, current: number, max: number, coarse = false) {
  const delta = (coarse ? 32 : 8) * (side === 'rail' ? 1 : -1)
  if (key === 'Home') return minimum[side]
  if (key === 'End') return max
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    return clamp(current + (key === 'ArrowLeft' ? -delta : delta), minimum[side], max)
  }
}
