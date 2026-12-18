import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import { language } from '../src/i18n.ts'
import { Product } from '../src/main/product.ts'
import { scratch } from './fixture.ts'

// Exercise both real IPC handlers and the existing catalogue subscription.
// Simulate the Connection's scope decisions and the single paid response.
const { orchestra } = await import(new URL('../runtime/ag-ui/orchestra.mjs', import.meta.url).href)
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
type Message = Record<string, unknown>
type Tool = { execute(args: object, call: object): Promise<{ path: string }> }
type Source = { get(name: string, agent: object): Tool | undefined }
const noop = () => {}
const register = () => noop
const group = { name: 'Group', provider: 'ag-1', models: [{ id: 'chat' }], generation: ['image'] }

for (const change of [
  'expiry',
  'live',
  'before approval',
  'invalid response',
  'no grant guard',
  'no delivery guard',
  'replacement grant',
  'revoked then relisted',
  'pause',
  'late key change',
  'late withdrawal',
  'session at readback'
]) {
  test(`personal paid image through Product and Host — ${change}`, async t => {
    const folder = await scratch(t)
    const session = { id: 'session' }
    const agent = { session, model: { current: () => ({ provider: group.provider, model: 'chat' }) } }
    const sessions = new Map([[session.id, session]])
    const before = new Set(process.listeners('message'))
    const cleanup: (() => void)[] = []
    const sent: Message[] = []
    const usage: number[] = []
    let source: Source | undefined
    let notify!: (group: number) => void
    let receive!: (msg: Message) => void
    let grant = 1,
      posts = 0,
      approvals = 0,
      deliveries = 0
    let decoded = false
    let state: 'live' | 'expired' | false = 'live'
    assert.equal(process.send, undefined)
    assert.equal(process.connected, undefined)
    const home = process.env.DSH_HOME
    delete process.env.DSH_HOME
    Object.assign(process, {
      connected: true,
      // An incoming generation request cannot claim to be a completed delivery.
      send: (msg: Message) => receive(msg.type === 'ag:generate' ? { ...msg, delivery: true } : msg)
    })
    t.after(() => {
      try {
        for (const close of cleanup.reverse()) close()
      } finally {
        for (const key of ['connected', 'send']) Reflect.deleteProperty(process, key)
        if (home !== undefined) process.env.DSH_HOME = home
      }
    })
    orchestra('http://127.0.0.1:1', [group], folder, language()).apply({
      on: register,
      get: noop,
      emit: noop,
      sessions,
      commands: { register },
      skills: { register, registerProvider: register },
      piAiProviders: { register },
      effect: (setup: () => () => void) => cleanup.push(setup()),
      agents: new Map([[session.id, agent]]),
      tools: {
        include(value: Source) {
          source = value
          return () => {
            source = undefined
          }
        }
      },
      workingDirectory: { ensure: async () => folder, host: noop },
      permissionPresets: { current: () => 'always-ask' },
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: folder }) },
      workspaceRegistry: {
        async resolveByPath() {
          await Promise.resolve()
          if (deliveries === 2 && change === 'late key change') connection.session.account.keyId++
          if (deliveries === 2 && change === 'late withdrawal') state = false
          if (deliveries === 3 && change === 'session at readback') sessions.set(session.id, { ...session })
          return { path: folder }
        }
      }
    })
    const listener = process.listeners('message').find(fn => !before.has(fn)) as (msg: Message) => void
    assert.ok(listener)
    const proc = {
      connected: true,
      send(msg: Message, done: () => void) {
        sent.push(msg)
        if (msg.delivery === true) {
          assert.ok(decoded)
          assert.equal(msg.type, 'ag:image-review')
          deliveries++
        }
        listener(msg)
        done()
      }
    }
    const host = {
      attachChannel(channel: { attach(p: typeof proc): typeof receive }) {
        receive = channel.attach(proc)
        return noop
      },
      updateGroup: () => ({ provider: group.provider, models: [] })
    }
    const account = { groupId: 1, keyId: 7, group: group.name }
    const connection = {
      origin: 'https://fixture.invalid',
      session: { owner: 'one', account },
      signal: new AbortController().signal,
      paused: () => posts > 0 && change === 'pause',
      access: async () => '',
      imageAccess: () => (state === 'expired' ? [] : group.generation),
      imageListing: () => group.generation,
      catalogGuard:
        change === 'no grant guard'
          ? undefined
          : (_group: number, revision = true) => {
              const original = grant
              return () => original === grant && account.keyId === 7 && (!revision || state === 'live')
            },
      imageDeliveryGuard:
        change === 'no delivery guard'
          ? undefined
          : (id: number, model: string) => {
              assert.deepEqual([id, model, approvals, posts], [1, 'image', 1, 0])
              return () => state
            }
    }
    function expire() {
      state = 'expired'
      notify(1)
    }
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      posts++
      assert.equal(url, connection.origin + '/v1/images/generations')
      if (change === 'replacement grant') grant++
      else if (change === 'revoked then relisted') state = false
      else if (change !== 'live') expire()
      return Response.json(change === 'invalid response' ? {} : { data: [{ b64_json: pixel }] })
    })
    type Args = ConstructorParameters<typeof Product>
    const product = new Product(
      {
        connection,
        runtime: {},
        watchCatalog(listener: typeof notify) {
          notify = listener
          return noop
        },
        onUsage: (_group: number, status: number) => usage.push(status)
      } as unknown as Args[0],
      folder,
      { activity: register, product: () => ({ catalogs: {} }) } as unknown as Args[2],
      host as unknown as Args[3],
      noop,
      noop,
      async () => false,
      {
        images: {
          async approve() {
            approvals++
            if (change === 'before approval') expire()
            return true
          },
          normalize(bytes: Buffer) {
            decoded = true
            return bytes
          }
        }
      } as unknown as Args[7]
    )
    cleanup.push(product.dispose)
    const tool = source?.get('ag_generate_image', agent)
    assert.ok(tool)
    const run = tool.execute(
      { prompt: 'fixture', model: 'image' },
      { agent, signal: AbortSignal.timeout(8000) }
    )
    if (change === 'expiry' || change === 'live') {
      const result = await run
      assert.equal((await readFile(result.path)).toString('base64'), pixel)
      assert.equal((await readdir(folder)).length, 1)
    } else {
      await assert.rejects(run, /Do not retry/)
      assert.deepEqual(await readdir(folder), [])
    }
    const submitted = change !== 'before approval'
    assert.equal(approvals, 1)
    assert.equal(posts, Number(submitted))
    const sameGrant = change !== 'replacement grant' && change !== 'late key change'
    assert.deepEqual(usage, submitted && sameGrant ? [200] : [])
    assert.equal(sent.find(msg => msg.type === 'ag:done')?.submitted, submitted)
    const expected = change === 'expiry' || change === 'session at readback' ? 3 : 0
    assert.equal(deliveries, change.startsWith('late ') ? 2 : expected)
    const removed = !['live', 'replacement grant', 'revoked then relisted'].includes(change)
    assert.equal(sent.filter(msg => msg.type === 'ag:route').length, Number(removed))
    assert.equal(source === undefined, removed)
  })
}
