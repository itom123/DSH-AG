import { Problem, type MemoryBook } from './shared.ts'

// Memories are explicit, editable reference material. AGENTS.md is a separate
// instruction chain. Neither can turn on tools, pick a wallet, or create a file.
export const maxInstructionBytes = 8192
export const maxMemoryBytes = 8192
export const maxEntries = 40
export const bytes = (text: string) => new TextEncoder().encode(text).length
export const emptyBook = (): MemoryBook => ({ enabled: true, instructions: '', entries: [] })

export function checkedBook(value: MemoryBook): MemoryBook {
  if (
    !value ||
    typeof value.enabled !== 'boolean' ||
    typeof value.instructions !== 'string' ||
    !Array.isArray(value.entries) ||
    value.entries.length > maxEntries ||
    value.instructions.includes('\0') ||
    bytes(value.instructions) > maxInstructionBytes
  )
    throw new Problem('memory')
  let size = 0
  const entries = value.entries.map(item => {
    if (
      !item ||
      typeof item.text !== 'string' ||
      !item.text.trim() ||
      item.text.includes('\0') ||
      typeof item.enabled !== 'boolean'
    )
      throw new Problem('memory')
    const text = item.text.trim()
    size += bytes(text)
    if (size > maxMemoryBytes) throw new Problem('memory')
    return { text, enabled: item.enabled }
  })
  return { enabled: value.enabled, instructions: value.instructions.trim(), entries }
}

export function contextFor(global?: MemoryBook, local?: MemoryBook) {
  const active = (book?: MemoryBook) => {
    if (!book?.enabled) return
    const clean = checkedBook(book)
    const notes = clean.entries.filter(row => row.enabled).map(row => row.text)
    if (!notes.length && !clean.instructions) return
    return { instructions: clean.instructions, notes }
  }
  const account = active(global),
    task = active(local)
  return account || task ? { account, task } : undefined
}
export type RunContext = NonNullable<ReturnType<typeof contextFor>>
