import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const { compile, engine } = await import(new URL('../scripts/installer-helper.mjs', import.meta.url).href)

// Invented releases in a temporary folder, with their own Start menu folder and
// registry key. Covers install, upgrade, repair, trial and removal, a stop or a
// killed process at every step, files in use, damaged setups and foreign files.
test(
  'setup changes a program folder completely or not at all',
  { skip: process.platform !== 'win32', concurrency: true },
  async t => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'ag-eng-')))
    t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }))
    const exe = join(dir, 'f.exe')
    compile(
      exe,
      [
        ...engine,
        'InstallShell.cs',
        'PackPayload.cs',
        fileURLToPath(new URL('lab/installer-engine.cs', import.meta.url))
      ],
      ['/main:EngineFixture', '/reference:Microsoft.CSharp.dll']
    )
    const cases = ['personal', 'employee'].flatMap(edition =>
      ['kernel', 'steps'].map(mode => [edition, mode])
    )
    await Promise.all(
      cases.map(args =>
        t.test(args.join(' '), async t => {
          const { stdout } = await run(exe, args, { windowsHide: true, timeout: 180000 }).catch(error =>
            assert.fail(error.stdout || error.message)
          )
          // Windows has no registry transactions inside an app container.
          if (stdout.startsWith('SKIP') && args[1] === 'kernel') return t.skip(stdout.trim())
          assert.match(stdout, /^PASS 26$/m)
        })
      )
    )
  }
)
