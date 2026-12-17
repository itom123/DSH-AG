// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { markWorkbenchPlatform } from '../src/main/platform-mark.ts'

test('the mark is set at once, or when the root appears', () => {
  const events: string[] = []
  const later: (() => void)[] = []
  const window = {
    addEventListener: (type: string, listener: () => void) => {
      events.push(type)
      later.push(listener)
    }
  } as unknown as Window
  const root = { dataset: {} as DOMStringMap }
  const present = { documentElement: root } as unknown as Document
  markWorkbenchPlatform(present, window, 'win32')
  assert.equal(root.dataset.platform, 'win32')
  assert.deepEqual(events, [])

  // A preload can run before the parser creates <html>.
  const pending: { documentElement: typeof root | null } = { documentElement: null }
  markWorkbenchPlatform(pending as unknown as Document, window, 'darwin')
  assert.deepEqual(events, ['DOMContentLoaded'])
  const created = { dataset: {} as DOMStringMap }
  pending.documentElement = created
  for (const listener of later) listener()
  assert.equal(created.dataset.platform, 'macos')
})

test("the shortcut client runs as Desktop on each marked platform", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/platform-mark.test.ts:25 | Installed shortcut detector extraction/evaluation or exact client/asset inventory unavailable. Needs public environment detector plus exact-source packaged assets.")
})

test("DSH singles out only darwin, so the marks switch on no macOS window chrome", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/platform-mark.test.ts:43 | Read-only exact client/asset data-platform inventory; no evaluation in this case. Exact-source packaged inventory is absent. Do not substitute an old rc.1 install or drop the positive known-user assertions.")
})
