import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { c as createArchive } from 'tar'
const { checkPin, materialize } = await import(new URL('../scripts/upstream.mjs', import.meta.url).href)

const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const ref = 'a'.repeat(40)
const version = '1.0.0-rc.1'
const pin = { ref, release: `dsh-v${version}`, sha256: 'b'.repeat(64) }
const manifest = { dependencies: { '@deepseek-ai/dsh': version } }
const offline = () => true

for (const [label, candidate, error] of [
  ['snapshot', { ...pin, release: 'snapshot-' + ref }, /exact-source/],
  ['short commit', { ...pin, ref: 'abcd' }, /full Git ID/],
  ['bad SHA-256', { ...pin, sha256: 'xyz' }, /SHA-256/],
  ['bad release label', { ...pin, release: 'foo' }, /release label/]
] as const) {
  test(`checkPin rejects ${label}`, () => assert.throws(() => checkPin(candidate, manifest), error))
}

test('checkPin accepts the exact release independently of tracking', () => {
  checkPin({ ...pin, tracking: { ref: 'c'.repeat(40) } }, manifest)
})

for (const [label, candidate] of [
  ['no DSH dependency', {}],
  ['mismatched DSH runtime', { dependencies: { '@deepseek-ai/dsh': '1.0.0' } }],
  [
    'mismatched companion dependency',
    { ...manifest, devDependencies: { '@deepseek-ai/dsh-extra': '^1.0.0' } }
  ],
  [
    'mismatched optional dependency',
    { ...manifest, optionalDependencies: { '@deepseek-ai/dsh-extra': '^1.0.0' } }
  ]
] as const) {
  test(`checkPin rejects ${label}`, () => assert.throws(() => checkPin(pin, candidate), /Mixed DSH releases/))
}

async function fixture(t: TestContext, contents = 'released bytes') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ag-pin-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const base = join(root, 'cache')
  const tree = `deepseek-harness-${ref}`
  await mkdir(join(root, tree, 'apps'), { recursive: true })
  await writeFile(join(root, tree, 'apps', 'input.ts'), contents)
  await mkdir(base)
  const archive = join(base, ref + '.tar.gz')
  await createArchive({ cwd: root, file: archive, gzip: true }, [tree])
  return {
    root,
    base,
    spec: {
      ...pin,
      sha256: digest(await readFile(archive)),
      files: { 'apps/input.ts': digest('released bytes') }
    }
  }
}

test('materialize rejects the wrong archive digest', async t => {
  const { base, spec } = await fixture(t)
  await assert.rejects(materialize(base, { ...spec, sha256: pin.sha256 }, offline), /archive digest changed/)
})

test('materialize rejects an input that differs even when the archive digest matches', async t => {
  const { base, spec } = await fixture(t, 'different bytes')
  await assert.rejects(materialize(base, spec, offline), /Unexpected DSH input/)
})

test('materialize replaces stale inputs and verifies again with a matching stamp', async t => {
  const { base, spec } = await fixture(t)
  const file = join(base, 'apps', 'input.ts')
  await mkdir(join(base, 'apps'))
  await writeFile(file, 'old source')
  await writeFile(join(base, 'pin.json'), JSON.stringify({ ref: 'c'.repeat(40), sha256: spec.sha256 }))
  assert.equal(await materialize(base, spec, offline), base)
  assert.equal(await readFile(file, 'utf8'), 'released bytes')
  assert.deepEqual(JSON.parse(await readFile(join(base, 'pin.json'), 'utf8')), { ref, sha256: spec.sha256 })
  await writeFile(file, 'changed after extraction')
  await assert.rejects(materialize(base, spec, offline), /Unexpected DSH input/)
})

test('materialize rejects a redirected cache directory', async t => {
  const { root, base, spec } = await fixture(t)
  const link = join(root, 'redirected')
  await symlink(base, link, 'junction')
  await assert.rejects(materialize(link, spec, offline), /Unexpected upstream directory/)
})

test('materialize rejects an offline cache with no archive', async t => {
  const { root, spec } = await fixture(t)
  await assert.rejects(materialize(join(root, 'empty'), spec, offline), /Offline build needs/)
})

// scripts/primary.mjs stages the Office runtime under the release commit. The
// unpackaged runtime must look for the same directory.
test('the development Office runtime path follows the release pin', async () => {
  const release = JSON.parse(await readFile(new URL('../scripts/dsh-sources.json', import.meta.url), 'utf8'))
  const root = new URL('../', import.meta.url)
  const [paths, primary] = await Promise.all(
    ['runtime/paths.mjs', 'scripts/primary.mjs'].map(name => readFile(new URL(name, root), 'utf8'))
  )
  assert.match(release.ref, /^[a-f0-9]{40}$/)
  // Both read the folder name from the pin, so an upgrade changes one file.
  for (const text of [paths, primary]) {
    assert.match(text, /'primary-' \+ [^\n]*ref\.slice\(0, 12\)/)
    assert.doesNotMatch(text, /'primary-[a-f0-9]{7,}'/)
  }
})
