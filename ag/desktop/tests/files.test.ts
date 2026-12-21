import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile, link, symlink, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { attach, draft, safeName, saveNew, verified, workspace } from '../src/main/files.ts'
import { rejects, scratch } from './fixture.ts'

test('document names restrict paths, devices, active formats and controls', () => {
  for (const name of ['file.md', '项目简报.txt', 'A-1.MD']) assert.ok(safeName(name))
  for (const name of [
    'out.exe',
    'report.html',
    'plain.csv',
    '../a.md',
    'C:\\a.txt',
    'CON.md',
    'lpt9.txt',
    'A.txt::$DATA',
    'draft.docx.md\u202E',
    'report\u202E.md',
    ' .md',
    'a.md ',
    '.env.md',
    './x.md',
    'a/b.md',
    'a\u0000.md',
    'B'.repeat(125) + '.txt'
  ]) {
    assert.ok(!safeName(name))
    assert.throws(() => draft(name, 'ok'), rejects('file'))
  }
  assert.throws(() => draft('file.md', '\0'), rejects('file'))
  assert.throws(() => draft('file.md', '中'.repeat(50000)), rejects('file'))
})
test('exclusive save never overwrites and changed content cannot be opened', async t => {
  const dir = await scratch(t)
  const original = draft('交接.md', 'Notes and questions')
  const attempts = await Promise.allSettled([saveNew(dir, original), saveNew(dir, original)])
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1)
  const fail = attempts.find(r => r.status === 'rejected')
  assert.ok(fail && rejects('conflict')(fail.reason))
  await assert.rejects(verified(dir, original), rejects('changed'))
  const saved = { ...original, saved: true }
  const file = await verified(dir, saved)
  assert.equal(await readFile(file, 'utf8'), saved.body)
  await writeFile(file, 'x'.repeat(saved.body.length))
  await assert.rejects(verified(dir, saved), rejects('changed'))
})
test('input consent includes only selected bytes and excludes paths, links, workspace scans', async t => {
  const dir = await scratch(t)
  const file = join(dir, 'ref.txt')
  await writeFile(file, '一份记录')
  const hidden = join(dir, '.private.txt')
  await writeFile(hidden, 'omitted')
  const ref = await attach([file], [], false)
  assert.equal(ref[0].info.name, 'ref.txt')
  assert.ok(JSON.stringify(ref).includes('一份记录'))
  assert.ok(!JSON.stringify(ref).includes('omitted') && !JSON.stringify(ref).includes('ag-test-'))
  await assert.rejects(attach([hidden], [], false), rejects('file'))
  await assert.rejects(attach([file, file, file, file], ref, false), rejects('file'))
  const second = join(dir, 'other.txt')
  await link(file, second)
  await assert.rejects(attach([file], [], false), rejects('file'))
  const parent = join(dir, 'real')
  await mkdir(parent)
  const junction = join(dir, 'link')
  await symlink(parent, junction, 'junction')
  await assert.rejects(workspace(junction), rejects('workspace'))
  await assert.rejects(workspace('\\\\share\\folder'), rejects('workspace'))
  await assert.rejects(saveNew(junction, draft('draft.md', 'No')), rejects('workspace'))
  assert.deepEqual(await readdir(parent), [])
})
test('size budgets, invalid UTF-8 and image capability checks', async t => {
  const dir = await scratch(t)
  const big = join(dir, 'big.txt')
  const small = join(dir, 'small.md')
  await writeFile(big, 'x'.repeat(65536))
  await writeFile(small, 'ok')
  await assert.rejects(attach([big, small], [], false), rejects('file'))
  await writeFile(small, Buffer.from([255, 254]))
  await assert.rejects(attach([small], [], false))
  const png = join(dir, 'test.png')
  await writeFile(png, 'mislabelled')
  await assert.rejects(attach([png], [], false), rejects('image'))
  await assert.rejects(attach([png], [], true), rejects('file'))
  await writeFile(
    png,
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBAkH1p/4AAAAASUVORK5CYII=',
      'base64'
    )
  )
  assert.equal((await attach([png], [], true))[0].block.type, 'image')
  await writeFile(png, Buffer.alloc(3 * 1024 * 1024 + 1))
  await assert.rejects(attach([png], [], true), rejects('file'))
})

test('PDF requires local conversion before write and the exact reviewed bytes to reopen', async t => {
  const folder = await scratch(t)
  const doc = draft('核对.PDF', '# Notes')
  await assert.rejects(saveNew(folder, doc), rejects('pdf'))
  for (const invalid of ['only text', '%PDF-1.7\ntruncated', 'bad\n%%EOF']) {
    await assert.rejects(
      saveNew(folder, doc, async () => Buffer.from(invalid)),
      rejects('pdf')
    )
  }
  assert.deepEqual(await readdir(folder), [])
  const data = Buffer.from('%PDF-1.7\nlocal-test-content\n%%EOF\n')
  const path = await saveNew(folder, doc, async body => {
    assert.equal(body, doc.body)
    return data
  })
  doc.saved = true
  assert.equal(path, await verified(folder, doc))
  assert.deepEqual(await readFile(path), data)
  await assert.rejects(
    saveNew(folder, doc, async () => data),
    rejects('conflict')
  )
  await assert.rejects(verified(folder, { ...doc, pdfHash: undefined }), rejects('changed'))
  await writeFile(path, Buffer.from(data.toString().replace('test', 'evil')))
  await assert.rejects(verified(folder, doc), rejects('changed'))
})
