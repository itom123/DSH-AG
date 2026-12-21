// Data only. No guard installation, Host, IPC or transport.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { assertPackagedReceipt, validateDevReceipt } from '../../scripts/dev-evidence.mjs'
import native, { posix, win32 } from 'node:path'
import test from 'node:test'
import { compileFunction } from 'node:vm'

const source = readFileSync(new URL('customer-hostnet.cjs', import.meta.url), 'utf8')

test('packaged evidence rejects dev receipts and validates full dev receipts', () => {
  const receipt = {
    schema: 'ag-dev-evidence/1',
    tier: 'dev',
    sourceSHA: 'a'.repeat(40),
    dirty: false,
    dsh: { runtimeVersion: '0.3.0-rc.1', release: 'dsh-v0.3.0-rc.1', ref: 'b'.repeat(40) },
    entrySHA256: 'd'.repeat(64),
    entry: 'Personal',
    platform: 'win32',
    arch: 'x64',
    os: 'Windows 11',
    window: { width: 670, height: 540 },
    deviceScale: 1.25,
    contentZoom: 1,
    language: 'en-GB',
    theme: 'dark',
    screen: 'sidebar',
    pngSHA256: 'c'.repeat(64)
  }
  assert.doesNotThrow(() => validateDevReceipt(receipt))
  assert.doesNotThrow(() => validateDevReceipt({ ...receipt, crop: { x: 0, y: 0, width: 670, height: 74 } }))
  for (const change of [
    { entrySHA256: undefined },
    { tier: 'packaged' },
    { crop: { x: -1 } },
    { theme: 'auto' }
  ])
    assert.throws(() => validateDevReceipt({ ...receipt, ...change }))
  assert.throws(() => assertPackagedReceipt(receipt), /Dev evidence/)
})

const load = compileFunction(source + '\nreturn { initChannel, inventory, checkHost }', [
  'module',
  'require',
  '__dirname'
])
const require = createRequire(import.meta.url)
function guard(path, fs) {
  const modules = { 'node:path': path, 'node:fs': fs }
  return load({}, key => modules[key] ?? require(key), import.meta.dirname)
}

test('cold and authenticated screen checks require the reviewed Host and its lock module together', () => {
  const bytes = new Map(
    ['host.mjs', 'startup-recovery.mjs'].map(name => [
      native.join('runtime', name),
      readFileSync(new URL('../../runtime/' + name, import.meta.url))
    ])
  )
  const { checkHost } = guard(native, {
    realpathSync: file => file,
    lstatSync: file => ({ isFile: () => bytes.has(file) }),
    readFileSync: file => bytes.get(file)
  })
  checkHost('runtime')
  for (const [file, original] of bytes) {
    bytes.set(file, Buffer.concat([original, Buffer.from('\n')]))
    assert.throws(() => checkHost('runtime'), /Unconfirmed/)
    bytes.set(file, original)
  }
})

const site = 'http://127.0.0.1:55000'
const route = 'http://127.0.0.1:55001'
const web = 'http://127.0.0.1:55002'
const proof = 'p'.repeat(43)
const secret = 's'.repeat(43)
const info = { isFile: () => true, dev: 11n, ino: 9007199254740993n, nlink: 1n, size: 0n }

for (const [platform, path] of Object.entries({ win32, posix })) {
  const home = path === win32 ? 'E:\\qa\\home' : '/qa/home'
  for (const [data, review, screen] of [
    ['AG Desktop', false, 'branding'],
    ['AG Desktop Review', true, 'branding'],
    ['profile', true, 'mark']
  ]) {
    test('screen init and catalogue for ' + data + ' on ' + platform, () => {
      const job = { review, screen, site, attempt: 2 }
      const owner = (review ? site : 'https://api.getag.org') + '\n100'
      const digest = createHash('sha256').update(owner).digest('hex')
      const anchor = path.join(home, data, 'harness', digest + '.host')
      let stat = info
      const { initChannel, inventory } = guard(path, {
        lstatSync: (file, options) => (file === anchor && options.bigint ? stat : undefined)
      })
      const profile = { id: '11/9007199254740993', secret }
      const init = {
        type: 'init',
        language: 'en',
        proof,
        credential: undefined,
        profile,
        route,
        workspace: path.join(home, 'Documents E'),
        primary: 'ag-1',
        model: 'one',
        providers: [{ provider: 'ag-1', models: [{ id: 'one' }] }]
      }
      const inspect = msg => initChannel(msg, job, route, home)
      const channel = inspect(JSON.parse(JSON.stringify(init)))
      assert.deepEqual(inspect(init), { route, proof, secret })
      assert.deepEqual(channel, { route, proof, secret })
      assert.equal(initChannel(init, { ...job, attempt: 1 }, route, home), undefined)
      for (const change of [
        { profile: undefined, secret },
        { profile: null },
        { secret },
        { secret: undefined },
        { credential: secret },
        { profile: { ...profile, extra: true } },
        { profile: { ...profile, id: '11/9007199254740992' } },
        { profile: { ...profile, secret: proof } },
        { profile: { ...profile, secret: 'short' } },
        { proof: 'bad' },
        { route: site },
        { workspace: home },
        { recovery: 'safe' },
        { toolLinks: {} },
        { providers: [] }
      ])
        assert.equal(inspect({ ...init, ...change }), undefined)
      for (const fault of [null, { isFile: () => false }, { size: 1n }, { nlink: 2n }, { ino: 0n }]) {
        stat = fault && { ...info, ...fault }
        assert.equal(inspect(init), undefined)
      }
      const counts = { inventory: 0 }
      const catalogue = value =>
        inventory(
          {
            socket: { remoteAddress: '127.0.0.1' },
            headers: { host: new URL(web).host, cookie: 'dsh-desktop-session=' + value },
            method: 'GET',
            url: '/open-in-app/apps'
          },
          { writeHead() {}, end() {} },
          web,
          channel.secret,
          counts,
          () => false
        )
      assert.equal(catalogue(undefined), false)
      assert.equal(catalogue(proof), false)
      assert.equal(catalogue(secret), true)
      assert.equal(catalogue(secret), false)
      assert.equal(counts.inventory, 1)
    })
  }
}
