import test from 'node:test'
import assert from 'node:assert/strict'
import { replyDiagram } from './studio-diagram.mjs'
import { visualContext } from '../../runtime/ag-ui/workflows.mjs'

// Request shapes recorded from the pinned DSH Host in a hidden diagram run.
const system = { role: 'system', content: 'You are a coding agent.\n\n' + visualContext }
const reminder = {
  role: 'user',
  content: [
    {
      type: 'text',
      text: '<system-reminder>\nTime sampled while preparing turn 1, step 1.\n</system-reminder>'
    }
  ]
}
const prompt = 'NestedAudit-inherit-43. Validate 17 plus 26 and report.'
const tools = ['read', 'subagent'].map(name => ({ type: 'function', function: { name } }))

async function reply(messages) {
  const events = []
  const res = {
    destroyed: false,
    body: '',
    setHeader() {},
    write(part) {
      this.body += part
    },
    end(part = '') {
      this.body += part
    }
  }
  const body = JSON.stringify({ model: 'claude-contract', messages, tools })
  await replyDiagram([Buffer.from(body)], res, events)
  return { event: events.at(-1), body: res.body }
}

test('a delegated subagent turn is nested even when the system prompt names stateDiagram-v2', async () => {
  assert.ok(visualContext.includes('stateDiagram-v2'))
  const delegated = {
    role: 'user',
    content: [
      { type: 'text', text: 'Agent lead sent a message: ' },
      { type: 'text', text: prompt },
      { type: 'text', text: 'Your final answer is delivered automatically if your parent is still online.' }
    ]
  }
  const { event, body } = await reply([system, delegated, reminder])
  assert.equal(event.nested, true)
  assert.equal(event.task, 'inherit')
  assert.ok(body.includes('ChildEvidence43-inherit'))
})

test('the parent step that delegated stays a parent turn', async () => {
  const { event } = await reply([
    system,
    { role: 'user', content: [{ type: 'text', text: 'Diagram-inherit · 核对 counts.csv，总计应为 43。' }] },
    reminder,
    {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'subagent', arguments: JSON.stringify({ name: 'diagram-inherit', prompt }) }
        }
      ]
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'started subagent diagram-inherit' }
  ])
  assert.equal(event.nested, false)
  assert.equal(event.task, 'inherit')
})
