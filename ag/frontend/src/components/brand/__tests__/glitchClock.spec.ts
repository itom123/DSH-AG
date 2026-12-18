import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AgGlitchMark from '../AgGlitchMark.vue'
import GlitchText from '../GlitchText.vue'
import { GLITCH_FRAMES, GLITCH_SIGNS, glitchSign } from '../glitchClock'

const total = GLITCH_FRAMES.reduce((sum, step) => sum + step.ms, 0)

describe('the glitching AG mark', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) })
  })
  afterEach(() => { vi.useRealTimers() })

  it('rests, then runs a burst of slice, invert and ASCII frames and returns to the mark', async () => {
    const mark = mount(AgGlitchMark, { props: { size: 36 } })
    const word = mount(GlitchText, { props: { text: 'AG_>' } })
    expect(mark.attributes('data-phase')).toBe('rest')
    expect(mark.findAll('path').length).toBe(2)
    const phases = new Set<string>()
    for (let elapsed = 0; elapsed < 2000 + total + 50; elapsed += 10) {
      await vi.advanceTimersByTimeAsync(10)
      phases.add(mark.attributes('data-phase')!)
      if (mark.attributes('data-phase') === 'ascii') {
        // The glyphs are signs, and the wordmark scrambles in step while its text stays whole for readers.
        const signs = mark.findAll('text').map((text) => text.text())
        expect(signs.every((sign) => GLITCH_SIGNS.includes(sign))).toBe(true)
        expect(word.attributes('aria-label')).toBe('AG_>')
      }
    }
    expect([...phases]).toEqual(expect.arrayContaining(['rest', 'slice', 'invert', 'ascii', 'slice-back']))
    expect(mark.attributes('data-phase')).toBe('rest')
    mark.unmount(); word.unmount()
  })

  it('stays at rest under reduced motion', async () => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: true }) })
    const mark = mount(AgGlitchMark)
    for (let i = 0; i < 400; i++) { await vi.advanceTimersByTimeAsync(10); expect(mark.attributes('data-phase')).toBe('rest') }
    mark.unmount()
  })

  it('picks a sign per frame and seat, the same on every render', () => {
    expect(glitchSign(3, 0)).toBe(glitchSign(3, 0))
    expect(GLITCH_SIGNS).toContain(glitchSign(9, 1))
  })
})
