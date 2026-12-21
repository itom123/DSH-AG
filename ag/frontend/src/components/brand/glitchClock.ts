import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/**
 * One clock for every AG mark on the page (owner, 6 December 2026: an animated AG logo that glitches like a looping
 * GIF, blinking into ASCII ~!@#$%^ signs and shifting back, in the sidebar and throughout). Marks and wordmarks read
 * the same frame, so they glitch together.
 *
 * A burst runs every 4–7 s and is a fixed list of frames, like a GIF:
 *   slice   — horizontal bands of the glyphs shift, with teal and coral channel ghosts;
 *   invert  — one blink with ink and paper swapped;
 *   ascii   — the glyphs become ASCII signs, re-drawn on every frame;
 *   rest    — the mark itself.
 * Reduced motion and a hidden tab show the mark at rest.
 */
export type GlitchPhase = 'rest' | 'slice' | 'slice-back' | 'invert' | 'ascii'
export const GLITCH_SIGNS = '~!@#$%^'
const FRAMES: Array<{ phase: GlitchPhase; ms: number }> = [
  { phase: 'slice', ms: 70 },
  { phase: 'invert', ms: 50 },
  { phase: 'ascii', ms: 70 },
  { phase: 'ascii', ms: 70 },
  { phase: 'ascii', ms: 70 },
  { phase: 'ascii', ms: 70 },
  { phase: 'slice-back', ms: 70 },
  { phase: 'ascii', ms: 60 },
  { phase: 'slice', ms: 60 },
]
const REST_MIN_MS = 4000
const REST_SPREAD_MS = 3000

export interface GlitchFrame { phase: GlitchPhase; tick: number }
const frame = ref<GlitchFrame>({ phase: 'rest', tick: 0 })
let users = 0
let timer: ReturnType<typeof setTimeout> | undefined

function quiet(): boolean {
  if (typeof window === 'undefined') return true
  if (document.hidden) return true
  return (
    typeof window.matchMedia === 'function' &&
    (window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      window.matchMedia('(forced-colors: active)').matches)
  )
}

function schedule(delay: number) {
  timer = setTimeout(() => burst(0), delay)
}

function burst(index: number) {
  if (users === 0) return
  if (quiet()) { frame.value = { phase: 'rest', tick: frame.value.tick }; schedule(REST_MIN_MS); return }
  const step = FRAMES[index]
  if (!step) {
    frame.value = { phase: 'rest', tick: frame.value.tick + 1 }
    schedule(REST_MIN_MS + Math.random() * REST_SPREAD_MS)
    return
  }
  frame.value = { phase: step.phase, tick: frame.value.tick + 1 }
  timer = setTimeout(() => burst(index + 1), step.ms)
}

/** A random sign for a glyph on this frame; stable within a frame so a re-render shows the same sign. */
export function glitchSign(tick: number, seat: number): string {
  const n = Math.abs(Math.sin((tick + 1) * 12.9898 + seat * 78.233) * 43758.5453)
  return GLITCH_SIGNS[Math.floor((n - Math.floor(n)) * GLITCH_SIGNS.length)]!
}

export function useGlitchClock(): Ref<GlitchFrame> {
  onMounted(() => {
    users++
    // A page change remounts the sidebar: the clock keeps its rhythm instead of glitching on every navigation.
    if (!timer) schedule(REST_MIN_MS / 2)
  })
  onBeforeUnmount(() => {
    users--
    setTimeout(() => {
      if (users === 0 && timer) { clearTimeout(timer); timer = undefined; frame.value = { phase: 'rest', tick: 0 } }
    }, 0)
  })
  return frame
}

/** Run a burst now (the sidebar opening or closing), unless one is already running or motion is off. */
export function glitchNow(): void {
  if (users === 0 || quiet() || frame.value.phase !== 'rest') return
  if (timer) clearTimeout(timer)
  burst(0)
}

/** For tests and the GIF renderer: the burst's frames in order. */
export const GLITCH_FRAMES = FRAMES
