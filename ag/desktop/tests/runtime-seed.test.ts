// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'

test("win32 seeds only a new production runtime and the normal build reuses it", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/runtime-seed.test.ts:74 | Evaluates removed build-pnpm implementation. Historical seeding tool is outside AG source payload; no source-build tooling changes authorized.")
})

test("darwin seeds only a new production runtime and the normal build reuses it", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/runtime-seed.test.ts:74 | Evaluates removed build-pnpm implementation. Historical seeding tool is outside AG source payload; no source-build tooling changes authorized.")
})

test("failed, partial and ambiguous seeds cannot publish the install fingerprint", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/runtime-seed.test.ts:106 | Evaluates removed build-pnpm implementation. Historical seeding tool is outside AG source payload; no source-build tooling changes authorized.")
})

test("refuse stale stamps, foreign paths and online seed context", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/runtime-seed.test.ts:124 | Evaluates removed build-pnpm implementation. Historical seeding tool is outside AG source payload; no source-build tooling changes authorized.")
})
