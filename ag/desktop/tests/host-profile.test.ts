import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join, toNamespacedPath } from 'node:path'
import { tmpdir } from 'node:os'
import { reserveHostProfile } from '../src/main/host-profile.ts'
import { lockProfileFile } from '../runtime/startup-recovery.mjs'
import { harnessFailure, hostFailure, startupAdvice } from '../src/startup-recovery.ts'
import { setLanguage } from '../src/i18n.ts'

// Only tear down these empty fixture files after all owners have released.
// In production they stay in place so every contender locks the same file.
async function checkReleased(directory: string) {
  for (const file of [directory + '.host-main-v1', directory + '.host']) {
    const info = await lstat(file)
    assert.equal(info.isFile(), true)
    assert.equal(info.size, 0)
    lockProfileFile(file).release()
    await unlink(file)
  }
}

test('only the owner can release a profile and a stale release cannot disturb its successor', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ag-profile-'))
  const directory = join(root, 'one')
  const both = await Promise.allSettled([reserveHostProfile(directory), reserveHostProfile(directory)])
  const first = both.find(result => result.status === 'fulfilled')
  assert.ok(first)
  assert.equal(both.filter(result => result.status === 'rejected').length, 1)
  const other = await reserveHostProfile(join(root, 'two'))
  await assert.rejects(reserveHostProfile(directory), { code: 'busy' })
  await first.value()
  const next = await reserveHostProfile(directory)
  await assert.rejects(first.value(), { code: 'storage' })
  await assert.rejects(reserveHostProfile(directory), { code: 'busy' })
  await other()
  await next()
  await checkReleased(directory)
  await checkReleased(join(root, 'two'))
  assert.equal((await readdir(root)).length, 0)
  await rmdir(root)
})

test('either surviving owner blocks fresh main and two Hosts cannot acquire together', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ag-profile-'))
  const directory = join(root, 'one')
  const file = directory + '.host'
  const first = await reserveHostProfile(directory)
  const host = lockProfileFile(file, first.id)
  assert.throws(() => lockProfileFile(file, first.id))
  host.release()
  await assert.rejects(reserveHostProfile(directory), { code: 'busy' })
  await first()

  // Model a surviving Host with no main connection left. The probe cannot
  // free its lock. A wrong identity cannot be used even after it closes.
  const survivor = lockProfileFile(file, first.id)
  await assert.rejects(reserveHostProfile(directory), { code: 'busy' })
  assert.throws(() => lockProfileFile(file, first.id))
  survivor.release()
  assert.throws(() => lockProfileFile(file, 'different'))
  const fresh = await reserveHostProfile(directory)
  assert.equal(first.id, fresh.id)
  await fresh()
  await checkReleased(directory)
  await rmdir(root)
})

test('Windows preserves both locks at MAX_PATH', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'ag-profile-'))
  const account = 'a'.repeat(64)
  const minimum = join(root, '目录🌿', 'harness', account + '.host').length
  const data = join(root, '目录🌿' + 'x'.repeat(Math.max(0, 260 - minimum)))
  const parent = join(data, 'harness')
  const directory = join(parent, account)
  const file = directory + '.host'
  assert.equal(file.length, Math.max(260, minimum))
  await mkdir(directory, { recursive: true })
  const release = await reserveHostProfile(directory)
  const host = lockProfileFile(file, release.id)
  const before = await lstat(file, { bigint: true })
  assert.equal(release.id, before.dev + '/' + before.ino)
  assert.throws(() => lockProfileFile(file, release.id), { errcode: 5 })
  for (const invalid of [
    toNamespacedPath(file),
    parent + '\\.\\' + account + '.host',
    parent + '\\..\\harness\\' + account + '.host',
    file + ':stream',
    file + '.',
    file + ' ',
    join(directory, 'CON.host')
  ])
    assert.throws(() => lockProfileFile(invalid), /Profile unavailable/)
  await assert.rejects(reserveHostProfile(directory), { code: 'busy' })
  host.release()
  await release()
  assert.throws(() => lockProfileFile(file, 'different'), /Profile changed/)
  for (const suffix of ['-journal', '-wal', '-shm']) {
    await writeFile(file + suffix, '', { flag: 'wx' })
    assert.throws(() => lockProfileFile(file), /Unexpected journal/)
    await unlink(file + suffix)
  }
  const next = await reserveHostProfile(directory)
  assert.equal(next.id, release.id)
  await next()
  await checkReleased(directory)
  for (const dir of [directory, parent, data, root]) await rmdir(dir)
})

test('legacy, partial or unexpected reservations stay intact with bilingual recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ag-profile-'))
  const directory = join(root, 'one')
  const file = directory + '.host'
  const blocked = async () => {
    await assert.rejects(reserveHostProfile(directory), error => {
      assert.deepEqual(harnessFailure(error), { ready: false, failure: 'profileLocked' })
      return true
    })
  }
  await mkdir(file)
  await blocked()
  assert.deepEqual(await readdir(file), [])
  const marker = join(file, 'old-owner')
  await mkdir(marker)
  await blocked()
  assert.deepEqual(await readdir(file), ['old-owner'])
  await rmdir(marker)
  await rmdir(file)
  await writeFile(file, '', { flag: 'wx' })
  await blocked()
  await unlink(file)
  await writeFile(file + '-main-v1', '', { flag: 'wx' })
  await writeFile(file, 'unexpected', { flag: 'wx' })
  await blocked()
  assert.equal(await readFile(file, 'utf8'), 'unexpected')
  await unlink(file)
  await unlink(file + '-main-v1')
  await rmdir(root)
  try {
    for (const language of ['zh', 'en'] as const) {
      setLanguage(language)
      const report = hostFailure({ reason: 'profileLocked', safe: true }, 'safe')
      const choice = startupAdvice(harnessFailure(report))
      assert.equal(choice.reference, 'profileLocked · safe')
      assert.equal(choice.safe || choice.reset, false)
      assert.match(choice.text, language === 'en' ? /AG support/ : /AG 支持/)
      assert.match(choice.text, /Windows.*⌘Q/)
    }
  } finally {
    setLanguage('zh')
  }
})
