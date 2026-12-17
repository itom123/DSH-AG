// A guest keeps the group but loses only its image permission after the
// catalogue check (C image contract, observation O4). The confirmed request is
// sent once, and AG's desktop broker refuses it before any key, billing or
// upstream: backend/internal/desktop/http.go fail(errAccess) after images.go
// imageRequest, i.e. 403 {"code":403,"message":"DESKTOP_GROUP_DENIED",...}.
// Here the DSH image tool (runtime/ag-ui/images.mjs) runs against the main
// process operation as product.ts connects them, and chat goes through the
// real loopback bridge (openNative with the stub Host) on the same grant.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Connection, errorFor, parseSession } from '../src/main/client.ts'
import { generatePicture, type ImageHost, type ImageReview } from '../src/main/images.ts'
import { openNative, type NativeConfig } from '../src/main/native.ts'
import { issue, issues, Problem, type Issue } from '../src/shared.ts'
import { setLanguage, tr } from '../src/i18n.ts'
import { grant, rejects, scratch, site } from './fixture.ts'

const runtime = '../runtime/ag-ui/'
const { imageTool } = await import(runtime + 'images.mjs')

const MARK = 'RAW-UPSTREAM-7f3a'
// What gin writes for gin.H{"code": 403, "reason": r, "message": r}: sorted keys.
const denied = '{"code":403,"message":"DESKTOP_GROUP_DENIED","reason":"DESKTOP_GROUP_DENIED"}'
const json = 'application/json; charset=utf-8'
const imageRow = {
  id: 'gpt-image-2',
  supported_endpoints: ['/v1/images/generations'],
  supports_image_generation: true,
  output_modalities: ['image']
}
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const suffix = ' Do not retry or use another service.'
const billed = ' The request may have been billed.'
// The scoped text may not claim or suggest any of these.
const unsaid =
  /余额|额度|计费|扣费|费用|免费|重试|再试|重新发送|重发|切换|换用|其他服务|其他模型|删除|移除|已停用|重新登录|重新授权|balance|quota|charge|bill|free|retry|try again|resend|send again|switch|another|provider|fallback|remove|delete|disabled|sign in|re-?auth/i

type Reply = { status: number; body: string; type?: string }
type Picture = { model: string; n: number; bearer: string }
type Tool = { execute: (args: Record<string, string>, exec: object) => Promise<unknown> }
const answer = (res: import('node:http').ServerResponse, reply: Reply) =>
  res.writeHead(reply.status, { 'Content-Type': reply.type ?? json }).end(reply.body)

// The synthetic AG for group 1: catalogue, rotation, images and chat.
async function gateway(t: TestContext, reply: Reply) {
  const ag = {
    origin: '',
    reply,
    chat: undefined as Reply | undefined,
    catalogue: [{ id: 'chat-model' }, imageRow] as Record<string, unknown>[],
    header: undefined as (() => Record<string, unknown>) | undefined,
    during: undefined as (() => void | Promise<void>) | undefined,
    refresh: undefined as Record<string, unknown> | undefined,
    refreshes: 0,
    images: [] as Picture[],
    onChat: () => {},
    receivedStage: false,
    chats: [] as string[]
  }
  ag.origin = await site(t, async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part)
    const text = Buffer.concat(parts).toString('utf8')
    const bearer = String(req.headers.authorization ?? '')
    if (req.url === '/v1/models')
      return answer(res, {
        status: 200,
        body: JSON.stringify({ object: 'list', data: ag.catalogue, ag_catalog: ag.header?.() })
      })
    if (req.url === '/api/v1/desktop/token' && ag.refresh) {
      ag.refreshes++
      return answer(res, { status: 200, body: JSON.stringify(ag.refresh) })
    }
    if (req.url === '/v1/images/generations') {
      const body = JSON.parse(text)
      ag.images.push({ model: body.model, n: body.n, bearer })
      await ag.during?.()
      return answer(res, ag.reply)
    }
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(text)
      ag.chats.push(bearer)
      ag.receivedStage ||= 'x-ag-graph-stage' in req.headers || text.includes('stage-private')
      ag.onChat()
      if (ag.chat) return answer(res, ag.chat)
      const frame = (delta: object, finish: string | null = null) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-race',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: finish }]
        }) +
        '\n\n'
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(frame({ role: 'assistant', content: '' }))
      res.write(frame({ content: 'ChatStillWorks' }))
      res.write(frame({}, 'stop'))
      return res.end('data: [DONE]\n\n')
    }
    answer(res, { status: 404, body: '{}' })
  })
  return ag
}

type Desk = Awaited<ReturnType<typeof desk>>
// One personal grant with image permission for group 1, the real chat bridge,
// and the DSH image tool wired to generatePicture the way product.ts does it.
async function desk(t: TestContext, reply: Reply = { status: 403, body: denied }) {
  const ag = await gateway(t, reply)
  const connection = new Connection(
    ag.origin,
    parseSession({ ...grant(), image_group_ids: [1] }),
    async () => {}
  )
  await connection.models()
  assert.deepEqual(connection.imageAccess(1), ['gpt-image-2'])
  const directory = await scratch(t)
  const folder = join(directory, 'workspace')
  await mkdir(folder)
  const usage: [number, number][] = []
  const config = {
    connection,
    workspace: folder,
    onUsage: (id: number, status: number) => usage.push([id, status])
  } as unknown as NativeConfig
  const reviews: ImageReview[] = []
  // The OS confirmation. A test may change the world while it is open.
  let decide: () => boolean = () => true
  const host: ImageHost = {
    approve: async review => {
      reviews.push(review)
      return decide()
    },
    normalize: bytes => bytes
  }
  const outcomes: { submitted: boolean; mayHaveBeenBilled: boolean }[] = []
  const deliveryChecks: boolean[] = []
  // DSH side, as in image-commands.test.ts, over the real workspace folder.
  const policy = { mode: 'workspace-write', workspaceRoot: folder }
  const route = { models: [{ id: 'chat-model' }], generation: connection.imageAccess(1) }
  const routes = new Map<string, object>([['ag-1', route]])
  const agent = {
    model: { current: () => ({ provider: 'ag-1', model: 'chat-model' }) },
    session: { id: 'chat-session', header: { origin: 'user' } }
  }
  const sessions = new Map([[agent.session.id, agent.session]])
  const workspaceRegistry = { resolveByPath: async () => ({ path: folder }) }
  let active: { getAll: (agent: object) => Tool[] } | undefined
  let preStep: ((msg: object, next: () => void) => void) | undefined
  const handle = imageTool(
    {
      tools: {
        include: (source: typeof active) => {
          active = source
          return () => {
            active = undefined
          }
        }
      },
      on: (event: string, call: typeof preStep) => {
        if (event === 'agent/pre-step') preStep = call
      },
      agents: { get: () => agent },
      sessions,
      permissionPresets: { current: () => policy.mode },
      sandboxPolicy: { resolve: () => policy },
      workingDirectory: { ensure: async () => folder, host: () => undefined },
      workspaceRegistry
    },
    {
      routes,
      children: new Map(),
      progress: () => {},
      // product.ts: ag:generate -> generatePicture -> ag:done, ag:image-review -> valid()
      exchange: async (msg: Record<string, unknown>, signal: AbortSignal) => {
        let submitted = false,
          mayHaveBeenBilled = false
        try {
          const picture = await generatePicture(config, host, msg, signal, {
            valid: async (_, delivery) => {
              const delivered = delivery === true && submitted
              deliveryChecks.push(delivered)
              const valid = await handle.valid(msg.id, delivered)
              return valid === 'permission' || valid === true ? valid : false
            },
            submitted: () => {
              submitted = true
            },
            failed: uncertain => {
              mayHaveBeenBilled = uncertain
            }
          })
          outcomes.push({ submitted, mayHaveBeenBilled })
          return { picture, submitted }
        } catch (e) {
          outcomes.push({ submitted, mayHaveBeenBilled })
          return {
            submitted,
            mayHaveBeenBilled,
            error:
              !submitted && issue(e) === 'cancelled' ? tr('已取消生成，没有发送图片请求。') : issues[issue(e)]
          }
        }
      }
    }
  )
  handle.refresh()
  let turn = 0
  // One model step that calls ag_generate_image; resolves to what the model reads.
  const ask = async (sameTurn = false) => {
    if (!sameTurn) preStep!({ agent, turn: ++turn, messages: [] }, () => {})
    const tool = active?.getAll(agent)[0]
    if (!tool) return 'not offered'
    return tool
      .execute(
        { model: 'gpt-image-2', prompt: 'Race poster', size: '1024x1024' },
        { agent, signal: AbortSignal.timeout(8000) }
      )
      .then(
        () => 'created',
        (e: Error) => e.message
      )
  }
  // The real bridge on the same Connection: one streamed chat request.
  const chatUsage: [number, number][] = []
  const win = await openNative({
    runtime: {
      node: process.execPath,
      worker: fileURLToPath(new URL('./fixtures/bridge-host/worker.mjs', import.meta.url)),
      scratch: directory
    },
    directory,
    connection,
    workspace: folder,
    groups: [{ id: 1, models: [{ id: 'chat-model', images: false, context: 32768 }] }],
    group: 1,
    model: 'chat-model',
    onUsage: (id, status) => chatUsage.push([id, status]),
    onExit: () => {}
  })
  const bridge = JSON.parse(await readFile(join(win.directory, 'bridge.json'), 'utf8'))
  const chat = async (stage?: string) => {
    const r = await fetch(bridge.route + '/ag-1/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + bridge.proof,
        'Content-Type': 'application/json',
        ...(stage ? { 'x-ag-graph-stage': stage } : {})
      },
      body: JSON.stringify({
        model: 'chat-model',
        stream: true,
        messages: [{ role: 'user', content: 'Hello' }]
      })
    })
    return { status: r.status, text: await r.text() }
  }
  return {
    ag,
    win,
    connection,
    folder,
    usage,
    chatUsage,
    reviews,
    outcomes,
    policy,
    route,
    routes,
    deliveryChecks,
    sessions,
    workspaceRegistry,
    handle,
    ask,
    chat,
    decide: (f: () => boolean) => {
      decide = f
    },
    close: async () => {
      await win.close()
      await connection.stop()
    }
  }
}
// Close the bridge and its stub Host before the scratch folder goes.
async function within(t: TestContext, reply: Reply | undefined, use: (v: Desk) => Promise<void>) {
  const v = await desk(t, reply)
  try {
    await use(v)
  } finally {
    await v.close()
  }
}
const streamed = (r: { status: number; text: string }) =>
  r.status === 200 && r.text.includes('ChatStillWorks') && r.text.includes('[DONE]')

test('a second message-only channel preserves the graph reviewer across attach and detach', async t => {
  await within(t, undefined, async v => {
    let reviews = 0
    const detachProduct = v.win.attachChannel({
      attach: () => () => false,
      reviewGraph: () => {
        reviews++
      }
    })
    // Follow the actual native-services mount order through openNative.
    const detachTextures = v.win.attachChannel({ attach: () => () => false })
    try {
      assert.ok(streamed(await v.chat('stage-private')))
      assert.equal(reviews, 2)
      assert.ok(streamed(await v.chat()))
      assert.equal(reviews, 2)
      detachTextures()
      assert.ok(streamed(await v.chat('stage-private')))
      assert.equal(reviews, 4)
      assert.equal(v.ag.receivedStage, false)
    } finally {
      detachTextures()
      detachProduct()
    }
    assert.equal((await v.chat('stage-private')).status, 403)
    assert.ok(streamed(await v.chat()))
  })
})

test('a pending graph request cannot transfer to a replacement reviewer on the same channel', async t => {
  await within(t, undefined, async v => {
    const channel = { attach: () => () => false, reviewGraph: () => {} }
    assert.throws(
      () =>
        v.win.attachChannel({
          ...channel,
          attach: () => {
            throw Error('attachment failed')
          }
        }),
      /attachment failed/
    )
    const original = v.win.attachChannel(channel)
    let detach = original
    const access = v.connection.access.bind(v.connection)
    t.mock.method(v.connection, 'access', async (group?: number, link?: boolean) => {
      const value = await access(group, link)
      if (detach === original) {
        original()
        detach = v.win.attachChannel(channel)
        original()
      }
      return value
    })
    try {
      assert.throws(() => v.win.attachChannel(channel), { code: 'busy' })
      assert.equal((await v.chat('stage-private')).status, 403)
      assert.notEqual(detach, original)
      assert.deepEqual(v.ag.chats, [])
      assert.deepEqual(v.chatUsage, [])
      assert.ok(streamed(await v.chat('stage-private')))
      assert.equal(v.ag.chats.length, 1)
    } finally {
      detach()
    }
  })
})

test('loopback rechecks the graph after access and preserves chat and submitted streams', async t => {
  await within(t, undefined, async v => {
    const id = 'stage-private'
    const detach = v.win.attachChannel({
      attach: () => () => false,
      reviewGraph: (stage, group, model) => {
        if (stage !== id || group !== 1 || model !== 'chat-model') throw new Problem('graphRoute')
        if (v.connection.paused(2)) throw new Problem('keyPaused')
      }
    })
    let entered!: () => void
    let release!: () => void
    const waiting = new Promise<void>(resolve => (entered = resolve))
    const resumed = new Promise<void>(resolve => (release = resolve))
    const access = v.connection.access.bind(v.connection)
    let first = true
    t.mock.method(v.connection, 'access', async (group?: number, link?: boolean) => {
      if (first) {
        first = false
        entered()
        await resumed
      }
      return access(group, link)
    })
    try {
      const pending = v.chat(id)
      await waiting
      v.connection.setLocalPauses([2])
      assert.ok(streamed(await v.chat()))
      release()
      const blocked = await pending
      assert.equal(blocked.status, 403)
      assert.ok(!blocked.text.includes(id))
      assert.equal((await v.chat(id)).status, 403)
      assert.equal(v.ag.chats.length, 1)
      assert.deepEqual(v.chatUsage, [[1, 200]])
      v.connection.setLocalPauses([])
      v.ag.onChat = () => v.connection.setLocalPauses([2])
      assert.ok(streamed(await v.chat(id)))
      assert.equal(v.ag.chats.length, 2)
      assert.equal(v.ag.receivedStage, false)
    } finally {
      release()
      detach()
    }
    assert.equal((await v.chat(id)).status, 403)
    assert.ok(streamed(await v.chat()))
    assert.equal(v.ag.chats.length, 3)
  })
})

for (const language of ['zh', 'en'] as const)
  test(`(${language}) image permission lost after the catalogue check: one request, a scoped message, chat unchanged`, async t => {
    setLanguage(language)
    t.after(() => setLanguage('zh'))
    await within(t, undefined, async v => {
      const access = v.connection.session.access
      // The admin turns the group's image permission off while the dialog is open.
      v.decide(() => {
        v.ag.catalogue = [{ id: 'chat-model' }]
        return true
      })
      const read = await v.ask()
      assert.equal(read, issues.imageDenied + suffix)
      assert.equal(v.reviews.length, 1)
      assert.equal(v.ag.images.length, 1)
      assert.deepEqual(v.ag.images[0], { model: 'gpt-image-2', n: 1, bearer: 'Bearer ' + access })
      assert.deepEqual(v.outcomes, [{ submitted: true, mayHaveBeenBilled: false }])
      assert.deepEqual(v.usage, [[1, 403]])
      assert.ok(!read.includes(billed) && !read.includes('DESKTOP_GROUP_DENIED'))
      assert.deepEqual(await readdir(v.folder), [])
      // Never again in this turn: no dialog and no request.
      assert.match(await v.ask(true), /already stopped/)
      assert.equal(v.reviews.length, 1)
      assert.equal(v.ag.images.length, 1)
      // The sign-in, its image scope and chat are untouched.
      assert.equal(v.connection.signal.aborted, false)
      assert.equal(v.connection.session.access, access)
      assert.deepEqual(v.connection.session.imageGroupIds, [1])
      assert.ok(streamed(await v.chat()))
      assert.deepEqual(v.ag.chats, ['Bearer ' + access])
      assert.deepEqual(v.chatUsage, [[1, 200]])
      // Refreshing the group, as the message says, ends the offer until AG restores it.
      await v.connection.models()
      assert.deepEqual(v.connection.imageAccess(1), [])
      v.route.generation = v.connection.imageAccess(1)
      v.handle.refresh()
      assert.equal(await v.ask(), 'not offered')
      assert.equal(v.reviews.length, 1)
      assert.equal(v.ag.images.length, 1)
    })
  })

test('the scoped text names only the image permission and the next step, in both languages', () => {
  const texts: Record<string, string> = {}
  try {
    for (const language of ['zh', 'en'] as const) {
      setLanguage(language)
      texts[language] = issues.imageDenied
      assert.doesNotMatch(issues.imageDenied, unsaid)
      // The previous mapping claimed a disabled group and suggested switching.
      assert.match(issues.noGroup, unsaid)
    }
  } finally {
    setLanguage('zh')
  }
  assert.deepEqual(texts, {
    zh: '此分组的 AG 生图权限当前不可用。请刷新分组，或在 AG 核对生图权限。',
    en: 'Image permission for this group is currently unavailable. Refresh the group or check image access on AG.'
  })
})

test('no gateway or upstream text reaches the model with the image refusal', async t => {
  const body = JSON.stringify({
    code: 403,
    reason: 'DESKTOP_GROUP_DENIED',
    message: 'DESKTOP_GROUP_DENIED ' + MARK,
    error: { type: 'permission_error', message: 'upstream said ' + MARK, code: 'account_42' }
  })
  await within(t, { status: 403, body }, async v => {
    const read = await v.ask()
    assert.equal(read, issues.imageDenied + suffix)
    assert.ok(!read.includes(MARK))
    assert.equal(v.ag.images.length, 1)
  })
})

test('every image keeps its own confirmation: a declined one sends nothing, the next is sent once', async t => {
  await within(t, undefined, async v => {
    v.decide(() => false)
    assert.equal(await v.ask(), tr('已取消生成，没有发送图片请求。') + suffix)
    assert.equal(v.ag.images.length, 0)
    v.decide(() => true)
    assert.equal(await v.ask(), issues.imageDenied + suffix)
    assert.equal(v.ag.images.length, 1)
    assert.deepEqual(
      v.reviews.map(r => [r.requester, r.tier, r.model, r.size, r.prompt]),
      Array(2).fill(['chat', '1K', 'gpt-image-2', '1024x1024', 'Race poster'])
    )
    assert.ok(v.reviews.every(r => r.destination.startsWith(join(v.folder, 'AG-'))))
  })
})

function scopedCatalog(v: Desk, revision = 'a') {
  const pricing = { status: 'unavailable', currency: 'USD', rates: [] }
  v.ag.catalogue = [
    { id: 'chat-model', object: 'model', supported_endpoints: ['/v1/chat/completions'], pricing },
    { ...imageRow, object: 'model', pricing }
  ]
  v.ag.header = () => {
    const now = Date.now()
    return {
      version: 1,
      mode: 'personal',
      user_id: 100,
      key_id: 7,
      group_id: 1,
      group_name: 'Projects',
      group_platform: 'openai',
      revision: revision.repeat(64),
      availability: 'configured_not_live_verified',
      observed_at: new Date(now).toISOString(),
      valid_until: new Date(now + 3000).toISOString()
    }
  }
}

test('image delivery survives a label refresh but cannot cross removal and re-addition', async t => {
  await within(t, undefined, async v => {
    const c = v.connection
    scopedCatalog(v)
    await c.models()
    const allowed = c.imageDeliveryGuard(1, imageRow.id)
    const previous = c.imageListing(1)
    scopedCatalog(v, 'b')
    v.ag.catalogue[0].display_name = 'Renamed'
    assert.equal((await c.models())[0].label, 'Renamed')
    assert.equal(allowed(), 'live')
    assert.equal(c.withdrawImages(1, c.session.access, previous), false)
    scopedCatalog(v, 'c')
    v.ag.catalogue.pop()
    await c.models()
    assert.equal(allowed(), false)
    scopedCatalog(v)
    await c.models()
    assert.equal(allowed(), false)
    const restored = c.imageDeliveryGuard(1, imageRow.id)
    assert.equal(restored(), 'live')
    c.setLocalPauses([1])
    c.setLocalPauses([])
    assert.equal(restored(), false)
  })
})

for (const outcome of [
  'before',
  'delivered',
  'readback',
  'permissions',
  'withdrawal',
  'replacement',
  '403',
  '500'
] as const)
  test(`personal image response after catalogue expiry: ${outcome}`, async t => {
    const reply =
      outcome === '403'
        ? { status: 403, body: denied }
        : outcome === '500'
          ? { status: 500, body: '{}' }
          : { status: 200, body: JSON.stringify({ data: [{ b64_json: pixel }] }) }
    await within(t, reply, async v => {
      const c = v.connection
      scopedCatalog(v)
      c.onCatalog = (_, rows) => {
        if (!rows?.length) {
          v.routes.delete('ag-1')
          v.handle.refresh()
        }
      }
      t.mock.timers.enable({ apis: ['setTimeout'] })
      try {
        await c.models()
        if (outcome === 'before') {
          v.decide(() => {
            t.mock.timers.tick(3001)
            return true
          })
          assert.equal(await v.ask(), issues.model + suffix)
          assert.deepEqual(v.outcomes, [{ submitted: false, mayHaveBeenBilled: false }])
          assert.deepEqual(v.deliveryChecks, [false])
          assert.equal(v.ag.images.length, 0)
          assert.deepEqual(await readdir(v.folder), [])
          return
        }
        let linkedPng: string | undefined
        if (outcome === 'readback') {
          const resolve = v.workspaceRegistry.resolveByPath
          v.workspaceRegistry.resolveByPath = async () => {
            if (v.deliveryChecks.length === 6) {
              // The PNG is already linked. Replace only the registered
              // session during the last Host check, keeping the ID and agent.
              linkedPng = (await readFile(v.reviews[0].destination)).toString('base64')
              const original = v.sessions.get('chat-session')!
              v.sessions.set(original.id, { ...original })
            }
            return resolve()
          }
        }
        v.ag.during = async () => {
          // The POST has reached the broker. Remove the live route before
          // answering, just as the one-shot catalogue timer does in Product.
          t.mock.timers.tick(3001)
          if (outcome === 'permissions') v.policy.mode = 'read-only'
          if (outcome === 'withdrawal') v.routes.set('ag-1', { ...v.route, generation: [] })
          if (outcome === 'replacement') {
            await c.adopt(parseSession({ ...grant(), image_group_ids: [1] }), async () => {})
            await c.models()
          }
        }
        const result = await v.ask()
        assert.equal(v.ag.images.length, 1)
        assert.equal(v.reviews.length, 1)
        assert.deepEqual(v.outcomes, [
          { submitted: true, mayHaveBeenBilled: !['403', 'delivered'].includes(outcome) }
        ])
        if (outcome === 'delivered') {
          assert.equal(result, 'created')
          assert.equal((await readFile(v.reviews[0].destination)).toString('base64'), pixel)
          assert.deepEqual(v.deliveryChecks, [false, false, false, true, true, true])
          assert.equal(c.imageDeliveryGuard(1, imageRow.id)(), false)
          assert.equal(await v.ask(), 'not offered')
        } else {
          assert.deepEqual(await readdir(v.folder), [])
          if (outcome === 'readback') {
            assert.equal(linkedPng, pixel)
            assert.deepEqual(v.deliveryChecks, [false, false, false, true, true, true])
            assert.equal(result, issues.changed + suffix + billed)
          }
          if (outcome === 'permissions') assert.equal(result, issues.imageNotSaved + suffix + billed)
          if (outcome === 'withdrawal') assert.equal(result, issues.changed + suffix + billed)
          if (outcome === '403') {
            assert.equal(result, issues.imageDenied + suffix)
            assert.ok(!c.deliveryAllowed(1, imageRow.id))
          }
          if (outcome !== 'permissions' && outcome !== 'withdrawal' && outcome !== 'readback')
            assert.ok(!v.deliveryChecks.includes(true))
        }
      } finally {
        t.mock.timers.reset()
      }
    })
  })

// Every other refusal on the image endpoint keeps its pinned mapping and its
// billing caveat. Each confirmation still sends exactly one request.
const others: [string, Reply, Issue, boolean][] = [
  [
    '401 expired grant',
    { status: 401, body: '{"code":401,"message":"DESKTOP_EXPIRED","reason":"DESKTOP_EXPIRED"}' },
    'expired',
    false
  ],
  ['402 payment', { status: 402, body: '{}' }, 'quota', false],
  ['403 balance', { status: 403, body: '{"error":{"code":"insufficient_balance"}}' }, 'quota', false],
  [
    '403 device limit',
    { status: 403, body: '{"code":403,"message":"DESKTOP_DEVICE_LIMIT","reason":"DESKTOP_DEVICE_LIMIT"}' },
    'deviceLimit',
    false
  ],
  [
    '403 gateway image gate',
    {
      status: 403,
      body: '{"error":{"type":"permission_error","message":"Image generation is not enabled for this group"}}'
    },
    'modelForbidden',
    false
  ],
  [
    '403 key disabled',
    { status: 403, body: '{"code":"API_KEY_DISABLED","message":"API key is disabled"}' },
    'expired',
    false
  ],
  [
    '400 group code on another status',
    { status: 400, body: '{"reason":"DESKTOP_GROUP_DENIED"}' },
    'noGroup',
    false
  ],
  [
    '400 invalid request',
    {
      status: 400,
      body: '{"code":400,"message":"DESKTOP_INVALID_REQUEST","reason":"DESKTOP_INVALID_REQUEST"}'
    },
    'model',
    false
  ],
  ['404 model', { status: 404, body: '{"error":{"code":"model_not_found"}}' }, 'modelUnavailable', false],
  [
    '429 rate',
    { status: 429, body: '{"code":429,"message":"DESKTOP_LIMIT","reason":"DESKTOP_LIMIT"}' },
    'rate',
    false
  ],
  [
    '429 usage cap',
    { status: 429, body: '{"code":"USAGE_LIMIT_EXCEEDED","message":"daily usage limit exceeded"}' },
    'usageLimit',
    false
  ],
  ['503 service', { status: 503, body: '{}' }, 'service', true],
  ['200 not JSON', { status: 200, body: 'ok', type: 'text/plain' }, 'protocol', true],
  [
    '200 link instead of bytes',
    { status: 200, body: '{"data":[{"url":"https://example.invalid/x"}]}' },
    'protocol',
    true
  ],
  [
    '200 two pictures',
    { status: 200, body: JSON.stringify({ data: [{ b64_json: pixel }, { b64_json: pixel }] }) },
    'protocol',
    true
  ]
]
test('other image refusals keep their previous message and billing caveat', async t => {
  for (const [name, reply, expected, uncertain] of others)
    await within(t, reply, async v => {
      const read = await v.ask()
      assert.equal(read, issues[expected] + suffix + (uncertain ? billed : ''), name)
      assert.equal(v.ag.images.length, 1, name)
      assert.deepEqual(v.outcomes, [{ submitted: true, mayHaveBeenBilled: uncertain }], name)
      assert.deepEqual(v.usage, [[1, reply.status]], name)
      assert.deepEqual(await readdir(v.folder), [], name)
    })
})

test('a grant that loses image permission at approval sends nothing, and chat continues on it', async t => {
  await within(t, undefined, async v => {
    const old = v.connection.session
    v.ag.refresh = grant(100, 7, old.access.split('.')[1])
    // The access token reaches its rotation time while the dialog is open, and
    // the rotated grant no longer carries image permission.
    v.decide(() => {
      v.connection.session.renewAt = 0
      return true
    })
    assert.equal(await v.ask(), issues.model + suffix)
    assert.equal(v.ag.refreshes, 1)
    assert.equal(v.ag.images.length, 0)
    assert.deepEqual(v.outcomes, [{ submitted: false, mayHaveBeenBilled: false }])
    assert.deepEqual(v.usage, [])
    assert.equal(v.connection.session.imageGroupIds, undefined)
    assert.equal(v.connection.imageAccess(1), undefined)
    assert.notEqual(v.connection.session.access, old.access)
    assert.ok(streamed(await v.chat()))
    assert.deepEqual(v.ag.chats, ['Bearer ' + v.connection.session.access])
  })
})

test('a session that becomes read-only at approval sends nothing, and chat continues', async t => {
  await within(t, undefined, async v => {
    v.decide(() => {
      v.policy.mode = 'read-only'
      return true
    })
    assert.equal(await v.ask(), issues.imageSession + suffix)
    assert.equal(v.reviews.length, 1)
    assert.equal(v.ag.images.length, 0)
    assert.deepEqual(v.outcomes, [{ submitted: false, mayHaveBeenBilled: false }])
    assert.deepEqual(v.usage, [])
    assert.ok(streamed(await v.chat()))
    assert.equal(v.ag.chats.length, 1)
  })
})

// Chat is a separate path and keeps every pinned mapping, including noGroup
// for the same DESKTOP_GROUP_DENIED body, in the client and in the bridge.
test('chat refusals are unchanged, in the client catalogue and through the bridge', async t => {
  assert.equal(issues.noGroup, '此分组未获授权或已停用。请切换本次会话的分组，或在 AG 核对授权范围。')
  const cases: [Reply, Issue, number, string][] = [
    [{ status: 403, body: denied }, 'noGroup', 403, issues.noGroup],
    [{ status: 401, body: '{}' }, 'expired', 401, issues.expired],
    [{ status: 402, body: '{"error":{"message":"' + MARK + '"}}' }, 'quota', 402, issues.quota],
    [
      {
        status: 403,
        body: '{"error":{"type":"permission_error","message":"Image generation is not enabled for this group"}}'
      },
      'modelForbidden',
      403,
      issues.modelForbidden
    ],
    [{ status: 429, body: '{"error":{"message":"' + MARK + '"}}' }, 'rate', 429, issues.rate],
    [
      { status: 429, body: '{"code":"USAGE_LIMIT_EXCEEDED","message":"' + MARK + '"}' },
      'usageLimit',
      429,
      issues.usageLimit
    ],
    [{ status: 503, body: '{}' }, 'service', 503, issues.service],
    [{ status: 200, body: '{"choices":[]}' }, 'protocol', 502, 'AG request unavailable (502)']
  ]
  for (const [reply, mapped, status, message] of cases) {
    const ag = await gateway(t, { status: 500, body: '{}' })
    ag.chat = reply
    const connection = new Connection(ag.origin, parseSession(grant()), async () => {})
    if (reply.status !== 200) {
      assert.equal(errorFor(reply.status, JSON.parse(reply.body)), mapped)
      // The same body on the chat catalogue.
      const catalogue = await site(t, (_req, res) => answer(res, reply))
      const other = new Connection(catalogue, parseSession(grant()), async () => {})
      await assert.rejects(other.models(), rejects(mapped))
      await other.stop()
    }
    const directory = await scratch(t)
    await mkdir(join(directory, 'workspace'))
    const seen: [number, number][] = []
    const win = await openNative({
      runtime: {
        node: process.execPath,
        worker: fileURLToPath(new URL('./fixtures/bridge-host/worker.mjs', import.meta.url)),
        scratch: directory
      },
      directory,
      connection,
      workspace: join(directory, 'workspace'),
      groups: [{ id: 1, models: [{ id: 'chat-model', images: false, context: 32768 }] }],
      group: 1,
      model: 'chat-model',
      onUsage: (id, code) => seen.push([id, code]),
      onExit: () => {}
    })
    try {
      const { route, proof } = JSON.parse(await readFile(join(win.directory, 'bridge.json'), 'utf8'))
      const r = await fetch(route + '/ag-1/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + proof, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'chat-model',
          stream: true,
          messages: [{ role: 'user', content: 'Hi' }]
        })
      })
      const text = await r.text()
      assert.equal(r.status, status, mapped)
      assert.equal(JSON.parse(text).error.message, message, mapped)
      assert.ok(!text.includes(MARK), mapped)
      assert.deepEqual(seen, [[1, reply.status]], mapped)
      assert.equal(ag.chats.length, 1, mapped)
      assert.equal(ag.images.length, 0, mapped)
    } finally {
      await win.close()
      await connection.stop()
    }
  }
})
