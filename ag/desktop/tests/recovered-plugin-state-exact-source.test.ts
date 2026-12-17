// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { permissions } from '../runtime/presets.mjs'
import { resumeRows, resumeRowsFor, resumeSettings } from '../runtime/ag-ui/quit-inspection.mjs'
const require = createRequire(import.meta.url)
const RESUME = '@deepseek-ai/dsh-session-auto-resume'

test('with auto-resume on, the AG overlay still asks before every continuation, whatever profile or home patches say', async () => {
  const { initProfile, readProfilePatches, composeEntries } =
    (await import('@deepseek-ai/dsh-app-boot')) as any
  const { PROFILE_TEMPLATES } = (await import('@deepseek-ai/dsh-official-bundles')) as any
  const { default: SessionAutoResume } = (await import('@deepseek-ai/dsh-session-auto-resume')) as any
  const home = await mkdtemp(join(tmpdir(), 'ag-resume-'))
  try {
    // The person turned the bundle on; a later edit asks to resume unattended.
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
    // The overlay the Host writes: the person's own limits, both policies ask.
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
    assert.deepEqual(forced.config, { concurrency: 4, policy: 'ask', unsettledPolicy: 'ask' })
    const config = SessionAutoResume.Config(forced.config)
    assert.deepEqual([config.policy, config.unsettledPolicy, config.concurrency], ['ask', 'ask', 4])
    // Without the person's limits the row is the fixed policy alone.
    assert.deepEqual(resumeRowsFor(undefined), resumeRows)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
