import { nativePage, root, sendNative } from './harness-page.mjs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir } from 'node:fs/promises'
import { Connection } from '../../src/main/client.ts'
import { session } from '../fixture.ts'
import { listenLocal } from '../../src/main/loopback.ts'
import assert from 'node:assert/strict'

const device = session()
const model = 'ag-claude'
const out = join(root, '.tmp-native')
await mkdir(out, { recursive: true })
const calls = []
const server = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + device.access)
    return res.writeHead(403).end()
  const bytes = []
  for await (const b of req) bytes.push(b)
  const payload = JSON.parse(Buffer.concat(bytes).toString())
  const names = (payload.tools ?? []).map(n => n.function.name)
  const values = payload.messages.filter(m => m.role === 'tool')
  const title = !names.length
  calls.push({
    model: payload.model,
    tools: names,
    results: values.length,
    read: JSON.stringify(values).includes('orchid,17')
  })
  console.log(JSON.stringify(calls.at(-1)))
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-sample',
      created: 100000,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta, finish_reason }]
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  if (title || values.length) {
    res.write(frame({ content: title ? 'Read counts' : calls.at(-1).read ? 'READ_OK_43' : 'READ_DENIED' }))
    res.write(frame({}, 'stop'))
  } else {
    res.write(
      frame({
        tool_calls: [
          {
            index: 0,
            id: 'call_' + randomUUID().replaceAll('-', ''),
            type: 'function',
            function: { name: 'read', arguments: JSON.stringify({ file_path: 'counts.csv' }) }
          }
        ]
      })
    )
    res.write(frame({}, 'tool_calls'))
  }
  res.end('data: [DONE]\n\n')
})
const port = await listenLocal(server)
const connection = new Connection('http://127.0.0.1:' + port, device, async () => {})
try {
  await nativePage(
    connection,
    [
      { id: model, images: false },
      { id: 'gpt-contract', images: false }
    ],
    model,
    async ({ tab, input, errors, usage }) => {
      if (process.argv.includes('--ask')) {
        await tab.getByText('工作区内修改', { exact: true }).first().click()
        await tab.getByText('每次询问', { exact: true }).last().click()
        await tab.waitForTimeout(600)
      }
      await sendNative(tab, input, 'Read counts.csv and add the two counts.')
      await tab
        .getByText(/READ_OK_43|READ_DENIED|批准|允许一次|拒绝|出错|请求失败|发生错误/)
        .first()
        .waitFor({ timeout: 13000 })
        .catch(() => {})
      await tab.waitForTimeout(600)
      if (process.argv.includes('--ask')) {
        const compact = (await tab.locator('body').innerText()).replaceAll(/\s+/g, '')
        assert.ok(compact.includes('read{"file_path":"counts.csv"}'))
        await tab.getByRole('button', { name: '允许一次', exact: true }).click({ timeout: 5500 })
        await tab.getByText('READ_OK_43', { exact: true }).last().waitFor({ timeout: 12000 })
      }
      await tab.screenshot({ path: join(out, 'execution.png') })
      console.log(
        JSON.stringify({ summary: (await tab.locator('body').innerText()).slice(-620), usage, errors })
      )
    },
    process.env.AG_SHIPPED
  )
} finally {
  await connection.stop()
  server.close()
  server.closeAllConnections()
}
assert.ok(calls.length)
