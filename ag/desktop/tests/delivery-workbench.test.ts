import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { Connection, grantOf, nonce } from '../src/main/client.ts'
import { language, setLanguage as changeLanguage } from '../src/i18n.ts'
import { issues as messages } from '../src/shared.ts'
import { checksum } from '../src/main/files.ts'
import { renewalTiming } from '../src/main/renewal.ts'
import { Product } from '../src/main/product.ts'
import type { NativeWindow } from '../src/main/native.ts'
import { LocalStore, type CryptoStore, type Device } from '../src/main/storage.ts'
import { Workbench, type Host } from '../src/main/workbench.ts'
import { fakeAG } from './delivery-fake.ts'
import { grant, rejects, scratch } from './fixture.ts'

// Production Workbench, PKCE callback, Connection and encrypted rename.
// Only the browser, OS encryption and AG are synthetic. Gates order faults.
Object.assign(renewalTiming, { poll: 10, quiet: 2, retry: 50, settle: 5000 })

function gate() {
  let open!: () => void
  const promise = new Promise<void>(resolve => (open = resolve))
  return { promise, open }
}

async function until(check: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 8000
  while (!(await check())) {
    if (Date.now() > deadline) throw Error('Timed out waiting for the delivery transition')
    await sleep(5)
  }
}

const active = (d: Device) => d.session && grantOf(d.session.refresh)

const shortTiming = { attempts: 2, acks: 2, request: 3000, backoff: 2, window: 10000 }

async function setup(t: TestContext, deliveryTiming: Host['deliveryTiming'] = shortTiming) {
  let bench: Workbench
  let store: LocalStore
  t.after(async () => {
    await bench?.close()
    await store?.read()
  })
  const fake = await fakeAG(t)
  const { ag, approve } = fake
  const folder = await scratch(t)
  const origin = ag.origin
  const key = randomBytes(32)
  const fault: {
    write?: (d: Device) => void | Promise<void>
    notify?: () => void
    rotate?: 'device' | 'installation'
  } = {}
  const codec: CryptoStore = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async text => {
      const data = JSON.parse(text)
      if (data.key === 'device') await fault.write?.(data.data)
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(text), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decryptStringAsync: async bytes => {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      const result = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()
      return { result, shouldReEncrypt: !!fault.rotate && fault.rotate === JSON.parse(result).key }
    }
  }
  const fresh = () => new LocalStore(folder, origin, codec)
  // An independent reader cannot accidentally wait on a still-pending write.
  const disk = () => fresh().read()
  const bytes = () => readFile(join(folder, 'local', checksum(origin), 'device'))
  const restoreCut = (cut: Buffer) => writeFile(join(folder, 'local', checksum(origin), 'device'), cut)
  const ui: string[] = []
  const browser = { opens: 0, deny: false }
  const secrets = new Set<string>()
  const host: Host = {
    origin,
    store: fresh(),
    runtime: { node: 'unreachable', worker: 'unreachable', scratch: folder },
    deliveryTiming,
    theme: () => false,
    folder: async () => folder,
    files: async () => [],
    exportPath: async () => undefined,
    renderPDF: async () => {
      throw Error('unexpected PDF')
    },
    reveal: async () => {},
    notify: s => {
      ui.push(JSON.stringify(s))
      fault.notify?.()
    },
    open: async url => {
      browser.opens++
      ui.push(url)
      const q = new URL(url).searchParams
      const redirect = q.get('redirect_uri')!
      assert.equal(q.get('images'), '1')
      assert.equal(q.get('wallets'), '1')
      assert.equal(q.get('code_challenge_method'), 'S256')
      assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/ag\/callback$/)
      const callback = new URL(redirect)
      callback.searchParams.set('state', q.get('state')!)
      if (browser.deny) callback.searchParams.set('error', 'access_denied')
      else callback.searchParams.set('code', approve(q.get('code_challenge')!, redirect))
      await (await fetch(callback)).text()
    }
  }
  const observed: string[] = []
  for (const endpoint of ['prepare', 'ack'] as const) {
    ag.arrive[endpoint] = async body => {
      const d = await disk()
      const record = d.delivery
      const encrypted = await bytes()
      if (
        !record ||
        record.restart !== 'review' ||
        record.id !== body.delivery_id ||
        record.secret !== body.delivery_secret ||
        record.binding.replaces !== active(d)
      )
        return 'missing durable identity or prior grant'
      secrets.add(record.secret)
      if (endpoint === 'prepare') {
        if (
          record.stage !== 'preparing' ||
          record.pkce?.code !== body.code ||
          record.pkce?.verifier !== body.code_verifier ||
          record.pkce?.redirect !== body.redirect_uri
        )
          return 'missing PKCE tuple'
        secrets.add(body.code)
        secrets.add(body.code_verifier)
      } else if (
        record.stage !== 'prepared' ||
        record.pkce ||
        !record.profile ||
        record.grant !== ag.receipts.get(record.id)?.grant
      )
        return 'uncommitted receipt'
      if ([...secrets].some(s => encrypted.includes(s))) return 'plaintext receipt'
      observed.push(endpoint)
      return undefined
    }
  }
  const start = async () => {
    store = fresh()
    bench = new Workbench({ ...host, store })
    await bench.init()
    return bench
  }
  await host.store.folder('45', folder)
  await start()
  const login = async () => {
    const state = await bench.action({ type: 'login' })
    assert.equal(state.issue, undefined)
    assert.ok(state.account)
    return bench.harness(folder, () => {}).connection
  }
  t.after(() => {
    assert.deepEqual(ag.errors, [])
    assert.equal(ag.calls.legacy, 0)
    assert.equal(ag.calls.replay, 0)
    assert.ok(ag.paths.filter(p => p.startsWith('/v1/')).every(p => ['/v1/models', '/v1/usage'].includes(p)))
    for (const value of secrets) assert.ok(!ui.some(s => s.includes(value)), 'receipt leaked to UI')
  })
  return {
    ...fake,
    fault,
    folder,
    fresh,
    disk,
    bytes,
    restoreCut,
    observed,
    browser,
    login,
    start,
    ui,
    get bench() {
      return bench
    },
    get store() {
      return store
    }
  }
}

test('personal login and in-place renewal use one approval each, even after lost prepare and ACK', async t => {
  const env = await setup(t)
  const { bench, ag, liveKeys, browser, disk, observed, folder } = env
  ag.plan.prepare = ['drop', 'drop']
  ag.plan.ack = ['drop']
  const c = await env.login()
  const first = grantOf(c.session.refresh)
  assert.deepEqual(observed, ['prepare', 'prepare', 'ack', 'ack'])
  assert.equal(ag.calls.status, 1)
  assert.equal(active(await disk()), first)
  assert.equal((await disk()).delivery, undefined)
  assert.equal(ag.calls.model, 2)
  await bench.unsent(folder, 'session-1', 'kept draft')
  const release = bench.activity(() => 'busy')
  let switched = false
  ag.beforeRevoke = async () => {
    const saved = await disk()
    switched = active(saved) === grantOf(c.session.refresh) && active(saved) !== first && !saved.delivery
  }
  ag.plan.ack = ['busy', 'ok']
  assert.deepEqual((await bench.renewImages()).groups, ['Fixture composite'])
  assert.equal(bench.harness(folder, () => {}).connection, c)
  assert.equal(await bench.unsent(folder, 'session-1'), 'kept draft')
  const saved = await disk()
  assert.ok(saved.session && !saved.delivery && !saved.pending)
  assert.equal(active(saved), grantOf(c.session.refresh))
  assert.deepEqual(saved.superseded?.map(grantOf), [first])
  assert.equal(liveKeys(), 2)
  assert.equal(ag.calls.model, 3, 'renewal revalidates the selected route with the new grant')
  assert.equal(ag.calls.refresh, 0)
  assert.equal(browser.opens, 2)
  assert.equal(ag.capabilities, 2)
  const bytes = await env.bytes()
  for (const value of [
    saved.session.access,
    saved.session.refresh,
    ...saved.session.wallets!.map(w => w.access)
  ]) {
    assert.ok(!bytes.includes(value))
    assert.ok(![...env.ui, JSON.stringify(bench.product())].some(s => s.includes(value)))
  }
  release()
  await until(() => ag.revoked.length > 0)
  assert.ok(switched)
  assert.deepEqual(ag.revoked, [first])
  assert.equal(liveKeys(), 1)
})

for (const retained of [true, false]) {
  test('renewal verifies an exact model against the replacement grant, retained = ' + retained, async t => {
    const { bench, login, ag, folder } = await setup(t)
    const connection = await login()
    const before = connection.session
    assert.equal(bench.harness(folder, () => {}).model, 'chat-a')
    ag.modelIds = id =>
      id === grantOf(before.refresh) ? ['chat-a'] : retained ? ['chat-b', 'chat-a'] : ['chat-b']
    await bench.renewImages()
    assert.notEqual(grantOf(connection.session.refresh), grantOf(before.refresh))
    assert.deepEqual(
      bench.state.models.map(model => model.id).sort(),
      retained ? ['chat-a', 'chat-b'] : ['chat-b']
    )
    assert.equal(ag.calls.wallet, 0)
    assert.equal(bench.state.model, retained ? 'chat-a' : undefined)
    if (retained) assert.equal(bench.harness(folder, () => {}).model, 'chat-a')
    else {
      assert.equal(bench.state.issue, 'model')
      assert.throws(() => bench.harness(folder, () => {}), rejects('model'))
      await bench.action({ type: 'sync' })
      assert.equal(bench.state.model, undefined)
    }
  })
}

for (const [operation, code, zh, en] of [
  [
    'prepare',
    'deliveryApproval',
    /设备签名.*管理员.*重新登录 AG/,
    /device signature.*administrator.*sign in to AG again/i
  ],
  [
    'ack',
    'deliveryAssignmentChanged',
    /设备授权已变更.*管理员.*重新登录 AG/,
    /device access.*changed.*administrator.*sign in to AG again/i
  ]
] as const) {
  for (const renewal of [false, true]) {
    const mode = renewal ? 'renewal' : 'login'
    test(mode + ' surfaces the ' + operation + ' policy refusal and cancels only that attempt', async t => {
      const env = await setup(t)
      const { ag, bench, browser, disk } = env
      const connection = renewal ? await env.login() : undefined
      const prior = active(await disk())
      const before = ag.order.length
      if (operation === 'prepare') ag.supervised = true
      else ag.plan.prepare = [{ after: () => void (ag.supervised = true) }]
      const previous = language()
      t.after(() => changeLanguage(previous))
      changeLanguage('zh')
      assert.match(messages[code], zh)
      changeLanguage('en')
      assert.match(messages[code], en)
      if (connection) {
        const product = draftProduct(t, env)
        assert.deepEqual(await product.request('renewImages', {}), { error: messages[code] })
        assert.equal(grantOf(connection.session.refresh), prior)
      } else {
        const state = await bench.action({ type: 'login' })
        assert.equal(state.issue, code)
        assert.ok(!state.account && !state.deliveryChoice)
      }
      assert.deepEqual(
        ag.order.slice(before),
        operation === 'prepare'
          ? ['prepare:403', 'cancel:200:cancelled']
          : ['prepare:200:pending', 'ack:401', 'cancel:200:cancelled']
      )
      assert.equal(ag.tombstones.size, Number(operation === 'prepare'))
      assert.equal(ag.calls.status + ag.calls.refresh, 0)
      assert.equal(browser.opens, Number(renewal) + 1)
      assert.equal(ag.keys.size, Number(renewal))
      assert.deepEqual(ag.revoked, [])
      const saved = await disk()
      assert.equal(active(saved), prior)
      assert.ok(!saved.delivery && !saved.superseded)
    })
  }
}

test('malformed opt-in, denial, wrong account and tampered ACK never fall back or replace the session', async t => {
  const { ag, login, browser, bench, disk, liveKeys } = await setup(t)
  ag.caps.delivery_ack_timeout_seconds = 299
  assert.equal((await bench.action({ type: 'login' })).issue, 'protocol')
  assert.equal(browser.opens, 0)
  ag.caps.delivery_ack_timeout_seconds = 300
  const c = await login()
  const first = grantOf(c.session.refresh)
  browser.deny = true
  await assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  browser.deny = false
  ag.profile.user_id++
  await assert.rejects(bench.renewImages(), rejects('accountMismatch'))
  ag.profile.user_id--
  assert.equal(ag.calls.ack, 1)
  ag.plan.ack = [
    {
      rewrite: text => {
        const data = JSON.parse(text)
        data.session.wallets[0].access_token = 'agd1.' + data.grant_id + '.' + nonce()
        return JSON.stringify(data)
      }
    }
  ]
  await assert.rejects(bench.renewImages(), rejects('renewFailed'))
  assert.equal(active(await disk()), first)
  assert.equal(grantOf(c.session.refresh), first)
  assert.equal(ag.calls.cancel, 2)
  assert.equal(liveKeys(), 1)
  assert.equal(ag.revoked.length, 0)
  await c.models()
})

for (const stage of ['preparing', 'prepared', 'switch'] as const) {
  test('failed encrypted ' + stage + ' write preserves the prior session', async t => {
    const { login, bench, ag, fault, disk, liveKeys } = await setup(t)
    const c = await login()
    const first = grantOf(c.session.refresh)
    fault.write = d => {
      if (stage === 'switch' ? active(d) !== first : d.delivery?.stage === stage) throw Error('disk')
    }
    await assert.rejects(bench.renewImages(), rejects('storage'))
    assert.equal(ag.calls.prepare, stage === 'preparing' ? 1 : 2)
    assert.equal(ag.calls.ack, stage === 'switch' ? 2 : 1)
    assert.equal(ag.calls.cancel, stage === 'preparing' ? 0 : 1)
    assert.equal(liveKeys(), 1)
    const d = await disk()
    assert.equal(active(d), first)
    assert.equal(grantOf(c.session.refresh), first)
    assert.ok(!d.superseded && !d.delivery)
    await c.models()
  })
}

test('a sign-in cancellation beats delayed prepare and the exact tombstone consumes no code', async t => {
  const { bench, ag, disk, liveKeys } = await setup(t)
  const hold = gate()
  ag.plan.prepare = [{ hold: hold.promise }]
  const signing = bench.action({ type: 'login' })
  await until(() => ag.calls.prepare === 1)
  await bench.action({ type: 'cancelLogin' })
  const result = await signing
  assert.equal(result.account, undefined)
  assert.equal(result.issue, 'denied')
  assert.equal((await disk()).delivery, undefined)
  hold.open()
  await until(() => ag.order.includes('prepare:409'))
  assert.deepEqual(ag.order, ['cancel:200:cancelled', 'prepare:409'])
  assert.ok([...ag.codes.values()].every(c => !c.used))
  assert.equal(ag.calls.ack, 0)
  assert.equal(liveKeys(), 0)
})

for (const during of ['before ACK', 'after activation', 'waiting for a picture']) {
  test('cancel renewal ' + during + ' closes exactly the replacement', async t => {
    const { bench, login, ag, disk, liveKeys } = await setup(t)
    const c = await login()
    const first = grantOf(c.session.refresh)
    const hold = gate()
    if (during === 'waiting for a picture') bench.activity(() => 'picture')
    else ag.plan.ack = [during === 'before ACK' ? { hold: hold.promise } : { answer: hold.promise }]
    const renewing = assert.rejects(bench.renewImages(), rejects('renewCancelled'))
    await until(() =>
      during === 'waiting for a picture'
        ? !!bench.product().renewal?.waiting
        : during === 'before ACK'
          ? ag.calls.ack === 2
          : liveKeys() === 2
    )
    bench.cancelRenewal()
    await renewing
    hold.open()
    if (during === 'before ACK') await until(() => ag.order.includes('ack:409'))
    const saved = await disk()
    assert.equal(active(saved), first)
    assert.ok(!saved.delivery && !saved.superseded)
    assert.equal(ag.calls.cancel, 1)
    assert.equal(liveKeys(), 1)
    await c.models()
  })
}

test('sign-out while ACK is in flight cancels the new grant before a different account can sign in', async t => {
  const { bench, login, ag, disk, liveKeys, folder } = await setup(t)
  const c = await login()
  const first = grantOf(c.session.refresh)
  await bench.unsent(folder, 'session-1', 'private draft')
  const reply = gate()
  ag.plan.ack = [{ answer: reply.promise }]
  const renewing = assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  await until(() => liveKeys() === 2)
  await bench.action({ type: 'logout' })
  await renewing
  assert.equal(liveKeys(), 0)
  assert.equal(ag.calls.cancel, 1)
  assert.deepEqual(ag.revoked, [first])
  ag.profile.user_id = 92
  ag.profile.label = 'Other account'
  await bench.action({ type: 'login' })
  reply.open()
  const saved = await disk()
  assert.ok(!saved.delivery && !saved.unsent && !saved.superseded)
  assert.equal(saved.session?.owner, '92')
  assert.equal(bench.state.account?.name, 'Other account')
  assert.equal(bench.state.workspace, undefined)
  assert.equal(liveKeys(), 1)
})

test('an offline cancellation is durable through quit and cannot become a login after restart', async t => {
  const { bench, ag, disk, start, liveKeys, browser } = await setup(t)
  const reply = gate()
  ag.plan.ack = [{ answer: reply.promise }]
  ag.plan.cancel = ['lose', 'lose', 'lose', 'lose']
  const signing = bench.action({ type: 'login' })
  await until(() => liveKeys() === 1)
  await bench.action({ type: 'cancelLogin' })
  await signing
  assert.equal((await disk()).delivery?.stage, 'cancelling')
  await bench.action({ type: 'login' })
  assert.equal(bench.state.issue, 'cancelPending')
  assert.equal(ag.calls.cancel, 2 * shortTiming.attempts)
  assert.equal(browser.opens, 1)
  await bench.close()
  reply.open()
  const next = await start()
  const saved = await disk()
  assert.ok(!saved.delivery && !saved.session)
  assert.equal(next.state.account, undefined)
  assert.equal(ag.calls.ack, 1)
  assert.equal(ag.calls.status, 0)
  assert.equal(liveKeys(), 0)
})

for (const stage of ['prepare', 'ack'] as const) {
  test(
    'quit during login keeps the durable ' + stage + ' for restart, without a new browser or refresh',
    async t => {
      const { bench, ag, disk, start, browser, liveKeys, only } = await setup(t)
      const reply = gate()
      ag.plan[stage] = [{ answer: reply.promise }]
      const signing = bench.action({ type: 'login' })
      await until(() => ag.order.some(step => step.startsWith(stage + ':200')))
      await bench.close()
      await signing
      reply.open()
      assert.equal(ag.calls.cancel, 0)
      assert.equal(ag.calls.model, 0)
      const stored = await disk()
      assert.equal(stored.delivery?.stage, stage === 'prepare' ? 'preparing' : 'prepared')
      assert.equal(stored.delivery?.restart, 'once')
      assert.ok(!stored.session)
      ag.caps.delivery_receipts_v1 = false
      const next = await start()
      assert.ok(next.state.account)
      assert.equal(active(await disk()), only().grant)
      assert.equal((await disk()).delivery, undefined)
      assert.equal(ag.calls.status, 1)
      assert.equal(ag.calls.refresh, 0)
      assert.equal(ag.capabilities, 1)
      assert.equal(browser.opens, 1)
      assert.equal(liveKeys(), 1)
    }
  )
}

test('restart after lost renewal ACK adopts once before an old access rotation or retirement', async t => {
  const { bench, login, ag, disk, start, browser, liveKeys, store } = await setup(t)
  const c = await login()
  const first = grantOf(c.session.refresh)
  const reply = gate()
  ag.plan.ack = [{ answer: reply.promise }]
  const renewing = assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  await until(() => liveKeys() === 2)
  await bench.close()
  await renewing
  reply.open()
  const d = await disk()
  assert.equal(active(d), first)
  assert.ok(d.delivery?.grant && d.session)
  d.session.renewAt = 0
  await store.write(d)
  const next = await start()
  assert.equal(active(await disk()), d.delivery.grant)
  assert.equal(browser.opens, 2)
  assert.equal(ag.calls.cancel, 0)
  assert.equal(ag.calls.refresh, 0)
  assert.ok(next.state.account)
  await until(() => ag.revoked.includes(first))
  assert.equal(liveKeys(), 1)
})

for (const mode of ['login', 'renewal'] as const) {
  test(mode + ' recovers all six lost ACKs after the ACK deadline without rotating fresh access', async t => {
    // Use the production retry budget. Only shorten the pauses.
    const { bench, ag, login, disk, start, browser, liveKeys } = await setup(t, { backoff: 1 })
    const previous = mode === 'renewal' ? await login() : undefined
    const before = await disk()
    const reads = ag.calls.model
    ag.plan.ack = Array(6).fill('drop')
    if (previous) await assert.rejects(bench.renewImages(), rejects('renewFailed'))
    else {
      const result = await bench.action({ type: 'login' })
      assert.equal(result.issue, 'offline')
      assert.ok(!result.account)
    }
    assert.deepEqual(ag.order.slice(-7), [...Array(6).fill('ack:200:active'), 'status:200:active'])
    assert.equal(ag.calls.model, reads)
    assert.equal(ag.calls.refresh, 0)
    assert.equal(ag.revoked.length, 0)
    const held = await disk()
    assert.ok(held.delivery?.stage === 'prepared' && held.delivery.grant)
    assert.ok(isDeepStrictEqual(held.session, before.session))
    assert.ok(!held.superseded && !held.pending)
    if (previous) await previous.models()
    await bench.close()

    // A live receipt outlasts its five-minute activation deadline.
    ag.clock += 301
    ag.caps.delivery_receipts_v1 = false
    const next = await start()
    assert.ok(next.state.account)
    const saved = await disk()
    assert.ok(active(saved) === held.delivery.grant && !saved.delivery)
    assert.deepEqual(ag.order.slice(-2), ['status:200:active', 'ack:200:active'])
    assert.equal(browser.opens, previous ? 2 : 1)
    assert.equal(ag.calls.prepare, browser.opens)
    assert.equal(ag.calls.ack, previous ? 8 : 7)
    assert.equal(ag.calls.refresh, 0)
    assert.equal(ag.calls.cancel, 0)
    assert.equal(ag.keys.size, browser.opens)
    const priorGrant = active(before)
    if (priorGrant) await until(() => ag.revoked.includes(priorGrant))
    assert.equal(liveKeys(), 1)
  })
}

test('a missing installation holds the prepared login until the original key returns', async t => {
  const { bench, ag, disk, start, bytes, browser, folder, only } = await setup(t)
  ag.plan.ack = ['drop', 'drop']
  await bench.action({ type: 'login' })
  await bench.close()
  assert.equal((await disk()).delivery?.stage, 'prepared')
  const before = await bytes()
  const calls = ag.paths.length
  const key = join(folder, 'local', checksum(ag.origin), 'installation')
  await rename(key, key + '.held')
  const blocked = await start()
  assert.equal(blocked.state.issue, 'installation')
  await blocked.action({ type: 'login' })
  await blocked.action({ type: 'retryRevoke' })
  await blocked.close()
  assert.equal(ag.paths.length, calls)
  assert.ok((await bytes()).equals(before))
  await rename(key + '.held', key)
  const resumed = await start()
  assert.ok(resumed.state.account)
  assert.equal(active(await disk()), only().grant)
  assert.equal(browser.opens, 1)
  assert.equal(ag.calls.refresh + ag.calls.cancel + ag.revoked.length, 0)
})

test('an ACK reporting expired access recovers once, and a lost refresh is never replayed', async t => {
  const { bench, ag, disk, start, liveKeys, only } = await setup(t)
  ag.plan.ack = [
    {
      after: () => {
        only().accessUntil = ag.clock
      },
      drop: true
    }
  ]
  ag.plan.refresh = ['drop']
  await bench.action({ type: 'login' })
  assert.equal(ag.calls.refresh, 1)
  assert.equal((await disk()).delivery?.stage, 'prepared')
  await bench.close()
  const next = await start()
  assert.equal(next.state.account, undefined)
  assert.equal((await disk()).delivery, undefined)
  assert.equal(ag.calls.refresh, 1)
  assert.equal(ag.calls.cancel, 1)
  assert.equal(liveKeys(), 0)
})

test('a failed switch cannot leak into a concurrent device snapshot', async t => {
  const { store, fault, disk } = await setup(t)
  const device: Device = { theme: 'light' }
  const entered = gate()
  const release = gate()
  fault.write = async d => {
    if (d.theme !== 'dark') return
    entered.open()
    await release.promise
    throw Error('disk')
  }
  const failed = assert.rejects(
    store.writeDelivery(device, d => {
      d.theme = 'dark'
    }),
    rejects('storage')
  )
  await entered.promise
  device.unsent = { example: 'draft' }
  const saved = store.write(device)
  release.open()
  await Promise.all([failed, saved])
  assert.deepEqual(await disk(), { theme: 'light', unsent: { example: 'draft' } })
})

test('sign-out during the final encrypted rename revokes both the winner and its predecessor', async t => {
  const { login, bench, fault, disk, ag, liveKeys } = await setup(t)
  await login()
  const entered = gate()
  const finish = gate()
  fault.write = async d => {
    if (!d.superseded?.length) return
    entered.open()
    await finish.promise
  }
  const renewing = bench.renewImages()
  await entered.promise
  const signingOut = bench.action({ type: 'logout' })
  finish.open()
  await Promise.all([renewing, signingOut])
  const saved = await disk()
  assert.ok(!saved.session && !saved.delivery && !saved.superseded && !saved.retiring?.length)
  assert.equal(bench.state.account, undefined)
  assert.equal(liveKeys(), 0)
  assert.equal(new Set(ag.revoked).size, 2)
})

test('sign-out retains an offline exact cancel for retry even if its first encrypted marker fails', async t => {
  const { login, bench, ag, fault, disk, liveKeys } = await setup(t)
  await login()
  const reply = gate()
  ag.plan.ack = [{ answer: reply.promise }]
  ag.plan.cancel = ['lose', 'lose']
  fault.write = d => {
    if (d.delivery?.stage === 'cancelling') {
      fault.write = undefined
      throw Error('disk')
    }
  }
  const renewing = assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  await until(() => liveKeys() === 2)
  await bench.action({ type: 'logout' })
  await renewing
  reply.open()
  const saved = await disk()
  assert.ok(!saved.session && !saved.retiring?.length)
  assert.equal(saved.delivery?.stage, 'cancelling')
  assert.equal(bench.state.offlineRevoke, true)
  assert.equal(liveKeys(), 1)
  await bench.action({ type: 'retryRevoke' })
  assert.equal(bench.state.offlineRevoke, false)
  assert.equal((await disk()).delivery, undefined)
  assert.equal(liveKeys(), 0)
})

test('a sign-in cancelled during its atomic write never uses the new grant', async t => {
  const { bench, fault, disk, ag, liveKeys } = await setup(t)
  const entered = gate()
  const finish = gate()
  fault.write = async d => {
    if (!d.session) return
    entered.open()
    await finish.promise
  }
  const signing = bench.action({ type: 'login' })
  await entered.promise
  await bench.action({ type: 'cancelLogin' })
  finish.open()
  const result = await signing
  assert.equal(result.account, undefined)
  assert.equal(result.issue, 'denied')
  assert.equal(ag.calls.model, 0)
  assert.equal((await disk()).session, undefined)
  assert.equal(liveKeys(), 0)
})

test('expiry of a prepared renewal during shutdown leaves only the old authorization', async t => {
  const { bench, login, ag, start, disk, liveKeys } = await setup(t)
  const c = await login()
  const first = grantOf(c.session.refresh)
  const hold = gate()
  ag.plan.ack = [{ hold: hold.promise }]
  const renewing = assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  await until(() => ag.calls.ack === 2)
  await bench.close()
  await renewing
  ag.clock += 301
  hold.open()
  await until(() => ag.order.includes('ack:410'))
  const next = await start()
  assert.ok(next.state.account)
  assert.equal(active(await disk()), first)
  assert.equal((await disk()).delivery, undefined)
  assert.equal(ag.calls.refresh, 0)
  assert.equal(liveKeys(), 1)
})

test('a frozen process after active ACK keeps the original proofs for explicit recovery', async t => {
  const { ag, bench, start, fault, disk, only, liveKeys, browser } = await setup(t)
  // Once AG commits, this instance can neither write its disk nor reach AG.
  ag.plan.ack = [
    {
      after: () => {
        ag.blackhole = true
        fault.write = () => {
          throw Error('frozen')
        }
      },
      drop: true
    }
  ]
  await bench.action({ type: 'login' })
  await bench.close()
  const d = await disk()
  assert.ok(!d.session && d.delivery?.stage === 'prepared')
  assert.equal(d.delivery.grant, only().grant)
  ag.blackhole = false
  fault.write = undefined
  // Intentional policy change. A frozen disk also conceals a lost cancellation.
  // Previously this snapshot signed in automatically on the very next start.
  const acks = ag.calls.ack
  const next = await start()
  assert.ok(!next.state.account && next.state.deliveryChoice?.ready)
  assert.equal(ag.calls.ack, acks)
  await next.action({
    type: 'deliveryChoice',
    ticket: next.state.deliveryChoice.ticket,
    decision: 'continue'
  })
  assert.ok(next.state.account)
  assert.equal(active(await disk()), only().grant)
  assert.equal(ag.calls.refresh, 0)
  assert.equal(ag.calls.cancel, 0)
  assert.equal(liveKeys(), 1)
  assert.equal(browser.opens, 1)
})

test('a renewal left alongside a newly signed installation is cancelled before another ACK', async t => {
  const { ag, login, bench, start, store, disk, liveKeys } = await setup(t)
  const c = await login()
  const first = grantOf(c.session.refresh)
  const reply = gate()
  ag.plan.ack = [{ answer: reply.promise }]
  const renewing = assert.rejects(bench.renewImages(), rejects('renewCancelled'))
  await until(() => liveKeys() === 2)
  await bench.close()
  await renewing
  reply.open()
  const saved = await disk()
  assert.ok(saved.session && saved.delivery?.stage === 'prepared')
  const device = (await store.identity()).id
  saved.session.deviceId = device
  await store.write(saved)
  const requests = ag.calls.ack
  await start()
  const recovered = await disk()
  assert.equal(active(recovered), first)
  assert.equal(recovered.session?.deviceId, device)
  assert.equal(recovered.delivery, undefined)
  assert.equal(ag.calls.ack, requests)
  assert.equal(ag.calls.cancel, 1)
  assert.equal(liveKeys(), 1)
})

const cuts = ['prepare', 'pending', 'activating', 'ack'] as const
type Cut = (typeof cuts)[number]
type Environment = Awaited<ReturnType<typeof setup>>

async function interrupt(env: Environment, renewal: boolean, cut: Cut) {
  const { ag, folder } = env
  if (renewal) {
    await env.login()
    await env.bench.unsent(folder, 'session-1', 'preserved')
    await env.bench.close()
    await env.start()
  }
  const { bench } = env
  const prior = active(await env.disk())
  const answer = gate(),
    received = gate()
  if (cut === 'activating') ag.publish = false
  if (cut === 'pending') {
    // Prepared locally, first ACK lost before reaching the synthetic peer.
    const check = ag.arrive.ack!
    ag.arrive.ack = async body => {
      const problem = await check(body)
      received.open()
      await answer.promise
      ag.arrive.ack = check
      return problem
    }
    ag.plan.ack = ['lose']
  } else ag.plan[cut === 'prepare' ? 'prepare' : 'ack'] = [{ after: received.open, answer: answer.promise }]
  const job = renewal
    ? bench.renewImages().then(
        () => undefined,
        (e: unknown) => (e as { code: string }).code
      )
    : bench.action({ type: 'login' }).then(s => s.issue)
  await received.promise
  const device = await env.disk()
  assert.ok(device.delivery?.restart === 'review')
  const receipt = ag.receipts.get(device.delivery.id)!
  assert.equal(
    receipt.phase,
    cut === 'prepare' || cut === 'pending' ? 'pending' : cut === 'ack' ? 'active' : 'activating'
  )
  assert.equal(device.delivery.stage, cut === 'prepare' ? 'preparing' : 'prepared')
  const bytes = await env.bytes()
  return {
    prior,
    device,
    receipt,
    bytes,
    job,
    release: async () => {
      answer.open()
      ag.publish = true
      await sleep(1)
    }
  }
}

// Four stages × two flows × four cuts. Every pair compares an ordinary
// interruption to the same encrypted bytes and peer state after a lost
// cancellation. prepare/ack × the last three cuts are the twelve reproduced
// consentfix14 failures. Only completed device writes survive a simulated cut.
for (const renewal of [false, true])
  for (const cut of cuts)
    for (const loss of ['before-write', 'before-durable', 'permanent-exit', 'permanent-quit']) {
      test('review pair ' + [renewal ? 'renew' : 'login', cut, loss].join('.'), async t => {
        const env = await setup(t, { ...shortTiming, attempts: 3 })
        const { ag, fault, disk, bytes, start, restoreCut, browser, folder } = env
        const held = await interrupt(env, renewal, cut)
        const { bench } = env
        const original = structuredClone(held.receipt)
        const stopped = gate(),
          release = gate()
        const permanent = loss.startsWith('permanent')
        let attempts = 0
        ag.plan.cancel = ['lose', 'lose', 'lose']
        fault.write = async d => {
          assert.equal(d.delivery?.stage, 'cancelling')
          assert.ok(!d.delivery?.pkce && !d.delivery?.restart)
          attempts++
          if (permanent || (attempts === 1 && loss === 'before-durable')) throw Error('storage')
          stopped.open()
          await release.promise
        }
        let cutBytes: Buffer
        try {
          if (renewal) bench.cancelRenewal()
          else await bench.action({ type: 'cancelLogin' })
          if (permanent) assert.equal(await held.job, 'cancelUnconfirmed')
          else {
            await stopped.promise
            await until(() => ag.calls.cancel === 3)
          }
          cutBytes = await bytes()
          assert.ok(cutBytes.equals(held.bytes) && isDeepStrictEqual(held.receipt, original))
        } finally {
          release.open()
          await held.job
          await held.release()
        }
        await bench.close()
        assert.equal(attempts, permanent ? 4 : loss === 'before-write' ? 1 : 2)
        if (loss === 'permanent-quit') cutBytes = await bytes()
        assert.ok(cutBytes.equals(held.bytes) && isDeepStrictEqual(held.receipt, original))
        fault.write = undefined
        ag.clock += 30
        ag.caps.delivery_receipts_v1 = false
        const acks = ag.calls.ack,
          roots = ag.keys.size,
          approvals = browser.opens,
          statuses = ag.calls.status
        for (const snapshot of [held.bytes, cutBytes]) {
          await restoreCut(snapshot)
          const reader = await start()
          const choice = reader.state.deliveryChoice
          assert.ok(choice?.ready && !choice.deferred)
          assert.equal(choice.mode, renewal ? 'renewal' : 'login')
          const visible = JSON.stringify([reader.state, renewal && reader.product()])
          const r = held.device.delivery!
          for (const value of [r.id, r.secret, r.pkce?.code, r.pkce?.verifier, r.grant, r.binding.replaces]) {
            if (value) assert.ok(!visible.includes(value), 'private recovery material in snapshot')
          }
          assert.equal(active(await disk()), held.prior)
          if (renewal) {
            assert.equal(await reader.unsent(folder, 'session-1'), 'preserved')
            await reader.harness(folder, () => {}).connection.models()
            await assert.rejects(reader.renewImages(), rejects('busy'))
          } else {
            assert.ok(!reader.state.account)
            await reader.action({ type: 'login' })
          }
          await reader.action({ type: 'deliveryChoice', ticket: choice.ticket, decision: 'later' })
          assert.ok(reader.state.deliveryChoice?.deferred)
          await reader.action({ type: 'deliveryChoice', ticket: choice.ticket, decision: 'continue' })
          await reader.close()
          assert.equal((await disk()).delivery?.restart, 'review')
          assert.ok(isDeepStrictEqual(held.receipt, original))
        }
        assert.equal(ag.calls.status, statuses + 2)
        assert.equal(ag.calls.ack, acks)
        assert.equal(ag.calls.refresh + ag.calls.wallet + ag.revoked.length, 0)
        assert.equal(ag.keys.size, roots)
        assert.equal(browser.opens, approvals)
        const next = await start()
        const choice = next.state.deliveryChoice!
        const decision = permanent ? 'discard' : 'continue'
        const action = () => next.action({ type: 'deliveryChoice', ticket: choice.ticket, decision })
        const cancels = ag.calls.cancel
        await Promise.all([action(), action()])
        await next.action({ type: 'deliveryChoice', ticket: choice.ticket, decision: 'continue' })
        const saved = await disk()
        assert.ok(!saved.delivery && !next.state.deliveryChoice)
        assert.equal(active(saved), permanent ? held.prior : held.receipt.grant)
        assert.equal(ag.calls.status, statuses + (permanent ? 3 : 4))
        assert.equal(ag.calls.ack, acks + (permanent ? 0 : 1))
        assert.equal(ag.calls.cancel, cancels + (permanent ? 1 : 0))
        assert.equal(held.receipt.phase, permanent ? 'cancelled' : 'active')
        assert.equal(held.receipt.keys.length, permanent ? original.keys.length : 1)
        if (renewal) {
          assert.equal(await next.unsent(folder, 'session-1'), 'preserved')
          if (!permanent) await until(() => ag.revoked.includes(held.prior!))
        }
        assert.equal(ag.revoked.length, renewal && !permanent ? 1 : 0)
        assert.equal(ag.calls.refresh, 0)
        assert.equal(browser.opens, approvals)
      })
    }

async function cutBeforeSeal(t: TestContext, renewal: boolean, cut: Cut, legacy = false) {
  const env = await setup(t)
  const held = await interrupt(env, renewal, cut)
  await env.bench.close(undefined, Promise.resolve(false))
  await held.job
  await held.release()
  assert.ok((await env.bytes()).equals(held.bytes))
  if (legacy) {
    delete held.device.delivery!.restart
    await env.store.write(held.device)
  }
  return { env, held }
}

test('shell renewal review does not auto-select from a replacement group', async t => {
  const env = await setup(t)
  const { ag, folder } = env
  const connection = await env.login()
  ag.plan.ack = ['drop', 'drop']
  ag.profile = { ...ag.profile, group_id: 32, image_group_ids: [32] }
  await assert.rejects(env.bench.renewImages(), rejects('renewFailed'))
  await env.bench.close(undefined, Promise.resolve(false))
  const next = await env.start()
  const ticket = next.state.deliveryChoice!.ticket
  await next.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
  assert.notEqual(active(await env.disk()), grantOf(connection.session.refresh))
  assert.equal(next.state.walletId, 32)
  assert.equal(next.state.model, undefined)
  assert.equal(next.state.issue, 'model')
  assert.equal(ag.calls.wallet, 0)
  assert.throws(() => next.harness(folder, () => {}), rejects('model'))
})

test('policy change during activation leaves only exact cancellation after a lost cancel', async t => {
  const { env, held } = await cutBeforeSeal(t, false, 'activating')
  const { ag, start, disk, liveKeys } = env
  ag.supervised = true
  ag.plan.cancel = ['lose', 'lose']
  const bench = await start()
  const ticket = bench.state.deliveryChoice!.ticket
  await bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
  assert.equal(bench.state.issue, 'cancelPending')
  const marker = (await disk()).delivery
  assert.ok(marker?.stage === 'cancelling' && !marker.restart && !marker.pkce)
  assert.equal(marker.id, held.receipt.id)
  assert.equal(ag.order.at(-1), 'ack:401')
  const before = ag.paths.length
  await bench.close()
  const next = await start()
  assert.deepEqual(ag.paths.slice(before), ['/api/v1/desktop/delivery/v1/cancel'])
  assert.equal(held.receipt.phase, 'cancelled')
  assert.equal(liveKeys(), 0)
  assert.ok(!next.state.account && !next.state.deliveryChoice && !(await disk()).delivery)
})

for (const renewal of [false, true]) {
  const mode = renewal ? 'renewal' : 'login'
  for (const cut of cuts)
    test(mode + ' old snapshot ' + cut + ' needs review through offline and retry', async t => {
      const { env, held } = await cutBeforeSeal(t, renewal, cut, true)
      const { ag, start, disk, browser } = env
      const acks = ag.calls.ack,
        opens = browser.opens
      ag.plan.status = ['lose']
      const bench = await start()
      const offline = bench.state.deliveryChoice!
      assert.ok(!offline.ready)
      assert.equal((await disk()).delivery?.restart, 'review')
      await bench.action({ type: 'deliveryChoice', ticket: offline.ticket, decision: 'continue' })
      assert.equal(ag.calls.status, 1)
      await bench.action({ type: 'deliveryChoice', ticket: offline.ticket, decision: 'check' })
      const checked = bench.state.deliveryChoice!
      assert.ok(checked.ready && checked.ticket !== offline.ticket)
      assert.equal(ag.calls.ack, acks)
      ag.plan.status = ['lose']
      await bench.action({ type: 'deliveryChoice', ticket: checked.ticket, decision: 'continue' })
      const retry = bench.state.deliveryChoice!
      assert.ok(retry.ready && retry.ticket !== checked.ticket && retry.issue)
      assert.equal(ag.calls.ack, acks)
      assert.equal(active(await disk()), held.prior)
      await bench.action({ type: 'deliveryChoice', ticket: retry.ticket, decision: 'continue' })
      assert.equal(active(await disk()), held.receipt.grant)
      assert.equal(ag.calls.status, 4)
      assert.equal(ag.calls.ack, acks + 1)
      assert.equal(ag.calls.refresh, 0)
      assert.equal(browser.opens, opens)
    })
  test(mode + ' legacy migration failure blocks Continue and permits exact offline discard', async t => {
    const { env, held } = await cutBeforeSeal(t, renewal, 'prepare', true)
    const { fault, ag, disk } = env
    fault.write = d => {
      if (d.delivery?.restart === 'review') throw Error('storage')
    }
    const bench = await env.start()
    const choose = (decision: 'continue' | 'discard') =>
      bench.action({ type: 'deliveryChoice', ticket: bench.state.deliveryChoice!.ticket, decision })
    await choose('continue')
    assert.equal(bench.state.deliveryChoice?.issue, 'storage')
    assert.equal(ag.calls.status, 1)
    ag.plan.cancel = ['lose', 'lose']
    await choose('discard')
    const marker = (await disk()).delivery
    assert.ok(marker?.stage === 'cancelling' && !marker.pkce && !marker.restart)
    await bench.close()
    const opened = await env.start()
    assert.ok(!opened.state.deliveryChoice && !(await disk()).delivery)
    assert.equal(active(await disk()), held.prior)
    assert.equal(held.receipt.phase, 'cancelled')
    assert.equal(ag.calls.status, 1)
    assert.equal(ag.calls.ack, Number(renewal))
  })
  test(
    mode + ' failed consume cannot accept decisions, successful consume precedes all recovery',
    async t => {
      const env = await setup(t)
      const held = await interrupt(env, renewal, 'ack')
      await env.bench.close()
      await held.job
      await held.release()
      const { ag, disk, fault, start } = env
      assert.equal((await disk()).delivery?.restart, 'once')
      fault.write = d => {
        if (d.delivery?.restart === 'review') throw Error('storage')
      }
      const n = ag.paths.length
      const blocked = await start()
      assert.ok(blocked.state.restoreBlocked && !blocked.state.deliveryChoice)
      await blocked.action({ type: 'login' })
      await blocked.action({ type: 'logout' })
      await blocked.close()
      assert.equal(ag.paths.length, n)
      assert.equal((await disk()).delivery?.restart, 'once')
      fault.write = undefined
      let consumed = false
      ag.arrive.status = async () => {
        consumed = (await disk()).delivery?.restart === 'review'
        return undefined
      }
      const opened = await start()
      assert.ok(consumed && !opened.state.deliveryChoice)
      assert.equal(active(await disk()), held.receipt.grant)
    }
  )
  test(mode + ' cancellation beats late explicit ACK and a duplicate Continue', async t => {
    const { env, held } = await cutBeforeSeal(t, renewal, 'prepare')
    const { ag, start, disk } = env
    const bench = await start()
    const ticket = bench.state.deliveryChoice!.ticket
    const reply = gate(),
      gateHit = gate()
    ag.plan.ack = [{ after: gateHit.open, answer: reply.promise }]
    const choose = () => bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
    const first = choose()
    await gateHit.promise
    await choose()
    await bench.action({ type: 'cancelDelivery', ticket })
    await first
    reply.open()
    await choose()
    assert.ok(!bench.state.deliveryChoice && !(await disk()).delivery)
    assert.equal(held.receipt.phase, 'cancelled')
    assert.equal(active(await disk()), held.prior)
    assert.equal(ag.calls.cancel, 1)
    assert.equal(ag.revoked.length, 0)
  })
  test(mode + ' a changed first pending profile fails closed before ACK', async t => {
    const { env, held } = await cutBeforeSeal(t, renewal, 'prepare')
    const bench = await env.start()
    held.receipt.profile.group_name += ' changed'
    await bench.action({
      type: 'deliveryChoice',
      ticket: bench.state.deliveryChoice!.ticket,
      decision: 'continue'
    })
    assert.equal(held.receipt.phase, 'cancelled')
    assert.equal(env.ag.calls.ack, Number(renewal))
    assert.equal(active(await env.disk()), held.prior)
  })
  test(mode + ' pending receipt expires during review without refreshing or signing out', async t => {
    const { env, held } = await cutBeforeSeal(t, renewal, 'pending')
    const bench = await env.start()
    const acks = env.ag.calls.ack
    env.ag.clock = held.receipt.deadline
    await bench.action({
      type: 'deliveryChoice',
      ticket: bench.state.deliveryChoice!.ticket,
      decision: 'continue'
    })
    assert.equal(held.receipt.phase, 'expired')
    assert.equal(active(await env.disk()), held.prior)
    assert.equal(env.ag.calls.ack, acks)
    assert.equal(env.ag.calls.refresh + env.ag.revoked.length, 0)
  })
}

test('the first authenticated read can expire a newly resumed login', async t => {
  const { env, held } = await cutBeforeSeal(t, false, 'ack')
  const bench = await env.start()
  env.ag.plan.ack = [{ after: () => void (held.receipt.runtime = false) }]
  await bench.action({
    type: 'deliveryChoice',
    ticket: bench.state.deliveryChoice!.ticket,
    decision: 'continue'
  })
  assert.equal(bench.state.issue, 'expired')
  assert.ok(!bench.state.account && !bench.state.deliveryChoice)
  assert.deepEqual(env.ag.revoked, [held.receipt.grant])
  assert.ok(!(await env.disk()).session)
})

test('review rechecks the actual installation, current owner, predecessor and full approval', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'ack')
  const { ag, start, folder, store } = env
  const bench = await start()
  const n = ag.paths.length
  const key = join(folder, 'local', checksum(ag.origin), 'installation')
  const attempt = () => bench.chooseRenewal(bench.product().renewalChoice!.ticket, 'continue')
  await rename(key, key + '.held')
  await assert.rejects(attempt(), rejects('installation'))
  await rename(key + '.held', key)
  for (const change of ['owner', 'predecessor', 'scope', 'proof', 'account-mode']) {
    const d = structuredClone(held.device)
    if (change === 'owner') d.session!.owner = '99'
    if (change === 'predecessor') {
      const next = nonce()
      d.session!.refresh = d.session!.refresh.replace(held.prior!, next)
      d.session!.access = d.session!.access.replace(held.prior!, next)
    }
    if (change === 'scope') d.delivery!.binding.images = false
    if (change === 'proof') d.delivery!.secret = nonce()
    if (change === 'account-mode') d.session!.deviceId = d.installationId
    await store.write(d)
    await assert.rejects(attempt(), rejects('storage'))
    assert.ok(isDeepStrictEqual(await env.disk(), d))
  }
  await env.restoreCut(held.bytes)
  assert.equal(ag.paths.length, n)
  const stale = bench.product().renewalChoice!.ticket
  await bench.action({ type: 'logout' })
  assert.ok(!bench.state.account)
  ag.profile.user_id = 99
  await bench.action({ type: 'login' })
  const activeNow = active(await env.disk()),
    count = ag.paths.length
  assert.ok(activeNow && activeNow !== held.prior)
  await assert.rejects(bench.chooseRenewal(stale, 'continue'), rejects('busy'))
  await bench.action({ type: 'deliveryChoice', ticket: stale, decision: 'discard' })
  assert.equal(ag.paths.length, count)
  assert.equal(active(await env.disk()), activeNow)
})

test('signed-in bridge checks a fresh gesture, defers, resumes in place and waits for quiet retirement', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'ack')
  const { ag, start, folder, disk } = env
  const bench = await start()
  const config = bench.harness(folder, () => {})
  let gesture = false,
    routed = false,
    picture = true
  const release = bench.activity(() => (picture ? 'picture' : 'busy'))
  const product = new Product(
    config,
    folder,
    bench,
    {
      attachChannel: () => () => {},
      updateGroup: () => {
        routed = true
        return {}
      }
    } as unknown as NativeWindow,
    () => {},
    () => {},
    async () => false,
    {
      images: { approve: async () => false, normalize: bytes => bytes },
      choose: async () => undefined,
      approve: async () => false,
      environment: {
        activated: () => {
          const ok = gesture
          gesture = false
          return ok
        },
        confirm: async () => false
      }
    }
  )
  t.after(() => product.dispose())
  const ticket = bench.product().renewalChoice!.ticket
  const request = (decision: string, handle = ticket) =>
    product.request('chooseRenewal', { ticket: handle, decision })
  assert.ok('error' in (await request('continue')))
  gesture = true
  assert.ok('error' in (await request('yes')))
  assert.ok('result' in (await request('later')))
  gesture = true
  assert.ok('error' in (await request('continue')))
  assert.equal(active(await disk()), held.prior)
  const checked = bench.product().renewalChoice!
  assert.ok(checked.deferred)
  gesture = true
  const waiting = request('continue', checked.ticket)
  await until(() => !!bench.product().renewal?.waiting)
  assert.equal(active(await disk()), held.prior)
  picture = false
  assert.ok('result' in (await waiting))
  assert.ok(routed && !bench.product().renewalChoice)
  assert.equal(bench.harness(folder, () => {}).connection, config.connection)
  assert.equal(active(await disk()), held.receipt.grant)
  assert.equal(ag.revoked.length, 0)
  release()
  await until(() => ag.revoked.includes(held.prior!))
  assert.equal(await bench.unsent(folder, 'session-1'), 'preserved')
})

for (const renewal of [false, true]) {
  const mode = renewal ? 'renewal' : 'login'
  test(mode + ' simultaneous quit joins an accepted discard before promotion', async t => {
    const { env, held } = await cutBeforeSeal(t, renewal, 'prepare')
    const bench = await env.start()
    const { ticket } = bench.state.deliveryChoice!
    env.ag.plan.cancel = ['lose', 'lose']
    await Promise.all([bench.action({ type: 'deliveryChoice', ticket, decision: 'discard' }), bench.close()])
    const d = await env.disk()
    assert.ok(d.delivery?.stage === 'cancelling' && !d.delivery.restart && !d.delivery.pkce)
    const statuses = env.ag.calls.status
    await env.start()
    assert.equal(env.ag.calls.status, statuses)
    assert.equal(held.receipt.phase, 'cancelled')
    assert.equal(active(await env.disk()), held.prior)
  })
  test(mode + ' a second interruption after consuming a clean handoff needs a new decision', async t => {
    const env = await setup(t)
    const held = await interrupt(env, renewal, 'ack')
    await env.bench.close()
    await held.job
    await held.release()
    const { ag, disk, start } = env
    const ack = ag.calls.ack
    ag.plan.status = ['lose']
    const opened = await start()
    assert.equal((await disk()).delivery?.restart, 'review')
    await opened.close(undefined, Promise.resolve(false))
    const next = await start()
    assert.ok(next.state.deliveryChoice?.ready)
    assert.equal(ag.calls.ack, ack)
    assert.equal(active(await disk()), held.prior)
  })
  test(mode + ' an active interrupted receipt past access expiry still needs a sessionless ACK', async t => {
    const { env, held } = await cutBeforeSeal(t, renewal, 'ack')
    const { ag, disk, start } = env
    ag.clock = held.receipt.accessUntil
    // The synthetic peer jumped ten minutes. Mark the predecessor due too,
    // so this test exercises recovery instead of an unrelated metadata 401.
    if (held.device.session) {
      held.device.session.renewAt = 0
      await env.store.write(held.device)
    }
    const bench = await start()
    assert.equal(ag.calls.refresh, 0)
    const choose = () =>
      bench.action({
        type: 'deliveryChoice',
        ticket: bench.state.deliveryChoice!.ticket,
        decision: 'continue'
      })
    ag.plan.ack = [{ expiredAck: true }]
    await choose()
    assert.ok(bench.state.deliveryChoice?.ready)
    assert.equal(ag.calls.refresh, 0)
    assert.equal(active(await disk()), held.prior)
    await choose()
    assert.equal(ag.calls.refresh, 1)
    assert.equal(active(await disk()), held.receipt.grant)
    assert.ok(!bench.state.deliveryChoice)
  })
}

test('an interrupted renewal with a due predecessor rotates neither grant before a decision', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'ack')
  held.device.session!.renewAt = 0
  await env.store.write(held.device)
  const bench = await env.start()
  assert.ok(bench.state.account && bench.state.deliveryChoice?.ready)
  assert.equal(env.ag.calls.refresh, 0)
  assert.equal(active(await env.disk()), held.prior)
  await bench.action({
    type: 'deliveryChoice',
    ticket: bench.state.deliveryChoice.ticket,
    decision: 'continue'
  })
  assert.equal(active(await env.disk()), held.receipt.grant)
  assert.equal(env.ag.calls.refresh, 0)
})

test('a different durable attempt during a delayed status is never acknowledged or cleared', async t => {
  const { env, held } = await cutBeforeSeal(t, false, 'prepare')
  const bench = await env.start()
  const reply = gate(),
    reached = gate()
  env.ag.plan.status = [{ after: reached.open, answer: reply.promise }]
  const job = bench.action({
    type: 'deliveryChoice',
    ticket: bench.state.deliveryChoice!.ticket,
    decision: 'continue'
  })
  await reached.promise
  held.device.delivery!.id = randomBytes(16).toString('hex')
  await env.store.write(held.device)
  reply.open()
  await job
  assert.equal(bench.state.deliveryChoice?.issue, 'storage')
  assert.ok(isDeepStrictEqual(await env.disk(), held.device))
  assert.equal(env.ag.calls.ack + env.ag.calls.cancel + env.ag.calls.refresh, 0)
})

for (const decision of ['discard', 'continue', 'later'] as const) {
  test('review joins expiry, manual logout and quit during ' + decision, async t => {
    const { env, held } = await cutBeforeSeal(t, true, 'prepare')
    const bench = await env.start()
    const { ag, folder, store } = env
    const { connection, onUsage } = bench.harness(folder, () => {})
    const stop = t.mock.method(connection, 'stop')
    const drop = t.mock.method(store, 'dropClientState')
    const { ticket } = bench.state.deliveryChoice!
    const reached = gate(),
      release = gate()
    const acks = ag.calls.ack
    if (decision !== 'later')
      ag.plan[decision === 'discard' ? 'cancel' : 'ack'] = [{ after: reached.open, answer: release.promise }]
    const choice = bench.action({ type: 'deliveryChoice', ticket, decision })
    if (decision === 'later') await choice
    else await reached.promise
    await assert.rejects(bench.chooseRenewal(ticket, 'continue'), rejects('busy'))
    if (decision === 'continue') onUsage(1, 401)
    const manual = bench.action({ type: 'logout' })
    onUsage(1, 401)
    const duplicate = bench.action({ type: 'logout' })
    const quit = bench.close()
    release.open()
    await Promise.all([choice, manual, duplicate, quit])
    assert.equal(stop.mock.callCount(), 1)
    assert.equal(drop.mock.callCount(), 1)
    assert.equal(ag.calls.cancel, 1)
    assert.equal(ag.calls.ack, acks + Number(decision === 'continue'))
    assert.equal(held.receipt.phase, 'cancelled')
    assert.deepEqual(ag.revoked, [held.prior])
    const saved = await env.disk()
    assert.ok(!saved.delivery && !saved.session && !saved.retiring?.length && !saved.superseded)
    assert.equal(saved.installationId, held.device.installationId)
    const before = ag.paths.length
    const cold = await env.start()
    await cold.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
    assert.ok(!cold.state.deliveryChoice && !cold.state.account)
    assert.equal(ag.paths.length, before)
  })
}

for (const fail of [false, true]) {
  test('review logout and expiry join the renewal switch, failed write = ' + fail, async t => {
    const { env, held } = await cutBeforeSeal(t, true, 'ack')
    const bench = await env.start()
    const { ag, fault, folder } = env
    const { connection, onUsage } = bench.harness(folder, () => {})
    const stop = t.mock.method(connection, 'stop')
    const entered = gate(),
      finish = gate()
    fault.write = async d => {
      if (active(d) !== held.receipt.grant) return
      entered.open()
      await finish.promise
      if (fail) throw Error('disk')
    }
    const ticket = bench.state.deliveryChoice!.ticket
    const continuing = bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
    await entered.promise
    const logout = bench.action({ type: 'logout' })
    onUsage(1, 401)
    const quit = bench.close()
    assert.equal(active(await env.disk()), held.prior)
    finish.open()
    await Promise.all([continuing, logout, quit])
    assert.equal(stop.mock.callCount(), 1)
    assert.equal(ag.calls.cancel, Number(fail))
    assert.deepEqual(ag.revoked, fail ? [held.prior] : [held.receipt.grant, held.prior])
    const d = await env.disk()
    assert.ok(!d.session && !d.delivery && !d.superseded && !d.retiring?.length)
    assert.equal(env.liveKeys(), 0)
  })
}

for (const intent of ['quit', 'logout', 'cancelDelivery', 'cancelLogin'] as const) {
  test('review login switch during quit with intent ' + intent, async t => {
    const fresh = intent === 'cancelLogin'
    const env = fresh ? await setup(t) : (await cutBeforeSeal(t, false, 'ack')).env
    const bench = fresh ? env.bench : await env.start()
    const { ag, fault } = env
    const entered = gate(),
      finish = gate()
    fault.write = async d => {
      if (!d.session) return
      entered.open()
      await finish.promise
    }
    const ticket = bench.state.deliveryChoice?.ticket
    const continuing = ticket
      ? bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
      : bench.action({ type: 'login' })
    await entered.promise
    const grant = [...ag.receipts.values()][0].grant
    if (intent === 'logout') await bench.action({ type: 'logout' })
    if (intent === 'cancelLogin') await bench.action({ type: 'cancelLogin' })
    if (intent === 'cancelDelivery') await bench.action({ type: 'cancelDelivery', ticket: ticket! })
    const quit = bench.close()
    finish.open()
    await Promise.all([continuing, quit])
    const d = await env.disk()
    assert.ok(!d.delivery && !d.retiring?.length)
    assert.equal(ag.calls.cancel + ag.calls.refresh, 0)
    assert.deepEqual(ag.revoked, intent === 'quit' ? [] : [grant])
    assert.equal(active(d), intent === 'quit' ? grant : undefined)
    const cold = await env.start()
    assert.equal(!!cold.state.account, intent === 'quit')
  })
}

for (const stage of ['status', 'ack'] as const) {
  test('review clean quit during Continue at ' + stage, async t => {
    const { env, held } = await cutBeforeSeal(t, true, 'prepare')
    const bench = await env.start()
    const { ag, disk } = env
    const reached = gate(),
      release = gate()
    ag.plan[stage] = [{ after: reached.open, answer: release.promise }]
    const ticket = bench.state.deliveryChoice!.ticket
    const continuing = bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
    await reached.promise
    const quit = bench.close()
    release.open()
    await Promise.all([continuing, quit])
    // A click alone has no authority until the live status matches the reviewed approval.
    assert.equal((await disk()).delivery?.restart, stage === 'ack' ? 'once' : 'review')
    const before = ag.calls.ack
    const cold = await env.start()
    assert.equal(!!cold.state.deliveryChoice, stage === 'status')
    assert.equal(active(await disk()), stage === 'ack' ? held.receipt.grant : held.prior)
    assert.equal(ag.calls.ack, before + Number(stage === 'ack'))
    assert.equal(ag.calls.cancel + ag.calls.refresh, 0)
  })
}

test('review rejects a stale renewal claim and cannot seal a changed slot after late ACK', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'ack')
  const bench = await env.start()
  const { ag, disk } = env
  const stale = bench.product().renewalChoice!.ticket
  await bench.chooseRenewal(stale, 'later')
  const before = ag.paths.length
  for (const decision of ['later', 'continue', 'discard'] as const)
    await assert.rejects(bench.chooseRenewal(stale, decision), rejects('busy'))
  assert.equal(ag.paths.length, before)
  const reached = gate(),
    release = gate()
  ag.plan.ack = [{ after: reached.open, answer: release.promise }]
  const ticket = bench.product().renewalChoice!.ticket
  const continuing = bench.chooseRenewal(ticket, 'continue')
  await reached.promise
  const changed = structuredClone(held.device)
  changed.delivery!.id = randomBytes(16).toString('hex')
  await env.store.write(changed)
  const bytes = await env.bytes()
  release.open()
  await continuing
  assert.equal(bench.product().renewalChoice?.issue, 'storage')
  await assert.rejects(bench.chooseRenewal(ticket, 'discard'), rejects('busy'))
  await bench.close()
  assert.ok((await env.bytes()).equals(bytes))
  assert.equal(active(await disk()), held.prior)
  assert.equal(ag.calls.cancel + ag.calls.refresh + ag.revoked.length, 0)
})

test('review failed renewal write and offline cancellation use one sign-out budget', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'prepare')
  const bench = await env.start()
  const { ag, fault, disk } = env
  const entered = gate(),
    finish = gate()
  fault.write = async d => {
    if (active(d) !== held.receipt.grant) return
    entered.open()
    await finish.promise
    throw Error('disk')
  }
  ag.plan.cancel = ['lose', 'lose']
  const ticket = bench.state.deliveryChoice!.ticket
  const continuing = bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
  await entered.promise
  const logout = bench.action({ type: 'logout' })
  const quit = bench.close()
  finish.open()
  await Promise.all([continuing, logout, quit])
  assert.equal(ag.calls.cancel, shortTiming.attempts)
  assert.deepEqual(ag.revoked, [held.prior])
  const d = await disk()
  assert.ok(!d.session && d.delivery?.stage === 'cancelling' && !d.delivery.restart)
  assert.equal(d.delivery.id, held.receipt.id)
  const before = ag.paths.length
  await env.start()
  assert.deepEqual(ag.paths.slice(before), ['/api/v1/desktop/delivery/v1/cancel'])
  assert.equal(env.liveKeys(), 0)
})

test('Quit bounds an unanswered Stop and restart cancels the durable exact receipt', async t => {
  const request = 400
  const env = await setup(t, { ...shortTiming, request, attempts: 3 })
  const { ag, bench, disk } = env
  // Stop after prepare has reached AG; neither prepare nor cancel can reply.
  const prepared = gate(),
    prepareReply = gate(),
    cancelling = gate(),
    cancelHold = gate()
  ag.plan.prepare = [{ after: prepared.open, answer: prepareReply.promise }]
  ag.plan.cancel = [{ hold: cancelHold.promise }]
  const login = bench.action({ type: 'login' })
  try {
    await prepared.promise
    const original = (await disk()).delivery!
    ag.arrive.cancel = body => {
      cancelling.open()
      return body.delivery_id === original.id && body.delivery_secret === original.secret
        ? undefined
        : 'wrong proof'
    }
    await bench.action({ type: 'cancelLogin' })
    const start = performance.now()
    await bench.close()
    const elapsed = performance.now() - start
    assert.ok(elapsed <= request + 150, `Quit took ${elapsed} ms for a ${request} ms request budget`)
    const marker = (await disk()).delivery!
    assert.equal(ag.calls.cancel, 1)
    await cancelling.promise
    await login
    assert.equal(marker.stage, 'cancelling')
    assert.equal(marker.id, original.id)
    assert.equal(marker.secret, original.secret)
    assert.equal(ag.receipts.get(original.id)?.phase, 'pending')
    const before = ag.paths.length
    await env.start()
    assert.deepEqual(ag.paths.slice(before), ['/api/v1/desktop/delivery/v1/cancel'])
    assert.equal(ag.receipts.get(original.id)?.phase, 'cancelled')
    assert.ok(!(await disk()).delivery)
    assert.equal(ag.calls.ack, 0)
  } finally {
    prepareReply.open()
    cancelHold.open()
  }
})

test('review registers Discard before publishing a working choice to a closing shell', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'prepare')
  const bench = await env.start()
  const { ag, disk, fault } = env
  let quit: Promise<void> | undefined
  fault.notify = () => {
    if (bench.state.deliveryChoice?.working) quit ??= bench.close()
  }
  await bench.chooseRenewal(bench.product().renewalChoice!.ticket, 'discard')
  assert.ok(quit)
  await quit
  assert.equal(ag.calls.cancel, 1)
  assert.equal(held.receipt.phase, 'cancelled')
  const d = await disk()
  assert.ok(!d.delivery && active(d) === held.prior)
})

function holdInspection(t: TestContext, store: LocalStore) {
  const release = gate()
  const restore = store.restore.bind(store)
  let read = false
  t.mock.method(store, 'restore', async () => {
    const snapshot = await restore('inspect')
    read = true
    await release.promise
    return snapshot
  })
  t.after(release.open)
  return { wait: () => until(() => read), release: release.open }
}

for (const renewal of [false, true]) {
  const mode = renewal ? 'renewal' : 'login'
  for (const decision of ['continue', 'check'] as const) {
    for (const stop of [false, true]) {
      test(mode + ' quit during ' + decision + ' inspection, explicit stop = ' + stop, async t => {
        const { env, held } = await cutBeforeSeal(t, renewal, 'ack')
        if (decision === 'check') env.ag.plan.status = ['lose']
        const bench = await env.start()
        const { ticket } = bench.state.deliveryChoice!
        const inspection = holdInspection(t, env.store)
        const before = { ...env.ag.calls }
        const work = bench.action({ type: 'deliveryChoice', ticket, decision })
        await inspection.wait()
        assert.ok(bench.state.deliveryChoice?.working)
        await bench.action({ type: 'cancelDelivery', ticket: 'stale' })
        if (stop) {
          if (renewal) bench.cancelRenewal()
          else await bench.action({ type: 'cancelDelivery', ticket })
          await bench.action({ type: 'cancelDelivery', ticket })
        }
        const quit = bench.close()
        inspection.release()
        await Promise.all([work, quit])
        const saved = await env.disk()
        assert.equal(active(saved), held.prior)
        assert.equal(env.ag.calls.cancel - before.cancel, Number(stop))
        assert.equal(env.ag.calls.status, before.status)
        assert.equal(held.receipt.phase, stop ? 'cancelled' : 'active')
        assert.equal(saved.delivery?.restart, stop ? undefined : 'review')
        const cold = await env.start()
        assert.equal(!!cold.state.deliveryChoice?.ready, !stop)
        assert.equal(env.ag.calls.ack, before.ack)
        assert.equal(env.ag.calls.cancel - before.cancel, Number(stop))
        assert.deepEqual(env.ag.revoked, [])
        if (renewal) assert.equal(await cold.unsent(env.folder, 'session-1'), 'preserved')
      })
    }
  }

  test(mode + ' stop cannot follow an inspection snapshot to a different proof', async t => {
    const { env, held } = await cutBeforeSeal(t, renewal, 'prepare')
    const bench = await env.start()
    const { ticket } = bench.state.deliveryChoice!
    const inspection = holdInspection(t, env.store)
    const work = bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
    await inspection.wait()
    const changed = structuredClone(held.device)
    changed.delivery!.secret = nonce()
    await env.store.write(changed)
    const original = await env.bytes()
    await bench.action({ type: 'cancelDelivery', ticket })
    const quit = bench.close()
    inspection.release()
    await Promise.all([work, quit])
    assert.ok((await env.bytes()).equals(original))
    assert.equal(env.ag.calls.cancel + env.ag.revoked.length, 0)
    assert.equal(held.receipt.phase, 'pending')
  })

  for (const failure of ['peer', 'device', 'clear', 'both']) {
    test(mode + ' cancellation reports the verified outcome, failure = ' + failure, async t => {
      const { env, held } = await cutBeforeSeal(t, renewal, 'ack')
      const bench = await env.start()
      const { ticket } = bench.state.deliveryChoice!
      const confirmed = failure === 'device' || failure === 'clear'
      const marked = failure === 'peer' || failure === 'clear'
      if (!confirmed) env.ag.plan.cancel = ['lose', 'lose']
      env.fault.write = d => {
        if (!marked || (failure === 'clear' && !d.delivery)) throw Error('storage')
      }
      await bench.action({ type: 'deliveryChoice', ticket, decision: 'discard' })
      const warning = confirmed ? 'cancelCleanup' : marked ? 'cancelPending' : 'cancelUnconfirmed'
      assert.equal(bench.state.issue, warning)
      if (renewal) assert.equal(bench.product().renewalCancellation, warning)
      assert.equal(held.receipt.phase, confirmed ? 'cancelled' : 'active')
      assert.equal((await env.disk()).delivery?.stage, marked ? 'cancelling' : 'prepared')
      const before = { ...env.ag.calls }
      await bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
      assert.ok(!bench.state.deliveryChoice)
      assert.equal(env.ag.calls.ack, before.ack)
      env.fault.write = undefined
      await bench.action({ type: 'retryRevoke' })
      assert.equal(env.ag.calls.cancel - before.cancel, Number(!confirmed))
      assert.equal(bench.state.issue, undefined)
      if (renewal) assert.equal(bench.product().renewalCancellation, undefined)
      assert.equal(held.receipt.phase, 'cancelled')
      assert.equal(active(await env.disk()), held.prior)
      assert.ok(!(await env.disk()).delivery)
      assert.deepEqual(env.ag.revoked, [])
    })
  }
}

test('stopping during the final renewal check before quit leaves only cancellation', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'ack')
  const bench = await env.start()
  const quiet = bench.activity(() => 'picture')
  const job = bench.chooseRenewal(bench.product().renewalChoice!.ticket, 'continue')
  await until(() => !!bench.product().renewal?.waiting)
  const inspection = holdInspection(t, env.store)
  quiet()
  await inspection.wait()
  bench.cancelRenewal()
  const quit = bench.close()
  inspection.release()
  await Promise.all([job, quit])
  const before = env.ag.calls.status
  const cold = await env.start()
  assert.ok(!cold.state.deliveryChoice && !(await env.disk()).delivery)
  assert.equal(env.ag.calls.status, before)
  assert.equal(env.ag.calls.cancel, 1)
  assert.equal(held.receipt.phase, 'cancelled')
  assert.equal(active(await env.disk()), held.prior)
  assert.deepEqual(env.ag.revoked, [])
})

test('remote confirmation after a total outage leaves only exact local cleanup', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'prepare')
  const bench = await env.start()
  env.ag.plan.cancel = ['lose', 'lose']
  env.fault.write = () => {
    throw Error('storage')
  }
  const ticket = bench.product().renewalChoice!.ticket
  await assert.rejects(bench.chooseRenewal(ticket, 'discard'), rejects('cancelUnconfirmed'))
  await bench.action({ type: 'retryRevoke' })
  assert.equal(held.receipt.phase, 'cancelled')
  assert.equal(bench.product().renewalCancellation, 'cancelCleanup')
  env.fault.write = undefined
  const calls = env.ag.calls.cancel
  const changed = structuredClone(held.device)
  changed.delivery!.secret = nonce()
  await env.store.write(changed)
  const bytes = await env.bytes()
  await bench.action({ type: 'retryRevoke' })
  assert.ok((await env.bytes()).equals(bytes))
  await env.restoreCut(held.bytes)
  await bench.action({ type: 'retryRevoke' })
  assert.equal(bench.product().renewalCancellation, undefined)
  assert.equal(env.ag.calls.cancel, calls)
  assert.ok(!(await env.disk()).delivery)
  assert.equal(active(await env.disk()), held.prior)
})

test('confirmed cancellation describes local cleanup in both languages', t => {
  const previous = language()
  t.after(() => changeLanguage(previous))
  changeLanguage('zh')
  assert.match(messages.cancelCleanup, /AG 已确认取消.*本机未能清除/)
  changeLanguage('en')
  assert.match(messages.cancelCleanup, /AG confirmed the cancellation.*device couldn’t clear/)
})

for (const reviewed of [false, true]) {
  const path = reviewed ? 'review' : 'fresh'
  test(path + ' login withdraws Cancel before the first profile read', async t => {
    const env = reviewed ? (await cutBeforeSeal(t, false, 'prepare')).env : await setup(t)
    const bench = reviewed ? await env.start() : env.bench
    const ticket = bench.state.deliveryChoice?.ticket
    const read = gate(),
      release = gate()
    const profile = env.store.profile.bind(env.store)
    t.mock.method(env.store, 'profile', async (owner: string) => {
      read.open()
      await release.promise
      return profile(owner)
    })
    const job = bench.action(
      ticket ? { type: 'deliveryChoice', ticket, decision: 'continue' } : { type: 'login' }
    )
    await read.promise
    try {
      const last = JSON.parse(env.ui.filter(row => row.startsWith('{')).at(-1)!)
      assert.ok(last.account && !last.pairing && !last.deliveryChoice)
      assert.ok((await env.disk()).session)
      assert.equal(env.ag.calls.model, 0)
      await bench.action(ticket ? { type: 'cancelDelivery', ticket } : { type: 'cancelLogin' })
    } finally {
      release.open()
    }
    assert.ok((await job).account)
    assert.equal(env.ag.revoked.length + env.ag.calls.cancel, 0)
  })

  for (const change of ['installation', 'proof', 'owner']) {
    test(path + ' renewal rechecks ' + change + ' after the image wait', async t => {
      const env = reviewed ? (await cutBeforeSeal(t, true, 'prepare')).env : await setup(t)
      if (!reviewed) await env.login()
      const bench = reviewed ? await env.start() : env.bench
      const release = bench.activity(() => 'picture')
      const ticket = bench.state.deliveryChoice?.ticket
      const job = ticket ? bench.chooseRenewal(ticket, 'continue') : bench.renewImages()
      await until(() => !!bench.product().renewal?.waiting)
      const key = join(env.folder, 'local', checksum(env.ag.origin), 'installation')
      const d = await env.disk()
      const prior = active(d)
      if (change === 'installation') await rename(key, key + '.held')
      else {
        if (change === 'proof') d.delivery!.secret = nonce()
        else d.session!.owner = '99'
        await env.store.write(d)
      }
      const bytes = await env.bytes()
      release()
      await assert.rejects(job, rejects('storage'))
      if (!reviewed && change !== 'installation')
        await assert.rejects(bench.renewImages(), rejects('storage'))
      assert.equal(active(await env.disk()), prior)
      assert.equal(env.ag.calls.cancel + env.ag.revoked.length, 0)
      await bench.close()
      assert.ok((await env.bytes()).equals(bytes))
      if (change === 'installation') await rename(key + '.held', key)
    })
  }

  test(path + ' renewal publishes a saving phase before the winning write', async t => {
    const env = reviewed ? (await cutBeforeSeal(t, true, 'prepare')).env : await setup(t)
    if (!reviewed) await env.login()
    const bench = reviewed ? await env.start() : env.bench
    const prior = active(await env.disk())!
    const write = gate(),
      release = gate()
    let saving = false
    env.fault.notify = () => {
      saving = !!bench.product().renewal?.saving
    }
    env.fault.write = async d => {
      if (!d.session || active(d) === prior) return
      write.open()
      await release.promise
    }
    const ticket = bench.state.deliveryChoice?.ticket
    const job = ticket ? bench.chooseRenewal(ticket, 'continue') : bench.renewImages()
    await write.promise
    try {
      assert.ok(saving)
      if (reviewed) assert.ok(bench.state.deliveryChoice?.saving)
      assert.equal(active(await env.disk()), prior)
      bench.cancelRenewal()
    } finally {
      release.open()
    }
    assert.ok((await job)?.groups)
    await until(() => env.ag.revoked.length === 1)
    assert.deepEqual(env.ag.revoked, [prior])
    assert.equal(env.ag.calls.cancel, 0)
    assert.ok(!bench.product().renewal && !bench.state.deliveryChoice)
  })
}

test('review cancellation rule also stops a legacy login winner once across quit', async t => {
  const { ag, bench, disk, fault } = await setup(t)
  ag.caps.delivery_receipts_v1 = false
  const reply = fetch
  const issued = grant(45)
  const revoked: boolean[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url === ag.origin + '/api/v1/desktop/token') return Response.json(issued)
    if (url === ag.origin + '/api/v1/desktop/revoke') {
      revoked.push(JSON.parse(String(options.body)).refresh_token === issued.refresh_token)
      return new Response(null, { status: 204 })
    }
    return reply(url, options)
  })
  const stop = t.mock.method(Connection.prototype, 'stop')
  const entered = gate(),
    finish = gate()
  fault.write = async d => {
    if (!d.session) return
    entered.open()
    await finish.promise
  }
  const login = bench.action({ type: 'login' })
  await entered.promise
  await bench.action({ type: 'cancelLogin' })
  const quit = bench.close()
  await sleep(0)
  finish.open()
  await Promise.all([login, quit])
  assert.deepEqual(revoked, [true])
  assert.equal(stop.mock.callCount(), 1)
  assert.ok(!(await disk()).session)
})

function draftProduct(t: TestContext, { bench, folder }: Environment) {
  const product = new Product(
    bench.harness(folder, () => {}),
    folder,
    bench,
    { attachChannel: () => () => {} } as unknown as NativeWindow,
    () => {},
    () => {},
    async () => false,
    {
      images: { approve: async () => false, normalize: bytes => bytes },
      choose: async () => undefined,
      approve: async () => false,
      environment: { activated: () => false, confirm: async () => false }
    }
  )
  t.after(() => product.dispose())
  return product
}

for (const edit of ['theme', 'debounce', 'close', 'other draft', 'missing key', 'unchanged']) {
  test('device revision during image wait: ' + edit, async t => {
    const env = await setup(t)
    const { bench, ag, disk, folder } = env
    const connection = await env.login()
    const product = draftProduct(t, env)
    const prior = grantOf(connection.session.refresh)
    const earlier = await env.bytes()
    assert.ok(!(await disk()).delivery)
    const release = bench.activity(() => 'picture')
    const job = bench.renewImages()
    const save = () => product.request('unsent', { id: 'session-2', text: 'new edit' })
    let expected: Buffer
    try {
      await until(() => !!bench.product().renewal?.waiting)
      const pending = await disk()
      assert.ok(pending.delivery && active(pending) === prior)
      if (edit === 'debounce' || edit === 'unchanged') assert.ok('result' in (await save()))
      if (edit === 'other draft') {
        // Even a matching session and receipt don't authorize erasing a newer draft.
        await env.fresh().write({ ...pending, unsent: { other: 'saved elsewhere' } })
      } else if (edit === 'missing key') {
        const key = join(folder, 'local', checksum(ag.origin), 'installation')
        await rename(key, key + '.held')
      } else if (edit !== 'unchanged') await env.restoreCut(earlier)
      expected = await env.bytes()
      if (edit === 'debounce') {
        await until(() => bench.state.issue === 'storage')
        assert.equal(await bench.unsent(folder, 'session-2'), 'new edit')
      } else if (edit === 'unchanged') {
        await until(async () => Object.values((await disk()).unsent ?? {}).includes('new edit'))
      } else if (edit !== 'close') {
        const reply = await product.request('theme', { theme: 'dark' })
        assert.deepEqual(reply, { error: messages.storage })
        assert.equal(bench.state.issue, 'storage')
      }
      assert.ok(bench.product().renewal?.waiting)
      if (edit !== 'unchanged') assert.ok(expected.equals(await env.bytes()))
    } finally {
      release()
    }
    if (edit === 'unchanged') {
      await job
      await until(() => ag.revoked.length === 1)
      assert.deepEqual(ag.revoked, [prior])
      assert.notEqual(active(await disk()), prior)
      assert.ok(!(await disk()).delivery)
      assert.equal(await bench.unsent(folder, 'session-2'), 'new edit')
      return
    }
    await assert.rejects(job, rejects('storage'))
    assert.equal(grantOf(connection.session.refresh), prior)
    if (edit === 'close') {
      assert.ok('result' in (await save()))
      await assert.rejects(bench.close(), rejects('storage'))
    } else await bench.close()
    assert.ok(expected.equals(await env.bytes()))
    assert.equal(ag.calls.cancel + ag.revoked.length, 0)
  })
}

for (const point of ['status', 'ack'] as const) {
  for (const renewal of [false, true]) {
    test('device revision on stopped ' + point + ', renewal = ' + renewal, async t => {
      const { env, held } = await cutBeforeSeal(t, renewal, 'prepare')
      const bench = await env.start()
      const { ag } = env
      const reached = gate(),
        reply = gate()
      ag.plan[point] = [{ after: reached.open, answer: reply.promise }]
      const cancelling = gate(),
        cancelReply = gate()
      ag.plan.cancel = [{ after: cancelling.open, answer: cancelReply.promise }]
      const original = held.device.delivery!
      ag.arrive.cancel = body =>
        body.delivery_id === original.id && body.delivery_secret === original.secret
          ? undefined
          : 'wrong proof'
      const ticket = bench.state.deliveryChoice!.ticket
      const job = bench.action({ type: 'deliveryChoice', ticket, decision: 'continue' })
      await reached.promise
      const changed = await env.disk()
      changed.delivery!.secret = nonce()
      await env.store.write(changed)
      const saved = await env.bytes()
      await bench.action({ type: 'cancelDelivery', ticket })
      const closing = bench.close()
      reply.open()
      try {
        assert.equal(
          await Promise.race([cancelling.promise.then(() => 'cancel'), closing.then(() => 'quit')]),
          'cancel'
        )
      } finally {
        cancelReply.open()
        await Promise.all([job, closing])
      }
      assert.ok(saved.equals(await env.bytes()))
      assert.equal(active(await env.disk()), held.prior)
      assert.equal(ag.calls.cancel, 1)
      assert.equal(held.receipt.phase, 'cancelled')
      assert.deepEqual(ag.revoked, [])
    })
  }
}

test('device revision changes between a saved marker and exact cancellation confirmation', async t => {
  const { env, held } = await cutBeforeSeal(t, true, 'ack')
  const bench = await env.start()
  const reply = gate()
  env.ag.plan.cancel = [{ answer: reply.promise }]
  const discard = bench.action({
    type: 'deliveryChoice',
    ticket: bench.state.deliveryChoice!.ticket,
    decision: 'discard'
  })
  await until(async () => (await env.disk()).delivery?.stage === 'cancelling')
  const changed = await env.disk()
  changed.delivery!.secret = nonce()
  await env.fresh().write(changed)
  const saved = await env.bytes()
  reply.open()
  assert.equal((await discard).issue, 'cancelCleanup')
  await bench.action({ type: 'retryRevoke' })
  await bench.close()
  assert.ok(saved.equals(await env.bytes()))
  assert.equal(held.receipt.phase, 'cancelled')
  assert.equal(env.ag.calls.cancel, 1)
  assert.deepEqual(env.ag.revoked, [])
})

for (const changed of [false, true]) {
  test('device revision on unsaved marker retry, changed = ' + changed, async t => {
    const { env, held } = await cutBeforeSeal(t, true, 'prepare')
    const bench = await env.start()
    const { ag, fault } = env
    ag.plan.cancel = ['lose', 'lose']
    fault.write = () => {
      throw Error('disk')
    }
    await assert.rejects(
      bench.chooseRenewal(bench.product().renewalChoice!.ticket, 'discard'),
      rejects('cancelUnconfirmed')
    )
    fault.write = undefined
    if (changed) {
      const d = await env.disk()
      d.delivery!.secret = nonce()
      await env.fresh().write(d)
    }
    const saved = await env.bytes()
    const result = await bench.action({ type: 'theme', theme: 'dark' })
    assert.equal(result.issue, changed ? 'storage' : undefined)
    await bench.close()
    assert.equal(ag.calls.cancel, shortTiming.attempts)
    assert.equal(active(await env.disk()), held.prior)
    if (changed) return assert.ok(saved.equals(await env.bytes()))
    assert.equal((await env.disk()).delivery?.stage, 'cancelling')
    const { status, ack } = ag.calls
    await env.start()
    assert.equal(ag.calls.status + ag.calls.ack, status + ack)
    assert.equal(ag.calls.cancel, shortTiming.attempts + 1)
    assert.ok(!(await env.disk()).delivery)
    assert.deepEqual(ag.revoked, [])
  })
}

for (const warning of ['cancelCleanup', 'cancelPending', 'cancelUnconfirmed'] as const) {
  test('device revision and cancellation feedback through both retries: ' + warning, async t => {
    const { env } = await cutBeforeSeal(t, false, 'ack')
    const bench = await env.start()
    const { ag, fault, browser } = env
    const { opens } = browser
    const { ack } = ag.calls
    const previous = language()
    t.after(() => changeLanguage(previous))
    if (warning !== 'cancelPending')
      fault.write = () => {
        throw Error('disk')
      }
    if (warning !== 'cancelCleanup') ag.plan.cancel = Array(3 * shortTiming.attempts).fill('lose')
    await bench.action({
      type: 'deliveryChoice',
      ticket: bench.state.deliveryChoice!.ticket,
      decision: 'discard'
    })
    const saved = await env.bytes()
    assert.equal(bench.state.issue, warning)
    const copy = {
      cancelCleanup: [/已确认取消/, /confirmed the cancellation/],
      cancelPending: [/已保存在本机/, /Cancellation saved/],
      cancelUnconfirmed: [/重开应用后如再次询问，请选择取消/, /restart, choose Discard/]
    }[warning]
    for (const type of ['login', 'retryRevoke'] as const) {
      const state = await bench.action({ type })
      assert.equal(state.issue, warning)
      assert.ok(!state.account && state.offlineRevoke && saved.equals(await env.bytes()))
      changeLanguage('zh')
      assert.match(messages[warning], copy[0])
      changeLanguage('en')
      assert.match(messages[warning], copy[1])
    }
    assert.equal(browser.opens, opens)
    assert.equal(ag.calls.ack, ack)
    assert.equal(ag.calls.cancel, warning === 'cancelCleanup' ? 1 : 3 * shortTiming.attempts)
    fault.write = undefined
    await bench.action({ type: 'retryRevoke' })
    assert.ok(!bench.state.issue && !(await env.disk()).delivery)
    assert.equal(ag.calls.cancel, warning === 'cancelCleanup' ? 1 : 3 * shortTiming.attempts + 1)
  })
}

for (const outcome of ['saved', 'failed', 'replaced']) {
  test('device revision advances in queue order after a staged write: ' + outcome, async t => {
    const { store, fresh, disk, fault, bytes, restoreCut } = await setup(t)
    await store.write({ theme: 'system' })
    const earlier = await bytes()
    const { device } = await store.restore()
    device.theme = 'light'
    await store.write(device)
    const entered = gate(),
      release = gate()
    fault.write = async () => {
      fault.write = undefined
      entered.open()
      await release.promise
      if (outcome === 'failed') throw Error('disk')
    }
    const first = store.writeDelivery(device, next => {
      next.theme = 'dark'
    })
    await entered.promise
    assert.equal(device.theme, 'light')
    device.unsent = { first: 'during encryption' }
    const second = store.write(device)
    if (outcome === 'replaced') await restoreCut(earlier)
    release.open()
    await Promise.all([
      outcome === 'saved' ? first : assert.rejects(first, rejects('storage')),
      outcome === 'replaced' ? assert.rejects(second, rejects('storage')) : second
    ])
    if (outcome === 'replaced') {
      // Neither an incidental read nor an inspection adopts those bytes.
      assert.equal((await store.read()).theme, 'system')
      await store.restore('inspect')
      await assert.rejects(store.write(device), rejects('storage'))
      await assert.rejects(store.forget(device), rejects('storage'))
      assert.ok(earlier.equals(await bytes()))
      const reopened = fresh()
      const current = (await reopened.restore()).device
      current.theme = 'dark'
      await reopened.write(current)
      assert.deepEqual(await disk(), { theme: 'dark' })
    } else {
      assert.equal(device.theme, outcome === 'saved' ? 'dark' : 'light')
      assert.deepEqual(await disk(), device)
    }
  })
}

test('a client-only revision veto warns after retirement and still gates receipt login by owner', async t => {
  const { bench, store, fresh, disk, login, ag, liveKeys } = await setup(t)
  const connection = await login()
  const owner = connection.session.owner
  const link = await bench.clientState(connection)
  assert.deepEqual(link.seed(), {})
  // Only the client record changes. Both guarded device writes can succeed.
  const record = {
    seq: 1,
    entries: { 'dsh.conversation.first': { v: '{"draft":"newer edit"}', at: 1 } }
  }
  await fresh().saveClientState(owner, record)
  const drop = t.mock.method(store, 'dropClientState')
  const out = await bench.action({ type: 'logout' })
  assert.equal(out.draftCleanupUnconfirmed, true)
  assert.equal(out.issue, undefined)
  assert.ok(!out.account && !out.revoking && !out.offlineRevoke)
  assert.equal(link.seed(), null)
  assert.equal(liveKeys(), 0)
  const saved = await disk()
  assert.ok(!saved.session && !saved.retiring && !saved.delivery)
  assert.deepEqual(await fresh().clientState(owner), record)

  const refused = await bench.action({ type: 'login' })
  assert.equal(refused.issue, 'storage')
  assert.equal(refused.draftCleanupUnconfirmed, true)
  assert.ok(!refused.account && !(await disk()).session)
  assert.equal(ag.calls.cancel, 1)
  assert.equal(liveKeys(), 0)

  ag.profile.user_id = 92
  ag.profile.label = 'Other account'
  const other = await bench.action({ type: 'login' })
  assert.equal(other.account?.name, 'Other account')
  assert.equal(other.draftCleanupUnconfirmed, undefined)
  assert.deepEqual(
    drop.mock.calls.map(c => c.arguments[0]),
    [owner, owner, '92']
  )
  assert.deepEqual(await fresh().clientState(owner), record)
})

test('device revision protects a later sign-in and its drafts during old sign-out', async t => {
  const env = await setup(t)
  const { bench, ag, disk, folder } = env
  const prior = grantOf((await env.login()).session.refresh)
  await bench.unsent(folder, 'session-2', 'old edit')
  const { installationId } = await disk()
  await env.fresh().write({ installationId })
  const other = await env.start()
  const next = await env.login()
  const winner = grantOf(next.session.refresh)
  assert.notEqual(winner, prior)
  await other.unsent(folder, 'session-2', 'new edit')
  await other.action({ type: 'theme', theme: 'dark' })
  const saved = await env.bytes()
  const state = await bench.action({ type: 'logout' })
  assert.ok(!state.account && state.issue === 'storage')
  assert.equal(state.draftCleanupUnconfirmed, true)
  await bench.close()
  assert.ok(saved.equals(await env.bytes()))
  assert.deepEqual(ag.revoked, [prior])
  const d = await disk()
  assert.equal(active(d), winner)
  assert.deepEqual(Object.values(d.unsent!), ['new edit'])
  assert.equal(env.liveKeys(), 1)
})

test('device revision after failed sign-out encryption still permits our own guarded deletion', async t => {
  const { login, bench, ag, disk, fault } = await setup(t)
  const prior = grantOf((await login()).session.refresh)
  fault.write = () => {
    throw Error('disk')
  }
  const state = await bench.action({ type: 'logout' })
  fault.write = undefined
  assert.ok(!state.account && state.issue === 'storage')
  assert.equal(state.draftCleanupUnconfirmed, undefined)
  assert.deepEqual(ag.revoked, [prior])
  assert.deepEqual(await disk(), {})
})

test('device revision protects a newer file during re-encryption and supports normal key rotation', async t => {
  const { login, bench, bytes, disk, fault, fresh, restoreCut } = await setup(t)
  await login()
  const first = await bytes()
  await bench.action({ type: 'theme', theme: 'light' })
  const newer = await bytes()
  await restoreCut(first)
  fault.rotate = 'installation'
  const rotated = fresh()
  const { device } = await rotated.restore()
  device.theme = 'dark'
  await rotated.write(device)
  assert.equal((await disk()).theme, 'dark')
  fault.write = async () => {
    fault.write = undefined
    await restoreCut(newer)
  }
  // Force just the device provider to request re-encryption on this open.
  fault.rotate = 'device'
  await assert.rejects(fresh().restore(), rejects('storage'))
  fault.rotate = undefined
  assert.ok(newer.equals(await bytes()))
})

test('device revision stays bound after a failed read and a later successful inspection', async t => {
  const { login, bench, store, fresh, disk, bytes, restoreCut } = await setup(t)
  await login()
  const d = await disk()
  const torn = Buffer.from('not an encrypted record')
  await restoreCut(torn)
  await assert.rejects(store.restore('inspect'), rejects('storage'))
  assert.equal((await bench.action({ type: 'theme', theme: 'dark' })).issue, 'storage')
  assert.ok(torn.equals(await bytes()))
  await fresh().write({ ...d, theme: 'light' })
  const saved = await bytes()
  assert.equal((await store.restore('inspect')).device.theme, 'light')
  assert.equal((await bench.action({ type: 'theme', theme: 'system' })).issue, 'storage')
  await assert.rejects(bench.renewImages(), rejects('storage'))
  await bench.close()
  assert.ok(saved.equals(await bytes()))
})

for (const fail of [false, true]) {
  test('device revision keeps late drafts behind a legacy renewal, write fails = ' + fail, async t => {
    const { bench, ag, login, folder, disk, fault } = await setup(t)
    const connection = await login()
    const prior = grantOf(connection.session.refresh)
    ag.caps.delivery_receipts_v1 = false
    const issued = grant(45)
    const candidate = grantOf(issued.refresh_token)
    const reply = fetch
    const revoked: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      if (url === ag.origin + '/api/v1/desktop/token') return Response.json(issued)
      if (url === ag.origin + '/v1/models') return Response.json({ data: [] })
      if (url === ag.origin + '/api/v1/desktop/revoke') {
        revoked.push(grantOf(JSON.parse(String(options.body)).refresh_token))
        return new Response(null, { status: 204 })
      }
      return reply(url, options)
    })
    const entered = gate(),
      release = gate()
    let attempts = 0
    fault.write = async d => {
      if (active(d) !== candidate || ++attempts !== 1) return
      entered.open()
      await release.promise
      if (fail) throw Error('disk')
    }
    const job = bench.renewImages()
    await Promise.race([entered.promise, job.then(() => assert.fail('expected a held switch'))])
    try {
      await bench.unsent(folder, 'session-2', 'late edit')
      await sleep(425)
      assert.equal(active(await disk()), prior)
    } finally {
      release.open()
    }
    if (fail) await assert.rejects(job, rejects('storage'))
    else await job
    await until(() => revoked.length === 1)
    await bench.close()
    assert.deepEqual(revoked, [fail ? candidate : prior])
    if (fail) assert.equal(attempts, 1)
    const d = await disk()
    assert.equal(active(d), fail ? prior : candidate)
    assert.ok(Object.values(d.unsent ?? {}).includes('late edit'))
  })
}
