// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import messages from '../src/en.json' with { type: 'json' }
const local = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')

test('every new panel string has an English entry', async () => {
  for (const file of [
    '../src/native/library.jsx',
    '../src/native/recovery.jsx',
    '../src/native/context.jsx'
  ]) {
    const source = await local(file)
    for (const match of source.matchAll(/\btr\(\s*(['"])((?:\\.|(?!\1).)*?)\1/gu))
      if (/\p{Script=Han}/u.test(match[2]))
        assert.ok(Object.hasOwn(messages, match[2]), file + ': ' + match[2])
  }
})

test("installed slash commands reach the Host through commands.execute, outside session.prompt", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:135 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("pinned commands: only handlers that start no model request run behind an unconfirmed prompt", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:186 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("every renderer path that sends a prompt or a command line is accounted for", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:237 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a charged or unknown command waits for an explicit release, a free one never does", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:301 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("the staged DSH command client checks the shared ledger before commands.execute", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:392 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a handoff behind an unconfirmed prompt of the target waits for the explicit choice", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:464 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("an unconfirmed handoff keeps its request ID: late admission plus retry stays one message", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:492 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a handoff identical to the target composer prompt reuses that prompt ID", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:521 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("subagent targets never reuse an ID; a Host refusal is definite, a transport failure is not", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:546 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("the handoff receipt is bounded at 15 seconds and the ledger keeps no text", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:570 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("the handoff preview marks the target’s estimated occupancy and leaves its limit unmarked", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:691 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("the library handoff panel sends through the target ledger and asks before a separate message", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:700 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("the library handoff panel retries an unconfirmed receipt under the same request ID", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:728 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a refused slash command needs fresh confirmation after changing arguments", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:826 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a refused slash command needs fresh confirmation after changing attachment", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:826 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a refused slash command needs fresh confirmation after changing command", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:826 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a refused slash command needs fresh confirmation after changing retyped", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:826 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a storage confirmation cannot run an edited slash command", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:848 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a full confirmation cannot run an edited slash command", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:848 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a prompt confirmation cannot run an edited slash command", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:848 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("the recovery dock reviews a refused command and runs it only after explicit confirmation", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:881 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("a consumed bare command is typed again after the review, never replayed", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:905 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("context detail hides invalid last input even with a valid estimate", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:966 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("context detail keeps a measured zero separate from the estimate", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:973 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("compaction warns that the last reply’s model and group can differ from the selection", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:978 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("compacting from the context dialog behind an unconfirmed prompt needs its warned confirmation", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:1002 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("the context dialog warns before compacting when a prompt turns unconfirmed meanwhile", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:1018 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})

test("with nothing unconfirmed the context dialog compacts exactly as before", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/admission-entries.test.ts:1030 | Narrowed admission-kit omits renderer bundle; removed command/permission transforms and installed-code compilation. Needs public cross-entry command/handoff/context controllers.")
})
