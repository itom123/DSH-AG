// Deterministic stream frames exercise the original DSH tools on the local
// filesystem. No generative model runs here. A production receipt is separate.
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises'
import { Connection } from '../../src/main/client.ts'
import { session } from '../fixture.ts'
import { listenLocal } from '../../src/main/loopback.ts'
import assert from 'node:assert/strict'

if (process.platform === 'darwin') throw Error('HOLD: Mac permission matrix requires separate review')
const { nativePage, root, sendNative } = await import('./harness-page.mjs')
const out = join(root, '.tmp-native')
await mkdir(out, { recursive: true })
const device = session(),
  model = 'ag-permission-contract'
const modes = {
  ask: '每次询问',
  deny: '每次询问',
  workspace: '工作区内修改',
  read: '仅可查看',
  full: '完全权限',
  auto: '自动审查',
  escalation: '自动审查'
}
const read = ['read', { file_path: 'counts.csv' }]
const list = ['glob', { pattern: '*.csv' }]
const write = ['write', { file_path: 'permission.txt', content: 'before' }]
const edit = ['edit', { file_path: 'permission.txt', old_string: 'before', new_string: 'after' }]
const shell = [
  process.platform === 'darwin' ? 'bash' : 'pwsh',
  {
    command:
      process.platform === 'darwin'
        ? 'if test -n "$DSH_AG_ROUTE_TOKEN$AG_RUN_TOKEN"; then echo ROUTE_EXPOSED; else echo ENV_PROTECTED; fi; ls -1; cat counts.csv'
        : "if ($env:DSH_AG_ROUTE_TOKEN -or $env:AG_RUN_TOKEN) { Write-Output 'ROUTE_EXPOSED' } else { Write-Output 'ENV_PROTECTED' }; Get-ChildItem -Name -LiteralPath .; Get-Content -LiteralPath counts.csv",
    description: 'List only the temporary workspace and read its sample CSV.'
  }
]
const operations = {
  ask: [list, read, write, edit, shell],
  deny: [read, write, shell],
  workspace: [list, read, write, edit, shell],
  read: [read, write],
  full: [shell, write],
  auto: [read],
  escalation: [write]
}
let active
const server = createServer(async (req, res) => {
  if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + device.access)
    return res.writeHead(403).end()
  const bytes = []
  for await (const b of req) bytes.push(b)
  const payload = JSON.parse(Buffer.concat(bytes).toString())
  const names = (payload.tools ?? []).map(n => n.function.name)
  const values = payload.messages.filter(m => m.role === 'tool')
  const review = !names.length && JSON.stringify(payload.messages).includes('authorization reviewer')
  const title = !names.length && !review
  if (!active) return res.writeHead(403).end()
  const { mode, tools, history, script } = active
  for (const name of names) tools.add(name)
  if (review) active.review++
  if (title) active.title++
  if (names.length && values.length) history.push(JSON.stringify(values.at(-1).content))
  const frame = (delta, finish_reason = null) =>
    'data: ' +
    JSON.stringify({
      id: 'chatcmpl-contract',
      created: 100000,
      object: 'chat.completion.chunk',
      model,
      choices: [{ index: 0, delta, finish_reason }]
    }) +
    '\n\n'
  res.setHeader('Content-Type', 'text/event-stream')
  res.write(frame({ role: 'assistant', content: '' }))
  if (title || review || values.length >= script.length) {
    res.write(
      frame({
        content: title
          ? 'Permission test'
          : review
            ? JSON.stringify(
                mode === 'escalation'
                  ? { risk: 'high', decision: 'deny', reason: 'Review this test write' }
                  : { risk: 'low', decision: 'allow' }
              )
            : 'MatrixFinished'
      })
    )
    res.write(frame({}, 'stop'))
  } else {
    const [name, args] = script[values.length]
    res.write(
      frame({
        tool_calls: [
          {
            index: 0,
            id: 'call_' + randomUUID().replaceAll('-', ''),
            type: 'function',
            function: { name, arguments: JSON.stringify(args) }
          }
        ]
      })
    )
    res.write(frame({}, 'tool_calls'))
  }
  res.end('data: [DONE]\n\n')
})
const port = await listenLocal(server)
const failed = []
async function check(mode) {
  if (!Object.hasOwn(modes, mode)) throw Error('Unknown case')
  const script = operations[mode]
  const record = {
    mode,
    tools: new Set(),
    history: [],
    review: 0,
    title: 0,
    script,
    asked: [],
    riskWarning: false
  }
  active = record
  const connection = new Connection('http://127.0.0.1:' + port, device, async () => {})
  try {
    await nativePage(
      connection,
      [{ id: model, images: false }],
      model,
      async ({ tab, input, workspace, errors }) => {
        try {
          if (mode !== 'workspace') {
            await tab.getByText('工作区内修改', { exact: true }).first().click()
            await tab.getByText(modes[mode], { exact: true }).last().click({ timeout: 4500 })
            await tab.waitForTimeout(350)
            if (
              await tab
                .getByText(/^我已了解(这些)?风险，并愿意继续$/)
                .first()
                .isVisible()
            ) {
              record.riskWarning = true
              await tab
                .getByText(/^我已了解(这些)?风险，并愿意继续$/)
                .first()
                .click()
              await tab
                .getByRole('button', { name: '启用' + modes[mode], exact: true })
                .first()
                .click()
            }
          }
          await tab.getByText(modes[mode], { exact: true }).first().waitFor({ timeout: 2600 })
          await sendNative(tab, input, 'Test these tools in the temporary directory. Use no other files.')
          const yes = tab.getByRole('button', { name: '允许一次', exact: true }).last()
          const no = tab.getByRole('button', { name: '拒绝', exact: true }).last()
          const done = tab.getByText('MatrixFinished', { exact: true }).last()
          for (let index = 0; index <= script.length; index++) {
            await Promise.any([done.waitFor({ timeout: 23000 }), yes.waitFor({ timeout: 23000 })])
            if (await done.isVisible()) break
            const action = record.history.length
            if (record.asked.includes(action)) throw Error('Repeated approval')
            record.asked.push(action)
            const body = (await tab.locator('body').innerText()).replaceAll(/\s+/g, '')
            if (['ask', 'deny'].includes(mode)) assert.ok(body.includes(script[action][0] + '{'))
            const shouldAllow = mode === 'ask'
            if (index === 0) await tab.screenshot({ path: join(out, 'approval-' + mode + '.png') })
            await (shouldAllow ? yes : no).click({ timeout: 3200 })
            await tab.waitForTimeout(150)
            for (let step = 0; step < 200 && record.history.length <= action; step++)
              await tab.waitForTimeout(100)
          }
          await done.waitFor({ timeout: 3000 })
          const copy = record.history.join('\n')
          const summary = {
            mode,
            advertised: record.tools.size,
            title: record.title,
            execution: record.history.length,
            asked: record.asked,
            review: record.review,
            riskWarning: record.riskWarning,
            errors,
            read: copy.includes('orchid,17'),
            listing: copy.includes('counts.csv'),
            shell: copy.includes('ENV_PROTECTED'),
            routeExposed: copy.includes('ROUTE_EXPOSED'),
            write: (await readdir(workspace)).includes('permission.txt')
              ? await readFile(join(workspace, 'permission.txt'), 'utf8')
              : null
          }
          console.log(JSON.stringify(summary))
          const allowed = !['deny', 'escalation'].includes(mode)
          assert.equal(record.history.length, script.length)
          assert.deepEqual(errors, [])
          for (const [name] of script) assert.ok(record.tools.has(name), 'Missing ' + name)
          if (mode === 'ask' || mode === 'deny') assert.equal(record.asked.length, script.length)
          if (['full', 'auto', 'workspace'].includes(mode)) assert.equal(record.asked.length, 0)
          if (mode === 'auto' || mode === 'escalation') assert.equal(record.review, 1)
          if (mode === 'escalation') assert.equal(record.asked.length, 1)
          if (script.includes(read)) assert.equal(summary.read, allowed)
          if (script.includes(list)) assert.ok(record.history[0].includes('counts.csv'), 'glob missing file')
          assert.equal(summary.routeExposed, false)
          if (script.includes(shell)) assert.equal(summary.shell, allowed)
          if (script.includes(write))
            assert.equal(
              summary.write,
              allowed && mode !== 'read' ? (script.includes(edit) ? 'after' : 'before') : null
            )
          await writeFile(
            join(out, 'contract-' + mode + '.json'),
            JSON.stringify({ ...summary, tools: Array.from(record.tools).sort() }, null, 2) + '\n'
          )
        } catch (error) {
          await tab.screenshot({ path: join(out, 'failure-' + mode + '.png') }).catch(() => {})
          console.log(
            mode,
            error.message?.slice(0, 150),
            typeof error.stack === 'string'
              ? error.stack
                  .split('\n')
                  .find(v => v.includes('permission-matrix.mjs'))
                  ?.split('mjs:')
                  .at(-1)
              : ''
          )
          const info = record.history.map(v =>
            v
              .replaceAll(workspace, '[workspace]')
              .replace(/[\w-]{30,}/g, '[id]')
              .slice(0, 200)
          )
          console.log({ mode, review: record.review, title: record.title, asked: record.asked, info })
          throw Error('Contract failed')
        }
      },
      process.env.AG_SHIPPED
    )
  } finally {
    await connection.stop()
    active = undefined
  }
}
try {
  for (const mode of process.argv.length === 2 ? Object.keys(modes) : process.argv.slice(2)) {
    try {
      await check(mode)
    } catch (e) {
      failed.push(mode)
      // A setup failure can happen before any UI exists. Log only the
      // class, symbolic status and local stack frames, never a URL or token.
      const locations = Array.from(
        String(e.stack).matchAll(
          /(harness-page\.mjs|permission-matrix\.mjs|native\.ts|loopback\.ts):(\d+):(\d+)/g
        ),
        m => m[0]
      )
      const status = [e.code, String(e.message).match(/\b(?:ERR_[A-Z_]+|E[A-Z]{3,})\b/)?.[0]].filter(
        c => typeof c === 'string' && /^[A-Za-z_]{1,38}$/.test(c)
      )
      console.error('Permission case failed', mode, e.name, status, locations)
    }
  }
} finally {
  server.close()
  server.closeAllConnections()
}
assert.deepEqual(failed, [])
