// Only public client methods, one disposable database and two local AG
// backends. A replacement server must not expand existing desktop grants.
import assert from 'node:assert/strict'
import { resolve, join } from 'node:path'
import { readFile, realpath, writeFile, mkdir } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { withStack } from './stack.mjs'
import { connect } from './flow.mjs'
import { allowedWallets, Connection, request, revoke } from '../../src/main/client.ts'
import { output, packageInfo } from '../../scripts/runtime.mjs'
import { hash } from '../../scripts/sources.mjs'
const lab = resolve(import.meta.dirname, '../../../.tmp-ag-lab')
const folder = resolve(
  output,
  '../AG-Desktop-site-check/group-language/desktop-' + packageInfo.version.replaceAll('.', '')
)
const [predecessor, mode] = process.argv.slice(2)
assert.match(predecessor, /^ag-previous-[a-z0-9_]{8}$/)
assert.ok(!mode || mode === '--after-expiry')
const natural = !!mode
const base = join(lab, predecessor)
const load = async p => JSON.parse(await readFile(p, 'utf8'))
const old = await load(join(base, 'sources.json'))
const current = await load(join(folder, 'source-check.json'))
assert.equal(old.from, 'b25abbd26265bd79bc5624b90ce51ca23c3003f6')
assert.equal(old.to, '51422b15382e3c765141049abe0dab567e7a5b10')
assert.equal(old.backend, 4116)
assert.equal(old.to, current.commit)
assert.equal(await realpath(base), base)
assert.equal(await realpath(folder), folder)
assert.equal(await hash(join(base, 'previous.exe')), old.sha256)
assert.equal(await hash(join(lab, 'co06/ag-server.exe')), current.serverWindowsDigest)
const summary = {
  version: packageInfo.version,
  previous: old,
  newServer: current.serverWindowsDigest,
  fixture: 'isolated',
  webTest: false,
  modelRequests: 0,
  natural
}
let phase = 'setup'
async function examine(host) {
  const { call, site, groups, userToken, peers, upgradeSite } = host
  assert.match(site, /^http:\/\/127\.0\.0\.1:\d{4,5}$/)
  const keys = async () =>
    (await call('/keys', undefined, userToken)).items.map(k => k.id).sort((a, b) => a - b)
  const baseGroup = groups.find(g => g.platform === 'openai')
  const extra = groups.find(g => g.platform === 'anthropic')
  const third = groups.find(g => g.platform === 'composite')
  const route = async (grant, group) => (await grant.models(undefined, group.id)).map(m => m.id).sort()
  const retired = async access =>
    assert.rejects(
      request(site, '/v1/models', AbortSignal.timeout(6000), undefined, access),
      e => e.code === 'expired'
    )
  const starts = await call('/desktop/capabilities')
  assert.ok(starts.version === 1 && starts.pkce === 'S256' && !starts.wallets)
  assert.equal((await keys()).length, 0)
  phase = 'previous grant'
  const client = await connect({ ...host, group: baseGroup })
  const issued = Date.now()
  const ids = await keys()
  assert.equal(ids.length, 1)
  assert.equal(allowedWallets(client.session).length, 1)
  const models = await route(client, baseGroup)
  assert.deepEqual(models, ['gpt-ag-fixture'])
  const prior = structuredClone(client.session)
  await client.stop()
  phase = 'replace local server'
  await upgradeSite()
  const caps = await call('/desktop/capabilities')
  assert.ok(caps.version === 1 && caps.pkce === 'S256' && caps.wallets === true)
  assert.deepEqual(await keys(), ids)
  let saves = 0
  const connection = new Connection(site, structuredClone(prior), async () => {
    saves++
  })
  try {
    phase = 'first access on replacement'
    assert.deepEqual(await route(connection, baseGroup), models)
    assert.equal(saves, 0)
    assert.equal((await connection.usage()).requests, 0)
    assert.equal(allowedWallets(connection.session).length, 1)
    const checkScope = async () => {
      await assert.rejects(connection.access(extra.id), e => e.code === 'noGroup')
      await assert.rejects(connection.access(third.id), e => e.code === 'noGroup')
      await assert.rejects(
        request(site, '/api/v1/desktop/token', AbortSignal.timeout(6000), {
          grant_type: 'wallet',
          group_id: extra.id,
          access_token: connection.session.access
        }),
        e => e.code === 'expired'
      )
      assert.deepEqual(await keys(), ids)
      assert.equal(allowedWallets(connection.session).length, 1)
    }
    await checkScope()
    phase = 'renewal'
    if (natural) {
      console.log(
        'Replacement accepted original grant in scope. Waiting for natural expiry with no model calls'
      )
      await delay(Math.max(0, issued + 602000 - Date.now()))
      await retired(prior.access)
    } else connection.session.renewAt = 0
    const [catalog, usage, more] = await Promise.all([
      route(connection, baseGroup),
      connection.usage(),
      route(connection, baseGroup)
    ])
    assert.deepEqual(catalog, models)
    assert.deepEqual(more, models)
    assert.equal(usage.requests, 0)
    assert.ok(connection.session.refresh !== prior.refresh && connection.session.access !== prior.access)
    assert.equal(saves, 1)
    await retired(prior.access)
    await checkScope()
    summary.restored = {
      originalScope: true,
      extraGroupsBound: 0,
      originalAccessExpired: true,
      rotationCount: saves,
      newPairings: 0,
      concurrentReads: 3,
      elapsedSeconds: Math.floor((Date.now() - issued) / 1000)
    }
  } finally {
    await connection.stop()
    await revoke(site, connection.session.refresh)
    await retired(connection.session.access)
  }
  assert.equal((await keys()).length, 0)
  phase = 'new explicit approval'
  const approved = await connect({ ...host, group: baseGroup, extra: [extra] })
  try {
    assert.equal(allowedWallets(approved.session).length, 2)
    assert.equal((await keys()).length, 1)
    const children = await Promise.all([
      route(approved, extra),
      route(approved, extra),
      route(approved, baseGroup)
    ])
    assert.deepEqual(children, [['claude-ag-fixture'], ['claude-ag-fixture'], models])
    assert.equal((await keys()).length, 2)
    await assert.rejects(approved.access(third.id), e => e.code === 'noGroup')
    summary.explicitConsent = { selected: 2, concurrentProvisioned: 1, unselectedRefused: true }
  } finally {
    await approved.stop()
    await revoke(site, approved.session.refresh)
    await retired(approved.session.access)
    for (const wallet of approved.session.wallets ?? []) await retired(wallet.access)
  }
  assert.equal((await keys()).length, 0)
  assert.ok(peers.requests.length === 0 && peers.errors.length === 0)
  summary.cleared = true
}
try {
  await withStack(lab, examine, {
    workflow: true,
    releaseGroups: true,
    withoutModel: true,
    scripted: true,
    predecessor
  })
  const to = join(folder, 'transition')
  await mkdir(to, { recursive: true })
  assert.equal(await realpath(to), to)
  const file = join(to, natural ? 'expired.json' : 'rotation.json')
  await writeFile(file, JSON.stringify(summary, null, 2) + '\n')
  assert.deepEqual(await load(file), summary)
  console.log(
    'Isolated backend transition passed',
    summary.restored.elapsedSeconds,
    'seconds',
    summary.restored.rotationCount,
    'refresh, no extra approvals or model requests'
  )
} catch (e) {
  const trace = Array.from(
    String(e.stack).matchAll(/(?:stack|flow|previous-site|client|pair)\.(?:mjs|ts):\d+/g),
    m => m[0]
  )
  console.error(
    'Local transition failed',
    phase,
    trace.slice(0, 5),
    e.name,
    e.code === 'ERR_ASSERTION' ? 'assertion' : 'operation'
  )
  process.exitCode = 1
}
