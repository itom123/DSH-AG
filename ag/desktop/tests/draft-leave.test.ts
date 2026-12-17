// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'

test("the staged conversation client keeps a left Session’s draft writer until its send settles", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:14 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("a message accepted after its Session was left stores the emptied draft once, then unbinds", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:45 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("a refused, failed or cancelled send leaves the stored draft as it was", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:65 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("leaving with no send in flight unbinds at once, exactly as upstream", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:82 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("returning before the answer keeps the view’s writer; edits after it are the view’s to store", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:98 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("leaving twice before the answer still writes the answer once and then unbinds", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:120 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("a command accepted after leaving keeps only what DSH retains, and other Sessions are untouched", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:137 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("a composer left during a send reads the settled draft at once, then stops", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:229 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("a composer left outside a send stops at once, and a returning one takes over", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:254 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})

test("a composer left during a send never restores, and a failed write does not warn", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/draft-leave.test.ts:278 | Retired draft-leave-kit and extracted/staged editor/SubmitMachine; needs public draft lifetime/collect and acceptance/receipt integration.")
})
