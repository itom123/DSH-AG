import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { test } from 'node:test'

await import(new URL('../runtime/paths.mjs', import.meta.url).href)

test('a session can use a whole drive as its project', { skip: process.platform !== 'win32' }, async () => {
  const drive = parse(process.cwd()).root
  assert.equal(await mkdir(drive, { recursive: true }), undefined)
  // Only the harmless case changes. A missing drive or a plain create still fails.
  await assert.rejects(mkdir(drive), { code: 'EPERM' })
  const missing = ['B', 'Q', 'Y', 'Z'].map(letter => letter + ':\\')
  for (const path of missing)
    if (!(await stat(path).catch(() => undefined))) await assert.rejects(mkdir(path, { recursive: true }))
})

test('other project folders keep the ordinary rules', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-project-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await mkdir(join(root, 'a', 'b'), { recursive: true })
  await mkdir(join(root, 'a', 'b'), { recursive: true })
  await writeFile(join(root, 'file'), '')
  await assert.rejects(mkdir(join(root, 'file'), { recursive: true }), { code: 'EEXIST' })
})
