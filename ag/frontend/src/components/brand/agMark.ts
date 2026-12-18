/**
 * The AG STUDIO mark (owner's master: AG STUDIO - LOGO / LOGO - 图形 / 黑（图形）.pdf), extracted as vector paths and
 * normalised to a height of 100 units. Glyphs only: the mark has no tile and takes the ink of whatever it sits on.
 * The master PDF's sha256 is bb2f0fa03b63c82a20d60e94c011c0be7fd18d54c97c220da29e9e40ec34947f; take the mark from it
 * and nowhere else (never the blocky AG in a black square that shipped with the fork). brandSource.spec.ts checks that
 * every logo file in the repository draws these paths.
 */
export const AG_MARK_WIDTH = 197.53
export const AG_MARK_HEIGHT = 100
export const AG_MARK_A = 'M58.09 92.90L43.57 92.90C42.90 92.90 42.31 93.31 42.08 93.94L40.25 98.95C40.02 99.58 39.42 100.00 38.76 100.00L3.77 100.00C1.69 100.00 0.00 98.31 0.00 96.23L18.58 8.10C18.91 6.24 20.27 4.33 22.35 4.33L79.84 4.22C81.93 4.22 83.23 5.80 83.62 8.00L102.19 96.23C102.19 98.31 100.50 100.00 98.42 100.00L63.54 100.00C62.93 100.00 62.37 99.65 62.11 99.10L59.52 93.79C59.26 93.24 58.70 92.90 58.09 92.90Z'
export const AG_MARK_G = 'M180.54 98.53L174.33 98.55C171.64 98.39 169.03 97.00 168.17 94.15L167.76 93.66C167.76 93.66 164.18 96.10 159.16 97.00C149.62 98.70 145.39 98.04 145.39 98.04C118.04 98.04 99.27 75.86 99.27 48.50C99.27 21.98 120.77 0.48 147.29 0.48L147.30 0.48C170.69 0.00 197.53 14.85 197.39 50.57L197.39 90.26C197.39 99.56 189.84 98.53 180.54 98.53Z'
/** Where an ASCII sign replaces each glyph on the glitch's ASCII frames (centres of A and g). */
export const AG_MARK_SEATS = [{ x: 51, y: 52 }, { x: 149, y: 50 }] as const
