import test, { after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import messages from '../src/en.json' with { type: 'json' }
import { grantOf, nonce, parseSession } from '../src/main/client.ts'
import type { NativeWindow } from '../src/main/native.ts'
import { Product } from '../src/main/product.ts'
import { checkReplacement, renewalIssue, renewalTiming, retirable } from '../src/main/renewal.ts'
import { LocalStore, type CryptoStore } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { admissionKey, admissionText } from '../src/native/admission-store.mjs'
import { issues, Problem, type Issue, type Task } from '../src/shared.ts'
import { rejects, scratch, site } from './fixture.ts'

// Synthetic AG only: a loopback site with fake grants, no real account,
// browser, key or provider. Short timings stand in for minutes.
Object.assign(renewalTiming, { poll: 15, quiet: 2, retry: 40, attempts: 400, settle: 3000 })
const base = { version: 1, pkce: 'S256', wallets: true, image_generation: true }
const receipts = { ...base, delivery_receipts_v1: true, delivery_ack_timeout_seconds: 300 }
type Exchange = 'grant' | 'expired' | 'limit' | 'drop' | 'reuse' | 'other-account' | 'other-device'

async function until(check: () => boolean | Promise<boolean>, ms = 3000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw Error('Timed out waiting')
    await pause(10)
  }
}

function fakeAG() {
  const ag = {
    caps: base as Record<string, unknown> | undefined,
    exchange: 'grant' as Exchange,
    images: [] as number[],
    wallets: [] as { group_id: number; group_name: string }[],
    probe: 200,
    keyId: 7,
    revokeFails: false,
    newest: '',
    reuse: '',
    revoked: [] as string[],
    codes: [] as Record<string, unknown>[],
    grants: new Map<string, { owner: number; revoked: boolean }>()
  }
  function issue(owner = 100, device?: string, id = nonce()) {
    ag.grants.set(id, { owner, revoked: false })
    return {
      label: 'Reviewer',
      user_id: owner,
      group_id: 1,
      group_name: 'Projects',
      group_platform: 'openai',
      key_id: ag.keyId,
      protocol: 'openai-completions',
      expires_in: 600,
      grant_expires: Math.floor(Date.now() / 1000) + 6000,
      access_token: 'agd1.' + id + '.' + nonce(),
      refresh_token: 'agdr1.' + id + '.' + nonce(),
      ...(ag.images.length ? { image_group_ids: [...ag.images] } : {}),
      ...(ag.wallets.length
        ? {
            wallets: ag.wallets.map(w => ({
              ...w,
              group_platform: 'openai',
              access_token: 'agd1.' + id + '.' + nonce()
            }))
          }
        : {}),
      ...(device ? { device_id: device, managed: false } : {})
    }
  }
  async function handle(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) {
    res.setHeader('Content-Type', 'application/json')
    const url = req.url ?? ''
    if (url === '/api/v1/desktop/capabilities') {
      if (!ag.caps) return res.writeHead(404, { 'Content-Type': 'text/html' }).end('<html></html>')
      return res.end(JSON.stringify(ag.caps))
    }
    let body: Record<string, unknown> = {}
    if (req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      body = JSON.parse(raw)
    }
    if (url === '/api/v1/desktop/token') {
      if (body.grant_type === 'wallet')
        return res.end(JSON.stringify({ group_id: body.group_id, key_id: 50 + Number(body.group_id) }))
      if (body.grant_type !== 'authorization_code') return res.writeHead(400).end('{}')
      ag.codes.push(body)
      if (ag.exchange === 'drop') return req.socket.destroy()
      if (ag.exchange === 'expired') return res.writeHead(401).end('{"reason":"DESKTOP_EXPIRED"}')
      if (ag.exchange === 'limit') return res.writeHead(403).end('{"reason":"DESKTOP_DEVICE_LIMIT"}')
      const key = (body.device as { public_key?: string } | undefined)?.public_key
      const device = key
        ? createHash('sha256').update(Buffer.from(key, 'base64url')).digest('hex').slice(0, 32)
        : undefined
      if (ag.exchange === 'reuse') return res.end(JSON.stringify(issue(100, device, ag.reuse)))
      const g = issue(
        ag.exchange === 'other-account' ? 200 : 100,
        ag.exchange === 'other-device' ? 'f'.repeat(32) : device
      )
      ag.newest = grantOf(g.refresh_token)
      return res.end(JSON.stringify(g))
    }
    if (url === '/api/v1/desktop/revoke') {
      if (ag.revokeFails) return res.writeHead(503).end('{}')
      const token = String(body.refresh_token)
      ag.revoked.push(token)
      const g = ag.grants.get(grantOf(token))
      if (g) g.revoked = true
      return res.writeHead(204).end()
    }
    const bearer = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
    const g = ag.grants.get(grantOf(bearer))
    if (!g || g.revoked || (ag.probe !== 200 && grantOf(bearer) === ag.newest))
      return res.writeHead(401).end('{"reason":"DESKTOP_EXPIRED"}')
    if (url === '/v1/models')
      return res.end(JSON.stringify({ data: [{ id: 'chat-a' }, { id: 'gpt-image-2' }] }))
    if (url === '/v1/usage') return res.end('{"mode":"unrestricted","remaining":4,"balance":4}')
    res.writeHead(500).end('{}')
  }
  return { ag, issue, handle }
}

const kept: Task = {
  id: 'kept',
  title: 'kept',
  updated: 1,
  turns: [
    {
      id: 'turn',
      input: 'question',
      answer: 'answer',
      phase: 'done',
      at: 1,
      files: [],
      drafts: [],
      steps: 1,
      model: 'chat-a'
    }
  ]
}

// Every scratch folder of this file is gone once its tests and hooks have run:
// nothing a bench queued may land after the removal and create it again.
const folders: string[] = []
after(() => assert.deepEqual(folders.filter(existsSync), []))

async function signedIn(t: TestContext, setup?: (ag: ReturnType<typeof fakeAG>['ag']) => void) {
  // Hooks run in the order they are added. Close the bench and wait for the device
  // writes it queued while the site is up, before the scratch folder is removed.
  const teardown: { bench?: Workbench; store?: LocalStore } = {}
  t.after(async () => {
    await teardown.bench?.close()
    // close() does not wait for a revocation already past its checks. Its write
    // is queued by then, and a read waits for every queued write.
    await teardown.store?.read().catch(() => undefined)
  })
  const fake = fakeAG()
  setup?.(fake.ag)
  const origin = await site(t, (req, res) => void fake.handle(req, res))
  const folder = await scratch(t)
  folders.push(folder)
  const dir = join(folder, 'work')
  await mkdir(dir)
  const vault = { broken: false }
  const codec: CryptoStore = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => {
      if (vault.broken) throw Error('vault')
      return Buffer.from(text).reverse()
    },
    decryptStringAsync: async bytes => ({
      result: Buffer.from(bytes).reverse().toString(),
      shouldReEncrypt: false
    })
  }
  const store = new LocalStore(join(folder, 'private'), origin, codec)
  teardown.store = store
  const browser = {
    mode: 'approve' as 'approve' | 'deny' | 'hold',
    opened: 0,
    during: undefined as undefined | (() => unknown)
  }
  const host: Host = {
    origin,
    runtime: { node: 'unreachable', worker: 'unreachable', scratch: dir },
    store,
    theme: () => false,
    notify() {},
    folder: async () => dir,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => {
      throw Error('Unexpected PDF')
    },
    reveal: async () => {},
    open: async target => {
      browser.opened++
      await browser.during?.()
      if (browser.mode === 'hold') return
      const q = new URL(target).searchParams
      const reply = browser.mode === 'deny' ? '&error=access_denied' : '&code=' + nonce()
      await (await fetch(q.get('redirect_uri') + '?state=' + q.get('state') + reply)).text()
    }
  }
  await store.folder('100', dir)
  await store.save('100', dir, { tasks: [kept] })
  const bench = new Workbench(host)
  teardown.bench = bench
  await bench.init()
  await bench.action({ type: 'login' })
  assert.equal(bench.state.workspace, dir)
  browser.opened = 0
  fake.ag.codes.length = 0
  const connection = bench.harness(dir, () => {}).connection
  const first = connection.session
  return { ...fake, origin, bench, store, dir, host, browser, vault, codec, connection, first }
}
// The current grant, chats and drafts are exactly as before.
async function unchanged(env: Awaited<ReturnType<typeof signedIn>>, draft?: string) {
  const { bench, store, dir, connection, first } = env
  assert.equal(bench.harness(dir, () => {}).connection, connection)
  assert.ok(!connection.signal.aborted)
  assert.equal(connection.session.refresh, first.refresh)
  const saved = await store.read()
  assert.equal(saved.session?.refresh, first.refresh)
  assert.equal(saved.pending, undefined)
  assert.equal(saved.superseded, undefined)
  assert.equal(bench.state.account?.name, 'Reviewer')
  assert.equal(bench.state.tasks[0]?.title, 'kept')
  assert.equal(bench.product().renewal, undefined)
  if (draft !== undefined) assert.equal(await bench.unsent(dir, 'session-1'), draft)
  assert.ok(env.ag.revoked.every(token => grantOf(token) !== grantOf(first.refresh)))
  await connection.models()
}

test('renewal outcomes keep the current grant and are never treated as expiry', () => {
  const map: [Issue, Issue][] = [
    ['pending', 'imagesUnsupported'],
    ['imagesUnsupported', 'imagesUnsupported'],
    ['denied', 'renewCancelled'],
    ['cancelled', 'renewCancelled'],
    ['expired', 'renewFailed'],
    ['protocol', 'renewFailed'],
    ['offline', 'renewFailed'],
    ['timeout', 'renewFailed'],
    ['noGroup', 'renewFailed'],
    ['accountMismatch', 'accountMismatch'],
    ['deviceLimit', 'deviceLimit'],
    ['storage', 'storage'],
    ['busy', 'busy']
  ]
  for (const [from, to] of map) assert.equal(renewalIssue(new Problem(from)), to)
  assert.equal(renewalIssue(Error('unknown')), 'renewFailed')
  for (const code of ['imagesUnsupported', 'accountMismatch', 'renewCancelled', 'renewFailed'] as const)
    assert.match(issues[code], /现有授权保持不变/)
  const { issue } = fakeAG()
  const current = parseSession({ ...issue(), device_id: 'a'.repeat(32) })
  const device = { id: 'a'.repeat(32) } as Parameters<typeof checkReplacement>[2]
  assert.doesNotThrow(() =>
    checkReplacement(current, parseSession({ ...issue(), device_id: device.id }), device)
  )
  assert.throws(
    () => checkReplacement(current, parseSession(issue(200, device.id)), device),
    rejects('accountMismatch')
  )
  for (const next of [
    parseSession(issue()),
    parseSession(issue(100, 'b'.repeat(32))),
    parseSession(issue(100, device.id, grantOf(current.refresh))),
    parseSession({ ...issue(100, device.id), managed: true })
  ])
    assert.throws(() => checkReplacement(current, next, device), rejects('renewFailed'))
  assert.equal(retirable(current.refresh, current), false)
  assert.equal(retirable('agdr1.' + grantOf(current.refresh) + '.' + nonce(), current), false)
  assert.equal(retirable(parseSession(issue()).refresh, current), true)
  assert.equal(retirable(current.refresh), true)
})

test('an unsupported, disabled or older AG never opens the browser or touches the grant', async t => {
  const env = await signedIn(t)
  for (const caps of [
    undefined,
    { ...base, version: 2 },
    { version: 1, pkce: 'S256', wallets: true },
    { ...base, image_generation: false },
    { ...base, wallets: false }
  ]) {
    env.ag.caps = caps
    await assert.rejects(env.bench.renewImages(), rejects('imagesUnsupported'))
  }
  assert.equal(env.browser.opened, 0)
  assert.equal(env.ag.codes.length, 0)
  await unchanged(env)
})

test('cancel, refusal, an invalid code, a lost exchange or a key limit keep grant, chats and drafts', async t => {
  const env = await signedIn(t)
  const { bench, ag, browser, dir } = env
  await bench.unsent(dir, 'session-1', 'unsent words')
  browser.mode = 'hold'
  browser.during = () => {
    assert.match(bench.product().renewal?.code ?? '', /^[A-Z0-9_-]{6}$/)
    setTimeout(() => bench.cancelRenewal(), 20)
  }
  await assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  browser.during = undefined
  browser.mode = 'deny'
  await assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  browser.mode = 'approve'
  for (const [exchange, code] of [
    ['expired', 'renewFailed'],
    ['drop', 'renewFailed'],
    ['limit', 'deviceLimit']
  ] as const) {
    ag.exchange = exchange
    await assert.rejects(bench.renewImages(), rejects(code))
    // A 401 for the replacement is not the active grant expiring.
    assert.equal(bench.state.issue, undefined)
  }
  assert.equal(browser.opened, 5)
  assert.deepEqual(ag.revoked, [])
  await unchanged(env, 'unsent words')
})

test('another account, a reused grant, an unusable replacement or a failed save is never adopted', async t => {
  const env = await signedIn(t)
  const { bench, ag, vault } = env
  ag.exchange = 'other-account'
  await assert.rejects(bench.renewImages(), rejects('accountMismatch'))
  assert.equal(ag.revoked.length, 1)
  assert.equal(ag.grants.get(grantOf(ag.revoked[0]))?.owner, 200)
  // A response naming the active grant is dropped, never revoked.
  ag.exchange = 'reuse'
  ag.reuse = grantOf(env.first.refresh)
  await assert.rejects(bench.renewImages(), rejects('renewFailed'))
  assert.equal(ag.revoked.length, 1)
  ag.exchange = 'grant'
  ag.probe = 401
  await assert.rejects(bench.renewImages(), rejects('renewFailed'))
  assert.equal(ag.revoked.length, 2)
  assert.equal(grantOf(ag.revoked[1]), ag.newest)
  ag.probe = 200
  vault.broken = true
  await assert.rejects(bench.renewImages(), rejects('storage'))
  vault.broken = false
  assert.equal(ag.revoked.length, 3)
  assert.equal(grantOf(ag.revoked[2]), ag.newest)
  await unchanged(env)
})

test('an unreachable revocation keeps a discarded replacement queued, never in use', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, connection } = env
  ag.probe = 401
  ag.revokeFails = true
  await assert.rejects(bench.renewImages(), rejects('renewFailed'))
  const queued = (await store.read()).superseded ?? []
  assert.equal(queued.length, 1)
  assert.equal(grantOf(queued[0]), ag.newest)
  assert.equal(connection.session.refresh, env.first.refresh)
  ag.revokeFails = false
  await until(() => ag.revoked.length === 1)
  assert.equal(ag.revoked[0], queued[0])
  await until(async () => (await store.read()).superseded === undefined)
  ag.probe = 200
  await connection.models()
})

test('a confirmed replacement is adopted in place and the old grant is revoked only after quiet', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, dir, connection, first, browser } = env
  await bench.unsent(dir, 'session-1', 'still here')
  let activity: 'busy' | undefined = 'busy'
  const off = bench.activity(() => activity)
  let code = ''
  browser.during = () => {
    code = bench.product().renewal?.code ?? ''
  }
  assert.equal(connection.imageAccess(1), undefined)
  ag.keyId++
  ag.images = [1]
  const result = await bench.renewImages()
  assert.match(code, /^[A-Z0-9_-]{6}$/)
  assert.deepEqual(result.groups, ['Projects'])
  // Same connection object: the native view and its chats stay open.
  assert.equal(bench.harness(dir, () => {}).connection, connection)
  assert.ok(!connection.signal.aborted)
  const next = connection.session
  assert.equal(next.account.keyId, ag.keyId)
  assert.equal(grantOf(next.refresh), ag.newest)
  assert.notEqual(grantOf(next.refresh), grantOf(first.refresh))
  assert.deepEqual(next.imageGroupIds, [1])
  const saved = await store.read()
  assert.equal(saved.session?.refresh, next.refresh)
  assert.deepEqual(saved.superseded, [first.refresh])
  assert.equal(saved.pending, undefined)
  assert.equal(bench.state.workspace, dir)
  assert.equal(bench.state.tasks[0].title, 'kept')
  assert.equal(await bench.unsent(dir, 'session-1'), 'still here')
  assert.equal(bench.product().renewal, undefined)
  // Image access comes from the new grant and its freshly read catalogue.
  assert.deepEqual(connection.imageAccess(1), ['gpt-image-2'])
  // Work that may hold an old access token keeps the old grant alive.
  await pause(200)
  assert.deepEqual(ag.revoked, [])
  activity = undefined
  await until(() => ag.revoked.length === 1)
  assert.deepEqual(ag.revoked, [first.refresh])
  await until(async () => (await store.read()).superseded === undefined)
  await pause(100)
  assert.deepEqual(ag.revoked, [first.refresh])
  await connection.models()
  // No token reaches the renderer snapshot or the shell state.
  const visible = JSON.stringify([bench.product(), bench.state])
  for (const token of [first.access, first.refresh, next.access, next.refresh])
    assert.ok(!visible.includes(token))
  off()
})

test('an image in progress holds the switch, and cancelling then revokes only the replacement', async t => {
  const env = await signedIn(t)
  const { bench, ag, connection, first } = env
  let activity: 'picture' | undefined = 'picture'
  bench.activity(() => activity)
  const renewing = bench.renewImages()
  await until(() => bench.product().renewal?.waiting === true)
  await pause(60)
  assert.equal(connection.session.refresh, first.refresh)
  bench.cancelRenewal()
  await assert.rejects(renewing, rejects('renewCancelled'))
  assert.equal(ag.revoked.length, 1)
  assert.equal(grantOf(ag.revoked[0]), ag.newest)
  await unchanged(env)
  activity = undefined
  ag.images = [1]
  assert.deepEqual((await bench.renewImages()).groups, ['Projects'])
  assert.equal(grantOf(connection.session.refresh), ag.newest)
})

test('explicitly disabled receipts keep the original personal login and renewal', async t => {
  const { bench, ag, connection } = await signedIn(t, ag => {
    ag.caps = { ...base, delivery_receipts_v1: false }
  })
  await bench.renewImages()
  assert.equal(ag.codes.length, 1)
  assert.equal(ag.codes[0].grant_type, 'authorization_code')
  assert.equal(connection.session.deviceId, undefined)
})

test('receipt support never strips the installation proof from login or renewal', async t => {
  const { ag, bench, browser, connection, store } = await signedIn(t, ag => {
    ag.caps = { ...receipts, device_keys: true }
  })
  const device = (await store.identity()).id
  assert.equal(connection.session.deviceId, device)
  const unsigned = [receipts, { ...receipts, device_keys: false }, { ...base, device_keys: false }]
  for (const unavailable of unsigned) {
    ag.caps = unavailable
    await assert.rejects(bench.renewImages(), rejects('imagesUnsupported'))
    assert.equal(browser.opened, 0)
    assert.equal(ag.codes.length, 0)
    assert.equal(connection.session.deviceId, device)
    assert.equal((await store.read()).session?.deviceId, device)
  }
  ag.caps = { ...receipts, device_keys: true }
  await bench.renewImages()
  assert.ok(ag.codes[0].device)
  assert.equal(connection.session.deviceId, device)
})

const draftKey = 'dsh.conversation.session-1'
const draft = JSON.stringify({ draft: { text: 'previous authorization', references: [] } })

for (const signed of [true, false]) {
  const mode = signed ? 'signed' : 'legacy'
  test(mode + ' renewal keeps drafts but a failed reset blocks a new authorization', async t => {
    const { bench, store, dir, connection, ag, host } = await signedIn(t, ag => {
      if (signed) ag.caps = { ...receipts, device_keys: true }
    })
    const link = await bench.clientState(connection)
    const row = {
      requestId: '10000000-0000-4000-8000-000000000001',
      digest: 'a'.repeat(64),
      mode: 'queue' as const,
      deduped: true,
      released: false,
      checked: false,
      at: 1,
      floor: 0,
      draft: undefined
    }
    const admission = admissionText([['session-1', [row]]])!
    const entries = { [draftKey]: draft, [admissionKey]: admission }
    link.apply(entries)
    assert.equal(await link.save?.(admission), 'saved')
    const stored = await store.clientState('100')
    assert.ok(stored)
    const other = { seq: 1, entries: { [draftKey]: { v: '{"draft":"another owner"}', at: 1 } } }
    await store.saveClientState('200', other)
    const drop = store.dropClientState.bind(store)
    const resets: string[] = []
    store.dropClientState = async owner => {
      resets.push(owner)
      throw Error('synthetic deletion failure')
    }
    ag.exchange = 'other-account'
    await assert.rejects(bench.renewImages(), rejects('accountMismatch'))
    assert.deepEqual(await store.clientState('200'), other)
    ag.exchange = 'grant'
    await bench.renewImages()
    assert.deepEqual(resets, [])
    assert.deepEqual(link.seed(), entries)
    assert.deepEqual(await store.clientState('100'), stored)
    const notices: [boolean | undefined, boolean | undefined][] = []
    host.notify = s => notices.push([s.revoking, s.draftCleanupUnconfirmed])
    const out = await bench.action({ type: 'logout' })
    assert.deepEqual(notices, [
      [true, true],
      [false, true]
    ])
    assert.equal(out.draftCleanupUnconfirmed, true)
    assert.equal(out.issue, undefined)
    assert.ok(!out.account && !out.offlineRevoke && !out.revoking)
    assert.doesNotMatch(JSON.stringify(out), /synthetic deletion failure|previous authorization/)
    assert.deepEqual(resets, ['100'])
    assert.equal(link.seed(), null)
    assert.deepEqual(await store.clientState('100'), stored)

    // Also exercise offline retirement on the unsigned path.
    ag.revokeFails = !signed
    const result = await bench.action({ type: 'login' })
    const unused = ag.newest
    assert.deepEqual(resets, ['100', '100'])
    assert.equal(!!ag.codes.at(-1)?.device, signed)
    assert.equal(result.issue, 'storage')
    assert.equal(result.draftCleanupUnconfirmed, true)
    assert.ok(!result.account)
    const saved = await store.read()
    assert.ok(!('draftCleanupUnconfirmed' in saved))
    assert.ok(!saved.session)
    assert.equal(ag.grants.get(unused)?.revoked, !ag.revokeFails)
    if (ag.revokeFails) assert.ok(saved.retiring?.length === 1 && grantOf(saved.retiring[0]) === unused)
    await assert.rejects(bench.clientState(connection), rejects('expired'))
    assert.deepEqual(await store.clientState('200'), other)

    store.dropClientState = drop
    ag.revokeFails = false
    assert.ok((await bench.action({ type: 'login' })).account)
    assert.equal(bench.state.draftCleanupUnconfirmed, undefined)
    assert.ok(ag.grants.get(unused)?.revoked)
    assert.ok(!(await store.read()).retiring?.length)
    const next = await bench.clientState(bench.harness(dir, () => {}).connection)
    assert.deepEqual(next.seed(), {})
    assert.deepEqual(await store.clientState('200'), other)
  })
}

test('late re-encryption cannot restore a signed-out draft after a clean login', async t => {
  const { bench, store, dir, connection, codec } = await signedIn(t, ag => {
    ag.caps = { ...base, device_keys: true }
  })
  await store.saveClientState('100', { seq: 1, entries: { [draftKey]: { at: 1, v: draft } } })
  const decrypt = codec.decryptStringAsync
  let release!: () => void
  const paused = new Promise<void>(resolve => (release = resolve))
  codec.decryptStringAsync = async bytes => {
    codec.decryptStringAsync = decrypt
    const decoded = await decrypt(bytes)
    await paused
    return { ...decoded, shouldReEncrypt: true }
  }
  const stale = assert.rejects(bench.clientState(connection), rejects('expired'))
  await until(() => codec.decryptStringAsync === decrypt)
  assert.equal((await bench.action({ type: 'logout' })).draftCleanupUnconfirmed, undefined)
  assert.ok((await bench.action({ type: 'login' })).account)
  release()
  await stale
  const next = await bench.clientState(bench.harness(dir, () => {}).connection)
  assert.deepEqual(next.seed(), {})
})

test('a signed installation renews only as itself, one renewal at a time', async t => {
  const env = await signedIn(t, ag => {
    ag.caps = { ...base, device_keys: true }
  })
  const { bench, ag, browser, connection, first, store } = env
  const id = (await store.identity()).id
  assert.equal(first.deviceId, id)
  browser.mode = 'hold'
  const pending = bench.renewImages()
  await until(() => !!bench.product().renewal?.code)
  await assert.rejects(bench.renewImages(), rejects('busy'))
  bench.cancelRenewal()
  await assert.rejects(pending, rejects('renewCancelled'))
  browser.mode = 'approve'
  ag.exchange = 'other-device'
  await assert.rejects(bench.renewImages(), rejects('renewFailed'))
  assert.equal(ag.revoked.length, 1)
  ag.caps = base
  await assert.rejects(bench.renewImages(), rejects('imagesUnsupported'))
  await unchanged(env)
  ag.caps = { ...base, device_keys: true }
  ag.exchange = 'grant'
  await bench.renewImages()
  const proof = ag.codes.at(-1)?.device as { public_key: string; signature: string }
  assert.match(proof.public_key, /^[\w-]{43}$/)
  assert.match(proof.signature, /^[\w-]{86}$/)
  assert.equal(connection.session.deviceId, id)
  assert.equal((await store.read()).session?.deviceId, id)
})

test('sign-out during consent and an interrupted run leave no unknown or unrevoked grant', async t => {
  const env = await signedIn(t)
  const { bench, ag, browser, first, host, store, issue } = env
  browser.mode = 'hold'
  const renewing = bench.renewImages()
  await until(() => browser.opened === 1)
  assert.match(bench.product().renewal?.code ?? '', /^[A-Z0-9_-]{6}$/)
  // Wait for the sign-out itself, not for AG's record of the revocation: the
  // app writes its device record once more after AG's reply.
  const signedOut = bench.action({ type: 'logout' })
  await assert.rejects(renewing, rejects('renewCancelled'))
  await signedOut
  assert.equal(bench.state.account, undefined)
  assert.equal(bench.state.offlineRevoke, false)
  // No code was exchanged: the active grant was the only one and is revoked.
  assert.equal(ag.codes.length, 0)
  assert.deepEqual(ag.revoked, [first.refresh])
  assert.ok([...ag.grants.values()].every(g => g.revoked))
  const out = await store.read()
  assert.equal(out.session, undefined)
  assert.equal(out.superseded, undefined)
  assert.equal(out.pending, undefined)
  assert.deepEqual(out.retiring ?? [], [])
  // The next run starts only after this one has stopped.
  await bench.close()
  // A record from a run that stopped between consent and adoption.
  const active = parseSession(issue())
  const stale = issue().refresh_token
  const received = issue().refresh_token
  await store.write({ session: active, superseded: [stale], pending: received })
  const again = new Workbench(host)
  t.after(() => again.close())
  await again.init()
  assert.equal(again.state.account?.name, 'Reviewer')
  await until(() => ag.revoked.includes(stale) && ag.revoked.includes(received))
  await until(async () => {
    const record = await store.read()
    return record.superseded === undefined && record.pending === undefined
  })
  assert.equal((await store.read()).session?.refresh, active.refresh)
  assert.ok(!ag.revoked.includes(active.refresh))
  // Without a session, queued grants join the sign-out revocation.
  await again.close()
  const loose = [issue().refresh_token, issue().refresh_token]
  await store.write({ superseded: [loose[0]], pending: loose[1] })
  const third = new Workbench(host)
  t.after(() => third.close())
  await third.init()
  assert.ok(loose.every(token => ag.revoked.includes(token)))
  assert.equal(third.state.offlineRevoke, false)
})

test('the native bridge does not hold its queue, reloads kept groups and drops removed routes', async t => {
  const env = await signedIn(t, ag => {
    ag.wallets = [{ group_id: 2, group_name: 'Studio' }]
  })
  const { bench, ag, browser, dir } = env
  const routes: { id: number; models: number }[] = []
  const channels: string[] = []
  let flights = 0
  const host = {
    origin: 'http://127.0.0.1:9',
    directory: dir,
    credential: 'local',
    resolveDragResource: async () => null,
    attachChannel: () => () => {},
    updateGroup: (g: { id: number; models: unknown[] }) => {
      routes.push({ id: g.id, models: g.models.length })
      return { provider: 'ag-' + g.id, name: '', models: g.models }
    },
    close: async () => {},
    get busy() {
      return flights > 0
    }
  } as unknown as NativeWindow
  const product = new Product(
    bench.harness(dir, () => {}),
    dir,
    bench,
    host,
    channel => channels.push(channel),
    () => {},
    async () => false,
    {
      images: { approve: async () => false, normalize: bytes => bytes },
      choose: async () => undefined,
      approve: async () => false,
      // No input event and no consent: personal environment choices stay off.
      environment: { activated: () => false, confirm: async () => false }
    }
  )
  t.after(() => product.dispose())
  // Loading group 2 links it; publishing its route fails without a host.
  await product.request('connect', { group: 2 })
  assert.ok(bench.product().groups.find(g => g.groupId === 2)?.linked)
  routes.length = 0
  ag.wallets = []
  ag.images = [1]
  let queued: unknown
  browser.during = async () => {
    flights++
    queued = await product.request('sidebarUsage', { hidden: true })
    flights--
  }
  const reply = (await product.request('renewImages', { groups: [2], images: [2] })) as {
    result?: { groups: string[]; profile: { groups: { groupId: number }[] } }
  }
  assert.deepEqual(reply.result?.groups, ['Projects'])
  assert.ok(queued && 'result' in (queued as object))
  assert.deepEqual(
    reply.result?.profile.groups.map(g => g.groupId),
    [1]
  )
  assert.deepEqual(
    routes.find(r => r.id === 2),
    { id: 2, models: 0 }
  )
  assert.ok(routes.some(r => r.id === 1 && r.models > 0))
  assert.ok(channels.includes('ag:profile'))
  assert.deepEqual(env.connection.session.imageGroupIds, [1])
  product.dispose()
})

test('every new string has English and no English value leaks Chinese', async () => {
  const root = join(import.meta.dirname, '..')
  const literals = new Set<string>()
  for (const dir of ['src', 'runtime']) {
    if (!existsSync(join(root, dir))) continue
    for (const path of await readdir(join(root, dir), { recursive: true })) {
      if (!/\.(?:mjs|jsx|ts|vue)$/.test(path)) continue
      const source = await readFile(join(root, dir, path), 'utf8')
      for (const match of source.matchAll(/\btr\(\s*(['"])((?:\\.|(?!\1).)*?)\1/gu)) {
        if (/\p{Script=Han}/u.test(match[2])) literals.add(match[2].replace(/\\n/g, '\n'))
      }
    }
  }
  for (const key of ['生图授权', '更新生图授权', '已更新授权。当前没有分组开启生图。'])
    assert.ok(literals.has(key))
  const english: Record<string, string> = messages
  assert.deepEqual(
    [...literals].filter(k => !Object.hasOwn(english, k)),
    []
  )
  assert.deepEqual(
    Object.values(english).filter(v => !v.trim() || /\p{Script=Han}/u.test(v)),
    []
  )
  assert.ok(english['请在浏览器中核对配对码 {code}，并为需要的分组勾选生图。'].includes('{code}'))
})
