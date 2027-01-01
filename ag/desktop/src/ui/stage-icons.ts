import { Check, Clock, ErrorOctagon, Minus, Square } from './glyphs.ts'

// One drawing for each state of a step, in the run log and on the canvas.
// Each has its own silhouette, so the state survives a monochrome palette.
export const stageIcons = {
  waiting: Clock,
  done: Check,
  stopped: Square,
  failed: ErrorOctagon,
  skipped: Minus
}
