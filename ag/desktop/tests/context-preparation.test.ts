import assert from 'node:assert/strict'
import test from 'node:test'

const boundary = '../runtime/ag-ui/retry.mjs'
const { requestContext } = await import(boundary)
const unavailable = () => Error('catalogChanged')
const prepare = (
  exchange: unknown,
  signal: AbortSignal,
  verifyOnly = false,
  english = true,
  employee = false
): Promise<unknown> =>
  requestContext(exchange, { type: 'ag:context', verifyOnly }, signal, english, unavailable, employee)

test('preparation allows a slow catalog read plus publication exactly once per check', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const [read, publish] of [
    [12000, 42],
    [8500, 2000],
    [14999, 14999],
    [14999 + 129999, 14999]
  ]) {
    for (const verifyOnly of [false, true]) {
      const seen: boolean[] = []
      let published = 0
      const result = verifyOnly ? { verified: true } : { context: 'synthetic memory' }
      const answer = prepare(
        (message: { verifyOnly: boolean }, signal: AbortSignal) => {
          seen.push(message.verifyOnly)
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(Error('Request closed')), { once: true })
            setTimeout(() => {
              published++
              setTimeout(() => resolve(result), publish)
            }, read)
          })
        },
        new AbortController().signal,
        verifyOnly,
        true,
        read > 15000
      )
      t.mock.timers.tick(read)
      t.mock.timers.tick(publish)
      assert.deepEqual(await answer, result)
      assert.deepEqual(seen, [verifyOnly])
      assert.equal(published, 1)
      t.mock.timers.tick(60000)
      assert.equal(seen.length, 1)
    }
  }
})

test('preparation distinguishes cancellation, lost access, memory, quota and expiration without resubmission', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const english of [true, false]) {
    for (const [error, message] of [
      ['quota', /usage limit|用量/],
      ['access', /account access|账号权限/],
      ['memory', /preferences|会话偏好/],
      ['timeout', /timed out|超时/],
      ['offline', /reach AG|连接 AG/],
      ['catalogChanged', /catalogChanged/]
    ] as const) {
      let sent = 0
      await assert.rejects(
        prepare(
          async () => {
            sent++
            return { error }
          },
          new AbortController().signal,
          false,
          english
        ),
        message
      )
      assert.equal(sent, 1)
    }
    await assert.rejects(
      prepare(async () => ({ context: 'not verified' }), new AbortController().signal, true, english),
      /catalogChanged/
    )
    for (const employee of [true, false])
      for (const action of ['cancel', 'timeout', 'cancel-before', 'both']) {
        const caller = new AbortController()
        let sent = 0
        if (action === 'cancel-before') caller.abort()
        const result = prepare(
          (_: unknown, signal: AbortSignal) =>
            new Promise((_, reject) => {
              sent++
              signal.addEventListener('abort', () => reject(Error('Request closed')), { once: true })
            }),
          caller.signal,
          true,
          english,
          employee
        )
        const rejected = assert.rejects(
          result,
          action === 'timeout' ? /timed out|超时/ : { name: 'AbortError' }
        )
        t.mock.timers.tick(action === 'cancel' ? 1500 : employee ? 180000 : 60000)
        if (action === 'cancel' || action === 'both') caller.abort()
        await rejected
        assert.equal(sent, action === 'cancel-before' ? 0 : 1)
      }
  }
})
