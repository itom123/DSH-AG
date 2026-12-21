// O4 follow-up. AG's broker refuses a confirmed image request with 403
// DESKTOP_GROUP_DENIED after the catalogue check (C desktop/http.go fail).
// The main process then forgets only the listing that request was checked
// against (same grant and group) and republishes that group's route ahead of
// the tool result, so no later turn offers a paid confirmation from the stale
// listing. Chat, a running stream, other groups and a renewed grant keep
// theirs, nothing is retried and no permission is added. A change of the
// session's sandbox or approval mode during the dialog or the request is
// reported as such in both languages, never as a moved file.
//
// Real: Product, generatePicture, Connection, the bridge (openNative with the
// stub Host: updateGroup and the chat route) and the DSH image tool
// (runtime/ag-ui/images.mjs). The Host IPC is a shim of orchestra.mjs reduced
// to ag:generate, ag:image-review, ag:route and ag:done; the Workbench is a
// stub whose profile carries connection.imageAccess per group, as
// workbench.ts product() does. Synthetic loopback AG only.
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { Connection, nonce, parseSession } from '../src/main/client.ts'
import type { ImageReview } from '../src/main/images.ts'
import { openNative, type NativeConfig, type NativeWindow } from '../src/main/native.ts'
import { Product } from '../src/main/product.ts'
import type { Workbench } from '../src/main/workbench.ts'
import { issues, type Issue } from '../src/shared.ts'
import { setLanguage, tr } from '../src/i18n.ts'
import { grant, scratch, site } from './fixture.ts'

const runtime = '../runtime/ag-ui/'
const { imageTool } = await import(runtime + 'images.mjs')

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
const chatModels = [{ id: 'chat-model', images: false, context: 32768 }]

type Reply = { status: number; body: string; type?: string }
type Message = Record<string, unknown>
type Tool = { execute: (args: Record<string, string>, exec: object) => Promise<unknown> }
const answer = (res: import('node:http').ServerResponse, reply: Reply) =>
  res.writeHead(reply.status, { 'Content-Type': reply.type ?? json }).end(reply.body)
async function until(check: () => boolean, ms = 4000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw Error('Timed out waiting')
    await pause(5)
  }
}

// Synthetic AG: each bearer belongs to one group of the current grant.
async function gateway(t: TestContext, reply: Reply) {
  const ag = {
    origin: '',
    reply,
    group: (_bearer: string) => 0,
    revoked: new Set<number>(),
    catalogues: 0,
    images: [] as { group: number; model: string; n: number; grant: string }[],
    chats: [] as number[],
    // Runs while AG holds an image request, before it answers.
    during: undefined as undefined | (() => unknown),
    holdChat: undefined as undefined | Promise<void>
  }
  ag.origin = await site(t, async (req, res) => {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part)
    const text = Buffer.concat(parts).toString('utf8')
    const bearer = String(req.headers.authorization ?? '')
    const group = ag.group(bearer)
    if (req.url === '/v1/models') {
      ag.catalogues++
      const rows = [{ id: 'chat-model' }, ...(ag.revoked.has(group) ? [] : [imageRow])]
      return answer(res, { status: 200, body: JSON.stringify({ data: rows }) })
    }
    if (req.url === '/v1/images/generations') {
      const body = JSON.parse(text)
      ag.images.push({ group, model: body.model, n: body.n, grant: bearer.split('.')[1] })
      await ag.during?.()
      return answer(res, ag.reply)
    }
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(text)
      ag.chats.push(group)
      const frame = (delta: object, finish: string | null = null) =>
        'data: ' +
        JSON.stringify({
          id: 'chatcmpl-invalidate',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta, finish_reason: finish }]
        }) +
        '\n\n'
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(frame({ role: 'assistant', content: '' }))
      await ag.holdChat
      res.write(frame({ content: 'ChatStillWorks' }))
      res.write(frame({}, 'stop'))
      return res.end('data: [DONE]\n\n')
    }
    answer(res, { status: 404, body: '{}' })
  })
  return ag
}

type Desk = Awaited<ReturnType<typeof desk>>
// One personal grant with image permission for its groups, the real Product
// and bridge, and the DSH image tool on the other side of the Host channel.
async function desk(t: TestContext, { reply = { status: 403, body: denied }, groups = [1] } = {}) {
  const ag = await gateway(t, reply)
  const data: Message = { ...grant(), group_platform: 'openai', image_group_ids: groups }
  const id = String(data.access_token).split('.')[1]
  if (groups.includes(2))
    data.wallets = [
      {
        group_id: 2,
        group_name: 'Studio',
        group_platform: 'openai',
        key_id: 8,
        access_token: 'agd1.' + id + '.' + nonce()
      }
    ]
  const connection = new Connection(ag.origin, parseSession(data), async () => {})
  ag.group = bearer =>
    bearer === 'Bearer ' + connection.session.access
      ? connection.session.account.groupId
      : (connection.session.wallets?.find(w => bearer === 'Bearer ' + w.access)?.groupId ?? 0)
  for (const group of groups) await connection.models(undefined, group)
  for (const group of groups) assert.deepEqual(connection.imageAccess(group), ['gpt-image-2'])
  const directory = await scratch(t)
  const folder = join(directory, 'workspace')
  await mkdir(folder)
  const usage: [number, number][] = []
  const config: NativeConfig = {
    runtime: {
      node: process.execPath,
      worker: fileURLToPath(new URL('./fixtures/bridge-host/worker.mjs', import.meta.url)),
      scratch: directory
    },
    directory,
    connection,
    workspace: folder,
    groups: groups.map(group => ({ id: group, models: chatModels })),
    group: 1,
    model: 'chat-model',
    onUsage: (group, status) => usage.push([group, status]),
    onExit: () => {}
  }
  const win = await openNative(config)
  // The Host side: orchestra.mjs routes, reduced to the image messages.
  const toHost: Message[] = []
  const routes = new Map<string, Message>()
  for (const group of groups)
    routes.set('ag-' + group, {
      provider: 'ag-' + group,
      models: chatModels,
      generation: connection.imageAccess(group)
    })
  const waiting = new Map<string, (message?: Message) => void>()
  let deliver: (message: Message) => unknown = () => {}
  let handle: { valid: (id: unknown) => Promise<unknown>; refresh: () => void }
  function hostReceive(message: Message) {
    const { type, id } = message
    if (type === 'ag:route') {
      const record = message.route as Message & { provider: string; models: unknown[] }
      if (record.models.length) routes.set(record.provider, record)
      else routes.delete(record.provider)
      handle.refresh()
      deliver({ type: 'ag:result', id })
    } else if (type === 'ag:image-review')
      void handle.valid(message.request).then(valid => deliver({ type: 'ag:result', id, valid }))
    else if (type === 'ag:done') waiting.get(String(id))?.(message)
  }
  const proc = {
    connected: true,
    send(message: Message, callback?: (error: Error | null) => void) {
      toHost.push(message)
      setImmediate(() => hostReceive(message))
      callback?.(null)
      return true
    }
  }
  const host = {
    updateGroup: (group: Parameters<NativeWindow['updateGroup']>[0]) => win.updateGroup(group),
    attachChannel: (channel: { attach: (p: unknown, l: unknown) => (m: unknown) => unknown }) => {
      deliver = channel.attach(proc, { stopping: () => false, fail: () => {} })
      return () => {}
    },
    get busy() {
      return false
    }
  } as unknown as NativeWindow
  const profiles: { groupId: number; generation?: string[] }[][] = []
  const bench = {
    state: { account: { name: 'Reviewer' } },
    activity: () => () => {},
    product: () => ({
      groups: groups.map(groupId => ({
        groupId,
        linked: true,
        paused: false,
        generation: connection.imageAccess(groupId)
      })),
      catalogs: Object.fromEntries(groups.map(group => [group, chatModels]))
    })
  } as unknown as Workbench
  const reviews: ImageReview[] = []
  let decide: () => boolean = () => true
  const product = new Product(
    config,
    directory,
    bench,
    host,
    (channel, value) => {
      if (channel === 'ag:profile') profiles.push((value as { groups: (typeof profiles)[0] }).groups)
    },
    () => {},
    async () => false,
    {
      images: {
        approve: async review => {
          reviews.push(review)
          return decide()
        },
        normalize: bytes => bytes
      },
      choose: async () => undefined,
      approve: async () => false,
      environment: { activated: () => false, confirm: async () => false }
    }
  )
  const exchange = (message: Message, signal: AbortSignal) =>
    new Promise<Message>((resolve, reject) => {
      const abort = () => {
        deliver({ type: 'ag:interrupt', id: message.id, session: message.session })
        finish()
      }
      function finish(result?: Message) {
        signal.removeEventListener('abort', abort)
        waiting.delete(String(message.id))
        if (result) resolve(result)
        else reject(Error('Request closed'))
      }
      if (signal.aborted) return finish()
      waiting.set(String(message.id), finish)
      signal.addEventListener('abort', abort, { once: true })
      deliver(message)
    })
  const policy: { mode: string; preset?: string; workspaceRoot: string } = {
    mode: 'workspace-write',
    workspaceRoot: folder
  }
  let provider = 'ag-1'
  const agent = {
    model: { current: () => ({ provider, model: 'chat-model' }) },
    session: { id: 'chat-session', header: { origin: 'user' } }
  }
  let active: { getAll: (agent: object) => Tool[] } | undefined
  let preStep: ((msg: object, next: () => void) => void) | undefined
  handle = imageTool(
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
      sessions: { get: () => agent.session },
      permissionPresets: { current: () => policy.preset ?? policy.mode },
      sandboxPolicy: { resolve: () => policy },
      workingDirectory: { ensure: async () => folder, host: () => undefined },
      workspaceRegistry: { resolveByPath: async () => ({ path: folder }) }
    },
    { routes, children: new Map(), progress: () => {}, exchange }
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
  const bridge = JSON.parse(await readFile(join(win.directory, 'bridge.json'), 'utf8'))
  const chat = async (route = 'ag-1') => {
    const r = await fetch(bridge.route + '/' + route + '/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + bridge.proof, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'chat-model', stream: true, messages: [{ role: 'user', content: 'Hi' }] })
    })
    return { status: r.status, text: await r.text() }
  }
  return {
    ag,
    connection,
    folder,
    usage,
    reviews,
    policy,
    routes,
    handle,
    toHost,
    profiles,
    ask,
    chat,
    // What the window shows for a group now.
    shown: (group: number) => bench.product().groups.find(g => g.groupId === group)?.generation,
    pushed: () => toHost.filter(m => m.type === 'ag:route').map(m => m.route as Message),
    use: (next: string) => {
      provider = next
    },
    decide: (f: () => boolean) => {
      decide = f
    },
    close: async () => {
      product.dispose()
      await win.close()
      await connection.stop()
    }
  }
}
async function within(t: TestContext, options: Parameters<typeof desk>[1], use: (v: Desk) => Promise<void>) {
  const v = await desk(t, options)
  try {
    await use(v)
  } finally {
    await v.close()
  }
}
const streamed = (r: { status: number; text: string }) =>
  r.status === 200 && r.text.includes('ChatStillWorks') && r.text.includes('[DONE]')

for (const language of ['zh', 'en'] as const)
  test(`(${language}) AG's refusal withdraws only that group's listing, before the tool result and without a fetch`, async t => {
    setLanguage(language)
    t.after(() => setLanguage('zh'))
    await within(t, {}, async v => {
      const { access, imageGroupIds } = v.connection.session
      const catalogues = v.ag.catalogues
      assert.deepEqual(v.shown(1), ['gpt-image-2'])
      // The admin turns the group's image permission off while the dialog is open.
      v.decide(() => {
        v.ag.revoked.add(1)
        return true
      })
      assert.equal(await v.ask(), issues.imageDenied + suffix)
      assert.equal(v.reviews.length, 1)
      assert.deepEqual(
        v.ag.images.map(r => [r.group, r.model, r.n]),
        [[1, 'gpt-image-2', 1]]
      )
      // The next turn, with no refresh: no offer, no paid confirmation, no request.
      const next = await v.ask()
      assert.deepEqual(
        { next, confirmations: v.reviews.length, requests: v.ag.images.length },
        { next: 'not offered', confirmations: 1, requests: 1 }
      )
      // The route went to the Host first, on the same channel: chat models as
      // they were, no image listing. Only this group's route.
      const route = v.toHost.findIndex(m => m.type === 'ag:route')
      const done = v.toHost.findIndex(m => m.type === 'ag:done')
      assert.ok(route >= 0 && route < done, 'route before the tool result')
      assert.deepEqual(v.pushed(), [
        { id: 1, provider: 'ag-1', name: 'Projects', models: chatModels, revision: undefined, generation: [] }
      ])
      assert.deepEqual(v.routes.get('ag-1')?.generation, [])
      await until(() => v.profiles.length > 0)
      assert.deepEqual(
        v.profiles.at(-1)?.map(g => [g.groupId, g.generation]),
        [[1, []]]
      )
      assert.deepEqual(v.shown(1), [])
      assert.equal(v.ag.catalogues, catalogues, 'no catalogue fetch')
      // The grant, its image scope and chat are untouched; nobody is signed out.
      assert.equal(v.connection.signal.aborted, false)
      assert.equal(v.connection.session.access, access)
      assert.deepEqual(v.connection.session.imageGroupIds, imageGroupIds)
      assert.ok(streamed(await v.chat()))
      assert.deepEqual(v.ag.chats, [1])
      assert.deepEqual(v.usage, [
        [1, 403],
        [1, 200]
      ])
      // A refresh reloads AG's own answer; AG still refuses, so nothing returns.
      await v.connection.models()
      assert.deepEqual(v.connection.imageAccess(1), [])
    })
  })

test('a Host that still offers the withdrawn listing opens no dialog and sends nothing', async t => {
  await within(t, {}, async v => {
    v.decide(() => {
      v.ag.revoked.add(1)
      return true
    })
    assert.equal(await v.ask(), issues.imageDenied + suffix)
    // As if the Host had missed the route: the stale listing is offered again.
    v.routes.set('ag-1', { ...v.routes.get('ag-1'), generation: ['gpt-image-2'] })
    v.handle.refresh()
    const next = await v.ask()
    assert.deepEqual(
      { next, confirmations: v.reviews.length, requests: v.ag.images.length },
      { next: issues.model + suffix, confirmations: 1, requests: 1 }
    )
  })
})

for (const language of ['zh', 'en'] as const)
  test(`(${language}) read-only while the dialog is open: a truthful notice and nothing sent`, async t => {
    setLanguage(language)
    t.after(() => setLanguage('zh'))
    await within(t, {}, async v => {
      v.decide(() => {
        v.policy.mode = 'read-only'
        return true
      })
      const read = await v.ask()
      assert.equal(
        read,
        {
          zh: '会话权限已更改（如只读或审批方式）。没有发送图片请求。',
          en: 'Session permissions changed (such as read-only or approval mode). No image request was sent.'
        }[language] + suffix
      )
      assert.equal(read, issues.imageSession + suffix)
      assert.equal(v.reviews.length, 1)
      assert.equal(v.ag.images.length, 0)
      assert.deepEqual(v.usage, [])
      // Nothing about AG's permission changed.
      assert.deepEqual(v.connection.imageAccess(1), ['gpt-image-2'])
      assert.deepEqual(v.pushed(), [])
      assert.ok(streamed(await v.chat()))
    })
  })

test('another approval mode with the same sandbox while the dialog is open: same notice, nothing sent', async t => {
  await within(t, {}, async v => {
    // DSH: danger-full-access never asks; always-ask has the same sandbox and asks.
    v.policy.mode = v.policy.preset = 'danger-full-access'
    v.decide(() => {
      v.policy.preset = 'always-ask'
      return true
    })
    assert.equal(await v.ask(), issues.imageSession + suffix)
    assert.equal(v.reviews.length, 1)
    assert.equal(v.ag.images.length, 0)
  })
})

test('read-only while the request runs: not saved, may have been billed, never a moved file', async t => {
  const reply = { status: 200, body: JSON.stringify({ data: [{ b64_json: pixel }] }) }
  await within(t, { reply }, async v => {
    v.ag.during = () => {
      v.policy.mode = 'read-only'
    }
    const read = await v.ask()
    assert.equal(read, issues.imageNotSaved + suffix + billed)
    assert.ok(!read.includes(issues.changed))
    assert.equal(v.ag.images.length, 1)
    assert.deepEqual(await readdir(v.folder), [])
    assert.deepEqual(v.connection.imageAccess(1), ['gpt-image-2'])
    assert.deepEqual(v.pushed(), [])
  })
})

// Negative controls: these hold before and after the follow-up.
test('control: other groups keep their listing, route, offer and chat', async t => {
  await within(t, { groups: [1, 2] }, async v => {
    v.decide(() => {
      v.ag.revoked.add(1)
      return true
    })
    assert.equal(await v.ask(), issues.imageDenied + suffix)
    assert.deepEqual(v.connection.imageAccess(2), ['gpt-image-2'])
    assert.deepEqual(v.shown(2), ['gpt-image-2'])
    assert.deepEqual(v.routes.get('ag-2')?.generation, ['gpt-image-2'])
    assert.ok(v.pushed().every(route => route.provider === 'ag-1'))
    // Group 2 still asks for its own confirmation; declining sends nothing.
    v.use('ag-2')
    v.decide(() => false)
    assert.equal(await v.ask(), tr('已取消生成，没有发送图片请求。') + suffix)
    assert.equal(v.reviews.length, 2)
    assert.equal(v.reviews[1].group, 'Studio')
    assert.equal(v.ag.images.length, 1)
    assert.ok(streamed(await v.chat('ag-2')))
  })
})

test('control: a chat stream running across the refusal completes', async t => {
  await within(t, {}, async v => {
    let release = () => {}
    v.ag.holdChat = new Promise(done => {
      release = done
    })
    const running = v.chat()
    await until(() => v.ag.chats.length === 1)
    v.decide(() => {
      v.ag.revoked.add(1)
      return true
    })
    assert.equal(await v.ask(), issues.imageDenied + suffix)
    release()
    assert.ok(streamed(await running))
  })
})

test('control: a grant renewed while the request runs keeps its own listing', async t => {
  await within(t, {}, async v => {
    const old = v.connection.session.access
    v.ag.during = async () => {
      // A fresh consent replaces the grant in place and its catalogue loads.
      await v.connection.adopt(parseSession({ ...grant(), image_group_ids: [1] }), async () => {})
      await v.connection.models()
    }
    assert.equal(await v.ask(), issues.imageDenied + suffix)
    assert.notEqual(v.connection.session.access, old)
    assert.deepEqual(v.connection.imageAccess(1), ['gpt-image-2'])
    assert.deepEqual(v.pushed(), [])
  })
})

test('control: a listing reloaded while the request runs is kept', async t => {
  await within(t, {}, async v => {
    v.ag.during = () => v.connection.models()
    assert.equal(await v.ask(), issues.imageDenied + suffix)
    assert.deepEqual(v.connection.imageAccess(1), ['gpt-image-2'])
    assert.deepEqual(v.pushed(), [])
  })
})

// Generic, unknown and other refusals keep their mapping and withdraw nothing.
const others: [string, Reply, Issue][] = [
  [
    '403 gateway image gate',
    {
      status: 403,
      body: '{"error":{"type":"permission_error","message":"Image generation is not enabled for this group"}}'
    },
    'modelForbidden'
  ],
  ['403 without a body', { status: 403, body: '' }, 'modelForbidden'],
  [
    '403 provider text naming the code',
    { status: 403, body: '{"error":{"type":"upstream_error","message":"DESKTOP_GROUP_DENIED upstream"}}' },
    'imageDenied'
  ],
  ['400 group code on another status', { status: 400, body: '{"reason":"DESKTOP_GROUP_DENIED"}' }, 'noGroup'],
  ['401 expired', { status: 401, body: '{"reason":"DESKTOP_EXPIRED"}' }, 'expired'],
  ['429 rate', { status: 429, body: '{"reason":"DESKTOP_LIMIT"}' }, 'rate'],
  ['503 service', { status: 503, body: '{}' }, 'service']
]
test('control: generic, unknown and other refusals withdraw nothing', async t => {
  for (const [name, reply, expected] of others)
    await within(t, { reply }, async v => {
      const read = await v.ask()
      assert.ok(read.startsWith(issues[expected] + suffix), name + ': ' + read)
      assert.equal(v.ag.images.length, 1, name)
      assert.deepEqual(v.connection.imageAccess(1), ['gpt-image-2'], name)
      assert.deepEqual(v.shown(1), ['gpt-image-2'], name)
      assert.deepEqual(v.pushed(), [], name)
    })
})
