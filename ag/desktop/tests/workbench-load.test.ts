// Original named assertions recovered through public AG interfaces. NOT RUN.
import test from 'node:test'
import assert from 'node:assert/strict'
import { WorkbenchLoad } from '../src/main/workbench-load.ts'
import { workbenchMounted } from '../src/native/workbench-mounted.mjs'

test('no registration or incomplete registration fails without a visible native fallback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const visible: boolean[] = []
  const load = new WorkbenchLoad(
    v => visible.push(v),
    () => assert.fail('no prior mount')
  )
  load.begin()
  t.mock.timers.tick(15_000)
  load.begin()
  load.mounted(load.current - 1)
  t.mock.timers.tick(5000)
  assert.equal(await load.initial, false)
  load.mounted(load.current)
  assert.equal(load.ready, false)
  assert.equal(visible.includes(true), false)
})

test('retry belongs to one document and loss of a mounted renderer requires recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let exits = 0
  const visible: boolean[] = []
  const load = new WorkbenchLoad(
    v => visible.push(v),
    () => exits++
  )
  load.begin()
  load.mounted(load.current)
  load.mounted(load.current)
  assert.equal(await load.initial, true)
  assert.equal(load.ready, true)
  load.begin()
  load.mounted(load.current - 1)
  assert.equal(load.ready, false)
  t.mock.timers.tick(20_000)
  assert.equal(exits, 1)
  assert.deepEqual(visible, [false, true, false])
  const cancelled = new WorkbenchLoad(
    () => {},
    () => assert.fail()
  )
  cancelled.begin()
  cancelled.close()
  assert.equal(await cancelled.initial, false)
})

test('the plugin waits for both services and profile, rendered UI, and the actual theme', () => {
  let seen = 0,
    css = '',
    node = false,
    stopped = false
  let update!: () => void
  const doc = {
    documentElement: {},
    querySelector: () => node,
    defaultView: {
      getComputedStyle: () => ({ getPropertyValue: () => css }),
      MutationObserver: class {
        constructor(fn: () => void) {
          update = fn
        }
        observe() {}
        disconnect() {
          stopped = true
        }
      }
    }
  }
  const gate = workbenchMounted({ workbenchMounted: () => seen++ }, doc as unknown as Document)
  gate.services()
  assert.equal(seen, 0)
  gate.profile()
  node = true
  update()
  assert.equal(seen, 0)
  css = '#000'
  update()
  assert.equal(stopped, true)
  gate.profile()
  assert.equal(seen, 1)
})

test("compile the real staged model client and reject the exact broken b020 and b021 bytes", () => {
  assert.fail("RELEASE BLOCKER: ag/desktop/tests/workbench-load.test.ts:14 | Removed parseClient/verifyClients/supportEntries; compiled transformed pinned model client and historical byte hashes are ineligible. Public mount/load cases recovered separately.")
})
