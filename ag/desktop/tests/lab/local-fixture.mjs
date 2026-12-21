import { join, dirname } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { zstdCompressSync } from 'node:zlib'

// Entire synthetic profile. None of these tests may enumerate a real home.
export async function localFixture(home) {
  const put = async (name, data) => {
    const path = join(home, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data, { flag: 'wx' })
  }
  const question = 'LocalPlan43 · verify counts'
  const answer = 'ImportedAnswer43 · 19 + 24 = 43'
  const iso = '2026-02-01T10:12:32.000Z'
  const user = { role: 'user', content: [{ type: 'text', text: question }] }
  const assistant = {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'HiddenReasoning' },
      { type: 'text', text: answer },
      { type: 'tool_use', name: 'write', input: { file: 'NeverReplay' } }
    ]
  }
  const payload = [{ role: 'developer', content: 'BlockedDeveloper' }, user, assistant]
  const codex = [
    { type: 'session_meta', payload: { cwd: 'PrivateFolder' } },
    { type: 'response_item', payload: { type: 'function_call_output', output: 'NeverReplay' } },
    ...payload.map(m => ({ type: 'response_item', timestamp: iso, payload: { type: 'message', ...m } })),
    {
      type: 'response_item',
      timestamp: iso,
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'api_key=simulatedOnly12345678' }]
      }
    }
  ]
    .map(r => JSON.stringify(r))
    .join('\n')
  const dsh = [
    { type: 'session', version: 4 },
    ...payload.map(m => ({ type: m.role + '/message', time: Date.parse(iso), data: { message: m } }))
  ]
  await put('.codex/sessions/2026/02/01/rollout-2026-02-01-test.jsonl', codex)
  await put('.codex/archived_sessions/rollout-2026-02-01-test.jsonl', codex)
  await put(
    '.claude/projects/example/12345678-1234-1234-abcd-123456789abc.jsonl',
    payload.map(message => JSON.stringify({ type: message.role, timestamp: iso, message })).join('\n')
  )
  await put('.dsh/sessions/project/session/session.v2.jsonl', '{}')
  await put(
    '.dsh/sessions/project/session/session.v4.jsonl.zstd',
    Buffer.concat(dsh.map(r => zstdCompressSync(JSON.stringify(r) + '\n')))
  )
  await mkdir(join(home, '.dsh/sessions/.segments'), { recursive: true })
  const a = new DatabaseSync(join(home, '.dsh/sessions/.segments/sessions.sqlite'))
  try {
    a.exec(
      "CREATE TABLE session_summary(session_id,last_event_time,cwd);INSERT INTO session_summary VALUES('example',9000,'Demo');CREATE TABLE session_events(session_id,seq,type,time,codec,data)"
    )
    for (const [i, m] of dsh.entries())
      if (i)
        a.prepare('INSERT INTO session_events VALUES(?,?,?,?,?,?)').run(
          'example',
          i,
          m.type,
          m.time,
          1,
          zstdCompressSync(JSON.stringify(m.data))
        )
  } finally {
    a.close()
  }
  await mkdir(join(home, '.t3/userdata'), { recursive: true })
  const b = new DatabaseSync(join(home, '.t3/userdata/statev2.sqlite'))
  try {
    b.exec(
      'CREATE TABLE orchestration_v2_projection_threads(thread_id,title,updated_at,deleted_at);CREATE TABLE orchestration_v2_projection_messages(thread_id,role,created_at,payload_json,streaming);CREATE TABLE projection_threads(thread_id,title,updated_at,deleted_at);CREATE TABLE projection_thread_messages(thread_id,role,created_at,text,is_streaming)'
    )
    b.prepare('INSERT INTO orchestration_v2_projection_threads VALUES(?,?,?,NULL)').run(
      'example',
      'Studio plan',
      iso
    )
    b.prepare('INSERT INTO projection_threads VALUES(?,?,?,NULL)').run('old', 'Earlier study', iso)
    for (const m of payload) {
      b.prepare('INSERT INTO orchestration_v2_projection_messages VALUES(?,?,?,?,0)').run(
        'example',
        m.role,
        iso,
        JSON.stringify({
          text: m.role === 'user' ? question : m.role === 'assistant' ? answer : 'Hidden',
          context: 'NeverReplay'
        })
      )
      b.prepare('INSERT INTO projection_thread_messages VALUES(?,?,?,?,0)').run(
        'old',
        m.role,
        iso,
        m.role === 'user' ? question : m.role === 'assistant' ? answer : 'Hidden'
      )
    }
  } finally {
    b.close()
  }
}
