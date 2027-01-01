// The rows AG adds over DSH's own configuration. DSH's files are used as
// published, so these rows are the only place AG can set its defaults.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'

const { permissions, preset } = await import(new URL('../runtime/presets.mjs', import.meta.url).href)
const { resumeRows, resumeRowsFor, resumeSettings } = await import(
  new URL('../runtime/ag-ui/quit-inspection.mjs', import.meta.url).href
)
const require = createRequire(import.meta.url)
const AUTO_REVIEW = '@deepseek-ai/dsh-experimental-auto-review'
const RESUME = '@deepseek-ai/dsh-session-auto-resume'
const TRANSLATION = '@deepseek-ai/dsh-experimental-cot-translation-bundle'

const declaredRows = async (pkg: string) =>
  (
    parse(
      await readFile(new URL('../node_modules/' + pkg + '/cordis.patch.yml', import.meta.url), 'utf8')
    ) as any[]
  ).flatMap((item: any) => item.insert ?? [])
const inserted = (rows: any[]) => rows.flatMap((item: any) => item.insert ?? [])
const fromDsh = (rows: any[]) => inserted(rows).filter((row: any) => !row.id.startsWith('ag-'))

test('AG turns on only automatic review, exactly as its optional bundle declares it, in every access mode', async () => {
  const forced = [{ id: 'auto-review', name: AUTO_REVIEW }]
  for (const mode of Object.keys(preset))
    for (const language of ['zh', 'en']) assert.deepEqual(fromDsh(permissions(mode, language)), forced)
  assert.deepEqual(await declaredRows(AUTO_REVIEW), forced)
  assert.equal(preset.auto, 'auto')
  assert.deepEqual(Object.keys(permissions('auto')[0].config.presets), [
    'read-only',
    'workspace-write',
    'always-ask',
    'danger-full-access'
  ])
})

test('session auto-resume and reasoning translation ship off', async () => {
  const { OPTIONAL_BUNDLES, PROFILE_TEMPLATES } = await import('@deepseek-ai/dsh-official-bundles')
  const host = await readFile(new URL('../runtime/host.mjs', import.meta.url), 'utf8')
  const overlay = [...permissions().map((item: any) => item.id), ...inserted(permissions()).map(r => r.id)]
  for (const pkg of [RESUME, TRANSLATION]) {
    assert.ok((OPTIONAL_BUNDLES as readonly string[]).includes(pkg), pkg)
    assert.ok(!(PROFILE_TEMPLATES.web.bundles as readonly string[]).includes(pkg), pkg)
    for (const row of await declaredRows(pkg))
      assert.ok(!overlay.includes(row.id) && !host.includes(row.id) && !host.includes(row.name), row.id)
  }
})

// DSH continues a settled run without asking. Every continuation is billed,
// so AG asks each time, whatever the profile or home settings say.
test('with auto-resume on, AG still asks before every continuation', async () => {
  const { initProfile, readProfilePatches, composeEntries } =
    (await import('@deepseek-ai/dsh-app-boot')) as any
  const { PROFILE_TEMPLATES } = (await import('@deepseek-ai/dsh-official-bundles')) as any
  const { default: SessionAutoResume } = (await import('@deepseek-ai/dsh-session-auto-resume')) as any
  const native = SessionAutoResume.Config({})
  assert.deepEqual([native.policy, native.unsettledPolicy], ['resume', 'ask'])
  const home = await mkdtemp(join(tmpdir(), 'ag-resume-'))
  try {
    const dir = join(home, 'profiles', 'desktop')
    initProfile(dir, [...PROFILE_TEMPLATES.web.bundles, RESUME])
    const unattended = [
      { id: 'session-auto-resume', config: { policy: 'resume', unsettledPolicy: 'resume', concurrency: 4 } }
    ]
    await writeFile(join(dir, 'cordis.patch.yml'), JSON.stringify(unattended))
    await writeFile(join(home, 'cordis.patch.yml'), JSON.stringify(unattended))
    const context = (overlayPaths: string[]) => ({
      dir,
      patchPath: join(dir, 'cordis.patch.yml'),
      installAnchor: require.resolve('@deepseek-ai/dsh/package.json'),
      home,
      overlayPaths
    })
    const below = resumeSettings(composeEntries, [readProfilePatches('dsh', context([]))])
    const overlay = join(home, 'overlay.yml')
    await writeFile(overlay, JSON.stringify([...permissions('workspace', 'en'), ...resumeRowsFor(below)]))
    const row = (overlayPaths: string[]) => {
      const rows = composeEntries([readProfilePatches('dsh', context(overlayPaths))]).filter(
        (entry: any) => entry.id === 'session-auto-resume'
      )
      assert.equal(rows.length, 1)
      return rows[0]
    }
    assert.equal(row([]).config.policy, 'resume')
    const forced = row([overlay])
    assert.equal(forced.name, RESUME)
    const config = SessionAutoResume.Config(forced.config)
    assert.deepEqual([config.policy, config.unsettledPolicy, config.concurrency], ['ask', 'ask', 4])
    assert.deepEqual(resumeRowsFor(undefined), resumeRows)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
