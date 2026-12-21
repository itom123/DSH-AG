import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserMessage, isAgentLoopRequest, markAgentLoopRequest } from '@deepseek-ai/dsh-llm'

const { gateway } = await import('../runtime/ag-ui/' + 'gateway.mjs')

test('gateway uses the pinned identity marker and immutable user-message constructor', () => {
  const request = {
    provider: 'fixture-provider',
    model: 'fixture-model',
    messages: []
  }
  assert.equal(isAgentLoopRequest(request), false)
  assert.equal(markAgentLoopRequest(request), request)
  assert.equal(isAgentLoopRequest(request), true)
  assert.equal(
    isAgentLoopRequest({ provider: 'fixture-provider', model: 'fixture-model', messages: [] }),
    false
  )

  const source = { kind: 'user' as const }
  const messages = [
    createUserMessage({ source, content: [{ type: 'text', text: 'fixture prompt' }] }),
    createUserMessage({
      source,
      content: [
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' }
      ]
    })
  ]
  for (const message of messages) {
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, 'user')
    assert.equal(message.id.length > 0, true)
    assert.ok(Object.isFrozen(message))
    assert.ok(Object.isFrozen(message.content))
    assert.notEqual(message.source, source)
  }
})

test('gateway keeps the AG request hook wired to the DSH loop marker', async () => {
  const source = await (
    await import('node:fs/promises')
  ).readFile(new URL('../runtime/ag-ui/gateway.mjs', import.meta.url), 'utf8')
  assert.match(
    source,
    /isAgentLoopRequest\(options\) && \(!loop \|\| !loop\.signal\)/,
    'U3 gateway seam: AG no longer rejects unowned agent-loop requests'
  )
  assert.match(
    source,
    /const userInput = message =>[\s\S]*?message\.source\?\.kind === 'user'/,
    'U3 gateway seam: AG user-message admission no longer checks the DSH user source'
  )
  assert.equal(typeof gateway, 'function')
})
