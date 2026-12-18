import test from 'node:test'
import assert from 'node:assert/strict'
import { workbenchChrome } from '../src/native/window-layout.mjs'
import { windowCommand } from '../src/native/window-command.mjs'
import { installStrikeMotion } from '../src/native/strike-motion.mjs'

test('native chrome keeps physical button/traffic-light clearance through zoom and fractional DPI', () => {
  for (const dpi of [1, 1.25, 1.5, 2]) for (const zoom of [.8, 1, 1.25, 1.5, 2]) {
    const win = workbenchChrome('win32', zoom)
    assert.equal(win.height * zoom * dpi, 50 * dpi)
    assert.equal(win.trailing * zoom * dpi, 145 * dpi)
    for (const shellZoom of [1, 1.25, 1.5]) {
      const mac = workbenchChrome('darwin', zoom, false, shellZoom)
      assert.equal(mac.height * zoom, 50 * shellZoom)
      assert.equal(mac.leading * zoom, 80)
    }
    for (const platform of ['win32', 'darwin', 'linux']) {
      assert.equal(workbenchChrome(platform, zoom, true).trailing, 0)
      assert.equal(workbenchChrome(platform, zoom, true).leading * zoom, 12)
    }
  }
  assert.deepEqual(workbenchChrome('win32', NaN), workbenchChrome('win32'))
})

test('window controls expose only fixed close modes and device/lock/restore actions', () => {
  const seen = []
  const ports = { preference: value => { seen.push(['mode', value]); return value ?? 'ask' },
    action: value => seen.push(['action', value]) }
  assert.equal(windowCommand(ports, false, ['preference', undefined]), 'ask')
  for (const mode of ['ask','background','quit']) assert.equal(windowCommand(ports, true, ['preference',mode]), mode)
  for (const op of ['device','lock','restore']) windowCommand(ports,true,['action',op])
  const size = seen.length
  for (const args of [['action','logout'],['action','openProfile'],['preference','path'],
    ['preference',{}],['action','device','extra'],[],['shell','cmd']])
    assert.throws(() => windowCommand(ports,true,args), /Denied/)
  assert.throws(() => windowCommand(ports,false,['preference','quit']), /Unavailable/)
  assert.throws(() => windowCommand(ports,false,['action','lock']), /Unavailable/)
  assert.equal(seen.length,size)
})

function documentFixture() {
  const attributes = new Map(), events = new Map()
  return { hidden:false, attributes, events,
    documentElement: { getAttribute: key => attributes.get(key) ?? null,
      setAttribute: (key,value) => attributes.set(key,value), removeAttribute: key => attributes.delete(key) },
    addEventListener: (key,fn,capture) => events.set(key,{fn,capture}),
    removeEventListener: (key,fn,capture) => {
      assert.equal(events.get(key).fn,fn); assert.equal(events.get(key).capture,capture); events.delete(key)
    } }
}
test('only the owned pseudo animation is isolated from native StateDot clock events', () => {
  const doc = documentFixture(), dispose = installStrikeMotion(doc)
  let stopped = 0
  const event = { animationName:'ag-loader-strike', pseudoElement:'::after',
    target:{matches: () => true}, stopImmediatePropagation: () => stopped++ }
  for (const type of ['animationstart','animationcancel']) {
    assert.equal(doc.events.get(type).capture,true)
    doc.events.get(type).fn(event)
    doc.events.get(type).fn({...event,animationName:'dsh-state-dot-rotate'})
    doc.events.get(type).fn({...event,pseudoElement:''})
    doc.events.get(type).fn({...event,target:{matches:()=>false}})
  }
  assert.equal(stopped,2)
  assert.equal(doc.attributes.get('data-ag-motion'),'running')
  doc.hidden=true; doc.events.get('visibilitychange').fn()
  assert.equal(doc.attributes.get('data-ag-motion'),'hidden')
  dispose(); assert.equal(doc.events.size,0); assert.equal(doc.attributes.has('data-ag-motion'),false)
})
test('motion cleanup restores a pre-existing host attribute', () => {
  const doc=documentFixture(); doc.attributes.set('data-ag-motion','previous')
  const dispose=installStrikeMotion(doc); dispose()
  assert.equal(doc.attributes.get('data-ag-motion'),'previous')
})
