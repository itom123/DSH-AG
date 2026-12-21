import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { grantOf, nonce } from '../src/main/client.ts'
import { exchangeTiming } from '../src/main/pair.ts'
import { renewalTiming } from '../src/main/renewal.ts'
import { LocalStore, type CryptoStore, type Device } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import type { Snapshot } from '../src/shared.ts'
import { rejects, scratch, site } from './fixture.ts'

// Synthetic AG only: a loopback site with fake grants, no real account,
// browser, key or provider. Gates, not delays, order AG and the app: AG
// issues a grant and keeps its reply until the test opens the gate.
// Assertions compare grant identifiers, so a failure never prints a token.
Object.assign(renewalTiming, { poll: 15, quiet: 2, retry: 40, attempts: 400, settle: 3000 })
const exit = exchangeTiming.exit
const base = { version: 1, pkce: 'S256', wallets: true, image_generation: true }
const grant = (token?: string) => (token === undefined ? undefined : grantOf(token))

type Gate<T = void> = { opened: Promise<T>; open: (value: T) => void }
function gate<T = void>(): Gate<T> {
  let open!: (value: T) => void
  const opened = new Promise<T>(resolve => (open = resolve))
  return { opened, open }
}
// Budgets only bound a failure: a passing check returns as soon as it holds.
// They stay well below the 15 s an exchange may take, so waiting for AG's
// reply where the app must not still fails.
async function until(check: () => boolean | Promise<boolean>, ms = 10000) {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw Error('Timed out waiting')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
// Fails instead of hanging when a step that must not wait for AG does.
async function within<T>(work: Promise<T>, ms = 10000) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Still waiting')), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
// Nothing of a grant is left in the record, active or queued.
function clean(record: Device) {
  return (
    !record.session &&
    !record.pending &&
    !record.superseded?.length &&
    !record.retiring?.length &&
    !record.unsent
  )
}

function fakeAG() {
  const ag = {
    caps: base as Record<string, unknown>,
    owner: 100,
    device: undefined as string | undefined,
    reuse: '',
    lose: false,
    images: [] as number[],
    // The next code exchange: AG issues the grant, then waits to reply.
    held: undefined as undefined | { issued: Gate<string>; reply: Gate },
    revokeAll: false,
    revokeFails: new Set<string>(),
    revokeHeld: new Map<string, { reached: Gate; reply: Gate }>(),
    attempts: [] as string[],
    codes: [] as Record<string, unknown>[],
    revoked: [] as string[],
    newest: '',
    tokens: new Map<string, string>(),
    grants: new Map<string, { owner: number; revoked: boolean }>()
  }
  function issue(owner: number, device?: string, id = nonce()) {
    ag.grants.set(id, { owner, revoked: false })
    const refresh = 'agdr1.' + id + '.' + nonce()
    ag.tokens.set(id, refresh)
    return {
      label: 'Reviewer',
      user_id: owner,
      group_id: 1,
      group_name: 'Projects',
      group_platform: 'openai',
      key_id: 7,
      protocol: 'openai-completions',
      expires_in: 600,
      grant_expires: Math.floor(Date.now() / 1000) + 6000,
      access_token: 'agd1.' + id + '.' + nonce(),
      refresh_token: refresh,
      ...(ag.images.length ? { image_group_ids: [...ag.images] } : {}),
      ...(device ? { device_id: device, managed: false } : {})
    }
  }
  async function handle(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) {
    res.setHeader('Content-Type', 'application/json')
    const url = req.url ?? ''
    if (url === '/api/v1/desktop/capabilities') return res.end(JSON.stringify(ag.caps))
    let body: Record<string, unknown> = {}
    if (req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      body = JSON.parse(raw)
    }
    if (url === '/api/v1/desktop/token') {
      if (body.grant_type !== 'authorization_code') return res.writeHead(400).end('{}')
      ag.codes.push(body)
      const key = (body.device as { public_key?: string } | undefined)?.public_key
      const device = key
        ? createHash('sha256').update(Buffer.from(key, 'base64url')).digest('hex').slice(0, 32)
        : undefined
      const g = issue(ag.owner, ag.device ?? device, ag.reuse || undefined)
      ag.newest = grantOf(g.refresh_token)
      const held = ag.held
      ag.held = undefined
      if (held) {
        held.issued.open(ag.newest)
        await held.reply.opened
      }
      if (ag.lose) return req.socket.destroy()
      return res.end(JSON.stringify(g))
    }
    if (url === '/api/v1/desktop/revoke') {
      const id = grantOf(String(body.refresh_token))
      ag.attempts.push(id)
      const held = ag.revokeHeld.get(id)
      if (held) {
        ag.revokeHeld.delete(id)
        held.reached.open()
        await held.reply.opened
      }
      if (ag.revokeAll || ag.revokeFails.has(id)) return res.writeHead(503).end('{}')
      ag.revoked.push(id)
      const g = ag.grants.get(id)
      if (g) g.revoked = true
      return res.writeHead(204).end()
    }
    const g = ag.grants.get(grantOf(String(req.headers.authorization ?? '').replace(/^Bearer /, '')))
    if (!g || g.revoked) return res.writeHead(401).end('{"reason":"DESKTOP_EXPIRED"}')
    if (url === '/v1/models')
      return res.end(JSON.stringify({ data: [{ id: 'chat-a' }, { id: 'gpt-image-2' }] }))
    if (url === '/v1/usage') return res.end('{"mode":"unrestricted","remaining":4,"balance":4}')
    res.writeHead(500).end('{}')
  }
  // Every gate that keeps AG or the app waiting, released when a test ends.
  const replies: (() => void)[] = []
  // The next exchange: `issued` names the grant AG issued, `reply` sends it.
  function hold() {
    const issued = gate<string>()
    const reply = gate()
    ag.held = { issued, reply }
    replies.push(reply.open)
    return { issued: issued.opened, reply: reply.open }
  }
  // A revocation of this grant: `reached` once AG has it, `reply` answers.
  function holdRevoke(id: string) {
    const reached = gate()
    const reply = gate()
    ag.revokeHeld.set(id, { reached, reply })
    replies.push(reply.open)
    return { reached: reached.opened, reply: reply.open }
  }
  return { ag, handle, hold, holdRevoke, replies }
}

async function setup(t: TestContext) {
  const fake = fakeAG()
  const benches: Workbench[] = []
  // Runs first: let AG answer everything it holds, then stop every app.
  t.after(async () => {
    for (const reply of fake.replies) reply()
    exchangeTiming.exit = exit
    for (const bench of benches) await bench.close()
  })
  const origin = await site(t, (req, res) => void fake.handle(req, res))
  const folder = await scratch(t)
  const dir = join(folder, 'work')
  const profile = join(folder, 'private')
  await mkdir(dir)
  // Reversible test codec. `hold` can keep one encryption waiting or fail it.
  const vault = { hold: undefined as undefined | ((text: string) => Promise<void> | undefined) }
  const codec: CryptoStore = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => {
      await vault.hold?.(text)
      return Buffer.from(text).reverse()
    },
    decryptStringAsync: async bytes => ({
      result: Buffer.from(bytes).reverse().toString(),
      shouldReEncrypt: false
    })
  }
  const store = new LocalStore(profile, origin, codec)
  const browser = { mode: 'approve' as 'approve' | 'hold', opened: 0 }
  const seen: Snapshot[] = []
  const host: Host = {
    origin,
    runtime: { node: 'unreachable', worker: 'unreachable', scratch: dir },
    store,
    theme: () => false,
    notify: s => void seen.push(structuredClone(s)),
    folder: async () => dir,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => {
      throw Error('Unexpected PDF')
    },
    reveal: async () => {},
    open: async target => {
      browser.opened++
      if (browser.mode === 'hold') return
      const q = new URL(target).searchParams
      await (await fetch(q.get('redirect_uri') + '?state=' + q.get('state') + '&code=' + nonce())).text()
    }
  }
  // A start of the app on this device, as after a restart.
  async function start(on = host) {
    const bench = new Workbench(on)
    benches.push(bench)
    await bench.init()
    return bench
  }
  const bench = await start()
  return { ...fake, origin, bench, store, host, browser, vault, dir, profile, codec, seen, start }
}
async function signedIn(t: TestContext) {
  const env = await setup(t)
  await env.store.folder('100', env.dir)
  await env.store.save('100', env.dir, { tasks: [] })
  await env.bench.action({ type: 'login' })
  assert.equal(env.bench.state.workspace, env.dir)
  env.ag.codes.length = 0
  const connection = env.bench.harness(env.dir, () => {}).connection
  return { ...env, connection, first: connection.session }
}
// Files under the profile that hold one of these tokens in plain text.
async function plain(profile: string, tokens: string[]) {
  const found: string[] = []
  for (const name of await readdir(profile, { recursive: true, withFileTypes: true })) {
    if (!name.isFile()) continue
    const bytes = (await readFile(join(name.parentPath, name.name))).toString('latin1')
    if (tokens.some(token => bytes.includes(token))) found.push(name.name)
  }
  return found
}

test('a sign-in completes as before, and a renewal is adopted as before', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, first, connection } = env
  const saved = await store.read()
  assert.equal(grant(saved.session?.refresh), grant(first.refresh))
  assert.ok(!saved.pending && !saved.superseded && !saved.retiring?.length)
  assert.deepEqual(ag.revoked, [])
  ag.images = [1]
  assert.deepEqual((await bench.renewImages()).groups, ['Projects'])
  assert.equal(grant(connection.session.refresh), ag.newest)
  await until(() => ag.revoked.length === 1)
  assert.deepEqual(ag.revoked, [grant(first.refresh)])
  assert.equal(ag.codes.length, 1)
})

test('a sign-in cancelled before its code is exchanged stops at once and AG issues nothing', async t => {
  const env = await setup(t)
  const { bench, ag, browser, store } = env
  browser.mode = 'hold'
  const login = bench.action({ type: 'login' })
  await until(() => browser.opened === 1 && !!bench.state.pairing)
  await bench.action({ type: 'cancelLogin' })
  const state = await within(login)
  assert.equal(state.issue, 'denied')
  assert.equal(state.account, undefined)
  assert.equal(ag.codes.length, 0)
  assert.equal(ag.grants.size, 0)
  await bench.close()
  assert.ok(clean(await store.read()))
})

test('a sign-in cancelled while AG answers its code exchange never uses the grant and revokes it', async t => {
  const env = await setup(t)
  const { bench, ag, store, seen } = env
  const held = env.hold()
  const login = bench.action({ type: 'login' })
  const id = await within(held.issued)
  await bench.action({ type: 'cancelLogin' })
  // The sign-in ends at once, while AG still holds its reply.
  const state = await within(login)
  assert.equal(state.issue, 'denied')
  assert.equal(state.account, undefined)
  assert.equal((await store.read()).session, undefined)
  held.reply()
  await until(() => ag.grants.get(id)!.revoked)
  await until(async () => clean(await store.read()))
  assert.equal(ag.codes.length, 1)
  assert.equal(bench.state.account, undefined)
  assert.equal(bench.state.offlineRevoke, false)
  assert.ok(seen.every(s => s.account === undefined))
  assert.deepEqual(await plain(env.profile, [ag.tokens.get(id)!]), [])
})

test('a sign-out while AG answers the renewal exchange leaves no grant unrevoked', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, first, dir, seen } = env
  const held = env.hold()
  const renewing = bench.renewImages()
  const id = await within(held.issued)
  const signedOut = bench.action({ type: 'logout' })
  await assert.rejects(within(renewing), rejects('renewCancelled'))
  await within(signedOut)
  const after = seen.length
  assert.equal(bench.state.account, undefined)
  assert.ok(ag.grants.get(grant(first.refresh)!)!.revoked)
  held.reply()
  await until(() => ag.grants.get(id)!.revoked)
  await until(async () => clean(await store.read()))
  assert.ok([...ag.grants.values()].every(g => g.revoked))
  assert.equal(ag.codes.length, 1)
  // Nothing signs the app back in, now or after a restart.
  assert.equal(bench.state.account, undefined)
  assert.throws(() => bench.product(), rejects('expired'))
  assert.throws(() => bench.harness(dir, () => {}), rejects('workspace'))
  assert.ok(seen.slice(after).every(s => s.account === undefined))
  await bench.close()
  const next = await env.start()
  assert.equal(next.state.account, undefined)
  assert.equal(next.state.offlineRevoke, false)
})

test('a renewal cancelled while AG answers keeps the grant in use and revokes only the new one', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, first, connection } = env
  // A stream still uses the current grant.
  let activity: 'busy' | undefined = 'busy'
  bench.activity(() => activity)
  const held = env.hold()
  const renewing = bench.renewImages()
  const id = await within(held.issued)
  bench.cancelRenewal()
  await assert.rejects(within(renewing), rejects('renewCancelled'))
  held.reply()
  // Never used, so revoked at once, without waiting for quiet.
  await until(() => ag.grants.get(id)!.revoked)
  await until(async () => (await store.read()).superseded === undefined)
  assert.ok(!ag.grants.get(grant(first.refresh)!)!.revoked)
  assert.ok(!connection.signal.aborted)
  assert.equal(grant(connection.session.refresh), grant(first.refresh))
  assert.equal(grant((await store.read()).session?.refresh), grant(first.refresh))
  await connection.models()
  activity = undefined
  // A late reply that names the grant in use is dropped, never revoked.
  ag.reuse = grant(first.refresh)!
  const again = env.hold()
  const second = bench.renewImages()
  await within(again.issued)
  bench.cancelRenewal()
  await assert.rejects(within(second), rejects('renewCancelled'))
  again.reply()
  await bench.close()
  assert.ok(!ag.attempts.includes(grant(first.refresh)!))
  const record = await store.read()
  assert.equal(grant(record.session?.refresh), grant(first.refresh))
  assert.ok(!record.superseded && !record.retiring?.length)
})

for (const owner of [100, 200])
  test(`a late reply after a new sign-in (account ${owner}) is revoked and the new session kept`, async t => {
    const env = await setup(t)
    const { bench, ag, store } = env
    const held = env.hold()
    const cancelled = bench.action({ type: 'login' })
    const id = await within(held.issued)
    await bench.action({ type: 'cancelLogin' })
    await within(cancelled)
    ag.owner = owner
    await bench.action({ type: 'login' })
    const active = (await store.read()).session!
    assert.equal(active.owner, String(owner))
    assert.equal(bench.state.account?.name, 'Reviewer')
    held.reply()
    await until(() => ag.grants.get(id)!.revoked)
    await until(async () => (await store.read()).superseded === undefined)
    const record = await store.read()
    assert.equal(grant(record.session?.refresh), grant(active.refresh))
    assert.ok(!record.retiring?.length && !record.pending)
    assert.ok(!ag.grants.get(grant(active.refresh)!)!.revoked)
    assert.equal(ag.grants.get(id)!.owner, 100)
    assert.equal(bench.state.account?.name, 'Reviewer')
    assert.equal(ag.codes.length, 2)
  })

test('a renewal reply after a sign-out and a sign-in to another account is revoked', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, first } = env
  const held = env.hold()
  const renewing = bench.renewImages()
  const id = await within(held.issued)
  const cancelled = assert.rejects(within(renewing), rejects('renewCancelled'))
  await bench.action({ type: 'logout' })
  await cancelled
  ag.owner = 200
  await bench.action({ type: 'login' })
  const active = (await store.read()).session!
  assert.equal(active.owner, '200')
  held.reply()
  await until(() => ag.grants.get(id)!.revoked)
  await until(async () => (await store.read()).superseded === undefined)
  assert.equal(grant((await store.read()).session?.refresh), grant(active.refresh))
  assert.ok(!ag.grants.get(grant(active.refresh)!)!.revoked)
  assert.ok(ag.grants.get(grant(first.refresh)!)!.revoked)
  assert.equal(ag.grants.get(id)!.owner, 100)
  assert.equal(bench.state.account?.name, 'Reviewer')
})

test('closing during a code exchange waits for the reply and revokes the grant', async t => {
  const env = await setup(t)
  const { bench, ag, store } = env
  const held = env.hold()
  const login = bench.action({ type: 'login' })
  const id = await within(held.issued)
  const closing = bench.close()
  held.reply()
  await within(closing)
  assert.ok(ag.grants.get(id)!.revoked)
  assert.ok(clean(await store.read()))
  await login
})

test('closing during a renewal exchange or while it stores the new grant revokes only that grant', async t => {
  for (const moment of ['exchange', 'storing'] as const) {
    const env = await signedIn(t)
    const { bench, ag, store, vault, first } = env
    const held = moment === 'exchange' ? env.hold() : undefined
    const storing = gate()
    const resume = gate()
    env.replies.push(resume.open)
    if (!held)
      vault.hold = text => {
        if (!text.includes('"pending"')) return
        vault.hold = undefined
        storing.open()
        return resume.opened
      }
    const cancelled = assert.rejects(bench.renewImages(), rejects('renewCancelled'))
    if (held) await within(held.issued)
    else await within(storing.opened)
    const issued = ag.newest
    const closing = bench.close()
    if (held) held.reply()
    else resume.open()
    await within(closing)
    // Exit itself waited: the new grant is revoked before close returns.
    assert.ok(ag.grants.get(issued)!.revoked)
    // The grant in use stays for the next start.
    const record = await store.read()
    assert.equal(grant(record.session?.refresh), grant(first.refresh))
    assert.ok(!record.pending && !record.superseded?.length && !record.retiring?.length)
    assert.ok(!ag.grants.get(grant(first.refresh)!)!.revoked)
    await cancelled
  }
})

test('exit never waits past its limit, and a closed app never writes the record again', async t => {
  const env = await setup(t)
  const { bench, ag, store, codec, profile, origin } = env
  exchangeTiming.exit = 100
  const held = env.hold()
  const login = bench.action({ type: 'login' })
  const id = await within(held.issued)
  // AG keeps the reply past the limit.
  await within(bench.close(), 5000)
  await within(login)
  let written = 0
  store.write = () => {
    written++
    return Promise.reject(Error('Closed app wrote its record'))
  }
  // The next start, with its own store, signs in meanwhile.
  const next = await env.start({ ...env.host, store: new LocalStore(profile, origin, codec) })
  await next.action({ type: 'login' })
  assert.ok(next.state.account)
  held.reply()
  // A closed app may still ask AG to revoke, but the record is not its own.
  await until(() => ag.grants.get(id)!.revoked)
  assert.equal(written, 0)
  assert.ok(!ag.grants.get(ag.newest)!.revoked)
  const record = await new LocalStore(profile, origin, codec).read()
  assert.equal(grant(record.session?.refresh), ag.newest)
})

test('a revocation that fails is queued encrypted, blocks the next sign-in and is retried at restart', async t => {
  const env = await setup(t)
  const { bench, ag, store } = env
  const lines: string[] = []
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    const original = console[name]
    console[name] = (...args: unknown[]) => void lines.push(args.map(String).join(' '))
    t.after(() => {
      console[name] = original
    })
  }
  const held = env.hold()
  const login = bench.action({ type: 'login' })
  const id = await within(held.issued)
  await bench.action({ type: 'cancelLogin' })
  await within(login)
  ag.revokeAll = true
  held.reply()
  await until(() => bench.state.offlineRevoke === true)
  assert.equal(bench.state.issue, 'revoke')
  const token = ag.tokens.get(id)!
  const record = await store.read()
  assert.deepEqual(record.retiring?.map(grantOf), [id])
  assert.equal(record.session, undefined)
  assert.deepEqual(await plain(env.profile, [token]), [])
  assert.ok(!JSON.stringify(bench.state).includes(token))
  // As after an offline sign-out, a new sign-in waits for this revocation.
  await bench.action({ type: 'login' })
  assert.equal(bench.state.issue, 'revoke')
  assert.equal(bench.state.account, undefined)
  assert.equal(ag.codes.length, 1)
  await bench.close()
  ag.revokeAll = false
  const next = await env.start()
  assert.ok(ag.grants.get(id)!.revoked)
  assert.ok(clean(await store.read()))
  assert.equal(next.state.offlineRevoke, false)
  assert.ok(lines.every(line => !line.includes(token) && !line.includes(id)))
})

test('a sign-out revocation in progress keeps a late grant that joins its queue', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, first } = env
  const held = env.hold()
  const renewing = bench.renewImages()
  const id = await within(held.issued)
  // AG keeps the sign-out revocation waiting while the late grant arrives.
  const signOut = env.holdRevoke(grant(first.refresh)!)
  const loggingOut = bench.action({ type: 'logout' })
  await assert.rejects(within(renewing), rejects('renewCancelled'))
  await within(signOut.reached)
  ag.revokeFails.add(id)
  held.reply()
  await until(() => ag.attempts.includes(id))
  signOut.reply()
  await within(loggingOut)
  assert.ok(ag.grants.get(grant(first.refresh)!)!.revoked)
  assert.deepEqual((await store.read()).retiring?.map(grantOf), [id])
  assert.equal(bench.state.offlineRevoke, true)
  assert.equal(bench.state.account, undefined)
  await bench.close()
  ag.revokeFails.clear()
  const next = await env.start()
  assert.ok(ag.grants.get(id)!.revoked)
  assert.ok(clean(await store.read()))
  assert.equal(next.state.offlineRevoke, false)
})

test('a late grant that joins the queue while an adoption fails to store stays queued', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, vault, first, connection } = env
  const late = env.hold()
  const cancelled = bench.renewImages()
  const id = await within(late.issued)
  bench.cancelRenewal()
  await assert.rejects(within(cancelled), rejects('renewCancelled'))
  ag.revokeFails.add(id)
  // Storing the next adoption waits, the late grant arrives, then storing fails.
  const storing = gate()
  const fail = gate()
  env.replies.push(fail.open)
  vault.hold = text => {
    if (!text.includes('"superseded":["' + first.refresh)) return
    vault.hold = undefined
    storing.open()
    return fail.opened.then(() => {
      throw Error('vault')
    })
  }
  const queued = gate()
  const write = store.write.bind(store)
  store.write = data => {
    if (data.superseded?.some(token => grantOf(token) === id)) queued.open()
    return write(data)
  }
  const adopting = bench.renewImages()
  await within(storing.opened)
  late.reply()
  await within(queued.opened)
  fail.open()
  await assert.rejects(within(adopting), rejects('storage'))
  assert.equal(grant(connection.session.refresh), grant(first.refresh))
  ag.revokeFails.clear()
  await until(() => ag.grants.get(id)!.revoked)
  await until(async () => {
    const record = await store.read()
    return record.superseded === undefined && grant(record.session?.refresh) === grant(first.refresh)
  })
  assert.ok(!ag.grants.get(grant(first.refresh)!)!.revoked)
})

test('cancelling a sign-in while it is stored revokes it, before or after it is kept', async t => {
  const env = await setup(t)
  const { bench, ag, store, vault, seen } = env
  // Before it is kept: while the earlier client state of its account is dropped.
  const dropping = gate()
  const resume = gate()
  env.replies.push(resume.open)
  const drop = store.dropClientState.bind(store)
  store.dropClientState = async owner => {
    store.dropClientState = drop
    dropping.open()
    await resume.opened
    return drop(owner)
  }
  const records: Device[] = []
  const write = store.write.bind(store)
  store.write = data => {
    records.push(structuredClone(data))
    return write(data)
  }
  const first = bench.action({ type: 'login' })
  await within(dropping.opened)
  await bench.action({ type: 'cancelLogin' })
  resume.open()
  let state = await within(first)
  assert.equal(state.issue, 'denied')
  assert.equal(state.account, undefined)
  const unused = ag.newest
  await until(() => ag.grants.get(unused)!.revoked)
  await until(async () => clean(await store.read()))
  // Never connected and never stored as the session, only queued for revocation.
  assert.ok(seen.every(s => s.account === undefined))
  assert.ok(records.length > 0 && records.every(record => !record.session))
  store.write = write
  // While it is written: it signs out again.
  const storing = gate()
  const proceed = gate()
  env.replies.push(proceed.open)
  vault.hold = text => {
    if (!text.includes('"session"')) return
    vault.hold = undefined
    storing.open()
    return proceed.opened
  }
  const second = bench.action({ type: 'login' })
  await within(storing.opened)
  await bench.action({ type: 'cancelLogin' })
  proceed.open()
  state = await within(second)
  assert.equal(state.issue, 'denied')
  assert.equal(state.account, undefined)
  const stored = ag.newest
  assert.notEqual(stored, unused)
  await until(() => ag.grants.get(stored)!.revoked)
  await until(async () => clean(await store.read()))
  assert.equal(ag.codes.length, 2)
})

test('a renewal cancelled or signed out while its new grant is being stored leaves nothing unrevoked', async t => {
  const env = await signedIn(t)
  const { bench, ag, store, vault, first } = env
  for (const end of ['cancel', 'logout'] as const) {
    const storing = gate()
    const resume = gate()
    env.replies.push(resume.open)
    vault.hold = text => {
      if (!text.includes('"pending"')) return
      vault.hold = undefined
      storing.open()
      return resume.opened
    }
    const renewing = bench.renewImages()
    await within(storing.opened)
    const issued = ag.newest
    const ended = end === 'cancel' ? bench.cancelRenewal() : bench.action({ type: 'logout' })
    resume.open()
    await assert.rejects(within(renewing), rejects('renewCancelled'))
    await ended
    await until(() => ag.grants.get(issued)!.revoked)
    const record = await store.read()
    assert.ok(!record.pending && !record.superseded?.length)
    if (end === 'cancel') assert.equal(grant(record.session?.refresh), grant(first.refresh))
    else await until(async () => clean(await store.read()))
  }
  assert.ok([...ag.grants.values()].every(g => g.revoked))
})

test('a grant for another installation is queued when its revocation fails', async t => {
  const env = await signedIn(t)
  const { bench, ag, store } = env
  ag.caps = { ...base, device_keys: true }
  ag.device = 'f'.repeat(32)
  ag.revokeAll = true
  await assert.rejects(bench.renewImages(), rejects('renewFailed'))
  const id = ag.newest
  assert.deepEqual((await store.read()).superseded?.map(grantOf), [id])
  ag.revokeAll = false
  await until(() => ag.grants.get(id)!.revoked)
  await until(async () => (await store.read()).superseded === undefined)
})

test('a reply lost after AG issued its grant is never retried and never guessed at', async t => {
  const env = await setup(t)
  const { bench, ag, store } = env
  ag.lose = true
  const state = await bench.action({ type: 'login' })
  assert.equal(state.issue, 'offline')
  assert.equal(state.account, undefined)
  assert.equal(ag.codes.length, 1)
  await bench.close()
  assert.ok(clean(await store.read()))
  // The app never learned which grant AG issued: only AG can expire it.
  assert.equal([...ag.grants.values()].filter(g => !g.revoked).length, 1)
})
