// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'

test("only four saved-allow strings change, leaving denied apps and native actions intact", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/device-copy.test.ts:28 | Removed savedAppPermission/compactGuide transforms. Needs an explicit product decision for replacement copy APIs; do not resurrect stock transforms.")
})

test("a missing or duplicated locale entry stops the copy transform", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/device-copy.test.ts:50 | Removed savedAppPermission/compactGuide transforms. Needs an explicit product decision for replacement copy APIs; do not resurrect stock transforms.")
})

test("the device guide adds one sentence on switching, stopping and removing queued messages", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/device-copy.test.ts:58 | Removed savedAppPermission/compactGuide transforms. Needs an explicit product decision for replacement copy APIs; do not resurrect stock transforms.")
})
