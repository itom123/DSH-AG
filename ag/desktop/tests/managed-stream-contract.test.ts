// Optional offline composition with the pinned managed14 controller/proof/quotas.
// Only the server and secure store are substituted. No listening socket or disk record.
import assert from 'node:assert/strict'
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { createManagedStream } from '../src/main/managed/stream/index.ts'
import { MANAGED_ERROR_CODES, REVALIDATE, recommendedStatus } from '../src/main/managed/stream/errors.ts'
import { Sink, binding, request, response, valid } from './managed-stream-fixture.ts'

const lab = process.env.AG_MANAGED_LAB
const contract = process.env.AG_MANAGED_WIRE
test(
  'managed14 time-combined, quota and Ed25519 proof send exactly one signed snapshot',
  { skip: !lab || !contract },
  async t => {
    assert.ok(process.permission && !process.permission.has('net'))
    const load = (module: string) => import(pathToFileURL(join(lab!, module)).href)
    const { createManagedClient, readCatalogue, modelChoices, imageRequestBody } = await load(
      'time-combined/src/index.ts'
    )
    const { generateInstallation } = await load('time-combined/src/keys.ts')
    const quota = await load('quota/index.ts')
    const bytes = readFileSync(contract!)
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      'af8babf23b11e42cd4659a015dac6b6dbab332ad2bca00cf0cfbb4c25ff73357'
    )
    const fx = JSON.parse(bytes.toString('utf8'))
    assert.deepEqual(MANAGED_ERROR_CODES, fx.errors)
    for (const code of MANAGED_ERROR_CODES) {
      assert.equal(REVALIDATE.has(code), quota.issueFor(code).blocksNewWork)
      if (code !== 'MANAGED_PAIRING_PENDING') assert.equal(recommendedStatus(code), quota.ISSUES[code].status)
    }
    const { installation } = generateInstallation()
    const publicKey = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: installation.publicKey },
      format: 'jwk'
    })
    const opaque = (prefix: string) => prefix + '.' + randomBytes(32).toString('base64url')
    const now = Date.parse('2026-12-14T00:00:00Z')
    const identity = {
      protocol: 1,
      employee_id: binding.employeeId,
      device_id: installation.deviceId,
      group_id: 31,
      group_name: 'test',
      employee_name: 'test',
      alias: 'test'
    }
    const enrolment = {
      secret: installation.secret,
      deviceId: installation.deviceId,
      deviceToken: opaque('hgd1'),
      employeeId: binding.employeeId,
      employeeName: 'test',
      groupId: 31,
      groupName: 'test',
      alias: 'test',
      pinSet: true,
      locked: false,
      security: 1,
      policy: 1
    }
    const record = {
      v: 1,
      enrolment,
      session: { refreshToken: opaque('hgr1'), refreshExpiresAt: now + 86400000 }
    }
    const base = fx.base_path + '/device/'
    const signed: string[] = []
    const nonces = new Set<string>()
    const captures: Buffer[] = []
    const send = (data: unknown) => Response.json(data, { headers: { date: new Date(now).toUTCString() } })
    const origin = 'http://127.0.0.1:1'
    let verified = 0
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = url.slice(origin.length)
      if (!url.startsWith(origin + '/') || init.redirect !== 'manual') throw Error('unexpected destination')
      if (path === fx.base_path + '/capabilities') return send(fx.capabilities)
      if (path === base + 'challenge') {
        const nonce = randomBytes(32).toString('base64url')
        nonces.add(nonce)
        return send({ nonce, expires_in: 60 })
      }
      const headers = new Headers(init.headers)
      const nonce = headers.get('x-harness-nonce')!
      const body = Buffer.from((init.body as Uint8Array | null) ?? [])
      const message = [
        'AG Harness managed v1',
        init.method,
        path,
        nonce,
        createHash('sha256').update(body).digest('hex')
      ].join('\n')
      if (
        !nonces.delete(nonce) ||
        !verify(
          null,
          Buffer.from(message),
          publicKey,
          Buffer.from(headers.get('x-harness-signature')!, 'base64url')
        )
      )
        throw Error('bad proof')
      verified++
      signed.push(path)
      if (path === base + 'heartbeat')
        return send({
          ...identity,
          pin_set: true,
          pin_locked: false,
          images: true,
          security_version: 1,
          policy_version: 1,
          server_time: new Date(now).toISOString()
        })
      if (path === base + 'refresh')
        return send({
          ...identity,
          mode: 'managed',
          access_token: opaque('hga1'),
          refresh_token: opaque('hgr1'),
          expires_at: new Date(now + 600000).toISOString(),
          refresh_expires_at: new Date(now + 86400000).toISOString()
        })
      if (path === base + 'models') return send(fx.model_example)
      captures.push(body)
      if (path === '/v1/chat/completions') return response(valid)
      if (path === '/v1/models')
        return send({ object: 'list', data: [{ id: request.model, reasoning_efforts: ['low'] }] })
      if (path === '/v1/images/generations') return send({ data: [{ b64_json: 'YWJj' }] })
      throw Error('unsupported operation')
    })
    const { lifecycle } = createManagedClient({
      origin,
      testLoopback: true,
      clock: { now: () => now, monotonic: () => 100, setTimer: () => () => {} },
      engine: { gate() {}, open() {} },
      store: {
        available: async () => true,
        read: async () => JSON.stringify(record),
        write: async () => {},
        clear: async () => {}
      }
    })
    t.after(() => lifecycle.dispose())
    assert.equal((await lifecycle.start()).phase, 'active')
    const read = await readCatalogue(lifecycle)
    assert.ok(read.ok)
    const config = { controller: lifecycle, signal: new AbortController().signal, revalidate() {} }
    const meta = await createManagedStream(config, modelChoices(read.value)).metadata()
    assert.ok(meta.ok)
    const route = createManagedStream(config, modelChoices(read.value, { metadata: meta.value }))
    const chat = Buffer.from(' ' + JSON.stringify({ ...request, reasoning_effort: 'low' }, null, 2) + '\n')
    const image = imageRequestBody({
      model: fx.model_example.image_models[0],
      size: '1024x1024',
      prompt: 'hello'
    })
    assert.ok((await route.chat(chat, new Sink().response)).ok)
    assert.ok((await route.image(image)).ok)
    assert.deepEqual(signed, [
      base + 'heartbeat',
      base + 'refresh',
      base + 'models',
      '/v1/models',
      '/v1/chat/completions',
      '/v1/images/generations'
    ])
    assert.deepEqual(captures, [Buffer.alloc(0), chat, Buffer.from(image)])
    assert.equal(verified, 6)
    assert.equal(nonces.size, 0)
  }
)
