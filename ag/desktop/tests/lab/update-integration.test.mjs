import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'

const read = name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8')
test('DSH core update bridge stays omitted; native plugin update implementation is unedited', () => {
  const adapter = read('scripts/bridges.mjs')
  assert.ok(adapter.includes("text.indexOf('    updates: {')"))
  assert.ok(adapter.includes("text.slice(from, end) + '}}'"))
  const services = read('src/main/native-services.mjs')
  assert.ok(!/installDesktopUpdates|updatesApply|updatesInstall/.test(services))
  assert.ok(services.includes('event.senderFrame === contents.mainFrame'))
  assert.ok(services.includes('updateGesture.take(owner.isFocused() && owner.isEnabled())'))
})

test('both editions send exit intent only in full quit path, with error and OS shutdown guards', () => {
  for (const name of ['src/main/index.ts', 'src/main/managed/main.ts']) {
    const text = read(name)
    assert.ok(text.includes('configureUpdates({ app, base: here, edition:'))
    assert.equal((text.match(/updateExitIntent\(\{/g) ?? []).length, 1)
    assert.ok(text.includes('shutdownFailed: native.shutdownFailed'))
    assert.ok(text.includes('sessionEnding'))
  }
  assert.ok(read('src/main/managed/main.ts').includes("wc.on('render-process-gone', () => finish(false))"))
})

test('compiler emits external broker, embeds its digest, packages it outside ASAR', () => {
  const build = read('scripts/build.mjs'),
    pack = read('scripts/package-core.mjs'),
    service = read('src/main/updates/service.mjs')
  assert.ok(build.includes('edition.__AG_UPDATE_BROKER_SHA256__ = JSON.stringify(brokerDigest)'))
  assert.ok(pack.includes("join(resources, 'ag-updater/update-broker.mjs')"))
  assert.ok(service.includes('detached: true'))
  assert.ok(service.indexOf('broker-integrity') < service.indexOf('child = fork('))
  assert.ok(!service.includes('AG_UPDATE_KEYS'))
})
