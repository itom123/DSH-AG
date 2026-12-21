// Managed Harness v1 composition: the lifecycle's ProtectedStore over the desktop's CryptoStore
// (Electron safeStorage async API, see desktop/src/main/storage.ts) and ONE managed-only file.
//
// The managed record (PKCS#8 installation key, device credential, rotating refresh credential,
// retirement debt) is encrypted before it touches disk and never shares a file, key or record with
// personal identity, grants or history. A PIN, invitation, poll secret or access token is never in it.

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { ProtectedStore } from './controller.ts'

/** Structural copy of desktop's CryptoStore (safeStorage). */
export type CryptoStore = {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(text: string): Promise<Buffer>
  decryptStringAsync(cipher: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}

export function fileProtectedStore(crypto: CryptoStore, file: string): ProtectedStore {
  const write = async (value: string) => {
    const cipher = await crypto.encryptStringAsync(value)
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, cipher, { mode: 0o600, flag: 'wx', flush: true })
      await rename(temporary, file)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  return {
    available: async () => (await crypto.isAsyncEncryptionAvailable()) === true,
    async read() {
      let cipher: Buffer
      try {
        cipher = await readFile(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw new Error('managed store unreadable')
      }
      const { result, shouldReEncrypt } = await crypto.decryptStringAsync(cipher)
      if (shouldReEncrypt) await write(result)
      return result
    },
    write,
    clear: () => rm(file, { force: true })
  }
}
