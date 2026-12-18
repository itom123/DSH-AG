<template>
  <svg
    class="ag-mark"
    :data-phase="frame.phase"
    :viewBox="`${-PAD} ${-PAD} ${AG_MARK_WIDTH + PAD * 2} ${AG_MARK_HEIGHT + PAD * 2}`"
    :width="width"
    :height="height"
    role="img"
    :aria-label="label"
  >
    <!-- The AG STUDIO mark (the owner's master, components/brand/agMark.ts) on the shared glitch clock (owner, 6 December
         2026). No tile: the glyphs take the ink of whatever they sit on. A burst slips bands of the glyphs sideways with
         coral and teal ghosts, blinks them to outlines for a frame, and turns A and g into ASCII signs (~!@#$%^) under a
         scanline before they snap back. -->
    <title>{{ label }}</title>
    <defs>
      <clipPath v-for="(band, index) in BANDS" :id="`${uid}-band-${index}`" :key="index">
        <rect :x="-PAD" :y="band.y" :width="AG_MARK_WIDTH + PAD * 2" :height="band.h" />
      </clipPath>
    </defs>
    <template v-if="frame.phase === 'ascii'">
      <text v-for="(seat, index) in AG_MARK_SEATS" :key="index" class="ag-mark-sign" :x="seat.x" :y="seat.y">{{ glitchSign(frame.tick, index) }}</text>
      <rect class="ag-mark-scan" :x="-PAD" :y="10 + (frame.tick % 5) * 18" :width="AG_MARK_WIDTH + PAD * 2" height="4" />
    </template>
    <template v-else-if="sliced">
      <g v-for="(_band, index) in BANDS" :key="index" :clip-path="`url(#${uid}-band-${index})`">
        <g :transform="`translate(${offsets[index]! - 6} 0)`" class="ag-mark-ghost ag-mark-ghost-a"><path :d="AG_MARK_A" /><path :d="AG_MARK_G" /></g>
        <g :transform="`translate(${offsets[index]! + 6} 0)`" class="ag-mark-ghost ag-mark-ghost-b"><path :d="AG_MARK_A" /><path :d="AG_MARK_G" /></g>
        <g :transform="`translate(${offsets[index]} 0)`" class="ag-mark-glyph"><path :d="AG_MARK_A" /><path :d="AG_MARK_G" /></g>
      </g>
    </template>
    <g v-else class="ag-mark-glyph" :data-outline="frame.phase === 'invert' || undefined"><path :d="AG_MARK_A" /><path :d="AG_MARK_G" /></g>
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { AG_MARK_A, AG_MARK_G, AG_MARK_HEIGHT, AG_MARK_SEATS, AG_MARK_WIDTH } from './agMark'
import { glitchSign, useGlitchClock } from './glitchClock'

/** `size` is the mark's width; its height follows the mark's own proportions. */
const props = withDefaults(defineProps<{ size?: number | string; label?: string }>(), { size: 40, label: 'AG' })

// Room for the slip and its ghosts, so nothing is clipped by the svg's own box.
const PAD = 12
// Three bands across the glyphs, cut at uneven heights like a torn scanline.
const BANDS = [{ y: -PAD, h: 46 }, { y: 34, h: 22 }, { y: 56, h: 56 }]
const SLICE = [9, -14, 5]
const SLICE_BACK = [-7, 11, -3]

const uid = `ag-mark-${Math.random().toString(36).slice(2, 9)}`
const frame = useGlitchClock()
const sliced = computed(() => frame.value.phase === 'slice' || frame.value.phase === 'slice-back')
const offsets = computed(() => (frame.value.phase === 'slice-back' ? SLICE_BACK : SLICE))
const width = computed(() => props.size)
const height = computed(() => {
  const size = props.size
  if (typeof size === 'number') return Math.round((size * (AG_MARK_HEIGHT + PAD * 2)) / (AG_MARK_WIDTH + PAD * 2))
  return size === '100%' ? undefined : size
})
</script>
