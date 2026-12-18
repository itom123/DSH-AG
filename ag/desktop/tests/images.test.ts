import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Connection, imageModels, models, parseSession } from '../src/main/client.ts'
import { generatePicture, decodedPicture, type ImageHost } from '../src/main/images.ts'
import type { NativeConfig } from '../src/main/native.ts'
import { grant, rejects, scratch, site } from './fixture.ts'

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const picture = { data: [{ b64_json: pixel }] }
const always: ImageHost = { approve: async () => true, normalize: bytes => bytes }
const input = { requester: 'chat', group: 1, model: 'gpt-image-2', size: '1024x1024', prompt: 'A square' }
const pngData = { data: [{ id: 'gpt-image-2' }, { id: 'claude-haiku-5-5' }] }

test('image scope is an optional subset of the actual granted groups', () => {
  const original = grant()
  const other = grant(100, 8, original.access_token.split('.')[1])
  const both = { ...original, wallets: [{ ...other, group_platform: 'composite', group_id: 2 }] }
  assert.equal(parseSession(original).imageGroupIds, undefined)
  assert.deepEqual(parseSession({ ...both, image_group_ids: [2] }).imageGroupIds, [2])
  for (const ids of [null, {}, 1, [2, 2], [0], ['1'], [3], [1, 2, 3]]) {
    assert.throws(() => parseSession({ ...both, image_group_ids: ids }), rejects('protocol'))
  }
})
test('chat, vision and still generation are different capabilities, including vendor aliases', () => {
  const data = [
    { id: 'claude-haiku-5-5' },
    { id: 'gpt-6.3-astra', input_modalities: ['text'] },
    { id: 'claude-fable-5-1', supports_vision: false },
    { id: 'private-alias' },
    { id: 'custom-vision', supports_vision: true },
    { id: 'gpt-image-2' },
    { id: 'gpt-image-2' },
    { id: 'studio/gpt-image-1.5' },
    { id: 'grok-imagine-image-quality' },
    { id: 'grok-imagine' },
    { id: 'grok-imagine-edit' },
    { id: 'grok-imagine-video' },
    { id: 'gpt-image-1', supports_image_generation: false },
    { id: 'gpt-image-1-mini', supported_endpoints: ['/v1/images/edits'] },
    {
      id: 'art-studio',
      supported_endpoints: ['/v1/images/generations'],
      supports_image_generation: true,
      output_modalities: ['image']
    },
    { id: 'gpt-image-2.5-flare-2026-09-08' },
    { id: 'gpt-image-1.5', supported_endpoints: '/images/generations' },
    { id: 'gpt-image-1-mini', supports_image_generation: 'false' },
    { id: 'gpt-image-2.5', output_modalities: 'image' },
    { id: 'illustrations', output_modalities: ['image'] },
    { id: 'images *', supported_endpoints: ['/v1/images/generations'] }
  ]
  assert.deepEqual(
    models({ data }).map(m => [m.id, m.images]),
    [
      ['claude-haiku-5-5', true],
      ['gpt-6.3-astra', false],
      ['claude-fable-5-1', false],
      ['private-alias', false],
      ['custom-vision', true]
    ]
  )
  assert.deepEqual(imageModels({ data }), [
    'gpt-image-2',
    'studio/gpt-image-1.5',
    'grok-imagine-image-quality',
    'grok-imagine',
    'art-studio',
    'gpt-image-2.5-flare-2026-09-08'
  ])
})
test('an old device stays chat only when a refresh unexpectedly returns new generation permissions', async t => {
  const previous = grant()
  const origin = await site(t, (_req, res) =>
    res.end(JSON.stringify({ ...grant(100, 7, previous.access_token.split('.')[1]), image_group_ids: [1] }))
  )
  const connection = new Connection(origin, { ...parseSession(previous), renewAt: 0 }, async () =>
    assert.fail('persisted broadened grant')
  )
  await assert.rejects(connection.access(), rejects('protocol'))
  assert.equal(connection.imageAccess(1), undefined)
})
test('image results cannot fetch URLs, return several files or expand an unbounded bitmap', () => {
  const huge = Buffer.from(pixel, 'base64')
  huge.writeUInt32BE(1234567, 16)
  const block = (): Buffer => assert.fail('Unexpected decoder access')
  for (const bad of [
    null,
    {},
    { data: [{ url: 'https://example.invalid/image' }] },
    { data: [{ b64_json: '<svg>' }] },
    { data: [{ b64_json: Buffer.from('<svg/>').toString('base64') }] },
    { data: [{ b64_json: pixel, url: 'data:' }] },
    { data: [...picture.data, ...picture.data] }
  ]) {
    assert.throws(() => decodedPicture(bad, block), rejects('protocol'))
  }
  assert.throws(
    () => decodedPicture({ data: [{ b64_json: huge.toString('base64') }] }, block),
    rejects('limit')
  )
  assert.equal(decodedPicture(picture, always.normalize).width, 1)
})
test('a paused group, changed grant, cancelled approval or invalid parameters cannot trigger image calls', async t => {
  let calls = 0,
    approvals = 0
  const origin = await site(t, (req, res) => {
    if (req.url !== '/v1/models') calls++
    res.end(JSON.stringify(pngData))
  })
  const connection = new Connection(
    origin,
    parseSession({ ...grant(), image_group_ids: [1] }),
    async () => {}
  )
  const config = {
    connection,
    workspace: await scratch(t),
    onUsage: () => assert.fail('should not reach service')
  } as unknown as NativeConfig
  const reviews: boolean[] = []
  const go = (args = {}, approve = async () => false, signal = AbortSignal.timeout(4000)) =>
    generatePicture(
      config,
      {
        ...always,
        approve: async () => {
          assert.equal(reviews.at(-1), true)
          approvals++
          return approve()
        }
      },
      { ...input, workspace: config.workspace, ...args },
      signal,
      {
        valid: async () => true,
        submitted: () => assert.fail('request submitted'),
        review: pending => reviews.push(pending)
      }
    )
  await assert.rejects(go(), rejects('model'))
  await connection.models()
  await assert.rejects(go({ group: 2 }), rejects('model'))
  await assert.rejects(go({ requester: 'manual' }), rejects('invalid'))
  await assert.rejects(go({ model: 'other' }), rejects('model'))
  for (const prompt of ['', '\u202D text', 'a'.repeat(4001), null])
    await assert.rejects(go({ prompt }), rejects('invalid'))
  await assert.rejects(go({ size: '1024x1024; n=4' }), rejects('invalid'))
  await assert.rejects(
    go({}, async () => true, AbortSignal.abort()),
    rejects('cancelled')
  )
  for (const workspace of [
    null,
    '',
    '\\\\remote\\share',
    'relative',
    config.workspace + '\n',
    config.workspace + '\u2069'
  ])
    await assert.rejects(go({ workspace }), rejects('workspace'))
  assert.equal(approvals, 0)
  await assert.rejects(go(), rejects('cancelled'))
  await assert.rejects(
    go({}, async () => {
      connection.setLocalPauses([1])
      return true
    }),
    rejects('keyPaused')
  )
  await assert.rejects(go(), rejects('keyPaused'))
  connection.setLocalPauses([])
  await assert.rejects(
    go({}, async () => {
      connection.session.imageGroupIds = []
      return true
    }),
    rejects('model')
  )
  assert.equal(approvals, 3)
  assert.deepEqual(reviews, [true, false, true, false, true, false])
  assert.equal(calls, 0)
})
test('one approved request writes only a verified generated filename and never retries or follows redirects', async t => {
  const folder = await scratch(t)
  const paths: string[] = [],
    statuses: number[] = []
  const origin = await site(t, (req, res) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify(pngData))
    paths.push(req.url!)
    if (paths.length === 1) return res.writeHead(307, { Location: '/redirected' }).end()
    if (paths.length === 2) return res.writeHead(402).end('{}')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(picture))
  })
  const connection = new Connection(
    origin,
    parseSession({ ...grant(), image_group_ids: [1] }),
    async () => {}
  )
  const config = {
    connection,
    workspace: await scratch(t),
    onUsage: (_id: number, status: number) => statuses.push(status)
  } as unknown as NativeConfig
  await connection.models()
  let submitted = 0
  const uncertain: boolean[] = []
  const go = () =>
    generatePicture(
      config,
      {
        ...always,
        approve: async ({ destination, requester, tier }) => {
          assert.equal(requester, 'chat')
          assert.equal(tier, '1K')
          assert.ok(destination.startsWith(join(folder, 'AG-')))
          return true
        }
      },
      { ...input, workspace: folder, destination: join(config.workspace, 'forbidden.png') },
      AbortSignal.timeout(4000),
      { valid: async () => true, submitted: () => submitted++, failed: v => uncertain.push(v) }
    )
  await assert.rejects(go())
  await assert.rejects(go(), rejects('quota'))
  assert.deepEqual(await readdir(folder), [])
  const result = await go()
  assert.equal(paths.length, 3)
  assert.equal(submitted, 3)
  assert.ok(paths.every(p => p === '/v1/images/generations'))
  assert.deepEqual(statuses, [0, 402, 200])
  assert.deepEqual(uncertain, [true, false])
  assert.deepEqual(await readdir(config.workspace), [])
  const saved = await readdir(folder)
  assert.equal(saved.length, 1)
  assert.match(saved[0], /^AG-[0-9a-f-]{36}\.png$/)
  assert.equal(result.path, join(folder, saved[0]))
  assert.equal((await readFile(result.path)).toString('base64'), pixel)
})

test('charge and save both require the same live DSH authority and report only uncertain outcomes', async t => {
  const folder = await scratch(t)
  let calls = 0,
    asked = 0,
    submitted = 0
  const origin = await site(t, (req, res) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify(pngData))
    calls++
    res.setHeader('Content-Type', 'application/json')
    if (calls === 2) return res.writeHead(503).end('{}')
    res.end(calls === 3 ? '{}' : JSON.stringify(picture))
  })
  const connection = new Connection(
    origin,
    parseSession({ ...grant(), image_group_ids: [1] }),
    async () => {}
  )
  const uncertain: boolean[] = []
  const config = { connection, workspace: folder, onUsage: () => {} } as unknown as NativeConfig
  await connection.models()
  const go = (denyAt: number, size: string) => {
    let count = 0
    return generatePicture(
      config,
      {
        ...always,
        approve: async review => {
          asked++
          assert.equal(review.requester, 'graph-child')
          assert.equal(review.tier, '2K')
          return true
        }
      },
      { ...input, workspace: folder, size, requester: 'graph-child' },
      AbortSignal.timeout(4000),
      {
        submitted: () => submitted++,
        valid: async () => ++count !== denyAt,
        failed: v => uncertain.push(v)
      }
    )
  }
  await assert.rejects(go(1, '1024x1536'), rejects('changed'))
  assert.equal(asked, 0)
  await assert.rejects(go(2, '1536x1024'), rejects('changed'))
  assert.equal(asked, 1)
  await assert.rejects(go(3, '1024x1536'), rejects('changed'))
  assert.equal(asked, 2)
  assert.equal(calls, 0)
  assert.equal(submitted, 0)
  await assert.rejects(go(4, '1024x1536'), rejects('changed'))
  await assert.rejects(go(0, '1536x1024'))
  await assert.rejects(go(0, '1024x1536'), rejects('protocol'))
  assert.equal(calls, 3)
  assert.equal(submitted, 3)
  assert.deepEqual(uncertain, [true, true, true])
  assert.deepEqual(await readdir(folder), [])
})
