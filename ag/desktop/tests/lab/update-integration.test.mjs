import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { Script, runInNewContext } from 'node:vm'
import { AGUpdateRow } from '../../scripts/update-ui.mjs'

const read = name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8')
// No bundler, npm, network or upstream fetching. Exercise the actual transform
// against a minimal pinned-shape compiler fixture, including all fail-closed anchors.
const script = read('scripts/ui-copy.mjs')
const from = script.indexOf('function releaseText('),
  until = script.indexOf('// Only the saved Always allow')
const transformation = script
  .slice(from, until)
  .replace('export function generalSettings', 'function generalSettings')
const prelude = `function replace(text,match,next,count=1){assert.equal(text.split(match).length-1,count);return text.split(match).join(next)};`
const generalSettings = runInNewContext(prelude + transformation + '\ngeneralSettings', {
  assert,
  AGUpdateRow
})
const fixture = [
  'var react={},react_jsx_runtime={};',
  'const UNLOCK_CLICKS_REQUIRED=5;function CurrentVersionRow(){const version=`0.3.0-rc.4`;return "DSH CORE UPDATE"}',
  'var DeveloperToolsRow_module_css_default={};const carrier=globalThis.dshDesktop;',
  'function HostReleasePrompt(){return({children:(0,react_jsx_runtime.jsxs)(`div`,{className:HostReleasePrompt_module_css_default.transitions,children:[{done:false})]})})}const zh={',
  '"general.group.updates":`版本与更新`};const en={"general.group.updates":`Version and updates`};',
  'function DataGroup({renderSlot}){return renderSlot(`settings.general.group.data.item`,{})}',
  'const group={id:`data`,order:50,label:()=>t(`general.group.data`),render:null};'
].join('\n')

test('Settings source transform replaces core self-update and keeps native data/plugin slots', () => {
  const result = generalSettings(fixture)
  assert.equal(result.includes('DSH CORE UPDATE'), false)
  assert.equal(result.includes('const carrier=void 0'), true)
  assert.equal(result.includes('AG_> version and updates'), true)
  assert.equal(result.includes('AG_> 版本与更新'), true)
  assert.equal(result.includes('settings.general.group.data.item'), true)
  assert.equal(result.includes('AGUpdateRow'), true)
  new Script(result)
  assert.throws(() =>
    generalSettings(fixture.replace('UNLOCK_CLICKS_REQUIRED=5', 'UNLOCK_CLICKS_REQUIRED=6'))
  )
})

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
