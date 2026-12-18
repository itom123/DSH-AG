import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mcpChannel } from '../runtime/ag-ui/mcp-channel.mjs'
import { mcpFixture } from './mcp-fixture.ts'

const { Context } = await import('@deepseek-ai/' + 'cordis')
const key = 'mcp-client/service'
const clientKey = key + '-client-' + 'd'.repeat(64)
const issuer = 'https://service.fixture.invalid'
const grant = () => ({
  kind: 'grant',
  payload: {
    version: 1,
    type: 'mcp-oauth-grant',
    issuer,
    serverUrl: issuer + '/mcp',
    id: 'fixture',
    clientId: 'fixture',
    clientKey,
    tokens: { access_token: 'synthetic-only' }
  }
})
const client = () => ({
  kind: 'grant',
  payload: { version: 1, type: 'mcp-oauth-client', issuer, information: { client_id: 'fixture' } }
})
const request = { action: 'read', key }
const put = { action: 'put', key, version: null, record: grant() }

test('MCP overlay replaces only the pinned desktop credential row and retains its configuration', async () => {
  const { composeEntries, loadOptionalPatches } = await import('@deepseek-ai/' + 'dsh-app-boot')
  const module = new URL('../runtime/ag-ui/mcp-credentials.mjs', import.meta.url)
  const { mcpRows } = await import(module.href)
  const path = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-base/cordis.patch.yml'))
  const base = loadOptionalPatches('dsh', path)
  const config = { watch: false }
  const layers = [base, [{ id: 'credentials', config }]]
  const patches = mcpRows(composeEntries, layers)
  const rows = composeEntries([...layers, JSON.parse(JSON.stringify(patches))])
  assert.equal(rows.find((row: any) => row.id === 'credentials')?.disabled, true)
  const overlay = rows.find((row: any) => row.id === 'ag-mcp-credentials')
  assert.equal(overlay.name, module.href)
  assert.deepEqual(overlay.config, config)
  assert.equal((await import(overlay.name)).default, (await import(module.href)).default)
  const disabled = [{ id: 'credentials', disabled: true }]
  assert.deepEqual(mcpRows(composeEntries, [base, disabled]), disabled)
})

test('MCP one-use channels reject reflected, repeated, skipped, corrupted and cross-Host messages', () => {
  function open() {
    const main = mcpChannel('main'),
      host = mcpChannel('host')
    main.start(host.hello)
    host.start(main.hello)
    return { main, host }
  }
  for (const change of ['reflect', 'replay', 'skip', 'damage', 'other', 'close']) {
    const { main, host } = open()
    const first = main.seal(put),
      second = main.seal(request)
    if (change === 'replay') assert.ok(host.open(first))
    if (change === 'close') host.close()
    const frame =
      change === 'skip'
        ? second
        : change === 'other'
          ? open().main.seal({})
          : change === 'reflect'
            ? host.seal({})
            : change === 'damage'
              ? (first[0] === 'A' ? 'B' : 'A') + first.slice(1)
              : first
    assert.throws(() => host.open(frame), /AG_MCP_STALE/)
    assert.throws(() => host.open(second), /AG_MCP_STALE/)
    assert.throws(() => host.start(main.hello), /AG_MCP_STALE/)
  }
})

test('MCP concurrent mutations serialize and only notify committed changes, including nested refresh reads', async t => {
  const p = await mcpFixture(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const { provider, stop } = await p.mount(ctx)
  const changes: string[] = []
  ctx.on('credentials/record-updated', (k: string) => {
    changes.push(k)
  })
  await Promise.all([
    provider.modifyRecord(clientKey, client),
    provider.modifyRecord(key, async (record: unknown) => {
      assert.ok(!record && (await provider.readRecord(clientKey)))
      return grant()
    }),
    provider.modifyRecord(key, async (record: unknown) => {
      assert.ok(record)
      return undefined
    })
  ])
  assert.equal(changes.length, 2)
  assert.equal((await provider.listRecords()).length, 2)
  const [file] = await p.files()
  const before = await readFile(file)
  p.crypto.fail = true
  await assert.rejects(provider.deleteRecord(key), /AG_MCP_PROTECTION_UNAVAILABLE/)
  assert.ok(before.equals(await readFile(file)))
  assert.equal(changes.length, 2)
  p.crypto.fail = false
  await provider.deleteRecord(key)
  assert.equal(changes.length, 3)
  assert.ok(!(await provider.readRecord(key)))
  assert.ok(await provider.readRecord(clientKey))
  stop()
  await assert.rejects(provider.readRecord(clientKey), /AG_MCP_STALE/)
  assert.ok(!JSON.stringify(p.wire).includes('synthetic-only'))
})

test('MCP never imports or changes a legacy grant or blocks ordinary credentials', async t => {
  const p = await mcpFixture(t)
  const path = join(p.root, '.credentials.yaml')
  const legacy = JSON.stringify({ version: 1, refs: { FIXTURE: 'unrelated' }, records: { [key]: grant() } })
  await writeFile(path, legacy, { mode: 0o600 })
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const { provider } = await p.mount(ctx)
  for (const action of [
    () => provider.readRecord(key),
    () => provider.readRecord(clientKey),
    () => provider.describeRecord(key),
    () => provider.modifyRecord(key, grant),
    () => provider.deleteRecord(key)
  ])
    await assert.rejects(action(), /AG_MCP_LEGACY_CONFLICT/)
  assert.ok((await provider.describe('FIXTURE')).configured)
  assert.ok(legacy === (await readFile(path, 'utf8')))
  assert.deepEqual(await readdir(p.root), ['.credentials.yaml'])
  assert.ok(!JSON.stringify(p.wire).includes('synthetic-only'))
})

test('MCP retirement while the OS is busy does not publish or notify a late write', async t => {
  const p = await mcpFixture(t)
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const local = p.store()
  const scope = local.mcpScope('personal', '1', () => true)
  const { provider, stop } = await p.mount(ctx, scope)
  let changes = 0
  ctx.on('credentials/record-updated', () => {
    changes++
  })
  let release!: () => void, started!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const ready = new Promise<void>(resolve => {
    started = resolve
  })
  p.crypto.beforeWrite = async () => {
    started()
    await gate
  }
  const write = provider.modifyRecord(key, grant)
  await ready
  stop()
  release()
  await assert.rejects(write, /AG_MCP_STALE/)
  const restored = await scope(() => true)(request)
  assert.ok(!Object(restored).record && !Object(restored).error)
  assert.equal(changes, 0)
  assert.equal((await p.files()).length, 0)
})

test('MCP rejects a stale snapshot, other edition, origin, owner, malformed writes and a pre-deletion base', async t => {
  const p = await mcpFixture(t)
  const scope = () => p.store().mcpScope('personal', '1', () => true)(() => true)
  const a = scope(),
    b = scope()
  await b(request)
  const current = Object(await a(put))
  assert.ok(current.version)
  assert.ok(Object(await b(put)).error)
  for (const access of [
    p.store().mcpScope('managed', '1', () => true),
    p.store().mcpScope('personal', '2', () => true),
    p.store('https://other.fixture.invalid').mcpScope('personal', '1', () => true)
  ])
    assert.ok(!Object(await access(() => true)(request)).record)
  assert.ok(Object(await scope()(request)).record)
  await a({ action: 'remove', key, version: current.version })
  assert.equal(Object(await a(put)).error, 'AG_MCP_STALE')
  for (const bad of [{ key: 'another/record' }, { key: '../other' }, { record: {} }, { record: client() }])
    assert.ok(Object(await a({ ...put, version: Object(await a(request)).version, ...bad })).error)
  assert.ok(!Object(await scope()(request)).record)
})

test('MCP refuses an unreadable file, missing protection and late writes after account loss', async t => {
  const p = await mcpFixture(t)
  let active = true
  const scope = () => p.store().mcpScope('personal', '1', () => active)(() => true)
  p.crypto.available = false
  assert.equal(Object(await scope()(put)).error, 'AG_MCP_PROTECTION_UNAVAILABLE')
  p.crypto.available = true
  p.crypto.beforeWrite = async () => {
    active = false
  }
  assert.equal(Object(await scope()(put)).error, 'AG_MCP_STALE')
  assert.equal((await p.files()).length, 0)
  p.crypto.beforeWrite = async () => {}
  active = true
  assert.ok(Object(await scope()(put)).version)
  const [file] = await p.files()
  const bytes = await readFile(file)
  bytes[16] ^= 1
  await writeFile(file, bytes)
  assert.equal(Object(await scope()(put)).error, 'AG_MCP_PROTECTION_UNAVAILABLE')
  assert.ok(bytes.equals(await readFile(file)))
})
