import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { setLanguage } from '../src/i18n.ts'

const helpers = '../src/native/connector-status.mjs'
const { connectorStatus } = await import(helpers)
const patches = '../scripts/plugin-state.mjs'
const { connectorAccount, remoteDraft, connectorIssue } = await import(patches)
const clients = '../scripts/workbench-ui.mjs'
const { supportEntries } = await import(clients)
const read = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8')
const stock = (file: string) => read('node_modules/@deepseek-ai/' + file)
const sha = (source: string) => createHash('sha256').update(source).digest('hex')
function replace(source: string, anchor: string, next: string, count = 1) {
  assert.equal(source.split(anchor).length - 1, count, anchor)
  return source.split(anchor).join(next)
}

test('only the matching failed reauthorization adds an inline alert to a connected account', () => {
  const source = stock('dsh-mcp-account/lib/index.js')
  const pin = read('scripts/ui-copy.mjs').match(/'dsh-mcp-account',\s*'([a-f0-9]{64})'/)?.[1]
  assert.equal(sha(source), pin)
  const render = (text: string) => {
    const code = text.slice(
      text.indexOf('//#region lib/types/locales.js'),
      text.indexOf('//#region lib/types/index.js')
    )
    return vm.runInNewContext(code + '\n({present,ServerAccount})', { brandString: (id: string) => id })
  }
  const native = render(source)
  const ag = render(connectorAccount(source, replace))
  const copy = { detail: { connected: {}, disconnected: {} }, signOut: {} }
  const name = 'lab'
  const authorization = { id: 'attempt', phase: 'failed', lastError: 'private diagnostic' }
  const server = { name, status: { state: 'connected', reason: '' }, authorization }
  const account = new ag.ServerAccount({ mcpManager: { list: () => [server] } }, name)
  const before = native.present(account.snapshot(), copy)
  assert.equal(before.failure, undefined)
  const { failure, ...after } = ag.present(account.snapshot(), copy)
  assert.equal(JSON.stringify(after), JSON.stringify(before))
  assert.match(failure.text.zh, /重新授权失败.*原账户仍保持连接/)
  assert.match(failure.text.en, /Reauthorization failed.*previous account is still connected/)
  assert.doesNotMatch(JSON.stringify(failure), /private|attempt|lab/)
  assert.equal(
    ag.present({ ...account.snapshot(), result: { kind: 'connect', id: 'old', outcome: 'failed' } }, copy)
      .failure,
    undefined
  )
  for (const [suffix, expected] of [
    ['PROTECTION_UNAVAILABLE', /Secure storage/],
    ['STALE', /Reopen/],
    ['LEGACY_CONFLICT', /earlier authorization/]
  ] as const) {
    authorization.lastError = 'hidden: AG_MCP_' + suffix + ' [private]'
    const replacement = ag.present(account.snapshot(), copy)
    assert.equal(replacement.phase, 'connected')
    assert.match(replacement.failure.text.en, expected)
    const waiting = {
      account: {
        status: { state: 'waiting-authorization', reason: 'missing', lastError: authorization.lastError }
      }
    }
    const message = ag.present(waiting, copy)
    assert.match(message.failure.text.en, expected)
    assert.equal(message.connect.operation, 'connect')
    assert.doesNotMatch(JSON.stringify(message.failure), /hidden|private|AG_MCP/)
    waiting.account.status.lastError = 'XAG_MCP_' + suffix + '_EXTRA'
    assert.equal(ag.present(waiting, copy).failure, undefined)
  }
  authorization.lastError = 'MCP OAuth cleanup failed'
  assert.doesNotMatch(ag.present(account.snapshot(), copy).failure.text.en, /previous/)
  for (const phase of ['cancelled', 'authorized', 'starting', 'waiting-browser']) {
    authorization.phase = phase
    assert.equal(ag.present(account.snapshot(), copy).failure, undefined)
  }
  authorization.phase = 'failed'
  server.status = { state: 'waiting-authorization', reason: 'missing' }
  assert.equal(
    JSON.stringify(ag.present(account.snapshot(), copy)),
    JSON.stringify(native.present(account.snapshot(), copy))
  )
})

const name = '@deepseek-ai/dsh-feishu'
const row = { moduleName: 'lab', entryId: 'entry' }
const bundle = { name, installed: true, enabled: true, rows: [row] }
const active = { ...row, enabled: true, fiberPhase: 'active' }
const deferred = (restartReason: string) => ({
  ok: true,
  value: { application: 'restart-required', restartReason }
})

test('the saved switch, a restart request and verified runtime activation are distinct', () => {
  const status = connectorStatus([name])
  assert.equal(status.state(name, true), 'savedOn')
  status.switching(name, true)({ ok: true, value: { application: 'applied' } })
  assert.equal(status.state(name, true), 'savedOn')
  for (const reason of ['no-hmr', 'host-module']) {
    const old = status.inventory()
    status.switching(name, true)(deferred(reason))
    old([bundle], [active])
    for (const plugins of [
      [],
      [{ ...active, enabled: false }],
      [{ ...active, moduleName: 'other' }],
      [{ ...active, fiberPhase: 'loading' }]
    ]) {
      status.inventory()([bundle], plugins)
      assert.equal(status.state(name, true), 'restartOn')
    }
    status.switching(name, false)({ ok: false })
    assert.equal(status.state(name, true), 'restartOn')
    status.inventory()([bundle], [active])
    assert.equal(status.state(name, true), 'running')
    assert.equal(status.state(name, true, { ...bundle, rows: [] }), 'savedOn')
    assert.equal(status.state(name, true, { ...bundle, rows: [{ ...row, moduleName: 'new' }] }), 'savedOn')
    status.switching(name, false)(deferred(reason))
    status.inventory()([{ ...bundle, enabled: false }], [active])
    assert.equal(status.state(name, false), 'restartOff')
    status.inventory()([{ ...bundle, enabled: false, rows: [{ moduleName: 'lab' }] }], [])
    assert.equal(status.state(name, false), 'savedOff')
  }
  for (const candidate of [
    { ...bundle, error: {} },
    { ...bundle, rows: [] },
    { ...bundle, rows: [row, { moduleName: 'extra' }] }
  ]) {
    status.inventory()([candidate], [active])
    assert.equal(status.state(name, true), 'savedOn')
  }
})

test('late results do not follow the same package across connections or supersede a newer read', () => {
  const status = connectorStatus([name])
  const late = status.switching(name, true)
  const inventory = status.inventory()
  status.reset()
  inventory([bundle], [active])
  late(deferred('no-hmr'))
  assert.equal(status.state(name, true), 'savedOn')
  const older = status.inventory()
  status.inventory()([bundle], [])
  older([bundle], [active])
  assert.equal(status.state(name, true), 'savedOn')
  status.switching(name, true)(deferred('host-module'))
  setLanguage('en')
  try {
    assert.match(status.label(name, true), /Restart/)
  } finally {
    setLanguage('zh')
  }
  assert.match(status.label(name, true), /重启/)
  status.reset()
  assert.equal(status.state(name, true), 'savedOn')
})

test('new remote shortcuts reserve names without adopting same-name servers or authorizing them', () => {
  const empty = () => ({ transport: 'streamable-http', headers: [], clientId: '', scope: '' })
  const rows = [
    { id: 'A', name: 'notion', raw: { transport: 'stdio', command: 'private' } },
    {
      id: 'B',
      name: 'team',
      raw: { transport: 'streamable-http', url: 'https://mcp.notion.com/mcp', oauth: {} }
    },
    { id: 'C', name: 'notion_remote' }
  ]
  const before = JSON.stringify(rows)
  const page = remoteDraft('notion', rows, empty, ['notion-remote-2'])
  assert.deepEqual(page.draft, {
    ...empty(),
    name: 'notion-remote-3',
    auth: 'oauth',
    url: 'https://mcp.notion.com/mcp'
  })
  assert.deepEqual(
    page.matches.map((item: { id: string; oauth: boolean }) => [item.id, item.oauth]),
    [
      ['A', false],
      ['B', true]
    ]
  )
  assert.equal(JSON.stringify(page).includes('private'), false)
  assert.equal(JSON.stringify(rows), before)
  assert.equal(remoteDraft('plaud', [], empty).draft.url, 'https://mcp.plaud.ai/mcp')
  assert.equal(remoteDraft('third-party', [], empty), undefined)
})

test('only a matching failed registration reports a conflict, and a concurrent click is not a second write', async () => {
  const name = '@deepseek-ai/dsh-notion'
  const status = connectorStatus([name])
  const row = { entryId: 'one', moduleName: name }
  const bundle = { name, installed: true, official: true, enabled: true, rows: [row] }
  const failure = {
    ...row,
    fiberPhase: 'failed',
    diagnostic: 'Error: mcp-manager: server "notion" is already configured or registered'
  }
  status.inventory()([bundle], [{ ...failure, entryId: 'other' }])
  assert.equal(status.conflict(name), false)
  status.inventory()([bundle], [failure])
  assert.equal(status.state(name, true), 'conflict')
  assert.match(connectorIssue('conflict', false), /MCP server/)
  assert.match(connectorIssue('conflict', true), /同名|名称/)
  let finish!: () => void
  const gate = new Promise<void>(done => {
    finish = done
  })
  let writes = 0
  const start = () =>
    status.exclusive(
      name,
      () => {
        writes++
        return gate
      },
      () => 'busy'
    )
  const first = start()
  assert.equal(await start(), 'busy')
  assert.equal(writes, 1)
  finish()
  await first
  status.reset()
  assert.equal(status.conflict(name), false)
  assert.equal(status.busy(name), false)
})

test('pinned controller writes once, reads back the selection, and retains the restart notice', async () => {
  const entries = supportEntries(replace)
  for (const pkg of ['dsh-client-ui-connectors', 'dsh-client-ui-plugin-manager']) {
    const [, pin, format] = entries.find(([id]: string[]) => id === pkg)
    const input = stock(pkg + '/lib/client.js')
    assert.equal(sha(input), pin)
    const output = format(input)
    new vm.Script(output)
    if (pkg !== 'dsh-client-ui-connectors') continue
    const status = connectorStatus([name])
    let writes = 0,
      reads = 0
    const pluginManager = {
      setBundleEnabled: () => {
        writes++
        return deferred('host-module')
      },
      listBundles: () => {
        reads++
        return { ok: true, value: [bundle] }
      }
    }
    for (const source of [input, output]) {
      const code = source.slice(
        source.indexOf('ConnectorsController=class'),
        source.indexOf('const SIMPLE_ESCAPES=')
      )
      const helpers =
        source === input
          ? ''
          : source.slice(
              source.indexOf('function connectorIssue('),
              source.indexOf('function ConnectorsTab(')
            )
      const Controller = vm.runInNewContext(helpers + '\nconst ' + code + ';ConnectorsController', {
        CONNECTORS: [{ packageName: name }],
        _deepseek_ai_dsh_client_store: {
          createSnapshotStore: (value: unknown) => ({
            getSnapshot: () => value,
            set: (next: unknown) => {
              value = next
            }
          })
        }
      })
      const controller = new Controller({ remote: { pluginManager }, get: () => status })
      await controller.setEnabled(name, true)
      assert.equal(controller.store.getSnapshot().connectors[name], 'enabled')
      assert.equal(status.state(name, true), source === input ? 'savedOn' : 'restartOn')
    }
    assert.deepEqual([writes, reads], [2, 2])
  }
})
