import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AG_MARK_A, AG_MARK_G } from '../agMark'

// The AG mark has one source: the owner's AG STUDIO - LOGO master, LOGO - 图形 / AG SRUDIO - LOGO - 黑（图形）.pdf
// (sha256 bb2f0fa03b63c82a20d60e94c011c0be7fd18d54c97c220da29e9e40ec34947f). agMark.ts holds its paths; every logo file
// in the repository draws those paths. The blocky AG in a black square that shipped with the fork is not the mark
// (owner, 6 December 2026: "你选错了图标", and "任何repo或者本地记忆都别记错了").
const root = resolve(__dirname, '../../../../..')
const OLD_BLOCK_MARK = 'M58 356L96 164H224'

describe('brand source', () => {
  for (const file of ['frontend/public/logo.svg', 'assets/logo.svg']) {
    it(`${file} draws the master's A and g`, () => {
      const svg = readFileSync(resolve(root, file), 'utf8')
      expect(svg).toContain(AG_MARK_A)
      expect(svg).toContain(AG_MARK_G)
      expect(svg).not.toContain(OLD_BLOCK_MARK)
    })
  }

  it('agMark.ts names the master it was extracted from', () => {
    const source = readFileSync(resolve(root, 'frontend/src/components/brand/agMark.ts'), 'utf8')
    expect(source).toContain('AG STUDIO - LOGO / LOGO - 图形 / 黑（图形）.pdf')
  })
})
