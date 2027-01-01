import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { approvalModes } from '../src/approval.ts'
import { icon } from '../assets/icons.ts'

// Independent of the native factory and Vue. SHA-256 of the
// five Strike A.1 source/glyphs.txt lines 541–545, UTF-8, LF, no trailing LF.
// Include both layers, order and both languages without copying the path data.
export function expectedApprovalArt() {
  const keys = ['read', 'workspace', 'ask', 'full', 'auto']
  const drawings = keys.map((key, i) => {
    const row = icon(key === 'workspace' ? 'write' : key)
    assert.equal(row.id, 'VI-00' + (541 + i))
    const { en, zh } = approvalModes[key as keyof typeof approvalModes]
    return { ...row, d: row.d ?? '', f: row.f ?? '', en, zh }
  })
  const lines = drawings.map(({ name, en, zh, d, f }, i) => [541 + i, name, en, zh, d, f].join('|'))
  assert.equal(
    createHash('sha256').update(lines.join('\n')).digest('hex'),
    '33df7e88cde507ba5958c5958180bf8432567d50e7df3159aa55f1ceea34e3ac'
  )
  return new Map(keys.map((key, i) => [key, drawings[i]] as const))
}

// Synthetic input ONLY for offline validator tests. The old file is never
// rewritten or accepted as current evidence. Geometry, state, environment
// and every non-art field are unchanged. Re-capture for real acceptance.
export function syntheticApprovals() {
  const receipt = JSON.parse(
    readFileSync(new URL('./fixtures/screen-approvals-100.json', import.meta.url), 'utf8')
  )
  const { results, dark, settings } = receipt.result
  const menus = [...results.flatMap((mode: any) => [mode.opened, mode.closed]), dark]
  const measured = [...menus.flatMap(menu => [menu.trigger, ...menu.rows]), ...settings]
  const art = expectedApprovalArt()
  assert.equal(measured.length, 45)
  for (const row of measured) {
    const drawing = art.get(row.mode)
    assert.ok(drawing && row.path && row.path !== drawing.d)
    row.path = drawing.d
  }
  return receipt
}
