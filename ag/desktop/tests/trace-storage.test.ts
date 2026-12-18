import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import type { Turn } from '../src/shared.ts'

// Only the isolated storage module below resolves filesystem calls here.
const files = new Map<string, Buffer>()
let rejectRename = false
let readOnly = false
export async function mkdir() {}
export async function rm(key: string) {
  files.delete(key)
}
export async function readFile(key: string) {
  const bytes = files.get(key)
  if (!bytes) throw Object.assign(Error(), { code: 'ENOENT' })
  return bytes
}
export const lstat = readFile
export const readdir = async () => [...files.keys()]
export const link = async (source: string, key: string) => writeFile(key, await readFile(source))
export async function writeFile(key: string, bytes: Buffer | string) {
  if (readOnly) throw Error('read only')
  if (files.has(key)) throw Object.assign(Error(), { code: 'EEXIST' })
  files.set(key, Buffer.from(bytes))
}
export async function rename(source: string, key: string) {
  if (rejectRename) throw Error('rename failed')
  files.set(key, await readFile(source))
  files.delete(source)
}

test('a failed replacement hides only its own previous trace on reopen until a successful save', async () => {
  const url = import.meta.resolve('../src/main/storage.ts') + '?memory-trace'
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL === url && specifier === 'node:fs/promises')
        return { shortCircuit: true, url: import.meta.url }
      return next(specifier, context)
    }
  })
  const { LocalStore } = (await import(url).finally(() =>
    hook.deregister()
  )) as typeof import('../src/main/storage.ts')
  const open = () =>
    new LocalStore('synthetic', 'local', {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async text => Buffer.from(text),
      decryptStringAsync: async bytes => ({ result: bytes.toString(), shouldReEncrypt: false })
    })
  const turn = (id: string): Turn => ({
    id,
    answer: 'reply-' + id,
    phase: 'done',
    input: '',
    at: 1,
    steps: 1,
    model: 'sample',
    files: [],
    drafts: []
  })
  const store = open()
  await store.saveTrace('a', 's', turn('old'))
  await store.saveTrace('a', 'other', turn('other'))
  await store.saveTrace('b', 's', turn('independent'))
  rejectRename = true
  for (const id of ['new', 'later']) {
    const write = store.saveTrace('a', 's', turn(id))
    const pending = store.trace('a', 's')
    await assert.rejects(write)
    assert.equal(await pending, undefined)
    assert.equal(await open().trace('a', 's'), undefined)
  }
  assert.deepEqual(
    [...files.values()].map(b => b.length).filter(n => n === 0),
    [0]
  )
  assert.equal(files.size, 4)
  assert.deepEqual(await open().trace('a', 'other'), turn('other'))
  assert.deepEqual(await open().trace('b', 's'), turn('independent'))
  rejectRename = false
  const write = store.saveTrace('a', 's', turn('fresh'))
  assert.deepEqual(await store.trace('a', 's'), turn('fresh'))
  await write
  assert.equal(files.size, 3)
  assert.deepEqual(await open().trace('a', 's'), turn('fresh'))
  readOnly = true
  await assert.rejects(store.saveTrace('a', 's', turn('unwritable')))
  assert.equal(await store.trace('a', 's'), undefined)
  assert.deepEqual(await store.trace('b', 's'), turn('independent'))
  readOnly = false
  await store.saveTrace('a', 's', turn('restored'))
  assert.deepEqual(await store.trace('a', 's'), turn('restored'))
})
