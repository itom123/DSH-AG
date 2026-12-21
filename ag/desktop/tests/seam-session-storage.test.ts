import assert from 'node:assert/strict'
import test from 'node:test'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { validateSessionLog } from '@deepseek-ai/dsh-session-store'

const { prepared } = await import('../runtime/ag-ui/' + 'import-session.mjs')
const cwd = '/synthetic/ag-import-workspace'

test('session storage accepts the minimal AG import and records the rc.1 format version', () => {
  assert.equal(SESSION_FORMAT_VERSION, 4)
  const { header, events } = prepared('codex', [{ role: 'user', text: 'fixture prompt', time: 100 }], cwd)
  assert.equal(header.version, SESSION_FORMAT_VERSION)
  assert.equal(header.cwd, cwd)
  assert.equal(header.isSeeded, false)
  assert.deepEqual(
    events.map((event: { type: string }) => event.type),
    ['turn/start', 'step/start', 'system/message', 'user/message', 'step/end', 'turn/end', 'session/title']
  )
  assert.doesNotThrow(() => validateSessionLog(header, events))
})

test('session storage rejects an AG import with a broken event sequence', () => {
  const { header, events } = prepared('codex', [{ role: 'user', text: 'fixture prompt', time: 100 }], cwd)
  const malformed = structuredClone(events)
  malformed[3].data.role = 'assistant'
  assert.throws(() => validateSessionLog(header, malformed), /role "user"/)
})
