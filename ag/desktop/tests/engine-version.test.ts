// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'

test("engine-version covers every local module the node_modules writers load", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/engine-version.test.ts:99 | Removed runtime/build staging helper graph; subprocess recorder uses loader interception. Needs replacement exact-source artifact identity design, outside tooling scope.")
})

test("engine-version keeps the staged copy for unrelated edits", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/engine-version.test.ts:117 | Removed runtime/build staging helper graph; subprocess recorder uses loader interception. Needs replacement exact-source artifact identity design, outside tooling scope.")
})

test("engine-version changes with the install and the platform the patches render for", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/engine-version.test.ts:132 | Removed runtime/build staging helper graph; subprocess recorder uses loader interception. Needs replacement exact-source artifact identity design, outside tooling scope.")
})

test("a new static import in a staging helper fails the coverage check", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/engine-version.test.ts:148 | Removed runtime/build staging helper graph; subprocess recorder uses loader interception. Needs replacement exact-source artifact identity design, outside tooling scope.")
})
