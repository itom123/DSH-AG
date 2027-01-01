// No Loader, model, package manager or credentials. All writes belong
// to one synthetic disposable DSH home per test.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import test from 'node:test'
import { scratch } from './fixture.ts'

const load = (name: string) => import(name)
const { desktopSummaryProfile } = await load('../runtime/ag-ui/summary-profile.mjs')
const { composeEntries, initProfile, loadProfileDirectory, readProfilePatches } =
  await load('@deepseek-ai/dsh-app-boot')
const { PROFILE_TEMPLATES } = await load('@deepseek-ai/dsh-official-bundles')
const installAnchor = createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')
const route = (provider: string, maxOutput: number) => ({
  provider,
  models: [{ id: 'shared', context: 32768, maxOutput }]
})
const defaults = (dir: string, limit = 512) =>
  desktopSummaryProfile(
    loadProfileDirectory('dsh', dir, installAnchor),
    [route('ag-1', limit), route('ag-2', 32768)],
    installAnchor
  )
const presets = ['chat', 'cordis', 'minimal', 'ptc', 'standard'].map(id => 'preset-' + id)
const basic = (entry: any) =>
  entry.config.plugins
    .find((p: any) => p.id === 'compaction')
    .config.find((p: any) => p.id === 'compaction-basic')

test('cold, edited and reloaded profiles preserve all five summary defaults and explicit user priority', async t => {
  const home = await scratch(t)
  const dir = join(home, 'profiles', 'desktop')
  const patchPath = join(dir, 'cordis.patch.yml')
  const homePath = join(home, 'cordis.patch.yml')
  const overlay = join(home, 'launcher.yml')
  const context = { dir, home, patchPath, installAnchor, overlayPaths: [overlay] }
  initProfile(dir, PROFILE_TEMPLATES.web.bundles)
  await writeFile(overlay, '[]')
  const base = loadProfileDirectory('dsh', dir, installAnchor)
  const before = composeEntries(base.layers.map((l: any) => l.patches)).filter((e: any) =>
    presets.includes(e.id)
  )
  assert.equal(before.length, 5)
  const edits = (maxTokens: number) =>
    structuredClone(before).map((row: any) => {
      basic(row).config = { maxTokens, headroomTokens: 1024, thresholdRatio: 0.75 }
      return { id: row.id, config: row.config }
    })
  const probe = (initial: any, expected: number, limit = 512) => {
    const list = readProfilePatches('dsh', context, initial)
    const actual = composeEntries([list]).filter((e: any) => presets.includes(e.id))
    assert.equal(actual.length, 5)
    for (const row of actual) {
      const original = before.find((e: any) => e.id === row.id)
      const info = basic(row)
      assert.deepEqual(
        info.config,
        expected
          ? {
              maxTokens: expected,
              headroomTokens: 1024,
              thresholdRatio: 0.75
            }
          : {
              maxTokens: 4096,
              headroomTokens: 0,
              thresholdRatio: 0.8,
              // DSH refuses a summary with less room than this above the 80%
              // threshold, so a small window asks for only what it can give.
              minSummaryTokens: 1229,
              modelPolicies: [
                {
                  provider: 'ag-1',
                  model: 'shared',
                  maxTokens: limit,
                  minSummaryTokens: Math.min(limit, 1229)
                },
                { provider: 'ag-2', model: 'shared', maxTokens: 32768 - 4096, minSummaryTokens: 1229 }
              ]
            }
      )
      delete info.config
      // Include expressions, tool registration, order and every other
      // attribute of the vendor declarations must survive the round trip.
      assert.deepEqual(row, original)
    }
  }
  const boot = defaults(dir)
  probe(boot, 0)
  const manifest = await readFile(join(dir, 'package.json'), 'utf8')
  for (const [local, global] of [
    [0, 0],
    [128, 0],
    [128, 64]
  ]) {
    const profileText = JSON.stringify(local ? edits(local) : [])
    const homeText = JSON.stringify(global ? edits(global) : [])
    await writeFile(patchPath, profileText)
    await writeFile(homePath, homeText)
    const expected = global || local
    const initial = defaults(dir)
    probe(initial, expected)
    for (const disabled of [true, false]) {
      await writeFile(
        patchPath,
        JSON.stringify([...JSON.parse(profileText), { id: 'agent-default-model', disabled }])
      )
      probe(undefined, expected)
    }
    await writeFile(patchPath, profileText)
    await writeFile(homePath, '[')
    assert.throws(() => readProfilePatches('dsh', context))
    await writeFile(homePath, homeText)
    probe(undefined, expected)
    probe(defaults(dir, 256), expected, 256)
    probe(undefined, expected, 256)
    assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), manifest)
    assert.equal(await readFile(patchPath, 'utf8'), profileText)
    assert.equal(await readFile(homePath, 'utf8'), homeText)
  }
})

test('a foreign bundle with the reserved name is not selected or overwritten', async t => {
  const home = await scratch(t)
  const dir = join(home, 'profiles', 'desktop')
  const path = join(home, 'profiles', 'node_modules', '@getag', 'desktop-summary-defaults')
  initProfile(dir, PROFILE_TEMPLATES.web.bundles)
  const manifest = await readFile(join(dir, 'package.json'), 'utf8')
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'package.json'), '{}')
  await writeFile(join(path, 'defaults.patch.yml'), '[]')
  assert.throws(() => defaults(dir), /verify the desktop summary/)
  assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), manifest)
  assert.equal(await readFile(join(path, 'package.json'), 'utf8'), '{}')
  assert.equal(await readFile(join(path, 'defaults.patch.yml'), 'utf8'), '[]')
})
