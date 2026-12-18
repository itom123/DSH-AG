import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'

// Shared by instruction-hold.test.ts and lab/instructions-hold.mjs.
type Release = () => unknown

// Windows: ACL entries refuse deletion of one file while reads still work, the
// way a file marked undeletable by a backup or sync tool behaves. NTFS deletes
// a file when the file allows DELETE or its folder allows DELETE_CHILD, and a
// per-user TEMP gives its owner full control, DELETE_CHILD included, of every
// folder in it. So the folder refuses DELETE_CHILD too, to this user, on that
// folder alone: nothing inherits it, and its other files still go. The user
// is named by SID, from System32's whoami: Git Bash puts Git's own whoami,
// which prints a bare name, first on PATH. The release is queued before any
// entry is added, so a setup that fails halfway is undone as well.
export function denyDelete(file: string, releases: Release[]) {
  const folder = dirname(file)
  const icacls = (...args: string[]) => execFileSync('icacls', args, { windowsHide: true, stdio: 'ignore' })
  const whoami = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe')
  const user = execFileSync(whoami, ['/user', '/fo', 'csv', '/nh'], { windowsHide: true }).toString()
  const sid = /"(S-1-[\d-]+)"\s*$/.exec(user)?.[1]
  if (!sid) throw Error('whoami /user printed no SID')
  let done = false
  const release = () => {
    if (done) return
    done = true
    icacls(folder, '/remove:d', '*' + sid)
    // A file that is gone was deleted after all; the test's assertion says so.
    if (existsSync(file)) icacls(file, '/remove:d', '*' + sid)
  }
  releases.push(release)
  icacls(file, '/deny', '*' + sid + ':(DE)')
  icacls(folder, '/deny', '*' + sid + ':(DC)')
  return release
}

// Runs a test body, then every queued release, newest first, whatever failed
// before. The first failure is the test's error, so a release that fails as
// well (a locked file that is gone, say) never hides the body's assertion; it
// is a diagnostic beside it. A release that fails after a passing body fails
// the test.
export async function released(releases: Release[], body: () => unknown, t: Pick<TestContext, 'diagnostic'>) {
  const errors: unknown[] = []
  try {
    await body()
  } catch (e) {
    errors.push(e)
  }
  while (releases.length) {
    try {
      await releases.pop()!()
    } catch (e) {
      errors.push(e)
    }
  }
  for (const e of errors.slice(1)) t.diagnostic('release also failed: ' + String(e))
  if (errors.length) throw errors[0]
}
