import test from 'node:test'
import assert from 'node:assert/strict'
import { finish, group, model, open, other, provider, text, tool } from './stock-loop-fixture.ts'

for (const guarded of [false, true])
  for (const capped of [false, true]) {
    test(
      'stock public loop step 20 ' + (capped ? 'capped' : 'completed') + ' guarded=' + guarded,
      async t => {
        const a = await open(t, guarded)
        const steps = Array.from({ length: 19 }, (_, n) => n + 1)
        a.replies.push(
          ...steps.map(step => tool(step)),
          capped
            ? [...text('answer').slice(0, -1), ...tool(20, 1).slice(0, -1), finish('max-tokens')]
            : text('answer')
        )
        assert.deepEqual(await a.send(), { kind: capped ? 'max-tokens' : 'completed' })
        assert.equal(a.events('user/message').length, 1)
        assert.equal(a.events('tool/result').length, 19)
        assert.deepEqual(a.effects, steps)
        assert.deepEqual(
          a.calls.map(c => c.model),
          Array(20).fill(model)
        )
        for (const step of steps)
          assert.ok(JSON.stringify(a.calls[step].messages).includes('recorded-' + step))
        const messages = a.events('assistant/message')
        assert.deepEqual(
          messages.map(row => row.data.step),
          [...steps, 20]
        )
        assert.deepEqual(
          messages[19].data.message.content.map((b: any) => [b.type, b.text]),
          [['text', 'answer']]
        )
        await a.agent.whenIdle()
        assert.equal(a.calls.length, 20)
      }
    )
  }

for (const second of ['stop', 'max-tokens']) {
  test('stock earlier cap survives a real same-turn steer ending in ' + second, async t => {
    const a = await open(t, true)
    a.gates.push(() => a.agent.steer(a.message()))
    a.replies.push(text('first', 'max-tokens'), text('second', second))
    assert.deepEqual(await a.send(), { kind: 'max-tokens' })
    assert.equal(a.events('turn/start').length, 1)
    assert.equal(a.events('step/start').length, 2)
    assert.equal(a.events('user/message').length, 2)
    assert.equal(a.calls.length, 2)
    a.replies.push(text('next'))
    assert.deepEqual(await a.send(), { kind: 'completed' })
    assert.equal(a.calls.length, 3)
    assert.deepEqual(a.effects, [])
  })
}

test('stock user stop wins over a capped turn without continuing', async t => {
  const a = await open(t, true)
  a.ctx.on(
    'agent/turn-stopping',
    () => {
      a.agent.cancel({ kind: 'user' })
    },
    { global: true }
  )
  a.replies.push(text('partial', 'max-tokens'))
  const result = await a.send()
  assert.equal(result.kind, 'aborted')
  assert.equal(result.reason.kind, 'user')
  assert.equal(a.events('assistant/message').length, 1)
  assert.equal(a.calls.length, 1)
})

for (const change of ['model', 'withdrawal', 'rates']) {
  test('stock capped answer cannot be retried after ' + change, async t => {
    const a = await open(t, true)
    a.replies.push(tool(1), text('partial', 'max-tokens'))
    assert.deepEqual(await a.send(), { kind: 'max-tokens' })
    if (change === 'model') a.agent.model.select({ provider, model: other })
    else if (change === 'withdrawal') a.publish!({ ...group, models: [] })
    else a.publish!({ ...group, revision: 'f'.repeat(64) })
    assert.equal(a.calls.length, 2)
    const end = await a.send('retry')
    assert.equal(end.error.code, 'UNKNOWN')
    assert.match(end.error.message, /could not be verified/)
    assert.deepEqual(
      a.calls.map(row => row.model),
      [model, model]
    )
    assert.equal(a.events('assistant/message').length, 2)
    assert.deepEqual(a.effects, [1])
  })
}
