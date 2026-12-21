import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export type ClosePreference = 'ask' | 'background' | 'quit'

function checked(value: unknown): ClosePreference {
  if (value === 'ask' || value === 'background' || value === 'quit') return value
  throw Error('Invalid close preference')
}

// Per installation and edition. No account data or renderer-selected path.
export function closePreference(folder: string, platform: string) {
  const path = join(folder, 'ag-window-close')
  let saved: ClosePreference = platform === 'darwin' ? 'background' : 'ask'
  try {
    saved = checked(readFileSync(path, 'utf8'))
  } catch {
    // Missing or malformed preferences never imply permission to quit.
  }
  return function preference(value?: unknown) {
    if (value !== undefined && value !== saved) {
      const next = checked(value)
      const temp = path + '.' + randomUUID()
      try {
        writeFileSync(temp, next, { mode: 0o600, flag: 'wx' })
        renameSync(temp, path)
      } catch (error) {
        try {
          unlinkSync(temp)
        } catch {}
        throw error
      }
      saved = next
    }
    return saved
  }
}
