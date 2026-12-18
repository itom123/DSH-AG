// In-memory employee route and approvals, real exclusive publication in the test scratch directory.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import test, { type TestContext } from 'node:test'
import { generatePicture, type ImageReview } from '../src/main/images.ts'
import type { HostConfig } from '../src/main/native.ts'
import { Problem } from '../src/shared.ts'
import { rejects, scratch } from './fixture.ts'

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const request = { prompt: 'synthetic', model: 'picture', size: '1024x1024' }

async function fixture(t: TestContext) {
  const workspace = await scratch(t)
  const gate = new AbortController()
  const quote = Object.freeze({ priceText: 'fixture price' })
  const events: string[] = []
  const hooks = {
    approve: (_review: ImageReview) => true,
    refresh: () => {},
    submit: () => {},
    valid: () => true
  }
  const connection = {
    employeeRoute: true,
    signal: gate.signal,
    group: 'Group',
    groupId: 31,
    catalogVersion: 2,
    listed: true,
    authorized: true,
    check(op: string) {
      assert.equal(op, 'images')
      if (!this.authorized) throw new Problem('expired')
    },
    reviewGuard() {
      const version = this.catalogVersion
      return () => this.listed && this.catalogVersion === version
    },
    imageAccess(id: number) {
      return id === 31 && this.listed ? [request.model] : undefined
    },
    imageQuote(model: string, size: string) {
      assert.equal(model, request.model)
      assert.equal(size, request.size)
      events.push('quote')
      return quote
    },
    async refreshCatalog() {
      events.push('refresh')
      hooks.refresh()
    },
    async image(body: unknown, signal: AbortSignal, approved: unknown, operation: { submitted: () => void }) {
      assert.equal(approved, quote)
      assert.deepEqual(body, request)
      assert.equal(signal.aborted, false)
      operation.submitted()
      events.push('image')
      hooks.submit()
      return { data: [{ b64_json: pixel }] }
    }
  }
  const config = { connection, group: 31, workspace, onUsage: () => {} } as unknown as HostConfig
  const run = (group = 31) =>
    generatePicture(
      config,
      {
        normalize: bytes => bytes,
        approve: async review => {
          assert.equal(review.priceText, quote.priceText)
          assert.equal(review.group, connection.group)
          events.push('approve')
          return hooks.approve(review)
        }
      },
      { ...request, group, workspace, requester: 'graph-child' },
      gate.signal,
      {
        valid: async (_signal, delivery) => {
          assert.equal(delivery, events.at(-1) === 'image')
          return hooks.valid()
        },
        submitted: () => events.push('submitted')
      }
    )
  return { gate, run, workspace, events, hooks, connection }
}

test('a changed quote at either side of approval never reaches the metered operation', async t => {
  const f = await fixture(t)
  await assert.rejects(f.run(32), rejects('imageDenied'))
  assert.deepEqual(f.events, [])
  f.hooks.approve = () => {
    f.connection.catalogVersion++
    return true
  }
  await assert.rejects(f.run(), rejects('catalogChanged'))
  f.hooks.approve = () => true
  f.hooks.refresh = () => {
    f.connection.catalogVersion++
  }
  await assert.rejects(f.run(), rejects('catalogChanged'))
  assert.deepEqual(f.events, ['quote', 'approve', 'quote', 'approve', 'refresh'])
  assert.deepEqual(await readdir(f.workspace), [])
})

test('one approved image can finish after idle expiry without another quote, dispatch or filename', async t => {
  const f = await fixture(t)
  f.hooks.submit = () => {
    f.connection.catalogVersion++
    f.connection.listed = false
  }
  const image = await f.run()
  assert.deepEqual(f.events, ['quote', 'approve', 'refresh', 'submitted', 'image'])
  assert.equal((await readFile(image.path)).toString('base64'), pixel)
  assert.equal((await readdir(f.workspace)).length, 1)
  await assert.rejects(f.run(), rejects('imageDenied'))
})

test('real image permission withdrawal still blocks publication of a returned response', async t => {
  const f = await fixture(t)
  f.hooks.submit = () => {
    f.connection.authorized = false
  }
  await assert.rejects(f.run(), rejects('expired'))
  assert.deepEqual(await readdir(f.workspace), [])
})

test('a gated device or changed workspace permission blocks publication after submission', async t => {
  const f = await fixture(t)
  f.hooks.submit = () => {
    f.hooks.valid = () => false
  }
  await assert.rejects(f.run(), rejects('changed'))
  f.hooks.valid = () => true
  f.hooks.submit = () => f.gate.abort()
  await assert.rejects(f.run(), rejects('cancelled'))
  assert.deepEqual(await readdir(f.workspace), [])
  assert.equal(f.events.filter(e => e === 'image').length, 2)
})

test('Host delivery reviews remain bound to the original agent, choice, policy and local workspace', async () => {
  const { imageTool } = await import(new URL('../runtime/ag-ui/images.mjs', import.meta.url).href)
  for (const employee of [true, false]) {
    const provider = 'ag-31'
    const original = { employee, models: [{ id: 'chat' }], generation: [request.model], stamp: Symbol() }
    const routes = new Map([[provider, original]])
    const choice = { provider, model: 'chat' }
    const session = { id: 'fixture' }
    const agent = { session, model: { current: () => choice } }
    const agents = new Map([[session.id, agent]])
    const path = resolve('synthetic')
    let registered = path
    let preset = 'workspace-write'
    let source!: {
      get(name: string, actor: object): { execute(args: object, call: object): Promise<unknown> }
    }
    const ctx = {
      on() {},
      agents,
      sessions: new Map([[session.id, session]]),
      tools: {
        include(value: typeof source) {
          source = value
          return () => {}
        }
      },
      permissionPresets: { current: () => preset },
      sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: path }) },
      workingDirectory: { ensure: async () => path, host: () => undefined },
      workspaceRegistry: { resolveByPath: async () => ({ path: registered }) }
    }
    let id = ''
    const handle = imageTool(ctx, {
      children: new Map(),
      routes,
      exchange: async (msg: { id: string }) => {
        id = msg.id
        assert.equal(await handle.valid(id), true)
        if (employee) {
          routes.set(provider, { ...original, models: [...original.models, { id: 'another' }] })
          assert.equal(await handle.valid(id), true)
          routes.set(provider, { ...original, stamp: Symbol() })
          assert.equal(await handle.valid(id), false)
        }
        routes.clear()
        handle.refresh()
        assert.equal(await handle.valid(id), false)
        assert.equal(await handle.valid(id, true), true)
        assert.equal(source.get('ag_generate_image', agent), undefined)
        if (!employee) {
          // An explicit image-only withdrawal in a live provider wins.
          routes.set(provider, { ...original, generation: [] })
          assert.equal(await handle.valid(id, true), false)
          routes.clear()
          ctx.sessions.set(session.id, { ...session })
          assert.equal(await handle.valid(id, true), false)
          ctx.sessions.set(session.id, session)
        }
        choice.provider = 'ag-32'
        assert.equal(await handle.valid(id, true), false)
        choice.provider = provider
        choice.model = 'other'
        assert.equal(await handle.valid(id, true), false)
        choice.model = 'chat'
        registered = resolve('different')
        assert.equal(await handle.valid(id, true), false)
        registered = path
        preset = 'read-only'
        assert.equal(await handle.valid(id, true), 'permission')
        return { submitted: true, error: 'No delivery' }
      }
    })
    handle.refresh()
    const tool = source.get('ag_generate_image', agent)
    await assert.rejects(
      tool.execute(request, { agent, signal: new AbortController().signal }),
      /No delivery/
    )
    assert.ok(id)
    assert.equal(await handle.valid(id, true), false)
  }
})
