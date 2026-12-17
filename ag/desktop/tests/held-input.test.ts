// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'

test("pinned prompt, claim, return, cancel, check and explicit resend once en", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:141 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("pinned prompt, claim, return, cancel, check and explicit resend once zh", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:141 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("different message after switch and restored session never carries the held input", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:242 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("an exact copy of the notice from another handler cannot prove refusal, even on the same session", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:259 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("an enqueue while an empty continuation is held is not a returned claim", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:305 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("a mixed claim retires only personal input, preserves injected work and does not expose its text", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:321 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("Stop with keepInbox during the check cancels just this claim, even with another wake", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:352 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("repeated overdue recovery waits, other sessions run, then the reminder and the due occurrence each run once", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:382 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("stopping the backoff cancels the claimed reminder, with no timed request after release", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:472 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("a missed cancellation cannot authorize that ID after repair", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:495 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("a manual wake during the reminder wait rechecks promptly without resetting unrelated work", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:516 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("held controls use only an empty current editor, remove survives remount, neither action submits", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:536 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("restore at either side of return and after missed cancellation fences the original ID only", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:661 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("Stop before pre-step survives an interrupted return, a later wake and a different agent", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:706 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("revocation during assembly and manager replacement during a check cannot inherit approval", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:733 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("one-shot wake retains only the manual draft, even after restart, late retry and same-body resend", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:852 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("recurring rechecks stay in one turn, a manual wake retains a draft, each occurrence enters once", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:876 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("floor during manual assembly cannot overlap an outstanding delivery", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:899 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("relay ahead of a reminder with a queued person and repair", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:926 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("relay ahead of a reminder with a queued person and stop", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:926 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("relay ahead of a reminder with a queued person and dispose", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:926 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("orphan flush cannot ride along with manual work or a new receipt", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:984 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("orphan write cannot ride along with manual work or a new receipt", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:984 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("orphan suppressed cannot ride along with manual work or a new receipt", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:984 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("Stop during a pending receipt does not wait for the write or permit a late send", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:1019 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("restore a committed delivery from the exact receipt when the log ends before local confirmation", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:1040 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("same-session unconfirmed stale queue is never mistaken for a new personal wake", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:1056 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("idle disposal keeps a held reminder while an explicit removal remains final", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:1076 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})

test("independent hosts can cancel or release the same reminder ID without sharing a guard or timer", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/held-input.test.ts:1095 | Injects private ReactLoopAgent, inbox fold, SessionCommandController, ScheduleRuntime; extracts Session echo and replaces agent.step. Needs public Host/controller/scheduler with real claim, receipt, cancel and persistence.")
})
